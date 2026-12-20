"use client";

import clsx from "clsx";
import type {
  CSSProperties,
  HTMLAttributes,
  ReactNode,
  TableHTMLAttributes,
  TdHTMLAttributes,
  ThHTMLAttributes,
} from "react";

import { AlertTriangleIcon, LayersIcon } from "../icons/index.js";
import { Button } from "./Button.js";
import { StatusChip, type SignalTone } from "./Pills.js";

// ---------------------------------------------------------------------------------------------
// Tabular Hairline-Only Table (0ms hover, tabular-nums)

export function Table({ className, children, ...props }: TableHTMLAttributes<HTMLTableElement>) {
  return (
    <div className="lumen-table-wrap">
      <table className={clsx("lumen-table", className)} {...props}>
        {children}
      </table>
    </div>
  );
}

export function TableHead({ children, ...props }: HTMLAttributes<HTMLTableSectionElement>) {
  return <thead {...props}>{children}</thead>;
}

export function TableBody({ children, ...props }: HTMLAttributes<HTMLTableSectionElement>) {
  return <tbody {...props}>{children}</tbody>;
}

export function TableRow({ children, ...props }: HTMLAttributes<HTMLTableRowElement>) {
  return <tr {...props}>{children}</tr>;
}

export function TableHeaderCell({ children, ...props }: ThHTMLAttributes<HTMLTableCellElement>) {
  return <th {...props}>{children}</th>;
}

export function TableCell({
  mono = false,
  className,
  children,
  ...props
}: TdHTMLAttributes<HTMLTableCellElement> & { mono?: boolean }) {
  return (
    <td className={clsx(mono && "lumen-mono", className)} {...props}>
      {children}
    </td>
  );
}

// ---------------------------------------------------------------------------------------------
// Static Segmented Capacity Meter

export interface MeterProps extends HTMLAttributes<HTMLDivElement> {
  label: string;
  value: number;
  max: number;
  segments?: number;
  tone?: Exclude<SignalTone, "neutral">;
  readout?: string;
}

/** Static segmented capacity bar rendering live numeric telemetry without idle animation. */
export function Meter({
  label,
  value,
  max,
  segments = 10,
  tone = "ok",
  readout,
  className,
  ...props
}: MeterProps) {
  const safeMax = Math.max(1e-6, max);
  const ratio = Math.min(1, Math.max(0, value / safeMax));
  const filledCount = Math.round(ratio * segments);
  const trackStyle = { "--lumen-meter-segments": segments } as CSSProperties;

  return (
    <div className={clsx("lumen-meter", className)} {...props}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "baseline",
          gap: "var(--p-space-3)",
          fontSize: "var(--p-text-label)",
        }}
      >
        <span style={{ color: "var(--ink-secondary)", fontWeight: 500 }}>{label}</span>
        <span className="lumen-mono" style={{ color: "var(--ink-primary)", fontWeight: 500 }}>
          {readout ?? `${value} / ${max}`}
        </span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        className="lumen-meter-track"
        style={trackStyle}
      >
        {Array.from({ length: segments }, (_, idx) => (
          <div
            key={idx}
            className="lumen-meter-seg"
            data-fill={idx < filledCount ? tone : undefined}
          />
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Physical 3-Card Stack (+6px / +12px stacked plates)

export interface CardStackProps extends HTMLAttributes<HTMLDivElement> {
  title: string;
  subtitle: string;
  badgeLabel: string;
  badgeTone?: SignalTone;
  itemCountLabel?: string;
  onInspect?: () => void;
  children?: ReactNode;
}

/** Physical 3-Card Collection Stack grouping multi-slide carousels or shot batches (1 Card = 1 Post). */
export function CardStack({
  title,
  subtitle,
  badgeLabel,
  badgeTone = "ok",
  itemCountLabel,
  onInspect,
  className,
  children,
  ...props
}: CardStackProps) {
  return (
    <div
      role={onInspect ? "button" : undefined}
      tabIndex={onInspect ? 0 : undefined}
      className={clsx("lumen-card-stack", className)}
      onClick={onInspect}
      onKeyDown={
        onInspect
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onInspect();
              }
            }
          : undefined
      }
      {...props}
    >
      <div className="lumen-card-stack-plate-2" data-stack-plate="2" aria-hidden="true" />
      <div className="lumen-card-stack-plate-1" data-stack-plate="1" aria-hidden="true" />
      <div className="lumen-card-stack-front">
        <div className="lumen-card-stack-scrim" aria-hidden="true" />
        <div className="lumen-card-stack-meta">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--p-space-2)", flexWrap: "wrap" }}>
            <StatusChip tone={badgeTone} label={badgeLabel} />
            {itemCountLabel ? (
              <span
                className="lumen-mono"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "var(--p-space-1)",
                  fontSize: "var(--p-text-label)",
                  color: "var(--ink-secondary)",
                }}
              >
                <LayersIcon size={14} />
                {itemCountLabel}
              </span>
            ) : null}
          </div>
          <div
            style={{
              fontSize: "var(--p-text-title)",
              fontWeight: 600,
              color: "var(--ink-pure)",
            }}
          >
            {title}
          </div>
          <div
            className="lumen-mono"
            style={{
              fontSize: "var(--p-text-label)",
              color: "var(--ink-secondary)",
            }}
          >
            {subtitle}
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Vocal Incident Banner (4 structured lines: what broke, unaffected, next auto, 1-click fix)

export type IncidentSeverity = "ok" | "caution" | "alarm";

export interface VocalIncidentBannerProps extends HTMLAttributes<HTMLDivElement> {
  severity: IncidentSeverity;
  statusLabel: string;
  whatBroke: string;
  unaffectedScope: string;
  nextAutoStep: string;
  actionLabel: string;
  onAction: () => void;
}

/**
 * Unmistakably vocal incident banner answering the four operator questions:
 * what broke, what stays unaffected, what happens automatically next, and the 1-click fix.
 */
export function VocalIncidentBanner({
  severity,
  statusLabel,
  whatBroke,
  unaffectedScope,
  nextAutoStep,
  actionLabel,
  onAction,
  className,
  ...props
}: VocalIncidentBannerProps) {
  return (
    <section
      role={severity === "alarm" ? "alert" : "status"}
      data-severity={severity}
      className={clsx("lumen-incident-banner", className)}
      {...props}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "var(--p-space-4)",
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "var(--p-space-3)", minWidth: 0 }}>
          {severity !== "ok" ? <AlertTriangleIcon size={18} /> : null}
          <StatusChip tone={severity} label={statusLabel} />
        </div>
        <Button
          variant={severity === "alarm" ? "danger" : severity === "caution" ? "primary" : "glass"}
          size="sm"
          onClick={onAction}
        >
          {actionLabel}
        </Button>
      </div>

      <div className="lumen-incident-grid">
        <div className="lumen-incident-cell">
          <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
            What broke
          </span>
          <span style={{ fontSize: "var(--p-text-body)", color: "var(--ink-primary)", fontWeight: 500 }}>
            {whatBroke}
          </span>
        </div>
        <div className="lumen-incident-cell">
          <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
            Unaffected scope
          </span>
          <span style={{ fontSize: "var(--p-text-body)", color: "var(--ink-primary)" }}>
            {unaffectedScope}
          </span>
        </div>
        <div className="lumen-incident-cell">
          <span className="lumen-mono" style={{ fontSize: "var(--p-text-label)", color: "var(--ink-muted)" }}>
            Next automatic step
          </span>
          <span style={{ fontSize: "var(--p-text-body)", color: "var(--ink-primary)" }}>
            {nextAutoStep}
          </span>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Pure Tokenized SVG SparklineChart (max 2 series, tabular-nums, accessible <title> + summary)

export type SparklineTone = Exclude<SignalTone, "neutral">;

export interface SparklineSeries {
  id?: string;
  label: string;
  values: readonly number[];
  tone?: SparklineTone;
  formatValue?: (value: number) => string;
}

export interface SparklineChartProps extends HTMLAttributes<HTMLDivElement> {
  title: string;
  summary?: string;
  series: readonly SparklineSeries[];
}

const SPARKLINE_TONE_VAR: Record<SparklineTone, string> = {
  active: "var(--signal-active)",
  ok: "var(--signal-ok)",
  caution: "var(--signal-caution)",
  alarm: "var(--signal-alarm)",
};

function defaultSparklineFormat(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (Math.abs(value) >= 1000) {
    return new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(value);
  }
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function formatSeriesDelta(values: readonly number[]): string {
  if (values.length < 2) return "0.0%";
  const first = values[0] ?? 0;
  const last = values[values.length - 1] ?? 0;
  if (first === 0) {
    return last === 0 ? "0.0%" : "+100.0%";
  }
  const pct = ((last - first) / Math.abs(first)) * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

function buildSparklinePoints(
  values: readonly number[],
  width: number,
  height: number,
  padX: number,
  padY: number,
): Array<{ x: number; y: number }> {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length === 0) return [];
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;
  const minVal = Math.min(...clean);
  const maxVal = Math.max(...clean);
  const span = maxVal - minVal;

  return clean.map((val, idx) => {
    const x = clean.length === 1 ? width / 2 : padX + (idx / (clean.length - 1)) * innerW;
    const normalized = span === 0 ? 0.5 : (val - minVal) / span;
    const y = padY + (1 - normalized) * innerH;
    return { x: Number(x.toFixed(2)), y: Number(y.toFixed(2)) };
  });
}

/** Pure tokenized SVG sparkline chart capped at 2 series with tabular-nums readouts. */
export function SparklineChart({
  title,
  summary,
  series,
  className,
  ...props
}: SparklineChartProps) {
  const viewWidth = 240;
  const viewHeight = 68;
  const padX = 6;
  const padY = 8;

  const visibleSeries = series.slice(0, 2).map((item, idx) => {
    const tone: SparklineTone = item.tone ?? (idx === 0 ? "active" : "ok");
    const stroke = SPARKLINE_TONE_VAR[tone];
    const points = buildSparklinePoints(item.values, viewWidth, viewHeight, padX, padY);
    const latest = item.values.length > 0 ? item.values[item.values.length - 1]! : 0;
    const formattedLatest = (item.formatValue ?? defaultSparklineFormat)(latest);
    const delta = formatSeriesDelta(item.values);
    return {
      key: item.id ?? `${item.label}-${idx}`,
      label: item.label,
      tone,
      stroke,
      points,
      pointsAttr: points.map((pt) => `${pt.x},${pt.y}`).join(" "),
      lastPoint: points.length > 0 ? points[points.length - 1]! : null,
      formattedLatest,
      delta,
    };
  });

  const resolvedSummary =
    summary ??
    (visibleSeries.length > 0
      ? visibleSeries.map((s) => `${s.label}: ${s.formattedLatest} (${s.delta})`).join(" · ")
      : "No series data recorded yet.");

  return (
    <figure className={clsx("lumen-sparkline", className)} {...props}>
      <div className="lumen-sparkline-head">
        <span className="lumen-sparkline-title">{title}</span>
        <span className="lumen-sparkline-summary lumen-mono">{resolvedSummary}</span>
      </div>

      <svg
        role="img"
        aria-label={title}
        viewBox={`0 0 ${viewWidth} ${viewHeight}`}
        className="lumen-sparkline-svg"
        focusable="false"
      >
        <title>{title}</title>
        <desc>{resolvedSummary}</desc>
        <line
          x1={padX}
          y1={viewHeight - padY}
          x2={viewWidth - padX}
          y2={viewHeight - padY}
          stroke="var(--hairline-subtle)"
          strokeWidth={1}
        />
        <line
          x1={padX}
          y1={viewHeight / 2}
          x2={viewWidth - padX}
          y2={viewHeight / 2}
          stroke="var(--hairline-subtle)"
          strokeDasharray="3 4"
          strokeWidth={1}
        />
        {visibleSeries.map((item, idx) => (
          <g key={item.key} data-sparkline-series={idx} data-tone={item.tone}>
            {item.points.length >= 2 ? (
              <polyline
                fill="none"
                stroke={item.stroke}
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                points={item.pointsAttr}
              />
            ) : null}
            {item.lastPoint ? (
              <circle
                cx={item.lastPoint.x}
                cy={item.lastPoint.y}
                r={3}
                fill={item.stroke}
              />
            ) : null}
          </g>
        ))}
      </svg>

      {visibleSeries.length > 0 ? (
        <figcaption className="lumen-sparkline-legend">
          {visibleSeries.map((item) => (
            <div key={item.key} className="lumen-sparkline-legend-item">
              <span
                className="lumen-sparkline-swatch"
                style={{ backgroundColor: item.stroke }}
                aria-hidden="true"
              />
              <span className="lumen-sparkline-legend-label">{item.label}</span>
              <span className="lumen-mono lumen-sparkline-legend-val">{item.formattedLatest}</span>
              <span className="lumen-mono lumen-sparkline-legend-delta">{item.delta}</span>
            </div>
          ))}
        </figcaption>
      ) : null}
    </figure>
  );
}
