import {
  ArrowRightIcon,
  Button,
  Card,
  CardStack,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  Dialog,
  Drawer,
  DropdownMenu,
  EyeIcon,
  FilmIcon,
  FilterChip,
  FocalPill,
  GLASS_PRESET_LIST,
  GlassSurface,
  HoldToConfirmButton,
  MATERIALS,
  Meter,
  OpticsInspector,
  Pill,
  Popover,
  PrismLensIcon,
  RemovableTag,
  STUDIO_ICONS,
  SearchIcon,
  ServerIcon,
  ShieldIcon,
  SlidersIcon,
  SoundToggle,
  StatusChip,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tabs,
  TerminalIcon,
  Tooltip,
  TooltipGroup,
  VocalIncidentBanner,
  useMaterial,
  useToast,
  type IncidentSeverity,
  type Material,
} from "@lumen/design-system";
import tokensJson from "@lumen/design-system/tokens.json";
import { useState } from "react";

interface SwatchSpec {
  name: string;
  cssVar: string;
  value: string;
  wcagNote: string;
}

const SWATCH_SPECS: readonly SwatchSpec[] = [
  { name: "OLED Void", cssVar: "--bg-void", value: tokensJson.color.primitive.black0.$value, wcagNote: "Tier 0 Bed" },
  { name: "Surface Panel", cssVar: "--surface-panel", value: tokensJson.color.primitive.obsidian950.$value, wcagNote: "17.58:1 AAA" },
  { name: "Surface Elevated", cssVar: "--surface-elevated", value: tokensJson.color.primitive.obsidian900.$value, wcagNote: "16.12:1 AAA" },
  { name: "Surface High", cssVar: "--surface-high", value: tokensJson.color.primitive.obsidian800.$value, wcagNote: "14.54:1 AAA" },
  { name: "Pill Active", cssVar: "--surface-pill-active", value: tokensJson.color.primitive.obsidian700.$value, wcagNote: "13.20:1 AAA" },
  { name: "Surface Hover", cssVar: "--surface-hover", value: tokensJson.color.primitive.obsidian600.$value, wcagNote: "10.90:1 AAA" },
  { name: "Primary Ink", cssVar: "--ink-primary", value: tokensJson.color.primitive.alabaster50.$value, wcagNote: "17.58:1 AAA" },
  { name: "Secondary Ink", cssVar: "--ink-secondary", value: tokensJson.color.primitive.neutral300.$value, wcagNote: "8.10:1 AAA" },
  { name: "Muted Ink", cssVar: "--ink-muted", value: tokensJson.color.primitive.neutral400.$value, wcagNote: "5.55:1 AA" },
  { name: "Sky Active", cssVar: "--signal-active", value: tokensJson.color.primitive.blue300.$value, wcagNote: "11.38:1 on ink" },
  { name: "Cobalt Solid", cssVar: "--signal-active-solid", value: tokensJson.color.primitive.blue600.$value, wcagNote: "5.38:1 white ink" },
  { name: "Render Cyan", cssVar: "--signal-render", value: tokensJson.color.primitive.cyan400.$value, wcagNote: "6.76:1 on panel" },
  { name: "Mint Healthy", cssVar: "--signal-ok", value: tokensJson.color.primitive.emerald300.$value, wcagNote: "10.73:1 on panel" },
  { name: "Amber Caution", cssVar: "--signal-caution", value: tokensJson.color.primitive.amber400.$value, wcagNote: "11.63:1 on panel" },
  { name: "Coral Alarm", cssVar: "--signal-alarm", value: tokensJson.color.primitive.coral400.$value, wcagNote: "7.15:1 on ink" },
];

const INITIAL_TAGS = ["@della-w52", "lumen://bible/della/face@hero", "pointstat-ep14"] as const;

const MATERIAL_NAMES: Readonly<Record<Material, string>> = {
  solid: "Solid",
  frosted: "Frosted",
  liquid: "Liquid",
};

const INCIDENT_SCENARIOS: Readonly<
  Record<
    IncidentSeverity,
    {
      statusLabel: string;
      whatBroke: string;
      unaffectedScope: string;
      nextAutoStep: string;
      actionLabel: string;
    }
  >
> = {
  ok: {
    statusLabel: "ALL LANES HEALTHY",
    whatBroke: "Zero active faults across Pinwheel control plane and Andromeda GPU node.",
    unaffectedScope: "All scheduled slots, Dailies queue, and PostgreSQL 19 outbox running nominal.",
    nextAutoStep: "Next Pointstat 9:16 Short enters Dailies window at 19:00 IST.",
    actionLabel: "Inspect Queue",
  },
  caution: {
    statusLabel: "NIMBY GPU YIELD",
    whatBroke: "Andromeda RTX 3070 yielded render task ps-ep14-lookdev due to local foreground session.",
    unaffectedScope: "Booked YouTube and Instagram posts remain locked; Pinwheel polling unaffected.",
    nextAutoStep: "Lease returns to queue automatically when idle probe clears for 300s.",
    actionLabel: "Pin Override Gate",
  },
  alarm: {
    statusLabel: "FLOW WAF HALT (EXIT 10)",
    whatBroke: "Upstream visual generation halted on WAF challenge; classified FaultDomain.INFRA.",
    unaffectedScope: "Zero repair retries burned; completed Dailies assets and live schedules stay intact.",
    nextAutoStep: "Lane remains paused until operator completes session auth check and resumes.",
    actionLabel: "Open Recovery Drawer",
  },
};

export function DesignSystemGallery() {
  const { material, preset, config, canRefract, setMaterial, setPreset } = useMaterial();
  const { showToast } = useToast();

  const [simulateDisabled, setSimulateDisabled] = useState(false);
  const [simulateLoading, setSimulateLoading] = useState(false);
  const [holdCount, setHoldCount] = useState(0);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [incidentSeverity, setIncidentSeverity] = useState<IncidentSeverity>("alarm");
  const [selectedFilters, setSelectedFilters] = useState<string[]>([
    "Faceless Explainer",
    "Creator Story",
  ]);
  const [tags, setTags] = useState<string[]>([...INITIAL_TAGS]);
  const [lastMenuAction, setLastMenuAction] = useState("Ready");

  const activeIncident = INCIDENT_SCENARIOS[incidentSeverity];

  const toggleFilter = (name: string) => {
    setSelectedFilters((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name],
    );
  };

  return (
    <>
      <div className="workbench-ambient" aria-hidden="true" />

      {/* Sticky Smoked Glass Navigation Bar */}
      <GlassSurface surface="floating" disableLens className="workbench-header">
        <div className="workbench-header-inner">
          <div style={{ display: "flex", alignItems: "center", gap: "var(--p-space-3)" }}>
            <PrismLensIcon size={20} />
            <span style={{ fontSize: "var(--p-text-title)", fontWeight: 600, letterSpacing: "-0.015em" }}>
              Lumen Studio
            </span>
            <Pill mono tone="active">
              v2.0 Design System
            </Pill>
            <StatusChip
              tone={canRefract ? "ok" : "neutral"}
              label={canRefract ? "SVG Lens Active" : "CSS Optical Fallback"}
            />
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "var(--p-space-3)", flexWrap: "wrap" }}>
            <div
              role="group"
              aria-label="Quick material switch"
              className="lumen-seg-bar"
              style={{ gridTemplateColumns: "repeat(3, auto)" }}
            >
              {MATERIALS.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={material === mode}
                  className="lumen-seg-option"
                  onClick={() => setMaterial(mode)}
                >
                  {MATERIAL_NAMES[mode]}
                </button>
              ))}
            </div>

            <SoundToggle />

            <Popover
              trigger={
                <Button variant="glass" size="sm" leadingIcon={<SlidersIcon size={15} />}>
                  Quick Presets
                </Button>
              }
            >
              <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-3)" }}>
                <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
                  Optical Presets
                </span>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--p-space-2)" }}>
                  {GLASS_PRESET_LIST.map((entry) => (
                    <Button
                      key={entry.id}
                      variant={preset === entry.id ? "primary" : "outline"}
                      size="sm"
                      onClick={() => setPreset(entry.id)}
                    >
                      {entry.label}
                    </Button>
                  ))}
                </div>
              </div>
            </Popover>

            <Button
              variant="outline"
              size="sm"
              leadingIcon={<TerminalIcon size={15} />}
              onClick={() => setDrawerOpen(true)}
            >
              Frozen Copy
            </Button>
          </div>
        </div>
      </GlassSurface>

      <main className="workbench-main">
        {/* Section 1: Hero Optical Glass Stage + Live Optics Inspector */}
        <section aria-labelledby="heading-optics" style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-4)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: "var(--p-space-4)", flexWrap: "wrap" }}>
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}>
              <h1
                id="heading-optics"
                style={{
                  fontSize: "var(--p-text-headline)",
                  fontWeight: 600,
                  lineHeight: 1.32,
                  letterSpacing: "-0.02em",
                }}
              >
                Darkroom Optical Glass &amp; Component Workbench
              </h1>
              <p style={{ color: "var(--ink-secondary)", maxWidth: "70ch" }}>
                OLED void surfaces paired with live solid, smoked frosted, and refracting liquid
                glass layers. Switch materials or presets to inspect optical depth, specular rim
                direction, and WCAG contrast over cinema backdrops.
              </p>
            </div>
            <div style={{ display: "flex", gap: "var(--p-space-2)", flexWrap: "wrap" }}>
              <Pill mono tone="ok">
                material={material}
              </Pill>
              <Pill mono tone="active">
                preset={preset ?? "custom"}
              </Pill>
            </div>
          </div>

          <div className="workbench-hero-grid">
            {/* Optical Stage with Floating Glass Surfaces */}
            <div className="optics-stage" data-testid="optics-stage">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--p-space-3)", flexWrap: "wrap" }}>
                <GlassSurface surface="control" style={{ padding: "var(--p-space-2) var(--p-space-4)", borderRadius: "var(--p-radius-pill)" }}>
                  <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-primary)" }}>
                    EP-014 · Pointstat · 9:16 Dailies Stage
                  </span>
                </GlassSurface>
                <div style={{ display: "flex", gap: "var(--p-space-2)", flexWrap: "wrap" }}>
                  <StatusChip tone="ok" label="L1 PASS -14.0 LUFS" mono />
                  <StatusChip tone="active" label="14.2 / 16.0 MiB" mono />
                </div>
              </div>

              <GlassSurface surface="floating" className="optics-floating-card">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--p-space-3)", flexWrap: "wrap" }}>
                  <div>
                    <div style={{ fontSize: "var(--p-text-title)", fontWeight: 600 }}>
                      Floating Optical Lens Capsule
                    </div>
                    <div className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
                      blur={material === "liquid" ? `${config.liquidBlur}px` : material === "frosted" ? `${config.frostedBlur}px` : "0px"} · transparency={material === "liquid" ? `${config.liquidTransparency}%` : material === "frosted" ? `${config.frostedTransparency}%` : "0%"} · refraction={config.refraction}% · glare={config.glare}%
                    </div>
                  </div>
                  <StatusChip tone="alarm" label="WCAG Lifted Alarm Ink" />
                </div>

                <div style={{ display: "flex", gap: "var(--p-space-3)", flexWrap: "wrap" }}>
                  <Button
                    variant="primary"
                    size="sm"
                    leadingIcon={<CheckIcon size={15} />}
                    onClick={() =>
                      showToast({
                        title: "Queued EP-014 for 19:00 IST slot",
                        description: "Approval staged with 5s undo window.",
                        actionLabel: "Undo",
                        onAction: () => setLastMenuAction("Undid EP-014 slot booking"),
                      })
                    }
                  >
                    Approve Dailies
                  </Button>
                  <Button variant="glass" size="sm" leadingIcon={<EyeIcon size={15} />} onClick={() => setDrawerOpen(true)}>
                    Inspect Frozen Copy
                  </Button>
                  <Button variant="danger" size="sm" onClick={() => setDialogOpen(true)}>
                    Atomic Recall
                  </Button>
                </div>
              </GlassSurface>

              <GlassSurface surface="floating" className="optics-composer">
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: "var(--p-space-1) var(--p-space-3)",
                    fontSize: "var(--p-text-label)",
                    color: "var(--ink-secondary)",
                  }}
                >
                  <span>Concentric Double-Deck Composer (28px outer - 6px pad = 22px inner)</span>
                  <span className="lumen-mono">T-6h Shield LOCKED</span>
                </div>
                <div className="optics-composer-well">
                  <span style={{ color: "var(--ink-secondary)", fontSize: "var(--p-text-body)" }}>
                    @pointstat pin edit on frame 420 -&gt; P0 rebuild
                  </span>
                  <Button
                    variant="primary"
                    size="sm"
                    trailingIcon={<ArrowRightIcon size={14} />}
                    onClick={() =>
                      showToast({
                        title: "Dispatched P0 Delta Rebuild",
                        description: "T-6h slot shield automatically held.",
                        actionLabel: "Undo",
                        onAction: () => setLastMenuAction("Cancelled P0 rebuild"),
                      })
                    }
                  >
                    Dispatch
                  </Button>
                </div>
              </GlassSurface>
            </div>

            {/* Live Optics Inspector */}
            <OpticsInspector />
          </div>
        </section>

        {/* Section 2: Buttons, 2.0s Hold-to-Confirm & Top-Layer Overlays */}
        <section className="workbench-grid-2" aria-label="Buttons and Overlays">
          <Card variant="panel">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--p-space-3)", flexWrap: "wrap" }}>
              <h2 style={{ fontSize: "var(--p-text-section)", fontWeight: 600 }}>
                Buttons &amp; 2.0s Hold-to-Confirm
              </h2>
              <div style={{ display: "flex", gap: "var(--p-space-2)" }}>
                <FilterChip pressed={simulateLoading} onPressedChange={setSimulateLoading}>
                  Loading
                </FilterChip>
                <FilterChip pressed={simulateDisabled} onPressedChange={setSimulateDisabled}>
                  Disabled
                </FilterChip>
              </div>
            </div>

            <div style={{ display: "flex", gap: "var(--p-space-3)", flexWrap: "wrap" }}>
              <Button variant="primary" loading={simulateLoading} disabled={simulateDisabled}>
                Primary
              </Button>
              <Button variant="solid" loading={simulateLoading} disabled={simulateDisabled}>
                Solid
              </Button>
              <Button variant="glass" loading={simulateLoading} disabled={simulateDisabled}>
                Glass
              </Button>
              <Button variant="outline" loading={simulateLoading} disabled={simulateDisabled}>
                Outline
              </Button>
              <Button variant="ghost" loading={simulateLoading} disabled={simulateDisabled}>
                Ghost
              </Button>
              <Button variant="danger" loading={simulateLoading} disabled={simulateDisabled}>
                Danger
              </Button>
            </div>

            <Card variant="elevated" style={{ gap: "var(--p-space-3)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--p-space-3)", flexWrap: "wrap" }}>
                <div>
                  <div style={{ fontWeight: 600 }}>Hold-to-Confirm Gate (Pointer or Enter/Space)</div>
                  <div style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
                    2.0s linear fill with 200ms snap-back on early release.
                  </div>
                </div>
                <Pill mono tone={holdCount > 0 ? "ok" : "neutral"}>
                  Confirmed: {holdCount}
                </Pill>
              </div>
              <div>
                <HoldToConfirmButton
                  label="Hold 2s: Approve First-5 Publish"
                  holdingLabel="Holding 2.0s gate..."
                  confirmedLabel="Gate Confirmed"
                  onConfirm={() => {
                    setHoldCount((n) => n + 1);
                    showToast({
                      title: "First-5 Publish Gate Confirmed",
                      description: "Operator hold completed cleanly.",
                      actionLabel: "Undo",
                      onAction: () => setHoldCount((n) => Math.max(0, n - 1)),
                    });
                  }}
                />
              </div>
            </Card>
          </Card>

          <Card variant="panel">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--p-space-3)", flexWrap: "wrap" }}>
              <h2 style={{ fontSize: "var(--p-text-section)", fontWeight: 600 }}>
                Top-Layer Overlays &amp; Menus
              </h2>
              <Pill mono>{lastMenuAction}</Pill>
            </div>
            <p style={{ color: "var(--ink-secondary)" }}>
              Headless Base UI portals layered with optical glass: 260ms modal entry (never scale 0),
              380ms slide-over drawer, 140ms origin-aware popover, 0ms snap-open menu, and 5.0s
              hover/focus-pausing Undo toasts.
            </p>

            <div style={{ display: "flex", gap: "var(--p-space-3)", flexWrap: "wrap" }}>
              <Dialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                trigger={<Button variant="danger">Open Recall Dialog</Button>}
                title="Atomic Recall — EP-014"
                description="Withdraws the queued deliverable across all booked channels and preserves the T-6h slot shield."
                footer={
                  <>
                    <Button variant="outline" onClick={() => setDialogOpen(false)}>
                      Cancel
                    </Button>
                    <Button
                      variant="danger"
                      onClick={() => {
                        setDialogOpen(false);
                        setLastMenuAction("Recalled EP-014");
                        showToast({
                          title: "Atomic Recall Executed",
                          description: "Slot shield held for replacement delivery.",
                          actionLabel: "Undo",
                          onAction: () => setLastMenuAction("Restored EP-014 booking"),
                        });
                      }}
                    >
                      Confirm Recall
                    </Button>
                  </>
                }
              >
                <div className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-secondary)" }}>
                  pkg@v003 · sha256:9f2c84a1 · YouTube Short + Instagram Reel
                </div>
              </Dialog>

              <Drawer
                open={drawerOpen}
                onOpenChange={setDrawerOpen}
                trigger={<Button variant="outline">Open Frozen Copy Drawer</Button>}
                title="Frozen Copy & QA Receipt"
                description="Hash-bound deliverable metadata sealed at Dailies registration."
                footer={
                  <Button variant="primary" onClick={() => setDrawerOpen(false)}>
                    Done
                  </Button>
                }
              >
                <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-4)" }}>
                  <StatusChip tone="ok" label="SHA-256 VERIFIED" mono />
                  <Card variant="elevated">
                    <div className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-secondary)" }}>
                      l1_audio_lufs: -14.0
                      <br />
                      l1_attribution_hits: 0
                      <br />
                      l3_proxy_mib: 14.2 / 16.0
                      <br />
                      verdict: pass
                    </div>
                  </Card>
                </div>
              </Drawer>

              <DropdownMenu
                trigger={<Button variant="glass">Quick Actions (0ms)</Button>}
                items={[
                  {
                    id: "rebuild",
                    label: "Queue P0 Rebuild",
                    shortcut: "E",
                    onSelect: () => setLastMenuAction("Queued P0 Rebuild"),
                  },
                  {
                    id: "compare",
                    label: "Compare v003 vs v002",
                    shortcut: "C",
                    onSelect: () => setLastMenuAction("Opened Compare View"),
                  },
                  {
                    id: "recall",
                    label: "Atomic Recall",
                    shortcut: "R",
                    danger: true,
                    onSelect: () => setDialogOpen(true),
                  },
                ]}
              />

              <Button
                variant="primary"
                onClick={() =>
                  showToast({
                    title: "Approved Pointstat EP-014",
                    description: "Scheduled for 19:00 IST. Hover or focus to pause 5.0s timer.",
                    actionLabel: "Undo",
                    onAction: () => setLastMenuAction("Undid approval toast"),
                  })
                }
              >
                Trigger 5s Undo Toast
              </Button>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-2)" }}>
              <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
                Instant-Skip Tooltip Group (350ms initial -&gt; 0ms sibling switch)
              </span>
              <TooltipGroup delay={350} closeDelay={0}>
                <div style={{ display: "flex", gap: "var(--p-space-2)", flexWrap: "wrap" }}>
                  <Tooltip content="Approve Daily (A) · 5s Undo Window">
                    <Button variant="ghost" size="sm" leadingIcon={<CheckIcon size={14} />}>
                      Approve (A)
                    </Button>
                  </Tooltip>
                  <Tooltip content="Pin Edit -> P0 (E) · Shields T-6h Slot">
                    <Button variant="ghost" size="sm" leadingIcon={<ShieldIcon size={14} />}>
                      Pin Edit (E)
                    </Button>
                  </Tooltip>
                  <Tooltip content="Compare Deliverable Versions (C)">
                    <Button variant="ghost" size="sm" leadingIcon={<FilmIcon size={14} />}>
                      Compare (C)
                    </Button>
                  </Tooltip>
                </div>
              </TooltipGroup>
            </div>
          </Card>
        </section>

        {/* Section 3: 0ms Triage Tabs & Pill Vocabulary */}
        <section className="workbench-grid-2" aria-label="Tabs and Pills">
          <Card variant="panel">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--p-space-3)" }}>
              <h2 style={{ fontSize: "var(--p-text-section)", fontWeight: 600 }}>
                0ms Triage Tabs
              </h2>
              <Pill mono>--p-dur-instant</Pill>
            </div>
            <Tabs
              ariaLabel="Production queue views"
              items={[
                {
                  value: "dailies",
                  label: "Dailies Queue",
                  content: (
                    <Card variant="elevated">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <strong>Pointstat EP-014 · 9:16 Short</strong>
                        <StatusChip tone="ok" label="READY" mono />
                      </div>
                      <p style={{ color: "var(--ink-secondary)", fontSize: "var(--p-text-label)" }}>
                        19:00 IST slot verified · -14.0 LUFS · zero attribution hits.
                      </p>
                    </Card>
                  ),
                },
                {
                  value: "farm",
                  label: "VFX Farm",
                  content: (
                    <Card variant="elevated">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <strong>Andromeda RTX 3070 · lumen-node</strong>
                        <StatusChip tone="active" label="RENDERING" mono />
                      </div>
                      <p style={{ color: "var(--ink-secondary)", fontSize: "var(--p-text-label)" }}>
                        Lease epoch #42 · Cycles OptiX grey-clay plate active.
                      </p>
                    </Card>
                  ),
                },
                {
                  value: "qa",
                  label: "QA Verdicts",
                  content: (
                    <Card variant="elevated">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <strong>3-Layer Deterministic + Visual Gate</strong>
                        <StatusChip tone="caution" label="1 GATE WAIT" mono />
                      </div>
                      <p style={{ color: "var(--ink-secondary)", fontSize: "var(--p-text-label)" }}>
                        All L1 deterministic checks passed; awaiting operator review in Dailies.
                      </p>
                    </Card>
                  ),
                },
              ]}
            />
          </Card>

          <Card variant="panel">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--p-space-3)" }}>
              <h2 style={{ fontSize: "var(--p-text-section)", fontWeight: 600 }}>
                Pills, Chips &amp; Focal Pill
              </h2>
              <Pill mono>Steady dots · Zero pulse</Pill>
            </div>

            <div style={{ display: "flex", gap: "var(--p-space-2)", flexWrap: "wrap" }}>
              <StatusChip tone="ok" label="HEALTHY" mono />
              <StatusChip tone="active" label="RENDERING" mono />
              <StatusChip tone="caution" label="NIMBY YIELD" mono />
              <StatusChip tone="alarm" label="WAF HALT" mono />
            </div>

            <div style={{ display: "flex", gap: "var(--p-space-2)", flexWrap: "wrap" }}>
              {["Faceless Explainer", "Creator Story", "Micro-Drama", "Gameplay"].map((label) => (
                <FilterChip
                  key={label}
                  pressed={selectedFilters.includes(label)}
                  onPressedChange={() => toggleFilter(label)}
                >
                  {label}
                </FilterChip>
              ))}
            </div>

            <div style={{ display: "flex", gap: "var(--p-space-2)", flexWrap: "wrap", alignItems: "center" }}>
              {tags.map((tag) => (
                <RemovableTag
                  key={tag}
                  label={tag}
                  onRemove={() => setTags((prev) => prev.filter((item) => item !== tag))}
                />
              ))}
              {tags.length < INITIAL_TAGS.length ? (
                <Button variant="ghost" size="sm" onClick={() => setTags([...INITIAL_TAGS])}>
                  Reset Tags
                </Button>
              ) : null}
            </div>

            <FocalPill
              leadingIcon={<SearchIcon size={18} />}
              trailing={<span className="lumen-keycap">Cmd+K</span>}
            >
              Showrunner Command Bar (17.58:1 AAA Focal Pill)
            </FocalPill>
          </Card>
        </section>

        {/* Section 4: Studio Domain Kit — Vocal Incident Banner, 3-Card Stack, Table & Meters */}
        <section aria-label="Studio Domain Kit" style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-5)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--p-space-3)", flexWrap: "wrap" }}>
            <h2 style={{ fontSize: "var(--p-text-section)", fontWeight: 600 }}>
              Vocal Incident Banner &amp; Production Telemetry
            </h2>
            <div
              role="group"
              aria-label="Incident severity preview"
              className="lumen-seg-bar"
              style={{ gridTemplateColumns: "repeat(3, auto)" }}
            >
              {(["ok", "caution", "alarm"] as const).map((sev) => (
                <button
                  key={sev}
                  type="button"
                  aria-pressed={incidentSeverity === sev}
                  className="lumen-seg-option"
                  onClick={() => setIncidentSeverity(sev)}
                >
                  {sev === "ok" ? "All Green" : sev === "caution" ? "NIMBY Yield" : "Flow WAF"}
                </button>
              ))}
            </div>
          </div>

          <VocalIncidentBanner
            severity={incidentSeverity}
            statusLabel={activeIncident.statusLabel}
            whatBroke={activeIncident.whatBroke}
            unaffectedScope={activeIncident.unaffectedScope}
            nextAutoStep={activeIncident.nextAutoStep}
            actionLabel={activeIncident.actionLabel}
            onAction={() => setDrawerOpen(true)}
          />

          <div className="workbench-grid-3">
            <Card variant="panel">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <h3 style={{ fontSize: "var(--p-text-title)", fontWeight: 600 }}>
                  Physical 3-Card Stack
                </h3>
                <Pill mono>1 Card = 1 Post</Pill>
              </div>
              <CardStack
                title="Della W52 · Loft Carousel"
                subtitle="Airs 20:30 IST · pkg@v003"
                badgeLabel="IN DAILIES"
                badgeTone="ok"
                itemCountLabel="18 Slides"
                onInspect={() => setDrawerOpen(true)}
              />
            </Card>

            <Card variant="panel">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <h3 style={{ fontSize: "var(--p-text-title)", fontWeight: 600 }}>
                  Delivery Schedule
                </h3>
                <ClockIcon size={16} />
              </div>
              <Table>
                <TableHead>
                  <TableRow>
                    <TableHeaderCell>Channel</TableHeaderCell>
                    <TableHeaderCell>Slot</TableHeaderCell>
                    <TableHeaderCell>State</TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  <TableRow>
                    <TableCell>Pointstat</TableCell>
                    <TableCell mono>19:00 IST</TableCell>
                    <TableCell>
                      <StatusChip tone="ok" label="booked" mono />
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell>Spacecount</TableCell>
                    <TableCell mono>21:30 IST</TableCell>
                    <TableCell>
                      <StatusChip tone="active" label="in_dailies" mono />
                    </TableCell>
                  </TableRow>
                  <TableRow>
                    <TableCell>LATECUT</TableCell>
                    <TableCell mono>22:00 IST</TableCell>
                    <TableCell>
                      <StatusChip tone="alarm" label="verify_wait" mono />
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </Card>

            <Card variant="panel">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <h3 style={{ fontSize: "var(--p-text-title)", fontWeight: 600 }}>
                  Capacity Meters
                </h3>
                <ServerIcon size={16} />
              </div>
              <Meter label="Pinwheel RAM Budget" value={1.6} max={8} tone="ok" readout="1.6 / 8.0 GB" />
              <Meter label="L3 Proxy Attachment Cap" value={14.2} max={16} tone="caution" readout="14.2 / 16.0 MiB" />
              <Meter label="Andromeda VRAM Allocation" value={5.8} max={8} tone="active" readout="5.8 / 8.0 GB" />
            </Card>
          </div>
        </section>

        {/* Section 5: Canonical Token Swatches & 1.5px Vector Icon Sheet */}
        <section style={{ display: "flex", flexDirection: "column", gap: "var(--p-space-5)" }} aria-label="Tokens and Icons">
          <Card variant="panel">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--p-space-3)", flexWrap: "wrap" }}>
              <div>
                <h2 style={{ fontSize: "var(--p-text-section)", fontWeight: 600 }}>
                  Canonical Color &amp; WCAG Token Swatches
                </h2>
                <p style={{ color: "var(--ink-secondary)", fontSize: "var(--p-text-label)" }}>
                  Every value sourced from W3C DTCG JSON and styled via Layer 2 CSS custom properties.
                </p>
              </div>
              <Pill mono tone="ok">
                Zero raw hex in src/
              </Pill>
            </div>
            <div className="swatch-grid">
              {SWATCH_SPECS.map((swatch) => (
                <button
                  key={swatch.cssVar}
                  type="button"
                  className="swatch-tile"
                  onClick={() => {
                    void navigator.clipboard?.writeText(`var(${swatch.cssVar})`).catch(() => {});
                    showToast({
                      title: `Copied var(${swatch.cssVar})`,
                      description: `${swatch.name} · ${swatch.value} · ${swatch.wcagNote}`,
                    });
                  }}
                >
                  <div className="swatch-preview" style={{ background: `var(${swatch.cssVar})` }} />
                  <div className="swatch-info">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--p-space-2)" }}>
                      <strong style={{ fontSize: "var(--p-text-label)" }}>{swatch.name}</strong>
                      <CopyIcon size={12} />
                    </div>
                    <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--signal-active)" }}>
                      {swatch.cssVar}
                    </span>
                    <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
                      {swatch.value} · {swatch.wcagNote}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </Card>

          <Card variant="panel">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--p-space-3)", flexWrap: "wrap" }}>
              <h2 style={{ fontSize: "var(--p-text-section)", fontWeight: 600 }}>
                Curated 1.5px Vector Icon Sheet (28 Glyphs · 24x24)
              </h2>
              <Pill mono>stroke-width: 1.5px · Zero emojis</Pill>
            </div>
            <div className="icon-sheet-grid">
              {STUDIO_ICONS.map(({ name, label, Component }) => (
                <div key={name} className="icon-sheet-tile">
                  <Component size={20} />
                  <span style={{ fontSize: "var(--p-text-label)", color: "var(--ink-primary)", fontWeight: 500 }}>
                    {label}
                  </span>
                  <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
                    {name}
                  </span>
                </div>
              ))}
            </div>
          </Card>
        </section>
      </main>
    </>
  );
}
