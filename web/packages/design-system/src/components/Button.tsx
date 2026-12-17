"use client";

import clsx from "clsx";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";

import { CheckIcon, ShieldIcon } from "../icons/index.js";
import type { SurfaceKind } from "../lib/material.js";
import { MOTION_DURATIONS_MS } from "../lib/motion.js";
import { playSound } from "../lib/sound.js";

export type ButtonVariant = "primary" | "solid" | "glass" | "outline" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg" | "icon";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  surface?: SurfaceKind;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
}

/** Core Lumen Studio pill button across all 6 calibrated variants. */
export function Button({
  variant = "primary",
  size = "md",
  loading = false,
  disabled = false,
  surface,
  leadingIcon,
  trailingIcon,
  className,
  type = "button",
  children,
  ...props
}: ButtonProps) {
  const isDisabled = disabled || loading;
  const resolvedSurface: SurfaceKind | undefined =
    surface ??
    (variant === "glass"
      ? "control"
      : variant === "primary" || variant === "danger"
        ? "accent"
        : undefined);

  return (
    <button
      type={type}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      data-variant={variant}
      data-size={size}
      data-surface={resolvedSurface}
      className={clsx("lumen-btn", className)}
      {...props}
    >
      {loading ? <span className="lumen-spinner" aria-hidden="true" /> : leadingIcon}
      {children}
      {!loading ? trailingIcon : null}
    </button>
  );
}

export interface HoldToConfirmButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> {
  label: string;
  holdingLabel?: string;
  confirmedLabel?: string;
  /** Hold duration in ms before confirmation fires (defaults to 2000ms). */
  durationMs?: number;
  /** Optional cooldown in ms before confirmed state resets back to idle (0 keeps confirmed). */
  resetAfterMs?: number;
  onConfirm: () => void;
  onCancelHold?: () => void;
}

/**
 * Destructive/gated confirmation control requiring a continuous 2.0s hold
 * via pointer OR keyboard (Enter/Space) with clean 200ms snap-back on early release.
 */
export function HoldToConfirmButton({
  label,
  holdingLabel = "Keep holding...",
  confirmedLabel = "Confirmed",
  durationMs = MOTION_DURATIONS_MS.hold,
  resetAfterMs = 2400,
  disabled = false,
  onConfirm,
  onCancelHold,
  className,
  style,
  onPointerDown,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: HoldToConfirmButtonProps) {
  const [holding, setHolding] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const holdTimerRef = useRef<number | null>(null);
  const resetTimerRef = useRef<number | null>(null);
  const holdingRef = useRef(false);

  const clearHoldTimer = useCallback(() => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }, []);

  const clearResetTimer = useCallback(() => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearHoldTimer();
      clearResetTimer();
    };
  }, [clearHoldTimer, clearResetTimer]);

  const startHold = useCallback(() => {
    if (disabled || holdingRef.current) return;
    clearResetTimer();
    setConfirmed(false);
    holdingRef.current = true;
    setHolding(true);
    playSound("holdTick");

    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      holdingRef.current = false;
      setHolding(false);
      setConfirmed(true);
      playSound("approve");
      onConfirm();
      if (resetAfterMs > 0) {
        resetTimerRef.current = window.setTimeout(() => {
          resetTimerRef.current = null;
          setConfirmed(false);
        }, resetAfterMs);
      }
    }, durationMs);
  }, [clearResetTimer, disabled, durationMs, onConfirm, resetAfterMs]);

  const cancelHold = useCallback(() => {
    if (!holdingRef.current) return;
    clearHoldTimer();
    holdingRef.current = false;
    setHolding(false);
    onCancelHold?.();
  }, [clearHoldTimer, onCancelHold]);

  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    onPointerDown?.(event);
    if (event.button !== 0 && event.pointerType === "mouse") return;
    startHold();
  };

  const handlePointerRelease = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.type === "pointerup") onPointerUp?.(event);
    if (event.type === "pointerleave") onPointerLeave?.(event);
    if (event.type === "pointercancel") onPointerCancel?.(event);
    cancelHold();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    onKeyDown?.(event);
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (event.repeat) return;
    startHold();
  };

  const handleKeyUp = (event: KeyboardEvent<HTMLButtonElement>) => {
    onKeyUp?.(event);
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    cancelHold();
  };

  const mergedStyle = {
    ...style,
    "--lumen-hold-duration": `${durationMs}ms`,
  } as CSSProperties;

  return (
    <button
      type="button"
      disabled={disabled}
      data-surface="control"
      data-holding={holding ? "true" : "false"}
      data-confirmed={confirmed ? "true" : "false"}
      aria-live="polite"
      className={clsx("lumen-btn lumen-hold-btn", className)}
      style={mergedStyle}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerRelease}
      onPointerLeave={handlePointerRelease}
      onPointerCancel={handlePointerRelease}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onBlur={(e) => {
        onBlur?.(e);
        cancelHold();
      }}
      {...props}
    >
      <span className="lumen-hold-fill" aria-hidden="true" />
      <span className="lumen-hold-content">
        {confirmed ? <CheckIcon size={16} /> : <ShieldIcon size={16} />}
        <span>{confirmed ? confirmedLabel : holding ? holdingLabel : label}</span>
      </span>
    </button>
  );
}
