import {
  ArrowRightIcon,
  Button,
  Card,
  ClockIcon,
  FilmIcon,
  FocalPill,
  LayersIcon,
  LockIcon,
  Meter,
  Pill,
  PlayIcon,
  ServerIcon,
  SlidersIcon,
  StatusChip,
  Tabs,
  TerminalIcon,
  type TabItem,
} from "@lumen/design-system";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useNavigate } from "react-router-dom";

import { SANDBOX_PREVIEW_LABEL, useAuth } from "../api/auth";
import { isSocialUnconfiguredError, queryKeys, socialApi, studioApi } from "../api/client";
import { selectConsoleIncidents } from "../api/incidents";
import type { SocialChannelSummary, StudioSummary } from "../api/types";
import { navigateWithViewTransition, useAppShell } from "../shell/AppShell";
import "./home.css";

const SANDBOX_STUDIOS: readonly StudioSummary[] = [
  {
    id: "sandbox-studio-1",
    slug: "faceless-explainer",
    display_name: "Faceless Explainer Studio",
    engine_plugin: "faceless-explainer",
    studio_role: "turnkey",
    active_revision_id: "rev-004",
    status: "active",
  },
  {
    id: "sandbox-studio-2",
    slug: "still-atelier",
    display_name: "Still Atelier Studio",
    engine_plugin: "still-generator",
    studio_role: "generator",
    active_revision_id: "rev-012",
    status: "active",
  },
  {
    id: "sandbox-studio-3",
    slug: "finishing-suite",
    display_name: "Finishing & Audio Suite",
    engine_plugin: "finishing-assembler",
    studio_role: "assembler",
    active_revision_id: "rev-007",
    status: "active",
  },
];

const SANDBOX_CHANNELS: readonly SocialChannelSummary[] = [
  {
    id: "sandbox-ch-1",
    slug: "pointstat",
    display_name: "Pointstat",
    platform: "youtube_shorts",
    status: "active",
    published_count: 14,
  },
  {
    id: "sandbox-ch-2",
    slug: "spacecount",
    display_name: "Spacecount",
    platform: "youtube_shorts",
    status: "active",
    published_count: 11,
  },
  {
    id: "sandbox-ch-3",
    slug: "cardboard-cents",
    display_name: "Cardboard Cents",
    platform: "youtube_shorts",
    status: "first_five_gate",
    published_count: 3,
  },
];

function formatIstSlot(isoTimestamp: string | null | undefined): string {
  if (!isoTimestamp) return "19:00 IST window";
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) return "19:00 IST window";
  try {
    const formatted = new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(parsed);
    return `${formatted} IST`;
  } catch {
    return "19:00 IST window";
  }
}

export function HomePage() {
  const navigate = useNavigate();
  const { isAuthenticated, isSandboxPreview, openSessionModal } = useAuth();
  const { openShowrunner } = useAppShell();

  const ordersQuery = useQuery({
    queryKey: queryKeys.orders({ limit: 50 }),
    queryFn: ({ signal }) => studioApi.listOrders({ limit: 50 }, { signal }),
    enabled: isAuthenticated,
    staleTime: 15_000,
  });

  const studiosQuery = useQuery({
    queryKey: queryKeys.studios,
    queryFn: ({ signal }) => studioApi.listStudios({ signal }),
    enabled: isAuthenticated,
    staleTime: 30_000,
  });

  const farmQuery = useQuery({
    queryKey: queryKeys.farmStatus,
    queryFn: ({ signal }) => studioApi.getFarmStatus({ signal }),
    enabled: isAuthenticated,
    staleTime: 15_000,
  });

  const routesQuery = useQuery({
    queryKey: queryKeys.agentRoutes(),
    queryFn: ({ signal }) => studioApi.getAgentRoutes(undefined, { signal }),
    enabled: isAuthenticated,
    staleTime: 30_000,
  });

  const costsQuery = useQuery({
    queryKey: queryKeys.costsSummary(50),
    queryFn: ({ signal }) => studioApi.getCostsSummary(50, { signal }),
    enabled: isAuthenticated,
    staleTime: 30_000,
  });

  const channelsQuery = useQuery({
    queryKey: queryKeys.socialChannels,
    queryFn: ({ signal }) => socialApi.listChannels({ signal }),
    enabled: isAuthenticated,
    retry: false,
    staleTime: 60_000,
  });

  const socialUnconfigured =
    isAuthenticated && isSocialUnconfiguredError(channelsQuery.error);

  const summary = useMemo(
    () =>
      selectConsoleIncidents({
        orders: ordersQuery.data,
        farmStatus: farmQuery.data,
        agentRoutes: routesQuery.data,
        socialUnconfigured,
      }),
    [farmQuery.data, ordersQuery.data, routesQuery.data, socialUnconfigured],
  );

  const orders = ordersQuery.data ?? [];
  const workers = farmQuery.data?.workers ?? [];
  const gates = farmQuery.data?.resource_gates ?? [];
  const studios = isAuthenticated ? (studiosQuery.data ?? []) : SANDBOX_STUDIOS;
  const channels = isAuthenticated
    ? (channelsQuery.data ?? [])
    : SANDBOX_CHANNELS;

  const awakeWorkers = workers.filter((w) => w.status === "awake").length;
  const totalSlots = workers.reduce(
    (sum, w) => sum + Object.values(w.slots_total).reduce((a, b) => a + b, 0),
    0,
  );
  const usedSlots = workers.reduce(
    (sum, w) => sum + Object.values(w.slots_used).reduce((a, b) => a + b, 0),
    0,
  );

  const p0Builds = orders.filter(
    (order) => order.priority === 0 || order.status === "reworking",
  ).length;
  const activeOrders = orders.filter(
    (order) =>
      order.status === "queued" ||
      order.status === "running" ||
      order.status === "judging" ||
      order.status === "reworking",
  ).length;

  const nextDeadlineIso = orders
    .map((order) => order.deadline_at)
    .filter((d): d is string => Boolean(d))
    .sort()[0];
  const nextAirIst = formatIstSlot(nextDeadlineIso);

  const waitingSpendCount = orders.filter(
    (order) => order.status === "waiting_spend_approval",
  ).length;
  const gatesWaitingCount = Math.max(
    summary.incidents.length,
    waitingSpendCount + gates.length,
  );

  const greetingHeading =
    summary.mood === "alert"
      ? `Gishant — ${gatesWaitingCount} gate(s) waiting`
      : summary.mood === "rendering"
        ? `Gishant — ${summary.activeRenderCount} render(s) running`
        : "Gishant — all lanes calm";

  const greetingSubtitle =
    summary.mood === "alert"
      ? "Review paused resource gates or human spend approvals before the next IST slot cutoff."
      : summary.mood === "rendering"
        ? "Production nodes are actively rendering queued steps with fenced PG19 leases."
        : isSandboxPreview
          ? "Darkroom preview active. Connect an operator bearer JWT to stream live PG19 orders, farm status, and /mcp tools."
          : "All farm nodes, studios, and release queues are healthy across the current IST schedule.";

  const totalUsd = costsQuery.data?.total_usd ?? "0.000000";

  const showcaseTabs: readonly TabItem[] = [
    {
      value: "studios",
      label: `Studios (${studios.length})`,
      content: (
        <div className="home-showcase-grid" data-testid="showcase-studios">
          {studios.length === 0 ? (
            <Card variant="panel">
              <p style={{ color: "var(--ink-secondary)" }}>
                No studios registered yet. Register your first studio via{" "}
                <span className="lumen-mono">POST /api/v1/studios</span>.
              </p>
            </Card>
          ) : (
            studios.map((studio) => (
              <Card key={studio.id} variant="panel" className="home-entity-card">
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "var(--p-space-2)",
                      flexWrap: "wrap",
                    }}
                  >
                    <StatusChip
                      tone={studio.status === "active" ? "ok" : "neutral"}
                      label={studio.studio_role}
                      mono
                    />
                    {isSandboxPreview ? (
                      <Pill mono tone="caution">
                        Sandbox
                      </Pill>
                    ) : null}
                  </div>
                  <h3 style={{ fontSize: "var(--p-text-title)", fontWeight: 600 }}>
                    {studio.display_name}
                  </h3>
                  <span
                    className="lumen-mono"
                    style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}
                  >
                    {studio.slug} · {studio.engine_plugin}
                  </span>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  trailingIcon={<ArrowRightIcon size={14} />}
                  onClick={() => navigateWithViewTransition(navigate, "/studios")}
                >
                  Open Studio Bible
                </Button>
              </Card>
            ))
          )}
        </div>
      ),
    },
    {
      value: "channels",
      label: `Channels (${socialUnconfigured ? "503" : channels.length})`,
      content: socialUnconfigured ? (
        <Card variant="elevated" data-testid="showcase-channels-unconfigured">
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}>
            <StatusChip tone="caution" label="Social Plane Unconfigured (503)" />
            <p style={{ color: "var(--ink-secondary)", maxWidth: "66ch" }}>
              Configure <span className="lumen-mono">LUMEN_SOCIAL_UPSTREAM_URL</span> on the
              Studio API to populate channel rosters, booked slots, and Dailies publishing
              telemetry through <span className="lumen-mono">/api/social/api/v1/*</span>.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            trailingIcon={<ArrowRightIcon size={14} />}
            onClick={() => navigateWithViewTransition(navigate, "/publish")}
          >
            Inspect Publish &amp; Measure
          </Button>
        </Card>
      ) : (
        <div className="home-showcase-grid" data-testid="showcase-channels">
          {channels.length === 0 ? (
            <Card variant="panel">
              <p style={{ color: "var(--ink-secondary)" }}>
                No channels returned from the Social plane yet.
              </p>
            </Card>
          ) : (
            channels.map((channel) => {
              const firstFive = (channel.published_count ?? 0) < 5;
              return (
                <Card key={channel.id} variant="panel" className="home-entity-card">
                  <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "var(--p-space-2)",
                        flexWrap: "wrap",
                      }}
                    >
                      <StatusChip
                        tone={firstFive ? "caution" : "ok"}
                        label={firstFive ? "First-5 Gate" : channel.status}
                      />
                      {isSandboxPreview ? (
                        <Pill mono tone="caution">
                          Sandbox
                        </Pill>
                      ) : null}
                    </div>
                    <h3 style={{ fontSize: "var(--p-text-title)", fontWeight: 600 }}>
                      {channel.display_name}
                    </h3>
                    <span
                      className="lumen-mono"
                      style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}
                    >
                      {channel.slug} · {channel.platform} · {channel.published_count ?? 0} published
                    </span>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    trailingIcon={<ArrowRightIcon size={14} />}
                    onClick={() => navigateWithViewTransition(navigate, "/publish")}
                  >
                    Open Slot Schedule
                  </Button>
                </Card>
              );
            })
          )}
        </div>
      ),
    },
    {
      value: "quick-actions",
      label: "Quick Actions",
      content: (
        <div className="home-showcase-grid" data-testid="showcase-quick-actions">
          <Card variant="panel" className="home-entity-card">
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}>
              <Pill mono tone="active">
                /mcp tools/call
              </Pill>
              <h3 style={{ fontSize: "var(--p-text-title)", fontWeight: 600 }}>
                Run Showrunner Tool
              </h3>
              <p style={{ color: "var(--ink-secondary)", fontSize: "var(--p-text-label)" }}>
                Execute <span className="lumen-mono">list_studios</span>,{" "}
                <span className="lumen-mono">get_order</span>, or{" "}
                <span className="lumen-mono">submit_rework</span> with live JWT scope receipts.
              </p>
            </div>
            <Button
              variant="primary"
              size="sm"
              leadingIcon={<PlayIcon size={14} />}
              onClick={() => openShowrunner("list_studios")}
            >
              Open Showrunner /mcp
            </Button>
          </Card>

          <Card variant="panel" className="home-entity-card">
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}>
              <Pill mono tone={isSandboxPreview ? "caution" : "ok"}>
                {isSandboxPreview ? "Disconnected" : "Live Bearer"}
              </Pill>
              <h3 style={{ fontSize: "var(--p-text-title)", fontWeight: 600 }}>
                Operator Session &amp; Scopes
              </h3>
              <p style={{ color: "var(--ink-secondary)", fontSize: "var(--p-text-label)" }}>
                Attach a verified human bearer JWT in sessionStorage to unlock live PG19 SSE
                streams and human gates.
              </p>
            </div>
            <Button
              variant="outline"
              size="sm"
              leadingIcon={<LockIcon size={14} />}
              onClick={openSessionModal}
            >
              Manage Session
            </Button>
          </Card>

          <Card variant="panel" className="home-entity-card">
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}>
              <Pill mono tone="ok">
                Optical Glass
              </Pill>
              <h3 style={{ fontSize: "var(--p-text-title)", fontWeight: 600 }}>
                Design System Workbench
              </h3>
              <p style={{ color: "var(--ink-secondary)", fontSize: "var(--p-text-label)" }}>
                Inspect Solid, Frosted, and Liquid optical presets, Hold-to-Confirm gates, and the
                28-glyph studio icon set.
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={<SlidersIcon size={14} />}
              onClick={() => navigateWithViewTransition(navigate, "/design-system")}
            >
              Open Workbench
            </Button>
          </Card>
        </div>
      ),
    },
  ];

  return (
    <div className="home-canvas">
      {/* Mood-Aware Greeting + Centered FocalPill Showrunner Command Bar */}
      <section className="home-command-stage" aria-label="Showrunner command bar">
        <StatusChip
          className="home-status-chip"
          data-sandbox={isSandboxPreview ? "true" : undefined}
          tone={
            summary.mood === "alert"
              ? "alarm"
              : summary.mood === "rendering"
                ? "active"
                : isSandboxPreview
                  ? "caution"
                  : "ok"
          }
          label={
            isSandboxPreview
              ? SANDBOX_PREVIEW_LABEL
              : summary.mood === "alert"
                ? `${gatesWaitingCount} Gate(s) Requiring Operator Action`
                : summary.mood === "rendering"
                  ? `Rendering · ${summary.activeRenderCount} Active Lease(s)`
                  : "Calm · All Production Lanes Nominal"
          }
        />

        <h1
          data-page-heading=""
          data-mood-state={summary.mood === "healthy" ? "calm" : summary.mood}
          tabIndex={-1}
          className="home-greeting-title"
        >
          {greetingHeading}
        </h1>

        <p className="home-greeting-subtitle">{greetingSubtitle}</p>

        <button
          type="button"
          className="home-focal-trigger"
          aria-label="Open Showrunner Command Bar (Cmd+K or /)"
          onClick={() => openShowrunner("list_studios")}
        >
          <FocalPill
            className="home-focal-pill"
            leadingIcon={<TerminalIcon size={18} />}
            trailing={
              <span className="home-focal-keycaps" aria-hidden="true">
                <span className="home-focal-keycap">Cmd+K</span>
                <span className="home-focal-keycap">/</span>
              </span>
            }
          >
            Invoke Showrunner /mcp tools or jump to any surface...
          </FocalPill>
        </button>

        <div className="home-quick-chips" role="group" aria-label="Quick command chips">
          <button
            type="button"
            className="home-quick-chip"
            onClick={() => openShowrunner("list_studios")}
          >
            <TerminalIcon size={14} />
            Run list_studios
          </button>
          <button
            type="button"
            className="home-quick-chip"
            onClick={() => openShowrunner("get_order")}
          >
            <PlayIcon size={14} />
            Inspect Order /mcp
          </button>
          <button
            type="button"
            className="home-quick-chip"
            onClick={() => navigateWithViewTransition(navigate, "/dailies")}
          >
            <FilmIcon size={14} />
            Triage Dailies
          </button>
          <button
            type="button"
            className="home-quick-chip"
            onClick={() => navigateWithViewTransition(navigate, "/farm")}
          >
            <ServerIcon size={14} />
            Farm &amp; Gates
          </button>
          <button
            type="button"
            className="home-quick-chip"
            onClick={() => navigateWithViewTransition(navigate, "/studios")}
          >
            <LayersIcon size={14} />
            Studios &amp; Bibles
          </button>
          <button
            type="button"
            className="home-quick-chip"
            onClick={() => navigateWithViewTransition(navigate, "/publish")}
          >
            <ClockIcon size={14} />
            Publish Schedule
          </button>
        </div>
      </section>

      {/* 3 Hero Forecast Cards (Optical Glass + 4-Layer Legibility Ramp + --p-radius-hero) */}
      <section className="home-hero-grid" aria-label="Production forecast cards">
        {/* Hero 1: Dailies Ready */}
        <article className="home-hero-card" data-surface="panel" data-hero="dailies">
          <div className="home-hero-backdrop" aria-hidden="true" />
          <div className="home-hero-ramp" aria-hidden="true" />

          <div className="home-hero-top">
            <StatusChip
              tone={waitingSpendCount > 0 ? "caution" : "ok"}
              label={
                isSandboxPreview
                  ? "Sandbox Queue"
                  : waitingSpendCount > 0
                    ? `${waitingSpendCount} Spend Gate`
                    : "Ready for Review"
              }
            />
            <Pill mono tone="neutral">
              <ClockIcon size={13} />
              Next air: {nextAirIst}
            </Pill>
          </div>

          <div className="home-hero-bottom">
            <div className="home-hero-metric lumen-mono">
              {isAuthenticated ? `${summary.pendingDailiesCount} ready` : "3 preview"}
            </div>
            <h2 className="home-hero-title">Dailies Ready</h2>
            <p className="home-hero-detail">
              Episode-grouped deliverables with frozen QA SHA-256 digests and IST air countdowns.
            </p>
            <div className="home-hero-footer">
              <span className="lumen-mono home-hero-detail">
                {isAuthenticated ? `${orders.length} total tracked` : "Live API disconnected"}
              </span>
              <Button
                variant="glass"
                size="sm"
                trailingIcon={<ArrowRightIcon size={14} />}
                onClick={() => navigateWithViewTransition(navigate, "/dailies")}
              >
                Open Dailies
              </Button>
            </div>
          </div>
        </article>

        {/* Hero 2: Farm & Nodes */}
        <article className="home-hero-card" data-surface="panel" data-hero="farm">
          <div className="home-hero-backdrop" aria-hidden="true" />
          <div className="home-hero-ramp" aria-hidden="true" />

          <div className="home-hero-top">
            <StatusChip
              tone={gates.length > 0 ? "alarm" : "ok"}
              label={
                isSandboxPreview
                  ? "2 / 2 Preview Nodes"
                  : gates.length > 0
                    ? `${gates.length} Gate(s) Paused`
                    : "Dispatch Nominal"
              }
            />
            <Pill mono tone="active">
              <ServerIcon size={13} />
              PG19 Farm
            </Pill>
          </div>

          <div className="home-hero-bottom">
            <div className="home-hero-metric lumen-mono">
              {isAuthenticated ? `${awakeWorkers} / ${workers.length} awake` : "2 / 2 awake"}
            </div>
            <h2 className="home-hero-title">Farm &amp; Nodes</h2>
            <Meter
              label="Active Slot Utilization"
              value={isAuthenticated ? usedSlots : 3}
              max={isAuthenticated ? Math.max(1, totalSlots) : 8}
              segments={8}
              tone={gates.length > 0 ? "alarm" : summary.activeRenderCount > 0 ? "active" : "ok"}
              readout={
                isAuthenticated
                  ? `${usedSlots} / ${Math.max(0, totalSlots)} slots`
                  : "3 / 8 sandbox"
              }
            />
            <div className="home-hero-footer">
              <span className="lumen-mono home-hero-detail">
                {isAuthenticated
                  ? `${farmQuery.data?.task_counts.queued ?? 0} queued · ${farmQuery.data?.task_counts.running ?? 0} running`
                  : "NIMBY & resource gates"}
              </span>
              <Button
                variant="glass"
                size="sm"
                trailingIcon={<ArrowRightIcon size={14} />}
                onClick={() => navigateWithViewTransition(navigate, "/farm")}
              >
                Inspect Farm
              </Button>
            </div>
          </div>
        </article>

        {/* Hero 3: Active Orders & P0 Builds */}
        <article className="home-hero-card" data-surface="panel" data-hero="orders">
          <div className="home-hero-backdrop" aria-hidden="true" />
          <div className="home-hero-ramp" aria-hidden="true" />

          <div className="home-hero-top">
            <StatusChip
              tone={p0Builds > 0 ? "caution" : "active"}
              label={
                isSandboxPreview
                  ? "P0 Rework Ready"
                  : p0Builds > 0
                    ? `${p0Builds} P0 Build(s)`
                    : "Standard Cadence"
              }
            />
            <Pill mono tone="neutral">
              {isAuthenticated ? `$${totalUsd}` : "$0.00 sandbox"}
            </Pill>
          </div>

          <div className="home-hero-bottom">
            <div className="home-hero-metric lumen-mono">
              {isAuthenticated ? `${activeOrders} active` : "4 active"}
            </div>
            <h2 className="home-hero-title">Active Orders &amp; P0 Builds</h2>
            <p className="home-hero-detail">
              Multi-studio DAG commissions, surgical rework rewinds, and Mode A / Mode B ledger
              spend.
            </p>
            <div className="home-hero-footer">
              <span className="lumen-mono home-hero-detail">
                {isAuthenticated ? `${p0Builds} P0 priority` : "Run /mcp get_order"}
              </span>
              <Button
                variant="glass"
                size="sm"
                leadingIcon={<TerminalIcon size={14} />}
                onClick={() => openShowrunner("get_order")}
              >
                Inspect via /mcp
              </Button>
            </div>
          </div>
        </article>
      </section>

      {/* Pill-Tabbed Showcase Row (Studios / Channels / Quick Actions) */}
      <section className="home-showcase" aria-label="Studios, channels, and quick actions">
        <div className="home-showcase-head">
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-1)" }}>
            <h2 style={{ fontSize: "var(--p-text-section)", fontWeight: 600 }}>
              Portfolio &amp; Surfaces
            </h2>
            <p style={{ color: "var(--ink-secondary)", fontSize: "var(--p-text-label)" }}>
              Live studios, proxied channel roster, and instant Showrunner launchpad.
            </p>
          </div>
          {isSandboxPreview ? (
            <Button variant="primary" size="sm" leadingIcon={<LockIcon size={14} />} onClick={openSessionModal}>
              Connect Live API
            </Button>
          ) : null}
        </div>

        <Tabs
          items={showcaseTabs}
          defaultValue="studios"
          ariaLabel="Home portfolio showcase tabs"
        />
      </section>
    </div>
  );
}
