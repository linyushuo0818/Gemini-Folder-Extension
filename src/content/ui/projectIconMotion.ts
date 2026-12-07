/**
 * Adapted from Kubai Icons (duotone.js & line-motion.js) by Kubai (@kubai087), MIT License.
 * https://icons.kubai.design/ · https://github.com/kubai087/kubai-icons
 */

import type { ProjectIcon, ProjectIconStyle } from '../../shared/types';
import {
  DUOTONE_ICON_MOTIONS,
  LINE_ICON_MOTIONS,
  type DuotoneLayerMove,
  type DuotoneMotionDef,
  type LineFxSpec
} from './projectIconMotionData';

interface IconMotionController {
  hover(on: boolean): void;
  rest(): void;
}

const TAU = Math.PI * 2;
const clamp = (v: number, min = 0, max = 1) => Math.min(max, Math.max(min, v));
const round3 = (v: number) => +v.toFixed(3);
const easeOutCubic = (u: number) => 1 - Math.pow(1 - clamp(u), 3);
const easeInOutCubic = (u: number) => {
  const c = clamp(u);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
};

function makeBezier(x1: number, y1: number, x2: number, y2: number) {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sx = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sy = (t: number) => ((ay * t + by) * t + cy) * t;
  const dx = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const e = sx(t) - x;
      if (Math.abs(e) < 1e-5) break;
      const d = dx(t);
      if (Math.abs(d) < 1e-6) break;
      t -= e / d;
    }
    return sy(t);
  };
}

let reducedMotionQuery: MediaQueryList | null = null;
try {
  reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
} catch {
  reducedMotionQuery = null;
}
const isReducedMotion = () => Boolean(reducedMotionQuery?.matches);

// ---------------------------------------------------------------------------
// Duotone motion engine (Kubai duotone.js)
// ---------------------------------------------------------------------------
const DUO_DURATION = 480;
const DUO_STEP = 110;
const DUO_BACK = 360;
const DUO_EASE = makeBezier(0.34, 1.56, 0.64, 1);
const DUO_EASE_BACK = makeBezier(0.33, 1, 0.68, 1);

type DuoKey = 'x' | 'y' | 'r' | 's' | 'sx' | 'sy' | 'a' | 'w';
const DUO_REST: Record<DuoKey, number> = { x: 0, y: 0, r: 0, s: 1, sx: 1, sy: 1, a: 1, w: 1 };
const DUO_KEYS: DuoKey[] = ['x', 'y', 'r', 's', 'sx', 'sy', 'a', 'w'];

function duoRestOf(move: DuotoneLayerMove): Record<DuoKey, number> {
  return { ...DUO_REST, ...(move.rest || {}) };
}

function duoTrack(from: number, target: number | number[], q: number, ease: (t: number) => number): number {
  const pts = [from, ...(Array.isArray(target) ? target : [target])];
  const m = pts.length - 1;
  if (m === 1) return from + (pts[1] - from) * ease(q);
  const k = Math.min(m - 1e-9, Math.max(0, q * m));
  const way = (j: number) => Math.sign(pts[j + 1] - pts[j]);
  let a = Math.floor(k);
  let b = a + 1;
  const d = way(a);
  if (d) {
    while (a > 0 && way(a - 1) === d) a--;
    while (b < m && way(b) === d) b++;
  }
  const t = (k - a) / (b - a);
  return pts[a] + (pts[b] - pts[a]) * (b === m ? ease(t) : easeInOutCubic(t));
}

function duoDuration(def: DuotoneMotionDef): number {
  if (def.ms) return def.ms;
  const maxSteps = Math.max(
    1,
    ...Object.values(def.moves).map((move) =>
      Math.max(1, ...DUO_KEYS.filter((k) => Array.isArray(move[k])).map((k) => (move[k] as number[]).length))
    )
  );
  return DUO_DURATION + DUO_STEP * (maxSteps - 1);
}

function duoTransform(move: DuotoneLayerMove, cur: Record<DuoKey, number>): string {
  const [ox, oy] = move.o || [8, 8];
  const s = cur.s;
  return `translate(${round3(cur.x + ox)} ${round3(cur.y + oy)}) rotate(${round3(cur.r)}) scale(${round3(s * cur.sx)} ${round3(s * cur.sy)}) translate(${-ox} ${-oy})`;
}

function createDuotoneController(svg: SVGSVGElement, def: DuotoneMotionDef): IconMotionController {
  const layers = Object.entries(def.moves).map(([key, move]) => ({
    move,
    nodes: Array.from(svg.querySelectorAll<SVGGElement>(`[data-l="${key}"]`)),
    cur: duoRestOf(move)
  }));
  const forwardMs = duoDuration(def);
  let hovered = false;
  let frame = 0;

  const paintLayer = (layer: (typeof layers)[number]) => {
    const tf = duoTransform(layer.move, layer.cur);
    for (const node of layer.nodes) {
      node.setAttribute('transform', tf);
      if ('a' in layer.move || layer.move.rest?.a !== undefined) {
        node.setAttribute('opacity', String(round3(clamp(layer.cur.a))));
      }
      if ('w' in layer.move) {
        node.setAttribute('stroke-dasharray', `${round3(clamp(layer.cur.w))} 2`);
        node.setAttribute('stroke-opacity', layer.cur.w < 0.01 ? '0' : '1');
      }
    }
  };

  const resetAll = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    hovered = false;
    for (const layer of layers) {
      layer.cur = duoRestOf(layer.move);
      paintLayer(layer);
    }
  };

  const animateTo = (targetHover: boolean) => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!layers.length) return;
    if (isReducedMotion()) {
      resetAll();
      return;
    }
    const fromStates = layers.map((layer) => ({ ...layer.cur }));
    const duration = targetHover ? forwardMs : DUO_BACK;
    const ease = targetHover ? DUO_EASE : DUO_EASE_BACK;
    const t0 = performance.now();

    const tick = (now: number) => {
      if (isReducedMotion()) {
        resetAll();
        return;
      }
      if (!svg.isConnected) {
        frame = 0;
        return;
      }
      const q = clamp((now - t0) / duration);
      layers.forEach((layer, idx) => {
        const rest = duoRestOf(layer.move);
        const from = fromStates[idx];
        for (const k of DUO_KEYS) {
          if (k in layer.move || (layer.move.rest && k in layer.move.rest)) {
            const target = targetHover ? (k in layer.move ? layer.move[k]! : rest[k]) : rest[k];
            layer.cur[k] = duoTrack(from[k], target, q, ease);
          }
        }
        paintLayer(layer);
      });
      if (q < 1) {
        frame = requestAnimationFrame(tick);
      } else {
        frame = 0;
      }
    };
    frame = requestAnimationFrame(tick);
  };

  return {
    hover(next: boolean) {
      if (next === hovered) return;
      hovered = next;
      animateTo(next);
    },
    rest: resetAll
  };
}

// ---------------------------------------------------------------------------
// Line & Solid motion engine (Kubai line-motion.js)
// ---------------------------------------------------------------------------
function impulse(t: number, hz = 1.8, z = 0.42): number {
  if (t <= 0) return 0;
  const w = TAU * hz;
  const wd = w * Math.sqrt(1 - z * z);
  const tp = Math.atan(wd / (z * w)) / wd;
  const peak = Math.exp(-z * w * tp) * Math.sin(wd * tp);
  return (Math.exp(-z * w * t) * Math.sin(wd * t)) / peak;
}

function settle(t: number, hz = 2.2, z = 0.55): number {
  if (t <= 0) return 1;
  const w = TAU * hz;
  const wd = w * Math.sqrt(1 - z * z);
  return Math.exp(-z * w * t) * (Math.cos(wd * t) + ((z * w) / wd) * Math.sin(wd * t));
}

function scalePath(d: string, kx = 1, ky = 1, ox = 12, oy = 12): string {
  const tok = d.match(/[a-z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || [];
  const ARGS: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };
  const X = (v: number, rel: boolean) => round3(rel ? v * kx : ox + (v - ox) * kx);
  const Y = (v: number, rel: boolean) => round3(rel ? v * ky : oy + (v - oy) * ky);
  let out = '';
  let cmd = '';
  let i = 0;
  while (i < tok.length) {
    if (/[a-z]/i.test(tok[i])) {
      cmd = tok[i++];
      out += cmd;
      if (!ARGS[cmd.toLowerCase()]) continue;
    }
    const c = cmd.toLowerCase();
    const rel = cmd !== cmd.toUpperCase();
    const a = tok.slice(i, i + ARGS[c]).map(Number);
    i += ARGS[c];
    let v: number[];
    if (c === 'h') v = [X(a[0], rel)];
    else if (c === 'v') v = [Y(a[0], rel)];
    else if (c === 'a') v = [round3(Math.abs(a[0] * kx)), round3(Math.abs(a[1] * ky)), a[2], a[3], kx * ky < 0 ? 1 - a[4] : a[4], X(a[5], rel), Y(a[6], rel)];
    else v = a.map((q, j) => (j % 2 ? Y(q, rel) : X(q, rel)));
    out += (/[a-z]$/i.test(out) ? '' : ' ') + v.join(' ');
  }
  return out;
}

interface LinePose {
  x?: number;
  y?: number;
  r?: number;
  s?: number;
  sx?: number;
  sy?: number;
  gx?: number;
  gy?: number;
  a?: number;
  w?: number;
  o?: [number, number];
}

const LINE_REST = { x: 0, y: 0, r: 0, s: 1, sx: 1, sy: 1, gx: 1, gy: 1, a: 1, w: 1 };
const LINE_SEG = 150;
const LINE_HOME = 0.42;

type EffectHandler = {
  loop?: boolean;
  len: (p: LineFxSpec, n: number) => number;
  pose: (p: LineFxSpec, t: number, i: number, n: number) => LinePose;
};

const LINE_EFFECTS: Record<LineFxSpec['t'], EffectHandler> = {
  bounce: {
    len: (p, n) => 720 + (p.by ? (n - 1) * (p.stagger ?? 90) : 0),
    pose(p, t, i) {
      const u = (t - (p.by ? i * (p.stagger ?? 90) : 0)) / 1000;
      const amp = p.amp ?? 1.6;
      const lift = impulse(u - 0.07, 1.9, 0.45);
      const pre = u > 0 && u < 0.07 ? Math.sin((Math.PI * u) / 0.07) : 0;
      const land = impulse(u - 0.07, 3.8, 0.5);
      return {
        y: p.dir === 'down' ? amp * lift : -amp * Math.max(lift, -0.35),
        sy: 1 - 0.07 * pre + 0.03 * Math.max(land, -0.6),
        sx: 1 + 0.04 * pre
      };
    }
  },
  beat: {
    len: () => 760,
    pose(p, t) {
      const pulse = (c: number) => {
        const u = (t - c) / 200;
        return u > 0 && u < 1 ? Math.sin(Math.PI * u) ** 2 : 0;
      };
      const tail = impulse((t - 420) / 1000, 3, 0.5);
      const amp = p.amp ?? 0.12;
      return { s: 1 + amp * pulse(0) + amp * 0.7 * pulse(240) + 0.015 * Math.max(0, tail) };
    }
  },
  wiggle: {
    len: (p) => 1000 + (p.delay ?? 0),
    pose(p, t) {
      const u = (t - (p.delay ?? 0)) / 1000;
      if (u <= 0) return {};
      const hz = p.hz ?? 3;
      const env = Math.exp(-u * 3.6) * clamp(u / 0.05);
      return { r: (p.deg ?? 10) * env * Math.sin(TAU * hz * u) };
    }
  },
  shake: {
    len: (p) => p.ms ?? 520,
    pose(p, t) {
      const L = p.ms ?? 520;
      const u = t / L;
      const amp = typeof p.x === 'number' ? p.x : 0.7;
      return { x: amp * Math.sin(TAU * 7 * u) * Math.sin(Math.PI * clamp(u)) };
    }
  },
  rotate: {
    len: (p) => (Math.abs(p.deg ?? 360) >= 180 ? 1050 : 820),
    pose(p, t) {
      const u = t / 1000;
      const deg = p.deg ?? 360;
      const big = Math.abs(deg) >= 180;
      const L = big ? 1050 : 820;
      const out: LinePose = { r: deg * (1 - settle(u, big ? 1.25 : 1.9, big ? 0.62 : 0.5)) };
      if (p.dip) out.s = 1 - p.dip * clamp(t / 50) * clamp((L - t) / 260);
      return out;
    }
  },
  orbit: {
    len: (p) => 700 * (p.turns ?? 1),
    pose(p, t) {
      const L = 700 * (p.turns ?? 1);
      const q = TAU * (p.turns ?? 1) * easeInOutCubic(t / L);
      const R = p.R ?? 0.9;
      return { x: R * Math.sin(q), y: R * (Math.cos(q) - 1) * 0.9 };
    }
  },
  draw: {
    len: (p, n) => 380 + (n - 1) * (p.stagger ?? 150) + 40,
    pose(p, t, i) {
      const u = (t - i * (p.stagger ?? 150)) / 380;
      return { w: easeOutCubic(u) };
    }
  },
  keys: {
    len(p) {
      if (p.ms) return p.ms + LINE_HOME * 1000;
      const keys: ('x' | 'y' | 'r' | 's' | 'sx' | 'sy' | 'gx' | 'gy' | 'a')[] = ['x', 'y', 'r', 's', 'sx', 'sy', 'gx', 'gy', 'a'];
      const k = Math.max(1, ...keys.map((key) => (Array.isArray(p[key]) ? (p[key] as number[]).length : 0)));
      return 190 + (k - 1) * LINE_SEG + LINE_HOME * 1000 + (p.by ? 70 : 0);
    },
    pose(p, t, i) {
      const allKeys: ('x' | 'y' | 'r' | 's' | 'sx' | 'sy' | 'gx' | 'gy' | 'a')[] = ['x', 'y', 'r', 's', 'sx', 'sy', 'gx', 'gy', 'a'];
      const activeKeys = allKeys.filter((k) => p[k] != null);
      const maxLen = Math.max(1, ...activeKeys.map((k) => (Array.isArray(p[k]) ? (p[k] as number[]).length : 1)));
      const localT = t - (p.by ? i * (p.stagger ?? 70) : 0);
      const go = p.ms ? p.ms : 190 + (maxLen - 1) * LINE_SEG;
      const out: LinePose = {};
      for (const key of activeKeys) {
        const raw = p[key]!;
        const v = Array.isArray(raw) ? raw : [raw];
        const rest = LINE_REST[key];
        const home = key === 'a' && p.ghost ? 0 : rest;
        const pts = [home, ...v];
        const last = v[v.length - 1];
        if (localT <= 0) {
          out[key] = home;
          continue;
        }
        if (localT < go) {
          const seg = go / v.length;
          const way = (q: number) => Math.sign(pts[q + 1] - pts[q]);
          let a = Math.min(v.length - 1, Math.floor(localT / seg));
          let b = a + 1;
          const d = way(a);
          if (d) {
            while (a > 0 && way(a - 1) === d) a--;
            while (b < v.length && way(b) === d) b++;
          }
          const u = (localT - a * seg) / ((b - a) * seg);
          out[key] = pts[a] + (pts[b] - pts[a]) * (a === 0 ? easeOutCubic(u) : easeInOutCubic(u));
        } else {
          out[key] =
            key === 'a'
              ? last + (home - last) * easeOutCubic((localT - go) / (LINE_HOME * 600))
              : rest + (last - rest) * settle((localT - go) / 1000);
        }
      }
      return out;
    }
  },
  turn: {
    loop: true,
    len: (p) => p.ms ?? 1100,
    pose(p, t, i) {
      const L = p.ms ?? 1100;
      const rad = Math.PI / 180;
      const at = (p.at || [0])[i] ?? 0;
      const q = at + (p.step ?? 60) * ((t % L) / L);
      const [e0, e1] = p.edge ?? [70, 90];
      const off = Math.abs(((q + 540) % 360) - 180);
      return { gx: Math.sin(q * rad) / (Math.sin(at * rad) || 1), a: 1 - clamp((off - e0) / (e1 - e0)) };
    }
  }
};

function mergeLinePose(a: LinePose, b: LinePose): LinePose {
  return {
    x: (a.x ?? 0) + (b.x ?? 0),
    y: (a.y ?? 0) + (b.y ?? 0),
    r: (a.r ?? 0) + (b.r ?? 0),
    s: (a.s ?? 1) * (b.s ?? 1),
    sx: (a.sx ?? 1) * (b.sx ?? 1),
    sy: (a.sy ?? 1) * (b.sy ?? 1),
    gx: (a.gx ?? 1) * (b.gx ?? 1),
    gy: (a.gy ?? 1) * (b.gy ?? 1),
    a: a.a == null ? b.a : b.a == null ? a.a : a.a * b.a,
    w: a.w == null ? b.w : b.w == null ? a.w : Math.min(a.w, b.w),
    o: b.o || a.o
  };
}

function lineTransform(q: LinePose): string {
  const x = q.x ?? 0;
  const y = q.y ?? 0;
  const r = q.r ?? 0;
  const s = q.s ?? 1;
  const sx = s * (q.sx ?? 1);
  const sy = s * (q.sy ?? 1);
  if (Math.abs(x) < 1e-4 && Math.abs(y) < 1e-4 && Math.abs(r) < 1e-4 && Math.abs(sx - 1) < 1e-4 && Math.abs(sy - 1) < 1e-4) {
    return '';
  }
  const [ox, oy] = q.o || [12, 12];
  return `translate(${round3(x + ox)} ${round3(y + oy)}) rotate(${round3(r)}) scale(${round3(sx)} ${round3(sy)}) translate(${-ox} ${-oy})`;
}

function createLineController(svg: SVGSVGElement, specs: LineFxSpec[], isFill: boolean): IconMotionController {
  const find = (name: string) => Array.from(svg.querySelectorAll<SVGGElement>(`[data-l="${name}"]`));
  const resolveGroups = (spec: LineFxSpec): string[][] => {
    const raw = spec.on == null ? ['all'] : Array.isArray(spec.on) ? spec.on : [spec.on];
    if (raw.some((entry) => Array.isArray(entry))) {
      return raw.map((entry) => (Array.isArray(entry) ? entry : [entry]));
    }
    const flat = raw as string[];
    return spec.by || spec.t === 'draw' || spec.t === 'turn' ? flat.map((name) => [name]) : [flat];
  };

  const parts = specs.map((given) => {
    const spec = isFill && given.fill ? { ...given, ...given.fill } : given;
    const gs = resolveGroups(spec);
    const handler = LINE_EFFECTS[spec.t];
    return { spec, gs, handler, len: handler.len(spec, gs.length), o: spec.o };
  });

  const names = [...new Set(parts.flatMap((p) => p.gs.flat()))];
  const nodes: Record<string, SVGGElement[]> = Object.fromEntries(names.map((name) => [name, find(name)]));
  const ghost: Record<string, boolean> = Object.fromEntries(
    names.map((name) => [name, nodes[name].some((el) => el.getAttribute('opacity') === '0')])
  );
  const loops = parts.some((p) => p.handler.loop);
  const span = Math.max(0, ...parts.map((p) => p.len));
  const restPaths = new Map<SVGPathElement, string>();

  const paint = (t: number, done: boolean) => {
    const pose: Record<string, LinePose> = {};
    for (const part of parts) {
      part.gs.forEach((grp, idx) => {
        let q: LinePose = done ? {} : part.handler.pose(part.spec, t, idx, part.gs.length) || {};
        if (q.w != null && isFill) q = { a: q.w, s: 0.7 + 0.3 * q.w };
        for (const name of grp) {
          pose[name] = mergeLinePose(pose[name] || {}, { ...q, o: part.o });
        }
      });
    }

    const bend = new Map<SVGPathElement, { depth: number; gx: number; gy: number; o: [number, number] }>();
    for (const name of names) {
      const q = pose[name] || {};
      const tf = lineTransform(q);
      for (const el of nodes[name]) {
        if (tf) el.setAttribute('transform', tf);
        else el.removeAttribute('transform');

        if (q.a != null || ghost[name]) el.setAttribute('opacity', String(round3(clamp(q.a ?? 0))));
        else el.removeAttribute('opacity');

        if (q.w != null && !isFill) {
          el.setAttribute('stroke-dasharray', `${round3(clamp(q.w))} 2`);
          el.setAttribute('stroke-opacity', q.w < 0.01 ? '0' : '1');
        } else {
          el.removeAttribute('stroke-dasharray');
          el.removeAttribute('stroke-opacity');
        }

        const gx = q.gx ?? 1;
        const gy = q.gy ?? 1;
        if (Math.abs(gx - 1) > 1e-6 || Math.abs(gy - 1) > 1e-6) {
          for (const pathEl of Array.from(el.querySelectorAll<SVGPathElement>('path'))) {
            let depth = 0;
            for (let cur: Node | null = pathEl; cur && cur !== el; cur = cur.parentNode) depth++;
            const prev = bend.get(pathEl);
            if (!prev || depth < prev.depth) {
              bend.set(pathEl, { depth, gx, gy, o: q.o || [12, 12] });
            }
          }
        }
      }
    }

    for (const [pathEl, b] of bend) {
      if (!restPaths.has(pathEl)) restPaths.set(pathEl, pathEl.getAttribute('d') || '');
      const nextD = scalePath(restPaths.get(pathEl)!, b.gx, b.gy, b.o[0], b.o[1]);
      if (pathEl.getAttribute('d') !== nextD) pathEl.setAttribute('d', nextD);
    }
    for (const [pathEl, origD] of restPaths) {
      if (!bend.has(pathEl) && pathEl.getAttribute('d') !== origD) pathEl.setAttribute('d', origD);
    }
  };

  let frame = 0;
  let t0 = 0;
  let running = false;
  let hovered = false;
  let stopAt = Infinity;

  const stop = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    running = false;
    hovered = false;
    stopAt = Infinity;
    paint(0, true);
  };

  const tick = (now: number) => {
    if (isReducedMotion()) {
      stop();
      return;
    }
    if (!svg.isConnected) {
      frame = 0;
      running = false;
      return;
    }
    const elapsed = now - t0;
    if (loops) {
      if (!hovered && elapsed >= stopAt) {
        stop();
        return;
      }
      paint(elapsed, false);
    } else if (elapsed >= span) {
      stop();
      return;
    } else {
      paint(elapsed, false);
    }
    frame = requestAnimationFrame(tick);
  };

  return {
    hover(next: boolean) {
      hovered = next;
      if (!next) {
        if (loops && running) {
          const elapsed = Math.max(0, performance.now() - t0);
          const period = span || 900;
          stopAt = Math.ceil(Math.max(elapsed, 1) / period) * period;
        }
        return;
      }
      stopAt = Infinity;
      if (isReducedMotion() || !parts.length) return;
      if (running && loops) return;
      cancelAnimationFrame(frame);
      running = true;
      t0 = performance.now();
      frame = requestAnimationFrame(tick);
    },
    rest: stop
  };
}

// ---------------------------------------------------------------------------
// Delegated hover binding for sidebar rows and modal icon grid
// ---------------------------------------------------------------------------
const controllers = new WeakMap<SVGSVGElement, IconMotionController>();

function getController(svg: SVGSVGElement): IconMotionController | null {
  const cached = controllers.get(svg);
  if (cached) return cached;
  const iconId = svg.dataset.gpIconId as ProjectIcon | undefined;
  const style = svg.dataset.gpIconStyle as ProjectIconStyle | undefined;
  if (!iconId || !style) return null;

  let ctrl: IconMotionController | null = null;
  if (style === 'duotone') {
    const def = DUOTONE_ICON_MOTIONS[iconId];
    if (def) ctrl = createDuotoneController(svg, def);
  } else {
    const specs = LINE_ICON_MOTIONS[iconId];
    if (specs?.length) ctrl = createLineController(svg, specs, style === 'solid');
  }
  if (ctrl) controllers.set(svg, ctrl);
  return ctrl;
}

export function bindProjectIconMotion(
  root: HTMLElement | ShadowRoot,
  triggerSelector: string,
  isEnabled: () => boolean,
  signal: AbortSignal
) {
  const startedSvgs = new Set<SVGSVGElement>();
  let activeTrigger: HTMLElement | null = null;
  let activeSvg: SVGSVGElement | null = null;

  const resetAll = () => {
    startedSvgs.forEach((svg) => controllers.get(svg)?.rest());
    startedSvgs.clear();
    activeTrigger = null;
    activeSvg = null;
  };

  const pruneDisconnected = () => {
    for (const svg of startedSvgs) {
      if (!svg.isConnected) {
        controllers.get(svg)?.rest();
        startedSvgs.delete(svg);
      }
    }
  };

  const leaveActive = () => {
    if (activeSvg) {
      controllers.get(activeSvg)?.hover(false);
    }
    activeTrigger = null;
    activeSvg = null;
  };

  root.addEventListener(
    'pointerover',
    (event) => {
      const pointer = event as PointerEvent;
      if (pointer.pointerType !== 'mouse') return;
      const target = pointer.target as Element | null;
      const trigger = target?.closest<HTMLElement>(triggerSelector) || null;
      if (trigger === activeTrigger) return;
      leaveActive();
      pruneDisconnected();
      if (!trigger || !isEnabled() || isReducedMotion()) return;
      const svg = trigger.querySelector<SVGSVGElement>('svg[data-gp-icon-id]');
      if (!svg) return;
      activeTrigger = trigger;
      activeSvg = svg;
      const ctrl = getController(svg);
      if (ctrl) {
        startedSvgs.add(svg);
        ctrl.hover(true);
      }
    },
    { signal }
  );

  root.addEventListener(
    'pointerout',
    (event) => {
      if (!activeTrigger) return;
      const pointer = event as PointerEvent;
      const related = pointer.relatedTarget as Node | null;
      if (related && activeTrigger.contains(related)) return;
      leaveActive();
    },
    { signal }
  );

  signal.addEventListener('abort', resetAll);

  return { resetAll };
}
