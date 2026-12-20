import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setApiAuthSnapshot } from "../src/api/client";
import { App } from "../src/App";
import { computeSha256Hex, formatSlotSchedule } from "../src/pages/StudiosPage";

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
  window.history.replaceState(null, "", "/studios");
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

describe("Timezone formatting and SHA-256 helper", () => {
  it("formats IST for Asia/Kolkata and ET + IST for America/New_York channels", () => {
    const iso = "2026-12-21T17:00:00Z";
    const istOnly = formatSlotSchedule(iso, "Asia/Kolkata");
    expect(istOnly).toContain("IST");
    expect(istOnly).not.toContain("ET");
    expect(istOnly).toContain("22:30");

    const etAndIst = formatSlotSchedule(iso, "America/New_York");
    expect(etAndIst).toContain("ET");
    expect(etAndIst).toContain("IST");
    expect(etAndIst).toContain("12:00");
    expect(etAndIst).toContain("22:30");
  });

  it("computes deterministic lowercase SHA-256 hex digest via crypto.subtle.digest", async () => {
    const fakeDigest = new Uint8Array(32).fill(0xab).buffer;
    const digestSpy = vi.spyOn(globalThis.crypto.subtle, "digest").mockResolvedValue(fakeDigest);
    const hex = await computeSha256Hex('{"palette":"obsidian"}');
    expect(digestSpy).toHaveBeenCalledWith("SHA-256", expect.anything());
    expect(hex).toBe("ab".repeat(32));
  });
});

describe("Studios, Pure Creative Bibles & Weekly Slates (Slice U6)", () => {
  it("creates a Studio and publishes a New Revision via POST /api/v1/studios and /revisions", async () => {
    window.sessionStorage.setItem("lumen:studio-bearer-token", "human-jwt-u6");

    const postedBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    const studiosState = [
      {
        id: "st-1",
        slug: "faceless-explainer",
        display_name: "Faceless Explainer Studio",
        engine_plugin: "faceless-explainer",
        studio_role: "turnkey",
        active_revision_id: "rev-001",
        status: "active",
      },
    ];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me") {
        return jsonResponse({
          actor_id: "gishant",
          actor_kind: "human",
          scopes: ["studios:write", "orders:read"],
          human_gates: ["human:approve_spend"],
        });
      }
      if (url === "/api/v1/studios" && method === "GET") {
        return jsonResponse(studiosState);
      }
      if (url === "/api/v1/studios" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        postedBodies.push({ url, body });
        const created = {
          id: "st-new",
          slug: String(body.slug),
          display_name: String(body.display_name),
          engine_plugin: String(body.engine_plugin),
          studio_role: String(body.studio_role),
          active_revision_id: "rev-new",
          status: "active",
        };
        studiosState.push(created);
        return jsonResponse(created, 201);
      }
      if (url === "/api/v1/studios/faceless-explainer/revisions" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        postedBodies.push({ url, body });
        return jsonResponse(
          {
            id: "rev-002",
            studio_id: "st-1",
            rev_num: 2,
            consumes_products: ["brief"],
            produces_products: ["final_package"],
            config_sha256: "d".repeat(64),
          },
          201,
        );
      }
      if (url === "/api/farm/status") {
        return jsonResponse({ workers: [], resource_gates: [], task_counts: {} });
      }
      if (url.startsWith("/api/social/api/v1/channels")) {
        return jsonResponse([]);
      }
      if (url.startsWith("/api/v1/events/stream")) {
        return sseResponse([]);
      }
      return jsonResponse([]);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "gishant" })).toBeInTheDocument();
      expect(screen.getByText("Faceless Explainer Studio")).toBeInTheDocument();
    });

    // 1. Create New Studio
    fireEvent.click(screen.getByRole("button", { name: "New Studio" }));
    fireEvent.change(screen.getByLabelText("Studio Slug"), {
      target: { value: "motion-lab" },
    });
    fireEvent.change(screen.getByLabelText("Display Name"), {
      target: { value: "Motion Lab Studio" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create Studio" }));
    });

    await waitFor(() => {
      expect(postedBodies.some((p) => p.url === "/api/v1/studios")).toBe(true);
    });
    const studioPost = postedBodies.find((p) => p.url === "/api/v1/studios")!;
    expect(studioPost.body.slug).toBe("motion-lab");

    // 2. Publish New Revision on Faceless Explainer Studio
    const firstRevBtn = screen.getAllByRole("button", { name: "New Revision" })[0]!;
    fireEvent.click(firstRevBtn);
    fireEvent.change(screen.getByLabelText("Changelog"), {
      target: { value: "Tightened cadence v2" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Publish Revision" }));
    });

    await waitFor(() => {
      expect(
        postedBodies.some((p) => p.url === "/api/v1/studios/faceless-explainer/revisions"),
      ).toBe(true);
    });
  });

  it("displays Pure Creative Bible vendor-free badge and pins a client-hashed SHA-256 ingredient", async () => {
    window.sessionStorage.setItem("lumen:studio-bearer-token", "human-jwt-u6");

    const expectedSha = "cd".repeat(32);
    const digestSpy = vi
      .spyOn(globalThis.crypto.subtle, "digest")
      .mockResolvedValue(new Uint8Array(32).fill(0xcd).buffer);

    const pinnedBox: { value: Record<string, unknown> | null } = { value: null };
    const bibleItems = [
      {
        id: "b-1",
        channel_id: "ch-sc",
        uri: "lumen://bible/spacecount/character/tally@hero",
        kind: "character",
        slug: "tally",
        selector: "hero",
        content_sha256: "a".repeat(64),
        compiler_targets: ["Blender Cycles"],
        description: "Hero narrator rig",
        updated_at: "2026-12-20T09:00:00Z",
      },
    ];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/v1/auth/me") {
        return jsonResponse({
          actor_id: "gishant",
          actor_kind: "human",
          scopes: ["studios:write"],
          human_gates: ["human:approve_spend"],
        });
      }
      if (url === "/api/social/api/v1/channels") {
        return jsonResponse([
          {
            id: "ch-sc",
            slug: "spacecount",
            display_name: "Spacecount",
            platform: "youtube_shorts",
            status: "pending_launch",
            lifecycle_state: "PENDING_LAUNCH",
            timezone: "America/New_York",
            published_count: 0,
          },
        ]);
      }
      if (url === "/api/social/api/v1/channels/ch-sc/bible" && method === "GET") {
        return jsonResponse(bibleItems);
      }
      if (url === "/api/social/api/v1/channels/ch-sc/bible" && method === "POST") {
        pinnedBox.value = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        const added = {
          id: "b-2",
          channel_id: "ch-sc",
          ...pinnedBox.value,
          updated_at: "2026-12-20T12:00:00Z",
        };
        bibleItems.push(added as (typeof bibleItems)[number]);
        return jsonResponse(added, 201);
      }
      if (url === "/api/farm/status") {
        return jsonResponse({ workers: [], resource_gates: [], task_counts: {} });
      }
      if (url.startsWith("/api/v1/events/stream")) {
        return sseResponse([]);
      }
      return jsonResponse([]);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "gishant" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Spacecount \(ET\/IST\)/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("tab", { name: /Pure Creative Bible/i }));

    const bibleGrid = screen.getByTestId("bible-ingredients-grid");
    await waitFor(() => {
      expect(
        within(bibleGrid).getByText("lumen://bible/spacecount/character/tally@hero"),
      ).toBeInTheDocument();
    });
    expect(
      within(bibleGrid).getAllByText("Zero Vendor IDs / Zero Host Paths").length,
    ).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole("button", { name: "Pin Bible Ingredient" }));
    fireEvent.change(screen.getByLabelText("Ingredient Slug"), {
      target: { value: "lunar-rig" },
    });
    fireEvent.change(screen.getByLabelText("Creative Summary"), {
      target: { value: "Neutral moon lighting reference" },
    });
    fireEvent.change(screen.getByLabelText(/Ingredient Spec Payload/i), {
      target: { value: '{"lighting":"rim-cool","aspect":"9:16"}' },
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Compute SHA-256 & Pin/i }));
    });

    await waitFor(() => {
      expect(pinnedBox.value).not.toBeNull();
    });
    expect(digestSpy).toHaveBeenCalled();
    expect(pinnedBox.value?.uri).toBe("lumen://bible/spacecount/character/lunar-rig@hero");
    expect(pinnedBox.value?.content_sha256).toBe(expectedSha);
  });

  it("enforces HoldToConfirmButton strict boolean approve-launch, ET+IST slot display, and Open/Commission Slot flows", async () => {
    window.sessionStorage.setItem("lumen:studio-bearer-token", "human-jwt-u6");

    const launchBox: { value: Record<string, unknown> | null } = { value: null };
    const openedSlotBox: { value: Record<string, unknown> | null } = { value: null };
    const commissionedBox: { value: string | null } = { value: null };

    const channelsState = [
      {
        id: "ch-sc",
        slug: "spacecount",
        display_name: "Spacecount",
        platform: "youtube_shorts",
        status: "pending_launch",
        lifecycle_state: "PENDING_LAUNCH",
        timezone: "America/New_York",
        published_count: 0,
      },
    ];
    const slotsState: Array<{
      id: string;
      channel_id: string;
      channel_slug: string;
      scheduled_at: string;
      status: string;
      format_kind: string;
      title: string;
      studio_slug: string;
      order_id: string | null;
      shield_active: boolean;
    }> = [
      {
        id: "slot-1",
        channel_id: "ch-sc",
        channel_slug: "spacecount",
        scheduled_at: "2026-12-21T17:00:00Z", // 12:00 ET / 22:30 IST
        status: "open",
        format_kind: "9:16 Short",
        title: "Voyager 1 Lag",
        studio_slug: "faceless-explainer",
        order_id: null,
        shield_active: true,
      },
    ];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me") {
        return jsonResponse({
          actor_id: "gishant",
          actor_kind: "human",
          scopes: ["studios:write", "orders:write"],
          human_gates: ["human:approve_spend"],
        });
      }
      if (url === "/api/v1/studios") {
        return jsonResponse([
          {
            id: "st-1",
            slug: "faceless-explainer",
            display_name: "Faceless Explainer Studio",
            engine_plugin: "faceless-explainer",
            studio_role: "turnkey",
            active_revision_id: "rev-1",
            status: "active",
          },
        ]);
      }
      if (url === "/api/social/api/v1/channels") {
        return jsonResponse(channelsState);
      }
      if (url === "/api/social/api/v1/channels/ch-sc/approve-launch" && method === "POST") {
        launchBox.value = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        channelsState[0]!.lifecycle_state = "LIVE";
        channelsState[0]!.status = "live";
        return jsonResponse({ id: "ch-sc", lifecycle_state: "LIVE" });
      }
      if (url === "/api/social/api/v1/slots?channel_id=ch-sc" && method === "GET") {
        return jsonResponse(slotsState);
      }
      if (url === "/api/social/api/v1/slots" && method === "POST") {
        openedSlotBox.value = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        const added = {
          id: "slot-2",
          channel_id: "ch-sc",
          channel_slug: "spacecount",
          scheduled_at: String(openedSlotBox.value.scheduled_at),
          status: "open",
          format_kind: String(openedSlotBox.value.format_kind),
          title: String(openedSlotBox.value.title),
          studio_slug: String(openedSlotBox.value.studio_slug),
          order_id: null,
          shield_active: false,
        };
        slotsState.push(added);
        return jsonResponse(added, 201);
      }
      if (url === "/api/social/api/v1/slots/slot-1/commission" && method === "POST") {
        commissionedBox.value = "slot-1";
        slotsState[0]!.status = "commissioned";
        slotsState[0]!.order_id = "ord-99";
        return jsonResponse({ slot_id: "slot-1", order_id: "ord-99" });
      }
      if (url === "/api/farm/status") {
        return jsonResponse({ workers: [], resource_gates: [], task_counts: {} });
      }
      if (url.startsWith("/api/v1/events/stream")) {
        return sseResponse([]);
      }
      return jsonResponse([]);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "gishant" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Spacecount \(ET\/IST\)/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("tab", { name: /Weekly Slates & Launch Gates/i }));

    // Verify ET + IST formatting & T-6h shield on America/New_York channel slot
    const slotsGrid = screen.getByTestId("weekly-slots-grid");
    await waitFor(() => {
      expect(within(slotsGrid).getByText("Voyager 1 Lag")).toBeInTheDocument();
    });
    expect(within(slotsGrid).getByText(/12:00 ET \/ .*22:30 IST/)).toBeInTheDocument();
    expect(within(slotsGrid).getByText("T-6h Shield Active")).toBeInTheDocument();

    // Open a new Weekly Slot
    fireEvent.click(screen.getByRole("button", { name: "Open Slot" }));
    fireEvent.change(screen.getByLabelText("Working Title"), {
      target: { value: "Europa Ocean Depth vs Earth" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create Weekly Slot" }));
    });
    await waitFor(() => {
      expect(openedSlotBox.value).not.toBeNull();
    });
    expect(openedSlotBox.value?.title).toBe("Europa Ocean Depth vs Earth");

    // Commission existing open slot
    const commissionButtons = within(slotsGrid).getAllByRole("button", { name: "Commission Slot" });
    await act(async () => {
      fireEvent.click(commissionButtons[0]!);
    });
    await waitFor(() => {
      expect(commissionedBox.value).toBe("slot-1");
    });

    // Hold-to-Confirm approve-launch with strict boolean true
    vi.useFakeTimers();
    const holdBtn = screen.getByRole("button", { name: /Hold 2s: Approve Launch \(Spacecount\)/i });
    fireEvent.pointerDown(holdBtn, { button: 0, pointerType: "mouse" });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    vi.useRealTimers();

    await waitFor(() => {
      expect(launchBox.value).not.toBeNull();
    });
    expect(launchBox.value?.approved).toBe(true);
    expect(typeof launchBox.value?.approved).toBe("boolean");
  });
});
