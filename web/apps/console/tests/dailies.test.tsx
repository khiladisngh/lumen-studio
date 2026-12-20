import "@testing-library/jest-dom/vitest";
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SANDBOX_PREVIEW_LABEL } from "../src/api/auth";
import { setApiAuthSnapshot } from "../src/api/client";
import { App } from "../src/App";
import {
  computeAssetDiffs,
  createSandboxDailiesFixtures,
  groupDailiesByPublishablePost,
  requiresFirstFiveGate,
  type DailiesReviewRecord,
} from "../src/pages/DailiesPage";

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

function makeLiveDailiesFixture(): DailiesReviewRecord[] {
  const base = createSandboxDailiesFixtures(new Date("2026-12-20T12:00:00Z"));
  const psV3 = base[0]!;
  const psV2: DailiesReviewRecord = {
    ...psV3,
    id: "rev-ps-ep14-v2",
    deliverable_version: 2,
    deliverable_digest_sha256: psV3.previous_version!.deliverable_digest_sha256,
    card: {
      ...psV3.card,
      deliverable_version: 2,
      deliverable_digest_sha256: psV3.previous_version!.deliverable_digest_sha256,
      assets: psV3.previous_version!.assets,
    },
    previous_version: null,
  };
  return [psV2, psV3, base[1]!, base[2]!];
}

function renderDailiesApp(queryClient?: QueryClient) {
  window.history.replaceState(null, "", "/dailies");
  const qc =
    queryClient ??
    new QueryClient({
      defaultOptions: {
        queries: { retry: false, refetchOnWindowFocus: false },
      },
    });
  return render(<App queryClient={qc} />);
}

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  setApiAuthSnapshot({ studioToken: null, socialToken: null });
  window.history.replaceState(null, "", "/dailies");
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

describe("Dailies pure domain helpers", () => {
  it("enforces 1 Card = 1 Publishable Post grouping and preserves vN-1 asset diffs", () => {
    const raw = makeLiveDailiesFixture();
    // Raw contains 4 rows (v2 + v3 for the same slot_id plus 2 other posts) -> strictly 3 grouped cards
    const grouped = groupDailiesByPublishablePost(raw);
    expect(grouped).toHaveLength(3);

    const psPost = grouped.find((g) => g.active.card.channel_slug === "pointstat");
    expect(psPost?.active.deliverable_version).toBe(3);
    expect(psPost?.previousVersion?.deliverable_version).toBe(2);

    const diff = computeAssetDiffs(psPost!.active.card.assets, psPost!.previousVersion!.assets);
    expect(diff.changedCount).toBe(1);
    expect(diff.identicalCount).toBe(1);

    const dellaPost = grouped.find((g) => g.active.card.channel_slug === "della-rook");
    expect(dellaPost?.active.card.assets).toHaveLength(19);
    expect(requiresFirstFiveGate(dellaPost!.active, 2)).toBe(true);
    expect(requiresFirstFiveGate(psPost!.active, 14)).toBe(false);
    expect(requiresFirstFiveGate({ ...psPost!.active, first_five_approved: false }, 14)).toBe(true);
  });
});

describe("DailiesPage Sandbox Preview, filmstrip targeting, and Compare overlay", () => {
  it("renders Sandbox Preview 1 Card = 1 Post queue with CardStack carousel, CAS blob path, filmstrip targeting, and C Compare toggle", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    renderDailiesApp();

    // Zero network requests in Sandbox Preview
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId("dailies-sandbox-banner")).toHaveTextContent(SANDBOX_PREVIEW_LABEL);

    // 1 Card = 1 Post queue renders 3 cards; 18-Slide Carousel uses CardStack plates
    const queueList = screen.getByTestId("dailies-queue-list");
    expect(within(queueList).getByTestId("queue-card-rev-ps-ep14-v3")).toBeInTheDocument();
    const carouselCard = within(queueList).getByTestId("queue-card-rev-dr-w52-v2");
    expect(carouselCard).toHaveTextContent("18-Slide Carousel");
    expect(carouselCard).toHaveTextContent("v002");
    expect(carouselCard).toHaveTextContent("First-5 Gate");
    expect(carouselCard.querySelector('[data-stack-plate="1"]')).toBeInTheDocument();
    expect(carouselCard.querySelector('[data-stack-plate="2"]')).toBeInTheDocument();

    // Canonical CAS blob URL uses /api/blobs/{sha256} and NEVER /api/v1/blobs/
    const blobRoute = screen.getByTestId("active-blob-url").textContent ?? "";
    expect(blobRoute).toMatch(/^\/api\/blobs\/[0-9a-f]{64}$/);
    expect(blobRoute).not.toContain("/api/v1/blobs/");

    // Live 1-line predictive consequence strip updates on hover/focus across all dock actions
    const actionDock = screen.getByRole("region", { name: "Dailies decision dock" });
    const approveBtn = within(actionDock).getByRole("button", { name: /^Approve\b/i });
    const editBtn = within(actionDock).getByRole("button", { name: /Pin Edit/i });
    const compareBtn = within(actionDock).getByRole("button", { name: /Compare/i });
    const recallBtn = within(actionDock).getByRole("button", { name: /Atomic Recall/i });

    fireEvent.mouseEnter(approveBtn);
    expect(screen.getByTestId("consequence-strip")).toHaveTextContent(/5s Undo window/i);
    fireEvent.focus(editBtn);
    expect(screen.getByTestId("consequence-strip")).toHaveTextContent(/T-6h slot shield/i);
    fireEvent.focus(compareBtn);
    expect(screen.getByTestId("consequence-strip")).toHaveTextContent(/byte-identical SHA-256/i);
    fireEvent.focus(recallBtn);
    expect(screen.getByTestId("consequence-strip")).toHaveTextContent(/Atomic Recall forecast/i);
    fireEvent.blur(recallBtn);

    // ArrowRight advances the active asset frame on the Darkroom stage
    const firstBlobRoute = screen.getByTestId("active-blob-url").textContent;
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByTestId("active-blob-url").textContent).not.toBe(firstBlobRoute);

    // Desktop right inspector tabs switch to 3-Layer Judge cleanly
    const desktopInspector = screen.getByTestId("desktop-inspector-rail");
    fireEvent.click(within(desktopInspector).getByRole("tab", { name: "3-Layer Judge" }));
    expect(within(desktopInspector).getByText("L1 Gate")).toBeInTheDocument();
    expect(within(desktopInspector).getByText("L2 Triage")).toBeInTheDocument();
    expect(within(desktopInspector).getByText("L3 Multimodal Judge")).toBeInTheDocument();

    // Mobile quick actions toolbar opens the expandable Details sheet
    const mobileBar = screen.getByRole("toolbar", { name: "Mobile quick actions" });
    fireEvent.click(within(mobileBar).getByRole("button", { name: "Details" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close drawer" }));

    // Switch to 18-Slide Carousel via J shortcut and target Slides Delta frames
    fireEvent.keyDown(window, { key: "j" });
    expect(screen.getByTestId("stage-first-five-pill")).toHaveTextContent("First-5 Gate Required");

    const scopeGroup = screen.getByRole("group", { name: "Surgical rework scope" });
    fireEvent.click(within(scopeGroup).getByRole("button", { name: "Slides Delta" }));
    expect(screen.getByTestId("pinned-slides-count")).toHaveTextContent("1 frame(s) pinned");

    fireEvent.click(screen.getByTestId("filmstrip-slide_04"));
    fireEvent.click(screen.getByTestId("filmstrip-slide_12"));
    expect(screen.getByTestId("pinned-slides-count")).toHaveTextContent("3 frame(s) pinned");
    expect(screen.getByTestId("filmstrip-slide_04")).toHaveAttribute("data-targeted", "true");

    // Toggle Compare vN vs vN-1 via C keyboard shortcut
    expect(screen.queryByTestId("compare-overlay")).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "c" });
    const compareOverlay = screen.getByTestId("compare-overlay");
    expect(compareOverlay).toBeInTheDocument();
    expect(compareOverlay).toHaveTextContent("Compare v002 vs v001");
    expect(compareOverlay).toHaveTextContent("3 changed");
    expect(compareOverlay).toHaveTextContent("16 byte-identical");

    // Switch to Split Slider mode inside Compare overlay
    fireEvent.click(screen.getByRole("button", { name: "Split Slider" }));
    const slider = screen.getByRole("slider", { name: "Compare split position" });
    fireEvent.change(slider, { target: { value: "68" } });
    expect(slider).toHaveValue("68");

    // Press C again to close Compare overlay
    fireEvent.keyDown(window, { key: "c" });
    expect(screen.queryByTestId("compare-overlay")).not.toBeInTheDocument();
  });
});

describe("DailiesPage live API mutations: Undo Toast Approve, First-5 strict bool, Pin Edit T-6h shield, Atomic Recall", () => {
  function setupLiveFetchMock() {
    const liveRecords = makeLiveDailiesFixture();
    const approveCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const changeCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const reworkCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const recallCalls: Array<{ url: string; body: Record<string, unknown> }> = [];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const parsedBody =
        typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};

      if (url === "/api/v1/auth/me") {
        return jsonResponse({
          actor_id: "gishant",
          actor_kind: "human",
          scopes: ["orders:read", "human:approve_dailies", "human:approve_first_five"],
          human_gates: ["human:approve_spend", "human:approve_dailies", "human:approve_first_five"],
        });
      }
      if (url.startsWith("/api/v1/events/stream")) return sseResponse();
      if (url === "/api/farm/status") {
        return jsonResponse({ workers: [], resource_gates: [], task_counts: {} });
      }
      if (url.startsWith("/api/v1/orders/") && url.endsWith("/rework") && method === "POST") {
        reworkCalls.push({ url, body: parsedBody });
        return jsonResponse({ order_id: "ord-ps-0014", rewound_task_ids: ["task-cover-1"] });
      }
      if (url.startsWith("/api/v1/orders/") && url.endsWith("/trace")) {
        return jsonResponse({ detail: "Not found" }, 404);
      }
      if (url.startsWith("/api/v1/orders")) return jsonResponse([]);
      if (url.startsWith("/api/v1/agents/routes")) return jsonResponse([]);
      if (url.startsWith("/api/blobs/")) return new Response(null, { status: 404 });

      if (url === "/api/social/api/v1/channels") {
        return jsonResponse([
          { id: "ch-1", slug: "pointstat", display_name: "Pointstat", platform: "youtube", status: "active", published_count: 14 },
          { id: "ch-2", slug: "della-rook", display_name: "Della Rook", platform: "instagram", status: "active", published_count: 2 },
          { id: "ch-3", slug: "cardboardcents", display_name: "Cardboard Cents", platform: "youtube", status: "active", published_count: 4 },
        ]);
      }
      if (url === "/api/social/api/v1/dailies" && method === "GET") {
        return jsonResponse(liveRecords);
      }
      if (url.startsWith("/api/social/api/v1/deliveries?slot_id=")) {
        if (url.includes("slot-cc-ep04")) {
          return jsonResponse([
            {
              id: "deliv-cc-0004-yt",
              slot_id: "slot-cc-ep04",
              channel_id: "ch-3",
              social_account_id: "acct-cc",
              dailies_review_id: "rev-cc-ep04-v1",
              publisher_backend: "postsyncer",
              platform: "youtube",
              post_type: "short",
              idempotency_key: "k-cc-4",
              state: "booked",
              scheduled_for: "2026-12-21T02:00:00Z",
              remote_post_id: "yt-4",
              remote_url: "https://youtube.com/shorts/demo-cc-0004",
              title: "Why Cinema Popcorn Costs More Than Your Ticket",
              ai_disclosure_sent: false,
              last_error: null,
            },
          ]);
        }
        return jsonResponse([]);
      }
      if (url.endsWith("/approve") && method === "POST") {
        approveCalls.push({ url, body: parsedBody });
        return jsonResponse({ ...liveRecords[1], decision: "approved" });
      }
      if (url.endsWith("/request-changes") && method === "POST") {
        changeCalls.push({ url, body: parsedBody });
        return jsonResponse({
          review: { ...liveRecords[1], decision: "changes_requested" },
          slot_hold_state: "reworking",
          slot_scheduled_for: "2026-12-20T16:30:00Z",
        });
      }
      if (url.endsWith("/atomic-recall") && method === "POST") {
        recallCalls.push({ url, body: parsedBody });
        return jsonResponse({
          delivery: { id: "deliv-cc-0004-yt", state: "recalled" },
          slot_hold_state: "open",
          slot_scheduled_for: "2026-12-21T02:00:00Z",
        });
      }

      return jsonResponse({ detail: "Not found" }, 404);
    });

    vi.stubGlobal("fetch", fetchMock);
    window.sessionStorage.setItem("lumen:studio-bearer-token", "human-test-jwt");
    setApiAuthSnapshot({ studioToken: "human-test-jwt", socialToken: null });

    return { approveCalls, changeCalls, reworkCalls, recallCalls };
  }

  it("cancels Approve commit when Undo Toast is clicked, and commits strict boolean approve_first_five after 5s", async () => {
    const { approveCalls } = setupLiveFetchMock();
    renderDailiesApp();

    // Wait for live dailies list (4 raw rows grouped into strictly 3 posts)
    await waitFor(() => {
      expect(screen.getByTestId("queue-card-rev-ps-ep14-v3")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("dailies-sandbox-banner")).not.toBeInTheDocument();
    expect(screen.queryByTestId("queue-card-rev-ps-ep14-v2")).not.toBeInTheDocument();

    vi.useFakeTimers();

    // 1. Trigger Approve on non-gated Pointstat post via A shortcut -> Undo cancels commit
    fireEvent.keyDown(window, { key: "a" });
    const undoBtn = screen.getByRole("button", { name: "Undo" });
    expect(undoBtn).toBeInTheDocument();
    expect(approveCalls).toHaveLength(0);

    fireEvent.click(undoBtn);
    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(approveCalls).toHaveLength(0);

    // 2. Trigger Approve again and allow 5s countdown to elapse -> commits approve_first_five: false (strict boolean)
    fireEvent.keyDown(window, { key: "a" });
    await act(async () => {
      vi.advanceTimersByTime(5000);
      await Promise.resolve();
    });
    expect(approveCalls).toHaveLength(1);
    expect(approveCalls[0]?.url).toBe("/api/social/api/v1/dailies/rev-ps-ep14-v3/approve");
    expect(approveCalls[0]?.body.approve_first_five).toBe(false);
    expect(typeof approveCalls[0]?.body.approve_first_five).toBe("boolean");

    // 3. Switch to First-5 gated Della Rook post -> requires explicit checkbox -> commits approve_first_five: true
    fireEvent.click(screen.getByTestId("queue-card-rev-dr-w52-v2"));
    fireEvent.keyDown(window, { key: "a" });

    expect(screen.getByText("First-5 Publish Gate Confirmation")).toBeInTheDocument();
    const confirmBtn = screen.getByRole("button", { name: /Approve & Queue \(5s Undo\)/i });
    expect(confirmBtn).toBeDisabled();

    const gateCheckbox = screen.getByRole("checkbox", {
      name: /I explicitly clear the First-5 human publish gate/i,
    });
    fireEvent.click(gateCheckbox);
    expect(confirmBtn).toBeEnabled();
    fireEvent.click(confirmBtn);

    // Still waiting for 5s undo window
    expect(approveCalls).toHaveLength(1);
    await act(async () => {
      vi.advanceTimersByTime(5000);
      await Promise.resolve();
    });
    expect(approveCalls).toHaveLength(2);
    expect(approveCalls[1]?.url).toBe("/api/social/api/v1/dailies/rev-dr-w52-v2/approve");
    expect(approveCalls[1]?.body.approve_first_five).toBe(true);
    expect(typeof approveCalls[1]?.body.approve_first_five).toBe("boolean");
  });

  it("submits Pin Edit request-changes + Studio rework and renders T-6h slot shield confirmation, plus Atomic Recall", async () => {
    const { changeCalls, reworkCalls, recallCalls } = setupLiveFetchMock();
    renderDailiesApp();

    await waitFor(() => {
      expect(screen.getByTestId("queue-card-rev-ps-ep14-v3")).toBeInTheDocument();
    });

    // Open Pin Edit -> P0 drawer with E shortcut
    fireEvent.keyDown(window, { key: "e" });
    expect(screen.getByText("Pin Edit -> P0 Rework")).toBeInTheDocument();

    const noteField = screen.getByLabelText("Rework Note (Required)");
    fireEvent.change(noteField, { target: { value: "Increase headline contrast on cover card." } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Commit P0 Rework" }));
    });

    await waitFor(() => {
      expect(screen.getByTestId("t6h-shield-banner")).toBeInTheDocument();
    });

    expect(changeCalls).toHaveLength(1);
    expect(changeCalls[0]?.url).toBe("/api/social/api/v1/dailies/rev-ps-ep14-v3/request-changes");
    expect(String(changeCalls[0]?.body.note)).toContain("cover_only");
    expect(String(changeCalls[0]?.body.note)).toContain("Increase headline contrast on cover card.");

    expect(reworkCalls).toHaveLength(1);
    expect(reworkCalls[0]?.url).toBe("/api/v1/orders/ord-ps-0014/rework");
    expect(reworkCalls[0]?.body.target_step_key).toBe("cover_design");

    expect(screen.getByTestId("t6h-shield-banner")).toHaveTextContent("T-6h Slot Shield Active");
    expect(screen.getByTestId("t6h-shield-banner")).toHaveTextContent("hold=reworking");

    // Select Cardboard Cents linked delivery and execute Atomic Recall via R shortcut
    fireEvent.click(screen.getByTestId("queue-card-rev-cc-ep04-v1"));
    await waitFor(() => {
      fireEvent.mouseEnter(screen.getByRole("button", { name: /Atomic Recall/i }));
      expect(screen.getByTestId("consequence-strip")).toHaveTextContent(/deliv|booked/i);
    });

    fireEvent.keyDown(window, { key: "r" });
    expect(screen.getByRole("heading", { name: "Atomic Recall" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Recall Reason (Required)"), {
      target: { value: "Citation figure updated after final check." },
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Execute Atomic Recall" }));
    });

    await waitFor(() => {
      expect(screen.getByTestId("recall-receipt-banner")).toBeInTheDocument();
    });
    expect(recallCalls).toHaveLength(1);
    expect(recallCalls[0]?.url).toBe("/api/social/api/v1/deliveries/deliv-cc-0004-yt/atomic-recall");
    expect(recallCalls[0]?.body.delete_remote).toBe(true);
    expect(typeof recallCalls[0]?.body.delete_remote).toBe("boolean");
  });
});

describe("DailiesPage keyboard shortcut suppression inside editable elements", () => {
  it("suppresses J/K/A/E/C/R/Arrow shortcuts when focus is inside input, textarea, select, or contenteditable", () => {
    renderDailiesApp();

    // Verify normal C shortcut works first, then close it
    fireEvent.keyDown(window, { key: "c" });
    expect(screen.getByTestId("compare-overlay")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "c" });
    expect(screen.queryByTestId("compare-overlay")).not.toBeInTheDocument();

    // Mount probe editable controls outside modals to directly test target suppression
    const host = document.createElement("div");
    const inputEl = document.createElement("input");
    const textareaEl = document.createElement("textarea");
    const selectEl = document.createElement("select");
    const editableEl = document.createElement("div");
    editableEl.setAttribute("contenteditable", "true");
    host.append(inputEl, textareaEl, selectEl, editableEl);
    document.body.appendChild(host);

    const initialBlob = screen.getByTestId("active-blob-url").textContent;

    for (const el of [inputEl, textareaEl, selectEl, editableEl]) {
      for (const key of ["c", "j", "k", "a", "e", "r", "ArrowRight", "ArrowLeft"]) {
        fireEvent.keyDown(el, { key, bubbles: true });
      }
      expect(screen.queryByTestId("compare-overlay")).not.toBeInTheDocument();
      expect(screen.queryByText("Pin Edit -> P0 Rework")).not.toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Atomic Recall" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
      expect(screen.getByTestId("active-blob-url").textContent).toBe(initialBlob);
    }

    host.remove();
  });

  it("opens the slide-over Inspector Drawer from the topbar toggle on compact (<=1180px) viewports", () => {
    const matchMediaSpy = vi.fn((query: string) => ({
      matches: query === "(max-width: 1180px)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    vi.stubGlobal("matchMedia", matchMediaSpy);

    renderDailiesApp();

    const inspectorBtn = screen.getByRole("button", { name: "Open Inspector" });
    expect(inspectorBtn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(inspectorBtn);

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Frozen Copy & 3-Layer Judge" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close drawer" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
