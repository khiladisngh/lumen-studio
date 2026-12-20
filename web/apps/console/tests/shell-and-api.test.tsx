import "@testing-library/jest-dom/vitest";
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SANDBOX_PREVIEW_LABEL } from "../src/api/auth";
import {
  ApiError,
  isSocialUnconfiguredError,
  setApiAuthSnapshot,
  socialApi,
  studioApi,
} from "../src/api/client";
import { selectConsoleIncidents } from "../src/api/incidents";
import { parseSseChunk, StudioSseClient } from "../src/api/sse";
import type { FarmStatusResponse, OrderSummary } from "../src/api/types";
import { App } from "../src/App";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function sseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  setApiAuthSnapshot({ studioToken: null, socialToken: null });
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.sessionStorage.clear();
  window.localStorage.clear();
  setApiAuthSnapshot({ studioToken: null, socialToken: null });
  delete document.documentElement.dataset.material;
  document.documentElement.removeAttribute("style");
});

describe("selectConsoleIncidents pure selector", () => {
  it("computes healthy, rendering, and ranked alert moods deterministically", () => {
    const healthy = selectConsoleIncidents({
      orders: [],
      farmStatus: { workers: [], resource_gates: [], task_counts: {} },
      agentRoutes: [],
    });
    expect(healthy.mood).toBe("healthy");
    expect(healthy.topIncident).toBeNull();

    const rendering = selectConsoleIncidents({
      orders: [],
      farmStatus: { workers: [], resource_gates: [], task_counts: { running: 2 } },
      agentRoutes: [],
    });
    expect(rendering.mood).toBe("rendering");
    expect(rendering.activeRenderCount).toBe(2);
    expect(rendering.topIncident).toBeNull();

    const now = new Date("2026-12-20T12:00:00Z");
    const orders: OrderSummary[] = [
      {
        id: "ord-spend",
        idempotency_key: "k1",
        client_id: "lumen-social",
        external_ref: "slot-1",
        priority: 1,
        status: "waiting_spend_approval",
        active_deliverable_id: null,
        spend_approved_by_actor: null,
      },
    ];
    const farm: FarmStatusResponse = {
      workers: [
        {
          id: "w-1",
          name: "gpu-workstation",
          status: "nimby_locked",
          lazy_target_status: "nimby_locked",
          os_platform: "windows",
          capabilities: ["gpu:render"],
          slots_total: { gpu: 1 },
          slots_used: {},
          last_heartbeat_at: now.toISOString(),
        },
      ],
      resource_gates: [
        {
          capability: "global:pipeline",
          paused_until: null,
          reason: "Manual safety halt",
          updated_by: "operator-1",
          updated_at: now.toISOString(),
        },
        {
          capability: "expired:gate",
          paused_until: "2026-12-20T11:00:00Z",
          reason: "Old pause",
          updated_by: "operator-1",
          updated_at: now.toISOString(),
        },
      ],
      task_counts: { waiting_for_capability: 1 },
    };

    const alert = selectConsoleIncidents({
      orders,
      farmStatus: farm,
      agentRoutes: [],
      now,
    });
    expect(alert.mood).toBe("alert");
    expect(alert.pendingDailiesCount).toBe(1);
    expect(alert.topIncident?.statusLabel).toBe("PIPELINE HALTED");
    expect(alert.incidents.some((inc) => inc.capability === "expired:gate")).toBe(false);
    expect(alert.incidents.some((inc) => inc.statusLabel === "NIMBY GPU YIELD")).toBe(true);
    expect(alert.incidents.some((inc) => inc.statusLabel === "SPEND APPROVAL REQUIRED")).toBe(true);
  });
});

describe("typed studioApi, socialApi, and SSE client", () => {
  it("uses canonical /api/blobs, /api/farm/*, /api/v1/*, and /api/social/api/v1/* routes with structured ApiError", async () => {
    expect(studioApi.blobUrl("abc123")).toBe("/api/blobs/abc123");

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      if (url === "/api/v1/orders?limit=10") {
        expect(headers.get("Authorization")).toBe("Bearer studio-jwt");
        return jsonResponse([]);
      }
      if (url === "/api/social/api/v1/channels") {
        expect(headers.get("Authorization")).toBe("Bearer studio-jwt");
        expect(headers.get("X-Lumen-Social-Authorization")).toBe("Bearer social-jwt");
        return jsonResponse(
          { status: "unconfigured", detail: "LUMEN_SOCIAL_UPSTREAM_URL is not configured" },
          503,
        );
      }
      return jsonResponse({ detail: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    setApiAuthSnapshot({ studioToken: "studio-jwt", socialToken: "social-jwt" });
    const orders = await studioApi.listOrders({ limit: 10 });
    expect(orders).toEqual([]);

    await expect(socialApi.listChannels()).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ApiError);
      expect(isSocialUnconfiguredError(err)).toBe(true);
      return true;
    });
  });

  it("parses SSE chunks, resumes with since_seq, and invalidates TanStack Query caches", async () => {
    const partial = parseSseChunk(
      "id: 4\nevent: order.submitted\ndata: {\"seq\":4,\"event_type\":\"order.submitted\"}\n\nid: 5\ndata: incomplete",
    );
    expect(partial.frames).toHaveLength(1);
    expect(partial.frames[0]?.id).toBe("4");
    expect(partial.remainder).toContain("id: 5");

    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const requestedUrls: string[] = [];

    let callNum = 0;
    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      callNum += 1;
      const url = typeof input === "string" ? input : input.toString();
      requestedUrls.push(url);
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe("Bearer live-token");

      if (callNum === 1) {
        return sseResponse([
          'id: 11\nevent: resource_gate.updated\ndata: {"seq":11,"correlation_id":"c1","actor_kind":"human","actor_id":"op","event_type":"resource_gate.updated","entity_type":"order","entity_id":"e1","payload":{}}\n\n',
        ]);
      }
      return new Response(null, { status: 401 });
    });

    const received: number[] = [];
    const client = new StudioSseClient({
      token: "live-token",
      fetchImpl: mockFetch,
      queryClient: qc,
      baseDelayMs: 5,
      maxDelayMs: 10,
      onEvent: (ev) => received.push(ev.seq),
    });

    client.start();
    await waitFor(() => {
      expect(requestedUrls.length).toBeGreaterThanOrEqual(2);
    });
    client.stop();

    expect(received).toEqual([11]);
    expect(requestedUrls[0]).toContain("since_seq=0");
    expect(requestedUrls[1]).toContain("since_seq=11");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["farm"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["agents"] });
  });
});

describe("AppShell navigation, View Transitions focus, and AuthProvider", () => {
  it("renders Sandbox Preview cleanly without background API calls, toggles left rail, and focuses headings on route change", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const transitionSpy = vi.fn((cb: () => void) => {
      cb();
      return { finished: Promise.resolve() };
    });
    Object.defineProperty(document, "startViewTransition", {
      value: transitionSpy,
      configurable: true,
      writable: true,
    });

    render(<App />);

    expect(screen.getAllByText(SANDBOX_PREVIEW_LABEL).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId("shell-ambient")).toHaveAttribute("data-mood", "healthy");
    expect(screen.getByTestId("shell-all-green-pill")).toHaveTextContent("All Green");
    expect(fetchSpy).not.toHaveBeenCalled();

    // Collapsible left glass rail toggle
    const expandBtn = screen.getByRole("button", { name: "Expand navigation rail" });
    expect(expandBtn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(expandBtn);
    expect(screen.getByRole("button", { name: "Collapse navigation rail" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    // Mobile floating capsule carries all 4 tabs
    const mobileNav = screen.getByRole("navigation", { name: "Mobile navigation" });
    expect(within(mobileNav).getAllByRole("link").map((el) => el.textContent)).toEqual([
      "Home",
      "Dailies",
      "Farm",
      "Publish",
    ]);

    // Navigate via desktop rail to /farm and verify View Transition + heading focus
    const desktopNav = screen.getByRole("navigation", { name: "Console sections" });
    fireEvent.click(within(desktopNav).getByRole("link", { name: "Farm & Agents" }));

    await waitFor(() => {
      expect(window.location.pathname).toBe("/farm");
    });
    expect(transitionSpy).toHaveBeenCalled();

    const heading = screen.getByRole("heading", { name: "Farm & Agents" });
    expect(heading).toHaveAttribute("data-page-heading");
    expect(heading).toHaveAttribute("tabindex", "-1");
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });

    // Cmd+K opens global Showrunner /mcp drawer
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(screen.getByText("Showrunner /mcp Console")).toBeInTheDocument();
  });

  it("authenticates via Operator Session modal, pins VocalIncidentBanner on degraded farm, and hides All Green pill", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/auth/me") {
        return jsonResponse({
          actor_id: "operator-1",
          actor_kind: "human",
          scopes: ["orders:read", "human:approve_spend"],
          human_gates: ["human:approve_spend"],
        });
      }
      if (url.startsWith("/api/v1/orders")) {
        return jsonResponse([
          {
            id: "ord-1",
            idempotency_key: "k-1",
            client_id: "lumen-social",
            external_ref: "slot-1",
            priority: 1,
            status: "waiting_spend_approval",
            active_deliverable_id: null,
            spend_approved_by_actor: null,
          },
        ]);
      }
      if (url === "/api/farm/status") {
        return jsonResponse({
          workers: [],
          resource_gates: [
            {
              capability: "global:pipeline",
              paused_until: null,
              reason: "Emergency maintenance",
              updated_by: "operator-1",
              updated_at: "2026-12-20T12:00:00Z",
            },
          ],
          task_counts: { queued: 1 },
        });
      }
      if (url.startsWith("/api/v1/agents/routes")) {
        return jsonResponse([]);
      }
      if (url.startsWith("/api/v1/costs/summary")) {
        return jsonResponse({
          total_usd: "0.250000",
          total_credit_delta: 0,
          by_billing_mode: {},
          by_reservation_state: {},
          entries: [],
        });
      }
      if (url === "/api/v1/studios") {
        return jsonResponse([]);
      }
      if (url.startsWith("/api/social/api/v1/channels")) {
        return jsonResponse(
          { status: "unconfigured", detail: "LUMEN_SOCIAL_UPSTREAM_URL is not configured" },
          503,
        );
      }
      if (url.startsWith("/api/v1/events/stream")) {
        return sseResponse([]);
      }
      return jsonResponse({ detail: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    // Open Operator Session modal from header
    fireEvent.click(screen.getByRole("button", { name: "Session" }));
    const studioInput = screen.getByLabelText("Studio Operator Bearer Token");
    fireEvent.change(studioInput, { target: { value: "demo-human-jwt" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Connect Session" }));
    });

    await waitFor(() => {
      expect(screen.getByTestId("shell-incident-banner")).toBeInTheDocument();
    });

    expect(screen.getByTestId("shell-ambient")).toHaveAttribute("data-mood", "alert");
    expect(screen.getByText("PIPELINE HALTED")).toBeInTheDocument();
    expect(screen.queryByTestId("shell-all-green-pill")).not.toBeInTheDocument();
    expect(screen.getByTestId("dailies-badge")).toHaveTextContent("1");
    expect(window.sessionStorage.getItem("lumen:studio-bearer-token")).toBe("demo-human-jwt");
  });

  it("clears stale Operator Session token drafts after Disconnect so reopening never re-persists old tokens", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/auth/me") {
        return jsonResponse({
          actor_id: "operator-1",
          actor_kind: "human",
          scopes: ["orders:read"],
          human_gates: [],
        });
      }
      if (url.startsWith("/api/v1/events/stream")) {
        return sseResponse([]);
      }
      if (url === "/api/farm/status") {
        return jsonResponse({ workers: [], resource_gates: [], task_counts: {} });
      }
      if (url.startsWith("/api/v1/costs/summary")) {
        return jsonResponse({
          total_usd: "0.000000",
          total_credit_delta: 0,
          by_billing_mode: {},
          by_reservation_state: {},
          entries: [],
        });
      }
      return jsonResponse([]);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    // 1. Connect with ephemeral studio + social tokens
    fireEvent.click(screen.getByRole("button", { name: "Session" }));
    fireEvent.change(screen.getByLabelText("Studio Operator Bearer Token"), {
      target: { value: "test-ephemeral-token" },
    });
    fireEvent.change(screen.getByLabelText("Optional Social Plane Bearer Token"), {
      target: { value: "test-social-token" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Connect Session" }));
    });
    expect(window.sessionStorage.getItem("lumen:studio-bearer-token")).toBe("test-ephemeral-token");
    expect(window.sessionStorage.getItem("lumen:social-bearer-token")).toBe("test-social-token");

    // Wait for authenticated header button ("operator-1")
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "operator-1" })).toBeInTheDocument();
    });

    // 2. Reopen modal and Disconnect
    fireEvent.click(screen.getByRole("button", { name: "operator-1" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Disconnect (Sandbox Preview)" }));
    });
    expect(window.sessionStorage.getItem("lumen:studio-bearer-token")).toBeNull();
    expect(window.sessionStorage.getItem("lumen:social-bearer-token")).toBeNull();

    // 3. Reopen modal programmatically via header "Session" button — drafts MUST be empty
    fireEvent.click(screen.getByRole("button", { name: "Session" }));
    expect(screen.getByLabelText("Studio Operator Bearer Token")).toHaveValue("");
    expect(screen.getByLabelText("Optional Social Plane Bearer Token")).toHaveValue("");

    // 4. Submitting blank Connect Session MUST keep Sandbox Preview active without re-persisting old tokens
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Connect Session" }));
    });
    expect(window.sessionStorage.getItem("lumen:studio-bearer-token")).toBeNull();
    expect(window.sessionStorage.getItem("lumen:social-bearer-token")).toBeNull();
    expect(screen.getAllByText(SANDBOX_PREVIEW_LABEL).length).toBeGreaterThanOrEqual(1);
  });
});
