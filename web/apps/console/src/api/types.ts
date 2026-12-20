export type ActorKind = "human" | "agent" | "worker" | "system" | "integration";

export type HumanGateScope = "human:approve_spend" | "human:approve_studio_publish";

export interface AuthMeResponse {
  actor_id: string;
  actor_kind: ActorKind;
  scopes: string[];
  human_gates: string[];
}

export type StudioRole = "generator" | "assembler" | "turnkey";

export interface StudioSummary {
  id: string;
  slug: string;
  display_name: string;
  engine_plugin: string;
  studio_role: StudioRole;
  active_revision_id: string | null;
  status: string;
}

export interface StudioRevisionSpec {
  studio_slug: string;
  rev_num: number;
  studio_role: StudioRole;
  consumes_products: string[];
  produces_products: string[];
  config_json: Record<string, unknown>;
}

export interface CreateStudioPayload {
  slug: string;
  display_name: string;
  engine_plugin: string;
  studio_role: StudioRole;
  initial_revision: StudioRevisionSpec;
}

export interface CreateStudioRevisionPayload {
  studio_slug: string;
  revision: StudioRevisionSpec;
  changelog?: string;
}

export interface StudioRevisionResponse {
  id: string;
  studio_id: string;
  rev_num: number;
  consumes_products: string[];
  produces_products: string[];
  config_sha256: string;
}

export type OrderStatus =
  | "queued"
  | "waiting_spend_approval"
  | "running"
  | "judging"
  | "reworking"
  | "delivered"
  | "failed"
  | "canceled";

export interface OrderSummary {
  id: string;
  idempotency_key: string;
  client_id: string;
  external_ref: string | null;
  priority: number;
  deadline_at?: string | null;
  status: OrderStatus;
  active_deliverable_id: string | null;
  spend_approved_by_actor: string | null;
  budget_cap_json?: Record<string, unknown>;
  created_at?: string;
}

export interface OrderDetail extends OrderSummary {
  spend_approved_by_human_at: string | null;
  recipe_snapshot_json: Record<string, unknown>;
  context_snapshot_json: Record<string, unknown>;
  webhook_url: string | null;
}

export interface JobTraceRow {
  id: string;
  order_id: string;
  job_kind: string;
  priority: number;
  status: string;
  deadline_at: string | null;
  correlation_id: string;
  created_at: string;
}

export interface TaskTraceRow {
  id: string;
  job_id: string;
  step_key: string;
  stage_key: string;
  studio_rev_id: string | null;
  task_type: string;
  status: string;
  priority: number;
  required_capabilities: string[];
  slot_cost: Record<string, number>;
  available_at: string;
  lease_owner: string | null;
  lease_epoch: number;
  lease_expires_at: string | null;
  preempt_requested_at: string | null;
  attempt: number;
  max_attempts: number;
  fault_domain: string;
  input_refs: Record<string, unknown>;
  output_refs: Record<string, unknown>;
  operations_log: Array<Record<string, unknown>>;
  idempotency_key: string;
  created_at: string;
}

export interface DeliverableAssetRef {
  slot_role: string;
  asset_version_id: string;
  sha256: string;
}

export interface OrderDeliverableRow {
  id: string;
  order_id: string;
  version_num: number;
  title: string;
  caption: string;
  assets: DeliverableAssetRef[];
  content_digest_sha256: string;
  qa_verdict_id: string | null;
  cost_receipt: Record<string, unknown>;
  created_at: string;
}

export interface QaVerdictRow {
  id: string;
  order_id: string;
  deliverable_id: string | null;
  package_digest_sha256: string;
  layer: string;
  scope: string;
  verdict: string;
  defects: Array<Record<string, unknown>>;
  model_preset: string | null;
  cost_usd: string;
  proxy_total_bytes: number;
  created_at: string;
}

export interface OrderTraceResponse {
  order: OrderDetail;
  jobs: JobTraceRow[];
  tasks: TaskTraceRow[];
  deliverables: OrderDeliverableRow[];
  qa_verdicts: QaVerdictRow[];
}

export interface CostLedgerEntry {
  id: string;
  correlation_id?: string;
  client_id?: string;
  order_id?: string;
  studio_id?: string | null;
  task_id?: string | null;
  role_name: string;
  billing_mode: string;
  provider: string;
  model_preset: string;
  resolved_model_is_fallback: boolean;
  input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  cost_usd: string;
  credit_delta: number;
  reservation_state: string;
  idempotency_key: string;
  created_at: string;
}

export interface OrderCostsResponse {
  order_id: string;
  total_usd: string;
  entries: CostLedgerEntry[];
}

export interface BillingModeTotal {
  total_usd: string;
  settled_usd: string;
  reserved_usd: string;
  voided_usd: string;
  credit_delta: number;
  entry_count: number;
}

export interface ReservationStateTotal {
  total_usd: string;
  credit_delta: number;
  entry_count: number;
}

export interface CostsSummaryResponse {
  total_usd: string;
  total_credit_delta: number;
  by_billing_mode: Record<string, BillingModeTotal>;
  by_reservation_state: Record<string, ReservationStateTotal>;
  entries: CostLedgerEntry[];
}

export type WorkerStatus = "awake" | "draining" | "asleep" | "nimby_locked" | "offline";

export interface WorkerSummary {
  id: string;
  name: string;
  status: WorkerStatus;
  lazy_target_status: WorkerStatus;
  os_platform: string;
  capabilities: string[];
  slots_total: Record<string, number>;
  slots_used: Record<string, number>;
  last_heartbeat_at: string;
}

export interface ResourceGateSummary {
  capability: string;
  paused_until: string | null;
  reason: string;
  updated_by: string;
  updated_at: string;
}

export interface FarmStatusResponse {
  workers: WorkerSummary[];
  resource_gates: ResourceGateSummary[];
  task_counts: Record<string, number>;
}

export interface SetResourceGatePayload {
  capability?: string;
  paused: boolean;
  paused_until?: string | null;
  reason?: string;
}

export interface SetResourceGateResponse {
  capability: string;
  paused: boolean;
  paused_until: string | null;
  reason: string;
  updated_by: string;
}

export interface WorkerOverridePayload {
  lazy_target_status: WorkerStatus;
}

export interface WorkerOverrideResponse {
  id: string;
  name: string;
  status: WorkerStatus;
  lazy_target_status: WorkerStatus;
}

export interface ResolvedAgentRoute {
  billing_mode: string;
  provider: string;
  model_id?: string;
  preset?: string;
  effort?: string;
  is_fallback: boolean;
  fallback_index: number;
  capability_gate?: string;
}

export interface AgentRouteReport {
  role_name: string;
  status: "ready" | "paused" | "billing_boundary_blocked";
  allow_cross_mode_fallback?: boolean;
  max_usd?: string | null;
  error?: string;
  blocked_gates?: string[];
  resolved: ResolvedAgentRoute | null;
}

export interface SubmitOrderStepPayload {
  step_key: string;
  studio_slug: string;
  studio_rev_num?: number | null;
  depends_on?: string[];
  required_capabilities?: string[];
  slot_cost?: Record<string, number>;
}

export interface SubmitOrderPayload {
  idempotency_key: string;
  client_id: string;
  external_ref?: string | null;
  priority?: number;
  deadline_at?: string | null;
  client_inputs?: string[];
  context_snapshot?: Record<string, unknown>;
  steps: SubmitOrderStepPayload[];
  requires_paid_spend?: boolean;
  max_usd?: string;
  webhook_url?: string | null;
}

export interface ApproveSpendPayload {
  approved: boolean;
  note?: string;
}

export interface SubmitReworkPayload {
  target_step_key: string;
  note: string;
  idempotency_key: string;
}

export interface SubmitReworkResponse {
  order_id: string;
  rewound_task_ids: string[];
}

export interface BlobRefResponse {
  sha256: string;
  bytes_size: number;
  mime: string;
}

export interface HealthResponse {
  status: string;
}

export interface ReadyResponse {
  status: string;
  postgres_major?: number;
  detail?: string;
}

export interface StudioEventFrame {
  seq: number;
  correlation_id: string;
  actor_kind: string;
  actor_id: string;
  event_type: string;
  entity_type: string;
  entity_id: string;
  payload: Record<string, unknown>;
}

export interface SocialChannelSummary {
  id: string;
  slug: string;
  display_name: string;
  platform: string;
  status: string;
  published_count?: number;
}

export interface SocialSlotSummary {
  id: string;
  channel_slug: string;
  scheduled_at: string;
  status: string;
  order_id?: string | null;
  title?: string | null;
}

export interface SocialPostSummary {
  id: string;
  channel_slug: string;
  platform: string;
  status: string;
  title: string;
  scheduled_at?: string | null;
  published_at?: string | null;
  external_url?: string | null;
}

export type ConsoleMood = "healthy" | "rendering" | "alert";

export interface VocalIncident {
  id: string;
  rank: number;
  severity: "caution" | "alarm";
  statusLabel: string;
  whatBroke: string;
  unaffectedScope: string;
  nextAutoStep: string;
  actionLabel: string;
  actionRoute: string;
  capability?: string;
  workerId?: string;
  orderId?: string;
}
