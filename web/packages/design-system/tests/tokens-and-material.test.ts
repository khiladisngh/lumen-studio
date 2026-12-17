import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  GLASS_PRESETS,
  GLASS_PRESET_LIST,
  MATERIALS,
  MAX_PEAK_GAIN,
  MOTION_DURATIONS_MS,
  MOTION_SPRINGS,
  MaterialProvider,
  SOUNDS,
  applyGlassConfig,
  bezelWidth,
  canRefract,
  createSpringDriver,
  getSoundLayers,
  isReducedMotionPreferred,
  isSoundReducedMotion,
  isSpringSettled,
  lensMap,
  lightVectorFromAngle,
  maxLensShift,
  playSound,
  renderSoundLayers,
  resetSoundEngine,
  resolveDurationMs,
  resolveMaterialTransition,
  rimLight,
  rimShift,
  setSoundEnabled,
  staggerDelayMs,
  stepSpring,
  useMaterial,
  type GlassPresetId,
  type MaterialContextValue,
  type SoundName,
} from "../src/lib/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");
const tokensJsonPath = path.join(pkgRoot, "tokens", "lumen-tokens.tokens.json");
const tokensCssPath = path.join(pkgRoot, "src", "styles", "tokens.css");
const materialCssPath = path.join(pkgRoot, "src", "styles", "material.css");
const buildScriptPath = path.join(pkgRoot, "scripts", "build-tokens.mjs");

type Rgb = readonly [number, number, number];

function parseColor(value: string): Rgb {
  const trimmed = value.trim();
  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    return [
      parseInt(hex.slice(0, 2), 16) / 255,
      parseInt(hex.slice(2, 4), 16) / 255,
      parseInt(hex.slice(4, 6), 16) / 255,
    ];
  }
  const rgbMatch = /^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)/.exec(trimmed);
  if (rgbMatch) {
    return [
      Number(rgbMatch[1]) / 255,
      Number(rgbMatch[2]) / 255,
      Number(rgbMatch[3]) / 255,
    ];
  }
  throw new Error(`Unsupported color format in contrast test: ${value}`);
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance([r, g, b]: Rgb): number {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function contrastRatio(fg: Rgb, bg: Rgb): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function mixRgb(a: Rgb, b: Rgb, shareA: number): Rgb {
  return [
    a[0] * shareA + b[0] * (1 - shareA),
    a[1] * shareA + b[1] * (1 - shareA),
    a[2] * shareA + b[2] * (1 - shareA),
  ];
}

function loadResolvedColors(): Record<string, string> {
  const raw = JSON.parse(readFileSync(tokensJsonPath, "utf8")) as {
    color: {
      primitive: Record<string, { $value: string }>;
      semantic: Record<string, { $value: string }>;
    };
  };
  const resolve = (val: string): string => {
    const m = /^\{color\.primitive\.([^}]+)\}$/.exec(val.trim());
    if (m) {
      const key = m[1]!;
      return raw.color.primitive[key]!.$value;
    }
    return val;
  };
  return Object.fromEntries(
    Object.entries(raw.color.semantic).map(([k, v]) => [k, resolve(v.$value)]),
  );
}

function mockMatchMedia(matchesMap: Record<string, boolean>) {
  const original = window.matchMedia;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: Boolean(matchesMap[query]),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
  return () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: original,
    });
  };
}

afterEach(() => {
  delete document.documentElement.dataset.material;
  delete document.documentElement.dataset.motion;
  document.documentElement.removeAttribute("style");
  resetSoundEngine();
  vi.restoreAllMocks();
});

describe("Token compiler & generated CSS", () => {
  it("passes deterministic tokens:check with zero drift", () => {
    const out = execFileSync(process.execPath, [buildScriptPath, "--check"], {
      cwd: pkgRoot,
      encoding: "utf8",
    });
    expect(out).toContain("tokens:check OK");
  });

  it("emits Layer 1 -> Layer 2 -> Layer 3 + Tailwind v4 @theme inline + glass vars", () => {
    const css = readFileSync(tokensCssPath, "utf8");
    expect(css).toContain("color-scheme: dark;");
    expect(css).toContain("@theme inline {");
    expect(css).toContain("--p-black-0: #000000;");
    expect(css).toContain("--p-obsidian-950: #0b0c0e;");
    expect(css).toContain("--p-obsidian-600: #34363a;");
    expect(css).toContain("--p-blue-300: #a8c7fa;");
    expect(css).toContain("--p-blue-600: #2b6ad2;");
    expect(css).toContain("--p-cyan-400: #37a1d2;");
    expect(css).toContain("--p-emerald-300: #78d390;");
    expect(css).toContain("--p-amber-400: #f6c024;");
    expect(css).toContain("--p-coral-400: #fe6e6e;");
    expect(css).toContain('"Albert Sans Variable"');
    expect(css).toContain('"Albert Sans"');
    expect(css).toContain('"JetBrains Mono Variable"');
    expect(css).toContain('"JetBrains Mono"');
    expect(css).toContain("--lumen-glass-refraction:");
    expect(css).toContain("--lumen-glass-rim-depth:");
    expect(css).toContain("--lumen-light-x:");
    expect(css).toContain("--lumen-light-y:");
  });
});

describe("WCAG 2.1 contrast guarantees (>= 4.5:1)", () => {
  const colors = loadResolvedColors();
  const materialCss = readFileSync(materialCssPath, "utf8");

  it("clears AA >= 4.5:1 for all inks across the entire obsidian surface ladder", () => {
    const surfaces = [
      "bgVoid",
      "surfacePanel",
      "surfaceElevated",
      "surfaceHigh",
      "surfacePillActive",
      "surfaceHover",
    ] as const;
    const inks = ["inkPrimary", "inkSecondary", "inkMuted"] as const;

    for (const surface of surfaces) {
      const bg = parseColor(colors[surface]!);
      for (const ink of inks) {
        const fg = parseColor(colors[ink]!);
        const ratio = contrastRatio(fg, bg);
        expect(ratio, `${ink} on ${surface} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        if (ink === "inkPrimary") {
          expect(ratio, `${ink} AAA on ${surface}`).toBeGreaterThanOrEqual(7.0);
        }
      }
    }
  });

  it("clears AA >= 4.5:1 for all operational signals against dark surfaces, chips, and solid buttons", () => {
    const darkSurfaces = [
      "bgVoid",
      "surfacePanel",
      "surfaceElevated",
      "surfaceHigh",
      "surfacePillActive",
    ] as const;
    const darkSignals = [
      "signalActive",
      "signalRender",
      "signalOk",
      "signalCaution",
      "signalAlarm",
    ] as const;

    for (const surface of darkSurfaces) {
      const bg = parseColor(colors[surface]!);
      for (const sig of darkSignals) {
        const ratio = contrastRatio(parseColor(colors[sig]!), bg);
        expect(ratio, `${sig} on ${surface} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      }
    }

    // Solid button & focal pill ink pairings
    const inkOnLight = parseColor(colors.inkOnSignal!);
    const inkPure = parseColor(colors.inkPure!);
    expect(contrastRatio(inkOnLight, parseColor(colors.signalActive!))).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio(inkOnLight, parseColor(colors.signalAlarm!))).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatio(inkOnLight, parseColor(colors.focalPillBg!))).toBeGreaterThanOrEqual(15.0);
    expect(contrastRatio(inkPure, parseColor(colors.signalActiveSolid!))).toBeGreaterThanOrEqual(4.5);

    // Semantic chip pairings
    const chipPairs = [
      ["signalOk", "chipOkBg"],
      ["signalActive", "chipActiveBg"],
      ["signalCaution", "chipCautionBg"],
      ["signalAlarm", "chipAlarmBg"],
    ] as const;
    for (const [fgName, bgName] of chipPairs) {
      const ratio = contrastRatio(parseColor(colors[fgName]!), parseColor(colors[bgName]!));
      expect(ratio, `${fgName} on ${bgName} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("clears AA >= 4.5:1 over translucent glass across all presets using lifted muted & alarm inks", () => {
    const mutedLiftMatch = /--ink-muted:\s*color-mix\(in srgb,\s*var\(--lumen-base-ink-primary\)\s+(\d+)%,\s*var\(--lumen-base-panel\)\)/.exec(
      materialCss,
    );
    const alarmLiftMatch = /--signal-alarm:\s*color-mix\(in srgb,\s*var\(--lumen-base-signal-alarm\)\s+(\d+)%,\s*var\(--lumen-base-ink-pure\)\)/.exec(
      materialCss,
    );
    expect(mutedLiftMatch).not.toBeNull();
    expect(alarmLiftMatch).not.toBeNull();

    const mutedShare = Number(mutedLiftMatch![1]) / 100;
    const alarmShare = Number(alarmLiftMatch![1]) / 100;

    const inkPrimary = parseColor(colors.inkPrimary!);
    const inkPure = parseColor(colors.inkPure!);
    const panelBase = parseColor(colors.surfacePanel!);
    const liftedMuted = mixRgb(inkPrimary, panelBase, mutedShare);
    const liftedAlarm = mixRgb(parseColor(colors.signalAlarm!), inkPure, alarmShare);

    const tokenToRgb: Record<string, Rgb> = {
      "var(--surface-panel)": parseColor(colors.surfacePanel!),
      "var(--surface-elevated)": parseColor(colors.surfaceElevated!),
      "var(--surface-high)": parseColor(colors.surfaceHigh!),
    };

    const backdropLevels = [0, 0.25, 0.55];
    for (const preset of GLASS_PRESET_LIST) {
      const cfg = preset.config;
      const baseRgb = tokenToRgb[cfg.bgToken] ?? panelBase;
      const transparency =
        cfg.mode === "solid"
          ? 0
          : cfg.mode === "frosted"
            ? cfg.frostedTransparency / 100
            : cfg.liquidTransparency / 100;
      const fillShare = 1 - transparency;
      const brightness = cfg.brightness / 100;

      for (const level of backdropLevels) {
        const shaded = Math.min(1, Math.max(0, level * brightness));
        const compositedBg = mixRgb(baseRgb, [shaded, shaded, shaded], fillShare);
        const primaryRatio = contrastRatio(inkPrimary, compositedBg);
        const mutedRatio = contrastRatio(
          cfg.mode === "solid" ? parseColor(colors.inkMuted!) : liftedMuted,
          compositedBg,
        );
        const alarmRatio = contrastRatio(
          cfg.mode === "solid" ? parseColor(colors.signalAlarm!) : liftedAlarm,
          compositedBg,
        );
        expect(primaryRatio, `${preset.id} primary @ bg=${level}`).toBeGreaterThanOrEqual(4.5);
        expect(mutedRatio, `${preset.id} muted @ bg=${level}`).toBeGreaterThanOrEqual(4.5);
        expect(alarmRatio, `${preset.id} alarm @ bg=${level}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("Optical glass CSS, lens kernel, presets, and applyGlassConfig", () => {
  it("contains all required optical glass selectors and accessibility fallbacks", () => {
    const css = readFileSync(materialCssPath, "utf8");
    for (const selector of [
      '[data-material="solid"]',
      '[data-material="frosted"]',
      '[data-material="liquid"]',
      '[data-surface="panel"]',
      '[data-surface="control"]',
      '[data-surface="floating"]',
      '[data-surface="accent"]',
      "--lumen-light-x",
      "--lumen-light-y",
      "--lumen-glass-rim-depth",
      "--lumen-lens",
      "--lumen-rim",
      "[data-lens-scroll]",
      "prefers-reduced-transparency: reduce",
      "prefers-contrast: more",
      "forced-colors: active",
    ]) {
      expect(css).toContain(selector);
    }

    // Accent glass must never leak blur or translucent tint into solid mode.
    expect(css).toContain(
      ':where([data-material="frosted"], [data-material="liquid"]) [data-surface]:where([data-surface="accent"])',
    );
    expect(css).not.toContain(':where([data-material]) [data-surface]:where([data-surface="accent"])');
    const solidBlock = /:where\(\[data-material="solid"\]\) \[data-surface\] \{([\s\S]*?)\}/.exec(css);
    expect(solidBlock).not.toBeNull();
    expect(solidBlock![1]).toContain("--signal-active: var(--lumen-base-signal-active);");
    expect(solidBlock![1]).toContain("--signal-alarm: var(--lumen-base-signal-alarm);");
  });

  it("restores calibrated optics and keeps preset aligned across solid -> frosted -> liquid switches", () => {
    const fromSolidToFrosted = resolveMaterialTransition(
      { preset: "solid", config: GLASS_PRESETS.solid.config },
      "frosted",
    );
    expect(fromSolidToFrosted.preset).toBe("smoked");
    expect(fromSolidToFrosted.config.mode).toBe("frosted");
    expect(fromSolidToFrosted.config.frostedBlur).toBeGreaterThan(0);
    expect(fromSolidToFrosted.config.frostedTransparency).toBeGreaterThan(0);

    const fromFrostedToLiquid = resolveMaterialTransition(fromSolidToFrosted, "liquid");
    expect(fromFrostedToLiquid.config.mode).toBe("liquid");
    expect(fromFrostedToLiquid.config.liquidBlur).toBeGreaterThan(0);
    expect(fromFrostedToLiquid.config.liquidTransparency).toBeGreaterThan(0);
    expect(fromFrostedToLiquid.config.refraction).toBeGreaterThan(0);
    expect(fromFrostedToLiquid.preset).toBeNull();

    const fromSolidToLiquid = resolveMaterialTransition(
      { preset: "solid", config: GLASS_PRESETS.solid.config },
      "liquid",
    );
    expect(fromSolidToLiquid.preset).toBe("obsidian");
    expect(fromSolidToLiquid.config.refraction).toBeGreaterThan(0);
    expect(fromSolidToLiquid.config.liquidTransparency).toBeGreaterThan(0);

    const fromObsidianToFrosted = resolveMaterialTransition(
      { preset: "obsidian", config: GLASS_PRESETS.obsidian.config },
      "frosted",
    );
    expect(fromObsidianToFrosted.config.mode).toBe("frosted");
    expect(fromObsidianToFrosted.preset).not.toBe("obsidian");
    expect(fromObsidianToFrosted.config.frostedBlur).toBeGreaterThan(0);
    expect(fromObsidianToFrosted.config.frostedTransparency).toBeGreaterThan(0);

    // Verify live React MaterialProvider + useMaterial switching solid -> frosted -> liquid.
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    let current: MaterialContextValue | null = null;

    function Probe() {
      current = useMaterial();
      return null;
    }

    try {
      act(() => {
        root.render(createElement(MaterialProvider, { defaultPreset: "solid", persist: false }, createElement(Probe)));
      });
      expect(current!.material).toBe("solid");
      expect(current!.preset).toBe("solid");
      expect(document.documentElement.dataset.material).toBe("solid");

      act(() => {
        current!.setMaterial("frosted");
      });
      expect(current!.material).toBe("frosted");
      expect(current!.preset).toBe("smoked");
      expect(current!.config.frostedBlur).toBeGreaterThan(0);
      expect(current!.config.frostedTransparency).toBeGreaterThan(0);
      expect(document.documentElement.dataset.material).toBe("frosted");

      act(() => {
        current!.setMaterial("liquid");
      });
      expect(current!.material).toBe("liquid");
      expect(current!.preset).not.toBe("smoked");
      expect(current!.preset).not.toBe("solid");
      expect(current!.config.liquidBlur).toBeGreaterThan(0);
      expect(current!.config.liquidTransparency).toBeGreaterThan(0);
      expect(current!.config.refraction).toBeGreaterThan(0);
      expect(document.documentElement.dataset.material).toBe("liquid");
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it("computes Snell refraction geometry and directional rim light accurately", () => {
    expect(bezelWidth(320, 180)).toBe(40);
    expect(bezelWidth(40, 24)).toBeCloseTo(11.52, 2);
    expect(maxLensShift(200, 100)).toBe(42);
    expect(rimShift(1)).toBe(0);
    expect(rimShift(0.1)).toBeGreaterThan(0);

    const [tx, ty] = lightVectorFromAngle(0);
    expect(tx).toBeCloseTo(0, 6);
    expect(ty).toBeCloseTo(-1, 6);

    const [rx, ry] = lightVectorFromAngle(90);
    expect(rx).toBeCloseTo(1, 6);
    expect(ry).toBeCloseTo(0, 6);

    expect(rimLight(0.5, 0, -1, [0, -1], 3.5)).toBeGreaterThan(
      rimLight(0.5, 0, 1, [0, -1], 3.5),
    );

    const map = lensMap(120, 64, 16);
    expect(map.dataWidth).toBe(120);
    expect(map.dataHeight).toBe(64);
    expect(map.data.length).toBe(120 * 64 * 4);
    expect(map.light.length).toBe(120 * 64 * 4);
    expect(map.scale).toBeGreaterThan(0);

    const noLightMap = lensMap(120, 64, 16, undefined, { light: false });
    expect(noLightMap.light.length).toBe(0);
  });

  it("exposes all 5 presets and writes CSS variables via applyGlassConfig", () => {
    expect(MATERIALS).toEqual(["solid", "frosted", "liquid"]);
    const expectedIds: GlassPresetId[] = ["obsidian", "smoked", "capsule", "prism", "solid"];
    expect(Object.keys(GLASS_PRESETS).sort()).toEqual([...expectedIds].sort());

    for (const id of expectedIds) {
      const preset = GLASS_PRESETS[id];
      expect(preset.config.bgToken).toMatch(/^var\(--/);
      applyGlassConfig(preset.config);
      expect(document.documentElement.dataset.material).toBe(preset.config.mode);
      expect(document.documentElement.style.getPropertyValue("--lumen-glass-bg")).toBe(
        preset.config.bgToken,
      );
      expect(document.documentElement.style.getPropertyValue("--lumen-glass-rim-depth")).toBe(
        `${preset.config.rimDepth}px`,
      );
      expect(document.documentElement.style.getPropertyValue("--lumen-light-x")).not.toBe("");
      expect(document.documentElement.style.getPropertyValue("--lumen-light-y")).not.toBe("");
    }
  });

  it("detects Chromium refraction capability cleanly across UAs", () => {
    const spy = vi.spyOn(window.navigator, "userAgent", "get");
    spy.mockReturnValue("Mozilla/5.0 AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36");
    expect(canRefract()).toBe(true);

    spy.mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 Safari/605.1.15");
    expect(canRefract()).toBe(false);

    spy.mockReturnValue("Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0");
    expect(canRefract()).toBe(false);
  });
});

describe("Frequency-gated motion physics & reduced-motion guards", () => {
  it("matches DESIGN.md frequency gate durations and stagger cap", () => {
    expect(MOTION_DURATIONS_MS.instant).toBe(0);
    expect(MOTION_DURATIONS_MS.press).toBe(140);
    expect(MOTION_DURATIONS_MS.state).toBe(220);
    expect(MOTION_DURATIONS_MS.overlay).toBe(260);
    expect(MOTION_DURATIONS_MS.drawer).toBe(380);
    expect(MOTION_DURATIONS_MS.hold).toBe(2000);
    expect(MOTION_DURATIONS_MS.ambient).toBe(900);
    expect(MOTION_SPRINGS.gesture.stiffness).toBe(340);
    expect(MOTION_SPRINGS.gesture.damping).toBe(28);

    expect(staggerDelayMs(0)).toBe(0);
    expect(staggerDelayMs(2)).toBe(60);
    expect(staggerDelayMs(4)).toBe(120);
    expect(staggerDelayMs(10)).toBe(120);
  });

  it("converges damped springs and preserves velocity on mid-flight reversal", () => {
    let state = { value: 0, velocity: 0 };
    for (let i = 0; i < 6; i++) {
      state = stepSpring(state, 100, 1 / 60);
    }
    expect(state.value).toBeGreaterThan(0);
    expect(state.velocity).toBeGreaterThan(0);

    // Mid-flight reversal: velocity remains continuous on the very next frame rather than snapping
    const reversed = stepSpring(state, 0, 1 / 120);
    expect(reversed.velocity).toBeLessThan(state.velocity);
    expect(Math.abs(reversed.value - state.value)).toBeLessThan(20);

    for (let i = 0; i < 240; i++) {
      state = stepSpring(state, 0, 1 / 60);
    }
    expect(isSpringSettled(state, 0)).toBe(true);
    expect(state.value).toBe(0);
  });

  it("collapses durations and spring motion immediately under reduced motion", () => {
    const restore = mockMatchMedia({ "(prefers-reduced-motion: reduce)": true });
    try {
      expect(isReducedMotionPreferred()).toBe(true);
      expect(resolveDurationMs(260)).toBe(0);

      const updates: number[] = [];
      let rested: number | null = null;
      const driver = createSpringDriver({
        initial: 0,
        onUpdate: (v) => updates.push(v),
        onRest: (v) => {
          rested = v;
        },
      });
      driver.setTarget(1);
      expect(updates).toEqual([1]);
      expect(rested).toBe(1);
    } finally {
      restore();
    }
  });
});

describe("Procedural sound engine & reduced-motion auto-mute", () => {
  it("caps every layer peak <= 0.18 and excludes hover/typing cues", () => {
    const cueNames = Object.keys(SOUNDS) as SoundName[];
    expect(cueNames).not.toContain("hover");
    expect(cueNames).not.toContain("typing");

    for (const cue of cueNames) {
      for (const profile of ["studio", "tactile", "glass"] as const) {
        const layers = getSoundLayers(cue, profile);
        expect(layers.length).toBeGreaterThan(0);
        for (const layer of layers) {
          expect(layer.peak, `${profile}:${cue}`).toBeLessThanOrEqual(MAX_PEAK_GAIN);
        }
      }
    }
  });

  it("auto-mutes under prefers-reduced-motion and [data-motion='reduced'] without creating AudioContext", () => {
    const audioCtor = vi.fn();
    Object.defineProperty(window, "AudioContext", {
      configurable: true,
      writable: true,
      value: audioCtor,
    });

    const restore = mockMatchMedia({ "(prefers-reduced-motion: reduce)": true });
    try {
      expect(isSoundReducedMotion()).toBe(true);
      window.localStorage.setItem("lumen:sound", "1");
      resetSoundEngine();
      const played = playSound("select");
      expect(played).toBe(false);
      expect(audioCtor).not.toHaveBeenCalled();
    } finally {
      restore();
      window.localStorage.removeItem("lumen:sound");
    }

    document.documentElement.dataset.motion = "reduced";
    expect(isSoundReducedMotion()).toBe(true);
    setSoundEnabled(true);
    expect(playSound("tap")).toBe(false);
  });

  it("schedules exponential gain ramps to 0.001 and disconnects every node on end", () => {
    const expCalls: Array<[number, number]> = [];
    const disconnected: string[] = [];
    const endedHandlers: Array<() => void> = [];

    const makeParam = () => ({
      value: 0,
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn((val: number, time: number) => {
        expCalls.push([val, time]);
      }),
    });

    const mockCtx = {
      sampleRate: 44100,
      createBuffer: vi.fn(() => ({ getChannelData: () => new Float32Array(128) })),
      createGain: vi.fn(() => ({
        gain: makeParam(),
        connect: vi.fn(),
        disconnect: vi.fn(() => disconnected.push("gain")),
      })),
      createOscillator: vi.fn(() => {
        const node = {
          type: "sine",
          frequency: makeParam(),
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          disconnect: vi.fn(() => disconnected.push("osc")),
          set onended(fn: (() => void) | null) {
            if (fn) endedHandlers.push(fn);
          },
        };
        return node;
      }),
      createBufferSource: vi.fn(() => {
        const node = {
          buffer: null,
          loop: false,
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          disconnect: vi.fn(() => disconnected.push("noise")),
          set onended(fn: (() => void) | null) {
            if (fn) endedHandlers.push(fn);
          },
        };
        return node;
      }),
      createBiquadFilter: vi.fn(() => ({
        type: "bandpass",
        frequency: makeParam(),
        Q: { value: 1 },
        connect: vi.fn(),
        disconnect: vi.fn(() => disconnected.push("filter")),
      })),
    } as unknown as BaseAudioContext;

    let done = false;
    const count = renderSoundLayers(mockCtx, {} as AudioNode, SOUNDS.select, 0, {
      onEnd: () => {
        done = true;
      },
    });
    expect(count).toBe(SOUNDS.select.length);
    expect(expCalls.some(([val]) => val === 0.001)).toBe(true);

    for (const end of endedHandlers) end();
    expect(done).toBe(true);
    expect(disconnected.filter((n) => n === "gain").length).toBe(SOUNDS.select.length);
  });
});
