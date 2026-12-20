import type {
  AgentRouteReport,
  ConsoleMood,
  FarmStatusResponse,
  OrderSummary,
  ResourceGateSummary,
  VocalIncident,
} from "./types";

export interface IncidentSelectorInput {
  orders?: readonly OrderSummary[];
  farmStatus?: FarmStatusResponse | null;
  agentRoutes?: readonly AgentRouteReport[];
  socialUnconfigured?: boolean;
  now?: Date;
}

export interface ConsoleIncidentSummary {
  mood: ConsoleMood;
  incidents: readonly VocalIncident[];
  topIncident: VocalIncident | null;
  pendingDailiesCount: number;
  activeRenderCount: number;
}

function isGateActive(gate: ResourceGateSummary, nowMs: number): boolean {
  if (!gate.paused_until) return true;
  const untilMs = Date.parse(gate.paused_until);
  return Number.isNaN(untilMs) || untilMs > nowMs;
}

/**
 * Pure deterministic selector computing the 3-orb ambient mood (`healthy | rendering | alert`)
 * and ranked Vocal Incidents answering what broke, unaffected scope, next automatic step,
 * and 1-click operator remediation route.
 */
export function selectConsoleIncidents(input: IncidentSelectorInput): ConsoleIncidentSummary {
  const nowMs = (input.now ?? new Date()).getTime();
  const orders = input.orders ?? [];
  const farm = input.farmStatus ?? null;
  const routes = input.agentRoutes ?? [];

  const incidents: VocalIncident[] = [];

  const activeGates = (farm?.resource_gates ?? []).filter((gate) => isGateActive(gate, nowMs));
  const globalGate = activeGates.find((gate) => gate.capability === "global:pipeline");
  if (globalGate) {
    incidents.push({
      id: "gate:global:pipeline",
      rank: 10,
      severity: "alarm",
      statusLabel: "PIPELINE HALTED",
      whatBroke: globalGate.reason
        ? `Global pipeline gate paused by ${globalGate.updated_by}: ${globalGate.reason}.`
        : `Global pipeline gate paused by ${globalGate.updated_by}.`,
      unaffectedScope:
        "Completed Dailies deliverables, already-booked social slots, and CAS blobs remain intact.",
      nextAutoStep: globalGate.paused_until
        ? `Dispatch stays paused until ${globalGate.paused_until} or manual human resume.`
        : "No new farm leases will be claimed until a verified human operator resumes the gate.",
      actionLabel: "Open Farm Gates",
      actionRoute: "/farm",
      capability: globalGate.capability,
    });
  }

  const failedOrders = orders.filter((order) => order.status === "failed");
  if (failedOrders.length > 0) {
    const lead = failedOrders[0]!;
    incidents.push({
      id: `order:failed:${lead.id}`,
      rank: 20,
      severity: "alarm",
      statusLabel: failedOrders.length === 1 ? "ORDER FAULT" : `${failedOrders.length} ORDER FAULTS`,
      whatBroke: `${failedOrders.length} production order(s) failed (latest ${lead.external_ref ?? lead.id.slice(0, 8)}).`,
      unaffectedScope: "Healthy orders, approved Dailies packages, and live publish schedules stay unaffected.",
      nextAutoStep: "Failed tasks are halted after max attempts; inspect trace and submit surgical rework.",
      actionLabel: "Inspect Dailies",
      actionRoute: "/dailies",
      orderId: lead.id,
    });
  }

  const blockedRoutes = routes.filter(
    (route) => route.status === "paused" || route.status === "billing_boundary_blocked",
  );
  if (blockedRoutes.length > 0) {
    const names = blockedRoutes.map((route) => route.role_name).join(", ");
    const hasBillingBlock = blockedRoutes.some(
      (route) => route.status === "billing_boundary_blocked",
    );
    incidents.push({
      id: `routes:blocked:${names}`,
      rank: 30,
      severity: "alarm",
      statusLabel: hasBillingBlock ? "BILLING BOUNDARY HALT" : "AGENT ROUTE PAUSED",
      whatBroke: `Role routing blocked for ${names}.`,
      unaffectedScope:
        "Mode B subscription isolation enforced; zero unapproved Mode A API spend can occur.",
      nextAutoStep: "Affected roles remain parked until paused capability gates clear or policy updates.",
      actionLabel: "Inspect Routes",
      actionRoute: "/farm",
    });
  }

  const workers = farm?.workers ?? [];
  const offlineWorkers = workers.filter((worker) => worker.status === "offline");
  const queuedOrWaiting =
    (farm?.task_counts.queued ?? 0) + (farm?.task_counts.waiting_for_capability ?? 0);
  if (offlineWorkers.length > 0 && (workers.length === offlineWorkers.length || queuedOrWaiting > 0)) {
    const names = offlineWorkers.map((worker) => worker.name).join(", ");
    incidents.push({
      id: `workers:offline:${names}`,
      rank: 40,
      severity: "alarm",
      statusLabel: "FARM NODE OFFLINE",
      whatBroke: `Worker heartbeat expired on ${names}.`,
      unaffectedScope:
        "In-flight leases were safely fenced and re-queued; completed deliverables are untouched.",
      nextAutoStep: "Tasks resume automatically as soon as a healthy worker with matching capabilities checks in.",
      actionLabel: "Inspect Farm",
      actionRoute: "/farm",
      workerId: offlineWorkers[0]?.id,
    });
  }

  const capabilityGates = activeGates.filter((gate) => gate.capability !== "global:pipeline");
  if (capabilityGates.length > 0) {
    const leadGate = capabilityGates[0]!;
    incidents.push({
      id: `gate:${leadGate.capability}`,
      rank: 50,
      severity: "caution",
      statusLabel: "CAPABILITY GATE PAUSED",
      whatBroke: `${leadGate.capability} paused (${leadGate.reason || "operator cooldown"}).`,
      unaffectedScope: "Other capability lanes, Dailies triage, and live publishing continue normally.",
      nextAutoStep: leadGate.paused_until
        ? `Gate clears automatically at ${leadGate.paused_until}.`
        : "Tasks requiring this capability stay parked until human operator resumes the gate.",
      actionLabel: "Review Gates",
      actionRoute: "/farm",
      capability: leadGate.capability,
    });
  }

  const nimbyWorkers = workers.filter((worker) => worker.status === "nimby_locked");
  if (nimbyWorkers.length > 0) {
    const leadWorker = nimbyWorkers[0]!;
    incidents.push({
      id: `worker:nimby:${leadWorker.id}`,
      rank: 60,
      severity: "caution",
      statusLabel: "NIMBY GPU YIELD",
      whatBroke: `${leadWorker.name} yielded local GPU capacity while foreground workstation session is active.`,
      unaffectedScope: "Control plane polling, CPU workers, and scheduled posts remain unaffected.",
      nextAutoStep: "Node returns to awake automatically after idle probe clears, or override manually.",
      actionLabel: "Override Node",
      actionRoute: "/farm",
      workerId: leadWorker.id,
    });
  }

  const waitingSpend = orders.filter((order) => order.status === "waiting_spend_approval");
  if (waitingSpend.length > 0) {
    const leadSpend = waitingSpend[0]!;
    incidents.push({
      id: `order:spend:${leadSpend.id}`,
      rank: 70,
      severity: "caution",
      statusLabel: "SPEND APPROVAL REQUIRED",
      whatBroke: `${waitingSpend.length} paid-spend order(s) waiting on verified human gate approval.`,
      unaffectedScope: "Zero paid credits have been spent; non-paid orders proceed unaffected.",
      nextAutoStep: "Order expands to farm job immediately after human approval.",
      actionLabel: "Review Gate",
      actionRoute: "/dailies",
      orderId: leadSpend.id,
    });
  }

  const waitingForCapCount = farm?.task_counts.waiting_for_capability ?? 0;
  if (waitingForCapCount > 0) {
    incidents.push({
      id: "farm:waiting_for_capability",
      rank: 80,
      severity: "caution",
      statusLabel: "WAITING FOR CAPABILITY",
      whatBroke: `${waitingForCapCount} task(s) parked waiting for an awake worker with required capabilities.`,
      unaffectedScope: "No retries or leases are being burned while tasks remain parked.",
      nextAutoStep: "Orchestrator wakes parked tasks automatically when a matching node comes awake.",
      actionLabel: "Open Farm",
      actionRoute: "/farm",
    });
  }

  if (input.socialUnconfigured) {
    incidents.push({
      id: "social:unconfigured",
      rank: 90,
      severity: "caution",
      statusLabel: "SOCIAL PLANE UNCONFIGURED",
      whatBroke: "Same-origin /api/social proxy returned 503 (LUMEN_SOCIAL_UPSTREAM_URL is unset).",
      unaffectedScope: "Studio production orders, Dailies QA, and VFX farm remain fully operational.",
      nextAutoStep: "Configure LUMEN_SOCIAL_UPSTREAM_URL on Studio API to enable Publish & Measure views.",
      actionLabel: "Open Publish",
      actionRoute: "/publish",
    });
  }

  incidents.sort((a, b) => {
    if (a.severity !== b.severity) {
      return a.severity === "alarm" ? -1 : 1;
    }
    return a.rank - b.rank;
  });

  const pendingDailiesCount = orders.filter(
    (order) =>
      order.status === "waiting_spend_approval" ||
      order.status === "delivered" ||
      order.status === "judging",
  ).length;

  const activeOrderCount = orders.filter(
    (order) =>
      order.status === "running" || order.status === "judging" || order.status === "reworking",
  ).length;
  const activeTaskCount = farm?.task_counts.running ?? 0;
  const activeRenderCount = Math.max(activeTaskCount, activeOrderCount);

  let mood: ConsoleMood = "healthy";
  if (incidents.length > 0) {
    mood = "alert";
  } else if (activeRenderCount > 0) {
    mood = "rendering";
  }

  return {
    mood,
    incidents,
    topIncident: incidents[0] ?? null,
    pendingDailiesCount,
    activeRenderCount,
  };
}
