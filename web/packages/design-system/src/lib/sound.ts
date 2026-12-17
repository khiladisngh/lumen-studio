"use client";

/**
 * Lumen Studio v2 procedural Web Audio cues.
 *
 * Guarantees:
 * - Single shared `AudioContext`, created lazily only after opt-in enablement & user activation.
 * - Zero audio assets, zero base64 blobs, zero network fetches.
 * - Peak linear gain strictly capped at `<= 0.18` (`MAX_PEAK_GAIN`).
 * - Exponential gain ramp down to `0.001` and full `.disconnect()` cleanup on every voice.
 * - Opt-in (disabled by default) and automatically muted under `prefers-reduced-motion: reduce`
 *   or `[data-motion="reduced"]`.
 * - Zero hover or typing sound cues.
 */

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";

export type SoundLayer = {
  kind: "tone" | "noise";
  freq: number;
  from?: number;
  ms?: number;
  waveform?: OscillatorType;
  fmRatio?: number;
  fmIndex?: number;
  fmTau?: number;
  toneFilter?: "bp" | "lp" | "hp";
  toneFilterFreq?: number;
  filter?: "bp" | "lp" | "hp";
  q?: number;
  at?: number;
  attack: number;
  tau: number;
  peak: number;
};

/** Hard linear gain cap per layer so cues stay quiet and non-fatiguing. */
export const MAX_PEAK_GAIN = 0.18;
/** Minimum exponential ramp floor (Web Audio forbids ramping exponentially to 0). */
export const GAIN_FLOOR = 0.001;

const tone = (
  freq: number,
  attack: number,
  tau: number,
  peak: number,
  extra: Partial<SoundLayer> = {},
): SoundLayer => ({
  kind: "tone",
  freq,
  attack,
  tau,
  peak: Math.min(MAX_PEAK_GAIN, peak),
  ...extra,
});

const noise = (
  freq: number,
  q: number,
  attack: number,
  tau: number,
  peak: number,
  extra: Partial<SoundLayer> = {},
): SoundLayer => ({
  kind: "noise",
  filter: "bp",
  freq,
  q,
  attack,
  tau,
  peak: Math.min(MAX_PEAK_GAIN, peak),
  ...extra,
});

const pluck = (
  freq: number,
  tau: number,
  peak: number,
  extra: Partial<SoundLayer> = {},
): SoundLayer[] => [
  tone(freq, 2, tau, peak, extra),
  tone(freq * 2, 2, tau / 2, peak * 0.2, {
    ...extra,
    from: extra.from !== undefined ? extra.from * 2 : undefined,
  }),
];

const click = (freq: number, peak: number, extra: Partial<SoundLayer> = {}): SoundLayer =>
  noise(freq, 1.8, 1, 2.5, peak, extra);

const air = (
  from: number,
  to: number,
  attack: number,
  tau: number,
  peak: number,
  extra: Partial<SoundLayer> = {},
): SoundLayer => noise(to, 1.3, attack, tau, peak, { from, ms: attack + tau, ...extra });

// D-major pentatonic scale from B4 upward for crisp reproduction on laptop speakers.
const B4 = 493.88;
const D5 = 587.33;
const E5 = 659.26;
const Fs5 = 739.99;
const A5 = 880.0;
const B5 = 987.77;
const D6 = 1174.66;

/** Curated Lumen Studio cue bank (deliberately zero hover or typing cues). */
export const SOUNDS = {
  tap: [click(1850, 0.085), tone(A5, 1, 3.2, 0.04)],
  select: [click(2000, 0.055), ...pluck(A5, 15, 0.11)],
  toggleOn: [click(1800, 0.045), ...pluck(D5, 14, 0.11), ...pluck(A5, 18, 0.12, { at: 38 })],
  toggleOff: [click(1800, 0.045), ...pluck(A5, 14, 0.11), ...pluck(D5, 18, 0.12, { at: 38 })],
  open: [air(700, 1800, 22, 16, 0.06), ...pluck(A5, 18, 0.085, { at: 22 })],
  close: [air(1800, 700, 4, 15, 0.06), ...pluck(D5, 16, 0.085)],
  drawerOpen: [
    air(650, 1650, 24, 18, 0.065),
    ...pluck(A5, 18, 0.095, { from: E5, ms: 24, at: 20 }),
  ],
  drawerClose: [
    air(1650, 650, 6, 16, 0.065),
    ...pluck(D5, 16, 0.095, { from: A5, ms: 22 }),
  ],
  dialogOpen: [
    noise(900, 1.0, 2, 8, 0.045, { filter: "lp" }),
    ...pluck(D5, 15, 0.095),
    ...pluck(A5, 18, 0.11, { at: 30 }),
  ],
  dialogClose: [
    ...pluck(A5, 14, 0.095),
    ...pluck(D5, 16, 0.1, { at: 26 }),
    air(1400, 650, 4, 14, 0.04, { at: 18 }),
  ],
  copy: [click(2150, 0.05), ...pluck(Fs5, 13, 0.1), ...pluck(B5, 16, 0.11, { at: 30 })],
  undo: [...pluck(E5, 16, 0.11, { from: A5, ms: 24 }), click(1750, 0.045, { at: 36 })],
  holdTick: [click(2150, 0.08, { q: 2.6, tau: 2.2 }), tone(D6, 1, 3.0, 0.04)],
  approve: [...pluck(D5, 18, 0.1), ...pluck(A5, 22, 0.12, { at: 46 }), ...pluck(D6, 28, 0.14, { at: 92 })],
  success: [...pluck(A5, 24, 0.12), ...pluck(D6, 32, 0.13, { at: 64 })],
  warn: [...pluck(B5, 26, 0.12), ...pluck(B5, 32, 0.12, { at: 96 })],
  error: [...pluck(E5, 26, 0.13), ...pluck(B4, 34, 0.14, { at: 96 })],
  recall: [
    noise(850, 1.2, 1.5, 8, 0.075, { filter: "lp" }),
    ...pluck(D5, 16, 0.12),
    noise(780, 1.2, 1.5, 8, 0.08, { filter: "lp", at: 60 }),
    ...pluck(B4, 22, 0.13, { at: 60 }),
  ],
} satisfies Record<string, readonly SoundLayer[]>;

export type SoundName = keyof typeof SOUNDS;
export type SoundKind = "micro" | "control" | "notice";
export type SoundProfile = "studio" | "tactile" | "glass";

export const SOUND_PROFILES: readonly SoundProfile[] = ["studio", "tactile", "glass"];
export const DEFAULT_SOUND_PROFILE: SoundProfile = "studio";

export const SOUND_SPEC: Readonly<Record<SoundName, { kind: SoundKind }>> = {
  tap: { kind: "micro" },
  holdTick: { kind: "micro" },
  select: { kind: "control" },
  toggleOn: { kind: "control" },
  toggleOff: { kind: "control" },
  open: { kind: "control" },
  close: { kind: "control" },
  drawerOpen: { kind: "control" },
  drawerClose: { kind: "control" },
  dialogOpen: { kind: "control" },
  dialogClose: { kind: "control" },
  copy: { kind: "control" },
  undo: { kind: "control" },
  approve: { kind: "notice" },
  success: { kind: "notice" },
  warn: { kind: "notice" },
  error: { kind: "notice" },
  recall: { kind: "notice" },
};

export const MAX_VOICES = 6;
export const MIN_GAP: Readonly<Record<SoundKind, number>> = {
  micro: 60,
  control: 80,
  notice: 80,
};
export const SOFTEN_MS = 200;
export const IDLE_SUSPEND_MS = 1000;

/** Total sound duration from start to effective silence, in ms. */
export function soundDuration(layers: readonly SoundLayer[]): number {
  return Math.max(0, ...layers.map((l) => (l.at ?? 0) + l.attack + 7 * l.tau));
}

/** Transform base cue layers for a sonic profile while keeping every peak <= `MAX_PEAK_GAIN`. */
export function getSoundLayers(
  name: SoundName,
  profile: SoundProfile = DEFAULT_SOUND_PROFILE,
): readonly SoundLayer[] {
  const base = SOUNDS[name];
  if (profile === "tactile") return base;
  if (profile === "glass") {
    return base.map((layer) =>
      layer.kind === "tone"
        ? {
            ...layer,
            waveform: "sine",
            fmRatio: 2,
            fmIndex: 0.42,
            fmTau: Math.max(3, layer.tau * 0.4),
            peak: Math.min(MAX_PEAK_GAIN, layer.peak * 0.92),
          }
        : {
            ...layer,
            freq: Math.min(3200, layer.freq * 1.18),
            peak: Math.min(MAX_PEAK_GAIN, layer.peak * 0.8),
          },
    );
  }
  // `studio` profile: sub-50ms tight mastering-console transients.
  const kind = SOUND_SPEC[name].kind;
  const tauScale = kind === "micro" ? 0.65 : kind === "control" ? 0.45 : 0.6;
  const atScale = kind === "control" ? 0.55 : 0.7;
  return base.map((layer) => ({
    ...layer,
    at: layer.at !== undefined ? Number((layer.at * atScale).toFixed(2)) : undefined,
    attack: Math.max(0.8, Math.min(1.8, layer.attack * 0.7)),
    tau: Math.max(2.0, layer.tau * tauScale),
    peak: Math.min(MAX_PEAK_GAIN, layer.peak),
  }));
}

/** Voice admission & repeat-thinning policy: returns 0 to drop or gain multiplier in [0.5, 1]. */
export function admitSound(name: SoundName, sinceLastMs: number, activeVoices: number): number {
  const kind = SOUND_SPEC[name].kind;
  const voiceLimit = kind === "micro" ? MAX_VOICES / 2 : MAX_VOICES;
  if (sinceLastMs < MIN_GAP[kind] || activeVoices >= voiceLimit) return 0;
  return Math.min(1, Math.max(0.5, sinceLastMs / SOFTEN_MS));
}

/** Soft limiter transfer curve beneath -1 dBFS. */
export function softLimit(x: number): number {
  const knee = 0.4;
  const room = 0.89 - knee;
  const a = Math.abs(x);
  return a <= knee ? x : Math.sign(x) * (knee + room * Math.tanh((a - knee) / room));
}

const noiseBuffers = new WeakMap<BaseAudioContext, AudioBuffer>();
function getNoiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  let buffer = noiseBuffers.get(ctx);
  if (!buffer) {
    buffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    noiseBuffers.set(ctx, buffer);
  }
  return buffer;
}

/**
 * Schedule layers on a Web Audio context with peak gain strictly capped at `<= 0.18`,
 * exponential decay to `0.001`, and full node `.disconnect()` cleanup on end.
 */
export function renderSoundLayers(
  ctx: BaseAudioContext,
  out: AudioNode,
  layers: readonly SoundLayer[],
  t0: number,
  opts: { pitch?: number; level?: number; onEnd?: () => void } = {},
): number {
  if (layers.length === 0) {
    opts.onEnd?.();
    return 0;
  }
  const pitch = Math.min(2, Math.max(0.5, opts.pitch ?? 1));
  const level = Math.min(1, Math.max(0, opts.level ?? 1));
  let remaining = layers.length;

  for (const layer of layers) {
    const start = t0 + (layer.at ?? 0) / 1000;
    const attack = Math.max(0.0005, layer.attack / 1000);
    const tau = Math.max(0.001, layer.tau / 1000);
    const glideEnd = start + (layer.ms ?? 0) / 1000;
    const stopAt = start + attack + 7 * tau;
    const peakGain = Math.max(GAIN_FLOOR, Math.min(MAX_PEAK_GAIN, layer.peak * level));

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(GAIN_FLOOR, start);
    gain.gain.linearRampToValueAtTime(peakGain, start + attack);
    gain.gain.exponentialRampToValueAtTime(GAIN_FLOOR, stopAt);
    gain.connect(out);

    const safeFreq = (hz: number) => Math.max(20, Math.min(20000, hz * pitch));
    const glide = (param: AudioParam) => {
      param.setValueAtTime(safeFreq(layer.from ?? layer.freq), start);
      if (layer.from !== undefined && layer.ms) {
        param.exponentialRampToValueAtTime(safeFreq(layer.freq), glideEnd);
      }
    };

    let source: AudioScheduledSourceNode;
    let filter: BiquadFilterNode | undefined;
    let modOsc: OscillatorNode | undefined;
    let modGain: GainNode | undefined;

    if (layer.kind === "tone") {
      const osc = ctx.createOscillator();
      osc.type = layer.waveform ?? "sine";
      glide(osc.frequency);

      if (layer.fmRatio && layer.fmIndex) {
        modOsc = ctx.createOscillator();
        modGain = ctx.createGain();
        const startCarrier = safeFreq(layer.from ?? layer.freq);
        const endCarrier = safeFreq(layer.freq);
        modOsc.frequency.setValueAtTime(Math.min(20000, startCarrier * layer.fmRatio), start);
        if (layer.from !== undefined && layer.ms) {
          modOsc.frequency.exponentialRampToValueAtTime(
            Math.min(20000, endCarrier * layer.fmRatio),
            glideEnd,
          );
        }
        const fmTau = Math.max(0.002, (layer.fmTau ?? Math.max(3, layer.tau * 0.45)) / 1000);
        modGain.gain.setValueAtTime(Math.max(GAIN_FLOOR, startCarrier * layer.fmIndex), start);
        modGain.gain.exponentialRampToValueAtTime(GAIN_FLOOR, start + attack + 5 * fmTau);
        modOsc.connect(modGain);
        modGain.connect(osc.frequency);
        modOsc.start(start);
        modOsc.stop(stopAt);
      }

      if (layer.toneFilter) {
        filter = ctx.createBiquadFilter();
        filter.type =
          layer.toneFilter === "lp"
            ? "lowpass"
            : layer.toneFilter === "hp"
              ? "highpass"
              : "bandpass";
        filter.frequency.setValueAtTime(safeFreq(layer.toneFilterFreq ?? layer.freq * 2), start);
        filter.Q.value = layer.toneFilter === "bp" ? (layer.q ?? 2) : (layer.q ?? 0.707);
        osc.connect(filter);
        filter.connect(gain);
      } else {
        osc.connect(gain);
      }

      osc.start(start);
      source = osc;
    } else {
      const buffer = ctx.createBufferSource();
      buffer.buffer = getNoiseBuffer(ctx);
      buffer.loop = true;
      filter = ctx.createBiquadFilter();
      filter.type =
        layer.filter === "lp" ? "lowpass" : layer.filter === "hp" ? "highpass" : "bandpass";
      filter.Q.value = layer.filter === "lp" || layer.filter === "hp" ? -3 : (layer.q ?? 1);
      glide(filter.frequency);
      buffer.connect(filter);
      filter.connect(gain);
      buffer.start(start, Math.random());
      source = buffer;
    }

    source.stop(stopAt);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      filter?.disconnect();
      modOsc?.disconnect();
      modGain?.disconnect();
      if (--remaining === 0) opts.onEnd?.();
    };
  }

  return layers.length;
}

export const masterGain = (volume: number): number => Math.min(1, Math.max(0, volume)) ** 2;

function createOutputChain(ctx: BaseAudioContext, volume: number): { input: GainNode } {
  const input = ctx.createGain();
  input.gain.value = masterGain(volume);
  const limiter = ctx.createWaveShaper();
  limiter.curve = Float32Array.from({ length: 1025 }, (_, i) => softLimit((i - 512) / 512));
  limiter.oversample = "4x";
  input.connect(limiter);
  limiter.connect(ctx.destination);
  return { input };
}

// ---------------------------------------------------------------------------------------------
// Live Single-AudioContext Engine

const STORE_ENABLED = "lumen:sound";
const STORE_VOLUME = "lumen:sound-volume";
const STORE_PROFILE = "lumen:sound-profile";
const STORE_REDUCED_MOTION = "lumen:sound-reduced-motion";
const STALE_MS = 300;

export function isSoundReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  if (document.documentElement?.dataset?.motion === "reduced") return true;
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

function isValidProfile(value: unknown): value is SoundProfile {
  return typeof value === "string" && (SOUND_PROFILES as readonly string[]).includes(value);
}

export type PlaySoundOptions = {
  profile?: SoundProfile;
  volume?: number;
  pitch?: number;
  ignoreReducedMotion?: boolean;
};

type SoundState = {
  enabled: boolean;
  volume: number;
  profile: SoundProfile;
  respectReducedMotion: boolean;
};

const SERVER_STATE: SoundState = {
  enabled: false,
  volume: 0.75,
  profile: DEFAULT_SOUND_PROFILE,
  respectReducedMotion: true,
};

let state: SoundState = SERVER_STATE;
let loaded = false;
let sharedCtx: AudioContext | null = null;
let masterNode: GainNode | null = null;
let activeVoices = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let pendingCue: {
  name: SoundName;
  at: number;
  level: number;
  profile: SoundProfile;
  pitch: number;
} | null = null;
const lastPlayed: Partial<Record<SoundName, number>> = {};
const listeners = new Set<() => void>();

function cancelIdle(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdle(context: AudioContext): void {
  cancelIdle();
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (activeVoices === 0 && sharedCtx === context && context.state === "running") {
      void context.suspend?.().catch(() => {});
    }
  }, IDLE_SUSPEND_MS);
}

function loadState(): void {
  if (loaded || typeof window === "undefined") return;
  loaded = true;
  try {
    const vol = Number(window.localStorage.getItem(STORE_VOLUME) ?? NaN);
    const prof = window.localStorage.getItem(STORE_PROFILE);
    const reduced = window.localStorage.getItem(STORE_REDUCED_MOTION);
    state = {
      enabled: window.localStorage.getItem(STORE_ENABLED) === "1",
      volume: Number.isFinite(vol) ? Math.min(1, Math.max(0, vol)) : SERVER_STATE.volume,
      profile: isValidProfile(prof) ? prof : SERVER_STATE.profile,
      respectReducedMotion: reduced === null ? SERVER_STATE.respectReducedMotion : reduced === "1",
    };
  } catch {
    // Storage restricted; keep in-memory defaults.
  }
}

function commitState(next: SoundState): void {
  state = next;
  try {
    window.localStorage.setItem(STORE_ENABLED, next.enabled ? "1" : "0");
    window.localStorage.setItem(STORE_VOLUME, String(next.volume));
    window.localStorage.setItem(STORE_PROFILE, next.profile);
    window.localStorage.setItem(STORE_REDUCED_MOTION, next.respectReducedMotion ? "1" : "0");
  } catch {
    // Storage restricted; keep in-memory state.
  }
  for (const listener of listeners) listener();
}

function ensureAudioContext(): AudioContext | null {
  if (sharedCtx) return sharedCtx;
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  const context = new Ctor();
  sharedCtx = context;
  masterNode = createOutputChain(context, state.volume).input;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && sharedCtx === context) {
      cancelIdle();
      void context.suspend?.().catch(() => {});
    }
  });
  return context;
}

function dispatchCue(
  name: SoundName,
  level: number,
  profile: SoundProfile,
  pitchScale: number,
): void {
  if (!sharedCtx || !masterNode) return;
  const context = sharedCtx;
  cancelIdle();
  const spread = SOUND_SPEC[name].kind === "micro" ? 0.03 : 0.02;
  const humanizedPitch = pitchScale * (1 + (Math.random() * 2 - 1) * spread);
  const layers = getSoundLayers(name, profile);
  activeVoices += 1;
  renderSoundLayers(context, masterNode, layers, context.currentTime, {
    pitch: humanizedPitch,
    level,
    onEnd: () => {
      activeVoices = Math.max(0, activeVoices - 1);
      if (activeVoices === 0 && sharedCtx === context) scheduleIdle(context);
    },
  });
}

/** Play a semantic UI cue when sound is enabled and reduced motion permits. Returns true if scheduled. */
export function playSound(name: SoundName, options?: PlaySoundOptions): boolean {
  loadState();
  if (!state.enabled) return false;
  if (typeof document === "undefined" || document.hidden) return false;
  if (state.respectReducedMotion && !options?.ignoreReducedMotion && isSoundReducedMotion()) {
    return false;
  }
  if (
    typeof navigator !== "undefined" &&
    navigator.userActivation &&
    !navigator.userActivation.hasBeenActive
  ) {
    return false;
  }

  const callVolume =
    options?.volume !== undefined && Number.isFinite(options.volume)
      ? Math.min(1, Math.max(0, options.volume))
      : 1;
  if (callVolume <= 0) return false;

  const now = performance.now();
  const admitted = admitSound(name, now - (lastPlayed[name] ?? -Infinity), activeVoices);
  if (!admitted) return false;

  const profile =
    options?.profile && isValidProfile(options.profile) ? options.profile : state.profile;
  const pitch =
    options?.pitch !== undefined && Number.isFinite(options.pitch)
      ? Math.min(2, Math.max(0.5, options.pitch))
      : 1;
  const level = admitted * callVolume;

  cancelIdle();
  let context = ensureAudioContext();
  if (!context) return false;

  if (context.state === "closed") {
    sharedCtx = null;
    masterNode = null;
    context = ensureAudioContext();
    if (!context) return false;
  }

  lastPlayed[name] = now;

  if (context.state !== "running") {
    pendingCue = { name, at: now, level, profile, pitch };
    const waking = context;
    void waking
      .resume()
      .then(() => {
        const cue = pendingCue;
        pendingCue = null;
        if (cue && state.enabled && sharedCtx === waking && performance.now() - cue.at < STALE_MS) {
          dispatchCue(cue.name, cue.level, cue.profile, cue.pitch);
        }
      })
      .catch(() => {
        if (sharedCtx === waking) {
          sharedCtx = null;
          masterNode = null;
        }
      });
    return true;
  }

  dispatchCue(name, level, profile, pitch);
  return true;
}

export function isSoundEnabled(): boolean {
  loadState();
  return state.enabled;
}

export function setSoundEnabled(on: boolean): void {
  loadState();
  if (on === state.enabled) return;
  commitState({ ...state, enabled: on });
  if (on) {
    if (masterNode && sharedCtx) {
      masterNode.gain.cancelScheduledValues(sharedCtx.currentTime);
      masterNode.gain.setValueAtTime(masterGain(state.volume), sharedCtx.currentTime);
    }
    playSound("toggleOn", { ignoreReducedMotion: true });
  } else if (sharedCtx && masterNode) {
    cancelIdle();
    const context = sharedCtx;
    masterNode.gain.setTargetAtTime(GAIN_FLOOR, context.currentTime, 0.005);
    setTimeout(() => {
      if (!state.enabled && sharedCtx === context) void context.suspend?.().catch(() => {});
    }, 60);
  }
}

export function getSoundVolume(): number {
  loadState();
  return state.volume;
}

export function setSoundVolume(volume: number): void {
  loadState();
  if (!Number.isFinite(volume)) return;
  const next = Math.min(1, Math.max(0, volume));
  commitState({ ...state, volume: next });
  if (sharedCtx && masterNode && state.enabled) {
    masterNode.gain.setTargetAtTime(masterGain(next), sharedCtx.currentTime, 0.015);
  }
}

export function getSoundProfile(): SoundProfile {
  loadState();
  return state.profile;
}

export function setSoundProfile(profile: SoundProfile): void {
  loadState();
  if (!isValidProfile(profile) || profile === state.profile) return;
  commitState({ ...state, profile });
}

export function getRespectReducedMotion(): boolean {
  loadState();
  return state.respectReducedMotion;
}

export function setRespectReducedMotion(respect: boolean): void {
  loadState();
  if (respect === state.respectReducedMotion) return;
  commitState({ ...state, respectReducedMotion: respect });
}

/** Reset internal audio singleton state (intended for deterministic unit tests). */
export function resetSoundEngine(): void {
  cancelIdle();
  const stale = sharedCtx;
  sharedCtx = null;
  masterNode = null;
  activeVoices = 0;
  pendingCue = null;
  loaded = false;
  state = SERVER_STATE;
  for (const key of Object.keys(lastPlayed) as SoundName[]) {
    delete lastPlayed[key];
  }
  if (stale) void stale.close?.().catch(() => {});
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot(): SoundState {
  loadState();
  return state;
}

// ---------------------------------------------------------------------------------------------
// React Provider & Hook

type SoundContextValue = {
  profile?: SoundProfile;
  volume?: number;
  respectReducedMotion?: boolean;
};

const SoundContext = createContext<SoundContextValue | null>(null);

export type SoundProviderProps = {
  profile?: SoundProfile;
  volume?: number;
  respectReducedMotion?: boolean;
  defaultProfile?: SoundProfile;
  defaultVolume?: number;
  children?: ReactNode;
};

export function SoundProvider({
  profile,
  volume,
  respectReducedMotion,
  defaultProfile,
  defaultVolume,
  children,
}: SoundProviderProps) {
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      if (defaultProfile && isValidProfile(defaultProfile) && !window.localStorage.getItem(STORE_PROFILE)) {
        setSoundProfile(defaultProfile);
      }
      if (
        defaultVolume !== undefined &&
        Number.isFinite(defaultVolume) &&
        !window.localStorage.getItem(STORE_VOLUME)
      ) {
        setSoundVolume(defaultVolume);
      }
    } catch {
      // Storage blocked; keep defaults.
    }
  }, [defaultProfile, defaultVolume]);

  const value = useMemo<SoundContextValue>(
    () => ({ profile, volume, respectReducedMotion }),
    [profile, volume, respectReducedMotion],
  );

  return createElement(SoundContext.Provider, { value }, children);
}

export function useSound() {
  const current = useSyncExternalStore(subscribe, snapshot, () => SERVER_STATE);
  const scoped = useContext(SoundContext);
  const scopedProfile = scoped?.profile;
  const scopedVolume = scoped?.volume;
  const scopedRespect = scoped?.respectReducedMotion;

  const playScoped = useCallback(
    (name: SoundName, options?: PlaySoundOptions): boolean => {
      if (!scoped && !options) return playSound(name);
      const nextVolume =
        options?.volume !== undefined && scopedVolume !== undefined
          ? options.volume * scopedVolume
          : (options?.volume ?? scopedVolume);
      const ignoreReducedMotion =
        options?.ignoreReducedMotion ?? (scopedRespect === false ? true : undefined);
      return playSound(name, {
        profile: options?.profile ?? scopedProfile,
        volume: nextVolume,
        pitch: options?.pitch,
        ignoreReducedMotion,
      });
    },
    [scoped, scopedProfile, scopedVolume, scopedRespect],
  );

  return {
    ...current,
    profile: scopedProfile ?? current.profile,
    respectReducedMotion: scopedRespect ?? current.respectReducedMotion,
    play: playScoped,
    setEnabled: setSoundEnabled,
    setVolume: setSoundVolume,
    setProfile: setSoundProfile,
    setRespectReducedMotion,
  };
}
