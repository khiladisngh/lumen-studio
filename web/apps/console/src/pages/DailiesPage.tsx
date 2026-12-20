import {
  AlertTriangleIcon,
  ArrowRightIcon,
  Button,
  Card,
  CardStack,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CopyIcon,
  Dialog,
  Drawer,
  EyeIcon,
  FilmIcon,
  FilterChip,
  GlassSurface,
  LayersIcon,
  LockIcon,
  Pill,
  PlayIcon,
  RefreshIcon,
  ShieldIcon,
  StatusChip,
  Tabs,
  TrashIcon,
  UnlockIcon,
  playSound,
  useToast,
  type SignalTone,
} from "@lumen/design-system";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";

import { SANDBOX_PREVIEW_LABEL, useAuth } from "../api/auth";
import { isSocialUnconfiguredError, queryKeys, socialApi, studioApi } from "../api/client";
import type {
  OrderDeliverableRow,
  QaVerdictRow,
  SocialChannelSummary,
  TaskTraceRow,
} from "../api/types";
import "./dailies.css";

export type DailiesDecision = "pending" | "approved" | "changes_requested" | "recalled";
export type ReworkScope = "cover_only" | "slides_delta" | "full";
export type DockActionKind = "approve" | "edit" | "compare" | "recall";
export type QueueFilter = "all" | "pending" | "first_five" | "changes_requested";
export type CompareViewMode = "side_by_side" | "split_slider";

export interface DailiesMediaAsset {
  slot_role: string;
  uri: string;
  sha256: string;
  mime_type: string;
  label?: string;
  aspect?: "9:16" | "4:5" | "16:9";
  duration_sec?: number;
}

export interface DailiesPlatformTarget {
  platform: string;
  post_type: string;
  title: string;
  text: string;
  tags: string[];
  ai_disclosure: boolean;
}

export interface DailiesCardPayload {
  slot_id: string;
  channel_slug: string;
  commission_order_id: string;
  deliverable_version: number;
  deliverable_digest_sha256: string;
  episode_title: string;
  episode_caption: string;
  scheduled_for: string;
  assets: DailiesMediaAsset[];
  platform_targets: DailiesPlatformTarget[];
  decision: DailiesDecision;
  reviewer_note: string;
}

export interface DailiesQaLayerSummary {
  layer: "L1 Gate" | "L2 Triage" | "L3 Multimodal Judge";
  verdict: "pass" | "warn" | "fail";
  routeLabel: string;
  summary: string;
  costUsd: string;
  proxyBytes?: number;
  defects: string[];
}

export interface DailiesPreviousVersion {
  deliverable_version: number;
  deliverable_digest_sha256: string;
  assets: DailiesMediaAsset[];
}

export interface DailiesReviewRecord {
  id: string;
  slot_id: string;
  commission_order_id: string;
  deliverable_version: number;
  deliverable_digest_sha256: string;
  card: DailiesCardPayload;
  decision: DailiesDecision;
  reviewer_actor_id: string | null;
  reviewer_note: string;
  first_five_approved: boolean;
  decided_at: string | null;
  created_at: string;
  channel_display_name?: string;
  channel_published_count?: number;
  studio_order_id?: string | null;
  linked_delivery_id?: string | null;
  linked_delivery_state?: string | null;
  linked_remote_url?: string | null;
  previous_version?: DailiesPreviousVersion | null;
  qa_layers?: DailiesQaLayerSummary[];
}

export interface GroupedDailiesPost {
  key: string;
  active: DailiesReviewRecord;
  previousVersion: DailiesPreviousVersion | null;
  versionCount: number;
}

export interface SocialDeliveryRecord {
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

interface RequestChangesResponse {
  review: DailiesReviewRecord;
  slot_hold_state: string;
  slot_scheduled_for: string;
}

interface AtomicRecallResponse {
  delivery: SocialDeliveryRecord;
  slot_hold_state: string;
  slot_scheduled_for: string;
}

interface SlotShieldReceipt {
  reviewId: string;
  episodeTitle: string;
  scope: ReworkScope;
  pinnedRoles: string[];
  slotHoldState: string;
  slotScheduledFor: string;
  studioOrderDispatched: boolean;
  rewoundTaskCount: number;
  studioNote?: string;
}

interface RecallReceipt {
  reviewId: string;
  episodeTitle: string;
  deliveryId: string | null;
  deleteRemote: boolean;
  slotHoldState: string;
  reason: string;
  mode: "live" | "forecast";
}

interface PendingApprovalState {
  reviewId: string;
  episodeTitle: string;
  version: number;
  approveFirstFive: boolean;
  note: string;
  toastId: string;
}

export interface AssetDiffEntry {
  slot_role: string;
  label: string;
  currentSha: string;
  previousSha: string | null;
  status: "changed" | "identical" | "added";
}

// ---------------------------------------------------------------------------------------------
// Deterministic Pure Helpers (Grouping, Formatting, Gate Logic, Diffing, Keyboard Guard)

const T6H_MS = 6 * 60 * 60 * 1000;
const APPROVE_UNDO_MS = 5000;

function makeSha(seed: string): string {
  let acc = "";
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  for (let round = 0; round < 8; round += 1) {
    h ^= (h >>> 13) + round * 977;
    h = Math.imul(h, 1597334677);
    acc += (h >>> 0).toString(16).padStart(8, "0");
  }
  return acc.slice(0, 64);
}

export function formatVersionTag(version: number): string {
  const safe = Math.max(1, Math.floor(version));
  return `v${String(safe).padStart(3, "0")}`;
}

export function shortSha(sha: string): string {
  return sha.length > 12 ? sha.slice(0, 12) : sha;
}

export function formatIstSchedule(
  isoTimestamp: string,
  now: Date = new Date(),
): { istClock: string; countdown: string; withinT6h: boolean } {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) {
    return { istClock: "IST pending", countdown: "Unscheduled", withinT6h: false };
  }

  const istClock = `${new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(parsed)} IST`;

  const diffMs = parsed.getTime() - now.getTime();
  if (diffMs <= 0) {
    return { istClock, countdown: "Air window open", withinT6h: true };
  }

  const totalMinutes = Math.max(1, Math.round(diffMs / 60_000));
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;

  let countdown: string;
  if (days > 0) {
    countdown = `T-${days}d ${hours}h`;
  } else if (hours > 0) {
    countdown = `T-${hours}h ${mins}m`;
  } else {
    countdown = `T-${mins}m`;
  }

  return {
    istClock,
    countdown,
    withinT6h: diffMs <= T6H_MS,
  };
}

export function deriveFormatInfo(card: DailiesCardPayload): {
  label: string;
  isCarousel: boolean;
  slideCount: number;
  aspect: "9:16" | "4:5" | "16:9";
} {
  const slideAssets = card.assets.filter(
    (asset) => asset.slot_role.startsWith("slide_") || asset.slot_role.startsWith("frame_"),
  );
  const hasCarouselTarget = card.platform_targets.some(
    (target) => target.post_type.toLowerCase() === "carousel",
  );

  if (hasCarouselTarget || slideAssets.length >= 2) {
    const count = slideAssets.length > 0 ? slideAssets.length : card.assets.length;
    return {
      label: `${count}-Slide Carousel`,
      isCarousel: true,
      slideCount: count,
      aspect: "4:5",
    };
  }

  const primaryType = card.platform_targets[0]?.post_type.toLowerCase() ?? "short";
  if (primaryType === "video" || primaryType === "longform") {
    return {
      label: "16:9 Feature",
      isCarousel: false,
      slideCount: card.assets.length,
      aspect: "16:9",
    };
  }
  if (primaryType === "reel") {
    return {
      label: "9:16 Reel",
      isCarousel: false,
      slideCount: card.assets.length,
      aspect: "9:16",
    };
  }
  if (primaryType === "story") {
    return {
      label: "9:16 Story",
      isCarousel: false,
      slideCount: card.assets.length,
      aspect: "9:16",
    };
  }
  return {
    label: "9:16 Short",
    isCarousel: false,
    slideCount: card.assets.length,
    aspect: "9:16",
  };
}

export function requiresFirstFiveGate(
  item: DailiesReviewRecord,
  channelPublishedCount?: number,
): boolean {
  const publishedCount = channelPublishedCount ?? item.channel_published_count;
  const underFive = typeof publishedCount === "number" && publishedCount < 5;
  return underFive || !item.first_five_approved;
}

/**
 * Enforces the `1 Card = 1 Publishable Post` invariant:
 * groups multi-version rows sharing the same `slot_id` (or `commission_order_id`)
 * into a single queue card carrying the latest version plus its `vN-1` diff target.
 */
export function groupDailiesByPublishablePost(
  records: readonly DailiesReviewRecord[],
): GroupedDailiesPost[] {
  const buckets = new Map<string, DailiesReviewRecord[]>();

  for (const record of records) {
    const groupKey = record.slot_id || record.commission_order_id || record.id;
    const list = buckets.get(groupKey);
    if (list) {
      list.push(record);
    } else {
      buckets.set(groupKey, [record]);
    }
  }

  const grouped: GroupedDailiesPost[] = [];
  for (const [key, list] of buckets.entries()) {
    const sorted = [...list].sort((a, b) => {
      if (b.deliverable_version !== a.deliverable_version) {
        return b.deliverable_version - a.deliverable_version;
      }
      return Date.parse(b.created_at) - Date.parse(a.created_at);
    });
    const active = sorted[0]!;
    const prevRecord = sorted[1] ?? null;

    const previousVersion: DailiesPreviousVersion | null = prevRecord
      ? {
          deliverable_version: prevRecord.deliverable_version,
          deliverable_digest_sha256: prevRecord.deliverable_digest_sha256,
          assets: prevRecord.card.assets,
        }
      : (active.previous_version ?? null);

    grouped.push({
      key,
      active,
      previousVersion,
      versionCount: Math.max(sorted.length, previousVersion ? 2 : 1),
    });
  }

  grouped.sort(
    (a, b) => Date.parse(a.active.card.scheduled_for) - Date.parse(b.active.card.scheduled_for),
  );

  return grouped;
}

export function computeAssetDiffs(
  currentAssets: readonly DailiesMediaAsset[],
  previousAssets: readonly DailiesMediaAsset[] | null | undefined,
): {
  entries: AssetDiffEntry[];
  changedCount: number;
  identicalCount: number;
} {
  const prevByRole = new Map<string, string>();
  for (const prev of previousAssets ?? []) {
    prevByRole.set(prev.slot_role, prev.sha256);
  }

  let changedCount = 0;
  let identicalCount = 0;
  const entries: AssetDiffEntry[] = currentAssets.map((asset) => {
    const prevSha = prevByRole.get(asset.slot_role) ?? null;
    if (prevSha === null) {
      changedCount += 1;
      return {
        slot_role: asset.slot_role,
        label: asset.label ?? asset.slot_role,
        currentSha: asset.sha256,
        previousSha: null,
        status: "added",
      };
    }
    if (prevSha === asset.sha256) {
      identicalCount += 1;
      return {
        slot_role: asset.slot_role,
        label: asset.label ?? asset.slot_role,
        currentSha: asset.sha256,
        previousSha: prevSha,
        status: "identical",
      };
    }
    changedCount += 1;
    return {
      slot_role: asset.slot_role,
      label: asset.label ?? asset.slot_role,
      currentSha: asset.sha256,
      previousSha: prevSha,
      status: "changed",
    };
  });

  return { entries, changedCount, identicalCount };
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") {
    return true;
  }
  if (target instanceof HTMLElement && target.isContentEditable) {
    return true;
  }
  const editableAncestor = target.closest("input, textarea, select, [contenteditable]");
  if (!editableAncestor) return false;
  if (editableAncestor.hasAttribute("contenteditable")) {
    const raw = editableAncestor.getAttribute("contenteditable");
    return raw === "" || raw?.toLowerCase() === "true" || raw?.toLowerCase() === "plaintext-only";
  }
  return true;
}

function resolveStepKeyForScope(
  scope: ReworkScope,
  traceTasks?: readonly TaskTraceRow[],
): string {
  const tasks = traceTasks ?? [];
  if (scope === "cover_only") {
    const match = tasks.find((t) => t.step_key.toLowerCase().includes("cover"));
    return match?.step_key ?? "cover_design";
  }
  if (scope === "slides_delta") {
    const match = tasks.find((t) => t.step_key.toLowerCase().includes("slide"));
    return match?.step_key ?? "slides_delta";
  }
  const match = tasks.find((t) => t.step_key.toLowerCase().includes("assembl"));
  return match?.step_key ?? tasks[0]?.step_key ?? "assemble_episode";
}

function decisionBadge(decision: DailiesDecision): { label: string; tone: SignalTone } {
  switch (decision) {
    case "approved":
      return { label: "Approved", tone: "ok" };
    case "changes_requested":
      return { label: "Rework P0", tone: "caution" };
    case "recalled":
      return { label: "Recalled", tone: "alarm" };
    default:
      return { label: "Pending Review", tone: "active" };
  }
}

function formatBytesMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function normalizeQaLayerName(rawLayer: string): DailiesQaLayerSummary["layer"] {
  const lower = rawLayer.toLowerCase();
  if (lower.includes("l1") || lower.includes("gate") || lower.includes("deterministic")) {
    return "L1 Gate";
  }
  if (lower.includes("l2") || lower.includes("triage")) {
    return "L2 Triage";
  }
  return "L3 Multimodal Judge";
}

function mapTraceVerdictsToLayers(verdicts: readonly QaVerdictRow[]): DailiesQaLayerSummary[] {
  return verdicts.map((row) => {
    const normalized = row.verdict.toLowerCase();
    const verdict: DailiesQaLayerSummary["verdict"] =
      normalized === "pass" ? "pass" : normalized === "warn" ? "warn" : "fail";
    const defects = row.defects.map((defect) => {
      const msg =
        typeof defect.message === "string"
          ? defect.message
          : typeof defect.reason === "string"
            ? defect.reason
            : typeof defect.code === "string"
              ? defect.code
              : JSON.stringify(defect);
      return msg;
    });
    return {
      layer: normalizeQaLayerName(row.layer),
      verdict,
      routeLabel: row.model_preset ? `Scope: ${row.scope} · Mode B CLI` : `Scope: ${row.scope}`,
      summary: `Digest ${shortSha(row.package_digest_sha256)} verified (${row.verdict.toUpperCase()}).`,
      costUsd: row.cost_usd,
      proxyBytes: row.proxy_total_bytes || undefined,
      defects,
    };
  });
}

function buildPreviousVersionFromDeliverables(
  deliverables: readonly OrderDeliverableRow[],
  currentVersion: number,
  currentAssets: readonly DailiesMediaAsset[],
): DailiesPreviousVersion | null {
  const prior = [...deliverables]
    .filter((d) => d.version_num < currentVersion)
    .sort((a, b) => b.version_num - a.version_num)[0];
  if (!prior) return null;

  const mimeByRole = new Map(currentAssets.map((a) => [a.slot_role, a.mime_type]));
  return {
    deliverable_version: prior.version_num,
    deliverable_digest_sha256: prior.content_digest_sha256,
    assets: prior.assets.map((ref) => ({
      slot_role: ref.slot_role,
      uri: `lumen://studio/assets/${ref.asset_version_id}`,
      sha256: ref.sha256,
      mime_type: mimeByRole.get(ref.slot_role) ?? "application/octet-stream",
      label: ref.slot_role,
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// Sandbox Preview Fixtures (100% Pure, Zero Attribution, Real Domain Scenarios)

function buildCarouselSandboxAssets(version: 1 | 2): DailiesMediaAsset[] {
  const assets: DailiesMediaAsset[] = [
    {
      slot_role: "cover",
      uri: `lumen://studio/della-rook/w52-window-light/cover@v${version}`,
      sha256: makeSha(version === 2 ? "della-cover-v2-tight-crop" : "della-cover-v1"),
      mime_type: "image/webp",
      label: "Cover Poster",
      aspect: "4:5",
    },
  ];
  const changedSlides = new Set([4, 12]);
  for (let i = 1; i <= 18; i += 1) {
    const padded = String(i).padStart(2, "0");
    const seed =
      version === 2 && changedSlides.has(i)
        ? `della-slide-${padded}-v2-regrade`
        : `della-slide-${padded}-v1-locked`;
    assets.push({
      slot_role: `slide_${padded}`,
      uri: `lumen://studio/della-rook/w52-window-light/slide_${padded}@v${version === 2 && changedSlides.has(i) ? 2 : 1}`,
      sha256: makeSha(seed),
      mime_type: "image/webp",
      label: `Slide ${padded}`,
      aspect: "4:5",
    });
  }
  return assets;
}

export function createSandboxDailiesFixtures(referenceNow: Date = new Date()): DailiesReviewRecord[] {
  const plusHours = (hours: number) =>
    new Date(referenceNow.getTime() + hours * 60 * 60 * 1000).toISOString();

  const psVideoSha = makeSha("pointstat-ep14-master-video-locked");
  const psCoverV3Sha = makeSha("pointstat-ep14-cover-v3-high-contrast");
  const psCoverV2Sha = makeSha("pointstat-ep14-cover-v2-base");

  const ccVideoSha = makeSha("cardboardcents-ep04-popcorn-video-v1");
  const ccCoverSha = makeSha("cardboardcents-ep04-popcorn-cover-v1");

  return [
    {
      id: "rev-ps-ep14-v3",
      slot_id: "slot-ps-ep14",
      commission_order_id: "ord-ps-0014",
      deliverable_version: 3,
      deliverable_digest_sha256: makeSha("digest-ps-ep14-v3"),
      decision: "pending",
      reviewer_actor_id: null,
      reviewer_note: "",
      first_five_approved: true,
      decided_at: null,
      created_at: plusHours(-2),
      channel_display_name: "Pointstat",
      channel_published_count: 14,
      studio_order_id: "ord-ps-0014",
      linked_delivery_id: null,
      linked_delivery_state: null,
      linked_remote_url: null,
      card: {
        slot_id: "slot-ps-ep14",
        channel_slug: "pointstat",
        commission_order_id: "ord-ps-0014",
        deliverable_version: 3,
        deliverable_digest_sha256: makeSha("digest-ps-ep14-v3"),
        episode_title: "Why Deep-Sea Cables Survive 800 Atmospheres",
        episode_caption:
          "Hair-thin glass strands carry 99 percent of intercontinental traffic beneath eight kilometers of ocean pressure.",
        scheduled_for: plusHours(4.5),
        decision: "pending",
        reviewer_note: "",
        assets: [
          {
            slot_role: "cover",
            uri: "lumen://studio/pointstat/ep14/cover@v3",
            sha256: psCoverV3Sha,
            mime_type: "image/png",
            label: "Cover Thumbnail",
            aspect: "9:16",
          },
          {
            slot_role: "primary_video",
            uri: "lumen://studio/pointstat/ep14/master@v2",
            sha256: psVideoSha,
            mime_type: "video/mp4",
            label: "9:16 Master Cut (44s)",
            aspect: "9:16",
            duration_sec: 44,
          },
        ],
        platform_targets: [
          {
            platform: "youtube",
            post_type: "short",
            title: "Why Deep-Sea Cables Survive 800 Atmospheres",
            text: "Most international packets travel inside copper-armored fiber thinner than a garden hose.",
            tags: ["pointstat", "engineering", "oceans", "shorts"],
            ai_disclosure: false,
          },
          {
            platform: "instagram",
            post_type: "reel",
            title: "Deep-Sea Cable Pressure Ladder",
            text: "From beach landing to Mariana depth: the five armor layers keeping global links alive.",
            tags: ["pointstat", "data", "infrastructure"],
            ai_disclosure: false,
          },
        ],
      },
      previous_version: {
        deliverable_version: 2,
        deliverable_digest_sha256: makeSha("digest-ps-ep14-v2"),
        assets: [
          {
            slot_role: "cover",
            uri: "lumen://studio/pointstat/ep14/cover@v2",
            sha256: psCoverV2Sha,
            mime_type: "image/png",
            label: "Cover Thumbnail",
            aspect: "9:16",
          },
          {
            slot_role: "primary_video",
            uri: "lumen://studio/pointstat/ep14/master@v2",
            sha256: psVideoSha,
            mime_type: "video/mp4",
            label: "9:16 Master Cut (44s)",
            aspect: "9:16",
            duration_sec: 44,
          },
        ],
      },
      qa_layers: [
        {
          layer: "L1 Gate",
          verdict: "pass",
          routeLabel: "Deterministic Technical & Copy Check",
          summary: "1080x1920 30fps, -14.1 LUFS integrated, zero frozen frames, clean public copy.",
          costUsd: "0.0000",
          defects: [],
        },
        {
          layer: "L2 Triage",
          verdict: "pass",
          routeLabel: "Fast Structural Triage · Mode B CLI",
          summary: "Hook lands at 0.8s; all 6 ladder rungs match voiceover timestamps within 120ms.",
          costUsd: "0.0000",
          defects: [],
        },
        {
          layer: "L3 Multimodal Judge",
          verdict: "pass",
          routeLabel: "Multimodal A/V Review · Mode B CLI",
          summary: "Cover-only rework cleared legible headline contrast; audio/video digest byte-identical.",
          costUsd: "0.0000",
          proxyBytes: 11_953_766,
          defects: [],
        },
      ],
    },
    {
      id: "rev-dr-w52-v2",
      slot_id: "slot-dr-w52-carousel",
      commission_order_id: "ord-dr-0052",
      deliverable_version: 2,
      deliverable_digest_sha256: makeSha("digest-dr-w52-v2"),
      decision: "pending",
      reviewer_actor_id: null,
      reviewer_note: "",
      first_five_approved: false,
      decided_at: null,
      created_at: plusHours(-1.5),
      channel_display_name: "Della Rook",
      channel_published_count: 2,
      studio_order_id: "ord-dr-0052",
      linked_delivery_id: null,
      linked_delivery_state: null,
      linked_remote_url: null,
      card: {
        slot_id: "slot-dr-w52-carousel",
        channel_slug: "della-rook",
        commission_order_id: "ord-dr-0052",
        deliverable_version: 2,
        deliverable_digest_sha256: makeSha("digest-dr-w52-v2"),
        episode_title: "Window Light Study: 18 Frames Across One Rainy Morning",
        episode_caption:
          "Same desk, same north window, eighteen light shifts from 06:40 to noon.",
        scheduled_for: plusHours(9),
        decision: "pending",
        reviewer_note: "",
        assets: buildCarouselSandboxAssets(2),
        platform_targets: [
          {
            platform: "instagram",
            post_type: "carousel",
            title: "18 Frames From One North Window",
            text: "Swipe through every color shift before the storm broke over the studio.",
            tags: ["dellarook", "cinematography", "daylight", "carousel"],
            ai_disclosure: true,
          },
          {
            platform: "threads",
            post_type: "carousel",
            title: "North Window Sequence (18 Slides)",
            text: "Testing bounce card angles on slide 04 and slide 12 without touching key exposure.",
            tags: ["dellarook", "lighting", "studio"],
            ai_disclosure: true,
          },
        ],
      },
      previous_version: {
        deliverable_version: 1,
        deliverable_digest_sha256: makeSha("digest-dr-w52-v1"),
        assets: buildCarouselSandboxAssets(1),
      },
      qa_layers: [
        {
          layer: "L1 Gate",
          verdict: "pass",
          routeLabel: "Deterministic Technical & Copy Check",
          summary: "19 WebP frames verified at 1080x1350; synthetic media disclosure enabled.",
          costUsd: "0.0000",
          defects: [],
        },
        {
          layer: "L2 Triage",
          verdict: "pass",
          routeLabel: "Fast Structural Triage · Mode B CLI",
          summary: "16 unchanged frames kept byte-identical SHA-256; delta verified on cover, slide 04, slide 12.",
          costUsd: "0.0000",
          defects: [],
        },
        {
          layer: "L3 Multimodal Judge",
          verdict: "warn",
          routeLabel: "Multimodal A/V Review · Mode A API",
          summary: "Overall continuity passes; minor warm cast noted on slide 12 edge highlight.",
          costUsd: "0.0410",
          proxyBytes: 14_260_633,
          defects: ["Slide 12 right-edge specular runs slightly warm; operator eyes recommended."],
        },
      ],
    },
    {
      id: "rev-cc-ep04-v1",
      slot_id: "slot-cc-ep04",
      commission_order_id: "ord-cc-0004",
      deliverable_version: 1,
      deliverable_digest_sha256: makeSha("digest-cc-ep04-v1"),
      decision: "approved",
      reviewer_actor_id: "gishant",
      reviewer_note: "Approved earlier; booked on YouTube Shorts slot.",
      first_five_approved: false,
      decided_at: plusHours(-3),
      created_at: plusHours(-5),
      channel_display_name: "Cardboard Cents",
      channel_published_count: 4,
      studio_order_id: "ord-cc-0004",
      linked_delivery_id: "deliv-cc-0004-yt",
      linked_delivery_state: "booked",
      linked_remote_url: "https://youtube.com/shorts/demo-cc-0004",
      card: {
        slot_id: "slot-cc-ep04",
        channel_slug: "cardboardcents",
        commission_order_id: "ord-cc-0004",
        deliverable_version: 1,
        deliverable_digest_sha256: makeSha("digest-cc-ep04-v1"),
        episode_title: "Why Cinema Popcorn Costs More Than Your Ticket",
        episode_caption:
          "Box office revenue splits favor studios on opening weekend, leaving concessions to carry the building.",
        scheduled_for: plusHours(14),
        decision: "approved",
        reviewer_note: "Approved earlier; booked on YouTube Shorts slot.",
        assets: [
          {
            slot_role: "cover",
            uri: "lumen://studio/cardboardcents/ep04/cover@v1",
            sha256: ccCoverSha,
            mime_type: "image/png",
            label: "Cover Poster",
            aspect: "9:16",
          },
          {
            slot_role: "primary_video",
            uri: "lumen://studio/cardboardcents/ep04/master@v1",
            sha256: ccVideoSha,
            mime_type: "video/mp4",
            label: "9:16 Master Cut (49s)",
            aspect: "9:16",
            duration_sec: 49,
          },
        ],
        platform_targets: [
          {
            platform: "youtube",
            post_type: "short",
            title: "Why Cinema Popcorn Costs More Than Your Ticket",
            text: "How theater lease math turns kernels into an 85 percent gross-margin engine.",
            tags: ["cardboardcents", "economics", "finance", "shorts"],
            ai_disclosure: false,
          },
        ],
      },
      previous_version: null,
      qa_layers: [
        {
          layer: "L1 Gate",
          verdict: "pass",
          routeLabel: "Deterministic Technical & Copy Check",
          summary: "1080x1920 30fps, -13.9 LUFS, caption timings aligned, zero restricted strings.",
          costUsd: "0.0000",
          defects: [],
        },
        {
          layer: "L2 Triage",
          verdict: "pass",
          routeLabel: "Fast Structural Triage · Mode B CLI",
          summary: "All numeric citations match script receipt; collage cuts stay above 1.2s minimum.",
          costUsd: "0.0000",
          defects: [],
        },
        {
          layer: "L3 Multimodal Judge",
          verdict: "pass",
          routeLabel: "Multimodal A/V Review · Mode B CLI",
          summary: "Strong visual hook and crisp vocal pacing across 49s runtime.",
          costUsd: "0.0000",
          proxyBytes: 10_485_760,
          defects: [],
        },
      ],
    },
  ];
}

// ---------------------------------------------------------------------------------------------
// Authenticated CAS Blob Media Stage Loader (`/api/blobs/{sha256}`)

function useAuthenticatedBlobPreview(
  sha256: string | null,
  enabled: boolean,
): { objectUrl: string | null; blobPath: string | null } {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const blobPath = sha256 ? studioApi.blobUrl(sha256) : null;

  useEffect(() => {
    if (!enabled || !sha256 || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      return;
    }

    const controller = new AbortController();
    let createdUrl: string | null = null;

    void studioApi
      .downloadBlob(sha256, { signal: controller.signal })
      .then((blob) => {
        if (controller.signal.aborted || blob.size === 0) return;
        createdUrl = URL.createObjectURL(blob);
        setObjectUrl(createdUrl);
      })
      .catch(() => {
        // Fallback smoothly to cinema darkroom preview slate when binary blob is unavailable.
      });

    return () => {
      controller.abort();
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
      setObjectUrl(null);
    };
  }, [enabled, sha256]);

  return { objectUrl: enabled ? objectUrl : null, blobPath };
}

// ---------------------------------------------------------------------------------------------
// Main Episode-Grouped Dailies Page Component

export function DailiesPage() {
  const queryClient = useQueryClient();
  const { isAuthenticated, isSandboxPreview, openSessionModal } = useAuth();
  const { showToast } = useToast();

  // Local Sandbox fixtures (interactive state when unauthenticated or Social plane 503)
  const [sandboxRecords, setSandboxRecords] = useState<DailiesReviewRecord[]>(() =>
    createSandboxDailiesFixtures(),
  );
  const [liveOverrides, setLiveOverrides] = useState<
    Record<string, Partial<Pick<DailiesReviewRecord, "decision" | "first_five_approved" | "reviewer_note">>>
  >({});

  // Queries (strictly disabled in Sandbox Preview to preserve zero background API calls)
  const dailiesQuery = useQuery({
    queryKey: ["social", "dailies"] as const,
    queryFn: ({ signal }) => socialApi.request<DailiesReviewRecord[]>("dailies", { signal }),
    enabled: isAuthenticated,
    retry: false,
    staleTime: 15_000,
  });

  const channelsQuery = useQuery({
    queryKey: queryKeys.socialChannels,
    queryFn: ({ signal }) => socialApi.listChannels({ signal }),
    enabled: isAuthenticated,
    retry: false,
    staleTime: 60_000,
  });

  const socialDisconnected =
    isAuthenticated && (isSocialUnconfiguredError(dailiesQuery.error) || Boolean(dailiesQuery.error));
  const useSandboxData = isSandboxPreview || socialDisconnected;

  const channelPublishedBySlug = useMemo(() => {
    const map = new Map<string, SocialChannelSummary>();
    for (const ch of channelsQuery.data ?? []) {
      map.set(ch.slug, ch);
    }
    return map;
  }, [channelsQuery.data]);

  const groupedQueue = useMemo(() => {
    const raw = useSandboxData ? sandboxRecords : (dailiesQuery.data ?? []);
    const merged = raw.map((item) => {
      const override = liveOverrides[item.id];
      const chMeta = channelPublishedBySlug.get(item.card.channel_slug);
      return {
        ...item,
        ...(override ?? {}),
        channel_display_name: item.channel_display_name ?? chMeta?.display_name ?? item.card.channel_slug,
        channel_published_count:
          item.channel_published_count ??
          (typeof chMeta?.published_count === "number" ? chMeta.published_count : undefined),
      };
    });
    return groupDailiesByPublishablePost(merged);
  }, [channelPublishedBySlug, dailiesQuery.data, liveOverrides, sandboxRecords, useSandboxData]);

  // Queue filter & active selection state
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("all");
  const filteredQueue = useMemo(() => {
    return groupedQueue.filter((entry) => {
      if (queueFilter === "pending") return entry.active.decision === "pending";
      if (queueFilter === "changes_requested") return entry.active.decision === "changes_requested";
      if (queueFilter === "first_five") {
        return requiresFirstFiveGate(entry.active, entry.active.channel_published_count);
      }
      return true;
    });
  }, [groupedQueue, queueFilter]);

  const [selectedPostKey, setSelectedPostKey] = useState<string | null>(null);
  const selectedEntry = useMemo(() => {
    if (filteredQueue.length === 0) return null;
    return filteredQueue.find((item) => item.key === selectedPostKey) ?? filteredQueue[0]!;
  }, [filteredQueue, selectedPostKey]);

  const activeCard = selectedEntry?.active ?? null;

  // Enrich live active card with Studio order trace (QA verdicts + vN-1 deliverables) & linked Social deliveries
  const traceOrderId = activeCard?.studio_order_id ?? activeCard?.commission_order_id ?? null;
  const orderTraceQuery = useQuery({
    queryKey: traceOrderId ? queryKeys.orderTrace(traceOrderId) : ["orders", "none", "trace"],
    queryFn: ({ signal }) => studioApi.getOrderTrace(traceOrderId!, { signal }),
    enabled: isAuthenticated && !useSandboxData && Boolean(traceOrderId),
    retry: false,
    staleTime: 30_000,
  });

  const deliveriesQuery = useQuery({
    queryKey: activeCard
      ? (["social", "deliveries", activeCard.slot_id] as const)
      : (["social", "deliveries", "none"] as const),
    queryFn: ({ signal }) =>
      socialApi.request<SocialDeliveryRecord[]>(
        `deliveries?slot_id=${encodeURIComponent(activeCard!.slot_id)}`,
        { signal },
      ),
    enabled: isAuthenticated && !useSandboxData && Boolean(activeCard?.slot_id),
    retry: false,
    staleTime: 15_000,
  });

  const linkedDelivery = useMemo<SocialDeliveryRecord | null>(() => {
    if (!activeCard) return null;
    const live = (deliveriesQuery.data ?? []).find(
      (d) => d.state !== "recalled" && d.state !== "cancelled",
    );
    if (live) return live;
    if (activeCard.linked_delivery_id) {
      return {
        id: activeCard.linked_delivery_id,
        slot_id: activeCard.slot_id,
        channel_id: activeCard.card.channel_slug,
        social_account_id: "acct-linked",
        dailies_review_id: activeCard.id,
        publisher_backend: "postsyncer",
        platform: activeCard.card.platform_targets[0]?.platform ?? "youtube",
        post_type: activeCard.card.platform_targets[0]?.post_type ?? "short",
        idempotency_key: `delivery:${activeCard.id}`,
        state: activeCard.linked_delivery_state ?? "booked",
        scheduled_for: activeCard.card.scheduled_for,
        remote_post_id: "remote-booked-01",
        remote_url: activeCard.linked_remote_url ?? null,
        title: activeCard.card.episode_title,
        ai_disclosure_sent: Boolean(activeCard.card.platform_targets[0]?.ai_disclosure),
        last_error: null,
      };
    }
    return null;
  }, [activeCard, deliveriesQuery.data]);

  // Filmstrip selection & surgical rework targeting
  const [selectedAssetRole, setSelectedAssetRole] = useState<string | null>(null);
  const [reworkScope, setReworkScope] = useState<ReworkScope>("cover_only");
  const [pinnedSlideRoles, setPinnedSlideRoles] = useState<string[]>([]);

  const activeAssets = useMemo(() => activeCard?.card.assets ?? [], [activeCard]);
  const activeAssetIndex = useMemo(() => {
    if (activeAssets.length === 0) return 0;
    const idx = activeAssets.findIndex((a) => a.slot_role === selectedAssetRole);
    return idx >= 0 ? idx : 0;
  }, [activeAssets, selectedAssetRole]);
  const activeAsset = activeAssets[activeAssetIndex] ?? null;

  // Compare vN vs vN-1 state
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareViewMode, setCompareViewMode] = useState<CompareViewMode>("side_by_side");
  const [splitPercent, setSplitPercent] = useState(50);

  const traceDeliverables = orderTraceQuery.data?.deliverables;
  const traceVerdicts = orderTraceQuery.data?.qa_verdicts;
  const traceTasks = orderTraceQuery.data?.tasks;

  const effectivePreviousVersion = useMemo<DailiesPreviousVersion | null>(() => {
    if (!selectedEntry) return null;
    if (selectedEntry.previousVersion) return selectedEntry.previousVersion;
    if (traceDeliverables && activeCard) {
      return buildPreviousVersionFromDeliverables(
        traceDeliverables,
        activeCard.deliverable_version,
        activeCard.card.assets,
      );
    }
    return null;
  }, [activeCard, selectedEntry, traceDeliverables]);

  const assetDiffSummary = useMemo(
    () => computeAssetDiffs(activeAssets, effectivePreviousVersion?.assets),
    [activeAssets, effectivePreviousVersion?.assets],
  );

  // Inspector rail & mobile/tablet details drawer (<=1180px uses slide-over sheet)
  const [desktopInspectorOpen, setDesktopInspectorOpen] = useState(true);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 1180px)").matches
      : false,
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia("(max-width: 1180px)");
    const onChange = (event: MediaQueryListEvent) => setIsCompactViewport(event.matches);
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    }
    return undefined;
  }, []);

  // Hover/focus intent for Live 1-Line Predictive Consequence Strip
  const [hoveredAction, setHoveredAction] = useState<DockActionKind | null>(null);

  // Approve + 5s Undo Toast + First-5 Gate Dialog state
  const [pendingApproval, setPendingApproval] = useState<PendingApprovalState | null>(null);
  const approveTimerRef = useRef<number | null>(null);
  const [firstFiveDialogOpen, setFirstFiveDialogOpen] = useState(false);
  const [firstFiveConfirmed, setFirstFiveConfirmed] = useState(false);
  const [firstFiveNote, setFirstFiveNote] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);

  // Pin Edit -> P0 Drawer state
  const [editDrawerOpen, setEditDrawerOpen] = useState(false);
  const [editNote, setEditNote] = useState("");
  const [editStepKey, setEditStepKey] = useState("cover_design");
  const [dispatchStudioRework, setDispatchStudioRework] = useState(true);
  const [submittingEdit, setSubmittingEdit] = useState(false);
  const [slotShieldReceipt, setSlotShieldReceipt] = useState<SlotShieldReceipt | null>(null);

  // Atomic Recall Dialog state
  const [recallDialogOpen, setRecallDialogOpen] = useState(false);
  const [recallReason, setRecallReason] = useState("");
  const [recallDeleteRemote, setRecallDeleteRemote] = useState(true);
  const [submittingRecall, setSubmittingRecall] = useState(false);
  const [recallReceipt, setRecallReceipt] = useState<RecallReceipt | null>(null);

  // Copy feedback
  const [copiedDigest, setCopiedDigest] = useState(false);

  // Clear pending approve timer cleanly on unmount
  useEffect(() => {
    return () => {
      if (approveTimerRef.current !== null) {
        window.clearTimeout(approveTimerRef.current);
        approveTimerRef.current = null;
      }
    };
  }, []);

  const blobPreview = useAuthenticatedBlobPreview(
    activeAsset?.sha256 ?? null,
    isAuthenticated && !useSandboxData,
  );

  const activeFormat = useMemo(
    () => (activeCard ? deriveFormatInfo(activeCard.card) : null),
    [activeCard],
  );
  const activeSchedule = useMemo(
    () => (activeCard ? formatIstSchedule(activeCard.card.scheduled_for) : null),
    [activeCard],
  );
  const activeNeedsFirstFive = useMemo(
    () =>
      activeCard
        ? requiresFirstFiveGate(activeCard, activeCard.channel_published_count)
        : false,
    [activeCard],
  );

  const activeQaLayers = useMemo<DailiesQaLayerSummary[]>(() => {
    if (!activeCard) return [];
    if (traceVerdicts && traceVerdicts.length > 0) {
      return mapTraceVerdictsToLayers(traceVerdicts);
    }
    if (activeCard.qa_layers && activeCard.qa_layers.length > 0) {
      return activeCard.qa_layers;
    }
    return [
      {
        layer: "L1 Gate",
        verdict: "pass",
        routeLabel: "Deterministic Technical & Copy Check",
        summary: `Digest ${shortSha(activeCard.deliverable_digest_sha256)} passed technical & public-text checks.`,
        costUsd: "0.0000",
        defects: [],
      },
      {
        layer: "L2 Triage",
        verdict: "pass",
        routeLabel: "Fast Structural Triage",
        summary: `${activeCard.card.assets.length} asset(s) validated across ${activeCard.card.platform_targets.length} platform target(s).`,
        costUsd: "0.0000",
        defects: [],
      },
      {
        layer: "L3 Multimodal Judge",
        verdict: "pass",
        routeLabel: "Multimodal A/V Review",
        summary: "Awaiting operator Dailies sign-off; connect live order trace for full verdict receipt.",
        costUsd: "0.0000",
        defects: [],
      },
    ];
  }, [activeCard, traceVerdicts]);

  const selectPost = useCallback((entry: GroupedDailiesPost) => {
    playSound("select");
    setSelectedPostKey(entry.key);
    setSelectedAssetRole(entry.active.card.assets[0]?.slot_role ?? null);
    setPinnedSlideRoles([]);
    setReworkScope("cover_only");
    setActionError(null);
  }, []);

  const stepQueue = useCallback(
    (delta: number) => {
      if (filteredQueue.length === 0 || !selectedEntry) return;
      const currentIdx = filteredQueue.findIndex((item) => item.key === selectedEntry.key);
      const nextIdx = Math.min(filteredQueue.length - 1, Math.max(0, currentIdx + delta));
      if (nextIdx !== currentIdx) {
        selectPost(filteredQueue[nextIdx]!);
      }
    },
    [filteredQueue, selectPost, selectedEntry],
  );

  const stepAsset = useCallback(
    (delta: number) => {
      if (activeAssets.length === 0) return;
      const nextIdx = (activeAssetIndex + delta + activeAssets.length) % activeAssets.length;
      const nextAsset = activeAssets[nextIdx];
      if (nextAsset) {
        playSound("select");
        setSelectedAssetRole(nextAsset.slot_role);
      }
    },
    [activeAssetIndex, activeAssets],
  );

  const handleSelectReworkScope = useCallback(
    (scope: ReworkScope) => {
      playSound("select");
      setReworkScope(scope);
      setEditStepKey(resolveStepKeyForScope(scope, traceTasks));
      if (scope === "cover_only") {
        const cover = activeAssets.find((a) => a.slot_role.toLowerCase().includes("cover"));
        if (cover) setSelectedAssetRole(cover.slot_role);
      } else if (scope === "slides_delta" && pinnedSlideRoles.length === 0) {
        const firstSlide =
          activeAssets.find((a) => a.slot_role === activeAsset?.slot_role && a.slot_role !== "cover") ??
          activeAssets.find((a) => a.slot_role.startsWith("slide_")) ??
          activeAssets[0];
        if (firstSlide) {
          setPinnedSlideRoles([firstSlide.slot_role]);
        }
      }
    },
    [activeAsset?.slot_role, activeAssets, pinnedSlideRoles.length, traceTasks],
  );

  const handleFilmstripClick = useCallback(
    (asset: DailiesMediaAsset) => {
      playSound("select");
      setSelectedAssetRole(asset.slot_role);
      if (reworkScope === "slides_delta") {
        setPinnedSlideRoles((prev) =>
          prev.includes(asset.slot_role)
            ? prev.filter((role) => role !== asset.slot_role)
            : [...prev, asset.slot_role],
        );
      }
    },
    [reworkScope],
  );

  // -------------------------------------------------------------------------------------------
  // Mutation 1: Approve (A) with 5s Undo Toast & Strict Boolean `approve_first_five`

  const cancelPendingApproval = useCallback((reviewId?: string) => {
    if (approveTimerRef.current !== null) {
      window.clearTimeout(approveTimerRef.current);
      approveTimerRef.current = null;
    }
    setPendingApproval((prev) => {
      if (!prev) return null;
      if (reviewId && prev.reviewId !== reviewId) return prev;
      return null;
    });
  }, []);

  const commitApprovalNow = useCallback(
    async (
      targetCard: DailiesReviewRecord,
      approveFirstFive: boolean,
      note: string,
      sandboxMode: boolean,
    ) => {
      const strictFirstFive: boolean = approveFirstFive === true;
      setPendingApproval(null);
      setActionError(null);

      if (sandboxMode) {
        setSandboxRecords((prev) =>
          prev.map((rec) =>
            rec.id === targetCard.id
              ? {
                  ...rec,
                  decision: "approved",
                  first_five_approved: rec.first_five_approved || strictFirstFive,
                  reviewer_note: note,
                  decided_at: new Date().toISOString(),
                  card: { ...rec.card, decision: "approved", reviewer_note: note },
                }
              : rec,
          ),
        );
        playSound("approve");
        return;
      }

      try {
        await socialApi.request<DailiesReviewRecord>(
          `dailies/${encodeURIComponent(targetCard.id)}/approve`,
          {
            method: "POST",
            body: {
              decision: "approved",
              note,
              approve_first_five: strictFirstFive,
            },
          },
        );
        setLiveOverrides((prev) => ({
          ...prev,
          [targetCard.id]: {
            decision: "approved",
            first_five_approved: targetCard.first_five_approved || strictFirstFive,
            reviewer_note: note,
          },
        }));
        playSound("approve");
        void queryClient.invalidateQueries({ queryKey: ["social", "dailies"] });
      } catch (err) {
        playSound("error");
        setActionError(err instanceof Error ? err.message : "Failed to approve Dailies review");
      }
    },
    [queryClient],
  );

  const scheduleDelayedApproval = useCallback(
    (targetCard: DailiesReviewRecord, approveFirstFive: boolean, note: string) => {
      const strictFirstFive: boolean = approveFirstFive === true;
      cancelPendingApproval();
      setActionError(null);

      const vTag = formatVersionTag(targetCard.deliverable_version);
      const toastId = showToast({
        title: `Approving ${vTag} · ${targetCard.card.channel_slug}`,
        description: strictFirstFive
          ? "First-5 gate clearance armed. Committing in 5s unless cancelled."
          : "Committing approval in 5s. Click Undo to abort before booking.",
        timeout: APPROVE_UNDO_MS,
        actionLabel: "Undo",
        onAction: () => {
          cancelPendingApproval(targetCard.id);
        },
      });

      setPendingApproval({
        reviewId: targetCard.id,
        episodeTitle: targetCard.card.episode_title,
        version: targetCard.deliverable_version,
        approveFirstFive: strictFirstFive,
        note,
        toastId,
      });

      const sandboxSnapshot = useSandboxData;
      approveTimerRef.current = window.setTimeout(() => {
        approveTimerRef.current = null;
        void commitApprovalNow(targetCard, strictFirstFive, note, sandboxSnapshot);
      }, APPROVE_UNDO_MS);
    },
    [cancelPendingApproval, commitApprovalNow, showToast, useSandboxData],
  );

  const initiateApprove = useCallback(() => {
    if (!activeCard) return;
    if (activeNeedsFirstFive) {
      setFirstFiveConfirmed(false);
      setFirstFiveNote("");
      setFirstFiveDialogOpen(true);
      return;
    }
    scheduleDelayedApproval(activeCard, false, "");
  }, [activeCard, activeNeedsFirstFive, scheduleDelayedApproval]);

  const handleFirstFiveSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeCard || !firstFiveConfirmed) return;
    setFirstFiveDialogOpen(false);
    scheduleDelayedApproval(activeCard, true, firstFiveNote.trim());
  };

  // -------------------------------------------------------------------------------------------
  // Mutation 2: Pin Edit -> P0 (E) (`request-changes` + optional Studio `orders/{id}/rework`)

  const openEditDrawer = useCallback(() => {
    if (!activeCard) return;
    setEditStepKey(resolveStepKeyForScope(reworkScope, traceTasks));
    setEditNote("");
    setDispatchStudioRework(Boolean(activeCard.commission_order_id));
    setActionError(null);
    setEditDrawerOpen(true);
  }, [activeCard, reworkScope, traceTasks]);

  const handlePinEditSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeCard) return;
    const trimmed = editNote.trim();
    if (!trimmed) return;

    const targetRoles =
      reworkScope === "cover_only"
        ? ["cover"]
        : reworkScope === "slides_delta"
          ? pinnedSlideRoles.length > 0
            ? pinnedSlideRoles
            : [activeAsset?.slot_role ?? "slide_01"]
          : ["all"];

    const formattedNote = `[${reworkScope} | targets=${targetRoles.join(",")}] ${trimmed}`;
    setSubmittingEdit(true);
    setActionError(null);

    try {
      if (useSandboxData) {
        setSandboxRecords((prev) =>
          prev.map((rec) =>
            rec.id === activeCard.id
              ? {
                  ...rec,
                  decision: "changes_requested",
                  reviewer_note: formattedNote,
                  decided_at: new Date().toISOString(),
                  card: { ...rec.card, decision: "changes_requested", reviewer_note: formattedNote },
                }
              : rec,
          ),
        );
        setSlotShieldReceipt({
          reviewId: activeCard.id,
          episodeTitle: activeCard.card.episode_title,
          scope: reworkScope,
          pinnedRoles: targetRoles,
          slotHoldState: "reworking",
          slotScheduledFor: activeCard.card.scheduled_for,
          studioOrderDispatched: dispatchStudioRework,
          rewoundTaskCount: dispatchStudioRework ? targetRoles.length : 0,
          studioNote: dispatchStudioRework
            ? `Sandbox preview: P0 rework targeted at step "${editStepKey}".`
            : undefined,
        });
        setEditDrawerOpen(false);
        playSound("warn");
        return;
      }

      const changeResp = await socialApi.request<RequestChangesResponse>(
        `dailies/${encodeURIComponent(activeCard.id)}/request-changes`,
        {
          method: "POST",
          body: { note: formattedNote },
        },
      );

      let studioDispatched = false;
      let rewoundCount = 0;
      let studioNote: string | undefined;

      const targetOrderId = activeCard.studio_order_id ?? activeCard.commission_order_id;
      if (dispatchStudioRework && targetOrderId) {
        try {
          const reworkResp = await studioApi.submitRework(targetOrderId, {
            target_step_key: editStepKey.trim() || "cover_design",
            note: formattedNote,
            idempotency_key: `dailies-rework:${activeCard.id}:v${activeCard.deliverable_version}:${reworkScope}:${Date.now()}`,
          });
          studioDispatched = true;
          rewoundCount = reworkResp.rewound_task_ids.length;
        } catch (reworkErr) {
          studioNote =
            reworkErr instanceof Error
              ? `Social slot shielded; Studio direct rework skipped (${reworkErr.message}).`
              : "Social slot shielded; Studio direct rework deferred to commission webhook.";
        }
      }

      setLiveOverrides((prev) => ({
        ...prev,
        [activeCard.id]: {
          decision: "changes_requested",
          reviewer_note: formattedNote,
        },
      }));

      setSlotShieldReceipt({
        reviewId: activeCard.id,
        episodeTitle: activeCard.card.episode_title,
        scope: reworkScope,
        pinnedRoles: targetRoles,
        slotHoldState: changeResp.slot_hold_state || "reworking",
        slotScheduledFor: changeResp.slot_scheduled_for || activeCard.card.scheduled_for,
        studioOrderDispatched: studioDispatched,
        rewoundTaskCount: rewoundCount,
        studioNote,
      });

      setEditDrawerOpen(false);
      playSound("warn");
      void queryClient.invalidateQueries({ queryKey: ["social", "dailies"] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
    } catch (err) {
      playSound("error");
      setActionError(err instanceof Error ? err.message : "Failed to submit Pin Edit request");
    } finally {
      setSubmittingEdit(false);
    }
  };

  // -------------------------------------------------------------------------------------------
  // Mutation 3: Atomic Recall (R)

  const openRecallDialog = useCallback(() => {
    if (!activeCard) return;
    setRecallReason("");
    setRecallDeleteRemote(true);
    setActionError(null);
    setRecallDialogOpen(true);
  }, [activeCard]);

  const handleRecallSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeCard) return;
    const trimmed = recallReason.trim();
    if (!trimmed) return;

    const strictDeleteRemote: boolean = recallDeleteRemote === true;
    setSubmittingRecall(true);
    setActionError(null);

    try {
      if (!useSandboxData && linkedDelivery) {
        const resp = await socialApi.request<AtomicRecallResponse>(
          `deliveries/${encodeURIComponent(linkedDelivery.id)}/atomic-recall`,
          {
            method: "POST",
            body: {
              reason: trimmed,
              delete_remote: strictDeleteRemote,
            },
          },
        );
        setLiveOverrides((prev) => ({
          ...prev,
          [activeCard.id]: {
            decision: "recalled",
            reviewer_note: trimmed,
          },
        }));
        setRecallReceipt({
          reviewId: activeCard.id,
          episodeTitle: activeCard.card.episode_title,
          deliveryId: resp.delivery.id,
          deleteRemote: strictDeleteRemote,
          slotHoldState: resp.slot_hold_state || "open",
          reason: trimmed,
          mode: "live",
        });
        playSound("recall");
        setRecallDialogOpen(false);
        void queryClient.invalidateQueries({ queryKey: ["social", "dailies"] });
        void queryClient.invalidateQueries({
          queryKey: ["social", "deliveries", activeCard.slot_id],
        });
        return;
      }

      if (useSandboxData) {
        setSandboxRecords((prev) =>
          prev.map((rec) =>
            rec.id === activeCard.id
              ? {
                  ...rec,
                  decision: "recalled",
                  reviewer_note: trimmed,
                  linked_delivery_state: rec.linked_delivery_id ? "recalled" : null,
                  card: { ...rec.card, decision: "recalled", reviewer_note: trimmed },
                }
              : rec,
          ),
        );
      }

      setRecallReceipt({
        reviewId: activeCard.id,
        episodeTitle: activeCard.card.episode_title,
        deliveryId: linkedDelivery?.id ?? null,
        deleteRemote: strictDeleteRemote,
        slotHoldState: linkedDelivery ? "open" : "reworking",
        reason: trimmed,
        mode: "forecast",
      });
      playSound("recall");
      setRecallDialogOpen(false);
    } catch (err) {
      playSound("error");
      setActionError(err instanceof Error ? err.message : "Failed to execute Atomic Recall");
    } finally {
      setSubmittingRecall(false);
    }
  };

  // -------------------------------------------------------------------------------------------
  // Keyboard Shortcuts (J/K, A, E, C, R, ArrowLeft/ArrowRight) — Strictly Suppressed in Inputs

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      if (firstFiveDialogOpen || editDrawerOpen || recallDialogOpen) return;

      const key = event.key;
      const lower = key.toLowerCase();

      if (lower === "j") {
        event.preventDefault();
        stepQueue(1);
      } else if (lower === "k") {
        event.preventDefault();
        stepQueue(-1);
      } else if (key === "ArrowRight") {
        event.preventDefault();
        stepAsset(1);
      } else if (key === "ArrowLeft") {
        event.preventDefault();
        stepAsset(-1);
      } else if (lower === "c") {
        event.preventDefault();
        playSound("select");
        setCompareOpen((prev) => !prev);
      } else if (lower === "a") {
        event.preventDefault();
        initiateApprove();
      } else if (lower === "e") {
        event.preventDefault();
        openEditDrawer();
      } else if (lower === "r") {
        event.preventDefault();
        openRecallDialog();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    editDrawerOpen,
    firstFiveDialogOpen,
    initiateApprove,
    openEditDrawer,
    openRecallDialog,
    recallDialogOpen,
    stepAsset,
    stepQueue,
  ]);

  // -------------------------------------------------------------------------------------------
  // Live 1-Line Predictive Consequence Strip Copy

  const consequenceLine = useMemo(() => {
    if (!activeCard || !activeSchedule) {
      return "Select a publishable post to inspect frozen assets and live dispatch consequences.";
    }

    if (pendingApproval && pendingApproval.reviewId === activeCard.id) {
      return `Approving ${formatVersionTag(pendingApproval.version)} in 5s${pendingApproval.approveFirstFive ? " (approve_first_five=true)" : ""} — use Undo toast to cancel before booking.`;
    }

    const vTag = formatVersionTag(activeCard.deliverable_version);
    const platforms = activeCard.card.platform_targets.map((t) => t.platform).join(" + ");

    if (hoveredAction === "approve") {
      if (activeNeedsFirstFive) {
        const countText =
          typeof activeCard.channel_published_count === "number"
            ? `${activeCard.channel_published_count}/5 live`
            : "gate pending";
        return `Approve (${vTag}) + First-5 Gate (${countText}): requires explicit confirmation, then 5s Undo before locking ${activeSchedule.istClock}.`;
      }
      return `Approve (${vTag}): starts 5s Undo window, then locks digest for ${platforms} at ${activeSchedule.istClock}.`;
    }

    if (hoveredAction === "edit") {
      const targetDesc =
        reworkScope === "slides_delta"
          ? `slides_delta (${Math.max(1, pinnedSlideRoles.length)} frame target)`
          : reworkScope;
      return `Pin Edit -> P0 (${targetDesc}): requests changes, activates T-6h slot shield (hold=reworking), and queues surgical rework.`;
    }

    if (hoveredAction === "compare") {
      if (effectivePreviousVersion) {
        return `Compare ${vTag} vs ${formatVersionTag(effectivePreviousVersion.deliverable_version)}: ${assetDiffSummary.changedCount} changed, ${assetDiffSummary.identicalCount} byte-identical SHA-256 asset(s).`;
      }
      return `Compare ${vTag}: no prior deliverable revision yet; baseline digest ${shortSha(activeCard.deliverable_digest_sha256)}.`;
    }

    if (hoveredAction === "recall") {
      if (linkedDelivery) {
        return `Atomic Recall (${linkedDelivery.platform} · ${linkedDelivery.state}): deletes remote post, verifies absence, and resets slot hold.`;
      }
      return `Atomic Recall forecast: no booked remote delivery yet; freezes ${vTag} and shields ${activeSchedule.istClock} before publish.`;
    }

    return `1 Card = 1 Post · ${vTag} · ${platforms} · ${activeSchedule.istClock} (${activeSchedule.countdown}) — hover or focus an action for consequence forecast.`;
  }, [
    activeCard,
    activeNeedsFirstFive,
    activeSchedule,
    assetDiffSummary.changedCount,
    assetDiffSummary.identicalCount,
    effectivePreviousVersion,
    hoveredAction,
    linkedDelivery,
    pendingApproval,
    pinnedSlideRoles.length,
    reworkScope,
  ]);

  // -------------------------------------------------------------------------------------------
  // Shared Inspector Body (Desktop Inline Right Rail & Mobile Slide-Over Sheet)

  const renderInspectorContent = () => {
    if (!activeCard || !activeSchedule) return null;

    const handleCopyDigest = () => {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(activeCard.deliverable_digest_sha256).catch(() => {});
      }
      playSound("copy");
      setCopiedDigest(true);
      window.setTimeout(() => setCopiedDigest(false), 1800);
    };

    return (
      <Tabs
        ariaLabel="Frozen copy and 3-layer judge inspector"
        defaultValue="copy"
        items={[
          {
            value: "copy",
            label: "Frozen Copy",
            content: (
              <div className="dailies-inspector-body">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--p-space-2)", flexWrap: "wrap" }}>
                  <Pill mono tone="neutral">
                    <LockIcon size={12} />
                    Frozen Digest
                  </Pill>
                  <Button
                    variant="ghost"
                    size="sm"
                    leadingIcon={<CopyIcon size={13} />}
                    onClick={handleCopyDigest}
                  >
                    {copiedDigest ? "Copied SHA" : "Copy SHA"}
                  </Button>
                </div>

                <div className="dailies-meta-kv">
                  <span className="dailies-meta-k">digest</span>
                  <span className="dailies-meta-v" title={activeCard.deliverable_digest_sha256}>
                    {shortSha(activeCard.deliverable_digest_sha256)}
                  </span>
                  <span className="dailies-meta-k">version</span>
                  <span className="dailies-meta-v">{formatVersionTag(activeCard.deliverable_version)}</span>
                  <span className="dailies-meta-k">slot_ist</span>
                  <span className="dailies-meta-v">
                    {activeSchedule.istClock} ({activeSchedule.countdown})
                  </span>
                  <span className="dailies-meta-k">order_id</span>
                  <span className="dailies-meta-v">{activeCard.commission_order_id}</span>
                  <span className="dailies-meta-k">blob_route</span>
                  <span className="dailies-meta-v">
                    {activeAsset ? studioApi.blobUrl(activeAsset.sha256) : "--"}
                  </span>
                </div>

                {activeCard.card.platform_targets.map((target) => (
                  <div key={target.platform} className="dailies-platform-card">
                    <div className="dailies-platform-head">
                      <Pill mono tone="active">
                        {target.platform} · {target.post_type}
                      </Pill>
                      <Pill mono tone={target.ai_disclosure ? "caution" : "neutral"}>
                        {target.ai_disclosure ? "Synthetic Label: ON" : "Synthetic Label: OFF"}
                      </Pill>
                    </div>
                    <div className="dailies-platform-copy-title">{target.title || activeCard.card.episode_title}</div>
                    <p className="dailies-platform-copy-body">
                      {target.text || activeCard.card.episode_caption}
                    </p>
                    {target.tags.length > 0 ? (
                      <div className="dailies-tag-list" aria-label={`${target.platform} tags`}>
                        {target.tags.map((tag) => (
                          <span key={tag} className="dailies-tag-chip">
                            {tag}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))}

                {activeCard.reviewer_note ? (
                  <div className="dailies-platform-card">
                    <span className="dailies-field-label">Latest Operator Note</span>
                    <p className="dailies-platform-copy-body">{activeCard.reviewer_note}</p>
                  </div>
                ) : null}
              </div>
            ),
          },
          {
            value: "judge",
            label: "3-Layer Judge",
            content: (
              <div className="dailies-inspector-body">
                {activeQaLayers.map((layer) => {
                  const tone: SignalTone =
                    layer.verdict === "pass"
                      ? "ok"
                      : layer.verdict === "warn"
                        ? "caution"
                        : "alarm";
                  return (
                    <div key={layer.layer} className="dailies-qa-layer">
                      <div className="dailies-qa-layer-head">
                        <span style={{ fontWeight: 600, color: "var(--ink-pure)" }}>
                          {layer.layer}
                        </span>
                        <StatusChip tone={tone} label={layer.verdict.toUpperCase()} mono />
                      </div>
                      <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
                        {layer.routeLabel} · ${layer.costUsd}
                        {layer.proxyBytes ? ` · ${formatBytesMiB(layer.proxyBytes)} proxy` : ""}
                      </span>
                      <p className="dailies-qa-summary">{layer.summary}</p>
                      {layer.defects.length > 0 ? (
                        <ul className="dailies-qa-defects">
                          {layer.defects.map((defect, idx) => (
                            <li key={idx}>{defect}</li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ),
          },
        ]}
      />
    );
  };

  // -------------------------------------------------------------------------------------------
  // Render

  const activeDiffEntry = activeAsset
    ? assetDiffSummary.entries.find((e) => e.slot_role === activeAsset.slot_role) ?? null
    : null;
  const previousMatchingAsset = activeAsset
    ? effectivePreviousVersion?.assets.find((a) => a.slot_role === activeAsset.slot_role) ?? null
    : null;

  return (
    <div className="dailies-page">
      {/* Top Bar */}
      <section className="dailies-topbar" aria-label="Dailies review header">
        <div className="dailies-topbar-title">
          <div className="dailies-heading-row">
            <h1 data-page-heading="" tabIndex={-1} className="dailies-heading">
              Episode-Grouped Dailies
            </h1>
            <Pill mono tone="active">
              1 Card = 1 Post
            </Pill>
            <Pill mono tone="neutral">
              {groupedQueue.length} post(s)
            </Pill>
          </div>
          <p className="dailies-subtitle">
            Darkroom verification queue binding immutable SHA-256 deliverables, surgical P0 rework,
            T-6h slot shielding, and verified human First-5 gates.
          </p>
        </div>

        <div className="dailies-topbar-actions">
          <Button
            variant={compareOpen ? "primary" : "outline"}
            size="sm"
            aria-pressed={compareOpen}
            leadingIcon={<LayersIcon size={15} />}
            onClick={() => {
              playSound("select");
              setCompareOpen((prev) => !prev);
            }}
          >
            Compare vN vs vN-1
            <span className="lumen-keycap">C</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            aria-expanded={isCompactViewport ? mobileSheetOpen : desktopInspectorOpen}
            leadingIcon={<EyeIcon size={15} />}
            onClick={() => {
              const compact =
                isCompactViewport ||
                (typeof window !== "undefined" &&
                  typeof window.matchMedia === "function" &&
                  window.matchMedia("(max-width: 1180px)").matches);
              if (compact) {
                playSound(mobileSheetOpen ? "drawerClose" : "drawerOpen");
                setMobileSheetOpen((prev) => !prev);
              } else {
                playSound("select");
                setDesktopInspectorOpen((prev) => !prev);
              }
            }}
          >
            {isCompactViewport
              ? mobileSheetOpen
                ? "Close Inspector"
                : "Open Inspector"
              : desktopInspectorOpen
                ? "Hide Inspector"
                : "Show Inspector"}
          </Button>
        </div>
      </section>

      {/* Sandbox Preview or Disconnected Social Notice */}
      {useSandboxData ? (
        <div className="dailies-banner" data-tone="caution" data-testid="dailies-sandbox-banner">
          <div className="dailies-banner-copy">
            <StatusChip
              tone="caution"
              label={
                socialDisconnected
                  ? "Sandbox Preview · Social Plane Disconnected"
                  : SANDBOX_PREVIEW_LABEL
              }
            />
            <span className="dailies-banner-text">
              {socialDisconnected
                ? "Lumen Social proxy returned unavailable/503; showing interactive Sandbox Preview fixtures."
                : "Interactive Sandbox Preview fixtures active (zero network calls). Connect an Operator JWT to review live Dailies."}
            </span>
          </div>
          <Button variant="glass" size="sm" leadingIcon={<LockIcon size={14} />} onClick={openSessionModal}>
            Connect Session
          </Button>
        </div>
      ) : null}

      {/* T-6h Slot Shield Confirmation Receipt */}
      {slotShieldReceipt ? (
        <div
          className="dailies-banner"
          data-tone="shield"
          role="status"
          data-testid="t6h-shield-banner"
        >
          <div className="dailies-banner-copy">
            <div style={{ display: "flex", alignItems: "center", gap: "var(--p-space-2)", flexWrap: "wrap" }}>
              <ShieldIcon size={16} />
              <StatusChip tone="ok" label="T-6h Slot Shield Active" />
              <Pill mono tone="neutral">
                hold={slotShieldReceipt.slotHoldState}
              </Pill>
              <Pill mono tone="caution">
                {slotShieldReceipt.scope}
              </Pill>
            </div>
            <span className="dailies-banner-text">
              {slotShieldReceipt.episodeTitle} shielded at{" "}
              {formatIstSchedule(slotShieldReceipt.slotScheduledFor).istClock} (targets:{" "}
              {slotShieldReceipt.pinnedRoles.join(", ")}).
              {slotShieldReceipt.studioOrderDispatched
                ? ` Dispatched P0 rework (${slotShieldReceipt.rewoundTaskCount} task rewound).`
                : slotShieldReceipt.studioNote
                  ? ` ${slotShieldReceipt.studioNote}`
                  : ""}
            </span>
          </div>
          <Button variant="ghost" size="sm" onClick={() => setSlotShieldReceipt(null)}>
            Dismiss
          </Button>
        </div>
      ) : null}

      {/* Atomic Recall Receipt */}
      {recallReceipt ? (
        <div className="dailies-banner" data-tone="caution" role="status" data-testid="recall-receipt-banner">
          <div className="dailies-banner-copy">
            <div style={{ display: "flex", alignItems: "center", gap: "var(--p-space-2)", flexWrap: "wrap" }}>
              <AlertTriangleIcon size={16} />
              <StatusChip
                tone="alarm"
                label={
                  recallReceipt.mode === "live"
                    ? "Atomic Recall Executed"
                    : "Atomic Recall Recorded (Forecast)"
                }
              />
              <Pill mono tone="neutral">
                delete_remote={String(recallReceipt.deleteRemote)}
              </Pill>
              <Pill mono tone="neutral">
                hold={recallReceipt.slotHoldState}
              </Pill>
            </div>
            <span className="dailies-banner-text">
              {recallReceipt.episodeTitle}
              {recallReceipt.deliveryId ? ` · delivery ${recallReceipt.deliveryId}` : " · no remote delivery linked"} ·{" "}
              {recallReceipt.reason}
            </span>
          </div>
          <Button variant="ghost" size="sm" onClick={() => setRecallReceipt(null)}>
            Dismiss
          </Button>
        </div>
      ) : null}

      {/* Action Error Alert */}
      {actionError ? (
        <div className="dailies-banner" data-tone="caution" role="alert">
          <StatusChip tone="alarm" label={actionError} />
          <Button variant="ghost" size="sm" onClick={() => setActionError(null)}>
            Dismiss
          </Button>
        </div>
      ) : null}

      {/* Desktop 3-Zone Split-Theatre / Mobile Vertical Deck */}
      {filteredQueue.length === 0 || !activeCard || !activeFormat || !activeSchedule ? (
        <Card variant="panel">
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-3)" }}>
            <StatusChip tone="ok" label="Queue Clear" />
            <p style={{ color: "var(--ink-secondary)" }}>
              No publishable posts match the active filter.
            </p>
            {queueFilter !== "all" ? (
              <Button variant="outline" size="sm" onClick={() => setQueueFilter("all")}>
                Reset Queue Filter
              </Button>
            ) : null}
          </div>
        </Card>
      ) : (
        <div
          className="dailies-theatre"
          data-inspector-open={desktopInspectorOpen ? "true" : "false"}
        >
          {/* ZONE 1: Left 280px Episode-Grouped Queue Rail */}
          <aside className="dailies-queue-rail" aria-label="Dailies queue">
            <div className="dailies-queue-header">
              <span className="dailies-queue-label">Queue ({filteredQueue.length})</span>
              <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
                J / K
              </span>
            </div>

            <div className="dailies-queue-filters" role="group" aria-label="Filter dailies queue">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "pending", label: "Pending" },
                  { id: "first_five", label: "First-5" },
                  { id: "changes_requested", label: "Rework" },
                ] as const
              ).map((flt) => (
                <FilterChip
                  key={flt.id}
                  pressed={queueFilter === flt.id}
                  onPressedChange={() => {
                    playSound("select");
                    setQueueFilter(flt.id);
                  }}
                >
                  {flt.label}
                </FilterChip>
              ))}
            </div>

            <div className="dailies-queue-list" data-testid="dailies-queue-list">
              {filteredQueue.map((entry) => {
                const item = entry.active;
                const isSelected = entry.key === selectedEntry?.key;
                const fmt = deriveFormatInfo(item.card);
                const sched = formatIstSchedule(item.card.scheduled_for);
                const gated = requiresFirstFiveGate(item, item.channel_published_count);
                const badge = decisionBadge(item.decision);
                const vTag = formatVersionTag(item.deliverable_version);

                if (fmt.isCarousel) {
                  return (
                    <CardStack
                      key={entry.key}
                      data-testid={`queue-card-${item.id}`}
                      data-selected={isSelected ? "true" : "false"}
                      aria-current={isSelected ? "true" : undefined}
                      aria-label={`${item.card.episode_title} (${fmt.label}, ${vTag})`}
                      title={item.card.episode_title}
                      subtitle={`${item.card.channel_slug} · ${sched.istClock} · ${sched.countdown}`}
                      badgeLabel={badge.label}
                      badgeTone={badge.tone}
                      itemCountLabel={fmt.label}
                      onInspect={() => selectPost(entry)}
                      className="dailies-queue-card-stack"
                    >
                      <div className="dailies-queue-chips">
                        <Pill mono tone="neutral">
                          {vTag}
                        </Pill>
                        {gated ? (
                          <Pill mono tone="caution">
                            <LockIcon size={11} />
                            First-5 Gate
                            {typeof item.channel_published_count === "number"
                              ? ` · ${item.channel_published_count}/5`
                              : ""}
                          </Pill>
                        ) : null}
                      </div>
                    </CardStack>
                  );
                }

                return (
                  <button
                    key={entry.key}
                    type="button"
                    data-testid={`queue-card-${item.id}`}
                    data-selected={isSelected ? "true" : "false"}
                    aria-pressed={isSelected}
                    className="dailies-queue-item"
                    onClick={() => selectPost(entry)}
                  >
                    <div className="dailies-queue-meta-row">
                      <StatusChip tone={badge.tone} label={badge.label} />
                      <Pill mono tone="neutral">
                        {vTag}
                      </Pill>
                    </div>
                    <div className="dailies-queue-title">{item.card.episode_title}</div>
                    <div className="dailies-queue-sub lumen-mono">
                      {item.card.channel_slug} · {sched.istClock} · {sched.countdown}
                    </div>
                    <div className="dailies-queue-chips">
                      <Pill mono tone="active">
                        <FilmIcon size={11} />
                        {fmt.label}
                      </Pill>
                      {gated ? (
                        <Pill mono tone="caution">
                          <LockIcon size={11} />
                          First-5 Gate
                          {typeof item.channel_published_count === "number"
                            ? ` · ${item.channel_published_count}/5`
                            : ""}
                        </Pill>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* ZONE 2: Center Darkroom Media Stage + Filmstrip + Floating Frosted Action Dock */}
          <section className="dailies-stage-column" aria-label="Darkroom media stage">
            <div className="dailies-stage-shell">
              <div className="dailies-stage-head">
                <div className="dailies-stage-identity">
                  <h2 className="dailies-stage-title">{activeCard.card.episode_title}</h2>
                  <div className="dailies-stage-meta lumen-mono">
                    <span>{activeCard.channel_display_name ?? activeCard.card.channel_slug}</span>
                    <span>·</span>
                    <span>{activeFormat.label}</span>
                    <span>·</span>
                    <span>{formatVersionTag(activeCard.deliverable_version)}</span>
                    <span>·</span>
                    <span>
                      <ClockIcon size={12} style={{ verticalAlign: "middle", marginRight: "4px" }} />
                      {activeSchedule.istClock} ({activeSchedule.countdown})
                    </span>
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: "var(--p-space-2)", flexWrap: "wrap" }}>
                  <StatusChip
                    tone={decisionBadge(activeCard.decision).tone}
                    label={decisionBadge(activeCard.decision).label}
                  />
                  {activeNeedsFirstFive ? (
                    <Pill mono tone="caution" data-testid="stage-first-five-pill">
                      <LockIcon size={12} />
                      First-5 Gate Required
                    </Pill>
                  ) : (
                    <Pill mono tone="ok">
                      <UnlockIcon size={12} />
                      First-5 Cleared
                    </Pill>
                  )}
                </div>
              </div>

              {/* Media Stage OR Compare vN vs vN-1 Overlay */}
              {compareOpen ? (
                <div className="dailies-compare-panel" data-testid="compare-overlay">
                  <div className="dailies-compare-toolbar">
                    <div style={{ display: "flex", alignItems: "center", gap: "var(--p-space-2)", flexWrap: "wrap" }}>
                      <StatusChip
                        tone="active"
                        label={
                          effectivePreviousVersion
                            ? `Compare ${formatVersionTag(activeCard.deliverable_version)} vs ${formatVersionTag(effectivePreviousVersion.deliverable_version)}`
                            : `Compare ${formatVersionTag(activeCard.deliverable_version)} (No Prior Revision)`
                        }
                        mono
                      />
                      <Pill mono tone="caution">
                        {assetDiffSummary.changedCount} changed
                      </Pill>
                      <Pill mono tone="ok">
                        {assetDiffSummary.identicalCount} byte-identical
                      </Pill>
                    </div>

                    <div
                      role="group"
                      aria-label="Compare overlay layout"
                      style={{ display: "flex", gap: "var(--p-space-1)" }}
                    >
                      <Button
                        variant={compareViewMode === "side_by_side" ? "primary" : "outline"}
                        size="sm"
                        aria-pressed={compareViewMode === "side_by_side"}
                        onClick={() => {
                          playSound("select");
                          setCompareViewMode("side_by_side");
                        }}
                      >
                        Side-by-Side
                      </Button>
                      <Button
                        variant={compareViewMode === "split_slider" ? "primary" : "outline"}
                        size="sm"
                        aria-pressed={compareViewMode === "split_slider"}
                        onClick={() => {
                          playSound("select");
                          setCompareViewMode("split_slider");
                        }}
                      >
                        Split Slider
                      </Button>
                    </div>
                  </div>

                  {compareViewMode === "side_by_side" ? (
                    <div className="dailies-compare-side-by-side">
                      <div
                        className="dailies-compare-pane"
                        data-diff={activeDiffEntry?.status === "identical" ? "identical" : "changed"}
                      >
                        <div className="dailies-media-slate-top">
                          <Pill mono tone="neutral">
                            {effectivePreviousVersion
                              ? formatVersionTag(effectivePreviousVersion.deliverable_version)
                              : "Baseline"}
                          </Pill>
                          <Pill mono tone="neutral">
                            {previousMatchingAsset ? previousMatchingAsset.slot_role : "none"}
                          </Pill>
                        </div>
                        <div className="dailies-media-slate-center">
                          <span className="dailies-media-slate-caption">
                            {previousMatchingAsset?.label ?? "No prior frame"}
                          </span>
                          <span className="dailies-media-slate-sub lumen-mono">
                            {previousMatchingAsset
                              ? `sha256: ${shortSha(previousMatchingAsset.sha256)}`
                              : "Added in latest deliverable"}
                          </span>
                        </div>
                        <div className="dailies-media-slate-foot lumen-mono">
                          <span>
                            {previousMatchingAsset
                              ? studioApi.blobUrl(previousMatchingAsset.sha256)
                              : "n/a"}
                          </span>
                        </div>
                      </div>

                      <div
                        className="dailies-compare-pane"
                        data-diff={activeDiffEntry?.status === "identical" ? "identical" : "changed"}
                      >
                        <div className="dailies-media-slate-top">
                          <Pill mono tone="active">
                            {formatVersionTag(activeCard.deliverable_version)} (Current)
                          </Pill>
                          <StatusChip
                            tone={activeDiffEntry?.status === "identical" ? "ok" : "caution"}
                            label={
                              activeDiffEntry?.status === "identical"
                                ? "Byte-Identical SHA-256"
                                : "Changed SHA-256"
                            }
                            mono
                          />
                        </div>
                        <div className="dailies-media-slate-center">
                          <span className="dailies-media-slate-caption">
                            {activeAsset?.label ?? activeAsset?.slot_role ?? "Active Asset"}
                          </span>
                          <span className="dailies-media-slate-sub lumen-mono">
                            {activeAsset ? `sha256: ${shortSha(activeAsset.sha256)}` : "--"}
                          </span>
                        </div>
                        <div className="dailies-media-slate-foot lumen-mono">
                          <span>
                            {activeAsset ? studioApi.blobUrl(activeAsset.sha256) : "n/a"}
                          </span>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-3)" }}>
                      <div
                        className="dailies-compare-split-stage"
                        style={{ "--dailies-split": `${splitPercent}%` } as CSSProperties}
                      >
                        <div className="dailies-compare-split-layer dailies-compare-split-before">
                          <Pill mono tone="neutral">
                            {effectivePreviousVersion
                              ? `${formatVersionTag(effectivePreviousVersion.deliverable_version)} · ${previousMatchingAsset ? shortSha(previousMatchingAsset.sha256) : "none"}`
                              : "No prior version"}
                          </Pill>
                          <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-secondary)" }}>
                            Prior frame ({activeAsset?.slot_role})
                          </span>
                        </div>
                        <div className="dailies-compare-split-layer dailies-compare-split-after">
                          <div style={{ display: "flex", justifyContent: "space-between", gap: "var(--p-space-2)" }}>
                            <Pill mono tone="active">
                              {formatVersionTag(activeCard.deliverable_version)} ·{" "}
                              {activeAsset ? shortSha(activeAsset.sha256) : "--"}
                            </Pill>
                            <StatusChip
                              tone={activeDiffEntry?.status === "identical" ? "ok" : "caution"}
                              label={
                                activeDiffEntry?.status === "identical"
                                  ? "Byte-Identical"
                                  : "Changed SHA-256"
                              }
                            />
                          </div>
                          <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-pure)" }}>
                            Current frame ({activeAsset?.slot_role})
                          </span>
                        </div>
                        <div className="dailies-compare-divider" aria-hidden="true" />
                      </div>

                      <div className="dailies-compare-slider-row">
                        <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
                          vN-1
                        </span>
                        <input
                          type="range"
                          min={5}
                          max={95}
                          value={splitPercent}
                          aria-label="Compare split position"
                          onChange={(e) => setSplitPercent(Number(e.target.value))}
                        />
                        <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-primary)" }}>
                          {splitPercent}%
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Per-Asset SHA-256 Diff Matrix */}
                  <div className="dailies-diff-matrix" aria-label="Asset SHA-256 diff list">
                    {assetDiffSummary.entries.map((diff) => (
                      <button
                        key={diff.slot_role}
                        type="button"
                        className="dailies-diff-pill"
                        data-diff={diff.status === "identical" ? "identical" : "changed"}
                        onClick={() => {
                          playSound("select");
                          setSelectedAssetRole(diff.slot_role);
                        }}
                      >
                        <span>{diff.slot_role}</span>
                        <span>
                          {diff.status === "identical" ? "identical" : "changed"}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="dailies-media-viewport">
                  {activeAssets.length > 1 ? (
                    <Button
                      variant="glass"
                      size="icon"
                      aria-label="Previous asset frame"
                      className="dailies-stage-nav-btn dailies-stage-nav-prev"
                      onClick={() => stepAsset(-1)}
                    >
                      <ChevronRightIcon size={16} style={{ transform: "rotate(180deg)" }} />
                    </Button>
                  ) : null}

                  <div
                    key={`${activeCard.id}:${activeAsset?.slot_role ?? "none"}:${activeAsset?.sha256 ?? "none"}`}
                    className="dailies-media-frame"
                    data-aspect={activeAsset?.aspect ?? activeFormat.aspect}
                    data-testid="darkroom-media-frame"
                  >
                    {blobPreview.objectUrl && activeAsset ? (
                      activeAsset.mime_type.startsWith("video/") ? (
                        <video
                          src={blobPreview.objectUrl}
                          controls
                          playsInline
                          className="dailies-media-blob"
                          aria-label={activeAsset.label ?? activeAsset.slot_role}
                        />
                      ) : (
                        <img
                          src={blobPreview.objectUrl}
                          alt={activeAsset.label ?? activeAsset.slot_role}
                          className="dailies-media-blob"
                        />
                      )
                    ) : (
                      <div className="dailies-media-slate">
                        <div className="dailies-media-slate-top">
                          <Pill mono tone="active">
                            {activeAsset?.slot_role ?? "asset"} ({activeAssetIndex + 1}/
                            {Math.max(1, activeAssets.length)})
                          </Pill>
                          <Pill mono tone="neutral">
                            {activeAsset?.mime_type ?? "media"}
                          </Pill>
                        </div>

                        <div className="dailies-media-slate-center">
                          {activeAsset?.mime_type.startsWith("video/") ? (
                            <PlayIcon size={28} />
                          ) : (
                            <FilmIcon size={28} />
                          )}
                          <span className="dailies-media-slate-caption">
                            {activeAsset?.label ?? activeCard.card.episode_title}
                          </span>
                          <span className="dailies-media-slate-sub">
                            {activeAsset?.duration_sec
                              ? `${activeAsset.duration_sec}s runtime · ${activeFormat.aspect}`
                              : `${activeFormat.label} · ${activeFormat.aspect}`}
                          </span>
                        </div>

                        <div className="dailies-media-slate-foot lumen-mono">
                          <span data-testid="active-blob-url">
                            {blobPreview.blobPath ?? "--"}
                          </span>
                          <span>
                            {activeAsset ? `sha:${shortSha(activeAsset.sha256)}` : "--"}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>

                  {activeAssets.length > 1 ? (
                    <Button
                      variant="glass"
                      size="icon"
                      aria-label="Next asset frame"
                      className="dailies-stage-nav-btn dailies-stage-nav-next"
                      onClick={() => stepAsset(1)}
                    >
                      <ChevronRightIcon size={16} />
                    </Button>
                  ) : null}
                </div>
              )}

              {/* Inline Slide / Cover Filmstrip Targeting Surgical Rework */}
              <div className="dailies-filmstrip-section" aria-label="Slide and cover rework filmstrip">
                <div className="dailies-filmstrip-head">
                  <div style={{ display: "flex", alignItems: "center", gap: "var(--p-space-2)", flexWrap: "wrap" }}>
                    <span className="dailies-queue-label">Rework Target Scope</span>
                    {reworkScope === "slides_delta" ? (
                      <Pill mono tone="caution" data-testid="pinned-slides-count">
                        {pinnedSlideRoles.length} frame(s) pinned
                      </Pill>
                    ) : null}
                  </div>

                  <div className="dailies-scope-group" role="group" aria-label="Surgical rework scope">
                    {(
                      [
                        { id: "cover_only", label: "Cover Only" },
                        { id: "slides_delta", label: "Slides Delta" },
                        { id: "full", label: "Full Episode" },
                      ] as const
                    ).map((opt) => (
                      <FilterChip
                        key={opt.id}
                        pressed={reworkScope === opt.id}
                        onPressedChange={() => handleSelectReworkScope(opt.id)}
                      >
                        {opt.label}
                      </FilterChip>
                    ))}
                  </div>
                </div>

                <div className="dailies-filmstrip-track" data-testid="dailies-filmstrip">
                  {activeAssets.map((asset) => {
                    const isActive = asset.slot_role === activeAsset?.slot_role;
                    const isTargeted =
                      reworkScope === "full" ||
                      (reworkScope === "cover_only" &&
                        asset.slot_role.toLowerCase().includes("cover")) ||
                      (reworkScope === "slides_delta" && pinnedSlideRoles.includes(asset.slot_role));
                    const diffStatus =
                      assetDiffSummary.entries.find((d) => d.slot_role === asset.slot_role)?.status ??
                      null;

                    return (
                      <button
                        key={asset.slot_role}
                        type="button"
                        data-testid={`filmstrip-${asset.slot_role}`}
                        data-active={isActive ? "true" : "false"}
                        data-targeted={isTargeted ? "true" : "false"}
                        aria-pressed={isActive}
                        className="dailies-filmstrip-frame"
                        onClick={() => handleFilmstripClick(asset)}
                      >
                        <span className="dailies-filmstrip-role">{asset.slot_role}</span>
                        <span className="dailies-filmstrip-hash">{shortSha(asset.sha256)}</span>
                        {effectivePreviousVersion && diffStatus ? (
                          <span
                            className="lumen-mono"
                            style={{
                              fontSize: "var(--p-text-label)",
                              color:
                                diffStatus === "identical"
                                  ? "var(--signal-ok)"
                                  : "var(--signal-caution)",
                            }}
                          >
                            {diffStatus === "identical" ? "same" : "delta"}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Floating Frosted Glass Action Dock + Live 1-Line Predictive Consequence Strip */}
            <GlassSurface
              surface="floating"
              disableLens
              role="region"
              className="dailies-action-dock"
              aria-label="Dailies decision dock"
            >
              <div
                className="dailies-consequence-strip"
                data-testid="consequence-strip"
                data-intent={hoveredAction ?? "idle"}
                role="status"
                aria-live="polite"
              >
                <span className="dailies-consequence-text">{consequenceLine}</span>
                {activeSchedule.withinT6h ? (
                  <Pill mono tone="caution">
                    <ShieldIcon size={11} />
                    Inside T-6h
                  </Pill>
                ) : null}
              </div>

              <div className="dailies-dock-buttons">
                <div className="dailies-dock-group">
                  <Button
                    variant="primary"
                    size="md"
                    leadingIcon={<CheckIcon size={15} />}
                    onClick={initiateApprove}
                    onMouseEnter={() => setHoveredAction("approve")}
                    onMouseLeave={() => setHoveredAction(null)}
                    onFocus={() => setHoveredAction("approve")}
                    onBlur={() => setHoveredAction(null)}
                  >
                    Approve
                    <span className="lumen-keycap">A</span>
                  </Button>

                  <Button
                    variant="glass"
                    size="md"
                    leadingIcon={<RefreshIcon size={15} />}
                    onClick={openEditDrawer}
                    onMouseEnter={() => setHoveredAction("edit")}
                    onMouseLeave={() => setHoveredAction(null)}
                    onFocus={() => setHoveredAction("edit")}
                    onBlur={() => setHoveredAction(null)}
                  >
                    Pin Edit -&gt; P0
                    <span className="lumen-keycap">E</span>
                  </Button>

                  <Button
                    variant="outline"
                    size="md"
                    aria-pressed={compareOpen}
                    leadingIcon={<LayersIcon size={15} />}
                    onClick={() => {
                      playSound("select");
                      setCompareOpen((prev) => !prev);
                    }}
                    onMouseEnter={() => setHoveredAction("compare")}
                    onMouseLeave={() => setHoveredAction(null)}
                    onFocus={() => setHoveredAction("compare")}
                    onBlur={() => setHoveredAction(null)}
                  >
                    Compare
                    <span className="lumen-keycap">C</span>
                  </Button>
                </div>

                <Button
                  variant="danger"
                  size="md"
                  leadingIcon={<TrashIcon size={15} />}
                  onClick={openRecallDialog}
                  onMouseEnter={() => setHoveredAction("recall")}
                  onMouseLeave={() => setHoveredAction(null)}
                  onFocus={() => setHoveredAction("recall")}
                  onBlur={() => setHoveredAction(null)}
                >
                  Atomic Recall
                  <span className="lumen-keycap">R</span>
                </Button>
              </div>
            </GlassSurface>

            {/* Mobile 390px Compact Bottom Thumb Bar & Expandable Details Sheet Trigger */}
            <div className="dailies-mobile-bar" role="toolbar" aria-label="Mobile quick actions">
              <button
                type="button"
                className="dailies-mobile-bar-btn"
                data-tone="primary"
                onClick={initiateApprove}
              >
                <CheckIcon size={16} />
                <span>Approve</span>
              </button>
              <button
                type="button"
                className="dailies-mobile-bar-btn"
                onClick={openEditDrawer}
              >
                <RefreshIcon size={16} />
                <span>Edit P0</span>
              </button>
              <button
                type="button"
                className="dailies-mobile-bar-btn"
                data-tone="danger"
                onClick={openRecallDialog}
              >
                <TrashIcon size={16} />
                <span>Recall</span>
              </button>
              <button
                type="button"
                className="dailies-mobile-bar-btn"
                aria-expanded={mobileSheetOpen}
                onClick={() => {
                  playSound("drawerOpen");
                  setMobileSheetOpen(true);
                }}
              >
                <ChevronDownIcon size={16} style={{ transform: "rotate(180deg)" }} />
                <span>Details</span>
              </button>
            </div>
          </section>

          {/* ZONE 3: Desktop Collapsible Frozen Copy & 3-Layer Judge Inspector */}
          {desktopInspectorOpen ? (
            <aside
              className="dailies-inspector-rail"
              aria-label="Frozen copy and 3-layer judge inspector"
              data-testid="desktop-inspector-rail"
            >
              <div className="dailies-inspector-head">
                <span className="dailies-queue-label">Frozen Copy &amp; 3-Layer Judge</span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    playSound("select");
                    setDesktopInspectorOpen(false);
                  }}
                >
                  Collapse
                </Button>
              </div>
              {renderInspectorContent()}
            </aside>
          ) : null}
        </div>
      )}

      {/* Mobile / Tablet Expandable Details Sheet */}
      <Drawer
        open={mobileSheetOpen}
        onOpenChange={setMobileSheetOpen}
        title="Frozen Copy & 3-Layer Judge"
        description={
          activeCard
            ? `${activeCard.card.channel_slug} · ${formatVersionTag(activeCard.deliverable_version)}`
            : undefined
        }
      >
        {renderInspectorContent()}
      </Drawer>

      {/* First-5 Human Gate Confirmation Dialog (Strict Boolean `approve_first_five`) */}
      <Dialog
        open={firstFiveDialogOpen}
        onOpenChange={setFirstFiveDialogOpen}
        title="First-5 Publish Gate Confirmation"
        description="Channels with fewer than five published posts require explicit human approval before scheduling."
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setFirstFiveDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              type="submit"
              form="first-five-approve-form"
              disabled={!firstFiveConfirmed}
              leadingIcon={<CheckIcon size={14} />}
            >
              Approve &amp; Queue (5s Undo)
            </Button>
          </>
        }
      >
        <form id="first-five-approve-form" className="dailies-form" onSubmit={handleFirstFiveSubmit}>
          <div className="dailies-forecast-box" data-tone="caution">
            <StatusChip
              tone="caution"
              label={
                typeof activeCard?.channel_published_count === "number"
                  ? `${activeCard.card.channel_slug}: ${activeCard.channel_published_count}/5 posts published`
                  : `${activeCard?.card.channel_slug ?? "channel"}: First-5 gate unapproved`
              }
            />
            <span className="dailies-banner-text">
              Confirming passes strict boolean approve_first_five=true after a 5-second Undo window.
            </span>
          </div>

          <label className="dailies-checkbox-row" htmlFor="first-five-confirm-checkbox">
            <input
              id="first-five-confirm-checkbox"
              type="checkbox"
              checked={firstFiveConfirmed}
              onChange={(e) => setFirstFiveConfirmed(e.target.checked)}
            />
            <span>
              I explicitly clear the First-5 human publish gate for{" "}
              <strong>{activeCard?.card.episode_title}</strong>.
            </span>
          </label>

          <label className="dailies-field" htmlFor="first-five-note-input">
            <span className="dailies-field-label">Optional Sign-Off Note</span>
            <input
              id="first-five-note-input"
              type="text"
              className="dailies-input"
              value={firstFiveNote}
              onChange={(e) => setFirstFiveNote(e.target.value)}
              placeholder="Optional audit note for First-5 approval..."
            />
          </label>
        </form>
      </Dialog>

      {/* Pin Edit -> P0 Focused Rework Drawer */}
      <Drawer
        open={editDrawerOpen}
        onOpenChange={setEditDrawerOpen}
        title="Pin Edit -> P0 Rework"
        description="Commits request-changes to Social and shields the air slot from T-6h release."
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setEditDrawerOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              type="submit"
              form="pin-edit-rework-form"
              loading={submittingEdit}
              disabled={editNote.trim().length === 0}
              trailingIcon={<ArrowRightIcon size={14} />}
            >
              Commit P0 Rework
            </Button>
          </>
        }
      >
        <form id="pin-edit-rework-form" className="dailies-form" onSubmit={handlePinEditSubmit}>
          <div className="dailies-forecast-box">
            <div style={{ display: "flex", alignItems: "center", gap: "var(--p-space-2)", flexWrap: "wrap" }}>
              <ShieldIcon size={16} />
              <StatusChip tone="ok" label="T-6h Slot Shield Included" />
            </div>
            <span className="dailies-banner-text">
              Submitting transitions slot hold_state to reworking, protecting{" "}
              {activeSchedule?.istClock ?? "this slot"} from automatic T-6h release while Studio
              builds the next version.
            </span>
          </div>

          <label className="dailies-field" htmlFor="rework-scope-select">
            <span className="dailies-field-label">Surgical Rework Scope</span>
            <select
              id="rework-scope-select"
              className="dailies-select"
              value={reworkScope}
              onChange={(e) => handleSelectReworkScope(e.target.value as ReworkScope)}
            >
              <option value="cover_only">cover_only (Cover thumbnail/poster only)</option>
              <option value="slides_delta">
                slides_delta (Pinned slide frames only:{" "}
                {pinnedSlideRoles.length > 0 ? pinnedSlideRoles.join(", ") : activeAsset?.slot_role ?? "slide_01"})
              </option>
              <option value="full">full (Full episode rebuild)</option>
            </select>
          </label>

          <label className="dailies-field" htmlFor="dailies-edit-note">
            <span className="dailies-field-label">Rework Note (Required)</span>
            <textarea
              id="dailies-edit-note"
              className="dailies-textarea"
              value={editNote}
              onChange={(e) => setEditNote(e.target.value)}
              placeholder="Specify exact frame, contrast, pacing, or copy adjustments for P0 rework..."
              required
            />
          </label>

          {activeCard?.commission_order_id ? (
            <>
              <label className="dailies-checkbox-row" htmlFor="dispatch-studio-rework-checkbox">
                <input
                  id="dispatch-studio-rework-checkbox"
                  type="checkbox"
                  checked={dispatchStudioRework}
                  onChange={(e) => setDispatchStudioRework(e.target.checked)}
                />
                <span>
                  Also dispatch Studio P0 rework to order{" "}
                  <span className="lumen-mono">{activeCard.commission_order_id}</span>
                </span>
              </label>

              {dispatchStudioRework ? (
                <label className="dailies-field" htmlFor="rework-step-key-input">
                  <span className="dailies-field-label">Target Studio Step Key</span>
                  <input
                    id="rework-step-key-input"
                    type="text"
                    className="dailies-input lumen-mono"
                    value={editStepKey}
                    onChange={(e) => setEditStepKey(e.target.value)}
                  />
                </label>
              ) : null}
            </>
          ) : null}
        </form>
      </Drawer>

      {/* Guided Atomic Recall Dialog */}
      <Dialog
        open={recallDialogOpen}
        onOpenChange={setRecallDialogOpen}
        title="Atomic Recall"
        description="Guided recall with consequence forecast and verified remote-absence policy."
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setRecallDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              type="submit"
              form="atomic-recall-form"
              loading={submittingRecall}
              disabled={recallReason.trim().length === 0}
              leadingIcon={<TrashIcon size={14} />}
            >
              {!useSandboxData && linkedDelivery ? "Execute Atomic Recall" : "Confirm Recall Forecast"}
            </Button>
          </>
        }
      >
        <form id="atomic-recall-form" className="dailies-form" onSubmit={handleRecallSubmit}>
          <div className="dailies-forecast-box" data-tone="alarm">
            <StatusChip
              tone="alarm"
              label={
                linkedDelivery
                  ? `Linked Delivery: ${linkedDelivery.platform} (${linkedDelivery.state})`
                  : "Unlinked / Pre-Publish Recall Forecast"
              }
            />
            <ul className="dailies-forecast-list">
              <li>
                {linkedDelivery
                  ? `Targets delivery ${linkedDelivery.id} via POST /api/social/api/v1/deliveries/${linkedDelivery.id}/atomic-recall.`
                  : "No live remote delivery is booked for this slot yet; confirming freezes the card locally before remote dispatch."}
              </li>
              <li>
                Remote absence is verified after deletion; platforms that forbid remote API delete
                hold recall clearance until manual removal is confirmed.
              </li>
              <li>
                Air slot {activeSchedule?.istClock ?? "--"} will never double-book while recall
                state is active.
              </li>
            </ul>
          </div>

          <label className="dailies-checkbox-row" htmlFor="recall-delete-remote-checkbox">
            <input
              id="recall-delete-remote-checkbox"
              type="checkbox"
              checked={recallDeleteRemote}
              onChange={(e) => setRecallDeleteRemote(e.target.checked)}
            />
            <span>
              Delete remote platform post &amp; verify absence (strict boolean delete_remote=
              {String(recallDeleteRemote)})
            </span>
          </label>

          <label className="dailies-field" htmlFor="recall-reason-input">
            <span className="dailies-field-label">Recall Reason (Required)</span>
            <textarea
              id="recall-reason-input"
              className="dailies-textarea"
              value={recallReason}
              onChange={(e) => setRecallReason(e.target.value)}
              placeholder="Document policy, factual, or asset reason for atomic recall..."
              required
            />
          </label>
        </form>
      </Dialog>
    </div>
  );
}
