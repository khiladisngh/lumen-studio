import {
  AlertTriangleIcon,
  ArrowRightIcon,
  Button,
  CheckIcon,
  ClockIcon,
  HoldToConfirmButton,
  LockIcon,
  Meter,
  Pill,
  RefreshIcon,
  ServerIcon,
  ShieldIcon,
  StatusChip,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  UnlockIcon,
  playSound,
  type SignalTone,
} from "@lumen/design-system";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";

import { SANDBOX_PREVIEW_LABEL, useAuth } from "../api/auth";
import { queryKeys, studioApi } from "../api/client";
import type {
  AgentRouteReport,
  CostsSummaryResponse,
  FarmStatusResponse,
  OrderSummary,
  OrderTraceResponse,
  ResourceGateSummary,
  TaskTraceRow,
  WorkerStatus,
  WorkerSummary,
} from "../api/types";
import "./farm.css";

interface GateLaneEntry {
  capability: string;
  paused: boolean;
  paused_until: string | null;
  reason: string;
  updated_by: string;
  updated_at: string | null;
}

interface ActionReceipt {
  tone: "ok" | "caution" | "alarm";
  title: string;
  detail: string;
}

const CANONICAL_GATE_LANES = ["global:pipeline", "flow:engine", "model:mode_a"] as const;

// ---------------------------------------------------------------------------------------------
// Pure Helpers (IST Formatting, Worker Lamps, Gate Merging, Billing Mode Labels)

export function formatIstTimestamp(isoTimestamp: string | null | undefined): string {
  if (!isoTimestamp) return "--";
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) return isoTimestamp;
  return `${new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(parsed)} IST`;
}

export function formatHeartbeatAgeIst(
  isoTimestamp: string,
  now: Date = new Date(),
): { istClock: string; ageLabel: string } {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) {
    return { istClock: "IST unknown", ageLabel: "unknown" };
  }
  const istClock = formatIstTimestamp(isoTimestamp);
  const diffSec = Math.max(0, Math.round((now.getTime() - parsed.getTime()) / 1000));
  if (diffSec < 60) {
    return { istClock, ageLabel: `${diffSec}s ago` };
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return { istClock, ageLabel: `${diffMin}m ago` };
  }
  const diffHr = Math.floor(diffMin / 60);
  return { istClock, ageLabel: `${diffHr}h ${diffMin % 60}m ago` };
}

export function formatGateCountdownIst(
  pausedUntil: string | null,
  now: Date = new Date(),
): string {
  if (!pausedUntil) return "Manual hold (until resumed)";
  const parsed = new Date(pausedUntil);
  if (Number.isNaN(parsed.getTime())) return pausedUntil;
  const diffMs = parsed.getTime() - now.getTime();
  const istClock = formatIstTimestamp(pausedUntil);
  if (diffMs <= 0) {
    return `${istClock} (expired)`;
  }
  const totalMin = Math.max(1, Math.round(diffMs / 60_000));
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return hrs > 0 ? `${istClock} · T-${hrs}h ${mins}m` : `${istClock} · T-${mins}m`;
}

export function isGateCurrentlyPaused(
  gate: ResourceGateSummary,
  now: Date = new Date(),
): boolean {
  if (!gate.paused_until) return true;
  const untilMs = Date.parse(gate.paused_until);
  return Number.isNaN(untilMs) || untilMs > now.getTime();
}

export function buildGateLanes(
  activeGates: readonly ResourceGateSummary[],
  now: Date = new Date(),
): GateLaneEntry[] {
  const byCap = new Map<string, ResourceGateSummary>();
  for (const gate of activeGates) {
    byCap.set(gate.capability, gate);
  }

  const orderedCaps = Array.from(
    new Set<string>([...CANONICAL_GATE_LANES, ...activeGates.map((g) => g.capability)]),
  );

  return orderedCaps.map((capability) => {
    const live = byCap.get(capability);
    if (live && isGateCurrentlyPaused(live, now)) {
      return {
        capability,
        paused: true,
        paused_until: live.paused_until,
        reason: live.reason || "Operator pause",
        updated_by: live.updated_by,
        updated_at: live.updated_at,
      };
    }
    return {
      capability,
      paused: false,
      paused_until: null,
      reason: "Nominal dispatch open",
      updated_by: live?.updated_by ?? "system",
      updated_at: live?.updated_at ?? null,
    };
  });
}

function workerLampMeta(status: WorkerStatus): { label: string; tone: SignalTone } {
  switch (status) {
    case "awake":
      return { label: "AWAKE", tone: "ok" };
    case "nimby_locked":
      return { label: "NIMBY_LOCKED", tone: "caution" };
    case "draining":
      return { label: "DRAINING", tone: "active" };
    case "offline":
      return { label: "OFFLINE", tone: "alarm" };
    default:
      return { label: "ASLEEP", tone: "neutral" };
  }
}

function taskStatusMeta(status: string): { label: string; tone: SignalTone } {
  switch (status) {
    case "succeeded":
      return { label: "SUCCEEDED", tone: "ok" };
    case "running":
      return { label: "RUNNING", tone: "active" };
    case "failed":
      return { label: "FAILED", tone: "alarm" };
    case "waiting_for_capability":
      return { label: "WAITING CAP", tone: "caution" };
    default:
      return { label: status.toUpperCase(), tone: "neutral" };
  }
}

function routeStatusMeta(status: AgentRouteReport["status"]): { label: string; tone: SignalTone } {
  switch (status) {
    case "ready":
      return { label: "READY", tone: "ok" };
    case "paused":
      return { label: "PAUSED", tone: "caution" };
    default:
      return { label: "BILLING BOUNDARY BLOCKED", tone: "alarm" };
  }
}

function formatBillingModeLabel(mode: string): string {
  const lower = mode.toLowerCase();
  if (lower.includes("mode_a") || lower === "a" || lower === "cash_api") {
    return "Mode A API";
  }
  if (lower.includes("mode_b") || lower === "b" || lower === "subscription_cli") {
    return "Mode B CLI";
  }
  if (lower.includes("flow_credit")) {
    return "Flow Credit";
  }
  return mode;
}

// ---------------------------------------------------------------------------------------------
// Sandbox Preview Fixtures (100% Pure, Zero Restricted Attribution Terms)

interface SandboxFarmBundle {
  farm: FarmStatusResponse;
  orders: OrderSummary[];
  traces: Record<string, OrderTraceResponse>;
  routes: AgentRouteReport[];
  costs: CostsSummaryResponse;
}

export function createSandboxFarmBundle(referenceNow: Date = new Date()): SandboxFarmBundle {
  const isoOffsetMin = (mins: number) =>
    new Date(referenceNow.getTime() + mins * 60_000).toISOString();

  const workers: WorkerSummary[] = [
    {
      id: "wk-andromeda-3070",
      name: "andromeda-rtx3070",
      status: "nimby_locked",
      lazy_target_status: "nimby_locked",
      os_platform: "windows",
      capabilities: ["gpu:rtx3070", "blender:5.2", "ffmpeg", "flow:engine"],
      slots_total: { gpu: 1, cpu: 4, agy: 2 },
      slots_used: { gpu: 0, cpu: 1, agy: 0 },
      last_heartbeat_at: isoOffsetMin(-0.3),
    },
    {
      id: "wk-pinwheel-ctrl",
      name: "pinwheel-control",
      status: "awake",
      lazy_target_status: "awake",
      os_platform: "linux",
      capabilities: ["cpu:x64", "ffmpeg", "agy:cli", "l1:gate"],
      slots_total: { gpu: 0, cpu: 6, agy: 4 },
      slots_used: { gpu: 0, cpu: 3, agy: 2 },
      last_heartbeat_at: isoOffsetMin(-0.15),
    },
    {
      id: "wk-render-02",
      name: "render-blade-02",
      status: "offline",
      lazy_target_status: "asleep",
      os_platform: "linux",
      capabilities: ["gpu:render", "blender:5.2"],
      slots_total: { gpu: 2, cpu: 8, agy: 0 },
      slots_used: { gpu: 0, cpu: 0, agy: 0 },
      last_heartbeat_at: isoOffsetMin(-47),
    },
  ];

  const resource_gates: ResourceGateSummary[] = [
    {
      capability: "flow:engine",
      paused_until: isoOffsetMin(110),
      reason: "Upstream session cooldown (FaultDomain.INFRA)",
      updated_by: "gishant",
      updated_at: isoOffsetMin(-10),
    },
  ];

  const orders: OrderSummary[] = [
    {
      id: "ord-ps-0014",
      idempotency_key: "commission:pointstat-ep14",
      client_id: "lumen-social",
      external_ref: "pointstat-ep14",
      priority: 1,
      deadline_at: isoOffsetMin(240),
      status: "running",
      active_deliverable_id: null,
      spend_approved_by_actor: null,
      budget_cap_json: { max_usd: "0.00", requires_paid_spend: false },
      created_at: isoOffsetMin(-55),
    },
    {
      id: "ord-dr-0052",
      idempotency_key: "commission:della-w52-hero",
      client_id: "lumen-social",
      external_ref: "della-w52-hero",
      priority: 0,
      deadline_at: isoOffsetMin(520),
      status: "waiting_spend_approval",
      active_deliverable_id: null,
      spend_approved_by_actor: null,
      budget_cap_json: { max_usd: "1.50", requires_paid_spend: true },
      created_at: isoOffsetMin(-22),
    },
  ];

  const traces: Record<string, OrderTraceResponse> = {
    "ord-ps-0014": {
      order: {
        ...orders[0]!,
        spend_approved_by_human_at: null,
        recipe_snapshot_json: { studio_slug: "pointstat-shorts", rev_num: 3 },
        context_snapshot_json: { channel_slug: "pointstat" },
        webhook_url: "http://lumen-social:8799/api/v1/commissions/webhooks",
      },
      jobs: [
        {
          id: "job-ps-14",
          order_id: "ord-ps-0014",
          job_kind: "production_dag",
          priority: 1,
          status: "running",
          deadline_at: isoOffsetMin(240),
          correlation_id: "corr-ps-0014",
          created_at: isoOffsetMin(-55),
        },
      ],
      tasks: [
        {
          id: "tsk-ps-1",
          job_id: "job-ps-14",
          step_key: "script_lock",
          stage_key: "writing",
          studio_rev_id: "rev-ps-3",
          task_type: "agent:script",
          status: "succeeded",
          priority: 1,
          required_capabilities: ["agy:cli"],
          slot_cost: { agy: 1 },
          available_at: isoOffsetMin(-55),
          lease_owner: "pinwheel-control",
          lease_epoch: 1,
          lease_expires_at: null,
          preempt_requested_at: null,
          attempt: 1,
          max_attempts: 3,
          fault_domain: "none",
          input_refs: {},
          output_refs: {},
          operations_log: [],
          idempotency_key: "tsk:ps14:script",
          created_at: isoOffsetMin(-55),
        },
        {
          id: "tsk-ps-2",
          job_id: "job-ps-14",
          step_key: "blender_plate",
          stage_key: "render_3d",
          studio_rev_id: "rev-ps-3",
          task_type: "vfx:blender",
          status: "running",
          priority: 1,
          required_capabilities: ["gpu:rtx3070", "blender:5.2"],
          slot_cost: { gpu: 1, cpu: 2 },
          available_at: isoOffsetMin(-32),
          lease_owner: "pinwheel-control",
          lease_epoch: 2,
          lease_expires_at: isoOffsetMin(1),
          preempt_requested_at: null,
          attempt: 1,
          max_attempts: 3,
          fault_domain: "none",
          input_refs: {},
          output_refs: {},
          operations_log: [],
          idempotency_key: "tsk:ps14:blender",
          created_at: isoOffsetMin(-32),
        },
        {
          id: "tsk-ps-3",
          job_id: "job-ps-14",
          step_key: "audio_master",
          stage_key: "audio_post",
          studio_rev_id: "rev-ps-3",
          task_type: "audio:loudnorm",
          status: "queued",
          priority: 1,
          required_capabilities: ["ffmpeg"],
          slot_cost: { cpu: 1 },
          available_at: isoOffsetMin(-30),
          lease_owner: null,
          lease_epoch: 0,
          lease_expires_at: null,
          preempt_requested_at: null,
          attempt: 0,
          max_attempts: 3,
          fault_domain: "none",
          input_refs: {},
          output_refs: {},
          operations_log: [],
          idempotency_key: "tsk:ps14:audio",
          created_at: isoOffsetMin(-30),
        },
        {
          id: "tsk-ps-4",
          job_id: "job-ps-14",
          step_key: "qa_funnel",
          stage_key: "judging",
          studio_rev_id: "rev-ps-3",
          task_type: "qa:3layer",
          status: "queued",
          priority: 1,
          required_capabilities: ["l1:gate", "agy:cli"],
          slot_cost: { agy: 1 },
          available_at: isoOffsetMin(-30),
          lease_owner: null,
          lease_epoch: 0,
          lease_expires_at: null,
          preempt_requested_at: null,
          attempt: 0,
          max_attempts: 3,
          fault_domain: "none",
          input_refs: {},
          output_refs: {},
          operations_log: [],
          idempotency_key: "tsk:ps14:qa",
          created_at: isoOffsetMin(-30),
        },
      ],
      deliverables: [],
      qa_verdicts: [],
    },
    "ord-dr-0052": {
      order: {
        ...orders[1]!,
        spend_approved_by_human_at: null,
        recipe_snapshot_json: { studio_slug: "della-hero-plates", rev_num: 2 },
        context_snapshot_json: { channel_slug: "della-rook", max_usd: "1.50" },
        webhook_url: "http://lumen-social:8799/api/v1/commissions/webhooks",
      },
      jobs: [],
      tasks: [
        {
          id: "tsk-dr-1",
          job_id: "job-dr-52",
          step_key: "paid_video_plate",
          stage_key: "render_video",
          studio_rev_id: "rev-dr-2",
          task_type: "media:hero_clip",
          status: "waiting_for_capability",
          priority: 0,
          required_capabilities: ["flow:engine"],
          slot_cost: { cpu: 1 },
          available_at: isoOffsetMin(-20),
          lease_owner: null,
          lease_epoch: 0,
          lease_expires_at: null,
          preempt_requested_at: null,
          attempt: 0,
          max_attempts: 3,
          fault_domain: "none",
          input_refs: {},
          output_refs: {},
          operations_log: [],
          idempotency_key: "tsk:dr52:hero",
          created_at: isoOffsetMin(-20),
        },
      ],
      deliverables: [],
      qa_verdicts: [],
    },
  };

  const routes: AgentRouteReport[] = [
    {
      role_name: "showrunner_plan",
      status: "ready",
      allow_cross_mode_fallback: false,
      max_usd: null,
      resolved: {
        billing_mode: "mode_b_sub",
        provider: "Mode B CLI",
        preset: "neon-high",
        effort: "high",
        is_fallback: false,
        fallback_index: 0,
      },
    },
    {
      role_name: "qa_multimodal_judge",
      status: "ready",
      allow_cross_mode_fallback: false,
      max_usd: null,
      resolved: {
        billing_mode: "mode_b_sub",
        provider: "Mode B CLI",
        preset: "neon-high",
        effort: "high",
        is_fallback: false,
        fallback_index: 0,
      },
    },
    {
      role_name: "script_research",
      status: "ready",
      allow_cross_mode_fallback: false,
      max_usd: "0.4000",
      resolved: {
        billing_mode: "mode_a_api",
        provider: "DeepSeek",
        model_id: "deepseek-reasoner",
        is_fallback: false,
        fallback_index: 0,
      },
    },
    {
      role_name: "visual_polish",
      status: "billing_boundary_blocked",
      allow_cross_mode_fallback: false,
      max_usd: "0.0000",
      error: "Mode B CLI gate paused; cross-mode Mode A API spillover strictly blocked.",
      blocked_gates: ["flow:engine"],
      resolved: null,
    },
  ];

  const costs: CostsSummaryResponse = {
    total_usd: "0.3960",
    total_credit_delta: 0,
    by_billing_mode: {
      mode_a_api: {
        total_usd: "0.3960",
        settled_usd: "0.3120",
        reserved_usd: "0.0840",
        voided_usd: "0.0320",
        credit_delta: 0,
        entry_count: 3,
      },
      mode_b_sub: {
        total_usd: "0.0000",
        settled_usd: "0.0000",
        reserved_usd: "0.0000",
        voided_usd: "0.0000",
        credit_delta: 0,
        entry_count: 2,
      },
    },
    by_reservation_state: {
      settled: { total_usd: "0.3120", credit_delta: 0, entry_count: 3 },
      reserved: { total_usd: "0.0840", credit_delta: 0, entry_count: 1 },
      voided: { total_usd: "0.0320", credit_delta: 0, entry_count: 1 },
    },
    entries: [
      {
        id: "cost-1",
        order_id: "ord-ps-0014",
        role_name: "showrunner_plan",
        billing_mode: "mode_b_sub",
        provider: "Mode B CLI",
        model_preset: "neon-high",
        resolved_model_is_fallback: false,
        input_tokens: 4820,
        output_tokens: 1340,
        reasoning_tokens: 920,
        cost_usd: "0.0000",
        credit_delta: 0,
        reservation_state: "settled",
        idempotency_key: "cost:ps14:plan",
        created_at: isoOffsetMin(-50),
      },
      {
        id: "cost-2",
        order_id: "ord-ps-0014",
        role_name: "script_research",
        billing_mode: "mode_a_api",
        provider: "DeepSeek",
        model_preset: "deepseek-reasoner",
        resolved_model_is_fallback: false,
        input_tokens: 18400,
        output_tokens: 3250,
        reasoning_tokens: 4100,
        cost_usd: "0.3120",
        credit_delta: 0,
        reservation_state: "settled",
        idempotency_key: "cost:ps14:research",
        created_at: isoOffsetMin(-44),
      },
      {
        id: "cost-3",
        order_id: "ord-dr-0052",
        role_name: "script_research",
        billing_mode: "mode_a_api",
        provider: "DeepSeek",
        model_preset: "deepseek-chat",
        resolved_model_is_fallback: false,
        input_tokens: 6100,
        output_tokens: 1120,
        reasoning_tokens: 0,
        cost_usd: "0.0840",
        credit_delta: 0,
        reservation_state: "reserved",
        idempotency_key: "cost:dr52:reserve",
        created_at: isoOffsetMin(-18),
      },
      {
        id: "cost-4",
        order_id: "ord-ps-0014",
        role_name: "qa_multimodal_judge",
        billing_mode: "mode_b_sub",
        provider: "Mode B CLI",
        model_preset: "neon-high",
        resolved_model_is_fallback: false,
        input_tokens: 9400,
        output_tokens: 840,
        reasoning_tokens: 610,
        cost_usd: "0.0000",
        credit_delta: 0,
        reservation_state: "settled",
        idempotency_key: "cost:ps14:qa",
        created_at: isoOffsetMin(-12),
      },
      {
        id: "cost-5",
        order_id: "ord-ps-0014",
        role_name: "script_research",
        billing_mode: "mode_a_api",
        provider: "DeepSeek",
        model_preset: "deepseek-reasoner",
        resolved_model_is_fallback: false,
        input_tokens: 2100,
        output_tokens: 0,
        reasoning_tokens: 0,
        cost_usd: "0.0320",
        credit_delta: 0,
        reservation_state: "voided",
        idempotency_key: "cost:ps14:voided",
        created_at: isoOffsetMin(-46),
      },
    ],
  };

  return {
    farm: {
      workers,
      resource_gates,
      task_counts: { running: 1, queued: 2, waiting_for_capability: 1, succeeded: 1 },
    },
    orders,
    traces,
    routes,
    costs,
  };
}

// ---------------------------------------------------------------------------------------------
// Main Farm & Agents Page Component

export function FarmPage() {
  const queryClient = useQueryClient();
  const { isAuthenticated, isSandboxPreview, openSessionModal } = useAuth();

  const [sandboxBundle, setSandboxBundle] = useState<SandboxFarmBundle>(() =>
    createSandboxFarmBundle(),
  );
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [gateReasons, setGateReasons] = useState<Record<string, string>>({});
  const [spendNote, setSpendNote] = useState("");
  const [rewindNote, setRewindNote] = useState("");
  const [rewindingStepKey, setRewindingStepKey] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<ActionReceipt | null>(null);

  // Live Studio API Queries (strictly suspended in Sandbox Preview)
  const farmQuery = useQuery({
    queryKey: queryKeys.farmStatus,
    queryFn: ({ signal }) => studioApi.getFarmStatus({ signal }),
    enabled: isAuthenticated,
    staleTime: 10_000,
  });

  const ordersQuery = useQuery({
    queryKey: queryKeys.orders({ limit: 50 }),
    queryFn: ({ signal }) => studioApi.listOrders({ limit: 50 }, { signal }),
    enabled: isAuthenticated,
    staleTime: 10_000,
  });

  const routesQuery = useQuery({
    queryKey: queryKeys.agentRoutes(),
    queryFn: ({ signal }) => studioApi.getAgentRoutes(undefined, { signal }),
    enabled: isAuthenticated,
    staleTime: 20_000,
  });

  const costsQuery = useQuery({
    queryKey: queryKeys.costsSummary(100),
    queryFn: ({ signal }) => studioApi.getCostsSummary(100, { signal }),
    enabled: isAuthenticated,
    staleTime: 20_000,
  });

  const useSandbox = isSandboxPreview;

  const farmData: FarmStatusResponse = useMemo(
    () =>
      useSandbox
        ? sandboxBundle.farm
        : (farmQuery.data ?? { workers: [], resource_gates: [], task_counts: {} }),
    [farmQuery.data, sandboxBundle.farm, useSandbox],
  );

  const ordersList: OrderSummary[] = useMemo(
    () => (useSandbox ? sandboxBundle.orders : (ordersQuery.data ?? [])),
    [ordersQuery.data, sandboxBundle.orders, useSandbox],
  );

  const activeOrder = useMemo(() => {
    if (ordersList.length === 0) return null;
    return ordersList.find((o) => o.id === selectedOrderId) ?? ordersList[0]!;
  }, [ordersList, selectedOrderId]);

  const orderTraceQuery = useQuery({
    queryKey: activeOrder ? queryKeys.orderTrace(activeOrder.id) : ["orders", "none", "trace"],
    queryFn: ({ signal }) => studioApi.getOrderTrace(activeOrder!.id, { signal }),
    enabled: isAuthenticated && !useSandbox && Boolean(activeOrder?.id),
    retry: false,
    staleTime: 10_000,
  });

  const activeTrace: OrderTraceResponse | null = useMemo(() => {
    if (!activeOrder) return null;
    if (useSandbox) {
      return sandboxBundle.traces[activeOrder.id] ?? null;
    }
    return orderTraceQuery.data ?? null;
  }, [activeOrder, orderTraceQuery.data, sandboxBundle.traces, useSandbox]);

  const routesList: AgentRouteReport[] = useMemo(
    () => (useSandbox ? sandboxBundle.routes : (routesQuery.data ?? [])),
    [routesQuery.data, sandboxBundle.routes, useSandbox],
  );

  const costsData: CostsSummaryResponse = useMemo(
    () =>
      useSandbox
        ? sandboxBundle.costs
        : (costsQuery.data ?? {
            total_usd: "0.0000",
            total_credit_delta: 0,
            by_billing_mode: {},
            by_reservation_state: {},
            entries: [],
          }),
    [costsQuery.data, sandboxBundle.costs, useSandbox],
  );

  const gateLanes = useMemo(() => buildGateLanes(farmData.resource_gates), [farmData.resource_gates]);
  const awakeCount = farmData.workers.filter((w) => w.status === "awake").length;
  const pausedGateCount = gateLanes.filter((g) => g.paused).length;
  const runningTasksCount = farmData.task_counts.running ?? 0;
  const queuedTasksCount =
    (farmData.task_counts.queued ?? 0) + (farmData.task_counts.waiting_for_capability ?? 0);

  const modeATotals =
    costsData.by_billing_mode.mode_a_api ??
    costsData.by_billing_mode.mode_a ?? {
      total_usd: "0.0000",
      settled_usd: "0.0000",
      reserved_usd: "0.0000",
      voided_usd: "0.0000",
      credit_delta: 0,
      entry_count: 0,
    };
  const modeBTotals =
    costsData.by_billing_mode.mode_b_sub ??
    costsData.by_billing_mode.mode_b ?? {
      total_usd: "0.0000",
      settled_usd: "0.0000",
      reserved_usd: "0.0000",
      voided_usd: "0.0000",
      credit_delta: 0,
      entry_count: 0,
    };

  // -------------------------------------------------------------------------------------------
  // Mutations: Worker Override, Resource Gate, Paid Spend Gate, DAG Step Rewind

  const handleWorkerOverride = useCallback(
    async (worker: WorkerSummary, targetStatus: WorkerStatus) => {
      if (useSandbox) {
        setSandboxBundle((prev) => ({
          ...prev,
          farm: {
            ...prev.farm,
            workers: prev.farm.workers.map((w) =>
              w.id === worker.id
                ? { ...w, status: targetStatus, lazy_target_status: targetStatus }
                : w,
            ),
          },
        }));
        setReceipt({
          tone: "ok",
          title: `Worker Override Applied (Sandbox): ${worker.name}`,
          detail: `lazy_target_status -> ${targetStatus}.`,
        });
        return;
      }

      try {
        const res = await studioApi.setWorkerOverride(worker.id, {
          lazy_target_status: targetStatus,
        });
        setReceipt({
          tone: "ok",
          title: `Worker Override Committed: ${res.name}`,
          detail: `Target status set to ${res.lazy_target_status} (current: ${res.status}).`,
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.farmStatus });
      } catch (err) {
        playSound("error");
        setReceipt({
          tone: "alarm",
          title: `Worker Override Rejected (${worker.name})`,
          detail: err instanceof Error ? err.message : "Failed to override worker status",
        });
      }
    },
    [queryClient, useSandbox],
  );

  const handleToggleResourceGate = useCallback(
    async (lane: GateLaneEntry, nextPaused: boolean) => {
      const strictPaused: boolean = nextPaused === true;
      const reasonText =
        (gateReasons[lane.capability] ?? "").trim() ||
        (strictPaused ? "Operator manual circuit break" : "Operator resumed gate");

      if (useSandbox) {
        const nowIso = new Date().toISOString();
        setSandboxBundle((prev) => {
          const without = prev.farm.resource_gates.filter((g) => g.capability !== lane.capability);
          const nextGates = strictPaused
            ? [
                ...without,
                {
                  capability: lane.capability,
                  paused_until: null,
                  reason: reasonText,
                  updated_by: "gishant",
                  updated_at: nowIso,
                },
              ]
            : without;
          return {
            ...prev,
            farm: { ...prev.farm, resource_gates: nextGates },
          };
        });
        setReceipt({
          tone: strictPaused ? "caution" : "ok",
          title: `${lane.capability} ${strictPaused ? "Paused" : "Resumed"} (Sandbox)`,
          detail: `Strict boolean paused=${String(strictPaused)} · ${reasonText}`,
        });
        return;
      }

      try {
        const res = await studioApi.setResourceGate({
          capability: lane.capability,
          paused: strictPaused,
          paused_until: null,
          reason: reasonText,
        });
        setReceipt({
          tone: res.paused ? "caution" : "ok",
          title: `Resource Gate Updated: ${res.capability}`,
          detail: `paused=${String(res.paused)} by ${res.updated_by} (${res.reason || "no reason"}).`,
        });
        void queryClient.invalidateQueries({ queryKey: queryKeys.farmStatus });
        void queryClient.invalidateQueries({ queryKey: queryKeys.agentRoutes() });
      } catch (err) {
        playSound("error");
        setReceipt({
          tone: "alarm",
          title: `Gate Mutation Failed (${lane.capability})`,
          detail: err instanceof Error ? err.message : "Failed to update resource gate",
        });
      }
    },
    [gateReasons, queryClient, useSandbox],
  );

  const handleApproveSpend = useCallback(
    async (order: OrderSummary, approved: boolean) => {
      const strictApproved: boolean = approved === true;
      const cleanedNote = spendNote.trim();

      if (useSandbox) {
        const nextStatus = strictApproved ? "running" : "canceled";
        setSandboxBundle((prev) => ({
          ...prev,
          orders: prev.orders.map((o) =>
            o.id === order.id
              ? {
                  ...o,
                  status: nextStatus,
                  spend_approved_by_actor: strictApproved ? "gishant" : null,
                }
              : o,
          ),
          traces: prev.traces[order.id]
            ? {
                ...prev.traces,
                [order.id]: {
                  ...prev.traces[order.id]!,
                  order: {
                    ...prev.traces[order.id]!.order,
                    status: nextStatus,
                    spend_approved_by_actor: strictApproved ? "gishant" : null,
                    spend_approved_by_human_at: strictApproved ? new Date().toISOString() : null,
                  },
                },
              }
            : prev.traces,
        }));
        setReceipt({
          tone: strictApproved ? "ok" : "caution",
          title: strictApproved
            ? `Paid Spend Gate Approved (Sandbox): ${order.external_ref ?? order.id}`
            : `Paid Spend Gate Rejected (Sandbox): ${order.external_ref ?? order.id}`,
          detail: `Strict boolean approved=${String(strictApproved)}${cleanedNote ? ` · ${cleanedNote}` : ""}`,
        });
        setSpendNote("");
        return;
      }

      try {
        const updated = await studioApi.approveSpend(order.id, {
          approved: strictApproved,
          note: cleanedNote,
        });
        setReceipt({
          tone: strictApproved ? "ok" : "caution",
          title: `Spend Gate ${strictApproved ? "Approved" : "Rejected"}: ${updated.external_ref ?? updated.id}`,
          detail: `Order transitioned to ${updated.status} (approved=${String(strictApproved)}).`,
        });
        setSpendNote("");
        void queryClient.invalidateQueries({ queryKey: ["orders"] });
        void queryClient.invalidateQueries({ queryKey: queryKeys.orderTrace(order.id) });
      } catch (err) {
        playSound("error");
        setReceipt({
          tone: "alarm",
          title: "Paid Spend Approval Rejected",
          detail: err instanceof Error ? err.message : "Failed to submit spend approval",
        });
      }
    },
    [queryClient, spendNote, useSandbox],
  );

  const handleRewindStep = useCallback(
    async (order: OrderSummary, task: TaskTraceRow) => {
      const note =
        rewindNote.trim() || `Operator P0 rewind requested on step ${task.step_key} from Farm DAG.`;
      setRewindingStepKey(task.step_key);

      try {
        if (useSandbox) {
          setSandboxBundle((prev) => {
            const trace = prev.traces[order.id];
            if (!trace) return prev;
            const targetIdx = trace.tasks.findIndex((t) => t.id === task.id);
            return {
              ...prev,
              orders: prev.orders.map((o) =>
                o.id === order.id ? { ...o, status: "reworking" } : o,
              ),
              traces: {
                ...prev.traces,
                [order.id]: {
                  ...trace,
                  order: { ...trace.order, status: "reworking" },
                  tasks: trace.tasks.map((t, idx) =>
                    idx >= targetIdx
                      ? { ...t, status: idx === targetIdx ? "running" : "queued", attempt: t.attempt + (idx === targetIdx ? 1 : 0) }
                      : t,
                  ),
                },
              },
            };
          });
          playSound("warn");
          setReceipt({
            tone: "caution",
            title: `P0 Rewind Dispatched (Sandbox): ${task.step_key}`,
            detail: `Rewound step ${task.step_key} on ${order.external_ref ?? order.id} (${note}).`,
          });
          setRewindNote("");
          return;
        }

        const resp = await studioApi.submitRework(order.id, {
          target_step_key: task.step_key,
          note,
          idempotency_key: `farm-rewind:${order.id}:${task.step_key}:${Date.now()}`,
        });
        playSound("warn");
        setReceipt({
          tone: "caution",
          title: `P0 Rewind Dispatched: ${task.step_key}`,
          detail: `Rewound ${resp.rewound_task_ids.length} task(s) on order ${resp.order_id}.`,
        });
        setRewindNote("");
        void queryClient.invalidateQueries({ queryKey: ["orders"] });
        void queryClient.invalidateQueries({ queryKey: queryKeys.orderTrace(order.id) });
      } catch (err) {
        playSound("error");
        setReceipt({
          tone: "alarm",
          title: `Rewind Step Failed (${task.step_key})`,
          detail: err instanceof Error ? err.message : "Failed to dispatch P0 rewind",
        });
      } finally {
        setRewindingStepKey(null);
      }
    },
    [queryClient, rewindNote, useSandbox],
  );

  return (
    <div className="farm-page">
      {/* Top Header */}
      <section className="farm-topbar" aria-label="Farm and agents header">
        <div className="farm-topbar-title">
          <div className="farm-heading-row">
            <h1 data-page-heading="" tabIndex={-1} className="farm-heading">
              Farm &amp; Agents
            </h1>
            <Pill mono tone={awakeCount > 0 ? "ok" : "alarm"}>
              {awakeCount}/{farmData.workers.length} awake
            </Pill>
            <Pill mono tone={pausedGateCount > 0 ? "caution" : "ok"}>
              {pausedGateCount} gate(s) paused
            </Pill>
          </div>
          <p className="farm-subtitle">
            Live VFX worker NIMBY yield overrides, circuit-breaker resource gates, PG19 task DAG
            leases, paid-spend human gates, and strict Mode A / Mode B billing-boundary ledgers.
          </p>
        </div>

        <div className="farm-topbar-actions">
          {useSandbox ? (
            <Button
              variant="primary"
              size="sm"
              leadingIcon={<LockIcon size={14} />}
              onClick={openSessionModal}
            >
              Connect Session
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              leadingIcon={<RefreshIcon size={14} />}
              onClick={() => {
                playSound("select");
                void queryClient.invalidateQueries({ queryKey: queryKeys.farmStatus });
                void queryClient.invalidateQueries({ queryKey: ["orders"] });
                void queryClient.invalidateQueries({ queryKey: queryKeys.agentRoutes() });
                void queryClient.invalidateQueries({ queryKey: queryKeys.costsSummary(100) });
              }}
            >
              Refresh Telemetry
            </Button>
          )}
        </div>
      </section>

      {/* Sandbox Preview Banner */}
      {useSandbox ? (
        <div className="farm-banner" data-tone="caution" data-testid="farm-sandbox-banner">
          <div className="farm-banner-copy">
            <StatusChip tone="caution" label={SANDBOX_PREVIEW_LABEL} />
            <span className="farm-banner-text">
              Interactive Sandbox Preview fixtures active (zero background network calls). Connect
              an Operator JWT to drive live PG19 farm leases, gates, and Mode A/B cost ledgers.
            </span>
          </div>
          <Button variant="glass" size="sm" onClick={openSessionModal}>
            Open Session Modal
          </Button>
        </div>
      ) : null}

      {/* Mutation Receipt Banner */}
      {receipt ? (
        <div
          className="farm-banner"
          data-tone={receipt.tone}
          role="status"
          data-testid="farm-action-receipt"
        >
          <div className="farm-banner-copy">
            <StatusChip tone={receipt.tone} label={receipt.title} />
            <span className="farm-banner-text">{receipt.detail}</span>
          </div>
          <Button variant="ghost" size="sm" onClick={() => setReceipt(null)}>
            Dismiss
          </Button>
        </div>
      ) : null}

      {/* KPI Telemetry Strip */}
      <section className="farm-kpi-grid" aria-label="Farm summary telemetry">
        <div className="farm-kpi-card">
          <span className="farm-kpi-label">Cluster Nodes</span>
          <span className="farm-kpi-value">
            {awakeCount} / {farmData.workers.length}
          </span>
          <span className="farm-kpi-sub">Awake workers accepting PG19 SKIP LOCKED leases</span>
        </div>
        <div className="farm-kpi-card">
          <span className="farm-kpi-label">Active / Queued Tasks</span>
          <span className="farm-kpi-value">
            {runningTasksCount} / {queuedTasksCount}
          </span>
          <span className="farm-kpi-sub">Fenced lease epochs across active farm jobs</span>
        </div>
        <div className="farm-kpi-card">
          <span className="farm-kpi-label">Circuit Breakers</span>
          <span className="farm-kpi-value">{pausedGateCount} paused</span>
          <span className="farm-kpi-sub">{gateLanes.length} tracked capability lanes</span>
        </div>
        <div className="farm-kpi-card">
          <span className="farm-kpi-label">Mode A Cash Spend</span>
          <span className="farm-kpi-value">${costsData.total_usd}</span>
          <span className="farm-kpi-sub">Mode B CLI subscription isolated at $0.0000</span>
        </div>
      </section>

      {/* SECTION 1: lumen-node Cluster Cards */}
      <section className="farm-section" aria-labelledby="farm-workers-heading">
        <div className="farm-section-head">
          <div className="farm-section-title-group">
            <h2 id="farm-workers-heading" className="farm-section-title">
              <ServerIcon size={18} />
              <span>lumen-node Cluster</span>
            </h2>
            <p className="farm-section-desc">
              Live worker heartbeat lamps, GPU/CPU/AGY slot meters, and human-gated NIMBY Force
              Awake / Release Override controls.
            </p>
          </div>
        </div>

        <div className="farm-workers-grid" data-testid="farm-workers-grid">
          {farmData.workers.map((worker) => {
            const lamp = workerLampMeta(worker.status);
            const hb = formatHeartbeatAgeIst(worker.last_heartbeat_at);
            const canForceAwake =
              worker.status !== "awake" || worker.lazy_target_status !== "awake";
            const slotKeys = Array.from(
              new Set<string>([
                ...Object.keys(worker.slots_total),
                ...Object.keys(worker.slots_used),
              ]),
            );

            return (
              <article
                key={worker.id}
                className="farm-worker-card"
                data-worker-status={worker.status}
                data-testid={`worker-card-${worker.name}`}
              >
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-3)" }}>
                  <div className="farm-worker-head">
                    <div>
                      <div className="farm-worker-name">{worker.name}</div>
                      <div className="farm-worker-meta lumen-mono">
                        <span>{worker.os_platform}</span>
                        <span>·</span>
                        <span>target={worker.lazy_target_status}</span>
                      </div>
                    </div>
                    <StatusChip tone={lamp.tone} label={lamp.label} mono />
                  </div>

                  <div className="farm-worker-meta lumen-mono">
                    <ClockIcon size={13} />
                    <span>
                      Heartbeat: {hb.istClock} ({hb.ageLabel})
                    </span>
                  </div>

                  <div className="farm-cap-list" aria-label={`${worker.name} capabilities`}>
                    {worker.capabilities.map((cap) => (
                      <Pill key={cap} mono tone="neutral">
                        {cap}
                      </Pill>
                    ))}
                  </div>

                  <div className="farm-meters">
                    {slotKeys.map((slotKey) => {
                      const total = worker.slots_total[slotKey] ?? 0;
                      const used = worker.slots_used[slotKey] ?? 0;
                      const tone: Exclude<SignalTone, "neutral"> =
                        total === 0
                          ? "ok"
                          : used >= total
                            ? "caution"
                            : used > 0
                              ? "active"
                              : "ok";
                      return (
                        <Meter
                          key={slotKey}
                          label={`${slotKey.toUpperCase()} slots`}
                          value={used}
                          max={Math.max(1, total)}
                          segments={Math.min(10, Math.max(4, total || 4))}
                          tone={tone}
                          readout={`${used} / ${total}`}
                        />
                      );
                    })}
                  </div>
                </div>

                <div className="farm-worker-footer">
                  <HoldToConfirmButton
                    label={
                      canForceAwake
                        ? `Force Awake · ${worker.name}`
                        : `Release Override · ${worker.name}`
                    }
                    holdingLabel={
                      canForceAwake ? "Hold to Force Awake..." : "Hold to Release Override..."
                    }
                    confirmedLabel={canForceAwake ? "Forced Awake" : "Override Released"}
                    onConfirm={() => {
                      void handleWorkerOverride(worker, canForceAwake ? "awake" : "draining");
                    }}
                  />
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* SECTION 2: resource_gates Circuit Breaker Panel */}
      <section className="farm-section" aria-labelledby="farm-gates-heading">
        <div className="farm-section-head">
          <div className="farm-section-title-group">
            <h2 id="farm-gates-heading" className="farm-section-title">
              <ShieldIcon size={18} />
              <span>resource_gates Circuit Breakers</span>
            </h2>
            <p className="farm-section-desc">
              Human-only circuit breakers across global pipeline, upstream visual engines, and
              paid model lanes (strict boolean paused gate).
            </p>
          </div>
        </div>

        <div className="farm-gates-grid" data-testid="farm-gates-grid">
          {gateLanes.map((lane) => (
            <article
              key={lane.capability}
              className="farm-gate-card"
              data-paused={lane.paused ? "true" : "false"}
              data-testid={`gate-card-${lane.capability}`}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-3)" }}>
                <div className="farm-gate-head">
                  <span className="farm-gate-capability">{lane.capability}</span>
                  <StatusChip
                    tone={lane.paused ? "alarm" : "ok"}
                    label={lane.paused ? "PAUSED" : "OPEN"}
                    mono
                  />
                </div>

                <div className="farm-gate-meta">
                  <span className="lumen-mono">
                    {lane.paused
                      ? formatGateCountdownIst(lane.paused_until)
                      : "Dispatch active · 0ms gate block"}
                  </span>
                  <span>
                    {lane.reason} ({lane.updated_by})
                  </span>
                </div>

                <input
                  type="text"
                  className="farm-input"
                  aria-label={`Reason for ${lane.capability}`}
                  value={gateReasons[lane.capability] ?? ""}
                  onChange={(e) =>
                    setGateReasons((prev) => ({ ...prev, [lane.capability]: e.target.value }))
                  }
                  placeholder={
                    lane.paused
                      ? "Optional resume audit note..."
                      : "Optional pause reason (e.g. WAF halt)..."
                  }
                />
              </div>

              <HoldToConfirmButton
                label={lane.paused ? `Resume ${lane.capability}` : `Pause ${lane.capability}`}
                holdingLabel={lane.paused ? "Hold to Resume..." : "Hold to Pause..."}
                confirmedLabel={lane.paused ? "Resumed" : "Paused"}
                onConfirm={() => {
                  void handleToggleResourceGate(lane, !lane.paused);
                }}
              />
            </article>
          ))}
        </div>
      </section>

      {/* SECTION 3: Live PG19 Order -> Job -> Task DAG Trace & Paid Spend Gate */}
      <section className="farm-section" aria-labelledby="farm-dag-heading">
        <div className="farm-section-head">
          <div className="farm-section-title-group">
            <h2 id="farm-dag-heading" className="farm-section-title">
              <RefreshIcon size={18} />
              <span>PG19 Order -&gt; Job -&gt; Task DAG Trace</span>
            </h2>
            <p className="farm-section-desc">
              Inspect fenced lease epochs, running task shimmer, Paid Spend human gates, and
              1-click P0 surgical step rewinds.
            </p>
          </div>
        </div>

        <div className="farm-dag-shell" data-testid="farm-dag-shell">
          <div className="farm-order-selector" role="group" aria-label="Select production order">
            {ordersList.map((order) => (
              <button
                key={order.id}
                type="button"
                aria-pressed={activeOrder?.id === order.id}
                className="farm-order-pill"
                data-testid={`order-select-${order.id}`}
                onClick={() => {
                  playSound("select");
                  setSelectedOrderId(order.id);
                }}
              >
                <span className="lumen-mono">{order.external_ref ?? order.id.slice(0, 8)}</span>
                <Pill
                  mono
                  tone={
                    order.status === "waiting_spend_approval"
                      ? "caution"
                      : order.status === "failed"
                        ? "alarm"
                        : order.status === "running"
                          ? "active"
                          : "ok"
                  }
                >
                  {order.status}
                </Pill>
              </button>
            ))}
          </div>

          {!activeOrder ? (
            <p style={{ color: "var(--ink-secondary)" }}>
              No active production orders found in PG19.
            </p>
          ) : (
            <>
              {/* Prominent Paid Spend Human Gate Card */}
              {activeOrder.status === "waiting_spend_approval" ? (
                <div
                  className="farm-spend-gate-card"
                  role="region"
                  aria-label="Paid spend human approval gate"
                  data-testid="paid-spend-gate-card"
                >
                  <div className="farm-spend-gate-head">
                    <div style={{ display: "flex", alignItems: "center", gap: "var(--p-space-2)", flexWrap: "wrap" }}>
                      <AlertTriangleIcon size={18} />
                      <StatusChip tone="caution" label="HUMAN GATE: human:approve_spend" mono />
                      <Pill mono tone="neutral">
                        cap: $
                        {String(
                          (activeOrder.budget_cap_json as Record<string, unknown> | undefined)
                            ?.max_usd ?? "0.00",
                        )}
                      </Pill>
                    </div>
                    <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-primary)" }}>
                      Order {activeOrder.external_ref ?? activeOrder.id}
                    </span>
                  </div>

                  <p className="farm-banner-text">
                    This order requests paid credit or Mode A spend. Zero funds have been reserved
                    or settled. Hold to commit a strict boolean decision to{" "}
                    <span className="lumen-mono">
                      POST /api/v1/orders/{activeOrder.id}/approve-spend
                    </span>
                    .
                  </p>

                  <input
                    type="text"
                    className="farm-input"
                    aria-label="Spend approval note"
                    value={spendNote}
                    onChange={(e) => setSpendNote(e.target.value)}
                    placeholder="Optional human audit note for spend approval..."
                  />

                  <div className="farm-spend-gate-actions">
                    <HoldToConfirmButton
                      label="Approve Paid Spend"
                      holdingLabel="Hold to Approve Spend..."
                      confirmedLabel="Spend Approved"
                      onConfirm={() => {
                        void handleApproveSpend(activeOrder, true);
                      }}
                    />
                    <HoldToConfirmButton
                      label="Reject Paid Spend"
                      holdingLabel="Hold to Reject Spend..."
                      confirmedLabel="Spend Rejected"
                      onConfirm={() => {
                        void handleApproveSpend(activeOrder, false);
                      }}
                    />
                  </div>
                </div>
              ) : null}

              {/* Job Header Metadata */}
              <div className="farm-job-meta lumen-mono">
                <span>
                  Order: {activeOrder.external_ref ?? activeOrder.id} · priority P
                  {activeOrder.priority}
                </span>
                <span>
                  Job: {activeTrace?.jobs[0]?.job_kind ?? "awaiting expansion"} ·{" "}
                  {activeTrace?.tasks.length ?? 0} task(s)
                </span>
                <span>Deadline: {formatIstTimestamp(activeOrder.deadline_at)}</span>
              </div>

              {/* Optional P0 Rewind Note Input */}
              <div className="farm-rewind-bar">
                <input
                  type="text"
                  className="farm-input"
                  aria-label="P0 rewind step note"
                  value={rewindNote}
                  onChange={(e) => setRewindNote(e.target.value)}
                  placeholder="Optional P0 rewind note attached to 1-click Rewind Step..."
                />
              </div>

              {/* Horizontal DAG Pipeline */}
              <div className="farm-dag-track" data-testid="farm-dag-track">
                {(activeTrace?.tasks ?? []).map((task, index, all) => {
                  const statusInfo = taskStatusMeta(task.status);
                  return (
                    <div key={task.id} className="farm-dag-step-wrap">
                      <article
                        className="farm-dag-node"
                        data-task-status={task.status}
                        data-testid={`dag-node-${task.step_key}`}
                      >
                        <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}>
                          <div className="farm-dag-node-head">
                            <span className="farm-dag-step-key">{task.step_key}</span>
                            <StatusChip tone={statusInfo.tone} label={statusInfo.label} mono />
                          </div>

                          <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-secondary)" }}>
                            {task.stage_key} · {task.task_type}
                          </span>

                          <div className="farm-dag-badges">
                            <Pill mono tone="neutral">
                              epoch #{task.lease_epoch}
                            </Pill>
                            <Pill mono tone="neutral">
                              attempt {task.attempt}/{task.max_attempts}
                            </Pill>
                            {task.lease_owner ? (
                              <Pill mono tone="active">
                                {task.lease_owner}
                              </Pill>
                            ) : null}
                            {task.fault_domain && task.fault_domain !== "none" ? (
                              <Pill mono tone="alarm">
                                {task.fault_domain}
                              </Pill>
                            ) : null}
                          </div>
                        </div>

                        <Button
                          variant="outline"
                          size="sm"
                          loading={rewindingStepKey === task.step_key}
                          leadingIcon={<RefreshIcon size={13} />}
                          onClick={() => {
                            void handleRewindStep(activeOrder, task);
                          }}
                        >
                          Rewind Step (P0)
                        </Button>
                      </article>

                      {index < all.length - 1 ? (
                        <span className="farm-dag-connector" aria-hidden="true">
                          <ArrowRightIcon size={18} />
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </section>

      {/* SECTION 4: omp modelRoles & Mode A / Mode B Billing Boundary Panel */}
      <section className="farm-section" aria-labelledby="farm-billing-heading">
        <div className="farm-section-head">
          <div className="farm-section-title-group">
            <h2 id="farm-billing-heading" className="farm-section-title">
              <LockIcon size={18} />
              <span>omp modelRoles &amp; Billing Boundary Ledger</span>
            </h2>
            <p className="farm-section-desc">
              Role route resolution, strict Mode B CLI vs Mode A API isolation, and tabular
              settled/reserved/voided spend accounting.
            </p>
          </div>
        </div>

        <div className="farm-billing-stack">
          {/* Role Route Resolution Cards */}
          <div className="farm-routes-grid" data-testid="farm-routes-grid">
            {routesList.map((route) => {
              const statusInfo = routeStatusMeta(route.status);
              const modeLabel = route.resolved
                ? formatBillingModeLabel(route.resolved.billing_mode)
                : route.status === "paused"
                  ? "Paused"
                  : "Blocked";
              const isModeA = Boolean(
                route.resolved?.billing_mode.toLowerCase().includes("mode_a"),
              );
              const modeTone: SignalTone = route.resolved
                ? isModeA
                  ? "caution"
                  : "active"
                : route.status === "paused"
                  ? "caution"
                  : "alarm";
              return (
                <article
                  key={route.role_name}
                  className="farm-route-card"
                  data-route-status={route.status}
                  data-testid={`route-card-${route.role_name}`}
                >
                  <div className="farm-route-head">
                    <span className="farm-route-name">{route.role_name}</span>
                    <StatusChip tone={statusInfo.tone} label={statusInfo.label} mono />
                  </div>

                  <div className="farm-cap-list">
                    <Pill mono tone={modeTone}>
                      {modeLabel}
                    </Pill>
                    {route.resolved ? (
                      <Pill mono tone="neutral">
                        {route.resolved.provider}
                        {route.resolved.preset
                          ? ` · ${route.resolved.preset}`
                          : route.resolved.model_id
                            ? ` · ${route.resolved.model_id}`
                            : ""}
                      </Pill>
                    ) : null}
                    <Pill mono tone={route.allow_cross_mode_fallback ? "caution" : "ok"}>
                      {route.allow_cross_mode_fallback ? (
                        <UnlockIcon size={11} />
                      ) : (
                        <LockIcon size={11} />
                      )}
                      {route.allow_cross_mode_fallback ? "Opt-In Fallback" : "No Spillover"}
                    </Pill>
                    {route.max_usd ? (
                      <Pill mono tone="neutral">
                        cap ${route.max_usd}
                      </Pill>
                    ) : null}
                  </div>

                  {route.blocked_gates && route.blocked_gates.length > 0 ? (
                    <div className="farm-cap-list" aria-label={`Blocked gates for ${route.role_name}`}>
                      <span className="farm-kpi-label">Blocked gates:</span>
                      {route.blocked_gates.map((gateName) => (
                        <Pill key={gateName} mono tone="alarm">
                          {gateName}
                        </Pill>
                      ))}
                    </div>
                  ) : null}

                  {route.error ? (
                    <span className="farm-banner-text">{route.error}</span>
                  ) : null}
                </article>
              );
            })}
          </div>

          {/* Explicit Cross-Mode Spillover: BLOCKED Lock Divider */}
          <div
            className="farm-boundary-divider"
            role="status"
            data-testid="billing-boundary-lock"
          >
            <LockIcon size={15} />
            <span>Cross-Mode Spillover: BLOCKED</span>
            <span>·</span>
            <span>Mode B CLI subscription lanes never auto-escalate into Mode A cash API</span>
          </div>

          {/* Mode A ($USD) vs Mode B ($0.00) Split Summary */}
          <div className="farm-mode-split">
            <div className="farm-mode-card" data-testid="mode-a-summary">
              <div className="farm-route-head">
                <span className="farm-route-name">Mode A API (Cash USD)</span>
                <Pill mono tone="caution">
                  ${modeATotals.total_usd} · {modeATotals.entry_count} entry(s)
                </Pill>
              </div>
              <div className="farm-mode-breakdown">
                <div className="farm-mode-stat">
                  <span className="farm-kpi-label">Settled</span>
                  <span className="lumen-mono" style={{ color: "var(--signal-ok)", fontWeight: 600 }}>
                    ${modeATotals.settled_usd}
                  </span>
                </div>
                <div className="farm-mode-stat">
                  <span className="farm-kpi-label">Reserved</span>
                  <span className="lumen-mono" style={{ color: "var(--signal-caution)", fontWeight: 600 }}>
                    ${modeATotals.reserved_usd}
                  </span>
                </div>
                <div className="farm-mode-stat">
                  <span className="farm-kpi-label">Voided</span>
                  <span className="lumen-mono" style={{ color: "var(--ink-secondary)", fontWeight: 600 }}>
                    ${modeATotals.voided_usd}
                  </span>
                </div>
              </div>
            </div>

            <div className="farm-mode-card" data-testid="mode-b-summary">
              <div className="farm-route-head">
                <span className="farm-route-name">Mode B CLI (Subscription)</span>
                <Pill mono tone="ok">
                  <CheckIcon size={11} />
                  ${modeBTotals.total_usd} · {modeBTotals.entry_count} entry(s)
                </Pill>
              </div>
              <div className="farm-mode-breakdown">
                <div className="farm-mode-stat">
                  <span className="farm-kpi-label">Settled</span>
                  <span className="lumen-mono" style={{ color: "var(--signal-ok)", fontWeight: 600 }}>
                    ${modeBTotals.settled_usd}
                  </span>
                </div>
                <div className="farm-mode-stat">
                  <span className="farm-kpi-label">Reserved</span>
                  <span className="lumen-mono" style={{ color: "var(--ink-secondary)", fontWeight: 600 }}>
                    ${modeBTotals.reserved_usd}
                  </span>
                </div>
                <div className="farm-mode-stat">
                  <span className="farm-kpi-label">Voided</span>
                  <span className="lumen-mono" style={{ color: "var(--ink-secondary)", fontWeight: 600 }}>
                    ${modeBTotals.voided_usd}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Tabular-Numeral Cost Ledger Table */}
          <div className="farm-ledger-panel">
            <div className="farm-route-head">
              <span className="farm-kpi-label">Cost Ledger Entries (Settled / Reserved / Voided)</span>
              <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
                Total: ${costsData.total_usd}
              </span>
            </div>

            <Table aria-label="Mode A and Mode B cost ledger">
              <TableHead>
                <TableRow>
                  <TableHeaderCell>Role</TableHeaderCell>
                  <TableHeaderCell>Billing Mode</TableHeaderCell>
                  <TableHeaderCell>Provider / Preset</TableHeaderCell>
                  <TableHeaderCell>Tokens (In / Out)</TableHeaderCell>
                  <TableHeaderCell>State</TableHeaderCell>
                  <TableHeaderCell>Cost (USD)</TableHeaderCell>
                  <TableHeaderCell>IST Time</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {costsData.entries.map((entry) => {
                  const stateTone: SignalTone =
                    entry.reservation_state === "settled"
                      ? "ok"
                      : entry.reservation_state === "reserved"
                        ? "caution"
                        : "neutral";
                  return (
                    <TableRow key={entry.id}>
                      <TableCell mono>{entry.role_name}</TableCell>
                      <TableCell mono>{formatBillingModeLabel(entry.billing_mode)}</TableCell>
                      <TableCell mono>
                        {entry.provider} · {entry.model_preset}
                      </TableCell>
                      <TableCell mono>
                        {entry.input_tokens.toLocaleString()} / {entry.output_tokens.toLocaleString()}
                      </TableCell>
                      <TableCell>
                        <StatusChip tone={stateTone} label={entry.reservation_state} mono />
                      </TableCell>
                      <TableCell mono>${entry.cost_usd}</TableCell>
                      <TableCell mono>{formatIstTimestamp(entry.created_at)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </div>
      </section>
    </div>
  );
}
