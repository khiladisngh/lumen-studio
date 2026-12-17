/**
 * Optical physics for Lumen Studio v2 liquid glass: pure arithmetic, zero DOM dependencies.
 *
 * Light entering the flat center passes straight through. Light entering the convex squircle rim
 * bends inward by Snell's law, producing a displacement map (`feDisplacementMap`) and directional
 * edge specular highlight (`--lumen-rim`).
 */

/** Refractive index of optical crown glass. */
export const GLASS_INDEX = 1.5;

/** Default maximum curved rim width in pixels (tunable via `--lumen-glass-rim-width`). */
export const RIM_WIDTH = 40;

/** Distance from the outer edge with zero tint so rim refraction stays sharp. */
export const CLEAR_RIM = 3;

/** Distance from the outer edge where full surface tint resumes; text stays inside this inset. */
export const TEXT_INSET = 8;

/** Overhead directional light vector (0 deg): crisp top-edge specular & upper-corner catch-lights. */
export const LIGHT: readonly [number, number] = [0, -1];

/** Compute curved bezel width for a surface of `(width, height)`, clamped so small controls never fill completely. */
export function bezelWidth(width: number, height: number, rim = RIM_WIDTH): number {
  return Math.max(5, Math.min(rim, Math.min(width, height) * 0.48));
}

/** Maximum safe pixel displacement for a pane so rays never sample past the opposite side. */
export function maxLensShift(width: number, height: number): number {
  return Math.min(width, height) * 0.42;
}

/** Convex squircle rim height at normalized distance `t` (0 = outer edge, 1 = flat top). */
export const rimHeight = (t: number): number => (1 - (1 - t) ** 4) ** 0.25;

/**
 * Normalized ray displacement at rim position `t` via Snell's law.
 * Returns shift as a fraction of the rim width.
 */
export function rimShift(t: number, index = GLASS_INDEX): number {
  if (t >= 1) return 0;
  const edge = Math.max(1 - t, 1e-6);
  const slope = t <= 0 ? Infinity : edge ** 3 / (1 - edge ** 4) ** 0.75;
  const incidence = Math.min(Math.atan(slope), Math.PI / 2 - 0.01);
  const inside = Math.asin(Math.sin(incidence) / index);
  return (0.5 + 0.5 * rimHeight(t)) * Math.tan(incidence - inside);
}

/** Peak displacement share reached by `rimShift` across `t in [0, 1]`. */
export function maxRimShift(index = GLASS_INDEX): number {
  let max = rimShift(0, index);
  const steps = 200;
  for (let i = 1; i < steps; i++) {
    const s = rimShift(i / steps, index);
    if (s > max) max = s;
  }
  for (let i = 1; i <= 80; i++) {
    const s = rimShift((i / 80) * 0.02, index);
    if (s > max) max = s;
  }
  return max;
}

/** Convert compass angle in degrees (0 = Top, 90 = Right, 180 = Bottom, 270 = Left) to unit `[lx, ly]`. */
export function lightVectorFromAngle(angleDeg: number): readonly [number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  const lx = Math.sin(rad);
  const ly = -Math.cos(rad);
  return [Object.is(lx, -0) ? 0 : lx, Object.is(ly, -0) ? 0 : ly];
}

/**
 * Directional edge and corner bevel specular highlight intensity (0..1).
 * `maxDepth` controls how far inward (in pixels) the rim glare extends.
 */
export function rimLight(
  depth: number,
  nx: number,
  ny: number,
  light: readonly [number, number] = LIGHT,
  maxDepth = 3.5,
): number {
  const cap = Math.max(1, maxDepth);
  if (depth > cap) return 0;
  const edgeFalloff = Math.min(1, Math.max(0, 1 - depth / cap)) ** 1.65;
  const facing = Math.max(0, nx * light[0] + ny * light[1]);
  const topBevel = facing ** 1.15 * 0.82;
  const cornerWrap = (Math.max(0, facing + 0.36) / 1.36) ** 2.2 * 0.3;
  const bounceCap = Math.min(1.8, cap * 0.42);
  const bottomBounce =
    depth < bounceCap
      ? Math.max(0, -(nx * light[0] + ny * light[1])) ** 2.0 * 0.14
      : 0;
  return Math.min(1, (topBevel + cornerWrap) * edgeFalloff + bottomBounce);
}

/** Grounded dark hairline along the edge opposite the light direction (0..1). */
export function rimShade(
  depth: number,
  nx: number,
  ny: number,
  light: readonly [number, number] = LIGHT,
): number {
  if (depth > 1.8) return 0;
  const facing = Math.max(0, nx * light[0] + ny * light[1]);
  return 0.24 * (1 - facing) * Math.min(1, Math.max(0, 1.6 - depth));
}

export type LensMap = {
  /** RGBA displacement pixels (R = dx, G = dy centered at 128, B = interior tint mask). */
  data: Uint8ClampedArray;
  /** Width of `data` in pixels (downscaled for larger panes). */
  dataWidth: number;
  /** Height of `data` in pixels (downscaled for larger panes). */
  dataHeight: number;
  /** Full-resolution directional rim light & outline RGBA pixels (empty when `options.light === false`). */
  light: Uint8ClampedArray;
  /** Full width of the surface in pixels. */
  width: number;
  /** Full height of the surface in pixels. */
  height: number;
  /** `feDisplacementMap` scale so full channel excursion equals peak pixel shift. */
  scale: number;
};

export type LensMapOptions = {
  /** Generate the full-resolution rim light bitmap. Default `true`. */
  light?: boolean;
  /** Compass light angle in degrees (0 = Top, 90 = Right, 180 = Bottom, 270 = Left). */
  lightAngle?: number;
  /** Specular rim depth inward from the edge in pixels (default 3.5). */
  rimDepth?: number;
  /** Longest-edge threshold above which `data` downscales 0.5x. */
  downscaleThreshold?: number;
  /** Optional longest-edge cap for `data`, preserving aspect ratio. */
  maxDataEdge?: number;
};

const LUT_SIZE = 256;
const LUT_LAST = LUT_SIZE - 1;
const PEAK_RIM_SHIFT = maxRimShift();
const SHIFT_LUT = new Float32Array(LUT_SIZE);
for (let i = 0; i < LUT_SIZE; i++) {
  SHIFT_LUT[i] = (127 * rimShift(i / LUT_LAST)) / PEAK_RIM_SHIFT;
}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const INTERIOR_RGBA = LITTLE_ENDIAN ? 0xffff8080 : 0x8080ffff;

const LEGACY_DOWNSCALE_THRESHOLD = 360;
const RUNTIME_DOWNSCALE_THRESHOLD = 160;
const MAX_DATA_EDGE = 256;

/** Compute displacement and optional rim light bitmaps for a rounded rectangle of glass. */
export function lensMap(
  width: number,
  height: number,
  radius: number,
  bezel = bezelWidth(width, height),
  options?: LensMapOptions,
): LensMap {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  const halfW = w / 2;
  const halfH = h / 2;
  const boxW = halfW - r;
  const boxH = halfH - r;

  const wantLight = options?.light !== false;
  const downscaleThreshold =
    options?.downscaleThreshold ??
    (wantLight ? LEGACY_DOWNSCALE_THRESHOLD : RUNTIME_DOWNSCALE_THRESHOLD);
  const maxDataEdge = options?.maxDataEdge ?? (wantLight ? Infinity : MAX_DATA_EDGE);

  const downscale = Math.max(w, h) > downscaleThreshold;
  let dataWidth = downscale ? Math.max(1, Math.round(w / 2)) : w;
  let dataHeight = downscale ? Math.max(1, Math.round(h / 2)) : h;
  const longest = Math.max(dataWidth, dataHeight);
  if (longest > maxDataEdge) {
    const ratio = maxDataEdge / longest;
    dataWidth = Math.max(1, Math.round(dataWidth * ratio));
    dataHeight = Math.max(1, Math.round(dataHeight * ratio));
  }

  const data = new Uint8ClampedArray(dataWidth * dataHeight * 4);
  new Uint32Array(data.buffer).fill(INTERIOR_RGBA);
  const peak = PEAK_RIM_SHIFT * bezel;
  const invBezel = bezel > 0 ? LUT_LAST / bezel : 0;
  const dataMargin = Math.max(bezel, TEXT_INSET) + 0.01;

  for (let row = 0; row < dataHeight; row++) {
    const py = ((row + 0.5) / dataHeight - 0.5) * h;
    const absPy = Math.abs(py);
    const qy = absPy - boxH;
    const signY = Math.sign(py);

    let skipStart = -1;
    let skipEnd = -1;
    if (halfH - absPy >= dataMargin) {
      let innerHalf = -1;
      if (qy <= 0) {
        innerHalf = halfW - dataMargin;
      } else if (r - dataMargin > qy) {
        const rem = r - dataMargin;
        innerHalf = boxW + Math.sqrt(rem * rem - qy * qy);
      }
      if (innerHalf > 0) {
        skipStart = Math.max(0, Math.ceil((0.5 - innerHalf / w) * dataWidth - 0.5));
        skipEnd = Math.min(dataWidth, Math.floor((0.5 + innerHalf / w) * dataWidth - 0.5) + 1);
        if (skipStart >= skipEnd) skipStart = -1;
      }
    }

    const rowOffset = row * dataWidth;
    for (let col = 0; col < dataWidth; col++) {
      if (col === skipStart) {
        col = skipEnd - 1;
        continue;
      }
      const px = ((col + 0.5) / dataWidth - 0.5) * w;
      const qx = Math.abs(px) - boxW;
      let depth: number;
      let nx = 0;
      let ny = 0;
      if (qx > 0 && qy > 0) {
        const corner = Math.hypot(qx, qy);
        depth = r - corner;
        nx = (Math.sign(px) * qx) / corner;
        ny = (signY * qy) / corner;
      } else if (qx > qy) {
        depth = r - qx;
        nx = Math.sign(px);
      } else {
        depth = r - qy;
        ny = signY;
      }

      const i = (rowOffset + col) * 4;
      if (depth < 0) {
        data[i + 2] = 0;
        continue;
      }
      if (depth < bezel) {
        const f = depth * invBezel;
        const idx = f | 0;
        const s0 = SHIFT_LUT[idx] ?? 0;
        const s1 = SHIFT_LUT[idx + 1] ?? s0;
        const mag = idx >= LUT_LAST ? 0 : s0 + (s1 - s0) * (f - idx);
        data[i] = 128 - Math.round(nx * mag);
        data[i + 1] = 128 - Math.round(ny * mag);
      }
      if (depth < TEXT_INSET) {
        const tint = depth <= CLEAR_RIM ? 0 : (depth - CLEAR_RIM) / (TEXT_INSET - CLEAR_RIM);
        data[i + 2] = Math.round(255 * tint * tint * (3 - 2 * tint));
      }
    }
  }

  const light = wantLight ? new Uint8ClampedArray(w * h * 4) : new Uint8ClampedArray(0);

  if (wantLight) {
    const lightVec =
      options?.lightAngle !== undefined ? lightVectorFromAngle(options.lightAngle) : LIGHT;
    const maxRimDepth = options?.rimDepth ?? 3.5;
    const margin = Math.ceil(Math.max(bezel, maxRimDepth)) + 3;
    for (let row = 0; row < h; row++) {
      const py = row + 0.5 - halfH;
      const qy = Math.abs(py) - boxH;
      const signY = Math.sign(py);

      let skipStart = -1;
      let skipEnd = -1;
      if (row > margin && row < h - margin) {
        if (qy <= 0) {
          skipStart = margin + 1;
          skipEnd = w - margin;
        } else if (r - margin > qy) {
          const innerHalf = boxW + Math.sqrt((r - margin) ** 2 - qy * qy);
          skipStart = Math.max(margin + 1, Math.ceil(halfW - innerHalf));
          skipEnd = Math.min(w - margin, Math.floor(halfW + innerHalf));
        }
        if (skipStart >= skipEnd) skipStart = -1;
      }

      for (let col = 0; col < w; col++) {
        if (col === skipStart) {
          col = skipEnd - 1;
          continue;
        }
        const px = col + 0.5 - halfW;
        const qx = Math.abs(px) - boxW;
        let depth: number;
        let nx = 0;
        let ny = 0;
        if (qx > 0 && qy > 0) {
          const corner = Math.hypot(qx, qy);
          depth = r - corner;
          nx = (Math.sign(px) * qx) / corner;
          ny = (signY * qy) / corner;
        } else if (qx > qy) {
          depth = r - qx;
          nx = Math.sign(px);
        } else {
          depth = r - qy;
          ny = signY;
        }

        if (depth < 0) continue;
        const white = rimLight(depth, nx, ny, lightVec, maxRimDepth);
        const black = rimShade(depth, nx, ny, lightVec) * (1 - white);
        const cover = white + black;
        if (cover === 0) continue;
        const i = (row * w + col) * 4;
        const lum = Math.round((255 * white) / cover);
        light[i] = lum;
        light[i + 1] = lum;
        light[i + 2] = lum;
        light[i + 3] = Math.round(255 * cover);
      }
    }
  }

  return { data, dataWidth, dataHeight, light, width: w, height: h, scale: (peak * 255) / 127 };
}
