import {
  AlertTriangleIcon,
  Button,
  Card,
  ClockIcon,
  FilterChip,
  HoldToConfirmButton,
  LockIcon,
  Meter,
  Pill,
  RefreshIcon,
  ShieldIcon,
  SparklineChart,
  StatusChip,
  TrashIcon,
  playSound,
  useToast,
  type SignalTone,
  type SparklineSeries,
} from "@lumen/design-system";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { SANDBOX_PREVIEW_LABEL, useAuth } from "../api/auth";
import { isSocialUnconfiguredError, queryKeys, socialApi } from "../api/client";
import type { SocialChannelSummary } from "../api/types";
import "./publish.css";

// ---------------------------------------------------------------------------------------------
// Live Lumen Social DTOs (matching lumen_social/surfaces/api/*)

export interface PublishChannelRecord extends SocialChannelSummary {
  niche?: string;
  timezone?: string;
  lifecycle_state?: string;
  publisher_backend?: string;
  ai_disclosure_default?: boolean;
  draft_mode?: boolean;
}

export interface PublishSlotRecord {
  id: string;
  channel_id: string;
  slot_key?: string;
  scheduled_for?: string;
  scheduled_at?: string;
  hold_state?: string;
  status?: string;
  target_platforms?: string[];
  active_commission_id?: string | null;
  title?: string | null;
}

export interface SocialAccountRecord {
  id: string;
  channel_id: string;
  platform: string;
  provider: string;
  external_account_id: string;
  display_name: string;
  handle: string;
  oauth_app_key: string;
  status: string;
  ai_disclosure_default: boolean;
  token_expires_at: string | null;
  last_checked_at: string | null;
  last_error: string | null;
}

export interface DeliveryAuditRecord {
  id: string;
  slot_id: string;
  channel_id: string;
  social_account_id: string;
  dailies_review_id: string | null;
  publisher_backend: string;
  platform: string;
  post_type: string;
  idempotency_key: string;
  state: string;
  scheduled_for: string | null;
  remote_post_id: string | null;
  remote_url: string | null;
  title: string;
  ai_disclosure_sent: boolean;
  last_error: string | null;
}

export interface AtomicRecallResponse {
  delivery: DeliveryAuditRecord;
  slot_hold_state: string;
  slot_scheduled_for: string;
}

export interface T6hSweepResponse {
  released_count: number;
  released_slots: PublishSlotRecord[];
}

export interface QuotaBucketSummary {
  oauth_app_key: string;
  bucket_name: string;
  used: number;
  limit: number;
  remaining: number;
}

export interface QuotaSummaryResponse {
  bucket_date_pt: string;
  buckets: QuotaBucketSummary[];
}

export interface CommentReplyRecord {
  id: string;
  channel_id: string;
  social_account_id: string;
  platform: string;
  remote_thread_id: string;
  remote_post_id: string;
  author_name: string;
  comment_text: string;
  reply_draft_text: string | null;
  reply_status: string;
  approved_by_actor: string | null;
  approved_at: string | null;
}

export interface AnalyticsSummaryResponse {
  channel_id: string;
  slug: string;
  lifecycle_state: string;
  snapshot_count: number;
  total_views: number;
  total_likes: number;
  total_comments: number;
  total_shares: number;
  total_estimated_revenue_usd: string;
}

export interface SunsetEvaluationRecord {
  recommend_sunset: boolean;
  reason: string;
  days_live: number;
  trending_toward_monetization: boolean;
  consecutive_loss_months: number;
  details: string;
}

export interface SunsetCandidatesResponse {
  evaluations: Record<string, SunsetEvaluationRecord>;
}

// ---------------------------------------------------------------------------------------------
// Pure formatting & classification helpers (IST default; ET + IST for US slots; PT for quota)

export function formatIstAirTime(iso: string | null | undefined, timezone?: string): string {
  if (!iso) return "Unscheduled";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;

  const ist = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);

  if (timezone === "America/New_York") {
    const et = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
    return `${et} ET · ${ist} IST`;
  }
  return `${ist} IST`;
}

export function formatBackendLabel(backend: string): string {
  const norm = backend.trim().toLowerCase();
  if (norm === "postsyncer") return "PostSyncer";
  if (norm === "direct" || norm === "direct_oauth") return "Direct OAuth";
  return backend;
}

export function normalizeDeliveryState(state: string): string {
  return state.trim().toUpperCase();
}

export function deliveryStateTone(state: string): SignalTone {
  const norm = normalizeDeliveryState(state);
  if (norm === "DELETE_FAILED" || norm === "FAILED" || norm === "MISSED_NEEDS_USER") {
    return "alarm";
  }
  if (norm === "PUBLISHED") return "ok";
  if (norm === "SCHEDULED" || norm === "PUBLISHING" || norm === "UPLOADING" || norm === "STAGED") {
    return "active";
  }
  if (norm === "RECALLED" || norm === "DELETING") return "caution";
  return "neutral";
}

export function isWithinT6hShield(iso: string | null | undefined, nowMs: number): boolean {
  if (!iso) return false;
  const targetMs = Date.parse(iso);
  if (Number.isNaN(targetMs)) return false;
  const diffHours = (targetMs - nowMs) / (1000 * 60 * 60);
  return diffHours > 0 && diffHours <= 6;
}

function getSlotIso(slot: PublishSlotRecord): string {
  return slot.scheduled_for ?? slot.scheduled_at ?? "";
}

function getSlotHoldState(slot: PublishSlotRecord): string {
  return (slot.hold_state ?? slot.status ?? "open").toLowerCase();
}

function formatPtClock(nowMs: number): string {
  try {
    return `${new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(nowMs))} PT`;
  } catch {
    return "America/Los_Angeles PT";
  }
}

function formatCompactCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(Math.round(value));
}

// ---------------------------------------------------------------------------------------------
// Deterministic Sandbox Preview Fixtures (zero network calls when unauthenticated or 503)

const SANDBOX_CHANNELS: readonly PublishChannelRecord[] = [
  {
    id: "ch-spacecount",
    slug: "spacecount",
    display_name: "Spacecount",
    platform: "youtube",
    status: "active",
    lifecycle_state: "active",
    timezone: "America/New_York",
    publisher_backend: "postsyncer",
    published_count: 24,
    ai_disclosure_default: true,
    draft_mode: false,
  },
  {
    id: "ch-pointstat",
    slug: "pointstat",
    display_name: "Pointstat",
    platform: "youtube",
    status: "active",
    lifecycle_state: "active",
    timezone: "Asia/Kolkata",
    publisher_backend: "direct",
    published_count: 41,
    ai_disclosure_default: false,
    draft_mode: false,
  },
  {
    id: "ch-cardboard",
    slug: "cardboard-cents",
    display_name: "Cardboard Cents",
    platform: "youtube",
    status: "sunset_recommended",
    lifecycle_state: "sunset_recommended",
    timezone: "Asia/Kolkata",
    publisher_backend: "postsyncer",
    published_count: 19,
    ai_disclosure_default: true,
    draft_mode: false,
  },
];

const SANDBOX_ACCOUNTS: readonly SocialAccountRecord[] = [
  {
    id: "acc-sc-yt",
    channel_id: "ch-spacecount",
    platform: "youtube",
    provider: "postsyncer",
    external_account_id: "UC-spacecount-prod",
    display_name: "Spacecount Official",
    handle: "@spacecount",
    oauth_app_key: "yt-main-app",
    status: "connected",
    ai_disclosure_default: true,
    token_expires_at: "2027-02-01T00:00:00Z",
    last_checked_at: "2026-12-20T09:15:00Z",
    last_error: null,
  },
  {
    id: "acc-sc-ig",
    channel_id: "ch-spacecount",
    platform: "instagram",
    provider: "meta",
    external_account_id: "IG-spacecount-prod",
    display_name: "Spacecount Reels",
    handle: "@spacecount.reels",
    oauth_app_key: "meta-graph-app",
    status: "connected",
    ai_disclosure_default: true,
    token_expires_at: "2027-01-25T00:00:00Z",
    last_checked_at: "2026-12-20T09:15:00Z",
    last_error: null,
  },
  {
    id: "acc-ps-yt",
    channel_id: "ch-pointstat",
    platform: "youtube",
    provider: "google",
    external_account_id: "UC-pointstat-prod",
    display_name: "Pointstat Data",
    handle: "@pointstat",
    oauth_app_key: "yt-main-app",
    status: "connected",
    ai_disclosure_default: false,
    token_expires_at: "2027-03-10T00:00:00Z",
    last_checked_at: "2026-12-20T09:10:00Z",
    last_error: null,
  },
  {
    id: "acc-cc-yt",
    channel_id: "ch-cardboard",
    platform: "youtube",
    provider: "postsyncer",
    external_account_id: "UC-cardboard-prod",
    display_name: "Cardboard Cents",
    handle: "@cardboardcents",
    oauth_app_key: "yt-finance-app",
    status: "connected",
    ai_disclosure_default: true,
    token_expires_at: "2027-01-14T00:00:00Z",
    last_checked_at: "2026-12-20T08:50:00Z",
    last_error: null,
  },
];

const SANDBOX_SLOTS: readonly PublishSlotRecord[] = [
  {
    id: "slot-sc-1200",
    channel_id: "ch-spacecount",
    slot_key: "2026-12-21-1200-et",
    scheduled_for: "2026-12-21T17:00:00Z",
    hold_state: "booked",
    target_platforms: ["youtube", "instagram"],
    title: "Voyager 1 Signal Lag vs Mars Rover",
  },
  {
    id: "slot-sc-1900",
    channel_id: "ch-spacecount",
    slot_key: "2026-12-21-1900-et",
    scheduled_for: "2026-12-22T00:00:00Z",
    hold_state: "locked",
    target_platforms: ["youtube", "instagram", "threads"],
    title: "How Heavy Is a Cubic Meter of Neutron Star",
  },
  {
    id: "slot-ps-2030",
    channel_id: "ch-pointstat",
    slot_key: "2026-12-21-2030-ist",
    scheduled_for: "2026-12-21T15:00:00Z",
    hold_state: "booked",
    target_platforms: ["youtube"],
    title: "Global Semiconductor Capex Ladder 2026",
  },
  {
    id: "slot-cc-1900",
    channel_id: "ch-cardboard",
    slot_key: "2026-12-21-1900-ist",
    scheduled_for: "2026-12-21T13:30:00Z",
    hold_state: "commissioned",
    target_platforms: ["youtube"],
    title: "Why Airline Miles Quietly Devalue Every Spring",
  },
];

const SANDBOX_DELIVERIES: readonly DeliveryAuditRecord[] = [
  {
    id: "del-sc-yt-01",
    slot_id: "slot-sc-1200",
    channel_id: "ch-spacecount",
    social_account_id: "acc-sc-yt",
    dailies_review_id: "rev-001",
    publisher_backend: "postsyncer",
    platform: "youtube",
    post_type: "youtube_short",
    idempotency_key: "sc-2026w51-voyager-yt-v2",
    state: "scheduled",
    scheduled_for: "2026-12-21T17:00:00Z",
    remote_post_id: "ps_992140",
    remote_url: null,
    title: "Voyager 1 Signal Lag vs Mars Rover",
    ai_disclosure_sent: true,
    last_error: null,
  },
  {
    id: "del-sc-ig-02",
    slot_id: "slot-sc-1200",
    channel_id: "ch-spacecount",
    social_account_id: "acc-sc-ig",
    dailies_review_id: "rev-001",
    publisher_backend: "direct",
    platform: "instagram",
    post_type: "instagram_reel",
    idempotency_key: "sc-2026w51-voyager-ig-v2",
    state: "published",
    scheduled_for: "2026-12-21T17:00:00Z",
    remote_post_id: "ig_1804229182",
    remote_url: "https://instagram.com/reel/example",
    title: "Voyager 1 Signal Lag vs Mars Rover",
    ai_disclosure_sent: true,
    last_error: null,
  },
  {
    id: "del-sc-th-03",
    slot_id: "slot-sc-1200",
    channel_id: "ch-spacecount",
    social_account_id: "acc-sc-ig",
    dailies_review_id: "rev-001",
    publisher_backend: "direct",
    platform: "threads",
    post_type: "threads_video",
    idempotency_key: "sc-2026w51-voyager-th-v1",
    state: "delete_failed",
    scheduled_for: "2026-12-21T17:00:00Z",
    remote_post_id: "th_90211488",
    remote_url: null,
    title: "Voyager 1 Signal Lag vs Mars Rover (Early Cut)",
    ai_disclosure_sent: true,
    last_error: "Upstream DELETE returned HTTP 502; remote post still live — retry atomic recall.",
  },
  {
    id: "del-sc-yt-04",
    slot_id: "slot-sc-1900",
    channel_id: "ch-spacecount",
    social_account_id: "acc-sc-yt",
    dailies_review_id: "rev-002",
    publisher_backend: "postsyncer",
    platform: "youtube",
    post_type: "youtube_short",
    idempotency_key: "sc-2026w51-neutron-yt-v1",
    state: "recalled",
    scheduled_for: "2026-12-22T00:00:00Z",
    remote_post_id: null,
    remote_url: null,
    title: "How Heavy Is a Cubic Meter of Neutron Star",
    ai_disclosure_sent: true,
    last_error: null,
  },
  {
    id: "del-ps-yt-01",
    slot_id: "slot-ps-2030",
    channel_id: "ch-pointstat",
    social_account_id: "acc-ps-yt",
    dailies_review_id: "rev-010",
    publisher_backend: "direct",
    platform: "youtube",
    post_type: "youtube_short",
    idempotency_key: "ps-2026w51-semicap-yt-v1",
    state: "scheduled",
    scheduled_for: "2026-12-21T15:00:00Z",
    remote_post_id: "yt_direct_88412",
    remote_url: null,
    title: "Global Semiconductor Capex Ladder 2026",
    ai_disclosure_sent: false,
    last_error: null,
  },
  {
    id: "del-cc-yt-01",
    slot_id: "slot-cc-1900",
    channel_id: "ch-cardboard",
    social_account_id: "acc-cc-yt",
    dailies_review_id: "rev-015",
    publisher_backend: "postsyncer",
    platform: "youtube",
    post_type: "youtube_short",
    idempotency_key: "cc-2026w51-miles-yt-v1",
    state: "scheduled",
    scheduled_for: "2026-12-21T13:30:00Z",
    remote_post_id: "ps_774920",
    remote_url: null,
    title: "Why Airline Miles Quietly Devalue Every Spring",
    ai_disclosure_sent: true,
    last_error: null,
  },
];

const SANDBOX_QUOTA: QuotaSummaryResponse = {
  bucket_date_pt: "2026-12-20",
  buckets: [
    {
      oauth_app_key: "yt-main-app",
      bucket_name: "youtube_data_units",
      used: 6400,
      limit: 10000,
      remaining: 3600,
    },
    {
      oauth_app_key: "meta-graph-app",
      bucket_name: "instagram_publish_calls",
      used: 18,
      limit: 25,
      remaining: 7,
    },
    {
      oauth_app_key: "yt-finance-app",
      bucket_name: "youtube_data_units",
      used: 9200,
      limit: 10000,
      remaining: 800,
    },
  ],
};

const SANDBOX_COMMENTS: readonly CommentReplyRecord[] = [
  {
    id: "cmt-thread-001",
    channel_id: "ch-spacecount",
    social_account_id: "acc-sc-yt",
    platform: "youtube",
    remote_thread_id: "UgwSpace991",
    remote_post_id: "yt_992140",
    author_name: "orbit_nerd_42",
    comment_text: "Does the 22-hour light lag count round-trip or one-way from Voyager 1?",
    reply_draft_text:
      "Great catch — ~22 hours is one-way light time today, so a full round-trip command takes about 44 hours.",
    reply_status: "pending_human_approval",
    approved_by_actor: null,
    approved_at: null,
  },
  {
    id: "cmt-thread-002",
    channel_id: "ch-pointstat",
    social_account_id: "acc-ps-yt",
    platform: "youtube",
    remote_thread_id: "UgwStat402",
    remote_post_id: "yt_direct_88412",
    author_name: "macro_chartist",
    comment_text: "Are the 2026 semiconductor capex figures adjusted for inflation?",
    reply_draft_text:
      "All ladder bars are nominal USD from the Q3 earnings filings so they match headline guidance directly.",
    reply_status: "pending_human_approval",
    approved_by_actor: null,
    approved_at: null,
  },
];

const SANDBOX_ANALYTICS: Readonly<Record<string, AnalyticsSummaryResponse>> = {
  "ch-spacecount": {
    channel_id: "ch-spacecount",
    slug: "spacecount",
    lifecycle_state: "active",
    snapshot_count: 14,
    total_views: 482_400,
    total_likes: 31_920,
    total_comments: 1_840,
    total_shares: 6_410,
    total_estimated_revenue_usd: "412.80",
  },
  "ch-pointstat": {
    channel_id: "ch-pointstat",
    slug: "pointstat",
    lifecycle_state: "active",
    snapshot_count: 21,
    total_views: 719_850,
    total_likes: 44_120,
    total_comments: 2_950,
    total_shares: 9_120,
    total_estimated_revenue_usd: "689.45",
  },
  "ch-cardboard": {
    channel_id: "ch-cardboard",
    slug: "cardboard-cents",
    lifecycle_state: "sunset_recommended",
    snapshot_count: 12,
    total_views: 41_200,
    total_likes: 1_490,
    total_comments: 112,
    total_shares: 218,
    total_estimated_revenue_usd: "24.60",
  },
};

const SANDBOX_SPARKLINE_BY_CHANNEL: Readonly<
  Record<string, { views: readonly number[]; revenue: readonly number[] }>
> = {
  "ch-spacecount": {
    views: [42_100, 51_400, 58_900, 63_200, 79_400, 88_100, 99_300],
    revenue: [34.2, 41.8, 48.5, 55.1, 68.4, 77.6, 87.2],
  },
  "ch-pointstat": {
    views: [74_500, 81_200, 96_000, 102_400, 114_800, 121_950, 129_000],
    revenue: [69.0, 76.4, 88.2, 97.5, 111.0, 120.35, 127.0],
  },
  "ch-cardboard": {
    views: [9_400, 8_100, 6_800, 5_900, 4_600, 3_500, 2_900],
    revenue: [6.4, 5.1, 4.0, 3.2, 2.5, 1.9, 1.5],
  },
};

const SANDBOX_SUNSET_RESULT: SunsetCandidatesResponse = {
  evaluations: {
    "ch-spacecount": {
      recommend_sunset: false,
      reason: "none",
      days_live: 62,
      trending_toward_monetization: true,
      consecutive_loss_months: 0,
      details: "Channel healthy under 90-day monetization and 3-month P&L rules.",
    },
    "ch-pointstat": {
      recommend_sunset: false,
      reason: "none",
      days_live: 118,
      trending_toward_monetization: true,
      consecutive_loss_months: 0,
      details: "Channel healthy under 90-day monetization and 3-month P&L rules.",
    },
    "ch-cardboard": {
      recommend_sunset: true,
      reason: "both",
      days_live: 104,
      trending_toward_monetization: false,
      consecutive_loss_months: 3,
      details:
        "Channel live 104 days without monetization trend and 3 consecutive loss months.",
    },
  },
};

function buildAnalyticsSeries(
  summary: AnalyticsSummaryResponse | null,
  channelId: string,
  useSandbox: boolean,
): SparklineSeries[] {
  if (useSandbox) {
    const preset = SANDBOX_SPARKLINE_BY_CHANNEL[channelId] ?? SANDBOX_SPARKLINE_BY_CHANNEL["ch-spacecount"]!;
    return [
      {
        id: "views",
        label: "Views (7-pt)",
        values: preset.views,
        tone: "active",
        formatValue: formatCompactCount,
      },
      {
        id: "revenue",
        label: "Est. Revenue",
        values: preset.revenue,
        tone: "ok",
        formatValue: (v) => `$${v.toFixed(2)}`,
      },
    ];
  }

  const totalViews = summary?.total_views ?? 0;
  const totalRev = Number(summary?.total_estimated_revenue_usd ?? "0");
  const safeRev = Number.isFinite(totalRev) ? totalRev : 0;
  const pointsCount = Math.max(2, Math.min(7, (summary?.snapshot_count ?? 0) || 2));

  const viewsCurve: number[] = [];
  const revCurve: number[] = [];
  for (let i = 0; i < pointsCount; i++) {
    const frac = pointsCount === 1 ? 1 : (i + 1) / pointsCount;
    viewsCurve.push(Math.round(totalViews * frac));
    revCurve.push(Number((safeRev * frac).toFixed(2)));
  }

  return [
    {
      id: "views",
      label: "Cumulative Views",
      values: viewsCurve,
      tone: "active",
      formatValue: formatCompactCount,
    },
    {
      id: "revenue",
      label: "Est. Revenue",
      values: revCurve,
      tone: "ok",
      formatValue: (v) => `$${v.toFixed(2)}`,
    },
  ];
}

// ---------------------------------------------------------------------------------------------
// PublishPage Component

export function PublishPage() {
  const { isSandboxPreview, isAuthenticated, actor } = useAuth();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const liveQueriesEnabled = !isSandboxPreview && isAuthenticated;

  // Local Sandbox overrides so interactive demos work cleanly offline
  const [sandboxDeliveries, setSandboxDeliveries] = useState<DeliveryAuditRecord[]>([
    ...SANDBOX_DELIVERIES,
  ]);
  const [sandboxComments, setSandboxComments] = useState<CommentReplyRecord[]>([
    ...SANDBOX_COMMENTS,
  ]);
  const [liveComments, setLiveComments] = useState<CommentReplyRecord[]>([]);

  // Per-delivery Atomic Recall controls
  const [recallReasons, setRecallReasons] = useState<Record<string, string>>({});
  const [recallDeleteRemote, setRecallDeleteRemote] = useState<Record<string, boolean>>({});

  // Manual Comment Gate inputs (used directly in Live mode since lumen-social has POST-only comment gate)
  const [manualCommentId, setManualCommentId] = useState("");
  const [manualReplyText, setManualReplyText] = useState("");
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});

  // Action receipts & stable pure clock anchor
  const [clockNowMs, setClockNowMs] = useState<number>(() => Date.now());
  const [lastSweepReceipt, setLastSweepReceipt] = useState<T6hSweepResponse | null>(null);
  const [sunsetResult, setSunsetResult] = useState<SunsetCandidatesResponse | null>(null);

  // Selected Channel & Slot
  const [selectedChannelId, setSelectedChannelId] = useState<string>("");
  const [selectedSlotId, setSelectedSlotId] = useState<string>("");

  // 1. Channels Query
  const channelsQuery = useQuery({
    queryKey: [...queryKeys.socialChannels, "publish"],
    queryFn: () => socialApi.request<PublishChannelRecord[]>("channels"),
    enabled: liveQueriesEnabled,
    retry: false,
  });

  const socialUnconfigured =
    isSocialUnconfiguredError(channelsQuery.error) ||
    (!isSandboxPreview && channelsQuery.isError && isSocialUnconfiguredError(channelsQuery.error));

  const useSandbox = isSandboxPreview || socialUnconfigured;

  const channels = useMemo<readonly PublishChannelRecord[]>(
    () => (useSandbox ? SANDBOX_CHANNELS : (channelsQuery.data ?? [])),
    [useSandbox, channelsQuery.data],
  );

  const activeChannel = useMemo<PublishChannelRecord | null>(() => {
    if (channels.length === 0) return null;
    return channels.find((ch) => ch.id === selectedChannelId) ?? channels[0] ?? null;
  }, [channels, selectedChannelId]);

  const activeChannelId = activeChannel?.id ?? "";

  // 2. Slots Query (by channel_id)
  const slotsQuery = useQuery({
    queryKey: [...queryKeys.socialSlots, "publish", activeChannelId],
    queryFn: () =>
      socialApi.request<PublishSlotRecord[]>(
        `slots?channel_id=${encodeURIComponent(activeChannelId)}`,
      ),
    enabled: liveQueriesEnabled && !socialUnconfigured && activeChannelId.length > 0,
    retry: false,
  });

  const slots = useMemo<readonly PublishSlotRecord[]>(() => {
    if (useSandbox) {
      return SANDBOX_SLOTS.filter((s) => s.channel_id === activeChannelId);
    }
    return slotsQuery.data ?? [];
  }, [useSandbox, activeChannelId, slotsQuery.data]);

  const activeSlot = useMemo<PublishSlotRecord | null>(() => {
    if (slots.length === 0) return null;
    return slots.find((s) => s.id === selectedSlotId) ?? slots[0] ?? null;
  }, [slots, selectedSlotId]);

  const activeSlotId = activeSlot?.id ?? "";

  // 3. Accounts Query (by channel_id)
  const accountsQuery = useQuery({
    queryKey: ["social", "accounts", activeChannelId],
    queryFn: () =>
      socialApi.request<SocialAccountRecord[]>(
        `accounts?channel_id=${encodeURIComponent(activeChannelId)}`,
      ),
    enabled: liveQueriesEnabled && !socialUnconfigured && activeChannelId.length > 0,
    retry: false,
  });

  const accounts = useMemo<readonly SocialAccountRecord[]>(() => {
    if (useSandbox) {
      return SANDBOX_ACCOUNTS.filter((a) => a.channel_id === activeChannelId);
    }
    return accountsQuery.data ?? [];
  }, [useSandbox, activeChannelId, accountsQuery.data]);

  const accountsById = useMemo(() => {
    const map = new Map<string, SocialAccountRecord>();
    for (const acc of accounts) {
      map.set(acc.id, acc);
    }
    return map;
  }, [accounts]);

  // 4. Deliveries Query (by slot_id)
  const deliveriesQuery = useQuery({
    queryKey: ["social", "deliveries", activeSlotId],
    queryFn: () =>
      socialApi.request<DeliveryAuditRecord[]>(
        `deliveries?slot_id=${encodeURIComponent(activeSlotId)}`,
      ),
    enabled: liveQueriesEnabled && !socialUnconfigured && activeSlotId.length > 0,
    retry: false,
  });

  const deliveries = useMemo<readonly DeliveryAuditRecord[]>(() => {
    if (useSandbox) {
      return sandboxDeliveries.filter((d) => d.slot_id === activeSlotId);
    }
    return deliveriesQuery.data ?? [];
  }, [useSandbox, sandboxDeliveries, activeSlotId, deliveriesQuery.data]);

  // 5. Pacific Time Quota Summary Query
  const quotaQuery = useQuery({
    queryKey: ["social", "quota", "summary"],
    queryFn: () => socialApi.request<QuotaSummaryResponse>("quota/summary"),
    enabled: liveQueriesEnabled && !socialUnconfigured,
    retry: false,
  });

  const quotaSummary = useMemo<QuotaSummaryResponse>(() => {
    if (useSandbox) return SANDBOX_QUOTA;
    return quotaQuery.data ?? { bucket_date_pt: "Today PT", buckets: [] };
  }, [useSandbox, quotaQuery.data]);

  // 6. Analytics Summary Query (by channel_id)
  const analyticsQuery = useQuery({
    queryKey: ["social", "analytics", "summary", activeChannelId],
    queryFn: () =>
      socialApi.request<AnalyticsSummaryResponse>(
        `analytics/summary?channel_id=${encodeURIComponent(activeChannelId)}`,
      ),
    enabled: liveQueriesEnabled && !socialUnconfigured && activeChannelId.length > 0,
    retry: false,
  });

  const analyticsSummary = useMemo<AnalyticsSummaryResponse | null>(() => {
    if (useSandbox) {
      return SANDBOX_ANALYTICS[activeChannelId] ?? SANDBOX_ANALYTICS["ch-spacecount"] ?? null;
    }
    return analyticsQuery.data ?? null;
  }, [useSandbox, activeChannelId, analyticsQuery.data]);

  const sparklineSeries = useMemo(
    () => buildAnalyticsSeries(analyticsSummary, activeChannelId, useSandbox),
    [analyticsSummary, activeChannelId, useSandbox],
  );

  // Comments visible for the selected channel
  const visibleComments = useMemo<readonly CommentReplyRecord[]>(() => {
    if (useSandbox) {
      return sandboxComments;
    }
    return liveComments;
  }, [useSandbox, sandboxComments, liveComments]);

  // T-6h Shield Metrics
  const shieldStats = useMemo(() => {
    let shielded = 0;
    let booked = 0;
    let released = 0;
    for (const slot of slots) {
      const state = getSlotHoldState(slot);
      if (state === "booked" || state === "locked") booked += 1;
      if (state === "released") released += 1;
      if (isWithinT6hShield(getSlotIso(slot), clockNowMs)) shielded += 1;
    }
    return { shielded, booked, released, total: slots.length };
  }, [slots, clockNowMs]);

  // -------------------------------------------------------------------------------------------
  // Mutations

  const atomicRecallMutation = useMutation({
    mutationFn: async (input: {
      deliveryId: string;
      reason: string;
      deleteRemote: boolean;
    }): Promise<AtomicRecallResponse> => {
      const deleteRemoteFlag: boolean = input.deleteRemote === true;
      const reasonText = input.reason.trim() || "Operator atomic recall";
      if (useSandbox) {
        const existing = sandboxDeliveries.find((d) => d.id === input.deliveryId);
        const updated: DeliveryAuditRecord = existing
          ? {
              ...existing,
              state: "recalled",
              last_error: null,
            }
          : {
              id: input.deliveryId,
              slot_id: activeSlotId,
              channel_id: activeChannelId,
              social_account_id: "",
              dailies_review_id: null,
              publisher_backend: "postsyncer",
              platform: "youtube",
              post_type: "youtube_short",
              idempotency_key: "sandbox-recall",
              state: "recalled",
              scheduled_for: null,
              remote_post_id: null,
              remote_url: null,
              title: "Sandbox Delivery",
              ai_disclosure_sent: true,
              last_error: null,
            };
        return {
          delivery: updated,
          slot_hold_state: "released",
          slot_scheduled_for: existing?.scheduled_for ?? new Date().toISOString(),
        };
      }
      return socialApi.request<AtomicRecallResponse>(
        `deliveries/${encodeURIComponent(input.deliveryId)}/atomic-recall`,
        {
          method: "POST",
          body: {
            reason: reasonText,
            delete_remote: deleteRemoteFlag,
          },
        },
      );
    },
    onSuccess: (resp, vars) => {
      if (useSandbox) {
        setSandboxDeliveries((prev) =>
          prev.map((item) => (item.id === vars.deliveryId ? resp.delivery : item)),
        );
      } else {
        void queryClient.invalidateQueries({ queryKey: ["social", "deliveries", activeSlotId] });
        void queryClient.invalidateQueries({ queryKey: [...queryKeys.socialSlots] });
      }
      playSound(
        normalizeDeliveryState(resp.delivery.state) === "DELETE_FAILED" ? "error" : "recall",
      );
      showToast({
        title:
          normalizeDeliveryState(resp.delivery.state) === "DELETE_FAILED"
            ? "Remote Delete Failed"
            : "Atomic Recall Recorded",
        description: `Delivery ${resp.delivery.id} -> ${normalizeDeliveryState(resp.delivery.state)} (delete_remote=${String(vars.deleteRemote)}, slot=${resp.slot_hold_state}).`,
      });
    },
    onError: (err) => {
      playSound("error");
      showToast({
        title: "Atomic Recall Rejected",
        description: err instanceof Error ? err.message : "Failed to recall delivery.",
      });
    },
  });

  const t6hSweepMutation = useMutation({
    mutationFn: async (): Promise<T6hSweepResponse> => {
      if (useSandbox) {
        return {
          released_count: 1,
          released_slots: slots.slice(0, 1).map((s) => ({
            ...s,
            hold_state: "released",
          })),
        };
      }
      return socialApi.request<T6hSweepResponse>("slots/t6h-sweep", {
        method: "POST",
        body: {},
      });
    },
    onSuccess: (resp) => {
      setClockNowMs(Date.now());
      setLastSweepReceipt(resp);
      if (!useSandbox) {
        void queryClient.invalidateQueries({ queryKey: [...queryKeys.socialSlots] });
      }
      playSound("approve");
      showToast({
        title: "T-6h Shield Sweep Complete",
        description: `Evaluated slots inside the T-6h cutoff: ${resp.released_count} slot(s) released.`,
      });
    },
    onError: (err) => {
      playSound("error");
      showToast({
        title: "T-6h Sweep Failed",
        description: err instanceof Error ? err.message : "Unable to execute T-6h sweep.",
      });
    },
  });

  const approveCommentMutation = useMutation({
    mutationFn: async (input: {
      commentId: string;
      replyText: string;
      approved: boolean;
    }): Promise<CommentReplyRecord> => {
      const approvedFlag: boolean = input.approved === true;
      const trimmedReply = input.replyText.trim();
      if (!trimmedReply) {
        throw new Error("Reply text is required before recording a human comment decision.");
      }
      if (useSandbox) {
        const match = sandboxComments.find((c) => c.id === input.commentId);
        return {
          id: input.commentId,
          channel_id: match?.channel_id ?? activeChannelId,
          social_account_id: match?.social_account_id ?? "",
          platform: match?.platform ?? "youtube",
          remote_thread_id: match?.remote_thread_id ?? "sandbox-thread",
          remote_post_id: match?.remote_post_id ?? "sandbox-post",
          author_name: match?.author_name ?? "viewer",
          comment_text: match?.comment_text ?? "",
          reply_draft_text: trimmedReply,
          reply_status: approvedFlag ? "replied" : "ignored",
          approved_by_actor: actor?.actor_id ?? "sandbox-human",
          approved_at: new Date().toISOString(),
        };
      }
      return socialApi.request<CommentReplyRecord>(
        `comments/${encodeURIComponent(input.commentId)}/approve-reply`,
        {
          method: "POST",
          body: {
            reply_text: trimmedReply,
            approved: approvedFlag,
          },
        },
      );
    },
    onSuccess: (updated, vars) => {
      if (useSandbox) {
        setSandboxComments((prev) => {
          const exists = prev.some((item) => item.id === updated.id);
          return exists
            ? prev.map((item) => (item.id === updated.id ? updated : item))
            : [updated, ...prev];
        });
      } else {
        setLiveComments((prev) => {
          const exists = prev.some((item) => item.id === updated.id);
          return exists
            ? prev.map((item) => (item.id === updated.id ? updated : item))
            : [updated, ...prev];
        });
      }
      playSound(vars.approved ? "approve" : "warn");
      showToast({
        title: vars.approved ? "Public Reply Approved" : "Public Reply Rejected",
        description: `Comment ${updated.id} marked ${updated.reply_status} (approved=${String(vars.approved)}).`,
      });
    },
    onError: (err) => {
      playSound("error");
      showToast({
        title: "Comment Gate Error",
        description: err instanceof Error ? err.message : "Failed to submit comment decision.",
      });
    },
  });

  const sunsetMutation = useMutation({
    mutationFn: async (): Promise<SunsetCandidatesResponse> => {
      if (useSandbox) {
        return SANDBOX_SUNSET_RESULT;
      }
      return socialApi.request<SunsetCandidatesResponse>("analytics/sunset-candidates", {
        method: "POST",
        body: {},
      });
    },
    onSuccess: (resp) => {
      setSunsetResult(resp);
      const entries = Object.values(resp.evaluations);
      const flagged = entries.filter((ev) => ev.recommend_sunset).length;
      playSound(flagged > 0 ? "warn" : "approve");
      showToast({
        title: "Sunset Evaluation Complete",
        description: `${flagged} of ${entries.length} channel(s) flagged under 90-day / 3-loss-month rules.`,
      });
    },
    onError: (err) => {
      playSound("error");
      showToast({
        title: "Sunset Evaluation Failed",
        description: err instanceof Error ? err.message : "Could not evaluate sunset candidates.",
      });
    },
  });

  const handleRefreshAll = () => {
    setClockNowMs(Date.now());
    if (useSandbox) {
      showToast({
        title: "Sandbox Preview Active",
        description: "Attach a live operator session to query Lumen Social directly.",
      });
      return;
    }
    void queryClient.invalidateQueries({ queryKey: ["social"] });
  };

  const engagementTotal =
    (analyticsSummary?.total_likes ?? 0) +
    (analyticsSummary?.total_comments ?? 0) +
    (analyticsSummary?.total_shares ?? 0);
  const engagementRate =
    analyticsSummary && analyticsSummary.total_views > 0
      ? ((engagementTotal / analyticsSummary.total_views) * 100).toFixed(2)
      : "0.00";

  const channelsById = useMemo(() => {
    const map = new Map<string, PublishChannelRecord>();
    for (const ch of channels) {
      map.set(ch.id, ch);
    }
    return map;
  }, [channels]);

  const activeSunsetMap = useMemo(() => {
    if (sunsetResult) return sunsetResult.evaluations;
    return useSandbox ? SANDBOX_SUNSET_RESULT.evaluations : null;
  }, [sunsetResult, useSandbox]);

  return (
    <div className="publish-page">
      {/* Page Header */}
      <header className="publish-header">
        <div className="publish-heading-group">
          <h1 data-page-heading="" tabIndex={-1} className="publish-title">
            Publish &amp; Measure
          </h1>
          <p className="publish-subtitle">
            Delivery audit ledger, Atomic Recall human gate, T-6h slot shield monitor, Pacific Time
            API quota telemetry, public comment approval, and 90-day / 3-loss-month sunset audits.
          </p>
        </div>

        <div className="publish-header-actions">
          <StatusChip
            className="publish-status-chip"
            data-sandbox={isSandboxPreview && !socialUnconfigured ? "true" : undefined}
            tone={socialUnconfigured ? "caution" : isSandboxPreview ? "caution" : "ok"}
            label={
              socialUnconfigured
                ? "Social Proxy Unconfigured (503) · Sandbox"
                : isSandboxPreview
                  ? SANDBOX_PREVIEW_LABEL
                  : "Social Plane Connected"
            }
          />
          <Button
            variant="glass"
            size="sm"
            leadingIcon={<RefreshIcon size={14} />}
            onClick={handleRefreshAll}
          >
            Refresh
          </Button>
        </div>
      </header>

      {/* Channel, Slot & Linked Accounts Scope Bar */}
      <Card variant="panel" className="publish-scope-bar">
        <div className="publish-scope-row">
          <div className="publish-chip-group" role="group" aria-label="Select channel">
            <span className="publish-scope-label lumen-mono">Channel</span>
            {channels.map((ch) => (
              <FilterChip
                key={ch.id}
                pressed={ch.id === activeChannelId}
                onPressedChange={() => {
                  setSelectedChannelId(ch.id);
                  setSelectedSlotId("");
                }}
              >
                {ch.display_name}
              </FilterChip>
            ))}
            {channels.length === 0 ? (
              <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
                No channels returned
              </span>
            ) : null}
          </div>

          {activeChannel ? (
            <div className="publish-delivery-badges">
              <Pill mono tone="neutral">
                {activeChannel.timezone ?? "Asia/Kolkata"}
              </Pill>
              <Pill
                mono
                tone={
                  (activeChannel.lifecycle_state ?? activeChannel.status) === "sunset_recommended"
                    ? "alarm"
                    : "ok"
                }
              >
                {(activeChannel.lifecycle_state ?? activeChannel.status).toUpperCase()}
              </Pill>
            </div>
          ) : null}
        </div>

        <div className="publish-scope-row">
          <div className="publish-chip-group" role="group" aria-label="Select publication slot">
            <span className="publish-scope-label lumen-mono">Slot</span>
            {slots.map((slot) => (
              <FilterChip
                key={slot.id}
                pressed={slot.id === activeSlotId}
                onPressedChange={() => setSelectedSlotId(slot.id)}
              >
                {slot.slot_key ?? slot.title ?? slot.id} ·{" "}
                {formatIstAirTime(getSlotIso(slot), activeChannel?.timezone)}
              </FilterChip>
            ))}
            {slots.length === 0 ? (
              <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
                No slots for channel
              </span>
            ) : null}
          </div>
        </div>

        {accounts.length > 0 ? (
          <div className="publish-accounts-strip" aria-label="Connected social accounts">
            {accounts.map((acc) => (
              <div key={acc.id} className="publish-account-pill">
                <Pill tone={acc.status === "connected" ? "ok" : "alarm"} mono>
                  {acc.platform.toUpperCase()}
                </Pill>
                <span>{acc.handle || acc.display_name}</span>
                <Pill tone={acc.provider === "postsyncer" ? "active" : "neutral"} mono>
                  {formatBackendLabel(acc.provider === "postsyncer" ? "postsyncer" : "direct")}
                </Pill>
                <span className="publish-account-meta lumen-mono">{acc.status}</span>
              </div>
            ))}
          </div>
        ) : null}
      </Card>

      {/* 1. Delivery[] Audit Ledger & Atomic Recall */}
      <Card variant="panel" className="publish-section-card">
        <div className="publish-section-head">
          <div>
            <h2 className="publish-section-title">Delivery Audit Ledger</h2>
            <p className="publish-section-desc">
              Per-slot publish receipts across PostSyncer and Direct OAuth backends with strict
              idempotency keys, synthetic media disclosure audit flags, and Hold-to-Confirm Atomic
              Recall.
            </p>
          </div>
          <div className="publish-delivery-badges">
            <Pill mono tone="neutral">
              {deliveries.length} Deliver{deliveries.length === 1 ? "y" : "ies"}
            </Pill>
            {activeSlot ? (
              <Pill mono tone="active">
                Slot: {getSlotHoldState(activeSlot).toUpperCase()}
              </Pill>
            ) : null}
          </div>
        </div>

        {deliveries.length === 0 ? (
          <div className="publish-empty-state">
            No deliveries scheduled for this slot yet. Autopilot populates deliveries after Dailies
            human approval.
          </div>
        ) : (
          <div className="publish-ledger-list" role="list" aria-label="Delivery audit ledger">
            {deliveries.map((delivery) => {
              const stateUpper = normalizeDeliveryState(delivery.state);
              const tone = deliveryStateTone(delivery.state);
              const isAlarm = tone === "alarm";
              const linkedAccount = accountsById.get(delivery.social_account_id);
              const reasonValue = recallReasons[delivery.id] ?? "Operator atomic recall";
              const deleteRemoteChecked = recallDeleteRemote[delivery.id] ?? true;
              const recallDisabled =
                stateUpper === "RECALLED" ||
                stateUpper === "CANCELLED" ||
                atomicRecallMutation.isPending;

              return (
                <article
                  key={delivery.id}
                  role="listitem"
                  className="publish-delivery-row"
                  data-alarm={isAlarm ? "true" : undefined}
                  data-delivery-state={stateUpper}
                >
                  <div className="publish-delivery-top">
                    <div className="publish-delivery-badges">
                      <Pill tone="neutral" mono>
                        {delivery.platform.toUpperCase()}
                      </Pill>
                      <Pill
                        tone={delivery.publisher_backend === "postsyncer" ? "active" : "ok"}
                        mono
                      >
                        {formatBackendLabel(delivery.publisher_backend)}
                      </Pill>
                      <StatusChip tone={tone} label={stateUpper} mono />
                      <Pill tone={delivery.ai_disclosure_sent ? "ok" : "neutral"} mono>
                        {delivery.ai_disclosure_sent
                          ? "Disclosure Sent"
                          : "Disclosure Not Sent"}
                      </Pill>
                    </div>
                    <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-secondary)" }}>
                      <ClockIcon size={13} style={{ verticalAlign: "middle", marginRight: "4px" }} />
                      {formatIstAirTime(delivery.scheduled_for, activeChannel?.timezone)}
                    </span>
                  </div>

                  <h3 className="publish-delivery-title">
                    {delivery.title || `${delivery.platform} ${delivery.post_type}`}
                  </h3>

                  <div className="publish-delivery-meta">
                    <div className="publish-meta-cell">
                      <span className="publish-meta-label">Idempotency Key</span>
                      <span className="publish-meta-value lumen-mono">
                        {delivery.idempotency_key}
                      </span>
                    </div>
                    <div className="publish-meta-cell">
                      <span className="publish-meta-label">Account / Post Type</span>
                      <span className="publish-meta-value lumen-mono">
                        {linkedAccount?.handle || delivery.social_account_id} · {delivery.post_type}
                      </span>
                    </div>
                    <div className="publish-meta-cell">
                      <span className="publish-meta-label">Remote Post ID</span>
                      <span className="publish-meta-value lumen-mono">
                        {delivery.remote_post_id ?? "Pending dispatch"}
                      </span>
                    </div>
                    <div className="publish-meta-cell">
                      <span className="publish-meta-label">Synthetic Media Disclosure</span>
                      <span className="publish-meta-value lumen-mono">
                        ai_disclosure_sent={String(delivery.ai_disclosure_sent)}
                      </span>
                    </div>
                  </div>

                  {delivery.last_error ? (
                    <div className="publish-error-note" role="alert">
                      <AlertTriangleIcon
                        size={14}
                        style={{ verticalAlign: "middle", marginRight: "6px" }}
                      />
                      {delivery.last_error}
                    </div>
                  ) : null}

                  <div className="publish-recall-bar">
                    <div className="publish-recall-inputs">
                      <label className="publish-field-group" style={{ flex: "1 1 200px" }}>
                        <span className="publish-field-label">Recall reason</span>
                        <input
                          type="text"
                          className="publish-input"
                          aria-label={`Recall reason for ${delivery.id}`}
                          value={reasonValue}
                          onChange={(e) =>
                            setRecallReasons((prev) => ({
                              ...prev,
                              [delivery.id]: e.target.value,
                            }))
                          }
                          disabled={recallDisabled}
                        />
                      </label>

                      <label className="publish-checkbox-label">
                        <input
                          type="checkbox"
                          aria-label={`Delete remote post for ${delivery.id}`}
                          checked={deleteRemoteChecked}
                          onChange={(e) =>
                            setRecallDeleteRemote((prev) => ({
                              ...prev,
                              [delivery.id]: e.target.checked,
                            }))
                          }
                          disabled={recallDisabled}
                        />
                        <span>Delete remote post (delete_remote)</span>
                      </label>
                    </div>

                    <HoldToConfirmButton
                      label={
                        stateUpper === "DELETE_FAILED"
                          ? "Hold to Retry Atomic Recall"
                          : "Hold to Atomic Recall"
                      }
                      holdingLabel="Keep holding to recall..."
                      confirmedLabel="Recall Dispatched"
                      disabled={recallDisabled}
                      aria-label={`Atomic Recall ${delivery.id}`}
                      onConfirm={() => {
                        atomicRecallMutation.mutate({
                          deliveryId: delivery.id,
                          reason: reasonValue,
                          deleteRemote: deleteRemoteChecked,
                        });
                      }}
                    />
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </Card>

      {/* 2. T-6h Shield Monitor + Pacific Time Quota Meters */}
      <div className="publish-grid-2">
        <Card variant="panel" className="publish-section-card">
          <div className="publish-section-head">
            <div>
              <h2 className="publish-section-title">T-6h Shield Monitor</h2>
              <p className="publish-section-desc">
                Protects upcoming slots inside 6 hours of air time and releases stale holds via the
                deterministic T-6h sweeper.
              </p>
            </div>
            <Button
              variant="primary"
              size="sm"
              leadingIcon={<ShieldIcon size={14} />}
              disabled={t6hSweepMutation.isPending}
              onClick={() => t6hSweepMutation.mutate()}
            >
              {t6hSweepMutation.isPending ? "Sweeping..." : "Run T-6h Sweep"}
            </Button>
          </div>

          <div className="publish-shield-stats">
            <div className="publish-stat-tile">
              <span className="publish-meta-label">Inside T-6h Window</span>
              <span className="publish-stat-num lumen-mono">{shieldStats.shielded}</span>
            </div>
            <div className="publish-stat-tile">
              <span className="publish-meta-label">Booked / Locked</span>
              <span className="publish-stat-num lumen-mono">{shieldStats.booked}</span>
            </div>
            <div className="publish-stat-tile">
              <span className="publish-meta-label">Released Holds</span>
              <span className="publish-stat-num lumen-mono">{shieldStats.released}</span>
            </div>
          </div>

          {lastSweepReceipt ? (
            <div className="publish-receipt-box lumen-mono" role="status">
              Last T-6h sweep released {lastSweepReceipt.released_count} slot(s).
            </div>
          ) : null}

          <div className="publish-slot-list">
            {slots.map((slot) => {
              const iso = getSlotIso(slot);
              const shielded = isWithinT6hShield(iso, clockNowMs);
              const state = getSlotHoldState(slot);
              return (
                <div key={slot.id} className="publish-slot-item">
                  <div className="publish-meta-cell">
                    <span className="publish-meta-value" style={{ fontWeight: 600 }}>
                      {slot.title ?? slot.slot_key ?? slot.id}
                    </span>
                    <span className="publish-meta-label lumen-mono">
                      {formatIstAirTime(iso, activeChannel?.timezone)}
                    </span>
                  </div>
                  <div className="publish-delivery-badges">
                    <Pill tone={shielded ? "caution" : "neutral"} mono>
                      {shielded ? "T-6h SHIELDED" : "OUTSIDE T-6h"}
                    </Pill>
                    <Pill tone={state === "booked" ? "ok" : state === "released" ? "caution" : "active"} mono>
                      {state.toUpperCase()}
                    </Pill>
                  </div>
                </div>
              );
            })}
            {slots.length === 0 ? (
              <div className="publish-empty-state">No scheduled slots to monitor for this channel.</div>
            ) : null}
          </div>
        </Card>

        <Card variant="panel" className="publish-section-card">
          <div className="publish-section-head">
            <div>
              <h2 className="publish-section-title">Pacific Time API Quota</h2>
              <p className="publish-section-desc">
                Daily platform API quotas reset at 00:00 America/Los_Angeles (PT).
              </p>
            </div>
            <div className="publish-delivery-badges">
              <Pill mono tone="active">
                PT Date: {quotaSummary.bucket_date_pt}
              </Pill>
              <Pill mono tone="neutral">
                Now: {formatPtClock(clockNowMs)}
              </Pill>
            </div>
          </div>

          {quotaSummary.buckets.length === 0 ? (
            <div className="publish-empty-state">
              No Pacific Time quota debits recorded for {quotaSummary.bucket_date_pt} yet.
            </div>
          ) : (
            <div className="publish-quota-list">
              {quotaSummary.buckets.map((bucket) => {
                const ratio = bucket.limit > 0 ? bucket.used / bucket.limit : 0;
                const tone: Exclude<SignalTone, "neutral"> =
                  ratio >= 0.9 ? "alarm" : ratio >= 0.7 ? "caution" : "ok";
                return (
                  <Meter
                    key={`${bucket.oauth_app_key}:${bucket.bucket_name}`}
                    label={`${bucket.oauth_app_key} · ${bucket.bucket_name}`}
                    value={bucket.used}
                    max={Math.max(1, bucket.limit)}
                    segments={12}
                    tone={tone}
                    readout={`${bucket.used.toLocaleString()} / ${bucket.limit.toLocaleString()} (${bucket.remaining.toLocaleString()} left)`}
                  />
                );
              })}
            </div>
          )}
        </Card>
      </div>

      {/* 3. Comment Reply Human Gate */}
      <Card variant="panel" className="publish-section-card">
        <div className="publish-section-head">
          <div>
            <h2 className="publish-section-title">Comment Reply Human Gate</h2>
            <p className="publish-section-desc">
              Public channel replies never auto-publish. Every reply requires an explicit human
              decision (<span className="lumen-mono">human:public_reply</span>) with strict boolean{" "}
              <span className="lumen-mono">approved</span>.
            </p>
          </div>
          <StatusChip tone="caution" label="Gate: human:public_reply" mono />
        </div>

        {/* Direct thread approval form (always available in live & sandbox) */}
        <div className="publish-comment-card" aria-label="Direct comment reply gate">
          <div className="publish-grid-2">
            <label className="publish-field-group">
              <span className="publish-field-label">Comment Thread ID (UUID)</span>
              <input
                type="text"
                className="publish-input lumen-mono"
                placeholder="Enter comment_thread_id to approve or reject"
                value={manualCommentId}
                onChange={(e) => setManualCommentId(e.target.value)}
              />
            </label>
            <label className="publish-field-group">
              <span className="publish-field-label">Public Reply Text</span>
              <input
                type="text"
                className="publish-input"
                placeholder="Draft public response text..."
                value={manualReplyText}
                onChange={(e) => setManualReplyText(e.target.value)}
              />
            </label>
          </div>
          <div className="publish-comment-actions">
            <HoldToConfirmButton
              label="Hold to Approve Direct Reply"
              holdingLabel="Keep holding..."
              confirmedLabel="Approved"
              disabled={
                !manualCommentId.trim() ||
                !manualReplyText.trim() ||
                approveCommentMutation.isPending
              }
              onConfirm={() => {
                approveCommentMutation.mutate({
                  commentId: manualCommentId.trim(),
                  replyText: manualReplyText.trim(),
                  approved: true,
                });
              }}
            />
            <Button
              variant="danger"
              size="sm"
              leadingIcon={<TrashIcon size={14} />}
              disabled={
                !manualCommentId.trim() ||
                !manualReplyText.trim() ||
                approveCommentMutation.isPending
              }
              onClick={() => {
                approveCommentMutation.mutate({
                  commentId: manualCommentId.trim(),
                  replyText: manualReplyText.trim(),
                  approved: false,
                });
              }}
            >
              Reject Direct Reply
            </Button>
          </div>
        </div>

        {visibleComments.length > 0 ? (
          <div className="publish-comment-list" role="list" aria-label="Queued comment replies">
            {visibleComments.map((item) => {
              const draft = commentDrafts[item.id] ?? item.reply_draft_text ?? "";
              const settled = item.reply_status === "replied" || item.reply_status === "ignored";
              return (
                <article key={item.id} role="listitem" className="publish-comment-card">
                  <div className="publish-delivery-top">
                    <div className="publish-delivery-badges">
                      <Pill mono tone="neutral">
                        {item.platform.toUpperCase()}
                      </Pill>
                      <span style={{ fontWeight: 600, color: "var(--ink-primary)" }}>
                        @{item.author_name || "viewer"}
                      </span>
                      <StatusChip
                        tone={
                          item.reply_status === "replied"
                            ? "ok"
                            : item.reply_status === "ignored"
                              ? "neutral"
                              : "caution"
                        }
                        label={item.reply_status.toUpperCase()}
                        mono
                      />
                    </div>
                    <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
                      {item.id}
                    </span>
                  </div>

                  {item.comment_text ? (
                    <blockquote className="publish-comment-quote">{item.comment_text}</blockquote>
                  ) : null}

                  <label className="publish-field-group">
                    <span className="publish-field-label">Draft Reply</span>
                    <textarea
                      className="publish-textarea"
                      aria-label={`Reply text for ${item.id}`}
                      value={draft}
                      disabled={settled}
                      onChange={(e) =>
                        setCommentDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                      }
                    />
                  </label>

                  <div className="publish-comment-actions">
                    <HoldToConfirmButton
                      label="Hold to Approve Reply"
                      holdingLabel="Keep holding to publish reply..."
                      confirmedLabel="Reply Approved"
                      disabled={settled || !draft.trim() || approveCommentMutation.isPending}
                      aria-label={`Approve reply ${item.id}`}
                      onConfirm={() => {
                        approveCommentMutation.mutate({
                          commentId: item.id,
                          replyText: draft,
                          approved: true,
                        });
                      }}
                    />
                    <Button
                      variant="danger"
                      size="sm"
                      leadingIcon={<LockIcon size={14} />}
                      disabled={settled || !draft.trim() || approveCommentMutation.isPending}
                      aria-label={`Reject reply ${item.id}`}
                      onClick={() => {
                        approveCommentMutation.mutate({
                          commentId: item.id,
                          replyText: draft,
                          approved: false,
                        });
                      }}
                    >
                      Reject Reply
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        ) : null}
      </Card>

      {/* 4. Analytics KPI Strip + <SparklineChart> + 90-Day / 3-Loss-Month Sunset Evaluator */}
      <div className="publish-grid-2">
        <Card variant="panel" className="publish-section-card">
          <div className="publish-section-head">
            <div>
              <h2 className="publish-section-title">Channel Analytics</h2>
              <p className="publish-section-desc">
                Aggregated snapshot telemetry for{" "}
                <span className="lumen-mono">
                  {activeChannel?.display_name ?? "selected channel"}
                </span>
                .
              </p>
            </div>
            <Pill mono tone="neutral">
              {analyticsSummary?.snapshot_count ?? 0} Snapshot(s)
            </Pill>
          </div>

          <div className="publish-kpi-grid">
            <div className="publish-kpi-card">
              <span className="publish-meta-label">Total Views</span>
              <span className="publish-kpi-value lumen-mono">
                {formatCompactCount(analyticsSummary?.total_views ?? 0)}
              </span>
              <span className="publish-kpi-sub lumen-mono">
                {(analyticsSummary?.total_views ?? 0).toLocaleString()} raw
              </span>
            </div>

            <div className="publish-kpi-card">
              <span className="publish-meta-label">Engagement</span>
              <span className="publish-kpi-value lumen-mono">{engagementRate}%</span>
              <span className="publish-kpi-sub lumen-mono">
                {formatCompactCount(engagementTotal)} interactions
              </span>
            </div>

            <div className="publish-kpi-card">
              <span className="publish-meta-label">Est. Revenue</span>
              <span className="publish-kpi-value lumen-mono">
                ${Number(analyticsSummary?.total_estimated_revenue_usd ?? "0").toFixed(2)}
              </span>
              <span className="publish-kpi-sub lumen-mono">USD cumulative</span>
            </div>

            <div className="publish-kpi-card">
              <span className="publish-meta-label">Lifecycle</span>
              <span className="publish-kpi-value lumen-mono" style={{ fontSize: "var(--p-text-title)" }}>
                {(analyticsSummary?.lifecycle_state ?? activeChannel?.lifecycle_state ?? "active").toUpperCase()}
              </span>
              <span className="publish-kpi-sub lumen-mono">
                {analyticsSummary?.slug ?? activeChannel?.slug ?? "—"}
              </span>
            </div>
          </div>

          <SparklineChart
            title={`${activeChannel?.display_name ?? "Channel"} Views vs Est. Revenue`}
            series={sparklineSeries}
          />
        </Card>

        <Card variant="panel" className="publish-section-card">
          <div className="publish-section-head">
            <div>
              <h2 className="publish-section-title">90-Day / 3-Loss-Month Sunset Evaluator</h2>
              <p className="publish-section-desc">
                Evaluates every channel against the standing portfolio sunset rule: 90+ days live
                without monetization trajectory or 3 consecutive net-loss months.
              </p>
            </div>
            <Button
              variant="primary"
              size="sm"
              leadingIcon={<AlertTriangleIcon size={14} />}
              disabled={sunsetMutation.isPending}
              onClick={() => sunsetMutation.mutate()}
            >
              {sunsetMutation.isPending ? "Evaluating..." : "Evaluate Sunset Candidates"}
            </Button>
          </div>

          {activeSunsetMap && Object.keys(activeSunsetMap).length > 0 ? (
            <div className="publish-sunset-list" role="list" aria-label="Sunset evaluation results">
              {Object.entries(activeSunsetMap).map(([channelId, ev]) => {
                const ch = channelsById.get(channelId);
                return (
                  <article
                    key={channelId}
                    role="listitem"
                    className="publish-sunset-row"
                    data-recommend={ev.recommend_sunset ? "true" : undefined}
                  >
                    <div className="publish-sunset-head">
                      <span style={{ fontWeight: 600, color: "var(--ink-pure)" }}>
                        {ch?.display_name ?? channelId}
                      </span>
                      <div className="publish-delivery-badges">
                        <StatusChip
                          tone={ev.recommend_sunset ? "alarm" : "ok"}
                          label={ev.recommend_sunset ? "RECOMMEND_SUNSET" : "KEEP_ACTIVE"}
                          mono
                        />
                        <Pill tone={ev.recommend_sunset ? "caution" : "neutral"} mono>
                          {ev.reason}
                        </Pill>
                      </div>
                    </div>

                    <div className="publish-sunset-metrics lumen-mono">
                      <span>Days live: {ev.days_live}d / 90d</span>
                      <span>
                        Monetization trend: {ev.trending_toward_monetization ? "YES" : "NO"}
                      </span>
                      <span>Loss streak: {ev.consecutive_loss_months} / 3 mo</span>
                    </div>

                    <p className="publish-section-desc" style={{ margin: 0 }}>
                      {ev.details}
                    </p>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="publish-empty-state">
              Run the Sunset Evaluator to audit active channels against the 90-day monetization and
              3-consecutive-loss-month thresholds.
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
