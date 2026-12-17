"use client";

import clsx from "clsx";
import type { HTMLAttributes, ReactNode } from "react";

import type { Material, SurfaceKind } from "../lib/material.js";

export interface GlassSurfaceProps extends HTMLAttributes<HTMLDivElement> {
  surface?: SurfaceKind;
  /** Optional local material override (`solid`, `frosted`, or `liquid`). */
  material?: Material;
  /** Disable Chromium SVG lens displacement on full-width bars or strips. */
  disableLens?: boolean;
  children?: ReactNode;
}

/** Optical glass container participating in `[data-material]` & `[data-surface]` rules. */
export function GlassSurface({
  surface = "floating",
  material,
  disableLens = false,
  className,
  children,
  ...props
}: GlassSurfaceProps) {
  const inner = (
    <div
      data-surface={surface}
      data-lumen-lens={disableLens ? "off" : undefined}
      className={clsx("lumen-glass-surface", className)}
      {...props}
    >
      {children}
    </div>
  );

  if (material) {
    return <div data-material={material}>{inner}</div>;
  }
  return inner;
}

export type CardVariant = "panel" | "elevated";

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: CardVariant;
  /** Opt in to optical glass surface behavior (`panel` thickness). */
  glass?: boolean;
  children?: ReactNode;
}

/** Grounded Tier-1 tonal obsidian card (`1px` `--hairline-subtle`, zero ghost drop shadow). */
export function Card({
  variant = "panel",
  glass = false,
  className,
  children,
  ...props
}: CardProps) {
  return (
    <div
      data-card-variant={variant}
      data-surface={glass ? "panel" : undefined}
      className={clsx("lumen-card", className)}
      {...props}
    >
      {children}
    </div>
  );
}
