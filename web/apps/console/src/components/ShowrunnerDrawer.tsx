import {
  Button,
  CopyIcon,
  Drawer,
  FilterChip,
  LockIcon,
  Pill,
  PlayIcon,
  RefreshIcon,
  ShieldIcon,
  StatusChip,
  TerminalIcon,
  UnlockIcon,
  playSound,
  useToast,
} from "@lumen/design-system";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

import { SANDBOX_PREVIEW_LABEL, useAuth } from "../api/auth";
import { ApiError } from "../api/client";
import "./showrunner.css";

export type GuidedMcpToolName = "list_studios" | "get_order" | "submit_rework";

export interface McpToolSummary {
  name: string;
  description: string;
}

export interface McpJsonRpcResponse<T = unknown> {
  jsonrpc: "2.0";
  id: number | string;
  result?: T;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpToolsListResult {
  tools: Array<{
    name: string;
    description?: string;
    inputSchema?: Record<string, unknown>;
  }>;
}

export interface McpToolCallResult {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: unknown;
  isError?: boolean;
}

export interface HumanGateSpec {
  scope: string;
  surface: string;
}

/** Server-enforced non-delegable human approval gates hidden from agent MCP tools/list. */
export const SERVER_HUMAN_GATES: readonly HumanGateSpec[] = [
  { scope: "human:approve_spend", surface: "Paid Spend Gate" },
  { scope: "human:approve_dailies", surface: "Dailies Release" },
  { scope: "human:approve_launch", surface: "Channel Launch" },
  { scope: "human:approve_first_five", surface: "First-5 Publish" },
  { scope: "human:public_reply", surface: "Public Reply" },
];

const SANDBOX_MCP_TOOLS: readonly McpToolSummary[] = [
  { name: "list_studios", description: "List registered Production House studios." },
  { name: "get_order", description: "Inspect status and metadata for an existing production order." },
  { name: "submit_order", description: "Commission an atomic or composite multi-studio ProductionOrder." },
  { name: "submit_rework", description: "Request P0 surgical rework for a specific step key." },
];

const GUIDED_TOOL_LABELS: Readonly<Record<GuidedMcpToolName, string>> = {
  list_studios: "list_studios",
  get_order: "get_order",
  submit_rework: "submit_rework",
};

const QUICK_ROUTES: readonly { to: string; label: string }[] = [
  { to: "/", label: "Home" },
  { to: "/dailies", label: "Dailies" },
  { to: "/studios", label: "Studios" },
  { to: "/farm", label: "Farm" },
  { to: "/publish", label: "Publish" },
  { to: "/design-system", label: "Design System" },
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STEP_KEY_RE = /^[a-z0-9][a-z0-9_-]*$/;

let rpcCounter = 1;

function nextRpcId(): number {
  rpcCounter += 1;
  return rpcCounter;
}

function formatBearer(raw: string): string {
  const trimmed = raw.trim();
  return /^bearer\s+/i.test(trimmed) ? trimmed : `Bearer ${trimmed}`;
}

function parseSseJsonPayload(rawText: string): unknown {
  const lines = rawText.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i] ?? "";
    if (line.startsWith("data:")) {
      const payload = line.slice(5).trim();
      if (payload) {
        return JSON.parse(payload);
      }
    }
  }
  return JSON.parse(rawText);
}

/** Execute a typed JSON-RPC 2.0 request against FastMCP at `/mcp/`. */
export async function callMcpJsonRpc<T>(
  method: "tools/list" | "tools/call",
  params: Record<string, unknown>,
  options: {
    token: string;
    endpoint?: string;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  },
): Promise<McpJsonRpcResponse<T>> {
  const endpoint = options.endpoint ?? "/mcp/";
  const fetchFn = options.fetchImpl ?? fetch;

  const response = await fetchFn(endpoint, {
    method: "POST",
    headers: {
      Authorization: formatBearer(options.token),
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextRpcId(),
      method,
      params,
    }),
    signal: options.signal,
  });

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  const rawText = await response.text().catch(() => "");

  let parsed: unknown = null;
  if (rawText.trim().length > 0) {
    try {
      parsed = contentType.includes("text/event-stream")
        ? parseSseJsonPayload(rawText)
        : JSON.parse(rawText);
    } catch {
      parsed = rawText;
    }
  }

  if (!response.ok) {
    const detail =
      typeof parsed === "object" && parsed !== null && "detail" in parsed
        ? String((parsed as { detail: unknown }).detail)
        : rawText.trim() || `MCP request failed with HTTP ${response.status}`;
    throw new ApiError({
      status: response.status,
      code: `mcp_http_${response.status}`,
      detail,
      endpoint,
      body: parsed,
    });
  }

  return parsed as McpJsonRpcResponse<T>;
}

interface ToolReceipt {
  toolName: GuidedMcpToolName;
  mode: "live" | "sandbox";
  ok: boolean;
  latencyMs: number;
  payload: unknown;
}

function buildSandboxReceipt(
  toolName: GuidedMcpToolName,
  args: Record<string, unknown>,
): unknown {
  if (toolName === "list_studios") {
    return {
      mode: "sandbox_preview",
      studios: [
        {
          id: "00000000-0000-4000-8000-000000000101",
          slug: "faceless-explainer",
          display_name: "Faceless Explainer Studio",
          studio_role: "turnkey",
          status: "active",
        },
        {
          id: "00000000-0000-4000-8000-000000000102",
          slug: "still-atelier",
          display_name: "Still Atelier Studio",
          studio_role: "generator",
          status: "active",
        },
      ],
    };
  }
  if (toolName === "get_order") {
    return {
      mode: "sandbox_preview",
      id: String(args.order_id ?? ""),
      client_id: "lumen-social",
      status: "queued",
      priority: 1,
    };
  }
  return {
    mode: "sandbox_preview",
    order_id: String(args.order_id ?? ""),
    target_step_key: String(args.target_step_key ?? ""),
    rewound_task_ids: ["00000000-0000-4000-8000-000000000901"],
  };
}

export interface ShowrunnerDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTool?: GuidedMcpToolName;
  onNavigate: (to: string) => void;
}

export function ShowrunnerDrawer({
  open,
  onOpenChange,
  initialTool = "list_studios",
  onNavigate,
}: ShowrunnerDrawerProps) {
  const {
    studioToken,
    actor,
    isAuthenticated,
    isSandboxPreview,
    openSessionModal,
  } = useAuth();
  const { showToast } = useToast();

  const [selectedTool, setSelectedTool] = useState<GuidedMcpToolName>(initialTool);
  const [liveTools, setLiveTools] = useState<McpToolSummary[] | null>(null);
  const [toolsLoading, setToolsLoading] = useState(false);
  const [toolsError, setToolsError] = useState<string | null>(null);

  // Sync selected tool when parent triggers a specific guided tool on open.
  const [prevInitialTool, setPrevInitialTool] = useState<GuidedMcpToolName>(initialTool);
  if (initialTool !== prevInitialTool) {
    setPrevInitialTool(initialTool);
    setSelectedTool(initialTool);
  }

  const refreshTools = useCallback(async () => {
    if (!isAuthenticated || !studioToken) {
      return;
    }
    setToolsLoading(true);
    setToolsError(null);
    try {
      const resp = await callMcpJsonRpc<McpToolsListResult>("tools/list", {}, { token: studioToken });
      if (resp.error) {
        setToolsError(`JSON-RPC ${resp.error.code}: ${resp.error.message}`);
        return;
      }
      const listed = (resp.result?.tools ?? []).map((t) => ({
        name: t.name,
        description: t.description ?? "",
      }));
      setLiveTools(listed);
    } catch (err) {
      setToolsError(err instanceof Error ? err.message : "Failed to load /mcp tools/list");
    } finally {
      setToolsLoading(false);
    }
  }, [isAuthenticated, studioToken]);

  useEffect(() => {
    if (!open || !isAuthenticated || !studioToken) return;
    let active = true;
    const controller = new AbortController();

    callMcpJsonRpc<McpToolsListResult>(
      "tools/list",
      {},
      { token: studioToken, signal: controller.signal },
    )
      .then((resp) => {
        if (!active) return;
        if (resp.error) {
          setToolsError(`JSON-RPC ${resp.error.code}: ${resp.error.message}`);
          return;
        }
        setToolsError(null);
        setLiveTools(
          (resp.result?.tools ?? []).map((t) => ({
            name: t.name,
            description: t.description ?? "",
          })),
        );
      })
      .catch((err: unknown) => {
        if (!active || controller.signal.aborted) return;
        setToolsError(err instanceof Error ? err.message : "Failed to load /mcp tools/list");
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [open, isAuthenticated, studioToken]);

  const displayedTools = isAuthenticated ? (liveTools ?? []) : SANDBOX_MCP_TOOLS;
  const actorGates = useMemo(() => new Set(actor?.human_gates ?? []), [actor?.human_gates]);

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title="Showrunner /mcp Console"
      description="Inspect active scoped JWT authority, server-enforced Human Gate Wall, and invoke non-gated /mcp tools."
      className="showrunner-drawer"
    >
      <div className="showrunner-stack">
        {/* Quick Route Jump Bar */}
        <section className="showrunner-section" aria-label="Quick navigation">
          <div className="showrunner-section-head">
            <span className="showrunner-section-title">
              <TerminalIcon size={16} />
              Quick Jump
            </span>
            <span className="lumen-keycap">Cmd+K</span>
          </div>
          <div className="showrunner-jump-grid">
            {QUICK_ROUTES.map((route) => (
              <Button
                key={route.to}
                variant="outline"
                size="sm"
                onClick={() => {
                  onOpenChange(false);
                  onNavigate(route.to);
                }}
              >
                {route.label}
              </Button>
            ))}
          </div>
        </section>

        {/* Active Scoped JWT Manifest */}
        <section
          className="showrunner-section"
          aria-label="Active Scoped JWT Manifest"
          data-testid="jwt-manifest"
        >
          <div className="showrunner-section-head">
            <span className="showrunner-section-title">
              {isAuthenticated ? <UnlockIcon size={16} /> : <LockIcon size={16} />}
              Active Scoped JWT Manifest
            </span>
            <Button variant="glass" size="sm" onClick={openSessionModal}>
              {isAuthenticated ? "Switch Token" : "Connect Session"}
            </Button>
          </div>

          {isSandboxPreview ? (
            <StatusChip tone="caution" label={SANDBOX_PREVIEW_LABEL} />
          ) : null}

          <div className="showrunner-manifest-grid">
            <div className="showrunner-manifest-cell">
              <span
                className="lumen-mono"
                style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}
              >
                ACTOR ID
              </span>
              <span className="lumen-mono" style={{ fontWeight: 600 }}>
                {actor ? actor.actor_id : "sandbox-preview"}
              </span>
            </div>
            <div className="showrunner-manifest-cell">
              <span
                className="lumen-mono"
                style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}
              >
                ACTOR KIND
              </span>
              <StatusChip
                tone={actor?.actor_kind === "human" ? "ok" : isAuthenticated ? "active" : "caution"}
                label={actor ? actor.actor_kind : "disconnected"}
                mono
              />
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}>
            <span
              className="lumen-mono"
              style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}
            >
              ACTIVE SCOPES
            </span>
            <div className="showrunner-scope-list">
              {actor && actor.scopes.length > 0 ? (
                actor.scopes.map((scope) => (
                  <Pill
                    key={scope}
                    mono
                    tone={scope.startsWith("human:") ? "ok" : "active"}
                  >
                    {scope}
                  </Pill>
                ))
              ) : (
                <Pill mono tone="neutral">
                  {isAuthenticated ? "no-scopes" : "sandbox:read-only"}
                </Pill>
              )}
            </div>
          </div>
        </section>

        {/* Visually Red-Locked Server-Side Human Gate Wall */}
        <section
          className="showrunner-gate-wall"
          aria-label="Server-Side Human Gate Wall"
          data-testid="human-gate-wall"
        >
          <div className="showrunner-section-head">
            <span className="showrunner-section-title" style={{ color: "var(--signal-alarm)" }}>
              <ShieldIcon size={16} />
              Server-Side Human Gate Wall
            </span>
            <StatusChip tone="alarm" label="HIDDEN FROM agent tools/list" mono />
          </div>
          <p style={{ fontSize: "var(--p-text-label)", color: "var(--ink-secondary)" }}>
            Agent and worker JWTs are cryptographically refused human scopes at token verification
            and stripped server-side before FastMCP returns <code>tools/list</code>.
          </p>
          <ul className="showrunner-gate-list">
            {SERVER_HUMAN_GATES.map((gate) => {
              const verifiedOnHuman = actor?.actor_kind === "human" && actorGates.has(gate.scope);
              return (
                <li key={gate.scope} className="showrunner-gate-item">
                  <span className="showrunner-gate-name lumen-mono">
                    <LockIcon size={14} />
                    {gate.scope}
                  </span>
                  <span className="showrunner-gate-note">
                    {verifiedOnHuman ? `${gate.surface} · Human JWT present` : `${gate.surface} · Locked`}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>

        {/* Live / Sandbox MCP tools/list Catalog */}
        <section
          className="showrunner-section"
          aria-label="MCP Tools Catalog"
          data-testid="mcp-tools-catalog"
        >
          <div className="showrunner-section-head">
            <span className="showrunner-section-title">
              <TerminalIcon size={16} />
              /mcp tools/list
            </span>
            {isAuthenticated ? (
              <Button
                variant="ghost"
                size="sm"
                loading={toolsLoading}
                leadingIcon={<RefreshIcon size={14} />}
                onClick={() => void refreshTools()}
              >
                Refresh
              </Button>
            ) : (
              <Pill mono tone="caution">
                Sandbox Catalog
              </Pill>
            )}
          </div>

          {toolsError ? (
            <div role="alert" className="showrunner-error">
              {toolsError}
            </div>
          ) : null}

          <div className="showrunner-catalog-list">
            {displayedTools.length === 0 ? (
              <p style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
                No tools returned yet for this bearer session.
              </p>
            ) : (
              displayedTools.map((tool) => (
                <div key={tool.name} className="showrunner-catalog-row">
                  <span className="lumen-mono" style={{ fontWeight: 600, fontSize: "var(--p-text-label)" }}>
                    {tool.name}
                  </span>
                  <span style={{ fontSize: "var(--p-text-label)", color: "var(--ink-secondary)" }}>
                    {tool.description}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Guided Runner for Non-Gated Tools */}
        <GuidedToolRunner
          key={`${selectedTool}:${isAuthenticated ? studioToken ?? "live" : "sandbox"}`}
          toolName={selectedTool}
          onSelectTool={setSelectedTool}
          isAuthenticated={isAuthenticated}
          studioToken={studioToken}
          onCopied={() =>
            showToast({
              title: "Receipt copied",
              description: "Formatted /mcp JSON-RPC output copied to clipboard.",
            })
          }
        />
      </div>
    </Drawer>
  );
}

interface GuidedToolRunnerProps {
  toolName: GuidedMcpToolName;
  onSelectTool: (tool: GuidedMcpToolName) => void;
  isAuthenticated: boolean;
  studioToken: string | null;
  onCopied: () => void;
}

function GuidedToolRunner({
  toolName,
  onSelectTool,
  isAuthenticated,
  studioToken,
  onCopied,
}: GuidedToolRunnerProps) {
  const [orderId, setOrderId] = useState("00000000-0000-4000-8000-000000000001");
  const [targetStepKey, setTargetStepKey] = useState("finish_step");
  const [note, setNote] = useState("Tighten cover framing and audio level");
  const [idempotencyKey, setIdempotencyKey] = useState("rework-console-001");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [receipt, setReceipt] = useState<ToolReceipt | null>(null);

  const buildValidatedArguments = (): Record<string, unknown> | null => {
    if (toolName === "list_studios") {
      return {};
    }

    const trimmedOrderId = orderId.trim();
    if (!UUID_RE.test(trimmedOrderId)) {
      setValidationError("order_id must be a valid UUID (e.g. 00000000-0000-4000-8000-000000000001).");
      return null;
    }

    if (toolName === "get_order") {
      return { order_id: trimmedOrderId };
    }

    const trimmedStep = targetStepKey.trim();
    if (!STEP_KEY_RE.test(trimmedStep)) {
      setValidationError("target_step_key must match lowercase slug pattern ^[a-z0-9][a-z0-9_-]*$.");
      return null;
    }
    const trimmedNote = note.trim();
    if (!trimmedNote) {
      setValidationError("note must not be empty for surgical rework.");
      return null;
    }
    const trimmedKey = idempotencyKey.trim();
    if (!trimmedKey) {
      setValidationError("idempotency_key must not be empty.");
      return null;
    }

    return {
      order_id: trimmedOrderId,
      target_step_key: trimmedStep,
      note: trimmedNote,
      idempotency_key: trimmedKey,
    };
  };

  const previewJson = useMemo(() => {
    if (toolName === "list_studios") return JSON.stringify({}, null, 2);
    if (toolName === "get_order") return JSON.stringify({ order_id: orderId.trim() }, null, 2);
    return JSON.stringify(
      {
        order_id: orderId.trim(),
        target_step_key: targetStepKey.trim(),
        note: note.trim(),
        idempotency_key: idempotencyKey.trim(),
      },
      null,
      2,
    );
  }, [idempotencyKey, note, orderId, targetStepKey, toolName]);

  const handleRun = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setValidationError(null);
    const args = buildValidatedArguments();
    if (!args) return;

    playSound("select");
    const started = typeof performance !== "undefined" ? performance.now() : Date.now();

    if (!isAuthenticated || !studioToken) {
      const elapsed = Math.max(
        1,
        Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - started),
      );
      setReceipt({
        toolName,
        mode: "sandbox",
        ok: true,
        latencyMs: elapsed,
        payload: buildSandboxReceipt(toolName, args),
      });
      return;
    }

    setRunning(true);
    try {
      const resp = await callMcpJsonRpc<McpToolCallResult>(
        "tools/call",
        { name: toolName, arguments: args },
        { token: studioToken },
      );
      const elapsed = Math.max(
        1,
        Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - started),
      );

      if (resp.error) {
        setReceipt({
          toolName,
          mode: "live",
          ok: false,
          latencyMs: elapsed,
          payload: resp.error,
        });
        return;
      }

      const result = resp.result;
      const isError = Boolean(result?.isError);
      let normalizedPayload: unknown = result?.structuredContent ?? result;
      if (result?.structuredContent === undefined && result?.content?.length) {
        const firstText = result.content[0]?.text;
        if (firstText) {
          try {
            normalizedPayload = JSON.parse(firstText);
          } catch {
            normalizedPayload = firstText;
          }
        }
      }
      setReceipt({
        toolName,
        mode: "live",
        ok: !isError,
        latencyMs: elapsed,
        payload: normalizedPayload,
      });
    } catch (err) {
      const elapsed = Math.max(
        1,
        Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - started),
      );
      setReceipt({
        toolName,
        mode: "live",
        ok: false,
        latencyMs: elapsed,
        payload: {
          error: err instanceof Error ? err.message : "MCP tools/call failed",
        },
      });
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="showrunner-section" aria-label="Guided MCP Tool Runner">
      <div className="showrunner-section-head">
        <span className="showrunner-section-title">
          <PlayIcon size={16} />
          Guided /mcp Tool Runner
        </span>
        <Pill mono tone={isAuthenticated ? "ok" : "caution"}>
          {isAuthenticated ? "POST /mcp/" : "Sandbox Dry Run"}
        </Pill>
      </div>

      <div className="showrunner-tool-tabs" role="group" aria-label="Select guided MCP tool">
        {(Object.keys(GUIDED_TOOL_LABELS) as GuidedMcpToolName[]).map((name) => (
          <FilterChip
            key={name}
            pressed={toolName === name}
            onPressedChange={() => {
              playSound("select");
              onSelectTool(name);
            }}
          >
            {GUIDED_TOOL_LABELS[name]}
          </FilterChip>
        ))}
      </div>

      <form className="showrunner-form" onSubmit={handleRun}>
        {toolName === "get_order" || toolName === "submit_rework" ? (
          <label className="showrunner-field" htmlFor="mcp-order-id">
            <span className="showrunner-field-label lumen-mono">
              <span>order_id (UUID)</span>
              <span>required</span>
            </span>
            <input
              id="mcp-order-id"
              type="text"
              value={orderId}
              onChange={(e) => setOrderId(e.target.value)}
              className="shell-input"
              placeholder="00000000-0000-4000-8000-000000000001"
            />
          </label>
        ) : null}

        {toolName === "submit_rework" ? (
          <>
            <label className="showrunner-field" htmlFor="mcp-step-key">
              <span className="showrunner-field-label lumen-mono">
                <span>target_step_key</span>
                <span>slug</span>
              </span>
              <input
                id="mcp-step-key"
                type="text"
                value={targetStepKey}
                onChange={(e) => setTargetStepKey(e.target.value)}
                className="shell-input"
                placeholder="finish_step"
              />
            </label>

            <label className="showrunner-field" htmlFor="mcp-rework-note">
              <span className="showrunner-field-label lumen-mono">
                <span>note</span>
                <span>P0 instruction</span>
              </span>
              <textarea
                id="mcp-rework-note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="showrunner-textarea"
                placeholder="Describe surgical rework delta..."
              />
            </label>

            <label className="showrunner-field" htmlFor="mcp-idempotency-key">
              <span className="showrunner-field-label lumen-mono">
                <span>idempotency_key</span>
                <span>unique</span>
              </span>
              <input
                id="mcp-idempotency-key"
                type="text"
                value={idempotencyKey}
                onChange={(e) => setIdempotencyKey(e.target.value)}
                className="shell-input"
                placeholder="rework-console-001"
              />
            </label>
          </>
        ) : null}

        <div className="showrunner-field">
          <span className="showrunner-field-label lumen-mono">
            <span>JSON-RPC arguments payload</span>
            <span>{toolName}</span>
          </span>
          <pre className="showrunner-receipt-pre lumen-mono">{previewJson}</pre>
        </div>

        {validationError ? (
          <div role="alert" className="showrunner-error">
            {validationError}
          </div>
        ) : null}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: "var(--p-space-2)" }}>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            loading={running}
            leadingIcon={<PlayIcon size={14} />}
          >
            Run {toolName}
          </Button>
        </div>
      </form>

      {receipt ? (
        <div className="showrunner-receipt-box" data-testid="mcp-tool-receipt">
          <div className="showrunner-section-head">
            <StatusChip
              tone={receipt.mode === "sandbox" ? "caution" : receipt.ok ? "ok" : "alarm"}
              label={
                receipt.mode === "sandbox"
                  ? `Sandbox Receipt · ${receipt.toolName}`
                  : receipt.ok
                    ? `OK · ${receipt.toolName} (${receipt.latencyMs}ms)`
                    : `Error · ${receipt.toolName}`
              }
              mono
            />
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={<CopyIcon size={14} />}
              onClick={() => {
                const text = JSON.stringify(receipt.payload, null, 2);
                if (typeof navigator !== "undefined" && navigator.clipboard) {
                  void navigator.clipboard.writeText(text);
                }
                onCopied();
              }}
            >
              Copy JSON
            </Button>
          </div>
          <pre className="showrunner-receipt-pre lumen-mono">
            {JSON.stringify(receipt.payload, null, 2)}
          </pre>
        </div>
      ) : null}
    </section>
  );
}
