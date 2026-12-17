"use client";

/**
 * Lumen Studio v2 frequency-gated motion constants and damped spring physics.
 *
 * Frequency gate:
 * - High-frequency keyboard triage (J/K, Cmd+K, tabs, rail switches): 0ms (instant)
 * - Press / hover feedback: 140ms
 * - Small state changes & 3-card stack fan: 220ms
 * - Modals & dialogs: 260ms enter (180ms exit)
 * - Slide-over drawers: 380ms
 * - Hold-to-Confirm destructive fill: 2000ms (200ms snap-back)
 * - Ambient orb mood shifts: 900ms
 */

import { useEffect, useState } from "react";

export const MOTION_DURATIONS_MS = {
  instant: 0,
  press: 140,
  state: 220,
  overlay: 260,
  overlayExit: 180,
  drawer: 380,
  hold: 2000,
  holdReset: 200,
  staggerStep: 30,
  staggerCap: 120,
  ambient: 900,
} as const;

export const MOTION_DURATIONS_SEC = {
  instant: 0,
  press: 0.14,
  state: 0.22,
  overlay: 0.26,
  overlayExit: 0.18,
  drawer: 0.38,
  hold: 2,
  holdReset: 0.2,
  staggerStep: 0.03,
  staggerCap: 0.12,
  ambient: 0.9,
} as const;

export const MOTION_EASINGS = {
  outExpo: [0.16, 1, 0.3, 1],
  uiOut: [0.23, 1, 0.32, 1],
  uiInOut: [0.77, 0, 0.175, 1],
  drawer: [0.32, 0.72, 0, 1],
  inExpo: [0.7, 0, 0.84, 0],
  ambient: [0.2, 0, 0, 1],
} as const satisfies Record<string, readonly [number, number, number, number]>;

export const MOTION_EASING_CSS: Readonly<Record<keyof typeof MOTION_EASINGS, string>> = {
  outExpo: "cubic-bezier(0.16, 1, 0.3, 1)",
  uiOut: "cubic-bezier(0.23, 1, 0.32, 1)",
  uiInOut: "cubic-bezier(0.77, 0, 0.175, 1)",
  drawer: "cubic-bezier(0.32, 0.72, 0, 1)",
  inExpo: "cubic-bezier(0.7, 0, 0.84, 0)",
  ambient: "cubic-bezier(0.2, 0, 0, 1)",
};

export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass?: number;
  precision?: number;
}

export interface SpringState {
  value: number;
  velocity: number;
}

/** Calibrated spring profiles; `gesture` preserves velocity across mid-flight reversals. */
export const MOTION_SPRINGS = {
  gesture: { stiffness: 340, damping: 28, mass: 1, precision: 0.001 },
  control: { stiffness: 620, damping: 42, mass: 1, precision: 0.001 },
  surface: { stiffness: 420, damping: 34, mass: 1, precision: 0.001 },
  data: { stiffness: 320, damping: 36, mass: 1, precision: 0.001 },
} as const satisfies Record<string, Required<SpringConfig>>;

const MAX_SUBSTEP_SEC = 1 / 120;

/** Advance a damped harmonic spring by `dtSec` using sub-stepped semi-implicit Euler integration. */
export function stepSpring(
  state: SpringState,
  target: number,
  dtSec: number,
  config: SpringConfig = MOTION_SPRINGS.gesture,
): SpringState {
  if (!Number.isFinite(dtSec) || dtSec <= 0) return state;
  const mass = Math.max(0.01, config.mass ?? 1);
  const precision = config.precision ?? 0.001;
  const clampedDt = Math.min(dtSec, 0.1);
  const steps = Math.max(1, Math.ceil(clampedDt / MAX_SUBSTEP_SEC));
  const h = clampedDt / steps;

  let value = state.value;
  let velocity = state.velocity;

  for (let i = 0; i < steps; i++) {
    const force = -config.stiffness * (value - target);
    const damper = -config.damping * velocity;
    const accel = (force + damper) / mass;
    velocity += accel * h;
    value += velocity * h;
  }

  if (Math.abs(target - value) <= precision && Math.abs(velocity) <= precision) {
    return { value: target, velocity: 0 };
  }
  return { value, velocity };
}

/** True when a spring has settled within `precision` of `target` with negligible velocity. */
export function isSpringSettled(
  state: SpringState,
  target: number,
  precision: number = MOTION_SPRINGS.gesture.precision,
): boolean {
  return Math.abs(target - state.value) <= precision && Math.abs(state.velocity) <= precision;
}

/** Capped collection stagger delay: `30ms * min(index, 4) <= 120ms`. */
export function staggerDelayMs(
  index: number,
  stepMs: number = MOTION_DURATIONS_MS.staggerStep,
  maxIndex = 4,
): number {
  const clamped = Math.min(Math.max(0, Math.floor(index)), maxIndex);
  return clamped * stepMs;
}

/** True when OS `prefers-reduced-motion: reduce` or `[data-motion="reduced"]` is active. SSR-safe. */
export function isReducedMotionPreferred(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  if (document.documentElement?.dataset?.motion === "reduced") return true;
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

/** Resolve a duration in ms, collapsing to `0` under reduced motion. */
export function resolveDurationMs(
  ms: number,
  reduced: boolean = isReducedMotionPreferred(),
): number {
  return reduced ? MOTION_DURATIONS_MS.instant : Math.max(0, ms);
}

export interface SpringDriverOptions {
  initial?: number;
  config?: SpringConfig;
  onUpdate: (value: number, velocity: number) => void;
  onRest?: (value: number) => void;
}

export interface SpringDriver {
  setTarget: (nextTarget: number) => void;
  jump: (nextValue: number) => void;
  stop: () => void;
  getState: () => SpringState;
}

/** Interruptible RAF damped spring driver honoring `prefers-reduced-motion` automatically. */
export function createSpringDriver(options: SpringDriverOptions): SpringDriver {
  const config = options.config ?? MOTION_SPRINGS.gesture;
  let state: SpringState = { value: options.initial ?? 0, velocity: 0 };
  let target = state.value;
  let rafId = 0;
  let lastTime = 0;

  const stop = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    lastTime = 0;
  };

  const tick = (now: number) => {
    rafId = 0;
    const dtSec = lastTime > 0 ? (now - lastTime) / 1000 : 1 / 60;
    lastTime = now;
    state = stepSpring(state, target, dtSec, config);
    options.onUpdate(state.value, state.velocity);
    if (isSpringSettled(state, target, config.precision)) {
      state = { value: target, velocity: 0 };
      lastTime = 0;
      options.onRest?.(target);
      return;
    }
    rafId = requestAnimationFrame(tick);
  };

  const setTarget = (nextTarget: number) => {
    target = nextTarget;
    if (isReducedMotionPreferred() || typeof requestAnimationFrame === "undefined") {
      stop();
      state = { value: nextTarget, velocity: 0 };
      options.onUpdate(nextTarget, 0);
      options.onRest?.(nextTarget);
      return;
    }
    if (!rafId) {
      lastTime = 0;
      rafId = requestAnimationFrame(tick);
    }
  };

  const jump = (nextValue: number) => {
    stop();
    target = nextValue;
    state = { value: nextValue, velocity: 0 };
    options.onUpdate(nextValue, 0);
  };

  return {
    setTarget,
    jump,
    stop,
    getState: () => ({ ...state }),
  };
}

/** React hook subscribing to system `prefers-reduced-motion` and `[data-motion="reduced"]`. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => isReducedMotionPreferred());

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(isReducedMotionPreferred());
    sync();

    query?.addEventListener?.("change", sync);
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-motion"],
    });

    return () => {
      query?.removeEventListener?.("change", sync);
      observer.disconnect();
    };
  }, []);

  return reduced;
}
