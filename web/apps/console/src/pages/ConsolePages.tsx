import {
  ArrowRightIcon,
  Button,
  Card,
  ClockIcon,
  FilmIcon,
  LayersIcon,
  LockIcon,
  Pill,
  ServerIcon,
  SlidersIcon,
  StatusChip,
} from "@lumen/design-system";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { SANDBOX_PREVIEW_LABEL, useAuth } from "../api/auth";
import { isSocialUnconfiguredError, queryKeys, socialApi, studioApi } from "../api/client";
import { navigateWithViewTransition } from "../shell/AppShell";

export function HomePage() {
  const navigate = useNavigate();
  const { actor, isAuthenticated, isSandboxPreview, openSessionModal } = useAuth();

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

  const costsQuery = useQuery({
    queryKey: queryKeys.costsSummary(50),
    queryFn: ({ signal }) => studioApi.getCostsSummary(50, { signal }),
    enabled: isAuthenticated,
    staleTime: 30_000,
  });

  const orders = ordersQuery.data ?? [];
  const studios = studiosQuery.data ?? [];
  const workers = farmQuery.data?.workers ?? [];
  const awakeCount = workers.filter((w) => w.status === "awake").length;
  const totalUsd = costsQuery.data?.total_usd ?? "0.000000";

  return (
    <>
      <section style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-3)" }}>
        <div
          style={{
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "space-between",
            gap: "var(--p-space-4)",
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}>
            <h1
              data-page-heading=""
              tabIndex={-1}
              style={{
                fontSize: "var(--p-text-headline)",
                fontWeight: 600,
                lineHeight: 1.3,
                letterSpacing: "-0.02em",
              }}
            >
              Production House Console
            </h1>
            <p style={{ color: "var(--ink-secondary)", maxWidth: "68ch" }}>
              Single darkroom command surface across Dailies QA, Studio revisions, PG19 VFX farm
              nodes, and same-origin Social publishing.
            </p>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "var(--p-space-2)", flexWrap: "wrap" }}>
            {isSandboxPreview ? (
              <Button variant="primary" size="sm" leadingIcon={<LockIcon size={15} />} onClick={openSessionModal}>
                Connect Operator Session
              </Button>
            ) : (
              <StatusChip tone="ok" label={`Operator: ${actor?.actor_id ?? "connected"}`} />
            )}
          </div>
        </div>

        {isSandboxPreview ? (
          <Card variant="elevated">
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "var(--p-space-4)",
                flexWrap: "wrap",
              }}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}>
                <StatusChip tone="caution" label={SANDBOX_PREVIEW_LABEL} />
                <p style={{ color: "var(--ink-secondary)", maxWidth: "66ch" }}>
                  No Studio Bearer token is loaded in sessionStorage. Shell navigation, optical
                  glass presets, and the Design System workbench are live; connect an operator JWT
                  to stream live PG19 orders, farm telemetry, and SSE events.
                </p>
              </div>
              <Button variant="glass" size="sm" onClick={openSessionModal}>
                Open Session Modal
              </Button>
            </div>
          </Card>
        ) : null}
      </section>

      <section className="console-grid-3" aria-label="Production overview metrics">
        <Card variant="panel">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
              ORDERS IN QUEUE
            </span>
            <FilmIcon size={18} />
          </div>
          <div className="lumen-mono" style={{ fontSize: "var(--p-text-headline)", fontWeight: 600 }}>
            {isAuthenticated ? orders.length : "--"}
          </div>
          <Button
            variant="outline"
            size="sm"
            trailingIcon={<ArrowRightIcon size={14} />}
            onClick={() => navigateWithViewTransition(navigate, "/dailies")}
          >
            Open Dailies
          </Button>
        </Card>

        <Card variant="panel">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
              STUDIOS &amp; FARM NODES
            </span>
            <ServerIcon size={18} />
          </div>
          <div className="lumen-mono" style={{ fontSize: "var(--p-text-headline)", fontWeight: 600 }}>
            {isAuthenticated ? `${studios.length} / ${awakeCount} awake` : "--"}
          </div>
          <Button
            variant="outline"
            size="sm"
            trailingIcon={<ArrowRightIcon size={14} />}
            onClick={() => navigateWithViewTransition(navigate, "/farm")}
          >
            Inspect Farm &amp; Agents
          </Button>
        </Card>

        <Card variant="panel">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
              ACTIVE LEDGER SPEND
            </span>
            <ClockIcon size={18} />
          </div>
          <div className="lumen-mono" style={{ fontSize: "var(--p-text-headline)", fontWeight: 600 }}>
            {isAuthenticated ? `$${totalUsd}` : "--"}
          </div>
          <Button
            variant="outline"
            size="sm"
            trailingIcon={<ArrowRightIcon size={14} />}
            onClick={() => navigateWithViewTransition(navigate, "/publish")}
          >
            Open Publish &amp; Measure
          </Button>
        </Card>
      </section>

      <section className="console-grid-2" aria-label="Workspace modules">
        <Card variant="panel">
          <div style={{ display: "flex", alignItems: "center", gap: "var(--p-space-2)" }}>
            <LayersIcon size={18} />
            <h2 style={{ fontSize: "var(--p-text-title)", fontWeight: 600 }}>Studios &amp; Bibles</h2>
            <Pill mono tone="neutral">
              U5
            </Pill>
          </div>
          <p style={{ color: "var(--ink-secondary)" }}>
            Inspect registered generator, assembler, and turnkey studios alongside immutable revision
            contracts and asset URIs.
          </p>
          <Button
            variant="ghost"
            size="sm"
            trailingIcon={<ArrowRightIcon size={14} />}
            onClick={() => navigateWithViewTransition(navigate, "/studios")}
          >
            Open Studios &amp; Bibles
          </Button>
        </Card>

        <Card variant="panel">
          <div style={{ display: "flex", alignItems: "center", gap: "var(--p-space-2)" }}>
            <SlidersIcon size={18} />
            <h2 style={{ fontSize: "var(--p-text-title)", fontWeight: 600 }}>Design System Workbench</h2>
            <Pill mono tone="ok">
              LIVE
            </Pill>
          </div>
          <p style={{ color: "var(--ink-secondary)" }}>
            Calibrate Solid, Frosted, and Liquid optical glass presets, test Hold-to-Confirm gates,
            and inspect all 28 studio icons.
          </p>
          <Button
            variant="ghost"
            size="sm"
            trailingIcon={<ArrowRightIcon size={14} />}
            onClick={() => navigateWithViewTransition(navigate, "/design-system")}
          >
            Open Design System
          </Button>
        </Card>
      </section>
    </>
  );
}

interface PlaceholderRouteProps {
  title: string;
  sliceTag: string;
  description: string;
  metricLabel: string;
  metricValue: string;
  detailNote: string;
}

function PlaceholderSurface({
  title,
  sliceTag,
  description,
  metricLabel,
  metricValue,
  detailNote,
}: PlaceholderRouteProps) {
  const { isSandboxPreview, openSessionModal } = useAuth();

  return (
    <section style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-5)" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "var(--p-space-3)", flexWrap: "wrap" }}>
          <h1
            data-page-heading=""
            tabIndex={-1}
            style={{
              fontSize: "var(--p-text-headline)",
              fontWeight: 600,
              lineHeight: 1.3,
              letterSpacing: "-0.02em",
            }}
          >
            {title}
          </h1>
          <Pill mono tone="active">
            {sliceTag}
          </Pill>
        </div>
        <p style={{ color: "var(--ink-secondary)", maxWidth: "68ch" }}>{description}</p>
      </div>

      <Card variant="panel">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "var(--p-space-4)",
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-1)" }}>
            <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
              {metricLabel}
            </span>
            <span className="lumen-mono" style={{ fontSize: "var(--p-text-section)", fontWeight: 600 }}>
              {metricValue}
            </span>
          </div>
          {isSandboxPreview ? (
            <Button variant="primary" size="sm" onClick={openSessionModal}>
              Connect Session
            </Button>
          ) : (
            <StatusChip tone="ok" label="API Bound" />
          )}
        </div>
        <p style={{ color: "var(--ink-secondary)" }}>{detailNote}</p>
      </Card>
    </section>
  );
}

export function DailiesPage() {
  const { isAuthenticated } = useAuth();
  const ordersQuery = useQuery({
    queryKey: queryKeys.orders({ limit: 50 }),
    queryFn: ({ signal }) => studioApi.listOrders({ limit: 50 }, { signal }),
    enabled: isAuthenticated,
  });

  return (
    <PlaceholderSurface
      title="Dailies Review & Spend Gates"
      sliceTag="Slice U4 Target"
      description="Human-only spend approvals, deliverable QA digest verification, and surgical rework dispatch."
      metricLabel="TRACKED ORDERS"
      metricValue={isAuthenticated ? `${ordersQuery.data?.length ?? 0} order(s)` : "Sandbox Preview"}
      detailNote="Live order list, trace inspection (/api/v1/orders/{id}/trace), and Hold-to-Confirm spend gates are wired on the U3 API client."
    />
  );
}

export function StudiosPage() {
  const { isAuthenticated } = useAuth();
  const studiosQuery = useQuery({
    queryKey: queryKeys.studios,
    queryFn: ({ signal }) => studioApi.listStudios({ signal }),
    enabled: isAuthenticated,
  });

  return (
    <PlaceholderSurface
      title="Studios & Bibles"
      sliceTag="Slice U5 Target"
      description="Manage production studios, immutable revision contracts, and content-addressed library assets."
      metricLabel="REGISTERED STUDIOS"
      metricValue={isAuthenticated ? `${studiosQuery.data?.length ?? 0} studio(s)` : "Sandbox Preview"}
      detailNote="Backed by /api/v1/studios and /api/blobs/{sha256} content-addressed storage."
    />
  );
}

export function FarmPage() {
  const { isAuthenticated } = useAuth();
  const farmQuery = useQuery({
    queryKey: queryKeys.farmStatus,
    queryFn: ({ signal }) => studioApi.getFarmStatus({ signal }),
    enabled: isAuthenticated,
  });
  const routesQuery = useQuery({
    queryKey: queryKeys.agentRoutes(),
    queryFn: ({ signal }) => studioApi.getAgentRoutes(undefined, { signal }),
    enabled: isAuthenticated,
  });

  return (
    <PlaceholderSurface
      title="Farm & Agents"
      sliceTag="Slice U6 Target"
      description="Live VFX worker leases, NIMBY GPU yield overrides, capability resource gates, and Mode A / Mode B routing policies."
      metricLabel="WORKERS / AGENT ROLES"
      metricValue={
        isAuthenticated
          ? `${farmQuery.data?.workers.length ?? 0} node(s) · ${routesQuery.data?.length ?? 0} role(s)`
          : "Sandbox Preview"
      }
      detailNote="Human-only mutations POST /api/farm/gates and POST /api/farm/workers/{id}/override emit PG19 outbox SSE updates."
    />
  );
}

export function PublishPage() {
  const { isAuthenticated } = useAuth();
  const channelsQuery = useQuery({
    queryKey: queryKeys.socialChannels,
    queryFn: ({ signal }) => socialApi.listChannels({ signal }),
    enabled: isAuthenticated,
    retry: false,
  });

  const socialState = !isAuthenticated
    ? "Sandbox Preview"
    : isSocialUnconfiguredError(channelsQuery.error)
      ? "503 Unconfigured"
      : `${channelsQuery.data?.length ?? 0} channel(s)`;

  return (
    <PlaceholderSurface
      title="Publish & Measure"
      sliceTag="Slice U7 Target"
      description="Same-origin distribution calendar, slot bookings, and retention metrics proxied safely over /api/social/api/v1/*."
      metricLabel="SOCIAL PLANE STATUS"
      metricValue={socialState}
      detailNote="Studio stays channel-agnostic; all publishing mutations traverse the authenticated /api/social proxy."
    />
  );
}
