// Adapted from bilalgursen/liquid-glass (`glass-surface.tsx` & `glass-adapt.ts`, commit 64e81488d06060c6e5d3a4625a25d8fcf31afc0b, MIT),
// which ports `frosted` / `clear` material parameters and luminance adaptation from unzoid/liquid-glass (918891d, MIT).
// Converted to framework-free TypeScript for MV3 Shadow DOM surfaces.

import { clamp, lerp, type GlassFace, type GlassLens, type Rgb } from './engine';

export type GlassSurface = 'liquid' | 'frosted' | 'hybrid';

export type GlassLook = {
  amount?: number;
  color?: string;
  adaptive?: boolean;
  /** Optional explicit frost radius override (CSS px) for crisp bezel refraction while keeping legibility. */
  frost?: number;
  /** Optional chromatic split override on the frosted/hybrid face bezel. */
  split?: number;
  /** Optional bezel width multiplier or CSS px cap. */
  bezel?: number;
  /** Optional pull strength override at the bezel edge. */
  pull?: number;
};

export const FROSTED = {
  frost: 10,
  light: { gamma: 1.4, lift: 128 / 255, gain: 0.55, curve: 0.06, saturation: 1.2, shine: 0.198, sheen: 0.099, hairline: 0.38, hairlineCap: 0.3 },
  dark: { gamma: 0.8, lift: 30 / 255, gain: 0.83, curve: 0.405, saturation: 1.3, shine: 0.275, sheen: 0.0825, hairline: 0.46, hairlineCap: 0 },
  shadow: {
    control: { y: 7, sigma: 2.2, alpha: 0.012 },
    panel: { y: 8, sigma: 12, alpha: 0.06 },
    floating: { y: 8, sigma: 24, alpha: 0.12 },
    floatingDark: { y: 8, sigma: 24, alpha: 0.18 }
  }
};

export const CLEAR = {
  bezel: 0.36,
  pull: 1.3,
  split: 0.22,
  light: { shine: 0.165, sheen: 0.099, hairline: 0.34, hairlineCap: 0.3 },
  dark: { shine: 0.22, sheen: 0.0825, hairline: 0.34, hairlineCap: 0 }
};

export const HYBRID = {
  follow: 1,
  shine: 1.5,
  dark: { gain: 0.62, curve: 0.34 }
};

export function labelsOn(color: Rgb, alpha: number): 'light' | 'dark' | null {
  if (alpha < 0.45) return null;
  const luma = 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
  return luma < 0.52 ? 'light' : luma > 0.78 ? 'dark' : null;
}

export function frameOf(dark: boolean, body = 1): NonNullable<GlassLens['frame']> {
  const { shine, sheen, hairline, hairlineCap } = dark ? FROSTED.dark : FROSTED.light;
  return { shine, sheen, hairline, hairlineCap, body };
}

export function faceOf(
  surface: Exclude<GlassSurface, 'liquid'> | 'clear',
  width: number,
  height: number,
  dark: boolean,
  floating = false,
  amount = 0.5,
  look?: GlassLook
): GlassFace {
  const tone = dark ? FROSTED.dark : FROSTED.light;
  const shorter = Math.max(1, Math.min(width, height));
  const panel = clamp((shorter - 64) / 96);
  const { control, panel: wide, floating: high, floatingDark } = FROSTED.shadow;
  const hybrid = surface === 'hybrid';
  const bare = surface === 'clear';
  const more = surface === 'frosted' ? clamp(amount) - 0.5 : 0;
  const range = 1 - (dark ? 0.3 : 0.5) * more;
  const made = !more
    ? tone
    : {
        ...tone,
        lift: dark ? tone.lift : clamp(tone.lift * (1 + 0.5 * more)),
        gain: tone.gain * range,
        curve: tone.curve * range,
        saturation: tone.saturation * (1 - 0.4 * more)
      };

  const baseFrost = look?.frost !== undefined
    ? Math.max(0, look.frost)
    : bare
      ? 0
      : more
        ? FROSTED.frost * (1 + 0.8 * more)
        : undefined;

  return {
    ...made,
    ...(baseFrost !== undefined ? { frost: baseFrost } : undefined),
    ...(bare ? { lift: 0, gain: 1, curve: 0, saturation: 1, split: CLEAR.split } : undefined),
    ...(look?.split !== undefined ? { split: look.split } : undefined),
    ...(hybrid && dark ? HYBRID.dark : undefined),
    shine: tone.shine * (hybrid ? HYBRID.shine : 1),
    ...(bare ? (dark ? CLEAR.dark : CLEAR.light) : undefined),
    dark,
    follow: hybrid && !dark ? HYBRID.follow : undefined,
    ...(hybrid && dark ? { kitLight: 0.6, hairline: 0 } : undefined),
    bezel: look?.bezel ?? Math.min(20, shorter * (bare ? CLEAR.bezel : 0.25)),
    pull: look?.pull ?? Math.min(bare ? CLEAR.pull : 1, 120 / shorter),
    shadow: floating
      ? dark
        ? floatingDark
        : high
      : {
          y: lerp(control.y, wide.y, panel),
          sigma: lerp(control.sigma, wide.sigma, panel),
          alpha: lerp(control.alpha, wide.alpha, panel)
        }
  };
}

// ── Luminance & detail adaptation (glass-adapt.ts) ──────────────────────────

export type GlassLevels = { luma: number; contrast: number; bright: number; detail: number };

const SETTLE = { frosted: 0.29, clear: 0.55, hold: 0.35, fade: 0.5 };
const CLEAR_ADAPT = { dim: 0.35, busy: 0.25, frost: 3 };
const SHADOW_ADAPT = { text: 1.5, light: 0.5 };
const STEP = { reading: 0.03, dim: 0.06, frost: 1 };
const GRID = 16;
const READ = 384;

const smoothAdapt = (from: number, to: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};
const busyOf = (levels: GlassLevels) => smoothAdapt(0.1, 0.4, levels.detail);

let reader: CanvasRenderingContext2D | null | undefined;

export function readLevels(
  picture: HTMLCanvasElement,
  box: { x: number; y: number; w: number; h: number },
  scale: number,
  fill: string
): GlassLevels | null {
  if (reader === undefined) {
    const c = document.createElement('canvas');
    reader = typeof c.getContext === 'function' ? c.getContext('2d', { willReadFrequently: true }) : null;
  }
  const w = Math.max(2, Math.min(READ, Math.round(box.w / scale)));
  const h = Math.max(2, Math.min(READ, Math.round(box.h / scale)));
  if (!reader) return null;
  if (reader.canvas.width < w || reader.canvas.height < h) {
    reader.canvas.width = Math.max(reader.canvas.width, w);
    reader.canvas.height = Math.max(reader.canvas.height, h);
  }
  reader.fillStyle = fill;
  reader.fillRect(0, 0, w, h);
  reader.drawImage(picture, box.x, box.y, box.w, box.h, 0, 0, w, h);
  let data: Uint8ClampedArray;
  try {
    data = reader.getImageData(0, 0, w, h).data;
  } catch {
    reader = undefined;
    return null;
  }
  const at = (x: number, y: number) => {
    const i = (Math.min(h - 1, y) * w + Math.min(w - 1, x)) * 4;
    return (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
  };
  let sum = 0;
  let squares = 0;
  let bright = 0;
  let detail = 0;
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      const a = Math.abs(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1;
      const b = Math.abs(Math.sin(x * 39.3468 + y * 11.135) * 43758.5453) % 1;
      const px = Math.floor(((x + a) / GRID) * w);
      const py = Math.floor(((y + b) / GRID) * h);
      const l = at(px, py);
      detail += Math.abs((at(px + 1, py) + at(px + 2, py)) / 2 - l) + Math.abs((at(px, py + 1) + at(px, py + 2)) / 2 - l);
      sum += l;
      squares += l * l;
      bright += l >= 0.6 ? 1 : 0;
    }
  }
  const n = GRID * GRID;
  const coarse = Math.min(2, Math.max(1, 1 / scale));
  const luma = sum / n;
  return {
    luma,
    contrast: Math.min(1, 2 * Math.sqrt(Math.max(0, squares / n - luma * luma))),
    bright: bright / n,
    detail: Math.min(1, (2 * detail * coarse) / n)
  };
}

export function clearAdaptReader(): void {
  if (reader) {
    reader.canvas.width = 0;
    reader.canvas.height = 0;
  }
}

const clearLook = (levels: GlassLevels) => {
  const busy = busyOf(levels);
  const dim = CLEAR_ADAPT.dim * smoothAdapt(0.3, 0.75, Math.max(levels.luma, 2 * levels.bright)) + CLEAR_ADAPT.busy * busy * smoothAdapt(0.03, 0.2, levels.bright);
  return { dim, frost: CLEAR_ADAPT.frost * busy };
};

const toneOver = (levels: GlassLevels, was: 'light' | 'dark') =>
  was === 'light'
    ? (levels.luma < 0.6 || levels.contrast > 0.32 ? 'dark' : 'light')
    : (levels.luma > 0.7 && levels.contrast < 0.22 ? 'light' : 'dark');

export function createAdapting(clear: boolean, dark: boolean) {
  let target: GlassLevels | null = null;
  let shown: GlassLevels | null = null;
  let tone: 'light' | 'dark' = dark ? 'dark' : 'light';
  let labels = dark ? 1 : 0;
  let calling = 0;
  const matters = (next: GlassLevels) => {
    if (!target) return true;
    if (!clear) return (Object.keys(next) as (keyof GlassLevels)[]).some((key) => Math.abs(next[key] - target![key]) > STEP.reading);
    const [now, then] = [clearLook(target), clearLook(next)];
    return toneOver(next, tone) !== toneOver(target, tone) || Math.abs(then.dim - now.dim) >= STEP.dim || Math.abs(then.frost - now.frost) >= STEP.frost;
  };
  return {
    read: (levels: GlassLevels) => {
      if (!matters(levels)) return false;
      target = levels;
      return true;
    },
    step: (dt: number, still: boolean) => {
      if (!target) return false;
      const first = !shown;
      let moving = false;
      if (!shown || still) shown = target;
      else if (shown !== target) {
        const k = 1 - Math.exp(-Math.min(dt, 0.1) / (clear ? SETTLE.clear : SETTLE.frosted));
        const next = { ...shown };
        for (const key of Object.keys(next) as (keyof GlassLevels)[]) next[key] += (target[key] - next[key]) * k;
        moving = (Object.keys(next) as (keyof GlassLevels)[]).some((key) => Math.abs(next[key] - target![key]) > 0.004);
        shown = moving ? next : target;
      }
      if (clear) {
        const wanted = toneOver(target, tone);
        calling = wanted === tone ? 0 : calling + dt;
        if (wanted !== tone && (first || still || calling >= SETTLE.hold)) {
          tone = wanted;
          calling = 0;
        }
        const to = tone === 'dark' ? 1 : 0;
        labels = first || still ? to : labels < to ? Math.min(to, labels + dt / SETTLE.fade) : Math.max(to, labels - dt / SETTLE.fade);
        moving ||= labels !== to || calling > 0;
      }
      return moving;
    },
    tone: () => (clear && target ? tone : null),
    apply: (face: GlassFace, called: 'light' | 'dark' | null = null) => {
      if (!shown) return;
      const busy = busyOf(shown);
      if (clear) {
        const look = clearLook(shown);
        face.frost = Math.max(face.frost ?? 0, Math.round(look.frost / 1.5) * 1.5);
        const light = called ? (called === 'light' ? 1 : 0) : labels;
        face.dim = look.dim * light * light * (3 - 2 * light);
        return;
      }
      const veil = Math.round(busy * 12) / 64;
      face.lift = face.lift * (1 - veil) + ((called ? called === 'light' : dark) ? 0 : veil);
      face.gain *= 1 - veil;
      face.curve *= 1 - veil;
      face.saturation *= 1 - veil;
      const flat = shown.luma * (1 - busy) * (1 - smoothAdapt(0.1, 0.4, shown.contrast));
      face.shadow = {
        ...face.shadow,
        alpha: Math.min(1, face.shadow.alpha * (1 + SHADOW_ADAPT.text * busy) * (1 - SHADOW_ADAPT.light * smoothAdapt(0.6, 0.95, flat)))
      };
    }
  };
}
