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
