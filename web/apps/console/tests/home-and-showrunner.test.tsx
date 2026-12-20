import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setApiAuthSnapshot } from "../src/api/client";
import { App } from "../src/App";
import { SERVER_HUMAN_GATES } from "../src/components/ShowrunnerDrawer";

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
  window.sessionStorage.clear();
  window.localStorage.clear();
  setApiAuthSnapshot({ studioToken: null, socialToken: null });
  delete document.documentElement.dataset.material;
  document.documentElement.removeAttribute("style");
});

describe("Home Command Canvas (Slice U4)", () => {
  it("renders calm mood greeting, 3 Hero Forecast Cards, FocalPill, and Studios/Channels/Quick Actions tabs in Sandbox Preview", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    render(<App />);

    // Calm mood greeting for Gishant
    const heading = screen.getByRole("heading", { level: 1, name: /Gishant — all lanes calm/i });
    expect(heading).toHaveAttribute("data-page-heading");
    expect(heading).toHaveAttribute("data-mood-state", "calm");

    // 3 Hero Forecast Cards
    const forecastRegion = screen.getByRole("region", { name: "Production forecast cards" });
    expect(within(forecastRegion).getByRole("heading", { name: "Dailies Ready" })).toBeInTheDocument();
    expect(within(forecastRegion).getByRole("heading", { name: "Farm & Nodes" })).toBeInTheDocument();
    expect(
      within(forecastRegion).getByRole("heading", { name: "Active Orders & P0 Builds" }),
    ).toBeInTheDocument();
    expect(within(forecastRegion).getByText(/Next air:.*IST/i)).toBeInTheDocument();

    // Showcase tabs switch between Studios, Channels, Quick Actions
    expect(screen.getByTestId("showcase-studios")).toBeInTheDocument();
    expect(screen.getByText("Faceless Explainer Studio")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /Channels/i }));
    expect(screen.getByTestId("showcase-channels")).toBeInTheDocument();
    expect(screen.getByText("Pointstat")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Quick Actions" }));
    expect(screen.getByTestId("showcase-quick-actions")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Showrunner /mcp" })).toBeInTheDocument();

    // Zero network requests when in Sandbox Preview
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("renders rendering and alert gate-waiting moods dynamically from live API telemetry", async () => {
    window.sessionStorage.setItem("lumen:studio-bearer-token", "live-human-jwt");

    let farmMode: "rendering" | "alert" = "rendering";
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/auth/me") {
        return jsonResponse({
          actor_id: "gishant",
          actor_kind: "human",
          scopes: ["orders:read", "studios:read", "human:approve_spend"],
          human_gates: ["human:approve_spend"],
        });
      }
      if (url.startsWith("/api/v1/orders")) {
        return jsonResponse(
          farmMode === "rendering"
            ? [
                {
                  id: "00000000-0000-4000-8000-000000000010",
                  idempotency_key: "ord-render-1",
                  client_id: "lumen-social",
                  external_ref: "slot-1900",
                  priority: 0,
                  deadline_at: "2026-12-20T13:30:00Z",
                  status: "running",
                  active_deliverable_id: null,
                  spend_approved_by_actor: null,
                },
              ]
            : [
                {
                  id: "00000000-0000-4000-8000-000000000011",
                  idempotency_key: "ord-spend-1",
                  client_id: "lumen-social",
                  external_ref: "slot-1900",
                  priority: 1,
                  deadline_at: "2026-12-20T13:30:00Z",
                  status: "waiting_spend_approval",
                  active_deliverable_id: null,
                  spend_approved_by_actor: null,
                },
              ],
        );
      }
      if (url === "/api/farm/status") {
        return jsonResponse(
          farmMode === "rendering"
            ? {
                workers: [
                  {
                    id: "w-1",
                    name: "gpu-01",
                    status: "awake",
                    lazy_target_status: "awake",
                    os_platform: "windows",
                    capabilities: ["gpu"],
                    slots_total: { gpu: 2 },
                    slots_used: { gpu: 1 },
                    last_heartbeat_at: "2026-12-20T12:00:00Z",
                  },
                ],
                resource_gates: [],
                task_counts: { running: 2, queued: 1 },
              }
            : {
                workers: [],
                resource_gates: [
                  {
                    capability: "global:pipeline",
                    paused_until: null,
                    reason: "Operator hold",
                    updated_by: "gishant",
                    updated_at: "2026-12-20T12:00:00Z",
                  },
                ],
                task_counts: { queued: 1 },
              },
        );
      }
      if (url === "/api/v1/studios") {
        return jsonResponse([
          {
            id: "st-1",
            slug: "pointstat-studio",
            display_name: "Pointstat Studio",
            engine_plugin: "faceless-explainer",
            studio_role: "turnkey",
            active_revision_id: "rev-1",
            status: "active",
          },
        ]);
      }
      if (url.startsWith("/api/v1/agents/routes")) {
        return jsonResponse([]);
      }
      if (url.startsWith("/api/v1/costs/summary")) {
        return jsonResponse({
          total_usd: "0.420000",
          total_credit_delta: 0,
          by_billing_mode: {},
          by_reservation_state: {},
          entries: [],
        });
      }
      if (url.startsWith("/api/social/api/v1/channels")) {
        return jsonResponse([
          {
            id: "ch-1",
            slug: "pointstat",
            display_name: "Pointstat Live",
            platform: "youtube_shorts",
            status: "active",
            published_count: 12,
          },
        ]);
      }
      if (url.startsWith("/api/v1/events/stream")) {
        return sseResponse([]);
      }
      return jsonResponse({ detail: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    // 1. Rendering mood
    const first = render(<App />);
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { level: 1, name: /Gishant — 2 render\(s\) running/i }),
      ).toBeInTheDocument();
    });
    expect(screen.getByText("Pointstat Studio")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /Channels/i }));
    expect(screen.getByText("Pointstat Live")).toBeInTheDocument();
    first.unmount();

    // 2. Alert / gates waiting mood
    farmMode = "alert";
    render(<App />);
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { level: 1, name: /Gishant — \d+ gate\(s\) waiting/i }),
      ).toBeInTheDocument();
    });
  });
});

describe("Global Showrunner /mcp Drawer (Slice U4)", () => {
  it("opens via Cmd+K, displays Scoped JWT Manifest, red-locked Human Gate Wall, and executes live /mcp tools/list + tools/call", async () => {
    window.sessionStorage.setItem("lumen:studio-bearer-token", "operator-jwt-123");

    const mcpCalls: Array<{ method: string; params: Record<string, unknown> }> = [];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/auth/me") {
        return jsonResponse({
          actor_id: "gishant",
          actor_kind: "human",
          scopes: ["orders:read", "orders:write", "studios:read", "human:approve_spend"],
          human_gates: ["human:approve_spend"],
        });
      }
      if (url === "/mcp/") {
        const headers = new Headers(init?.headers);
        expect(headers.get("Authorization")).toBe("Bearer operator-jwt-123");
        expect(headers.get("Accept")).toContain("application/json");
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          id: number;
          method: string;
          params: Record<string, unknown>;
        };
        mcpCalls.push({ method: body.method, params: body.params });

        if (body.method === "tools/list") {
          return jsonResponse({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              tools: [
                { name: "list_studios", description: "List registered Production House studios." },
                { name: "get_order", description: "Inspect status for an existing order." },
                { name: "submit_rework", description: "Request P0 surgical rework." },
              ],
            },
          });
        }
        if (body.method === "tools/call") {
          const toolName = String(body.params.name ?? "");
          if (toolName === "list_studios") {
            return jsonResponse({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                structuredContent: [
                  { id: "st-1", slug: "explainer-v2", display_name: "Explainer v2", status: "active" },
                ],
              },
            });
          }
          if (toolName === "get_order") {
            return jsonResponse({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      id: (body.params.arguments as Record<string, unknown>).order_id,
                      client_id: "lumen-social",
                      status: "queued",
                      priority: 1,
                    }),
                  },
                ],
              },
            });
          }
        }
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
      if (url.startsWith("/api/v1/events/stream")) {
        return sseResponse([]);
      }
      return jsonResponse([]);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    // Wait for /api/v1/auth/me to resolve
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "gishant" })).toBeInTheDocument();
    });

    // Open global Showrunner Drawer via Cmd+K
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(screen.getByText("Showrunner /mcp Console")).toBeInTheDocument();

    // Verify Active Scoped JWT Manifest
    const manifest = screen.getByTestId("jwt-manifest");
    expect(within(manifest).getByText("gishant")).toBeInTheDocument();
    expect(within(manifest).getByText("human")).toBeInTheDocument();
    expect(within(manifest).getByText("orders:read")).toBeInTheDocument();
    expect(within(manifest).getByText("human:approve_spend")).toBeInTheDocument();

    // Verify visually red-locked Server-Side Human Gate Wall
    const gateWall = screen.getByTestId("human-gate-wall");
    expect(within(gateWall).getByText("HIDDEN FROM agent tools/list")).toBeInTheDocument();
    for (const gate of SERVER_HUMAN_GATES) {
      expect(within(gateWall).getByText(gate.scope)).toBeInTheDocument();
    }

    // Verify live POST /mcp/ tools/list completed
    await waitFor(() => {
      expect(mcpCalls.some((c) => c.method === "tools/list")).toBe(true);
    });
    const catalog = screen.getByTestId("mcp-tools-catalog");
    expect(within(catalog).getByText("list_studios")).toBeInTheDocument();
    expect(within(catalog).getByText("submit_rework")).toBeInTheDocument();

    // Run list_studios guided tool and check structured JSON receipt
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Run list_studios" }));
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-tool-receipt")).toHaveTextContent("explainer-v2");
    });

    // Switch to get_order, test UUID validation, then run valid UUID
    fireEvent.click(screen.getByRole("button", { name: "get_order" }));
    const orderIdInput = screen.getByLabelText(/order_id \(UUID\)/i);
    fireEvent.change(orderIdInput, { target: { value: "not-a-uuid" } });
    fireEvent.click(screen.getByRole("button", { name: "Run get_order" }));
    expect(screen.getByText(/order_id must be a valid UUID/i)).toBeInTheDocument();

    fireEvent.change(orderIdInput, {
      target: { value: "11111111-2222-4333-8444-555555555555" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Run get_order" }));
    });
    await waitFor(() => {
      expect(screen.getByTestId("mcp-tool-receipt")).toHaveTextContent(
        "11111111-2222-4333-8444-555555555555",
      );
    });
  });

  it("opens Showrunner Drawer via '/' shortcut outside inputs and suppresses '/' inside text inputs", () => {
    render(<App />);

    // Pressing '/' on body opens Showrunner Drawer
    fireEvent.keyDown(document.body, { key: "/" });
    expect(screen.getByText("Showrunner /mcp Console")).toBeInTheDocument();

    // Switch to get_order so an input is present, close drawer via Close button, verify '/' inside input does not hijack
    fireEvent.click(screen.getByRole("button", { name: "Close drawer" }));
    expect(screen.queryByText("Showrunner /mcp Console")).not.toBeInTheDocument();

    // Open Operator Session modal (has text input) and press '/' inside input -> Showrunner Drawer stays closed
    fireEvent.click(screen.getByRole("button", { name: "Session" }));
    const tokenInput = screen.getByLabelText("Studio Operator Bearer Token");
    fireEvent.keyDown(tokenInput, { key: "/" });
    expect(screen.queryByText("Showrunner /mcp Console")).not.toBeInTheDocument();
  });
});
