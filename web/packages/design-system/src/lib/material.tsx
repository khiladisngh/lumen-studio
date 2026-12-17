"use client";

/**
 * Lumen Studio v2 optical glass runtime & React context provider.
 *
 * Drives `[data-material="solid"|"frosted"|"liquid"]` across `[data-surface]` layers,
 * synthesizes per-surface Chromium SVG refraction filters (`--lumen-lens`) and directional
 * rim light maps (`--lumen-rim`), enforces off-screen culling and low-GPU scroll fast-paths,
 * and exposes curated darkroom `GLASS_PRESETS` using Layer 2/3 semantic tokens exclusively.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  bezelWidth,
  lensMap,
  lightVectorFromAngle,
  maxLensShift,
  RIM_WIDTH,
} from "./lens.js";

export type Material = "solid" | "frosted" | "liquid";
export type SurfaceKind = "panel" | "control" | "floating" | "accent";
export type GlassPresetId = "obsidian" | "smoked" | "capsule" | "prism" | "solid";

/** Ordered material modes cycled by surface controls. */
export const MATERIALS: readonly Material[] = ["solid", "frosted", "liquid"];

export interface GlassConfig {
  mode: Material;
  /** Base radius in px written to `--radius` (0..36). */
  radius: number;
  /** Semantic CSS token reference for base tint (e.g. `var(--surface-elevated)`). */
  bgToken: string;
  /** Backdrop saturation percentage (80..240). */
  saturation: number;
  /** Backdrop brightness percentage (50..135), mapped to CSS brightness factor. */
  brightness: number;
  /** Liquid interior blur radius in px (0..40). */
  liquidBlur: number;
  /** Liquid transparency percentage (0..95). */
  liquidTransparency: number;
  /** Panel transparency percentage for dense data cards (0..95). */
  panelTransparency: number;
  /** Panel blur radius in px for dense data cards (0..40). */
  panelBlur: number;
  /** Liquid rim refraction strength percentage (0..300). */
  refraction: number;
  /** Maximum curved rim width in px (6..60). */
  rimWidth: number;
  /** Chromatic RGB dispersion split percentage (0..100). */
  dispersion: number;
  /** Frosted interior blur radius in px (0..60). */
  frostedBlur: number;
  /** Frosted transparency percentage (0..95). */
  frostedTransparency: number;
  /** Specular edge glare percentage (0..100). */
  glare: number;
  /** Specular edge depth inward in px (1..14). */
  rimDepth: number;
  /** Light compass direction in degrees (0 = Top, 90 = Right, 180 = Bottom, 270 = Left). */
  lightAngle: number;
}

export interface GlassPreset {
  id: GlassPresetId;
  label: string;
  description: string;
  config: GlassConfig;
}

/** Curated Lumen Studio darkroom presets calibrated for WCAG AA >= 4.5:1 legibility. */
export const GLASS_PRESETS: Readonly<Record<GlassPresetId, GlassPreset>> = {
  obsidian: {
    id: "obsidian",
    label: "Obsidian",
    description: "Crystal darkroom liquid glass with crisp overhead bevel refraction.",
    config: {
      mode: "liquid",
      radius: 20,
      bgToken: "var(--surface-elevated)",
      saturation: 165,
      brightness: 68,
      liquidBlur: 3.5,
      liquidTransparency: 52,
      panelTransparency: 42,
      panelBlur: 9,
      refraction: 130,
      rimWidth: 20,
      dispersion: 20,
      frostedBlur: 44,
      frostedTransparency: 28,
      glare: 28,
      rimDepth: 3,
      lightAngle: 0,
    },
  },
  smoked: {
    id: "smoked",
    label: "Smoked",
    description: "Signature 44px smoked frosted glass calibrated for Dailies media overlays.",
    config: {
      mode: "frosted",
      radius: 16,
      bgToken: "var(--surface-high)",
      saturation: 180,
      brightness: 82,
      liquidBlur: 3.5,
      liquidTransparency: 48,
      panelTransparency: 38,
      panelBlur: 9,
      refraction: 110,
      rimWidth: 20,
      dispersion: 14,
      frostedBlur: 44,
      frostedTransparency: 28,
      glare: 42,
      rimDepth: 3,
      lightAngle: 0,
    },
  },
  capsule: {
    id: "capsule",
    label: "Capsule",
    description: "Dense concentric-radius floating dock glass with restrained top specular.",
    config: {
      mode: "frosted",
      radius: 28,
      bgToken: "var(--surface-high)",
      saturation: 160,
      brightness: 86,
      liquidBlur: 3,
      liquidTransparency: 40,
      panelTransparency: 32,
      panelBlur: 8,
      refraction: 95,
      rimWidth: 18,
      dispersion: 12,
      frostedBlur: 36,
      frostedTransparency: 24,
      glare: 38,
      rimDepth: 2.5,
      lightAngle: 0,
    },
  },
  prism: {
    id: "prism",
    label: "Prism",
    description: "High-refraction liquid glass with diagonal rim glare and RGB dispersion.",
    config: {
      mode: "liquid",
      radius: 16,
      bgToken: "var(--surface-panel)",
      saturation: 185,
      brightness: 62,
      liquidBlur: 2,
      liquidTransparency: 64,
      panelTransparency: 46,
      panelBlur: 7,
      refraction: 240,
      rimWidth: 44,
      dispersion: 72,
      frostedBlur: 36,
      frostedTransparency: 30,
      glare: 68,
      rimDepth: 4,
      lightAngle: 335,
    },
  },
  solid: {
    id: "solid",
    label: "Solid",
    description: "Pure matte OLED obsidian surfaces with zero backdrop blur.",
    config: {
      mode: "solid",
      radius: 16,
      bgToken: "var(--surface-panel)",
      saturation: 100,
      brightness: 100,
      liquidBlur: 0,
      liquidTransparency: 0,
      panelTransparency: 0,
      panelBlur: 0,
      refraction: 0,
      rimWidth: 6,
      dispersion: 0,
      frostedBlur: 0,
      frostedTransparency: 0,
      glare: 0,
      rimDepth: 1,
      lightAngle: 0,
    },
  },
};

export const GLASS_PRESET_LIST: readonly GlassPreset[] = [
  GLASS_PRESETS.obsidian,
  GLASS_PRESETS.smoked,
  GLASS_PRESETS.capsule,
  GLASS_PRESETS.prism,
  GLASS_PRESETS.solid,
];

export const DEFAULT_GLASS_PRESET: GlassPresetId = "obsidian";
export const DEFAULT_GLASS_CONFIG: GlassConfig = GLASS_PRESETS[DEFAULT_GLASS_PRESET].config;

const STORAGE_KEY = "lumen:glass-config-v1";

/** True only on Chromium engines capable of applying SVG filters via `backdrop-filter`. */
export function canRefract(): boolean {
  return typeof navigator !== "undefined" && /Chrome\/\d/.test(navigator.userAgent);
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function normalizeAngle(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((Math.round(deg) % 360) + 360) % 360;
}

/** Apply a `GlassConfig` live to the document root (or explicit target element). SSR-safe. */
export function applyGlassConfig(config: GlassConfig, target?: HTMLElement): void {
  const root = target ?? (typeof document !== "undefined" ? document.documentElement : null);
  if (!root) return;

  const angle = normalizeAngle(config.lightAngle);
  const [lx, ly] = lightVectorFromAngle(angle);

  root.dataset.material = config.mode;
  root.style.setProperty("--radius", `${clamp(config.radius, 0, 36)}px`);
  root.style.setProperty("--lumen-glass-bg", config.bgToken);
  root.style.setProperty("--lumen-glass-saturation", `${clamp(config.saturation, 80, 240)}%`);
  root.style.setProperty(
    "--lumen-glass-brightness",
    (clamp(config.brightness, 50, 135) / 100).toFixed(2),
  );

  root.style.setProperty("--lumen-glass-fog", `${clamp(config.liquidBlur, 0, 40)}px`);
  root.style.setProperty(
    "--lumen-glass-transparency",
    `${clamp(config.liquidTransparency, 0, 95)}%`,
  );
  root.style.setProperty("--lumen-panel-fog", `${clamp(config.panelBlur, 0, 40)}px`);
  root.style.setProperty(
    "--lumen-panel-transparency",
    `${clamp(config.panelTransparency, 0, 95)}%`,
  );

  root.style.setProperty("--lumen-frosted-fog", `${clamp(config.frostedBlur, 0, 60)}px`);
  root.style.setProperty(
    "--lumen-frosted-transparency",
    `${clamp(config.frostedTransparency, 0, 95)}%`,
  );

  root.style.setProperty("--lumen-glass-refraction", `${clamp(config.refraction, 0, 300)}%`);
  root.style.setProperty("--lumen-glass-rim-width", `${clamp(config.rimWidth, 6, 60)}px`);
  root.style.setProperty("--lumen-glass-dispersion", `${clamp(config.dispersion, 0, 100)}%`);

  root.style.setProperty("--lumen-glass-glare", `${clamp(config.glare, 0, 100)}%`);
  root.style.setProperty("--lumen-glass-rim-depth", `${clamp(config.rimDepth, 1, 14)}px`);
  root.style.setProperty("--lumen-glass-light-angle", `${angle}`);
  root.style.setProperty("--lumen-light-x", lx.toFixed(3));
  root.style.setProperty("--lumen-light-y", ly.toFixed(3));
}

// ---------------------------------------------------------------------------------------------
// Chromium SVG Refraction Lens Runtime

const SVG_NS = "http://www.w3.org/2000/svg";
const SURFACES = "[data-surface]";
const LIQUID_SELECTOR = '[data-material="liquid"]';
const PLAIN_MEDIA =
  "(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)";
const MAX_AREA = 2_400_000;
const MAX_LENSES = 48;
const DEFAULT_REFRACTION_PCT = 130;
const MAX_REFRACTION_PCT = 300;
const DEFAULT_DISPERSION_PCT = 20;
const MAX_DISPERSION_PCT = 100;
const DEFAULT_GLARE_PCT = 28;
const MIN_RIM_PX = 6;
const MAX_RIM_PX = 60;
const SPLIT_MAX_AREA = 1_800_000;
const RADIUS_DEBOUNCE_MS = 150;
const VIEWPORT_MARGIN = "120px 0px";
const SLOW_FRAME_MS = 28;
const SCROLL_SETTLE_MS = 120;

const KEEP_CHANNEL: readonly [string, string, string] = [
  "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0",
  "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0",
  "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0",
];

type Optics = {
  refraction: number;
  split: number;
  rim: number;
  glare: number;
  lightAngle: number;
  rimDepth: number;
};

type Lens = {
  filter: SVGElement;
  passes: { node: SVGElement; channel: number }[];
  hasSplit: boolean;
  scale: number;
  limit: number;
  rim: string;
};

function passScale(
  lens: Pick<Lens, "scale" | "limit" | "hasSplit">,
  optics: Optics,
  channel: number,
): number {
  if (!lens.hasSplit) return Math.min(lens.scale * optics.refraction, lens.limit);
  return (
    Math.min(lens.scale * optics.refraction, lens.limit / (1 + optics.split)) *
    (1 + optics.split * channel)
  );
}

function readOptics(): Optics {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: number, min: number, max: number): number => {
    const raw = parseFloat(style.getPropertyValue(name).trim());
    return Number.isFinite(raw) ? Math.min(max, Math.max(min, raw)) : fallback;
  };
  return {
    refraction: (read("--lumen-glass-refraction", DEFAULT_REFRACTION_PCT, 0, MAX_REFRACTION_PCT) / 100) * 1.5,
    split: (read("--lumen-glass-dispersion", DEFAULT_DISPERSION_PCT, 0, MAX_DISPERSION_PCT) / 100) * 0.75,
    rim: Math.round(read("--lumen-glass-rim-width", RIM_WIDTH, MIN_RIM_PX, MAX_RIM_PX)),
    glare: Math.round(read("--lumen-glass-glare", DEFAULT_GLARE_PCT, 0, 100)),
    lightAngle: normalizeAngle(read("--lumen-glass-light-angle", 0, -360, 720)),
    rimDepth: Math.round(read("--lumen-glass-rim-depth", 3, 1, 14) * 10) / 10,
  };
}

function createSvgNode(
  name: string,
  attributes: Record<string, string | number>,
  parent: SVGElement,
): SVGElement {
  const element = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) {
    element.setAttribute(key, String(value));
  }
  parent.appendChild(element);
  return element;
}

function buildLens(
  host: SVGSVGElement,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  id: string,
  width: number,
  height: number,
  radius: number,
  optics: Optics,
): Lens {
  const map = lensMap(width, height, radius, bezelWidth(width, height, optics.rim), {
    light: optics.glare > 0,
    lightAngle: optics.lightAngle,
    rimDepth: optics.rimDepth,
  });

  canvas.width = map.dataWidth;
  canvas.height = map.dataHeight;
  ctx.putImageData(
    new ImageData(
      map.data as Uint8ClampedArray<ArrayBuffer>,
      map.dataWidth,
      map.dataHeight,
    ),
    0,
    0,
  );
  const href = canvas.toDataURL("image/png");

  let rim = "none";
  if (optics.glare > 0 && map.light.length > 0) {
    canvas.width = map.width;
    canvas.height = map.height;
    const lightPixels = map.light;
    if (optics.glare !== DEFAULT_GLARE_PCT) {
      const glareScale = optics.glare / DEFAULT_GLARE_PCT;
      for (let i = 3; i < lightPixels.length; i += 4) {
        const alpha = lightPixels[i] ?? 0;
        if (alpha > 0) {
          lightPixels[i] = Math.min(255, Math.round(alpha * glareScale));
        }
      }
    }
    ctx.putImageData(
      new ImageData(
        lightPixels as Uint8ClampedArray<ArrayBuffer>,
        map.width,
        map.height,
      ),
      0,
      0,
    );
    rim = `url(${canvas.toDataURL("image/png")})`;
  }

  const box = { x: 0, y: 0, width, height };
  const filter = createSvgNode(
    "filter",
    { id, filterUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB", ...box },
    host,
  );
  createSvgNode("feImage", { href, preserveAspectRatio: "none", result: "map", ...box }, filter);

  const hasSplit = width * height <= SPLIT_MAX_AREA;
  const lens = {
    scale: map.scale,
    limit: (maxLensShift(width, height) * 255) / 127,
    hasSplit,
  };
  const channels = hasSplit ? [1, 0, -1] : [0];
  const passes = channels.map((channel, index) => {
    const pass = createSvgNode(
      "feDisplacementMap",
      {
        in: "SourceGraphic",
        in2: "map",
        scale: passScale(lens, optics, channel),
        xChannelSelector: "R",
        yChannelSelector: "G",
        result: `bent${index}`,
      },
      filter,
    );
    if (hasSplit) {
      createSvgNode(
        "feColorMatrix",
        {
          in: `bent${index}`,
          type: "matrix",
          values: KEEP_CHANNEL[index] ?? KEEP_CHANNEL[0],
          result: `one${index}`,
        },
        filter,
      );
    }
    return { node: pass, channel };
  });
  if (hasSplit) {
    createSvgNode("feBlend", { in: "one0", in2: "one1", mode: "screen", result: "two" }, filter);
    createSvgNode("feBlend", { in: "two", in2: "one2", mode: "screen" }, filter);
  }

  return { filter, passes, rim, ...lens };
}

function resolveCausticSurface(target: Element): HTMLElement | null {
  const initial = target.closest<HTMLElement>(SURFACES);
  if (!initial || initial.dataset.surface === "accent") return null;
  if (initial.closest(LIQUID_SELECTOR) === null) return null;
  let surface: HTMLElement = initial;
  while (surface.dataset.surface !== "floating") {
    const parent: HTMLElement | null =
      surface.parentElement?.closest<HTMLElement>(SURFACES) ?? null;
    if (!parent || parent.closest(LIQUID_SELECTOR) === null) break;
    surface = parent;
  }
  return surface.dataset.surface === "accent" ? null : surface;
}

function watchLenses(host: SVGSVGElement): () => void {
  const lenses = new Map<string, Lens & { users: number }>();
  const fitted = new Map<Element, string>();
  const watched = new Set<Element>();
  const visible = new Set<Element>();

  const plain = window.matchMedia(PLAIN_MEDIA);
  const hoverCapable = window.matchMedia("(hover: hover)");
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");

  let active = false;
  let causticsBound = false;
  let optics = readOptics();
  let paramFrame = 0;
  let radiusTimer = 0;
  let lastMaterial = document.documentElement.dataset.material;
  let lastRadius = document.documentElement.style.getPropertyValue("--radius");

  let scrollEndTimer = 0;
  let scrollProbeRaf = 0;
  let scrolling = false;
  let lastFrameTime = 0;
  let slowFrames = 0;

  let causticEl: HTMLElement | null = null;
  let pointerRaf = 0;
  let pendingPointer: { target: EventTarget | null; x: number; y: number } | null = null;

  const hasLiquid = (): boolean =>
    document.documentElement.dataset.material === "liquid" ||
    document.body.querySelector(LIQUID_SELECTOR) !== null;

  const clearCaustic = (el: HTMLElement | null) => {
    if (!el) return;
    el.style.removeProperty("--lumen-mx");
    el.style.removeProperty("--lumen-my");
  };

  const resetScrollSuspend = () => {
    window.clearTimeout(scrollEndTimer);
    scrollEndTimer = 0;
    if (scrollProbeRaf) {
      cancelAnimationFrame(scrollProbeRaf);
      scrollProbeRaf = 0;
    }
    scrolling = false;
    lastFrameTime = 0;
    slowFrames = 0;
    delete document.documentElement.dataset.lensScroll;
  };

  const probeScroll = (now: number) => {
    scrollProbeRaf = 0;
    if (!scrolling || !active) return;
    if (lastFrameTime > 0) {
      if (now - lastFrameTime > SLOW_FRAME_MS) {
        slowFrames++;
        if (slowFrames >= 2) {
          document.documentElement.dataset.lensScroll = "";
          return;
        }
      } else {
        slowFrames = 0;
      }
    }
    lastFrameTime = now;
    scrollProbeRaf = requestAnimationFrame(probeScroll);
  };

  const onScroll = () => {
    if (!active) return;
    if (lenses.size === 0 && document.documentElement.dataset.lensScroll === undefined) return;
    window.clearTimeout(scrollEndTimer);
    scrollEndTimer = window.setTimeout(resetScrollSuspend, SCROLL_SETTLE_MS);
    if (!scrolling) {
      scrolling = true;
      slowFrames = 0;
      lastFrameTime = 0;
      scrollProbeRaf = requestAnimationFrame(probeScroll);
    }
  };

  const flushPointer = () => {
    pointerRaf = 0;
    const nextEvent = pendingPointer;
    pendingPointer = null;
    if (!nextEvent || !(nextEvent.target instanceof Element)) {
      clearCaustic(causticEl);
      causticEl = null;
      return;
    }

    const next = resolveCausticSurface(nextEvent.target);
    if (causticEl && causticEl !== next) clearCaustic(causticEl);
    causticEl = next;
    if (!next) return;

    const rect = next.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const mx = Math.min(100, Math.max(0, ((nextEvent.x - rect.left) / rect.width) * 100));
    const my = Math.min(100, Math.max(0, ((nextEvent.y - rect.top) / rect.height) * 100));
    next.style.setProperty("--lumen-mx", `${mx.toFixed(1)}%`);
    next.style.setProperty("--lumen-my", `${my.toFixed(1)}%`);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
    pendingPointer = { target: event.target, x: event.clientX, y: event.clientY };
    if (!pointerRaf) pointerRaf = requestAnimationFrame(flushPointer);
  };

  const onPointerOut = (event: PointerEvent) => {
    if (!causticEl) return;
    const related = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (!related || !causticEl.contains(related)) {
      clearCaustic(causticEl);
      causticEl = null;
    }
  };

  const syncCaustics = () => {
    const shouldBind =
      active &&
      hoverCapable.matches &&
      !reducedMotion.matches &&
      document.documentElement.dataset.motion !== "reduced";
    if (shouldBind === causticsBound) return;
    causticsBound = shouldBind;
    if (shouldBind) {
      document.addEventListener("pointermove", onPointerMove, { passive: true });
      document.addEventListener("pointerout", onPointerOut, { passive: true });
    } else {
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerout", onPointerOut);
      if (pointerRaf) {
        cancelAnimationFrame(pointerRaf);
        pointerRaf = 0;
      }
      pendingPointer = null;
      clearCaustic(causticEl);
      causticEl = null;
    }
  };

  const release = (surface: Element) => {
    const key = fitted.get(surface);
    if (!key) return;
    fitted.delete(surface);
    if (surface instanceof HTMLElement) {
      surface.style.removeProperty("--lumen-lens");
      surface.style.removeProperty("--lumen-rim");
      delete surface.dataset.lens;
    }
    const lens = lenses.get(key);
    if (lens && --lens.users === 0) {
      lens.filter.remove();
      lenses.delete(key);
    }
  };

  const fit = (surface: Element) => {
    if (!(surface instanceof HTMLElement) || !ctx) return;
    if (
      !active ||
      !surface.isConnected ||
      plain.matches ||
      !visible.has(surface) ||
      surface.dataset.surface === "accent" ||
      (surface.dataset.surface !== "floating" && surface.parentElement?.closest(SURFACES) != null) ||
      surface.closest('[data-lumen-lens="off"]') !== null ||
      surface.closest(LIQUID_SELECTOR) === null
    ) {
      return release(surface);
    }

    const width = surface.offsetWidth;
    const height = surface.offsetHeight;
    if (Math.min(width, height) < 24 || width * height > MAX_AREA) {
      return release(surface);
    }

    const corner = getComputedStyle(surface).borderTopLeftRadius;
    const size = parseFloat(corner) || 0;
    const radius = Math.round(
      Math.min(
        corner.endsWith("%") ? (Math.min(width, height) * size) / 100 : size,
        width / 2,
        height / 2,
      ),
    );
    const key = `${width}x${height}r${radius}${optics.glare === DEFAULT_GLARE_PCT ? "" : `g${optics.glare}`}${optics.rim === RIM_WIDTH ? "" : `w${optics.rim}`}${optics.lightAngle === 0 ? "" : `a${optics.lightAngle}`}${optics.rimDepth === 3 ? "" : `d${String(optics.rimDepth).replace(".", "_")}`}`;
    if (fitted.get(surface) === key) return;
    release(surface);

    if (!lenses.has(key) && lenses.size >= MAX_LENSES) return;
    const id = `lumen-lens-${key}`;
    let lens = lenses.get(key);
    if (!lens) {
      const built = buildLens(host, canvas, ctx, id, width, height, radius, optics);
      lens = { ...built, users: 0 };
      lenses.set(key, lens);
    }
    lens.users++;
    fitted.set(surface, key);
    surface.style.setProperty("--lumen-lens", `url(#${id})`);
    surface.style.setProperty("--lumen-rim", lens.rim);
    surface.dataset.lens = "";
  };

  const refit = () => {
    if (!active) return;
    optics = readOptics();
    watched.forEach(fit);
  };

  const syncParams = () => {
    paramFrame = 0;
    const next = readOptics();
    const bend = next.refraction !== optics.refraction || next.split !== optics.split;
    const rimOrGlare =
      next.rim !== optics.rim ||
      next.glare !== optics.glare ||
      next.lightAngle !== optics.lightAngle ||
      next.rimDepth !== optics.rimDepth;
    optics = next;
    if (bend) {
      lenses.forEach((lens) => {
        for (const pass of lens.passes) {
          pass.node.setAttribute("scale", String(passScale(lens, optics, pass.channel)));
        }
      });
    }
    if (rimOrGlare) {
      window.clearTimeout(radiusTimer);
      radiusTimer = window.setTimeout(refit, RADIUS_DEBOUNCE_MS);
    }
  };

  const scheduleSync = () => {
    if (!active || paramFrame) return;
    paramFrame = requestAnimationFrame(syncParams);
  };

  const sizes = new ResizeObserver((entries) => {
    for (const entry of entries) fit(entry.target);
  });

  const visibility =
    typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver(
          (entries) => {
            const entering: Element[] = [];
            for (const entry of entries) {
              if (entry.isIntersecting) {
                visible.add(entry.target);
                entering.push(entry.target);
              } else {
                visible.delete(entry.target);
                release(entry.target);
              }
            }
            for (const target of entering) fit(target);
          },
          { rootMargin: VIEWPORT_MARGIN },
        )
      : null;

  const scan = (records?: MutationRecord[]) => {
    if (!active) return;
    if (records && records.every((r) => host.contains(r.target))) return;

    let attrChanged = false;
    let materialMutated = false;
    if (records) {
      for (const r of records) {
        if (r.type === "attributes") {
          attrChanged = true;
          if (r.attributeName === "data-material") materialMutated = true;
        }
      }
    }

    if (materialMutated && !hasLiquid()) {
      deactivate();
      return;
    }

    for (const surface of watched) {
      if (surface.isConnected && surface.matches(SURFACES)) continue;
      watched.delete(surface);
      visible.delete(surface);
      sizes.unobserve(surface);
      visibility?.unobserve(surface);
      release(surface);
    }

    for (const surface of document.querySelectorAll(SURFACES)) {
      if (watched.has(surface)) continue;
      watched.add(surface);
      if (visibility) visibility.observe(surface);
      else visible.add(surface);
      sizes.observe(surface);
    }

    if (attrChanged) watched.forEach(fit);
  };

  const page = new MutationObserver(scan);

  const activate = () => {
    if (active) return;
    active = true;
    optics = readOptics();
    page.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-surface", "data-lumen-lens", "data-material"],
    });
    window.addEventListener("scroll", onScroll, { passive: true });
    syncCaustics();
    scan();
  };

  const deactivate = () => {
    if (!active) return;
    active = false;
    if (paramFrame) {
      cancelAnimationFrame(paramFrame);
      paramFrame = 0;
    }
    window.clearTimeout(radiusTimer);
    radiusTimer = 0;
    page.disconnect();
    sizes.disconnect();
    visibility?.disconnect();
    window.removeEventListener("scroll", onScroll);
    resetScrollSuspend();
    syncCaustics();
    watched.clear();
    visible.clear();
    [...fitted.keys()].forEach(release);
  };

  const onRootMutation = (records: MutationRecord[]) => {
    const curMaterial = document.documentElement.dataset.material;
    const curRadius = document.documentElement.style.getPropertyValue("--radius");
    const classChanged = records.some((r) => r.attributeName === "class");
    const motionChanged = records.some((r) => r.attributeName === "data-motion");
    const materialChanged = curMaterial !== lastMaterial;
    const radiusChanged = curRadius !== lastRadius;
    lastMaterial = curMaterial;
    lastRadius = curRadius;

    if (motionChanged) syncCaustics();

    if (materialChanged) {
      if (hasLiquid()) {
        if (!active) activate();
        else {
          window.clearTimeout(radiusTimer);
          refit();
        }
      } else {
        deactivate();
      }
      return;
    }

    if (!active) return;

    scheduleSync();

    if (classChanged) {
      window.clearTimeout(radiusTimer);
      refit();
    } else if (radiusChanged) {
      window.clearTimeout(radiusTimer);
      radiusTimer = window.setTimeout(refit, RADIUS_DEBOUNCE_MS);
    }
  };

  const root = new MutationObserver(onRootMutation);
  root.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-material", "style", "class", "data-motion"],
  });
  plain.addEventListener("change", refit);
  hoverCapable.addEventListener("change", syncCaustics);
  reducedMotion.addEventListener("change", syncCaustics);

  if (hasLiquid()) activate();

  return () => {
    deactivate();
    root.disconnect();
    plain.removeEventListener("change", refit);
    hoverCapable.removeEventListener("change", syncCaustics);
    reducedMotion.removeEventListener("change", syncCaustics);
  };
}

/**
 * Hidden SVG filter host managing per-surface liquid refraction lenses in Chromium.
 * Automatically mounted by `MaterialProvider`; may also be rendered standalone once at root.
 */
export function MaterialFilter() {
  const host = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (!canRefract() || !host.current) return;
    document.documentElement.dataset.refraction = "";
    return watchLenses(host.current);
  }, []);
  return (
    <svg
      ref={host}
      width="0"
      height="0"
      aria-hidden="true"
      focusable="false"
      style={{ position: "absolute" }}
    />
  );
}

// ---------------------------------------------------------------------------------------------
// React Material Provider & Hook

function isValidPresetId(value: unknown): value is GlassPresetId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(GLASS_PRESETS, value);
}

const MATERIAL_DEFAULT_PRESET: Readonly<Record<Material, GlassPresetId>> = {
  solid: "solid",
  frosted: "smoked",
  liquid: "obsidian",
};

function findMatchingPreset(config: GlassConfig): GlassPresetId | null {
  for (const preset of GLASS_PRESET_LIST) {
    const p = preset.config;
    if (
      p.mode === config.mode &&
      p.radius === config.radius &&
      p.bgToken === config.bgToken &&
      p.saturation === config.saturation &&
      p.brightness === config.brightness &&
      p.liquidBlur === config.liquidBlur &&
      p.liquidTransparency === config.liquidTransparency &&
      p.panelTransparency === config.panelTransparency &&
      p.panelBlur === config.panelBlur &&
      p.refraction === config.refraction &&
      p.rimWidth === config.rimWidth &&
      p.dispersion === config.dispersion &&
      p.frostedBlur === config.frostedBlur &&
      p.frostedTransparency === config.frostedTransparency &&
      p.glare === config.glare &&
      p.rimDepth === config.rimDepth &&
      p.lightAngle === config.lightAngle
    ) {
      return preset.id;
    }
  }
  return null;
}

function hasZeroedOpticsForMode(config: GlassConfig, mode: Material): boolean {
  if (mode === "frosted") {
    return config.frostedBlur <= 0 && config.frostedTransparency <= 0;
  }
  if (mode === "liquid") {
    return config.liquidBlur <= 0 && config.liquidTransparency <= 0 && config.refraction <= 0;
  }
  return false;
}

/**
 * Compute the next `{ preset, config }` when switching material modes.
 * Switching out of `solid` (or from zeroed glass optics) restores calibrated defaults
 * (`smoked` for `frosted`, `obsidian` for `liquid`), and `preset` stays strictly aligned
 * with the active mode (matching preset id or `null`, never a mismatched preset).
 */
export function resolveMaterialTransition(
  prev: { preset: GlassPresetId | null; config: GlassConfig },
  mode: Material,
): { preset: GlassPresetId | null; config: GlassConfig } {
  if (mode === "solid") {
    return { preset: "solid", config: { ...GLASS_PRESETS.solid.config } };
  }
  if (prev.config.mode === "solid" || hasZeroedOpticsForMode(prev.config, mode)) {
    const fallbackId = MATERIAL_DEFAULT_PRESET[mode];
    return { preset: fallbackId, config: { ...GLASS_PRESETS[fallbackId].config } };
  }
  const nextConfig: GlassConfig = { ...prev.config, mode };
  return {
    preset: findMatchingPreset(nextConfig),
    config: nextConfig,
  };
}

function loadStoredGlassConfig(
  fallbackPreset: GlassPresetId,
): { preset: GlassPresetId | null; config: GlassConfig } {
  const base = GLASS_PRESETS[fallbackPreset].config;
  if (typeof window === "undefined") {
    return { preset: fallbackPreset, config: base };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { preset: fallbackPreset, config: base };
    const parsed = JSON.parse(raw) as { preset?: unknown; config?: Partial<GlassConfig> };
    const merged: GlassConfig = {
      ...base,
      ...(parsed.config ?? {}),
    };
    if (!MATERIALS.includes(merged.mode)) merged.mode = base.mode;
    const preset =
      isValidPresetId(parsed.preset) && GLASS_PRESETS[parsed.preset].config.mode === merged.mode
        ? parsed.preset
        : findMatchingPreset(merged);
    return { preset, config: merged };
  } catch {
    return { preset: fallbackPreset, config: base };
  }
}

export interface MaterialContextValue {
  material: Material;
  preset: GlassPresetId | null;
  config: GlassConfig;
  canRefract: boolean;
  setMaterial: (mode: Material) => void;
  setPreset: (presetId: GlassPresetId) => void;
  updateConfig: (patch: Partial<GlassConfig>) => void;
  resetConfig: () => void;
}

const MaterialContext = createContext<MaterialContextValue | null>(null);

export interface MaterialProviderProps {
  defaultPreset?: GlassPresetId;
  persist?: boolean;
  children?: ReactNode;
}

/** Root provider managing darkroom optical glass state, CSS variables, and SVG refraction lenses. */
export function MaterialProvider({
  defaultPreset = DEFAULT_GLASS_PRESET,
  persist = true,
  children,
}: MaterialProviderProps) {
  const [state, setState] = useState<{ preset: GlassPresetId | null; config: GlassConfig }>(() =>
    persist
      ? loadStoredGlassConfig(defaultPreset)
      : { preset: defaultPreset, config: GLASS_PRESETS[defaultPreset].config },
  );

  useEffect(() => {
    applyGlassConfig(state.config);
    if (!persist || typeof window === "undefined") return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Storage blocked in private browsing; keep active in-memory config.
    }
  }, [state, persist]);

  const setPreset = useCallback((presetId: GlassPresetId) => {
    setState({ preset: presetId, config: { ...GLASS_PRESETS[presetId].config } });
  }, []);

  const setMaterial = useCallback((mode: Material) => {
    setState((prev) => resolveMaterialTransition(prev, mode));
  }, []);

  const updateConfig = useCallback((patch: Partial<GlassConfig>) => {
    setState((prev) => ({
      preset: null,
      config: { ...prev.config, ...patch },
    }));
  }, []);

  const resetConfig = useCallback(() => {
    if (persist && typeof window !== "undefined") {
      try {
        window.localStorage.removeItem(STORAGE_KEY);
      } catch {
        // Ignore storage restrictions.
      }
    }
    setState({ preset: defaultPreset, config: { ...GLASS_PRESETS[defaultPreset].config } });
  }, [defaultPreset, persist]);

  const refractionSupported = useMemo(() => canRefract(), []);

  const value = useMemo<MaterialContextValue>(
    () => ({
      material: state.config.mode,
      preset: state.preset,
      config: state.config,
      canRefract: refractionSupported,
      setMaterial,
      setPreset,
      updateConfig,
      resetConfig,
    }),
    [state, refractionSupported, setMaterial, setPreset, updateConfig, resetConfig],
  );

  return (
    <MaterialContext.Provider value={value}>
      <MaterialFilter />
      {children}
    </MaterialContext.Provider>
  );
}

/** Read and update the active optical glass material, preset, and live parameters. */
export function useMaterial(): MaterialContextValue {
  const ctx = useContext(MaterialContext);
  if (!ctx) {
    return {
      material: DEFAULT_GLASS_CONFIG.mode,
      preset: DEFAULT_GLASS_PRESET,
      config: DEFAULT_GLASS_CONFIG,
      canRefract: canRefract(),
      setMaterial: (mode) =>
        applyGlassConfig(
          resolveMaterialTransition(
            { preset: DEFAULT_GLASS_PRESET, config: DEFAULT_GLASS_CONFIG },
            mode,
          ).config,
        ),
      setPreset: (presetId) => applyGlassConfig(GLASS_PRESETS[presetId].config),
      updateConfig: (patch) => applyGlassConfig({ ...DEFAULT_GLASS_CONFIG, ...patch }),
      resetConfig: () => applyGlassConfig(DEFAULT_GLASS_CONFIG),
    };
  }
  return ctx;
}
