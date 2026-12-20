import type {
  AgentRouteReport,
  ApproveSpendPayload,
  AuthMeResponse,
  BlobRefResponse,
  CostsSummaryResponse,
  CreateStudioPayload,
  CreateStudioRevisionPayload,
  FarmStatusResponse,
  HealthResponse,
  OrderCostsResponse,
  OrderSummary,
  OrderTraceResponse,
  ReadyResponse,
  SetResourceGatePayload,
  SetResourceGateResponse,
  SocialChannelSummary,
  SocialPostSummary,
  SocialSlotSummary,
  StudioRevisionResponse,
  StudioSummary,
  SubmitOrderPayload,
  SubmitReworkPayload,
  SubmitReworkResponse,
  WorkerOverridePayload,
  WorkerOverrideResponse,
} from "./types";

export interface ApiAuthSnapshot {
  studioToken: string | null;
  socialToken: string | null;
}

let currentAuth: ApiAuthSnapshot = {
  studioToken: null,
  socialToken: null,
};

export function setApiAuthSnapshot(next: ApiAuthSnapshot): void {
  currentAuth = {
    studioToken: next.studioToken?.trim() || null,
    socialToken: next.socialToken?.trim() || null,
  };
}

export function getApiAuthSnapshot(): ApiAuthSnapshot {
  return currentAuth;
}

export interface ApiErrorInit {
  status: number;
  code: string;
  detail: string;
  endpoint: string;
  body?: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: string;
  readonly endpoint: string;
  readonly body: unknown;

  constructor(init: ApiErrorInit) {
    super(init.detail || `HTTP ${init.status} on ${init.endpoint}`);
    this.name = "ApiError";
    this.status = init.status;
    this.code = init.code;
    this.detail = init.detail;
    this.endpoint = init.endpoint;
    this.body = init.body;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function isSocialUnconfiguredError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 503 && error.code === "unconfigured";
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  studioToken?: string | null;
  socialToken?: string | null;
  includeSocialHeader?: boolean;
}

function formatBearer(raw: string): string {
  const trimmed = raw.trim();
  return /^bearer\s+/i.test(trimmed) ? trimmed : `Bearer ${trimmed}`;
}

function extractErrorMeta(
  status: number,
  body: unknown,
  fallbackText: string,
): { code: string; detail: string } {
  if (typeof body === "object" && body !== null) {
    const rec = body as Record<string, unknown>;
    const statusField = typeof rec.status === "string" ? rec.status : undefined;
    const codeField = typeof rec.code === "string" ? rec.code : statusField;
    const detailField =
      typeof rec.detail === "string"
        ? rec.detail
        : typeof rec.message === "string"
          ? rec.message
          : undefined;
    if (codeField || detailField) {
      return {
        code: codeField ?? `http_${status}`,
        detail: detailField ?? fallbackText,
      };
    }
  }
  return {
    code: `http_${status}`,
    detail: fallbackText || `Request failed with HTTP ${status}`,
  };
}

function buildQuery(params: Record<string, string | number | boolean | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      sp.set(key, String(value));
    }
  }
  const encoded = sp.toString();
  return encoded ? `?${encoded}` : "";
}

async function requestJson<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set("Accept", "application/json");

  const studioToken =
    options.studioToken !== undefined ? options.studioToken : currentAuth.studioToken;
  if (studioToken && studioToken.trim().length > 0) {
    headers.set("Authorization", formatBearer(studioToken));
  }

  if (options.includeSocialHeader) {
    const socialToken =
      options.socialToken !== undefined ? options.socialToken : currentAuth.socialToken;
    if (socialToken && socialToken.trim().length > 0) {
      headers.set("X-Lumen-Social-Authorization", formatBearer(socialToken));
    }
  }

  let bodyPayload: BodyInit | undefined;
  if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
    bodyPayload = JSON.stringify(options.body);
  }

  const response = await fetch(endpoint, {
    method: options.method ?? "GET",
    headers,
    body: bodyPayload,
    signal: options.signal,
  });

  const contentType = response.headers.get("content-type") ?? "";
  const isJson = contentType.toLowerCase().includes("application/json");
  const parsedBody: unknown = isJson
    ? await response.json().catch(() => null)
    : await response.text().catch(() => "");

  if (!response.ok) {
    const fallbackText =
      typeof parsedBody === "string" && parsedBody.trim().length > 0
        ? parsedBody.trim()
        : response.statusText || `HTTP ${response.status}`;
    const meta = extractErrorMeta(response.status, parsedBody, fallbackText);
    throw new ApiError({
      status: response.status,
      code: meta.code,
      detail: meta.detail,
      endpoint,
      body: parsedBody,
    });
  }

  return parsedBody as T;
}

export interface ListOrdersParams {
  status?: string;
  client_id?: string;
  limit?: number;
}

export const queryKeys = {
  authMe: ["auth", "me"] as const,
  studios: ["studios"] as const,
  orders: (params?: ListOrdersParams) => ["orders", params ?? {}] as const,
  orderTrace: (orderId: string) => ["orders", orderId, "trace"] as const,
  orderCosts: (orderId: string) => ["orders", orderId, "costs"] as const,
  farmStatus: ["farm", "status"] as const,
  agentRoutes: (roleName?: string) => ["agents", "routes", roleName ?? "all"] as const,
  costsSummary: (limit?: number) => ["costs", "summary", limit ?? 100] as const,
  socialChannels: ["social", "channels"] as const,
  socialSlots: ["social", "slots"] as const,
  socialPosts: ["social", "posts"] as const,
};

/** Typed client for Lumen Studio v2 Control Plane endpoints (`/api/v1/*`, `/api/farm/*`, `/api/blobs`). */
export const studioApi = {
  healthz(options?: Omit<RequestOptions, "method" | "body">): Promise<HealthResponse> {
    return requestJson<HealthResponse>("/healthz", options);
  },

  readyz(options?: Omit<RequestOptions, "method" | "body">): Promise<ReadyResponse> {
    return requestJson<ReadyResponse>("/readyz", options);
  },

  getAuthMe(options?: Omit<RequestOptions, "method" | "body">): Promise<AuthMeResponse> {
    return requestJson<AuthMeResponse>("/api/v1/auth/me", options);
  },

  listStudios(options?: Omit<RequestOptions, "method" | "body">): Promise<StudioSummary[]> {
    return requestJson<StudioSummary[]>("/api/v1/studios", options);
  },

  createStudio(
    payload: CreateStudioPayload,
    options?: Omit<RequestOptions, "method" | "body">,
  ): Promise<StudioSummary> {
    return requestJson<StudioSummary>("/api/v1/studios", {
      ...options,
      method: "POST",
      body: payload,
    });
  },

  createStudioRevision(
    slug: string,
    payload: CreateStudioRevisionPayload,
    options?: Omit<RequestOptions, "method" | "body">,
  ): Promise<StudioRevisionResponse> {
    return requestJson<StudioRevisionResponse>(
      `/api/v1/studios/${encodeURIComponent(slug)}/revisions`,
      {
        ...options,
        method: "POST",
        body: payload,
      },
    );
  },

  listOrders(
    params: ListOrdersParams = {},
    options?: Omit<RequestOptions, "method" | "body">,
  ): Promise<OrderSummary[]> {
    const qs = buildQuery({
      status: params.status,
      client_id: params.client_id,
      limit: params.limit,
    });
    return requestJson<OrderSummary[]>(`/api/v1/orders${qs}`, options);
  },

  getOrder(
    orderId: string,
    options?: Omit<RequestOptions, "method" | "body">,
  ): Promise<OrderSummary> {
    return requestJson<OrderSummary>(`/api/v1/orders/${encodeURIComponent(orderId)}`, options);
  },

  getOrderTrace(
    orderId: string,
    options?: Omit<RequestOptions, "method" | "body">,
  ): Promise<OrderTraceResponse> {
    return requestJson<OrderTraceResponse>(
      `/api/v1/orders/${encodeURIComponent(orderId)}/trace`,
      options,
    );
  },

  getOrderCosts(
    orderId: string,
    options?: Omit<RequestOptions, "method" | "body">,
  ): Promise<OrderCostsResponse> {
    return requestJson<OrderCostsResponse>(
      `/api/v1/orders/${encodeURIComponent(orderId)}/costs`,
      options,
    );
  },

  submitOrder(
    payload: SubmitOrderPayload,
    options?: Omit<RequestOptions, "method" | "body">,
  ): Promise<OrderSummary> {
    return requestJson<OrderSummary>("/api/v1/orders", {
      ...options,
      method: "POST",
      body: payload,
    });
  },

  approveSpend(
    orderId: string,
    payload: ApproveSpendPayload,
    options?: Omit<RequestOptions, "method" | "body">,
  ): Promise<OrderSummary> {
    return requestJson<OrderSummary>(
      `/api/v1/orders/${encodeURIComponent(orderId)}/approve-spend`,
      {
        ...options,
        method: "POST",
        body: payload,
      },
    );
  },

  submitRework(
    orderId: string,
    payload: SubmitReworkPayload,
    options?: Omit<RequestOptions, "method" | "body">,
  ): Promise<SubmitReworkResponse> {
    return requestJson<SubmitReworkResponse>(
      `/api/v1/orders/${encodeURIComponent(orderId)}/rework`,
      {
        ...options,
        method: "POST",
        body: payload,
      },
    );
  },

  getAgentRoutes(
    roleName?: string,
    options?: Omit<RequestOptions, "method" | "body">,
  ): Promise<AgentRouteReport[]> {
    const qs = buildQuery({ role_name: roleName });
    return requestJson<AgentRouteReport[]>(`/api/v1/agents/routes${qs}`, options);
  },

  getCostsSummary(
    limit = 100,
    options?: Omit<RequestOptions, "method" | "body">,
  ): Promise<CostsSummaryResponse> {
    const qs = buildQuery({ limit });
    return requestJson<CostsSummaryResponse>(`/api/v1/costs/summary${qs}`, options);
  },

  getFarmStatus(options?: Omit<RequestOptions, "method" | "body">): Promise<FarmStatusResponse> {
    return requestJson<FarmStatusResponse>("/api/farm/status", options);
  },

  setResourceGate(
    payload: SetResourceGatePayload,
    options?: Omit<RequestOptions, "method" | "body">,
  ): Promise<SetResourceGateResponse> {
    return requestJson<SetResourceGateResponse>("/api/farm/gates", {
      ...options,
      method: "POST",
      body: payload,
    });
  },

  setWorkerOverride(
    workerId: string,
    payload: WorkerOverridePayload,
    options?: Omit<RequestOptions, "method" | "body">,
  ): Promise<WorkerOverrideResponse> {
    return requestJson<WorkerOverrideResponse>(
      `/api/farm/workers/${encodeURIComponent(workerId)}/override`,
      {
        ...options,
        method: "POST",
        body: payload,
      },
    );
  },

  /** Canonical CAS blob route is `/api/blobs/{sha256}` (never `/api/v1/blobs`). */
  blobUrl(sha256: string): string {
    return `/api/blobs/${encodeURIComponent(sha256)}`;
  },

  async uploadBlob(
    data: Blob | Uint8Array | ArrayBuffer,
    params: { mime?: string; expectedSha256?: string; signal?: AbortSignal } = {},
  ): Promise<BlobRefResponse> {
    const qs = buildQuery({
      mime: params.mime ?? "application/octet-stream",
      expected_sha256: params.expectedSha256,
    });
    const endpoint = `/api/blobs${qs}`;
    const headers = new Headers();
    if (currentAuth.studioToken) {
      headers.set("Authorization", formatBearer(currentAuth.studioToken));
    }
    headers.set("Content-Type", params.mime ?? "application/octet-stream");

    const body: BodyInit =
      data instanceof Blob
        ? data
        : data instanceof Uint8Array
          ? new Blob([data.slice().buffer])
          : new Blob([data]);

    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body,
      signal: params.signal,
    });
    const parsed: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const meta = extractErrorMeta(response.status, parsed, response.statusText);
      throw new ApiError({
        status: response.status,
        code: meta.code,
        detail: meta.detail,
        endpoint,
        body: parsed,
      });
    }
    return parsed as BlobRefResponse;
  },

  async downloadBlob(
    sha256: string,
    options: { signal?: AbortSignal; studioToken?: string | null } = {},
  ): Promise<Blob> {
    const endpoint = `/api/blobs/${encodeURIComponent(sha256)}`;
    const headers = new Headers();
    const token = options.studioToken !== undefined ? options.studioToken : currentAuth.studioToken;
    if (token) {
      headers.set("Authorization", formatBearer(token));
    }
    const response = await fetch(endpoint, {
      method: "GET",
      headers,
      signal: options.signal,
    });
    if (!response.ok) {
      const text = await response.text().catch(() => response.statusText);
      throw new ApiError({
        status: response.status,
        code: `http_${response.status}`,
        detail: text || `Failed to download blob ${sha256}`,
        endpoint,
      });
    }
    return response.blob();
  },
};

function normalizeSocialPath(path: string): string {
  const cleaned = path.replace(/^\/+/, "");
  return cleaned.startsWith("api/v1/") ? `/api/social/${cleaned}` : `/api/social/api/v1/${cleaned}`;
}

/** Typed client for same-origin Lumen Social proxy endpoints (`/api/social/api/v1/*`). */
export const socialApi = {
  request<T>(path: string, options: Omit<RequestOptions, "includeSocialHeader"> = {}): Promise<T> {
    return requestJson<T>(normalizeSocialPath(path), {
      ...options,
      includeSocialHeader: true,
    });
  },

  listChannels(
    options?: Omit<RequestOptions, "method" | "body" | "includeSocialHeader">,
  ): Promise<SocialChannelSummary[]> {
    return socialApi.request<SocialChannelSummary[]>("channels", options);
  },

  listSlots(
    params: { channel?: string; status?: string } = {},
    options?: Omit<RequestOptions, "method" | "body" | "includeSocialHeader">,
  ): Promise<SocialSlotSummary[]> {
    const qs = buildQuery({ channel: params.channel, status: params.status });
    return socialApi.request<SocialSlotSummary[]>(`slots${qs}`, options);
  },

  listPosts(
    params: { channel?: string; status?: string } = {},
    options?: Omit<RequestOptions, "method" | "body" | "includeSocialHeader">,
  ): Promise<SocialPostSummary[]> {
    const qs = buildQuery({ channel: params.channel, status: params.status });
    return socialApi.request<SocialPostSummary[]>(`posts${qs}`, options);
  },
};
