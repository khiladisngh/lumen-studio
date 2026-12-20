import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setApiAuthSnapshot } from "../src/api/client";
import { App } from "../src/App";
import {
  deliveryStateTone,
  formatBackendLabel,
  formatIstAirTime,
} from "../src/pages/PublishPage";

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
  window.history.replaceState(null, "", "/publish");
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

describe("Publish & Measure formatting helpers", () => {
  it("formats IST air time and dual ET · IST for America/New_York channels", () => {
    const iso = "2026-12-21T17:00:00Z";
    const ist = formatIstAirTime(iso, "Asia/Kolkata");
    expect(ist).toContain("IST");
    expect(ist).not.toContain("ET");
    expect(ist).toContain("22:30");

    const dual = formatIstAirTime(iso, "America/New_York");
    expect(dual).toContain("ET");
    expect(dual).toContain("IST");
    expect(dual).toContain("12:00");
    expect(dual).toContain("22:30");
  });

  it("maps publisher backends and delivery states to canonical labels and tones", () => {
    expect(formatBackendLabel("postsyncer")).toBe("PostSyncer");
    expect(formatBackendLabel("direct")).toBe("Direct OAuth");
    expect(deliveryStateTone("delete_failed")).toBe("alarm");
    expect(deliveryStateTone("published")).toBe("ok");
    expect(deliveryStateTone("scheduled")).toBe("active");
    expect(deliveryStateTone("recalled")).toBe("caution");
  });
});

describe("Publish & Measure Surface (Slice U8)", () => {
  it("renders Sandbox Preview cleanly with zero fetch calls and displays audit states + SparklineChart", () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(<App />);

    expect(screen.getByRole("heading", { name: "Publish & Measure" })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();

    const publishStatusChip = container.querySelector(".publish-header-actions .publish-status-chip");
    expect(publishStatusChip).not.toBeNull();
    expect(publishStatusChip).toHaveAttribute("data-sandbox", "true");

    const ledger = screen.getByRole("list", { name: "Delivery audit ledger" });
    expect(within(ledger).getByText("SCHEDULED")).toBeInTheDocument();
    expect(within(ledger).getByText("PUBLISHED")).toBeInTheDocument();
    expect(within(ledger).getByText("DELETE_FAILED")).toBeInTheDocument();
    expect(within(ledger).getAllByText("PostSyncer").length).toBeGreaterThanOrEqual(1);
    expect(within(ledger).getAllByText("Direct OAuth").length).toBeGreaterThanOrEqual(1);
    expect(within(ledger).getByText("sc-2026w51-voyager-yt-v2")).toBeInTheDocument();
    expect(within(ledger).getAllByText("ai_disclosure_sent=true").length).toBeGreaterThanOrEqual(1);

    const alarmCard = ledger.querySelector("[data-delivery-state='DELETE_FAILED']");
    expect(alarmCard).toHaveAttribute("data-alarm", "true");

    // Pacific Time quota meters
    expect(screen.getByRole("meter", { name: /yt-main-app/i })).toBeInTheDocument();

    // Pure SVG SparklineChart
    const sparkSvg = screen.getByRole("img", { name: /Spacecount Views vs Est\. Revenue/i });
    expect(sparkSvg).toHaveAttribute("viewBox", "0 0 240 68");

    // Sunset evaluator preview
    expect(screen.getByText("RECOMMEND_SUNSET")).toBeInTheDocument();
  });

  it("drives live Delivery[] audit ledger, strict-boolean Atomic Recall, T-6h Sweep, PT Quota, Comment Reply Gate, SparklineChart, and Sunset Evaluator", async () => {
    window.sessionStorage.setItem("lumen:studio-bearer-token", "human-jwt-u8");

    const recallPayloads: Array<{ id: string; body: Record<string, unknown> }> = [];
    const commentPayloads: Array<{ id: string; body: Record<string, unknown> }> = [];
    const sweepCalls = { count: 0 };
    const sunsetCalls = { count: 0 };

    const channelId = "11111111-1111-1111-1111-111111111111";
    const slotId = "22222222-2222-2222-2222-222222222222";
    const accountId = "33333333-3333-3333-3333-333333333333";
    const deliveryId = "44444444-4444-4444-4444-444444444444";
    const failedDelId = "55555555-5555-5555-5555-555555555555";
    const commentId = "66666666-6666-6666-6666-666666666666";

    const deliveriesState = [
      {
        id: deliveryId,
        slot_id: slotId,
        channel_id: channelId,
        social_account_id: accountId,
        dailies_review_id: "rev-live-1",
        publisher_backend: "postsyncer",
        platform: "youtube",
        post_type: "youtube_short",
        idempotency_key: "live-idem-yt-01",
        state: "scheduled",
        scheduled_for: "2026-12-21T17:00:00Z",
        remote_post_id: "ps_live_001",
        remote_url: null,
        title: "Live Orbital Comparison",
        ai_disclosure_sent: true,
        last_error: null,
      },
      {
        id: failedDelId,
        slot_id: slotId,
        channel_id: channelId,
        social_account_id: accountId,
        dailies_review_id: "rev-live-1",
        publisher_backend: "direct",
        platform: "instagram",
        post_type: "instagram_reel",
        idempotency_key: "live-idem-ig-02",
        state: "delete_failed",
        scheduled_for: "2026-12-21T17:00:00Z",
        remote_post_id: "ig_live_901",
        remote_url: null,
        title: "Live Orbital Comparison Reel",
        ai_disclosure_sent: false,
        last_error: "Remote delete timed out",
      },
    ];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me") {
        return jsonResponse({
          actor_id: "gishant",
          actor_kind: "human",
          scopes: ["orders:read", "studios:read"],
          human_gates: ["human:public_reply", "human:approve_dailies"],
        });
      }
      if (url === "/api/farm/status") {
        return jsonResponse({ workers: [], resource_gates: [], task_counts: {} });
      }
      if (url.startsWith("/api/v1/events/stream")) {
        return sseResponse([]);
      }
      if (url === "/api/social/api/v1/channels" && method === "GET") {
        return jsonResponse([
          {
            id: channelId,
            slug: "spacecount",
            display_name: "Spacecount Live",
            platform: "youtube",
            status: "active",
            lifecycle_state: "active",
            timezone: "America/New_York",
            publisher_backend: "postsyncer",
            published_count: 11,
            ai_disclosure_default: true,
            draft_mode: false,
          },
        ]);
      }
      if (url.startsWith(`/api/social/api/v1/slots?channel_id=${channelId}`) && method === "GET") {
        return jsonResponse([
          {
            id: slotId,
            channel_id: channelId,
            slot_key: "2026-12-21-1200-et",
            scheduled_for: "2026-12-21T17:00:00Z",
            hold_state: "booked",
            target_platforms: ["youtube", "instagram"],
          },
        ]);
      }
      if (url.startsWith(`/api/social/api/v1/accounts?channel_id=${channelId}`) && method === "GET") {
        return jsonResponse([
          {
            id: accountId,
            channel_id: channelId,
            platform: "youtube",
            provider: "postsyncer",
            external_account_id: "UC-live-sc",
            display_name: "Spacecount Live",
            handle: "@spacecount_live",
            oauth_app_key: "yt-prod-key",
            status: "connected",
            ai_disclosure_default: true,
            token_expires_at: null,
            last_checked_at: null,
            last_error: null,
          },
        ]);
      }
      if (url.startsWith(`/api/social/api/v1/deliveries?slot_id=${slotId}`) && method === "GET") {
        return jsonResponse(deliveriesState);
      }
      if (
        url === `/api/social/api/v1/deliveries/${deliveryId}/atomic-recall` &&
        method === "POST"
      ) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        recallPayloads.push({ id: deliveryId, body });
        deliveriesState[0] = { ...deliveriesState[0]!, state: "recalled" };
        return jsonResponse({
          delivery: deliveriesState[0],
          slot_hold_state: "released",
          slot_scheduled_for: "2026-12-21T17:00:00Z",
        });
      }
      if (
        url === `/api/social/api/v1/deliveries/${failedDelId}/atomic-recall` &&
        method === "POST"
      ) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        recallPayloads.push({ id: failedDelId, body });
        deliveriesState[1] = { ...deliveriesState[1]!, state: "recalled", last_error: null };
        return jsonResponse({
          delivery: deliveriesState[1],
          slot_hold_state: "released",
          slot_scheduled_for: "2026-12-21T17:00:00Z",
        });
      }
      if (url === "/api/social/api/v1/slots/t6h-sweep" && method === "POST") {
        sweepCalls.count += 1;
        return jsonResponse({
          released_count: 2,
          released_slots: [],
        });
      }
      if (url === "/api/social/api/v1/quota/summary" && method === "GET") {
        return jsonResponse({
          bucket_date_pt: "2026-12-20",
          buckets: [
            {
              oauth_app_key: "yt-prod-key",
              bucket_name: "youtube_data_units",
              used: 4200,
              limit: 10000,
              remaining: 5800,
            },
          ],
        });
      }
      if (
        url === `/api/social/api/v1/comments/${commentId}/approve-reply` &&
        method === "POST"
      ) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        commentPayloads.push({ id: commentId, body });
        return jsonResponse({
          id: commentId,
          channel_id: channelId,
          social_account_id: accountId,
          platform: "youtube",
          remote_thread_id: "thread-live-1",
          remote_post_id: "ps_live_001",
          author_name: "viewer_one",
          comment_text: "Question from viewer",
          reply_draft_text: String(body.reply_text ?? ""),
          reply_status: body.approved === true ? "replied" : "ignored",
          approved_by_actor: "gishant",
          approved_at: "2026-12-20T10:00:00Z",
        });
      }
      if (
        url.startsWith(`/api/social/api/v1/analytics/summary?channel_id=${channelId}`) &&
        method === "GET"
      ) {
        return jsonResponse({
          channel_id: channelId,
          slug: "spacecount",
          lifecycle_state: "active",
          snapshot_count: 8,
          total_views: 312_500,
          total_likes: 18_400,
          total_comments: 920,
          total_shares: 3_110,
          total_estimated_revenue_usd: "294.75",
        });
      }
      if (url === "/api/social/api/v1/analytics/sunset-candidates" && method === "POST") {
        sunsetCalls.count += 1;
        return jsonResponse({
          evaluations: {
            [channelId]: {
              recommend_sunset: true,
              reason: "three_consecutive_loss_months",
              days_live: 95,
              trending_toward_monetization: false,
              consecutive_loss_months: 3,
              details: "Channel spent more than it earned for 3 consecutive months.",
            },
          },
        });
      }
      return jsonResponse([]);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    // Wait for authenticated operator + live deliveries to mount (4 chained queries)
    await waitFor(
      () => {
        expect(screen.getByRole("button", { name: "gishant" })).toBeInTheDocument();
        expect(screen.getByText("live-idem-yt-01")).toBeInTheDocument();
      },
      { timeout: 5000 },
    );

    // Verify Delivery audit ledger metadata & vermilion DELETE_FAILED alarm
    const ledger = screen.getByRole("list", { name: "Delivery audit ledger" });
    expect(within(ledger).getByText("SCHEDULED")).toBeInTheDocument();
    expect(within(ledger).getByText("DELETE_FAILED")).toBeInTheDocument();
    expect(within(ledger).getByText("Remote delete timed out")).toBeInTheDocument();
    expect(within(ledger).getByText("ai_disclosure_sent=true")).toBeInTheDocument();
    expect(within(ledger).getByText("ai_disclosure_sent=false")).toBeInTheDocument();

    // 1. Atomic Recall with strict boolean delete_remote=false (uncheck first)
    const deleteRemoteCheckbox = screen.getByLabelText(`Delete remote post for ${deliveryId}`);
    expect(deleteRemoteCheckbox).toBeChecked();
    fireEvent.click(deleteRemoteCheckbox);
    expect(deleteRemoteCheckbox).not.toBeChecked();

    vi.useFakeTimers();
    const recallBtn1 = screen.getByRole("button", { name: `Atomic Recall ${deliveryId}` });
    fireEvent.pointerDown(recallBtn1, { button: 0, pointerType: "mouse" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2050);
    });
    vi.useRealTimers();

    await waitFor(() => {
      expect(recallPayloads.length).toBe(1);
    });
    expect(recallPayloads[0]?.id).toBe(deliveryId);
    expect(recallPayloads[0]?.body.delete_remote).toBe(false);
    expect(typeof recallPayloads[0]?.body.delete_remote).toBe("boolean");

    // 2. Atomic Recall retry on DELETE_FAILED with strict boolean delete_remote=true
    const recallBtn2 = screen.getByRole("button", { name: `Atomic Recall ${failedDelId}` });
    await waitFor(() => {
      expect(recallBtn2).toBeEnabled();
    });
    vi.useFakeTimers();
    fireEvent.pointerDown(recallBtn2, { button: 0, pointerType: "mouse" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2050);
    });
    vi.useRealTimers();

    await waitFor(() => {
      expect(recallPayloads.length).toBe(2);
    });
    expect(recallPayloads[1]?.id).toBe(failedDelId);
    expect(recallPayloads[1]?.body.delete_remote).toBe(true);
    expect(typeof recallPayloads[1]?.body.delete_remote).toBe("boolean");

    // 3. Run T-6h Sweep
    fireEvent.click(screen.getByRole("button", { name: "Run T-6h Sweep" }));
    await waitFor(() => {
      expect(sweepCalls.count).toBe(1);
      expect(screen.getByText(/Last T-6h sweep released 2 slot\(s\)\./i)).toBeInTheDocument();
    });

    // 4. Pacific Time Quota Meter
    const quotaMeter = screen.getByRole("meter", { name: /yt-prod-key/i });
    expect(quotaMeter).toHaveAttribute("aria-valuenow", "4200");
    expect(quotaMeter).toHaveAttribute("aria-valuemax", "10000");
    expect(screen.getByText(/PT Date: 2026-12-20/)).toBeInTheDocument();

    // 5. Comment Reply Human Gate (strict boolean approved=true AND approved=false)
    fireEvent.change(screen.getByLabelText("Comment Thread ID (UUID)"), {
      target: { value: commentId },
    });
    fireEvent.change(screen.getByLabelText("Public Reply Text"), {
      target: { value: "Verified from NASA JPL telemetry." },
    });

    vi.useFakeTimers();
    const approveCommentBtn = screen.getByRole("button", { name: /Hold to Approve Direct Reply/i });
    fireEvent.pointerDown(approveCommentBtn, { button: 0, pointerType: "mouse" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2050);
    });
    vi.useRealTimers();

    await waitFor(() => {
      expect(commentPayloads.length).toBe(1);
    });
    expect(commentPayloads[0]?.body.approved).toBe(true);
    expect(typeof commentPayloads[0]?.body.approved).toBe("boolean");

    const rejectCommentBtn = screen.getByRole("button", { name: "Reject Direct Reply" });
    await waitFor(() => {
      expect(rejectCommentBtn).toBeEnabled();
    });
    fireEvent.click(rejectCommentBtn);
    await waitFor(() => {
      expect(commentPayloads.length).toBe(2);
    });
    expect(commentPayloads[1]?.body.approved).toBe(false);
    expect(typeof commentPayloads[1]?.body.approved).toBe("boolean");

    // 6. Analytics KPI + SparklineChart + 90-Day / 3-Loss-Month Sunset Evaluator
    expect(screen.getAllByText("312.5K").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("$294.75").length).toBeGreaterThanOrEqual(2);
    const sparkSvg = screen.getByRole("img", { name: /Spacecount Live Views vs Est\. Revenue/i });
    expect(sparkSvg.querySelector("title")?.textContent).toBe(
      "Spacecount Live Views vs Est. Revenue",
    );

    fireEvent.click(screen.getByRole("button", { name: "Evaluate Sunset Candidates" }));
    await waitFor(() => {
      expect(sunsetCalls.count).toBe(1);
      expect(screen.getByText("RECOMMEND_SUNSET")).toBeInTheDocument();
    });
    expect(screen.getByText("three_consecutive_loss_months")).toBeInTheDocument();
    expect(screen.getByText(/Days live: 95d \/ 90d/)).toBeInTheDocument();
    expect(screen.getByText(/Loss streak: 3 \/ 3 mo/)).toBeInTheDocument();
  });

  it("falls back cleanly to Sandbox Preview when Social proxy returns 503 unconfigured", async () => {
    window.sessionStorage.setItem("lumen:studio-bearer-token", "human-jwt-u8");

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/v1/auth/me") {
        return jsonResponse({
          actor_id: "gishant",
          actor_kind: "human",
          scopes: ["orders:read"],
          human_gates: [],
        });
      }
      if (url === "/api/farm/status") {
        return jsonResponse({ workers: [], resource_gates: [], task_counts: {} });
      }
      if (url.startsWith("/api/v1/events/stream")) {
        return sseResponse([]);
      }
      if (url.startsWith("/api/social/")) {
        return jsonResponse(
          { status: "unconfigured", detail: "LUMEN_SOCIAL_UPSTREAM_URL is not configured" },
          503,
        );
      }
      return jsonResponse([]);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    await waitFor(
      () => {
        expect(screen.getByText(/Social Proxy Unconfigured \(503\)/i)).toBeInTheDocument();
      },
      { timeout: 5000 },
    );
    expect(screen.getByText("sc-2026w51-voyager-yt-v2")).toBeInTheDocument();
  });

  it("applies U4 polish on Home: centered status chip carries home-status-chip class and data-sandbox marker", () => {
    window.history.replaceState(null, "", "/");
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(<App />);

    const chip = container.querySelector(".home-command-stage .home-status-chip");
    expect(chip).not.toBeNull();
    expect(chip).toHaveAttribute("data-sandbox", "true");
  });
});
