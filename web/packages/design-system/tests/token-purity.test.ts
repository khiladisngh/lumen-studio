import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");
const webRoot = path.resolve(pkgRoot, "..", "..");
const dsSrcRoot = path.join(pkgRoot, "src");
const consoleSrcRoot = path.join(webRoot, "apps", "console", "src");
const GENERATED_TOKENS_REL = "packages/design-system/src/styles/tokens.css";

const HEX_COLOR_RE = /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
const HARDCODED_RADIUS_RE =
  /\bborder(?:-(?:top|bottom)-(?:left|right))?-radius\s*:\s*\d+(?:\.\d+)?px\b|\brounded-\[\d+(?:\.\d+)?px\]/gi;
const TRANSITION_ALL_RE = /\btransition(?:-property)?\s*:\s*all\b|\btransition-all\b/gi;
const UI_EMOJI_RE = /\p{Extended_Pictographic}/gu;
const WINDOWS_PATH_RE = /\b[A-Za-z]:\\(?:Users|Fleet|Dev|Windows|Program)/gi;
const WINDOWS_DRIVE_RE = /\b[CD]:\\/gi;
const CGNAT_IP_RE = /\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g;

// Canonical attribution guard matching Lumen Studio's domain policy.
const AI_TERMS = [
  "ai[\\s\\-_]*generated",
  "generated\\s+by\\s+ai",
  "made\\s+with\\s+ai",
  ["gem", "ini"].join(""),
  ["clau", "de"].join(""),
  ["chat", "gpt"].join(""),
  ["open", "ai"].join(""),
  ["anthro", "pic"].join(""),
  ["eleven", "labs"].join(""),
  ["mid", "journey"].join(""),
  "gpt(?:-\\d+(?:\\.\\d+)*)?",
  ["google\\s+", "flow"].join(""),
  ["ve", "o(?:\\s+\\d+)?"].join(""),
  ["so", "ra"].join(""),
  ["runway\\s+", "gen"].join(""),
];
const AI_ATTRIBUTION_RE = new RegExp(`\\b(?:${AI_TERMS.join("|")})\\b`, "gi");

function collectFiles(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(full));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files.sort();
}

function toPosixRel(absPath: string): string {
  return path.relative(webRoot, absPath).split(path.sep).join("/");
}

function scanText(
  relPath: string,
  text: string,
  opts: { allowHex?: boolean; allowRadius?: boolean } = {},
): string[] {
  const violations: string[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineno = i + 1;

    if (!opts.allowHex) {
      for (const m of line.matchAll(HEX_COLOR_RE)) {
        violations.push(`${relPath}:${lineno} raw hex literal ${m[0]}`);
      }
    }
    if (!opts.allowRadius) {
      for (const m of line.matchAll(HARDCODED_RADIUS_RE)) {
        violations.push(`${relPath}:${lineno} hardcoded pixel radius ${m[0]}`);
      }
    }
    for (const m of line.matchAll(TRANSITION_ALL_RE)) {
      violations.push(`${relPath}:${lineno} forbidden transition-all ${m[0]}`);
    }
    for (const m of line.matchAll(UI_EMOJI_RE)) {
      violations.push(`${relPath}:${lineno} forbidden UI emoji ${m[0]}`);
    }
    for (const m of line.matchAll(WINDOWS_PATH_RE)) {
      violations.push(`${relPath}:${lineno} host Windows path leak ${m[0]}`);
    }
    for (const m of line.matchAll(WINDOWS_DRIVE_RE)) {
      violations.push(`${relPath}:${lineno} host drive leak ${m[0]}`);
    }
    for (const m of line.matchAll(CGNAT_IP_RE)) {
      violations.push(`${relPath}:${lineno} private CGNAT IP leak ${m[0]}`);
    }
    for (const m of line.matchAll(AI_ATTRIBUTION_RE)) {
      violations.push(`${relPath}:${lineno} forbidden attribution term ${m[0]}`);
    }
  }
  return violations;
}

describe("Workspace token purity & public hygiene", () => {
  it("enforces zero raw #hex, pixel radii, transition:all, UI emojis, host leaks, or AI attribution across design-system and console src/", () => {
    expect(existsSync(dsSrcRoot)).toBe(true);
    expect(existsSync(consoleSrcRoot)).toBe(true);

    const srcFiles = [...collectFiles(dsSrcRoot), ...collectFiles(consoleSrcRoot)];
    expect(srcFiles.length).toBeGreaterThanOrEqual(15);

    const violations: string[] = [];
    for (const file of srcFiles) {
      const rel = toPosixRel(file);
      const isGeneratedTokens = rel === GENERATED_TOKENS_REL;
      const text = readFileSync(file, "utf8");
      violations.push(
        ...scanText(rel, text, {
          allowHex: isGeneratedTokens,
          allowRadius: false,
        }),
      );
    }

    expect(violations).toEqual([]);
  });

  it("keeps tokens JSON and build script free of host leaks, CGNAT IPs, and AI attribution", () => {
    const extraFiles = [
      path.join(pkgRoot, "tokens", "lumen-tokens.tokens.json"),
      path.join(pkgRoot, "scripts", "build-tokens.mjs"),
    ];
    const violations: string[] = [];
    for (const file of extraFiles) {
      const rel = toPosixRel(file);
      const text = readFileSync(file, "utf8");
      violations.push(...scanText(rel, text, { allowHex: true, allowRadius: true }));
    }
    expect(violations).toEqual([]);
  });

  it("scanner actively catches forbidden patterns when present", () => {
    const sample = [
      "color: #a8c7fa;",
      "border-radius: 12px;",
      "transition: all 150ms ease;",
      "const badge = '\u{1F525} hot';",
      "const host = '100.64.12.9';",
      "const p = 'C:\\\\Users\\\\demo';",
      "const note = 'ai-generated copy';",
    ].join("\n");
    const hits = scanText("synthetic.css", sample);
    expect(hits.length).toBeGreaterThanOrEqual(7);
  });
});
