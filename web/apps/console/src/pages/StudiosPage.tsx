import {
  Button,
  Card,
  ClockIcon,
  Drawer,
  FilterChip,
  HoldToConfirmButton,
  LayersIcon,
  LockIcon,
  Pill,
  PlusIcon,
  RefreshIcon,
  ShieldIcon,
  StatusChip,
  Tabs,
  playSound,
  useToast,
  type TabItem,
} from "@lumen/design-system";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type FormEvent } from "react";

import { SANDBOX_PREVIEW_LABEL, useAuth } from "../api/auth";
import { isSocialUnconfiguredError, queryKeys, socialApi, studioApi } from "../api/client";
import type {
  CreateStudioPayload,
  CreateStudioRevisionPayload,
  SocialChannelSummary,
  StudioRole,
  StudioSummary,
} from "../api/types";
import "./studios.css";

export type ChannelLifecycleState = "INCUBATING" | "PENDING_LAUNCH" | "LIVE";

export interface ExtendedChannel extends SocialChannelSummary {
  timezone?: string;
  lifecycle_state?: ChannelLifecycleState;
}

export interface BibleIngredientRecord {
  id: string;
  channel_id: string;
  uri: string;
  kind: string;
  slug: string;
  selector: string;
  content_sha256: string;
  compiler_targets: string[];
  description: string;
  updated_at: string;
}

export interface WeeklySlotRecord {
  id: string;
  channel_id: string;
  channel_slug: string;
  scheduled_at: string;
  status: "open" | "commissioned" | "in_dailies" | "booked" | "live";
  format_kind: string;
  title: string;
  studio_slug: string | null;
  order_id: string | null;
  shield_active?: boolean;
}

interface StudioContractMeta {
  revNum: number;
  consumes: string[];
  produces: string[];
}

export const COMPILER_TARGETS: readonly string[] = [
  "Flow Engine",
  "Blender Cycles",
  "HyperFrames Canvas",
  "FFmpeg Finish",
];

const LIFECYCLE_STAGES: readonly {
  id: ChannelLifecycleState;
  title: string;
  hint: string;
}[] = [
  { id: "INCUBATING", title: "INCUBATING", hint: "Bible & pilot specs locked" },
  { id: "PENDING_LAUNCH", title: "PENDING_LAUNCH", hint: "Awaiting human launch gate" },
  { id: "LIVE", title: "LIVE", hint: "Autopilot cadence armed" },
];

const SANDBOX_STUDIOS: readonly StudioSummary[] = [
  {
    id: "sb-studio-1",
    slug: "faceless-explainer",
    display_name: "Faceless Explainer Studio",
    engine_plugin: "faceless-explainer",
    studio_role: "turnkey",
    active_revision_id: "rev-004",
    status: "active",
  },
  {
    id: "sb-studio-2",
    slug: "still-atelier",
    display_name: "Still Atelier Studio",
    engine_plugin: "still-generator",
    studio_role: "generator",
    active_revision_id: "rev-009",
    status: "active",
  },
  {
    id: "sb-studio-3",
    slug: "finishing-suite",
    display_name: "Finishing & Audio Suite",
    engine_plugin: "finishing-assembler",
    studio_role: "assembler",
    active_revision_id: "rev-006",
    status: "active",
  },
];

const DEFAULT_STUDIO_CONTRACTS: Readonly<Record<string, StudioContractMeta>> = {
  "faceless-explainer": {
    revNum: 4,
    consumes: ["brief", "bible_pack"],
    produces: ["final_package", "cover"],
  },
  "still-atelier": {
    revNum: 9,
    consumes: ["brief", "bible_pack"],
    produces: ["still_2k", "cover"],
  },
  "finishing-suite": {
    revNum: 6,
    consumes: ["still_2k", "cover"],
    produces: ["final_package"],
  },
};

const SANDBOX_CHANNELS: readonly ExtendedChannel[] = [
  {
    id: "ch-spacecount",
    slug: "spacecount",
    display_name: "Spacecount",
    platform: "youtube_shorts",
    status: "pending_launch",
    lifecycle_state: "PENDING_LAUNCH",
    timezone: "America/New_York",
    published_count: 0,
  },
  {
    id: "ch-pointstat",
    slug: "pointstat",
    display_name: "Pointstat",
    platform: "youtube_shorts",
    status: "live",
    lifecycle_state: "LIVE",
    timezone: "Asia/Kolkata",
    published_count: 14,
  },
  {
    id: "ch-cardboard",
    slug: "cardboard-cents",
    display_name: "Cardboard Cents",
    platform: "youtube_shorts",
    status: "incubating",
    lifecycle_state: "INCUBATING",
    timezone: "Asia/Kolkata",
    published_count: 0,
  },
];

const SANDBOX_BIBLES: readonly BibleIngredientRecord[] = [
  {
    id: "bib-1",
    channel_id: "ch-spacecount",
    uri: "lumen://bible/spacecount/character/tally@hero",
    kind: "character",
    slug: "tally",
    selector: "hero",
    content_sha256: "8f4b21c0e9a14d3c7b55f802a91c6d4e0b12a773c4d9e8f1a2b3c4d5e6f70819",
    compiler_targets: ["Blender Cycles", "HyperFrames Canvas"],
    description: "Primary orbital narrator rig and dark-void silhouette reference.",
    updated_at: "2026-12-20T09:00:00Z",
  },
  {
    id: "bib-2",
    channel_id: "ch-spacecount",
    uri: "lumen://bible/spacecount/palette/deep-void@hero",
    kind: "palette",
    slug: "deep-void",
    selector: "hero",
    content_sha256: "3d90a7f4c2b81e6f55019ab74c2e18d69f03a4b5c6d7e8f90123456789abcdef",
    compiler_targets: ["HyperFrames Canvas", "FFmpeg Finish"],
    description: "Calibrated deep-space contrast ramp and telemetry typography scale.",
    updated_at: "2026-12-20T08:30:00Z",
  },
  {
    id: "bib-3",
    channel_id: "ch-pointstat",
    uri: "lumen://bible/pointstat/style_guide/ladder-grid@hero",
    kind: "style_guide",
    slug: "ladder-grid",
    selector: "hero",
    content_sha256: "7a12e5b890f3c4d6123456789abcdef0123456789abcdef0123456789abcdef0",
    compiler_targets: ["HyperFrames Canvas", "FFmpeg Finish"],
    description: "High-legibility ladder comparison framing and tick cadence.",
    updated_at: "2026-12-19T14:00:00Z",
  },
  {
    id: "bib-4",
    channel_id: "ch-cardboard",
    uri: "lumen://bible/cardboard-cents/character/penny@hero",
    kind: "character",
    slug: "penny",
    selector: "hero",
    content_sha256: "4c67f9a12b3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7",
    compiler_targets: ["Flow Engine", "HyperFrames Canvas"],
    description: "Cut-paper collage presenter turnarounds and cardboard grain spec.",
    updated_at: "2026-12-19T10:15:00Z",
  },
];

const SANDBOX_SLOTS: readonly WeeklySlotRecord[] = [
  {
    id: "slot-sc-1200",
    channel_id: "ch-spacecount",
    channel_slug: "spacecount",
    scheduled_at: "2026-12-21T17:00:00Z", // 12:00 ET / 22:30 IST
    status: "open",
    format_kind: "9:16 Short",
    title: "Voyager 1 Signal Lag vs Mars Rover",
    studio_slug: "faceless-explainer",
    order_id: null,
    shield_active: false,
  },
  {
    id: "slot-sc-1900",
    channel_id: "ch-spacecount",
    channel_slug: "spacecount",
    scheduled_at: "2026-12-22T00:00:00Z", // 19:00 ET / 05:30 IST
    status: "commissioned",
    format_kind: "9:16 Short",
    title: "How Tall Is Olympus Mons Next to Everest",
    studio_slug: "faceless-explainer",
    order_id: "ord-sc-019",
    shield_active: true,
  },
  {
    id: "slot-ps-1900",
    channel_id: "ch-pointstat",
    channel_slug: "pointstat",
    scheduled_at: "2026-12-21T13:30:00Z", // 19:00 IST
    status: "open",
    format_kind: "9:16 Short",
    title: "Top 10 Container Ports by TEU Throughput",
    studio_slug: "faceless-explainer",
    order_id: null,
    shield_active: true,
  },
  {
    id: "slot-cc-1800",
    channel_id: "ch-cardboard",
    channel_slug: "cardboard-cents",
    scheduled_at: "2026-12-22T12:30:00Z", // 18:00 IST
    status: "open",
    format_kind: "9:16 Short",
    title: "Why Airline Miles Quietly Devalue Every Spring",
    studio_slug: "faceless-explainer",
    order_id: null,
    shield_active: false,
  },
];

const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/;
const SELECTOR_RE = /^[a-z0-9][a-z0-9_.-]*$/;
const HOST_PATH_RE = /[A-Za-z]:\\|\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/i;

export function resolveLifecycleState(channel: ExtendedChannel): ChannelLifecycleState {
  if (channel.lifecycle_state) return channel.lifecycle_state;
  const upper = channel.status.toUpperCase();
  if (upper === "LIVE" || upper === "ACTIVE") return "LIVE";
  if (upper === "PENDING_LAUNCH") return "PENDING_LAUNCH";
  return "INCUBATING";
}

/** Format slot air time in IST, or both ET and IST for `America/New_York` channels. */
export function formatSlotSchedule(isoString: string, timezone?: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;

  const fmtTime = (tz: string) =>
    new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);

  const istPart = `${fmtTime("Asia/Kolkata")} IST`;
  if (timezone === "America/New_York") {
    const etPart = `${fmtTime("America/New_York")} ET`;
    return `${etPart} / ${istPart}`;
  }
  return istPart;
}

export function isWithinTMinus6hShield(isoString: string, nowMs = Date.now()): boolean {
  const targetMs = Date.parse(isoString);
  if (Number.isNaN(targetMs)) return false;
  const deltaHours = (targetMs - nowMs) / 3_600_000;
  return deltaHours >= 0 && deltaHours <= 6;
}

/** Compute lowercase hex SHA-256 digest via Web Crypto `crypto.subtle.digest`. */
export async function computeSha256Hex(payload: string | Uint8Array): Promise<string> {
  const bytes = typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
  const normalized = new Uint8Array(bytes.byteLength);
  normalized.set(bytes);
  const digestBuffer = await globalThis.crypto.subtle.digest("SHA-256", normalized.buffer);
  return Array.from(new Uint8Array(digestBuffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function parseCsvList(raw: string): string[] {
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function StudiosPage() {
  const queryClient = useQueryClient();
  const { isAuthenticated, isSandboxPreview, isHuman, openSessionModal } = useAuth();
  const { showToast } = useToast();

  const [roleFilter, setRoleFilter] = useState<"all" | StudioRole>("all");
  const [selectedChannelId, setSelectedChannelId] = useState<string>("");
  const [launchNote, setLaunchNote] = useState("Editorial, bible, and cadence verified.");

  // Drawers
  const [newStudioOpen, setNewStudioOpen] = useState(false);
  const [revisionTarget, setRevisionTarget] = useState<StudioSummary | null>(null);
  const [pinBibleOpen, setPinBibleOpen] = useState(false);
  const [openSlotOpen, setOpenSlotOpen] = useState(false);

  // Local Sandbox Preview state so interactive mutations work cleanly offline/sandbox
  const [sandboxStudios, setSandboxStudios] = useState<StudioSummary[]>(() => [...SANDBOX_STUDIOS]);
  const [studioContracts, setStudioContracts] = useState<Record<string, StudioContractMeta>>(() => ({
    ...DEFAULT_STUDIO_CONTRACTS,
  }));
  const [sandboxChannels, setSandboxChannels] = useState<ExtendedChannel[]>(() => [
    ...SANDBOX_CHANNELS,
  ]);
  const [sandboxBibles, setSandboxBibles] = useState<BibleIngredientRecord[]>(() => [
    ...SANDBOX_BIBLES,
  ]);
  const [sandboxSlots, setSandboxSlots] = useState<WeeklySlotRecord[]>(() => [...SANDBOX_SLOTS]);

  // Live Studio & Social Queries
  const studiosQuery = useQuery({
    queryKey: queryKeys.studios,
    queryFn: ({ signal }) => studioApi.listStudios({ signal }),
    enabled: isAuthenticated,
    staleTime: 30_000,
  });

  const channelsQuery = useQuery({
    queryKey: queryKeys.socialChannels,
    queryFn: ({ signal }) => socialApi.request<ExtendedChannel[]>("channels", { signal }),
    enabled: isAuthenticated,
    retry: false,
    staleTime: 30_000,
  });

  const socialUnconfigured =
    isAuthenticated && isSocialUnconfiguredError(channelsQuery.error);
  const socialLive = isAuthenticated && !socialUnconfigured;
  const useStudioSandbox = isSandboxPreview;
  const useSocialSandbox = isSandboxPreview || socialUnconfigured;

  const studios = useMemo(
    () => (useStudioSandbox ? sandboxStudios : (studiosQuery.data ?? [])),
    [sandboxStudios, studiosQuery.data, useStudioSandbox],
  );
  const channels = useMemo(
    () => (useSocialSandbox ? sandboxChannels : (channelsQuery.data ?? [])),
    [channelsQuery.data, sandboxChannels, useSocialSandbox],
  );

  const activeChannel = useMemo(
    () => channels.find((ch) => ch.id === selectedChannelId) ?? channels[0] ?? null,
    [channels, selectedChannelId],
  );

  const bibleQuery = useQuery({
    queryKey: ["social", "bible", activeChannel?.id ?? "none"],
    queryFn: ({ signal }) =>
      socialApi.request<BibleIngredientRecord[]>(
        `channels/${encodeURIComponent(activeChannel!.id)}/bible`,
        { signal },
      ),
    enabled: socialLive && Boolean(activeChannel),
    retry: false,
  });

  const slotsQuery = useQuery({
    queryKey: ["social", "slots", activeChannel?.id ?? "none"],
    queryFn: ({ signal }) =>
      socialApi.request<WeeklySlotRecord[]>(
        `slots?channel_id=${encodeURIComponent(activeChannel!.id)}`,
        { signal },
      ),
    enabled: socialLive && Boolean(activeChannel),
    retry: false,
  });

  const filteredStudios = useMemo(
    () =>
      roleFilter === "all"
        ? studios
        : studios.filter((studio) => studio.studio_role === roleFilter),
    [roleFilter, studios],
  );

  const activeBibles = useMemo(() => {
    if (!activeChannel) return [];
    if (!useSocialSandbox) return bibleQuery.data ?? [];
    return sandboxBibles.filter((item) => item.channel_id === activeChannel.id);
  }, [activeChannel, bibleQuery.data, sandboxBibles, useSocialSandbox]);

  const activeSlots = useMemo(() => {
    if (!activeChannel) return [];
    if (!useSocialSandbox) return slotsQuery.data ?? [];
    return sandboxSlots.filter((slot) => slot.channel_id === activeChannel.id);
  }, [activeChannel, sandboxSlots, slotsQuery.data, useSocialSandbox]);

  // Mutations
  const createStudioMutation = useMutation({
    mutationFn: async (payload: CreateStudioPayload) => {
      if (!isAuthenticated) {
        const created: StudioSummary = {
          id: `sb-studio-${Date.now()}`,
          slug: payload.slug,
          display_name: payload.display_name,
          engine_plugin: payload.engine_plugin,
          studio_role: payload.studio_role,
          active_revision_id: `rev-${payload.initial_revision.rev_num}`,
          status: "active",
        };
        setSandboxStudios((prev) => [...prev, created]);
        return created;
      }
      return studioApi.createStudio(payload);
    },
    onSuccess: (_created, payload) => {
      setStudioContracts((prev) => ({
        ...prev,
        [payload.slug]: {
          revNum: payload.initial_revision.rev_num,
          consumes: payload.initial_revision.consumes_products,
          produces: payload.initial_revision.produces_products,
        },
      }));
      void queryClient.invalidateQueries({ queryKey: queryKeys.studios });
      setNewStudioOpen(false);
      showToast({
        title: `Studio created: ${payload.slug}`,
        description: isAuthenticated
          ? "Registered in Production House via POST /api/v1/studios."
          : "Added to Sandbox Preview session.",
      });
    },
  });

  const createRevisionMutation = useMutation({
    mutationFn: async ({
      slug,
      payload,
    }: {
      slug: string;
      payload: CreateStudioRevisionPayload;
    }) => {
      if (!isAuthenticated) {
        setSandboxStudios((prev) =>
          prev.map((st) =>
            st.slug === slug ? { ...st, active_revision_id: `rev-${payload.revision.rev_num}` } : st,
          ),
        );
        return {
          id: `sb-rev-${Date.now()}`,
          studio_id: slug,
          rev_num: payload.revision.rev_num,
          consumes_products: payload.revision.consumes_products,
          produces_products: payload.revision.produces_products,
          config_sha256: "sandbox-sha256",
        };
      }
      return studioApi.createStudioRevision(slug, payload);
    },
    onSuccess: (rev, vars) => {
      setStudioContracts((prev) => ({
        ...prev,
        [vars.slug]: {
          revNum: rev.rev_num,
          consumes: vars.payload.revision.consumes_products,
          produces: vars.payload.revision.produces_products,
        },
      }));
      void queryClient.invalidateQueries({ queryKey: queryKeys.studios });
      setRevisionTarget(null);
      showToast({
        title: `Revision v${rev.rev_num} published`,
        description: `Updated contract for ${vars.slug}.`,
      });
    },
  });

  const pinBibleMutation = useMutation({
    mutationFn: async (input: {
      channelId: string;
      uri: string;
      kind: string;
      slug: string;
      selector: string;
      content_sha256: string;
      compiler_targets: string[];
      description: string;
    }) => {
      if (!socialLive) {
        const record: BibleIngredientRecord = {
          id: `sb-bib-${Date.now()}`,
          channel_id: input.channelId,
          uri: input.uri,
          kind: input.kind,
          slug: input.slug,
          selector: input.selector,
          content_sha256: input.content_sha256,
          compiler_targets: input.compiler_targets,
          description: input.description,
          updated_at: new Date().toISOString(),
        };
        setSandboxBibles((prev) => [record, ...prev]);
        return record;
      }
      return socialApi.request<BibleIngredientRecord>(
        `channels/${encodeURIComponent(input.channelId)}/bible`,
        {
          method: "POST",
          body: {
            uri: input.uri,
            kind: input.kind,
            slug: input.slug,
            selector: input.selector,
            content_sha256: input.content_sha256,
            compiler_targets: input.compiler_targets,
            description: input.description,
          },
        },
      );
    },
    onSuccess: (record, vars) => {
      void queryClient.invalidateQueries({ queryKey: ["social", "bible", vars.channelId] });
      setPinBibleOpen(false);
      showToast({
        title: "Bible ingredient pinned",
        description: `${record.uri} (${record.content_sha256.slice(0, 12)}...)`,
      });
    },
  });

  const approveLaunchMutation = useMutation({
    mutationFn: async ({ channelId, note }: { channelId: string; note: string }) => {
      // Strict JavaScript boolean (never string/number) required by server gate.
      const approved = true;
      if (!socialLive) {
        setSandboxChannels((prev) =>
          prev.map((ch) =>
            ch.id === channelId ? { ...ch, status: "live", lifecycle_state: "LIVE" } : ch,
          ),
        );
        return { id: channelId, lifecycle_state: "LIVE" as const };
      }
      return socialApi.request<{ id: string; lifecycle_state: ChannelLifecycleState }>(
        `channels/${encodeURIComponent(channelId)}/approve-launch`,
        {
          method: "POST",
          body: { approved, note },
        },
      );
    },
    onSuccess: (_res, vars) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.socialChannels });
      showToast({
        title: "Channel launch approved",
        description: `Channel ${vars.channelId} promoted to LIVE.`,
      });
    },
  });

  const openSlotMutation = useMutation({
    mutationFn: async (input: {
      channel_id: string;
      channel_slug: string;
      scheduled_at: string;
      format_kind: string;
      title: string;
      studio_slug: string;
    }) => {
      if (!socialLive) {
        const created: WeeklySlotRecord = {
          id: `sb-slot-${Date.now()}`,
          channel_id: input.channel_id,
          channel_slug: input.channel_slug,
          scheduled_at: input.scheduled_at,
          status: "open",
          format_kind: input.format_kind,
          title: input.title,
          studio_slug: input.studio_slug,
          order_id: null,
          shield_active: isWithinTMinus6hShield(input.scheduled_at),
        };
        setSandboxSlots((prev) => [created, ...prev]);
        return created;
      }
      return socialApi.request<WeeklySlotRecord>("slots", {
        method: "POST",
        body: {
          channel_id: input.channel_id,
          scheduled_at: input.scheduled_at,
          format_kind: input.format_kind,
          title: input.title,
          studio_slug: input.studio_slug,
        },
      });
    },
    onSuccess: (created, vars) => {
      void queryClient.invalidateQueries({ queryKey: ["social", "slots", vars.channel_id] });
      setOpenSlotOpen(false);
      showToast({
        title: "Weekly slot opened",
        description: created.title,
      });
    },
  });

  const commissionSlotMutation = useMutation({
    mutationFn: async (slot: WeeklySlotRecord) => {
      if (!socialLive) {
        setSandboxSlots((prev) =>
          prev.map((item) =>
            item.id === slot.id
              ? { ...item, status: "commissioned", order_id: `ord-${slot.id}` }
              : item,
          ),
        );
        return { slot_id: slot.id, order_id: `ord-${slot.id}` };
      }
      return socialApi.request<{ slot_id: string; order_id: string }>(
        `slots/${encodeURIComponent(slot.id)}/commission`,
        {
          method: "POST",
          body: {
            studio_slug: slot.studio_slug ?? studios[0]?.slug ?? "faceless-explainer",
            priority: 1,
          },
        },
      );
    },
    onSuccess: (res, slot) => {
      void queryClient.invalidateQueries({ queryKey: ["social", "slots", slot.channel_id] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      showToast({
        title: "Slot commissioned",
        description: `${slot.title} -> order ${res.order_id}`,
      });
    },
  });

  const lifecycleState: ChannelLifecycleState = activeChannel
    ? resolveLifecycleState(activeChannel)
    : "INCUBATING";
  const lifecycleIndex = LIFECYCLE_STAGES.findIndex((s) => s.id === lifecycleState);

  const tabs: readonly TabItem[] = [
    {
      value: "studios",
      label: `Studios & Revisions (${filteredStudios.length})`,
      content: (
        <section style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-4)" }}>
          <div className="studios-section-head">
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-1)" }}>
              <h2 style={{ fontSize: "var(--p-text-section)", fontWeight: 600 }}>
                Registered Production Studios
              </h2>
              <p style={{ fontSize: "var(--p-text-label)", color: "var(--ink-secondary)" }}>
                Immutable revision contracts defining typed consumes/produces product boundaries.
              </p>
            </div>
            <Button
              variant="primary"
              size="sm"
              leadingIcon={<PlusIcon size={15} />}
              onClick={() => {
                playSound("select");
                setNewStudioOpen(true);
              }}
            >
              New Studio
            </Button>
          </div>

          <div className="studios-grid-3" data-testid="studios-list-grid">
            {filteredStudios.map((studio) => {
              const contract = studioContracts[studio.slug] ?? {
                revNum: 1,
                consumes: ["brief"],
                produces: ["final_package"],
              };
              return (
                <Card key={studio.id} variant="panel" className="studios-card">
                  <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-3)" }}>
                    <div className="studios-chip-row" style={{ justifyContent: "space-between" }}>
                      <StatusChip
                        tone={studio.status === "active" ? "ok" : "neutral"}
                        label={studio.studio_role}
                        mono
                      />
                      <Pill mono tone="active">
                        rev v{contract.revNum}
                      </Pill>
                    </div>

                    <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-1)" }}>
                      <h3 style={{ fontSize: "var(--p-text-title)", fontWeight: 600 }}>
                        {studio.display_name}
                      </h3>
                      <span
                        className="lumen-mono"
                        style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}
                      >
                        {studio.slug} · plugin:{studio.engine_plugin}
                      </span>
                    </div>

                    <div className="studios-io-box">
                      <div className="studios-io-col">
                        <span
                          className="lumen-mono"
                          style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}
                        >
                          CONSUMES
                        </span>
                        <div className="studios-chip-row">
                          {contract.consumes.length === 0 ? (
                            <Pill mono tone="neutral">
                              none
                            </Pill>
                          ) : (
                            contract.consumes.map((prod) => (
                              <Pill key={prod} mono tone="neutral">
                                {prod}
                              </Pill>
                            ))
                          )}
                        </div>
                      </div>
                      <div className="studios-io-col">
                        <span
                          className="lumen-mono"
                          style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}
                        >
                          PRODUCES
                        </span>
                        <div className="studios-chip-row">
                          {contract.produces.map((prod) => (
                            <Pill key={prod} mono tone="ok">
                              {prod}
                            </Pill>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div
                    className="studios-chip-row"
                    style={{
                      justifyContent: "space-between",
                      paddingTop: "var(--p-space-2)",
                      borderTop: "1px solid var(--hairline-subtle)",
                    }}
                  >
                    <span
                      className="lumen-mono"
                      style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}
                    >
                      {studio.active_revision_id ? `active:${studio.active_revision_id.slice(0, 8)}` : "no active rev"}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      leadingIcon={<RefreshIcon size={14} />}
                      onClick={() => {
                        playSound("select");
                        setRevisionTarget(studio);
                      }}
                    >
                      New Revision
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>
        </section>
      ),
    },
    {
      value: "bible",
      label: `Pure Creative Bible ("Ingredients") (${activeBibles.length})`,
      content: (
        <section style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-4)" }}>
          <div className="studios-section-head">
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}>
              <div className="studios-chip-row">
                <h2 style={{ fontSize: "var(--p-text-section)", fontWeight: 600 }}>
                  Pure Creative Bible — {activeChannel?.display_name ?? "No Channel"}
                </h2>
                <StatusChip tone="ok" label="Zero Vendor IDs / Zero Host Paths" />
              </div>
              <p style={{ fontSize: "var(--p-text-label)", color: "var(--ink-secondary)" }}>
                Portable <span className="lumen-mono">lumen://bible/&lt;ch&gt;/&lt;kind&gt;/&lt;slug&gt;@hero</span>{" "}
                ingredients hashed client-side before pinning.
              </p>
            </div>
            <Button
              variant="primary"
              size="sm"
              leadingIcon={<PlusIcon size={15} />}
              disabled={!activeChannel}
              onClick={() => {
                playSound("select");
                setPinBibleOpen(true);
              }}
            >
              Pin Bible Ingredient
            </Button>
          </div>

          <div className="studios-grid-2" data-testid="bible-ingredients-grid">
            {activeBibles.length === 0 ? (
              <Card variant="panel">
                <p style={{ color: "var(--ink-secondary)" }}>
                  No bible ingredients pinned for {activeChannel?.display_name ?? "this channel"}{" "}
                  yet. Pin a vendor-free <span className="lumen-mono">lumen://bible/...</span>{" "}
                  ingredient above.
                </p>
              </Card>
            ) : (
              activeBibles.map((item) => (
                <Card key={item.id} variant="panel" className="studios-card">
                  <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-3)" }}>
                    <div className="studios-chip-row" style={{ justifyContent: "space-between" }}>
                      <Pill mono tone="active">
                        <LayersIcon size={13} />
                        {item.kind}
                      </Pill>
                      <Pill tone="ok">Zero Vendor IDs / Zero Host Paths</Pill>
                    </div>

                    <div className="studios-uri-banner lumen-mono">{item.uri}</div>

                    <p style={{ color: "var(--ink-secondary)", fontSize: "var(--p-text-body)" }}>
                      {item.description}
                    </p>

                    <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}>
                      <span
                        className="lumen-mono"
                        style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}
                      >
                        COMPILER TARGETS
                      </span>
                      <div className="studios-chip-row">
                        {item.compiler_targets.map((target) => (
                          <Pill key={target} tone="neutral">
                            {target}
                          </Pill>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div
                    className="studios-chip-row"
                    style={{
                      justifyContent: "space-between",
                      paddingTop: "var(--p-space-2)",
                      borderTop: "1px solid var(--hairline-subtle)",
                    }}
                  >
                    <span
                      className="lumen-mono"
                      style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}
                    >
                      sha256:{item.content_sha256.slice(0, 16)}...
                    </span>
                    <Pill mono tone="neutral">
                      @{item.selector}
                    </Pill>
                  </div>
                </Card>
              ))
            )}
          </div>
        </section>
      ),
    },
    {
      value: "slates",
      label: `Weekly Slates & Launch Gates (${activeSlots.length})`,
      content: (
        <section style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-5)" }}>
          {/* Channel Lifecycle Bar + Human Launch Gate */}
          <Card variant="panel" className="lifecycle-card" data-testid="channel-lifecycle-card">
            <div className="studios-section-head">
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-1)" }}>
                <h2 style={{ fontSize: "var(--p-text-section)", fontWeight: 600 }}>
                  Channel Lifecycle — {activeChannel?.display_name ?? "No Channel"}
                </h2>
                <span
                  className="lumen-mono"
                  style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}
                >
                  timezone:{activeChannel?.timezone ?? "Asia/Kolkata"} · published:
                  {activeChannel?.published_count ?? 0}
                </span>
              </div>
              <StatusChip
                tone={lifecycleState === "LIVE" ? "ok" : "caution"}
                label={lifecycleState}
                mono
              />
            </div>

            <div className="lifecycle-steps" role="list" aria-label="Channel lifecycle progression">
              {LIFECYCLE_STAGES.map((stage, idx) => {
                const state =
                  idx < lifecycleIndex
                    ? "complete"
                    : idx === lifecycleIndex
                      ? "current"
                      : "upcoming";
                return (
                  <div
                    key={stage.id}
                    role="listitem"
                    className="lifecycle-step"
                    data-stage={stage.id}
                    data-stage-state={state}
                  >
                    <span
                      className="lumen-mono"
                      style={{
                        fontSize: "var(--p-text-label)",
                        fontWeight: 600,
                        color: "var(--ink-primary)",
                      }}
                    >
                      {stage.title}
                    </span>
                    <span style={{ fontSize: "var(--p-text-label)", color: "var(--ink-secondary)" }}>
                      {stage.hint}
                    </span>
                  </div>
                );
              })}
            </div>

            {activeChannel && lifecycleState !== "LIVE" ? (
              <div className="lifecycle-gate-row">
                <label
                  htmlFor="launch-approval-note"
                  className="studios-field"
                  style={{ flex: "1 1 260px" }}
                >
                  <span className="studios-field-label lumen-mono">
                    <span>HUMAN LAUNCH GATE NOTE (human:approve_launch)</span>
                    <span>strict bool</span>
                  </span>
                  <input
                    id="launch-approval-note"
                    type="text"
                    value={launchNote}
                    onChange={(e) => setLaunchNote(e.target.value)}
                    className="shell-input"
                  />
                </label>

                <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)", alignItems: "flex-end" }}>
                  {isAuthenticated && !isHuman ? (
                    <Pill tone="alarm">Human JWT required server-side</Pill>
                  ) : null}
                  <HoldToConfirmButton
                    label={`Hold 2s: Approve Launch (${activeChannel.display_name})`}
                    holdingLabel="Keep holding to promote to LIVE..."
                    confirmedLabel="Launch Approved"
                    disabled={approveLaunchMutation.isPending}
                    onConfirm={() => {
                      approveLaunchMutation.mutate({
                        channelId: activeChannel.id,
                        note: launchNote.trim() || "Approved via console",
                      });
                    }}
                  />
                </div>
              </div>
            ) : (
              <div className="studios-chip-row">
                <StatusChip tone="ok" label="Human Launch Gate Cleared — Channel LIVE" />
              </div>
            )}
          </Card>

          {/* Weekly Slot Board */}
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-4)" }}>
            <div className="studios-section-head">
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-1)" }}>
                <h2 style={{ fontSize: "var(--p-text-section)", fontWeight: 600 }}>
                  Weekly Slot Board
                </h2>
                <p style={{ fontSize: "var(--p-text-label)", color: "var(--ink-secondary)" }}>
                  {activeChannel?.timezone === "America/New_York"
                    ? "US slot cadence shown in both ET and IST with automatic T-6h slot shield."
                    : "Slot cadence formatted in IST (UTC+5:30) with automatic T-6h slot shield."}
                </p>
              </div>
              <Button
                variant="primary"
                size="sm"
                leadingIcon={<PlusIcon size={15} />}
                disabled={!activeChannel}
                onClick={() => {
                  playSound("select");
                  setOpenSlotOpen(true);
                }}
              >
                Open Slot
              </Button>
            </div>

            <div className="studios-grid-2" data-testid="weekly-slots-grid">
              {activeSlots.length === 0 ? (
                <Card variant="panel">
                  <p style={{ color: "var(--ink-secondary)" }}>
                    No weekly slots scheduled for {activeChannel?.display_name ?? "this channel"}.
                    Open a new slot above.
                  </p>
                </Card>
              ) : (
                activeSlots.map((slot) => {
                  const shieldActive =
                    slot.shield_active ?? isWithinTMinus6hShield(slot.scheduled_at);
                  const formattedAir = formatSlotSchedule(
                    slot.scheduled_at,
                    activeChannel?.timezone,
                  );
                  return (
                    <Card key={slot.id} variant="panel" className="studios-card">
                      <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-3)" }}>
                        <div className="studios-chip-row" style={{ justifyContent: "space-between" }}>
                          <StatusChip
                            tone={
                              slot.status === "open"
                                ? "caution"
                                : slot.status === "commissioned" || slot.status === "in_dailies"
                                  ? "active"
                                  : "ok"
                            }
                            label={slot.status}
                            mono
                          />
                          <Pill tone={shieldActive ? "caution" : "ok"}>
                            <ShieldIcon size={13} />
                            {shieldActive ? "T-6h Shield Active" : "T-6h Shield Armed"}
                          </Pill>
                        </div>

                        <h3 style={{ fontSize: "var(--p-text-title)", fontWeight: 600 }}>
                          {slot.title}
                        </h3>

                        <div className="studios-chip-row">
                          <Pill mono tone="neutral">
                            <ClockIcon size={13} />
                            {formattedAir}
                          </Pill>
                          <Pill mono tone="neutral">
                            {slot.format_kind}
                          </Pill>
                        </div>
                      </div>

                      <div
                        className="studios-chip-row"
                        style={{
                          justifyContent: "space-between",
                          paddingTop: "var(--p-space-2)",
                          borderTop: "1px solid var(--hairline-subtle)",
                        }}
                      >
                        <span
                          className="lumen-mono"
                          style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}
                        >
                          {slot.order_id
                            ? `order:${slot.order_id}`
                            : `studio:${slot.studio_slug ?? "unassigned"}`}
                        </span>
                        {slot.status === "open" ? (
                          <Button
                            variant="glass"
                            size="sm"
                            loading={commissionSlotMutation.isPending}
                            onClick={() => {
                              playSound("select");
                              commissionSlotMutation.mutate(slot);
                            }}
                          >
                            Commission Slot
                          </Button>
                        ) : (
                          <Pill mono tone="ok">
                            Commissioned
                          </Pill>
                        )}
                      </div>
                    </Card>
                  );
                })
              )}
            </div>
          </div>
        </section>
      ),
    },
  ];

  return (
    <div className="studios-page">
      <header className="studios-header">
        <div className="studios-title-col">
          <h1 data-page-heading="" tabIndex={-1} className="studios-title">
            Studios, Creative Bibles &amp; Weekly Slates
          </h1>
          <p className="studios-subtitle">
            Register Production House studio revisions, pin vendor-free{" "}
            <span className="lumen-mono">lumen://bible/...</span> ingredients with client SHA-256
            digests, and clear human channel launch gates.
          </p>
        </div>

        <div className="studios-chip-row">
          {isSandboxPreview ? (
            <>
              <StatusChip tone="caution" label={SANDBOX_PREVIEW_LABEL} />
              <Button
                variant="primary"
                size="sm"
                leadingIcon={<LockIcon size={14} />}
                onClick={openSessionModal}
              >
                Connect Session
              </Button>
            </>
          ) : socialUnconfigured ? (
            <StatusChip tone="caution" label="Social Proxy 503 · Bible/Slates in Sandbox" />
          ) : (
            <StatusChip tone="ok" label="Studio + Social Planes Connected" />
          )}
        </div>
      </header>

      {/* Studio Role & Channel Filter Pill Bars */}
      <section className="studios-filter-bar" aria-label="Studio and channel filters">
        <div className="studios-filter-row" role="group" aria-label="Filter studios by role">
          <span className="studios-filter-label lumen-mono">STUDIO ROLE</span>
          {(["all", "turnkey", "generator", "assembler"] as const).map((role) => (
            <FilterChip
              key={role}
              pressed={roleFilter === role}
              onPressedChange={() => {
                playSound("select");
                setRoleFilter(role);
              }}
            >
              {role === "all" ? "All Studios" : role}
            </FilterChip>
          ))}
        </div>

        <div className="studios-filter-row" role="group" aria-label="Select active channel">
          <span className="studios-filter-label lumen-mono">CHANNEL</span>
          {channels.map((ch) => (
            <FilterChip
              key={ch.id}
              pressed={activeChannel?.id === ch.id}
              onPressedChange={() => {
                playSound("select");
                setSelectedChannelId(ch.id);
              }}
            >
              {ch.display_name}
              {ch.timezone === "America/New_York" ? " (ET/IST)" : " (IST)"}
            </FilterChip>
          ))}
        </div>
      </section>

      <Tabs
        items={tabs}
        defaultValue="studios"
        ariaLabel="Studios, Creative Bibles, and Weekly Slates tabs"
      />

      {/* New Studio Drawer */}
      <Drawer
        open={newStudioOpen}
        onOpenChange={setNewStudioOpen}
        title="Register New Studio"
        description="POST /api/v1/studios — create a channel-agnostic studio and its initial immutable revision."
        className="studios-drawer"
      >
        <NewStudioForm
          key={newStudioOpen ? "studio-open" : "studio-closed"}
          submitting={createStudioMutation.isPending}
          onSubmit={(payload) => createStudioMutation.mutate(payload)}
        />
      </Drawer>

      {/* New Studio Revision Drawer */}
      <Drawer
        open={revisionTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevisionTarget(null);
        }}
        title={revisionTarget ? `New Revision — ${revisionTarget.display_name}` : "New Revision"}
        description="POST /api/v1/studios/{slug}/revisions — publish a new immutable contract revision."
        className="studios-drawer"
      >
        {revisionTarget ? (
          <NewRevisionForm
            key={revisionTarget.slug}
            studio={revisionTarget}
            currentRevNum={studioContracts[revisionTarget.slug]?.revNum ?? 1}
            defaultConsumes={(studioContracts[revisionTarget.slug]?.consumes ?? ["brief"]).join(", ")}
            defaultProduces={(studioContracts[revisionTarget.slug]?.produces ?? ["final_package"]).join(", ")}
            submitting={createRevisionMutation.isPending}
            onSubmit={(payload) =>
              createRevisionMutation.mutate({ slug: revisionTarget.slug, payload })
            }
          />
        ) : null}
      </Drawer>

      {/* Pin Bible Ingredient Drawer */}
      <Drawer
        open={pinBibleOpen}
        onOpenChange={setPinBibleOpen}
        title="Pin Pure Creative Bible Ingredient"
        description="Computes client-side SHA-256 via Web Crypto before posting to /api/social/api/v1/channels/{id}/bible."
        className="studios-drawer"
      >
        {activeChannel ? (
          <PinBibleForm
            key={`${pinBibleOpen ? "open" : "closed"}:${activeChannel.id}`}
            channel={activeChannel}
            submitting={pinBibleMutation.isPending}
            onSubmit={(payload) => pinBibleMutation.mutate(payload)}
          />
        ) : null}
      </Drawer>

      {/* Open Weekly Slot Drawer */}
      <Drawer
        open={openSlotOpen}
        onOpenChange={setOpenSlotOpen}
        title="Open Weekly Slot"
        description="POST /api/social/api/v1/slots — reserve a new air slot for the active channel."
        className="studios-drawer"
      >
        {activeChannel ? (
          <OpenSlotForm
            key={`${openSlotOpen ? "open" : "closed"}:${activeChannel.id}`}
            channel={activeChannel}
            studios={studios}
            submitting={openSlotMutation.isPending}
            onSubmit={(payload) => openSlotMutation.mutate(payload)}
          />
        ) : null}
      </Drawer>
    </div>
  );
}

interface NewStudioFormProps {
  submitting: boolean;
  onSubmit: (payload: CreateStudioPayload) => void;
}

function NewStudioForm({ submitting, onSubmit }: NewStudioFormProps) {
  const [slug, setSlug] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [enginePlugin, setEnginePlugin] = useState("faceless-explainer");
  const [studioRole, setStudioRole] = useState<StudioRole>("turnkey");
  const [consumes, setConsumes] = useState("brief");
  const [produces, setProduces] = useState("final_package");
  const [configText, setConfigText] = useState('{"fps": 30}');
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    const cleanSlug = slug.trim();
    if (!SLUG_RE.test(cleanSlug)) {
      setError("Studio slug must match lowercase pattern ^[a-z0-9][a-z0-9_-]*$.");
      return;
    }
    if (!displayName.trim()) {
      setError("Display name is required.");
      return;
    }
    const producesList = parseCsvList(produces);
    if (producesList.length === 0) {
      setError("At least one produced product is required.");
      return;
    }
    let parsedConfig: Record<string, unknown>;
    try {
      const raw: unknown = JSON.parse(configText);
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        setError("Config JSON must be a JSON object.");
        return;
      }
      parsedConfig = raw as Record<string, unknown>;
    } catch {
      setError("Config JSON is not valid JSON.");
      return;
    }

    onSubmit({
      slug: cleanSlug,
      display_name: displayName.trim(),
      engine_plugin: enginePlugin.trim() || "faceless-explainer",
      studio_role: studioRole,
      initial_revision: {
        studio_slug: cleanSlug,
        rev_num: 1,
        studio_role: studioRole,
        consumes_products: parseCsvList(consumes),
        produces_products: producesList,
        config_json: parsedConfig,
      },
    });
  };

  return (
    <form className="studios-form" onSubmit={handleSubmit}>
      <label className="studios-field" htmlFor="new-studio-slug">
        <span className="studios-field-label lumen-mono">Studio Slug</span>
        <input
          id="new-studio-slug"
          type="text"
          value={slug}
          onChange={(e) => setSlug(e.target.value)}
          placeholder="motion-explainer"
          className="shell-input"
        />
      </label>

      <label className="studios-field" htmlFor="new-studio-name">
        <span className="studios-field-label lumen-mono">Display Name</span>
        <input
          id="new-studio-name"
          type="text"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          placeholder="Motion Explainer Studio"
          className="shell-input"
        />
      </label>

      <label className="studios-field" htmlFor="new-studio-plugin">
        <span className="studios-field-label lumen-mono">Engine Plugin</span>
        <input
          id="new-studio-plugin"
          type="text"
          value={enginePlugin}
          onChange={(e) => setEnginePlugin(e.target.value)}
          className="shell-input"
        />
      </label>

      <label className="studios-field" htmlFor="new-studio-role">
        <span className="studios-field-label lumen-mono">Studio Role</span>
        <select
          id="new-studio-role"
          value={studioRole}
          onChange={(e) => setStudioRole(e.target.value as StudioRole)}
          className="studios-select"
        >
          <option value="turnkey">turnkey</option>
          <option value="generator">generator</option>
          <option value="assembler">assembler</option>
        </select>
      </label>

      <label className="studios-field" htmlFor="new-studio-consumes">
        <span className="studios-field-label lumen-mono">Consumes Products (comma-separated)</span>
        <input
          id="new-studio-consumes"
          type="text"
          value={consumes}
          onChange={(e) => setConsumes(e.target.value)}
          className="shell-input"
        />
      </label>

      <label className="studios-field" htmlFor="new-studio-produces">
        <span className="studios-field-label lumen-mono">Produces Products (comma-separated)</span>
        <input
          id="new-studio-produces"
          type="text"
          value={produces}
          onChange={(e) => setProduces(e.target.value)}
          className="shell-input"
        />
      </label>

      <label className="studios-field" htmlFor="new-studio-config">
        <span className="studios-field-label lumen-mono">Initial Config JSON</span>
        <textarea
          id="new-studio-config"
          value={configText}
          onChange={(e) => setConfigText(e.target.value)}
          className="studios-textarea"
        />
      </label>

      {error ? (
        <div role="alert" className="studios-error">
          {error}
        </div>
      ) : null}

      <Button type="submit" variant="primary" size="md" loading={submitting}>
        Create Studio
      </Button>
    </form>
  );
}

interface NewRevisionFormProps {
  studio: StudioSummary;
  currentRevNum: number;
  defaultConsumes: string;
  defaultProduces: string;
  submitting: boolean;
  onSubmit: (payload: CreateStudioRevisionPayload) => void;
}

function NewRevisionForm({
  studio,
  currentRevNum,
  defaultConsumes,
  defaultProduces,
  submitting,
  onSubmit,
}: NewRevisionFormProps) {
  const [revNum, setRevNum] = useState(String(currentRevNum + 1));
  const [consumes, setConsumes] = useState(defaultConsumes);
  const [produces, setProduces] = useState(defaultProduces);
  const [changelog, setChangelog] = useState("Updated render preset and pacing");
  const [configText, setConfigText] = useState('{"fps": 30, "aspect": "9:16"}');
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    const parsedRev = Number.parseInt(revNum, 10);
    if (!Number.isFinite(parsedRev) || parsedRev < 1) {
      setError("Revision number must be a positive integer.");
      return;
    }
    const producesList = parseCsvList(produces);
    if (producesList.length === 0) {
      setError("At least one produced product is required.");
      return;
    }
    let parsedConfig: Record<string, unknown>;
    try {
      const raw: unknown = JSON.parse(configText);
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        setError("Config JSON must be a JSON object.");
        return;
      }
      parsedConfig = raw as Record<string, unknown>;
    } catch {
      setError("Config JSON is not valid JSON.");
      return;
    }

    onSubmit({
      studio_slug: studio.slug,
      changelog: changelog.trim(),
      revision: {
        studio_slug: studio.slug,
        rev_num: parsedRev,
        studio_role: studio.studio_role,
        consumes_products: parseCsvList(consumes),
        produces_products: producesList,
        config_json: parsedConfig,
      },
    });
  };

  return (
    <form className="studios-form" onSubmit={handleSubmit}>
      <label className="studios-field" htmlFor="rev-num-input">
        <span className="studios-field-label lumen-mono">Revision Number</span>
        <input
          id="rev-num-input"
          type="number"
          min={1}
          value={revNum}
          onChange={(e) => setRevNum(e.target.value)}
          className="shell-input"
        />
      </label>

      <label className="studios-field" htmlFor="rev-consumes-input">
        <span className="studios-field-label lumen-mono">Consumes Products</span>
        <input
          id="rev-consumes-input"
          type="text"
          value={consumes}
          onChange={(e) => setConsumes(e.target.value)}
          className="shell-input"
        />
      </label>

      <label className="studios-field" htmlFor="rev-produces-input">
        <span className="studios-field-label lumen-mono">Produces Products</span>
        <input
          id="rev-produces-input"
          type="text"
          value={produces}
          onChange={(e) => setProduces(e.target.value)}
          className="shell-input"
        />
      </label>

      <label className="studios-field" htmlFor="rev-changelog-input">
        <span className="studios-field-label lumen-mono">Changelog</span>
        <input
          id="rev-changelog-input"
          type="text"
          value={changelog}
          onChange={(e) => setChangelog(e.target.value)}
          className="shell-input"
        />
      </label>

      <label className="studios-field" htmlFor="rev-config-input">
        <span className="studios-field-label lumen-mono">Revision Config JSON</span>
        <textarea
          id="rev-config-input"
          value={configText}
          onChange={(e) => setConfigText(e.target.value)}
          className="studios-textarea"
        />
      </label>

      {error ? (
        <div role="alert" className="studios-error">
          {error}
        </div>
      ) : null}

      <Button type="submit" variant="primary" size="md" loading={submitting}>
        Publish Revision
      </Button>
    </form>
  );
}

interface PinBibleFormProps {
  channel: ExtendedChannel;
  submitting: boolean;
  onSubmit: (payload: {
    channelId: string;
    uri: string;
    kind: string;
    slug: string;
    selector: string;
    content_sha256: string;
    compiler_targets: string[];
    description: string;
  }) => void;
}

function PinBibleForm({ channel, submitting, onSubmit }: PinBibleFormProps) {
  const [kind, setKind] = useState("character");
  const [slug, setSlug] = useState("");
  const [selector, setSelector] = useState("hero");
  const [description, setDescription] = useState("");
  const [specContent, setSpecContent] = useState("");
  const [targets, setTargets] = useState<string[]>(["Flow Engine", "HyperFrames Canvas"]);
  const [hashing, setHashing] = useState(false);
  const [computedDigest, setComputedDigest] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const previewUri = `lumen://bible/${channel.slug}/${kind}/${slug.trim() || "slug"}@${selector.trim() || "hero"}`;

  const toggleTarget = (target: string) => {
    setTargets((prev) =>
      prev.includes(target) ? prev.filter((item) => item !== target) : [...prev, target],
    );
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    const cleanSlug = slug.trim();
    const cleanSelector = selector.trim();
    const cleanContent = specContent.trim();

    if (!SLUG_RE.test(cleanSlug)) {
      setError("Ingredient slug must match lowercase ^[a-z0-9][a-z0-9_-]*$.");
      return;
    }
    if (!SELECTOR_RE.test(cleanSelector) || cleanSelector.includes("..")) {
      setError("Selector must match ^[a-z0-9][a-z0-9_.-]*$ without path traversal.");
      return;
    }
    if (!cleanContent) {
      setError("Ingredient specification payload is required to compute SHA-256.");
      return;
    }
    if (HOST_PATH_RE.test(cleanContent) || HOST_PATH_RE.test(description)) {
      setError("Host drive paths and private CGNAT IPs are forbidden in Pure Creative Bibles.");
      return;
    }
    if (targets.length === 0) {
      setError("Select at least one compiler target.");
      return;
    }

    setHashing(true);
    try {
      const digest = await computeSha256Hex(cleanContent);
      setComputedDigest(digest);
      onSubmit({
        channelId: channel.id,
        uri: `lumen://bible/${channel.slug}/${kind}/${cleanSlug}@${cleanSelector}`,
        kind,
        slug: cleanSlug,
        selector: cleanSelector,
        content_sha256: digest,
        compiler_targets: targets,
        description: description.trim() || "Pinned pure creative bible ingredient.",
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to compute SHA-256 digest.");
    } finally {
      setHashing(false);
    }
  };

  return (
    <form className="studios-form" onSubmit={(e) => void handleSubmit(e)}>
      <StatusChip tone="ok" label="Zero Vendor IDs / Zero Host Paths" />
      <div className="studios-uri-banner lumen-mono">{previewUri}</div>

      <label className="studios-field" htmlFor="bible-kind-select">
        <span className="studios-field-label lumen-mono">Ingredient Kind</span>
        <select
          id="bible-kind-select"
          value={kind}
          onChange={(e) => setKind(e.target.value)}
          className="studios-select"
        >
          <option value="character">character</option>
          <option value="room">room</option>
          <option value="palette">palette</option>
          <option value="voice_spec">voice_spec</option>
          <option value="style_guide">style_guide</option>
        </select>
      </label>

      <label className="studios-field" htmlFor="bible-slug-input">
        <span className="studios-field-label lumen-mono">Ingredient Slug</span>
        <input
          id="bible-slug-input"
          type="text"
          value={slug}
          onChange={(e) => setSlug(e.target.value)}
          placeholder="orbit-rig"
          className="shell-input"
        />
      </label>

      <label className="studios-field" htmlFor="bible-selector-input">
        <span className="studios-field-label lumen-mono">Selector</span>
        <input
          id="bible-selector-input"
          type="text"
          value={selector}
          onChange={(e) => setSelector(e.target.value)}
          placeholder="hero"
          className="shell-input"
        />
      </label>

      <label className="studios-field" htmlFor="bible-desc-input">
        <span className="studios-field-label lumen-mono">Creative Summary</span>
        <input
          id="bible-desc-input"
          type="text"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Neutral lighting and framing spec"
          className="shell-input"
        />
      </label>

      <label className="studios-field" htmlFor="bible-payload-input">
        <span className="studios-field-label lumen-mono">
          <span>Ingredient Spec Payload (hashed via SHA-256)</span>
          <span>UTF-8</span>
        </span>
        <textarea
          id="bible-payload-input"
          value={specContent}
          onChange={(e) => setSpecContent(e.target.value)}
          placeholder='{"palette": "obsidian-void", "aspect": "9:16"}'
          className="studios-textarea"
        />
      </label>

      <div className="studios-field">
        <span className="studios-field-label lumen-mono">Compiler Targets</span>
        <div className="studios-chip-row" role="group" aria-label="Bible compiler targets">
          {COMPILER_TARGETS.map((target) => (
            <FilterChip
              key={target}
              pressed={targets.includes(target)}
              onPressedChange={() => toggleTarget(target)}
            >
              {target}
            </FilterChip>
          ))}
        </div>
      </div>

      {computedDigest ? (
        <Pill mono tone="ok">
          sha256:{computedDigest.slice(0, 20)}...
        </Pill>
      ) : null}

      {error ? (
        <div role="alert" className="studios-error">
          {error}
        </div>
      ) : null}

      <Button type="submit" variant="primary" size="md" loading={hashing || submitting}>
        Compute SHA-256 &amp; Pin
      </Button>
    </form>
  );
}

interface OpenSlotFormProps {
  channel: ExtendedChannel;
  studios: readonly StudioSummary[];
  submitting: boolean;
  onSubmit: (payload: {
    channel_id: string;
    channel_slug: string;
    scheduled_at: string;
    format_kind: string;
    title: string;
    studio_slug: string;
  }) => void;
}

function OpenSlotForm({ channel, studios, submitting, onSubmit }: OpenSlotFormProps) {
  const [title, setTitle] = useState("");
  const [scheduledAt, setScheduledAt] = useState("2026-12-23T17:00:00Z");
  const [formatKind, setFormatKind] = useState("9:16 Short");
  const [studioSlug, setStudioSlug] = useState(studios[0]?.slug ?? "faceless-explainer");
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    if (!title.trim()) {
      setError("Slot working title is required.");
      return;
    }
    const parsed = new Date(scheduledAt.trim());
    if (Number.isNaN(parsed.getTime())) {
      setError("Scheduled air time must be a valid ISO-8601 timestamp.");
      return;
    }
    onSubmit({
      channel_id: channel.id,
      channel_slug: channel.slug,
      scheduled_at: parsed.toISOString(),
      format_kind: formatKind,
      title: title.trim(),
      studio_slug: studioSlug,
    });
  };

  return (
    <form className="studios-form" onSubmit={handleSubmit}>
      <label className="studios-field" htmlFor="slot-title-input">
        <span className="studios-field-label lumen-mono">Working Title</span>
        <input
          id="slot-title-input"
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="How Deep Is the Mariana Trench vs Moon Orbit"
          className="shell-input"
        />
      </label>

      <label className="studios-field" htmlFor="slot-time-input">
        <span className="studios-field-label lumen-mono">
          <span>Air Time (ISO-8601 UTC)</span>
          <span>{formatSlotSchedule(scheduledAt, channel.timezone)}</span>
        </span>
        <input
          id="slot-time-input"
          type="text"
          value={scheduledAt}
          onChange={(e) => setScheduledAt(e.target.value)}
          className="shell-input"
        />
      </label>

      <label className="studios-field" htmlFor="slot-format-select">
        <span className="studios-field-label lumen-mono">Format</span>
        <select
          id="slot-format-select"
          value={formatKind}
          onChange={(e) => setFormatKind(e.target.value)}
          className="studios-select"
        >
          <option value="9:16 Short">9:16 Short</option>
          <option value="16:9 Feature">16:9 Feature</option>
          <option value="18-Slide Carousel">18-Slide Carousel</option>
        </select>
      </label>

      <label className="studios-field" htmlFor="slot-studio-select">
        <span className="studios-field-label lumen-mono">Assigned Studio</span>
        <select
          id="slot-studio-select"
          value={studioSlug}
          onChange={(e) => setStudioSlug(e.target.value)}
          className="studios-select"
        >
          {studios.map((st) => (
            <option key={st.slug} value={st.slug}>
              {st.display_name} ({st.slug})
            </option>
          ))}
        </select>
      </label>

      {error ? (
        <div role="alert" className="studios-error">
          {error}
        </div>
      ) : null}

      <Button type="submit" variant="primary" size="md" loading={submitting}>
        Create Weekly Slot
      </Button>
    </form>
  );
}
