"use client";

import clsx from "clsx";
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from "react";

import { CloseIcon } from "../icons/index.js";

export type SignalTone = "neutral" | "ok" | "active" | "caution" | "alarm";

export interface PillProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: SignalTone;
  mono?: boolean;
  children?: ReactNode;
}

/** General pill badge with strict 12px floor and semantic signal tinting. */
export function Pill({ tone = "neutral", mono = false, className, children, ...props }: PillProps) {
  return (
    <span
      data-tone={tone}
      className={clsx("lumen-pill", mono && "lumen-mono", className)}
      {...props}
    >
      {children}
    </span>
  );
}

export interface StatusChipProps extends HTMLAttributes<HTMLSpanElement> {
  tone: SignalTone;
  label: string;
  mono?: boolean;
}

/** Operational status chip pairing a steady dot (never pulsing) with semantic tint and label. */
export function StatusChip({ tone, label, mono = false, className, ...props }: StatusChipProps) {
  return (
    <span
      data-tone={tone}
      className={clsx("lumen-pill", mono && "lumen-mono", className)}
      {...props}
    >
      <span className="lumen-status-dot" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export interface FilterChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
  children: ReactNode;
}

/** Multi-select filter toggle chip exposing explicit `aria-pressed` semantics. */
export function FilterChip({
  pressed,
  onPressedChange,
  className,
  children,
  onClick,
  ...props
}: FilterChipProps) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={clsx("lumen-filter-chip", className)}
      onClick={(e) => {
        onClick?.(e);
        onPressedChange(!pressed);
      }}
      {...props}
    >
      {children}
    </button>
  );
}

export interface RemovableTagProps extends HTMLAttributes<HTMLSpanElement> {
  label: string;
  onRemove: () => void;
  removeLabel?: string;
}

/** Removable `@mention` or reference asset chip with explicit remove button. */
export function RemovableTag({
  label,
  onRemove,
  removeLabel,
  className,
  ...props
}: RemovableTagProps) {
  return (
    <span className={clsx("lumen-tag", className)} {...props}>
      <span>{label}</span>
      <button
        type="button"
        className="lumen-tag-remove"
        aria-label={removeLabel ?? `Remove ${label}`}
        onClick={onRemove}
      >
        <CloseIcon size={12} />
      </button>
    </span>
  );
}

export interface FocalPillProps extends HTMLAttributes<HTMLDivElement> {
  leadingIcon?: ReactNode;
  trailing?: ReactNode;
  children: ReactNode;
}

/** High-contrast `--focal-pill-bg` command anchor over true OLED void beds. */
export function FocalPill({
  leadingIcon,
  trailing,
  className,
  children,
  ...props
}: FocalPillProps) {
  return (
    <div className={clsx("lumen-focal-pill", className)} {...props}>
      {leadingIcon}
      <span style={{ flex: 1, minWidth: 0 }}>{children}</span>
      {trailing}
    </div>
  );
}
