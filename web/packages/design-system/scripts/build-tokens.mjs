#!/usr/bin/env node
/**
 * Deterministic zero-dependency W3C DTCG token compiler for Lumen Studio v2.
 *
 * Reads `tokens/lumen-tokens.tokens.json` and emits `src/styles/tokens.css`
 * containing Layer 1 (Primitives), Layer 2 (Semantic + Optical Glass),
 * Layer 3 (Component), Tailwind v4 `@theme inline`, and Darkroom base rules.
 *
 * Usage:
 *   node scripts/build-tokens.mjs          # write src/styles/tokens.css
 *   node scripts/build-tokens.mjs --check  # exit 1 if src/styles/tokens.css drifted
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");
const tokensPath = path.join(pkgRoot, "tokens", "lumen-tokens.tokens.json");
const outPath = path.join(pkgRoot, "src", "styles", "tokens.css");

const rawJson = fs.readFileSync(tokensPath, "utf8");
const tokens = JSON.parse(rawJson);

/** Lookup a dot-separated token path and validate `$value` presence. */
function getNode(root, dottedPath) {
  const parts = dottedPath.split(".");
  let cursor = root;
  for (const part of parts) {
    if (cursor == null || typeof cursor !== "object" || !(part in cursor)) {
      throw new Error(`Missing token path: ${dottedPath}`);
    }
    cursor = cursor[part];
  }
  if (cursor == null || typeof cursor !== "object" || !("$value" in cursor)) {
    throw new Error(`Token path has no $value: ${dottedPath}`);
  }
  return cursor;
}

/** Resolve any `{a.b.c}` alias recursively to its concrete DTCG value. */
function resolveValue(root, dottedPath, stack = new Set()) {
  if (stack.has(dottedPath)) {
    throw new Error(`Circular token alias detected: ${[...stack, dottedPath].join(" -> ")}`);
  }
  stack.add(dottedPath);
  const val = getNode(root, dottedPath).$value;
  if (typeof val === "string") {
    const aliasMatch = /^\{([^}]+)\}$/.exec(val.trim());
    if (aliasMatch) {
      return resolveValue(root, aliasMatch[1], stack);
    }
  }
  return val;
}

/** Validate every token alias across the entire JSON tree before emitting CSS. */
function validateAllAliases(node, trail = []) {
  if (node == null || typeof node !== "object") return;
  if ("$value" in node) {
    const val = node.$value;
    if (typeof val === "string") {
      const m = /^\{([^}]+)\}$/.exec(val.trim());
      if (m) resolveValue(tokens, m[1]);
    } else if (val && typeof val === "object" && !Array.isArray(val)) {
      for (const fieldVal of Object.values(val)) {
        if (typeof fieldVal === "string") {
          const m = /^\{([^}]+)\}$/.exec(fieldVal.trim());
          if (m) resolveValue(tokens, m[1]);
        }
      }
    }
    return;
  }
  for (const [key, child] of Object.entries(node)) {
    if (key.startsWith("$")) continue;
    validateAllAliases(child, [...trail, key]);
  }
}

validateAllAliases(tokens);

function formatFontFamily(families) {
  return families
    .map((name) => (/[\s]/.test(name) ? `"${name}"` : name))
    .join(", ");
}

function formatBezier(tuple) {
  if (!Array.isArray(tuple) || tuple.length !== 4) {
    throw new Error(`Invalid cubicBezier tuple: ${JSON.stringify(tuple)}`);
  }
  return `cubic-bezier(${tuple.join(", ")})`;
}

/** Map a DTCG token path to its canonical CSS custom property name. */
const TOKEN_CSS_VAR = {
  "color.primitive.black0": "--p-black-0",
  "color.primitive.obsidian950": "--p-obsidian-950",
  "color.primitive.obsidian900": "--p-obsidian-900",
  "color.primitive.obsidian800": "--p-obsidian-800",
  "color.primitive.obsidian700": "--p-obsidian-700",
  "color.primitive.obsidian600": "--p-obsidian-600",
  "color.primitive.pureWhite": "--p-pure-white",
  "color.primitive.alabaster50": "--p-alabaster-50",
  "color.primitive.neutral300": "--p-neutral-300",
  "color.primitive.neutral400": "--p-neutral-400",
  "color.primitive.blue300": "--p-blue-300",
  "color.primitive.blue600": "--p-blue-600",
  "color.primitive.cyan400": "--p-cyan-400",
  "color.primitive.emerald300": "--p-emerald-300",
  "color.primitive.amber400": "--p-amber-400",
  "color.primitive.coral400": "--p-coral-400",
  "color.primitive.smokedGlass": "--p-smoked-glass",
  "color.primitive.recessedGlass": "--p-recessed-glass",
  "color.primitive.smokedRgb": "--p-smoked-rgb",
  "color.primitive.recessedRgb": "--p-recessed-rgb",
  "color.primitive.whiteRgb": "--p-white-rgb",
  "color.primitive.blackRgb": "--p-black-rgb",
  "color.primitive.chromaCoolRgb": "--p-chroma-cool-rgb",
  "color.primitive.chromaWarmRgb": "--p-chroma-warm-rgb",

  "color.semantic.bgVoid": "--bg-void",
  "color.semantic.surfacePanel": "--surface-panel",
  "color.semantic.surfaceElevated": "--surface-elevated",
  "color.semantic.surfaceHigh": "--surface-high",
  "color.semantic.surfacePillActive": "--surface-pill-active",
  "color.semantic.surfaceHover": "--surface-hover",
  "color.semantic.glassSmokedBg": "--glass-smoked-bg",
  "color.semantic.glassRecessedBg": "--glass-recessed-bg",
  "color.semantic.glassDropdownBg": "--glass-dropdown-bg",
  "color.semantic.glassSpecularEdge": "--glass-specular-edge",
  "color.semantic.glassRim": "--glass-rim",
  "color.semantic.focalPillBg": "--focal-pill-bg",
  "color.semantic.focalPillFg": "--focal-pill-fg",
  "color.semantic.hairlineSubtle": "--hairline-subtle",
  "color.semantic.hairlineStrong": "--hairline-strong",
  "color.semantic.chipOkBg": "--chip-ok-bg",
  "color.semantic.chipActiveBg": "--chip-active-bg",
  "color.semantic.chipCautionBg": "--chip-caution-bg",
  "color.semantic.chipAlarmBg": "--chip-alarm-bg",
  "color.semantic.inkPure": "--ink-pure",
  "color.semantic.inkPrimary": "--ink-primary",
  "color.semantic.inkSecondary": "--ink-secondary",
  "color.semantic.inkMuted": "--ink-muted",
  "color.semantic.inkOnSignal": "--ink-on-light",
  "color.semantic.signalActive": "--signal-active",
  "color.semantic.signalActiveSolid": "--signal-active-solid",
  "color.semantic.signalRender": "--signal-render",
  "color.semantic.signalOk": "--signal-ok",
  "color.semantic.signalCaution": "--signal-caution",
  "color.semantic.signalAlarm": "--signal-alarm",

  "dimension.blur.glass": "--p-blur-glass",
  "dimension.blur.dock": "--p-blur-dock",
  "dimension.blur.rampMax": "--p-blur-ramp-max",
};

/** Render a DTCG value as CSS, preserving Layer 1 -> Layer 2 -> Layer 3 `var(--...)` indirection when aliased. */
function cssValue(dottedPath) {
  const raw = getNode(tokens, dottedPath).$value;
  if (typeof raw === "string") {
    const aliasMatch = /^\{([^}]+)\}$/.exec(raw.trim());
    if (aliasMatch) {
      const targetVar = TOKEN_CSS_VAR[aliasMatch[1]];
      if (targetVar) return `var(${targetVar})`;
      return String(resolveValue(tokens, aliasMatch[1]));
    }
    return raw;
  }
  return String(raw);
}

const p = (k) => resolveValue(tokens, `color.primitive.${k}`);
const space = (k) => resolveValue(tokens, `dimension.space.${k}`);
const rad = (k) => resolveValue(tokens, `dimension.radius.${k}`);
const blur = (k) => resolveValue(tokens, `dimension.blur.${k}`);
const ctrl = (k) => resolveValue(tokens, `dimension.control.${k}`);
const dur = (k) => resolveValue(tokens, `duration.${k}`);
const ease = (k) => formatBezier(resolveValue(tokens, `cubicBezier.${k}`));
const font = (k) => formatFontFamily(resolveValue(tokens, `typography.fontFamily.${k}`));
const shd = (k) => resolveValue(tokens, `shadow.${k}`);
const gls = (k) => cssValue(`glass.${k}`);
const typeScale = (k) => resolveValue(tokens, `typography.scale.${k}`);

const output = [
  "/* ==========================================================================",
  "   GENERATED FILE — DO NOT EDIT DIRECTLY.",
  "   Source: tokens/lumen-tokens.tokens.json",
  "   Regenerate: pnpm tokens:build | Verify: pnpm tokens:check",
  "   Three-layer architecture: Primitives -> Semantic -> Component + @theme inline",
  "   ========================================================================== */",
  "",
  ":root {",
  "  color-scheme: dark;",
  "",
  "  /* === LAYER 1: PRIMITIVES === */",
  `  --p-black-0: ${p("black0")};`,
  `  --p-obsidian-950: ${p("obsidian950")};`,
  `  --p-obsidian-900: ${p("obsidian900")};`,
  `  --p-obsidian-800: ${p("obsidian800")};`,
  `  --p-obsidian-700: ${p("obsidian700")};`,
  `  --p-obsidian-600: ${p("obsidian600")};`,
  "",
  `  --p-smoked-rgb: ${p("smokedRgb")};`,
  `  --p-recessed-rgb: ${p("recessedRgb")};`,
  `  --p-white-rgb: ${p("whiteRgb")};`,
  `  --p-black-rgb: ${p("blackRgb")};`,
  `  --p-chroma-cool-rgb: ${p("chromaCoolRgb")};`,
  `  --p-chroma-warm-rgb: ${p("chromaWarmRgb")};`,
  "",
  `  --p-smoked-glass: ${p("smokedGlass")};`,
  `  --p-recessed-glass: ${p("recessedGlass")};`,
  "",
  `  --p-pure-white: ${p("pureWhite")};`,
  `  --p-alabaster-50: ${p("alabaster50")};`,
  `  --p-neutral-300: ${p("neutral300")};`,
  `  --p-neutral-400: ${p("neutral400")};`,
  "",
  `  --p-blue-300: ${p("blue300")};`,
  `  --p-blue-600: ${p("blue600")};`,
  `  --p-cyan-400: ${p("cyan400")};`,
  `  --p-emerald-300: ${p("emerald300")};`,
  `  --p-amber-400: ${p("amber400")};`,
  `  --p-coral-400: ${p("coral400")};`,
  "",
  "  /* 4px-anchored Spacing Scale */",
  `  --p-space-1: ${space("1")};`,
  `  --p-space-2: ${space("2")};`,
  `  --p-space-3: ${space("3")};`,
  `  --p-space-4: ${space("4")};`,
  `  --p-space-5: ${space("5")};`,
  `  --p-space-6: ${space("6")};`,
  `  --p-space-7: ${space("7")};`,
  `  --p-space-8: ${space("8")};`,
  "",
  "  /* Radii Scale (Concentric Nesting Grammar) */",
  `  --p-radius-xs: ${rad("xs")};`,
  `  --p-radius-sm: ${rad("sm")};`,
  `  --p-radius-md: ${rad("md")};`,
  `  --p-radius-card: ${rad("card")};`,
  `  --p-radius-lg: ${rad("panel")};`,
  `  --p-radius-panel: ${rad("panel")};`,
  `  --p-radius-media: ${rad("media")};`,
  `  --p-radius-composer: ${rad("composer")};`,
  `  --p-radius-hero: ${rad("hero")};`,
  `  --p-radius-pill: ${rad("pill")};`,
  "",
  "  /* Glass & Optics Primitives */",
  `  --p-blur-glass: ${blur("glass")};`,
  `  --p-sat-glass: ${gls("satGlass")};`,
  `  --p-blur-dock: ${blur("dock")};`,
  `  --p-blur-ramp-max: ${blur("rampMax")};`,
  "",
  "  /* Motion Timing & Physics */",
  `  --p-dur-instant: ${dur("instant")};`,
  `  --p-dur-press: ${dur("press")};`,
  `  --p-dur-state: ${dur("state")};`,
  `  --p-dur-overlay: ${dur("overlay")};`,
  `  --p-dur-drawer: ${dur("drawer")};`,
  `  --p-dur-hold: ${dur("hold")};`,
  `  --p-stagger-step: ${dur("staggerStep")};`,
  `  --p-dur-ambient: ${dur("ambient")};`,
  "",
  `  --p-ease-out-expo: ${ease("outExpo")};`,
  `  --p-ease-ui-out: ${ease("uiOut")};`,
  `  --p-ease-ui-inout: ${ease("uiInOut")};`,
  `  --p-ease-drawer: ${ease("drawer")};`,
  `  --p-ease-in-expo: ${ease("inExpo")};`,
  `  --p-ease-in-out: ${ease("ambient")};`,
  `  --p-ease-ambient: ${ease("ambient")};`,
  "",
  "  /* Typography */",
  `  --p-font-display: ${font("display")};`,
  `  --p-font-mono: ${font("mono")};`,
  `  --p-text-display: ${typeScale("displayHero").fontSize};`,
  `  --p-text-headline: ${typeScale("pageTitle").fontSize};`,
  `  --p-text-section: ${typeScale("sectionHeading").fontSize};`,
  `  --p-text-title: ${typeScale("cardTitle").fontSize};`,
  `  --p-text-body: ${typeScale("body").fontSize};`,
  `  --p-text-label: ${typeScale("monoTelemetry").fontSize};`,
  "",
  "  /* === LAYER 2: SEMANTIC === */",
  `  --bg-void: ${cssValue("color.semantic.bgVoid")};`,
  `  --surface-panel: ${cssValue("color.semantic.surfacePanel")};`,
  `  --surface-elevated: ${cssValue("color.semantic.surfaceElevated")};`,
  `  --surface-high: ${cssValue("color.semantic.surfaceHigh")};`,
  `  --surface-pill-active: ${cssValue("color.semantic.surfacePillActive")};`,
  `  --surface-hover: ${cssValue("color.semantic.surfaceHover")};`,
  "",
  "  --glass-alpha: 0.72;",
  "  --glass-specular-alpha: 0.14;",
  "  --glass-rim-alpha: 0.12;",
  "  --glass-smoked-bg: rgb(var(--p-smoked-rgb) / var(--glass-alpha));",
  "  --glass-recessed-bg: rgb(var(--p-recessed-rgb) / 0.62);",
  "  --glass-dropdown-bg: rgb(var(--p-smoked-rgb) / 0.88);",
  "  --glass-specular-edge: rgb(var(--p-white-rgb) / var(--glass-specular-alpha));",
  "  --glass-rim: rgb(var(--p-white-rgb) / var(--glass-rim-alpha));",
  `  --focal-pill-bg: ${cssValue("color.semantic.focalPillBg")};`,
  `  --focal-pill-fg: ${cssValue("color.semantic.focalPillFg")};`,
  "  --hairline-subtle: rgb(var(--p-white-rgb) / 0.09);",
  "  --hairline-strong: rgb(var(--p-white-rgb) / 0.22);",
  `  --chip-ok-bg: ${cssValue("color.semantic.chipOkBg")};`,
  `  --chip-active-bg: ${cssValue("color.semantic.chipActiveBg")};`,
  `  --chip-caution-bg: ${cssValue("color.semantic.chipCautionBg")};`,
  `  --chip-alarm-bg: ${cssValue("color.semantic.chipAlarmBg")};`,
  "",
  `  --ink-pure: ${cssValue("color.semantic.inkPure")};`,
  `  --ink-primary: ${cssValue("color.semantic.inkPrimary")};`,
  `  --ink-secondary: ${cssValue("color.semantic.inkSecondary")};`,
  `  --ink-muted: ${cssValue("color.semantic.inkMuted")};`,
  `  --ink-on-light: ${cssValue("color.semantic.inkOnSignal")};`,
  "",
  `  --signal-active: ${cssValue("color.semantic.signalActive")};`,
  `  --signal-active-solid: ${cssValue("color.semantic.signalActiveSolid")};`,
  `  --signal-render: ${cssValue("color.semantic.signalRender")};`,
  `  --signal-ok: ${cssValue("color.semantic.signalOk")};`,
  `  --signal-caution: ${cssValue("color.semantic.signalCaution")};`,
  `  --signal-alarm: ${cssValue("color.semantic.signalAlarm")};`,
  "",
  "  --mood-key: color-mix(in srgb, var(--p-cyan-400) 11%, transparent);",
  "  --mood-cool: color-mix(in srgb, var(--p-emerald-300) 5%, transparent);",
  "  --mood-warm: color-mix(in srgb, var(--p-blue-300) 6%, transparent);",
  "",
  `  --shadow-none: ${shd("none")};`,
  "  --shadow-inset-specular: inset 0 1px 0 var(--glass-specular-edge);",
  "  --shadow-popover: 0 14px 34px -8px rgb(var(--p-black-rgb) / 0.82);",
  "  --shadow-glass: 0 22px 48px -12px rgb(var(--p-black-rgb) / 0.75);",
  "  --shadow-stack: 0 12px 26px -8px rgb(var(--p-black-rgb) / 0.80);",
  "",
  "  /* Optical Glass Engine Defaults */",
  `  --lumen-glass-bg: ${gls("bg")};`,
  `  --lumen-glass-saturation: ${gls("saturation")};`,
  `  --lumen-glass-brightness: ${gls("brightness")};`,
  `  --lumen-glass-fog: ${gls("fog")};`,
  `  --lumen-glass-transparency: ${gls("transparency")};`,
  `  --lumen-glass-tint: ${gls("tint")};`,
  `  --lumen-panel-fog: ${gls("panelFog")};`,
  `  --lumen-panel-transparency: ${gls("panelTransparency")};`,
  `  --lumen-frosted-fog: ${gls("frostedFog")};`,
  `  --lumen-frosted-transparency: ${gls("frostedTransparency")};`,
  `  --lumen-glass-refraction: ${gls("refraction")};`,
  `  --lumen-glass-rim-width: ${gls("rimWidth")};`,
  `  --lumen-glass-dispersion: ${gls("dispersion")};`,
  `  --lumen-glass-glare: ${gls("glare")};`,
  `  --lumen-glass-rim-depth: ${gls("rimDepth")};`,
  `  --lumen-glass-light-angle: ${gls("lightAngle")};`,
  `  --lumen-light-x: ${gls("lightX")};`,
  `  --lumen-light-y: ${gls("lightY")};`,
  "",
  "  /* === LAYER 3: COMPONENT === */",
  `  --btn-primary-bg: ${cssValue("color.component.btnPrimaryBg")};`,
  `  --btn-primary-fg: ${cssValue("color.component.btnPrimaryFg")};`,
  `  --btn-solid-bg: ${cssValue("color.component.btnSolidBg")};`,
  `  --btn-solid-fg: ${cssValue("color.component.btnSolidFg")};`,
  `  --btn-danger-bg: ${cssValue("color.component.btnDangerBg")};`,
  `  --btn-danger-fg: ${cssValue("color.component.btnDangerFg")};`,
  `  --input-bg: ${cssValue("color.component.inputBg")};`,
  `  --input-border: ${cssValue("color.component.inputBorder")};`,
  `  --input-focus-border: ${cssValue("color.component.inputFocusBorder")};`,
  `  --input-error-border: ${cssValue("color.component.inputErrorBorder")};`,
  `  --rail-active-bg: ${cssValue("color.component.railActiveBg")};`,
  "",
  "  --radius: var(--p-radius-panel);",
  "  --composer-outer-radius: var(--p-radius-composer);",
  "  --composer-pad: var(--p-space-2);",
  "  --composer-inner-radius: calc(var(--composer-outer-radius) - var(--composer-pad));",
  "  --composer-blur: var(--p-blur-glass);",
  "  --composer-sat: var(--p-sat-glass);",
  "  --card-surface-radius: var(--p-radius-card);",
  "  --card-media-radius: var(--p-radius-media);",
  `  --rail-thumb-size: ${ctrl("railThumb")};`,
  `  --rail-collapsed-w: ${ctrl("railCollapsed")};`,
  `  --rail-expanded-w: ${ctrl("railExpanded")};`,
  `  --control-h-sm: ${ctrl("heightSm")};`,
  `  --control-h-md: ${ctrl("heightMd")};`,
  `  --control-h-lg: ${ctrl("heightLg")};`,
  `  --touch-target-min: ${ctrl("touchMin")};`,
  `  --icon-size-default: ${ctrl("iconDefault")};`,
  `  --icon-stroke: ${ctrl("iconStroke")};`,
  "  --button-active-scale: 0.97;",
  "}",
  "",
  "/* === TAILWIND CSS v4 @theme inline BRIDGE === */",
  "@theme inline {",
  "  --color-void: var(--bg-void);",
  "  --color-panel: var(--surface-panel);",
  "  --color-elevated: var(--surface-elevated);",
  "  --color-surface-high: var(--surface-high);",
  "  --color-pill-active: var(--surface-pill-active);",
  "  --color-surface-hover: var(--surface-hover);",
  "  --color-focal-pill: var(--focal-pill-bg);",
  "  --color-focal-pill-fg: var(--focal-pill-fg);",
  "  --color-ink-pure: var(--ink-pure);",
  "  --color-ink-primary: var(--ink-primary);",
  "  --color-ink-secondary: var(--ink-secondary);",
  "  --color-ink-muted: var(--ink-muted);",
  "  --color-ink-on-light: var(--ink-on-light);",
  "  --color-signal-active: var(--signal-active);",
  "  --color-signal-active-solid: var(--signal-active-solid);",
  "  --color-signal-render: var(--signal-render);",
  "  --color-signal-ok: var(--signal-ok);",
  "  --color-signal-caution: var(--signal-caution);",
  "  --color-signal-alarm: var(--signal-alarm);",
  "  --color-hairline-subtle: var(--hairline-subtle);",
  "  --color-hairline-strong: var(--hairline-strong);",
  "  --color-chip-ok: var(--chip-ok-bg);",
  "  --color-chip-active: var(--chip-active-bg);",
  "  --color-chip-caution: var(--chip-caution-bg);",
  "  --color-chip-alarm: var(--chip-alarm-bg);",
  "  --color-glass-smoked: var(--glass-smoked-bg);",
  "  --color-glass-recessed: var(--glass-recessed-bg);",
  "  --color-glass-dropdown: var(--glass-dropdown-bg);",
  "  --font-sans: var(--p-font-display);",
  "  --font-mono: var(--p-font-mono);",
  "  --radius-xs: var(--p-radius-xs);",
  "  --radius-sm: var(--p-radius-sm);",
  "  --radius-md: var(--p-radius-md);",
  "  --radius-card: var(--card-surface-radius);",
  "  --radius-panel: var(--p-radius-panel);",
  "  --radius-media: var(--card-media-radius);",
  "  --radius-composer: var(--composer-outer-radius);",
  "  --radius-hero: var(--p-radius-hero);",
  "  --radius-pill: var(--p-radius-pill);",
  "  --shadow-none: var(--shadow-none);",
  "  --shadow-inset-specular: var(--shadow-inset-specular);",
  "  --shadow-glass: var(--shadow-glass);",
  "  --shadow-popover: var(--shadow-popover);",
  "  --shadow-stack: var(--shadow-stack);",
  "  --ease-out-expo: var(--p-ease-out-expo);",
  "  --ease-ui-out: var(--p-ease-ui-out);",
  "  --ease-ui-inout: var(--p-ease-ui-inout);",
  "  --ease-drawer: var(--p-ease-drawer);",
  "  --ease-in-expo: var(--p-ease-in-expo);",
  "  --ease-ambient: var(--p-ease-ambient);",
  "}",
  "",
  "@property --snake-angle {",
  '  syntax: "<angle>";',
  "  inherits: false;",
  "  initial-value: 0deg;",
  "}",
  "",
  "/* Darkroom Surface Theming */",
  "html {",
  "  background: var(--bg-void);",
  "  color: var(--ink-primary);",
  "  font-family: var(--p-font-display);",
  "  font-synthesis: none;",
  "  scroll-padding-top: 4.75rem;",
  "}",
  "",
  "::selection {",
  "  background: color-mix(in srgb, var(--signal-active) 28%, transparent);",
  "  color: var(--ink-primary);",
  "}",
  "",
  "input,",
  "textarea,",
  "select {",
  "  caret-color: var(--signal-active);",
  "}",
  "",
  ":focus-visible {",
  "  outline: 2px solid var(--signal-active);",
  "  outline-offset: 2px;",
  "}",
  "",
  "/* Top-Layer <dialog closedby=\"any\"> + Popover transitions */",
  "dialog.lumen-dialog {",
  "  margin: auto;",
  "  padding: 0;",
  "  border: 1px solid var(--hairline-strong);",
  "  border-radius: var(--p-radius-panel);",
  "  background: var(--glass-smoked-bg);",
  "  color: var(--ink-primary);",
  "  -webkit-backdrop-filter: blur(var(--composer-blur)) saturate(var(--composer-sat));",
  "  backdrop-filter: blur(var(--composer-blur)) saturate(var(--composer-sat));",
  "  box-shadow: var(--shadow-inset-specular), var(--shadow-glass);",
  "  opacity: 0;",
  "  transform: scale(0.95) translateY(8px);",
  "  transition:",
  "    opacity var(--p-dur-overlay) var(--p-ease-out-expo),",
  "    transform var(--p-dur-overlay) var(--p-ease-out-expo),",
  "    display var(--p-dur-overlay) var(--p-ease-out-expo),",
  "    overlay var(--p-dur-overlay) var(--p-ease-out-expo);",
  "  transition-behavior: allow-discrete;",
  "}",
  "",
  "dialog.lumen-dialog[open] {",
  "  opacity: 1;",
  "  transform: scale(1) translateY(0);",
  "}",
  "",
  "@starting-style {",
  "  dialog.lumen-dialog[open] {",
  "    opacity: 0;",
  "    transform: scale(0.95) translateY(8px);",
  "  }",
  "}",
  "",
  "dialog.lumen-dialog::backdrop {",
  "  background: rgb(var(--p-black-rgb) / 0.72);",
  "  -webkit-backdrop-filter: blur(6px);",
  "  backdrop-filter: blur(6px);",
  "}",
  "",
  "/* Origin-Aware Dropdown / Menu Popover (Never scale(0)) */",
  ".lumen-popover {",
  "  background: var(--glass-dropdown-bg);",
  "  border: 1px solid var(--hairline-strong);",
  "  border-radius: var(--p-radius-md);",
  "  -webkit-backdrop-filter: blur(var(--composer-blur)) saturate(var(--composer-sat));",
  "  backdrop-filter: blur(var(--composer-blur)) saturate(var(--composer-sat));",
  "  box-shadow: var(--shadow-inset-specular), var(--shadow-popover);",
  "  transform-origin: var(--popover-origin, top right);",
  "  opacity: 0;",
  "  transform: scale(0.95) translateY(-4px);",
  "  pointer-events: none;",
  "  visibility: hidden;",
  "  transition:",
  "    opacity var(--p-dur-press) var(--p-ease-ui-out),",
  "    transform var(--p-dur-press) var(--p-ease-ui-out),",
  "    visibility var(--p-dur-press) var(--p-ease-ui-out);",
  "}",
  "",
  '.lumen-popover[data-open="true"] {',
  "  opacity: 1;",
  "  transform: scale(1) translateY(0);",
  "  pointer-events: auto;",
  "  visibility: visible;",
  "}",
  "",
  "/* Slide-Over Right Drawer */",
  ".lumen-drawer {",
  "  background: var(--glass-dropdown-bg);",
  "  border-left: 1px solid var(--hairline-strong);",
  "  -webkit-backdrop-filter: blur(var(--composer-blur)) saturate(var(--composer-sat));",
  "  backdrop-filter: blur(var(--composer-blur)) saturate(var(--composer-sat));",
  "  box-shadow: var(--shadow-glass);",
  "  transform: translateX(100%);",
  "  visibility: hidden;",
  "  pointer-events: none;",
  "  transition:",
  "    transform var(--p-dur-drawer) var(--p-ease-drawer),",
  "    visibility var(--p-dur-drawer) var(--p-ease-drawer);",
  "}",
  "",
  '.lumen-drawer[data-open="true"] {',
  "  transform: translateX(0);",
  "  visibility: visible;",
  "  pointer-events: auto;",
  "}",
  "",
  "@media (prefers-reduced-motion: reduce) {",
  "  dialog.lumen-dialog,",
  "  .lumen-popover,",
  "  .lumen-drawer {",
  "    transition-duration: 100ms;",
  "    transform: none;",
  "  }",
  "}",
  "",
].join("\n");

const checkMode = process.argv.includes("--check");

if (checkMode) {
  if (!fs.existsSync(outPath)) {
    console.error(`Token drift: ${path.relative(pkgRoot, outPath)} does not exist. Run pnpm tokens:build.`);
    process.exit(1);
  }
  const existing = fs.readFileSync(outPath, "utf8").replace(/\r\n/g, "\n");
  if (existing !== output) {
    console.error(`Token drift detected in ${path.relative(pkgRoot, outPath)}. Run pnpm tokens:build.`);
    process.exit(1);
  }
  console.log("tokens:check OK — src/styles/tokens.css matches tokens/lumen-tokens.tokens.json");
  process.exit(0);
}

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, output, "utf8");
console.log(`tokens:build wrote ${path.relative(pkgRoot, outPath)} (${output.split("\n").length - 1} lines)`);
