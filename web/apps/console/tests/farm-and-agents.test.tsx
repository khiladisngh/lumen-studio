import "@testing-library/jest-dom/vitest";
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SANDBOX_PREVIEW_LABEL } from "../src/api/auth";
import { setApiAuthSnapshot } from "../src/api/client";
import { App } from "../src/App";
import {
  buildGateLanes,
  createSandboxFarmBundle,
  formatGateCountdownIst,
} from "../src/pages/FarmPage";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function sseResponse(): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function renderFarmApp(queryClient?: QueryClient) {
  window.history.replaceState(null, "", "/farm");
  const qc =
    queryClient ??
    new QueryClient({
      defaultOptions: {
        queries: { retry: false, refetchOnWindowFocus: false },
      },
    });
  return render(<App queryClient={qc} />);
}

function holdConfirm(button: HTMLElement, durationMs = 2000) {
  fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
  act(() => {
    vi.advanceTimersByTime(durationMs);
  });
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  setApiAuthSnapshot({ studioToken: null, socialToken: null });
  window.history.replaceState(null, "", "/farm");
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

describe("FarmPage pure helpers & Sandbox Preview surface", () => {
  it("merges canonical resource_gates with active pauses and renders Sandbox Preview with zero network calls", () => {
    const now = new Date("2026-12-20T12:00:00Z");
    const lanes = buildGateLanes(
      [
        {
          capability: "flow:engine",
          paused_until: "2026-12-20T14:00:00Z",
          reason: "Cooldown",
          updated_by: "gishant",
          updated_at: now.toISOString(),
        },
      ],
      now,
    );
    expect(lanes.map((l) => l.capability)).toEqual([
      "global:pipeline",
      "flow:engine",
      "model:mode_a",
    ]);
    expect(lanes.find((l) => l.capability === "flow:engine")?.paused).toBe(true);
    expect(lanes.find((l) => l.capability === "global:pipeline")?.paused).toBe(false);
    expect(formatGateCountdownIst("2026-12-20T14:00:00Z", now)).toContain("IST");

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    renderFarmApp();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId("farm-sandbox-banner")).toHaveTextContent(SANDBOX_PREVIEW_LABEL);

    // Worker cluster lamps and segmented slot meters
    const andromeda = screen.getByTestId("worker-card-andromeda-rtx3070");
    expect(andromeda).toHaveTextContent("NIMBY_LOCKED");
    expect(within(andromeda).getByRole("meter", { name: "GPU slots" })).toBeInTheDocument();
    expect(within(andromeda).getByRole("meter", { name: "CPU slots" })).toBeInTheDocument();
    expect(within(andromeda).getByRole("meter", { name: "AGY slots" })).toBeInTheDocument();

    expect(screen.getByTestId("worker-card-pinwheel-control")).toHaveTextContent("AWAKE");
    expect(screen.getByTestId("worker-card-render-blade-02")).toHaveTextContent("OFFLINE");

    // PG19 DAG running task carries snake-travel status attribute & lease/attempt badges
    const runningNode = screen.getByTestId("dag-node-blender_plate");
    expect(runningNode).toHaveAttribute("data-task-status", "running");
    expect(runningNode).toHaveTextContent("epoch #2");
    expect(runningNode).toHaveTextContent("attempt 1/3");

    // Switching to waiting_spend_approval order reveals Paid Spend Human Gate Card
    fireEvent.click(screen.getByTestId("order-select-ord-dr-0052"));
    expect(screen.getByTestId("paid-spend-gate-card")).toHaveTextContent(
      "HUMAN GATE: human:approve_spend",
    );

    // omp modelRoles + Cross-Mode Spillover: BLOCKED + Mode A vs Mode B Cost Ledger
    expect(screen.getByTestId("route-card-showrunner_plan")).toHaveTextContent("Mode B CLI");
    expect(screen.getByTestId("route-card-visual_polish")).toHaveTextContent(
      "BILLING BOUNDARY BLOCKED",
    );
    expect(screen.getByTestId("billing-boundary-lock")).toHaveTextContent(
      "Cross-Mode Spillover: BLOCKED",
    );
    expect(screen.getByTestId("mode-a-summary")).toHaveTextContent("$0.3960");
    expect(screen.getByTestId("mode-a-summary")).toHaveTextContent("$0.3120");
    expect(screen.getByTestId("mode-b-summary")).toHaveTextContent("$0.0000");

    const ledgerTable = screen.getByRole("table", { name: "Mode A and Mode B cost ledger" });
    expect(
      within(ledgerTable).getAllByText("deepseek-reasoner", { exact: false }).length,
    ).toBeGreaterThanOrEqual(1);
    expect(within(ledgerTable).getAllByText("settled").length).toBeGreaterThanOrEqual(1);
    expect(within(ledgerTable).getByText("reserved")).toBeInTheDocument();
    expect(within(ledgerTable).getByText("voided")).toBeInTheDocument();
  });
});

describe("FarmPage live API mutations: Force Awake, Resource Gates, Paid Spend Gate, and DAG P0 Rewind", () => {
  function setupLiveFarmMock() {
    const bundle = createSandboxFarmBundle(new Date("2026-12-20T12:00:00Z"));
    const overrideCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const gateCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const spendCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const reworkCalls: Array<{ url: string; body: Record<string, unknown> }> = [];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const parsedBody =
        typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};

      if (url === "/api/v1/auth/me") {
        return jsonResponse({
          actor_id: "gishant",
          actor_kind: "human",
          scopes: ["orders:read", "farm:write", "human:approve_spend"],
          human_gates: ["human:approve_spend"],
        });
      }
      if (url.startsWith("/api/v1/events/stream")) return sseResponse();
      if (url === "/api/farm/status" && method === "GET") return jsonResponse(bundle.farm);
      if (url.startsWith("/api/v1/agents/routes")) return jsonResponse(bundle.routes);
      if (url.startsWith("/api/v1/costs/summary")) return jsonResponse(bundle.costs);
      if (url.startsWith("/api/social/api/v1/channels")) return jsonResponse([]);

      if (url.startsWith("/api/v1/orders") && url.endsWith("/trace") && method === "GET") {
        const orderId = url.split("/")[4]!;
        const trace = bundle.traces[orderId];
        return trace ? jsonResponse(trace) : jsonResponse({ detail: "Not found" }, 404);
      }
      if (url.startsWith("/api/v1/orders") && method === "GET") {
        return jsonResponse(bundle.orders);
      }

      if (url.startsWith("/api/farm/workers/") && url.endsWith("/override") && method === "POST") {
        overrideCalls.push({ url, body: parsedBody });
        return jsonResponse({
          id: "wk-andromeda-3070",
          name: "andromeda-rtx3070",
          status: "awake",
          lazy_target_status: parsedBody.lazy_target_status,
        });
      }

      if (url === "/api/farm/gates" && method === "POST") {
        gateCalls.push({ url, body: parsedBody });
        return jsonResponse({
          capability: parsedBody.capability,
          paused: parsedBody.paused,
          paused_until: null,
          reason: parsedBody.reason ?? "",
          updated_by: "gishant",
        });
      }

      if (url.endsWith("/approve-spend") && method === "POST") {
        spendCalls.push({ url, body: parsedBody });
        return jsonResponse({
          ...bundle.orders[1],
          status: parsedBody.approved ? "running" : "canceled",
          spend_approved_by_actor: parsedBody.approved ? "gishant" : null,
        });
      }

      if (url.endsWith("/rework") && method === "POST") {
        reworkCalls.push({ url, body: parsedBody });
        return jsonResponse({
          order_id: "ord-ps-0014",
          rewound_task_ids: ["tsk-ps-2", "tsk-ps-3", "tsk-ps-4"],
        });
      }

      return jsonResponse({ detail: "Not found" }, 404);
    });

    vi.stubGlobal("fetch", fetchMock);
    window.sessionStorage.setItem("lumen:studio-bearer-token", "human-farm-jwt");
    setApiAuthSnapshot({ studioToken: "human-farm-jwt", socialToken: null });

    return { overrideCalls, gateCalls, spendCalls, reworkCalls };
  }

  it("executes Force Awake worker override and strict-boolean Pause/Resume resource_gates via HoldToConfirmButton", async () => {
    const { overrideCalls, gateCalls } = setupLiveFarmMock();
    renderFarmApp();

    await waitFor(() => {
      expect(screen.getByTestId("worker-card-andromeda-rtx3070")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("farm-sandbox-banner")).not.toBeInTheDocument();

    vi.useFakeTimers();

    // 1. Hold-to-Confirm Force Awake on NIMBY_LOCKED andromeda-rtx3070
    const forceBtn = screen.getByRole("button", { name: /Force Awake · andromeda-rtx3070/i });
    // Early release (500ms) must NOT trigger API call
    fireEvent.pointerDown(forceBtn, { button: 0, pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    fireEvent.pointerUp(forceBtn, { button: 0, pointerType: "mouse" });
    expect(overrideCalls).toHaveLength(0);

    // Full 2.0s hold commits POST /api/farm/workers/{id}/override
    holdConfirm(forceBtn, 2000);
    await act(async () => {
      await Promise.resolve();
    });
    expect(overrideCalls).toHaveLength(1);
    expect(overrideCalls[0]?.url).toBe("/api/farm/workers/wk-andromeda-3070/override");
    expect(overrideCalls[0]?.body).toEqual({ lazy_target_status: "awake" });

    // 2. Resume paused flow:engine gate -> strict boolean paused: false
    const resumeGateBtn = screen.getByRole("button", { name: /Resume flow:engine/i });
    holdConfirm(resumeGateBtn, 2000);
    await act(async () => {
      await Promise.resolve();
    });
    expect(gateCalls).toHaveLength(1);
    expect(gateCalls[0]?.url).toBe("/api/farm/gates");
    expect(gateCalls[0]?.body.capability).toBe("flow:engine");
    expect(gateCalls[0]?.body.paused).toBe(false);
    expect(typeof gateCalls[0]?.body.paused).toBe("boolean");

    // 3. Pause open global:pipeline gate -> strict boolean paused: true
    fireEvent.change(screen.getByLabelText("Reason for global:pipeline"), {
      target: { value: "Maintenance window" },
    });
    const pauseGlobalBtn = screen.getByRole("button", { name: /Pause global:pipeline/i });
    holdConfirm(pauseGlobalBtn, 2000);
    await act(async () => {
      await Promise.resolve();
    });
    expect(gateCalls).toHaveLength(2);
    expect(gateCalls[1]?.body.capability).toBe("global:pipeline");
    expect(gateCalls[1]?.body.paused).toBe(true);
    expect(typeof gateCalls[1]?.body.paused).toBe("boolean");
    expect(gateCalls[1]?.body.reason).toBe("Maintenance window");
  });

  it("commits Paid Spend Gate strict-boolean approve-spend and 1-click DAG Rewind Step (P0)", async () => {
    const { spendCalls, reworkCalls } = setupLiveFarmMock();
    renderFarmApp();

    // Wait for initial running order DAG trace to render
    await waitFor(() => {
      expect(screen.getByTestId("dag-node-blender_plate")).toBeInTheDocument();
    });

    // 1. 1-click Rewind Step (P0) on blender_plate task
    fireEvent.change(screen.getByLabelText("P0 rewind step note"), {
      target: { value: "Re-render lighting pass with updated camera lens." },
    });
    const blenderNode = screen.getByTestId("dag-node-blender_plate");
    await act(async () => {
      fireEvent.click(within(blenderNode).getByRole("button", { name: "Rewind Step (P0)" }));
    });

    await waitFor(() => {
      expect(reworkCalls).toHaveLength(1);
    });
    expect(reworkCalls[0]?.url).toBe("/api/v1/orders/ord-ps-0014/rework");
    expect(reworkCalls[0]?.body.target_step_key).toBe("blender_plate");
    expect(reworkCalls[0]?.body.note).toBe("Re-render lighting pass with updated camera lens.");
    expect(screen.getByTestId("farm-action-receipt")).toHaveTextContent(
      "P0 Rewind Dispatched: blender_plate",
    );

    // 2. Switch to waiting_spend_approval order and Hold-to-Confirm Approve Paid Spend (strict boolean)
    fireEvent.click(screen.getByTestId("order-select-ord-dr-0052"));
    await waitFor(() => {
      expect(screen.getByTestId("paid-spend-gate-card")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("Spend approval note"), {
      target: { value: "Approved hero clip spend within $1.50 cap." },
    });

    vi.useFakeTimers();
    const approveSpendBtn = screen.getByRole("button", { name: "Approve Paid Spend" });
    holdConfirm(approveSpendBtn, 2000);
    await act(async () => {
      await Promise.resolve();
    });

    expect(spendCalls).toHaveLength(1);
    expect(spendCalls[0]?.url).toBe("/api/v1/orders/ord-dr-0052/approve-spend");
    expect(spendCalls[0]?.body.approved).toBe(true);
    expect(typeof spendCalls[0]?.body.approved).toBe("boolean");
    expect(spendCalls[0]?.body.note).toBe("Approved hero clip spend within $1.50 cap.");
  });

  it("reads canonical live mode_a_api / mode_b_sub cost buckets, styles Mode A caution tone, and renders paused blocked_gates without error", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/auth/me") {
        return jsonResponse({
          actor_id: "gishant",
          actor_kind: "human",
          scopes: ["orders:read", "farm:write"],
          human_gates: [],
        });
      }
      if (url.startsWith("/api/v1/events/stream")) return sseResponse();
      if (url === "/api/farm/status") {
        return jsonResponse({ workers: [], resource_gates: [], task_counts: {} });
      }
      if (url.startsWith("/api/v1/orders")) return jsonResponse([]);
      if (url.startsWith("/api/social/api/v1/channels")) return jsonResponse([]);
      if (url.startsWith("/api/v1/agents/routes")) {
        return jsonResponse([
          {
            role_name: "research_mode_a",
            status: "ready",
            allow_cross_mode_fallback: false,
            max_usd: "0.5000",
            resolved: {
              billing_mode: "mode_a_api",
              provider: "DeepSeek",
              model_id: "deepseek-reasoner",
              is_fallback: false,
              fallback_index: 0,
            },
          },
          {
            role_name: "paused_visual_lane",
            status: "paused",
            blocked_gates: ["flow:engine", "global:pipeline"],
            resolved: null,
          },
        ]);
      }
      if (url.startsWith("/api/v1/costs/summary")) {
        return jsonResponse({
          total_usd: "0.7500",
          total_credit_delta: 0,
          by_billing_mode: {
            mode_a_api: {
              total_usd: "0.7500",
              settled_usd: "0.5000",
              reserved_usd: "0.2500",
              voided_usd: "0.1000",
              credit_delta: 0,
              entry_count: 4,
            },
            mode_b_sub: {
              total_usd: "0.0000",
              settled_usd: "0.0000",
              reserved_usd: "0.0000",
              voided_usd: "0.0000",
              credit_delta: 0,
              entry_count: 7,
            },
          },
          by_reservation_state: {},
          entries: [],
        });
      }
      return jsonResponse({ detail: "Not found" }, 404);
    });

    vi.stubGlobal("fetch", fetchMock);
    window.sessionStorage.setItem("lumen:studio-bearer-token", "human-farm-jwt");
    setApiAuthSnapshot({ studioToken: "human-farm-jwt", socialToken: null });

    renderFarmApp();

    await waitFor(() => {
      expect(screen.getByTestId("route-card-research_mode_a")).toBeInTheDocument();
    });

    // Mode A live billing_mode ("mode_a_api") gets caution tone pill
    const modeARoute = screen.getByTestId("route-card-research_mode_a");
    expect(within(modeARoute).getByText("Mode A API")).toHaveAttribute("data-tone", "caution");

    // Paused route with blocked_gates and NO error string renders blocked gates clearly
    const pausedRoute = screen.getByTestId("route-card-paused_visual_lane");
    expect(pausedRoute).toHaveTextContent("PAUSED");
    expect(pausedRoute).toHaveTextContent("flow:engine");
    expect(pausedRoute).toHaveTextContent("global:pipeline");

    // Live by_billing_mode keys ("mode_a_api" and "mode_b_sub") populate summary cards
    expect(screen.getByTestId("mode-a-summary")).toHaveTextContent("$0.7500");
    expect(screen.getByTestId("mode-a-summary")).toHaveTextContent("4 entry(s)");
    expect(screen.getByTestId("mode-b-summary")).toHaveTextContent("$0.0000");
    expect(screen.getByTestId("mode-b-summary")).toHaveTextContent("7 entry(s)");
  });
});
