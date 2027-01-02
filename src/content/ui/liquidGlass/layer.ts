// Imperative Shadow DOM GlassLayer controller adapted from bilalgursen/liquid-glass
// (`glass-layer.tsx`, commit 64e81488d06060c6e5d3a4625a25d8fcf31afc0b, MIT).
// Framework-free TypeScript for MV3 content scripts.

import { drawAround, drawDom, isSame, noting, type Seen } from './domSnapshot';
import {
  DESIGN_HEIGHT,
  PULL,
  SPRINGS,
  clamp,
  cohesionSoftness,
  getGlassEngine,
  lerp,
  mixRgb,
  rgbCss,
  stepSpring,
  surfaceColorOf,
  type GlassLens,
  type GlassPart,
  type GlassView,
  type Rgb,
  type Spring
} from './engine';
import {
  FROSTED,
  createAdapting,
  faceOf,
  frameOf,
  labelsOn,
  readLevels,
  type GlassLook,
  type GlassSurface
} from './surface';

export type GlassMaterial = 'clear' | 'tinted';

export type GlassOptics = {
  tintColor?: string;
  borderColor?: string;
  borderAlpha?: number;
  borderWidth?: number;
  outlineColor?: string;
  outlineAlpha?: number;
  outlineWidth?: number;
  frostMix?: number;
  frostEdge?: number;
  saturation?: number;
  clearBlur?: number;
  clearBlurEdge?: number;
  refraction?: number;
  bendMode?: 'edge' | 'radial' | 'bezel';
  bendDepth?: number;
  bendCurve?: number;
  dispersion?: number;
  magnify?: number;
  zoom?: number;
  frame?: boolean;
  rimShine?: number;
  light?: number;
  rim?: number;
  rimWidth?: number;
  bevel?: number;
  fresnel?: number;
  inner?: number;
  reflection?: number;
  caustic?: number;
  mirror?: number;
  pointerLight?: boolean;
  cursorLight?: boolean;
  shadow?: number;
  shadowSoftness?: number;
  shadowOffset?: number;
  shadowFlush?: boolean;
  dark?: {
    tint?: number;
    tintColor?: string;
    borderColor?: string;
    borderAlpha?: number;
    outlineColor?: string;
    outlineAlpha?: number;
  };
};

export type GlassLayerOptions = {
  surface?: GlassSurface | 'clear';
  darkSurface?: GlassSurface;
  look?: GlassLook;
  floating?: boolean;
  material?: GlassMaterial;
  tint?: number;
  blur?: number;
  /** Element whose painted subtree is refracted by this lens (defaults to document.body). */
  backdropRoot?: HTMLElement | (() => HTMLElement | null);
  /** Extra elements excluded from backdrop & rim reflection snapshots. */
  skip?: (element: Element) => boolean;
  /** Explicit light/dark mode override synchronized with Gemini's resolved theme. */
  theme?: 'light' | 'dark';
  live?: boolean;
  swell?: boolean;
  pull?: boolean;
  button?: boolean;
  flash?: number;
  choices?: boolean;
  restHeight?: number;
  optics?: GlassOptics;
  /** Optional gooey blob merged with the main body (used for liquid bubble detach/re-merge transitions). */
  blob?: GlassLens['blob'];
  /** Precompile the expensive blob shader variant upfront (only needed when blob morphing will be animated). */
  prepareBlob?: boolean;
  /** Skip periodic 120ms backdrop aging when backdropRoot is a self-contained surface refreshed via scroll or repaint(). */
  backdropStatic?: boolean;
  /** Optional horizontal shift of the main body in CSS px. */
  bodyX?: number;
};

export type GlassLayerHandle = {
  readonly active: boolean;
  update: (patch: Partial<GlassLayerOptions>) => void;
  measure: () => void;
  repaint: () => void;
  destroy: () => void;
};

export const SHADOW_GLASS_CSS = `
[data-glass-host] { position: relative; isolation: isolate; }
[data-glass-host][data-glass-ready] {
  overflow: visible !important;
  background: transparent !important;
  border-color: transparent !important;
  box-shadow: none !important;
  -webkit-backdrop-filter: none !important;
  backdrop-filter: none !important;
}
[data-glass-host][data-glass-ready][data-gp-press][data-gp-pressing] {
  transform: none;
}
`;

const PRESS_SCALE = 1.08;
const HOVER_SCALE = 1.04;
const HOVER_GROW = 0.08;
const MAX_GROW_PX = 6;
const READ_EVERY = 200;

const followed = new WeakSet<Element>();

/** Tracks CSS-driven layout transitions (e.g. search bar flex-grow) on the engine's frame. */
export function followGlass(root: Element): void {
  const engine = getGlassEngine();
  if (!engine || followed.has(root)) return;
  followed.add(root);
  const placed = new Map<Element, string>();
  let still = 0;
  engine.drive((dt) => {
    let moved = false;
    const hosts = root.querySelectorAll('[data-glass-host]');
    for (const el of root.matches('[data-glass-host]') ? [root, ...hosts] : hosts) {
      const box = el.getBoundingClientRect();
      const at = `${box.left.toFixed(2)}|${box.top.toFixed(2)}|${box.width.toFixed(2)}|${box.height.toFixed(2)}`;
      if (at === placed.get(el)) continue;
      placed.set(el, at);
      el.dispatchEvent(new Event('glass-measure'));
      moved = true;
    }
    still = moved ? 0 : still + dt;
    if (still < 0.32 && root.isConnected) return true;
    followed.delete(root);
    return false;
  });
}

const NOOP_HANDLE: GlassLayerHandle = {
  active: false,
  update: () => {},
  measure: () => {},
  repaint: () => {},
  destroy: () => {}
};

/** 判定全局捕获滚动事件是否可能影响当前玻璃控件的局部背景，避免无关滚动触发同步回流。 */
export function isScrollRelevantToBackdrop(
  scrollTarget: Element | null,
  backdropRoot: Element | null,
  host: Element
): boolean {
  if (!scrollTarget) return true;
  if (scrollTarget.contains(host)) return true;
  if (
    backdropRoot &&
    backdropRoot !== document.body &&
    backdropRoot !== document.documentElement
  ) {
    return backdropRoot.contains(scrollTarget) || scrollTarget.contains(backdropRoot);
  }
  return true;
}

/** 判定静态局部背景是否需要因时间老化而重新抓取 DOM 快照。 */
export function shouldAgeBackdropSnapshot(
  elapsedMs: number,
  live: boolean,
  backdropStatic: boolean
): boolean {
  if (live) return elapsedMs > 12;
  if (backdropStatic) return false;
  return elapsedMs > 120;
}

export function mountGlassLayer(host: HTMLElement, initialOptions: GlassLayerOptions): GlassLayerHandle {
  const engine = getGlassEngine();
  if (!engine) return NOOP_HANDLE;

  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.dataset.glassCanvas = '';
  canvas.style.position = 'absolute';
  canvas.style.zIndex = '-1';
  canvas.style.maxWidth = 'none';
  canvas.style.pointerEvents = 'none';
  canvas.style.width = '0';
  canvas.style.height = '0';

  const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  if (!ctx) return NOOP_HANDLE;

  host.dataset.glassHost = '';
  host.insertBefore(canvas, host.firstChild);

  let opts: GlassLayerOptions = { ...initialOptions };
  const clear = (opts.material ?? 'clear') === 'clear';

  let w = 0;
  let h = 0;
  let corner: number | null = null;
  let corners: [number, number, number, number] | null = null;
  let surface: Rgb = [1, 1, 1];
  let color: [Rgb, Rgb] = [[1, 1, 1], [1, 1, 1]];
  let border: [Rgb, Rgb] | null = null;
  let borderAlpha = 1;
  let outline: { color: Rgb; alpha: number } | null = null;
  let darkGlass = opts.theme === 'dark';
  let dyed: { color: Rgb; alpha: number } | undefined;
  let pressed = false;
  let hovered = false;
  let ready = false;
  let destroyed = false;

  const page = {
    canvas: document.createElement('canvas'),
    ctx: null as CanvasRenderingContext2D | null,
    key: '',
    at: 0,
    stale: true,
    fill: '',
    notes: [] as unknown[],
    taken: 0,
    others: 0,
    changes: 0,
    size: '',
    lx: 0,
    ly: 0,
    sx: 0,
    sy: 0,
    pinned: [] as Element[],
    painted: [] as Element[],
    pins: [] as { left: number; top: number; right: number; bottom: number }[],
    rigid: false,
    read: '',
    scrolled: false,
    near: undefined as Element[] | undefined
  };

  const press: Spring = { x: 0, v: 0 };
  const growX: Spring = { x: 0, v: 0 };
  const growY: Spring = { x: 0, v: 0 };
  const scale: Spring = { x: 1, v: 0 };
  let unstretched = '';
  let unstretchedAt = '';

  let adapting: ReturnType<typeof createAdapting> | null = null;
  let adaptingAs = '';
  let readAt = 0;
  let readLater = 0;
  let levels: ReturnType<typeof readLevels> = null;
  let levelsOf = '';
  let answered = false;

  const maxScale = () => 1 + (2 * MAX_GROW_PX) / Math.max(w, 1);

  const resolveBackdropRoot = (): Element => {
    const custom = typeof opts.backdropRoot === 'function' ? opts.backdropRoot() : opts.backdropRoot;
    return custom ?? document.body;
  };

  const shouldSkip = (el: Element): boolean =>
    el === host ||
    el.hasAttribute('data-glass-skip') ||
    Boolean(view.near?.includes(el)) ||
    Boolean(opts.skip?.(el));

  const setTone = () => {
    const called = dyed && labelsOn(dyed.color, dyed.alpha);
    const tone = called ? (called === 'light' ? 'dark' : 'light') : (adapting?.tone() ?? (darkGlass ? 'dark' : 'light'));
    if (host.dataset.glassTone !== tone) host.dataset.glassTone = tone;
  };

  const readPage = (at: { x: number; y: number; a: number; d: number }) => {
    window.clearTimeout(readLater);
    const now = performance.now();
    const wait = readAt + READ_EVERY - now;
    if (wait > 0) {
      readLater = window.setTimeout(() => readPage(at), wait);
      return;
    }
    readAt = now;
    const of = `${page.changes}|${at.x}|${at.y}|${w}|${h}|${at.a}|${at.d}|${page.fill}`;
    if (adapting && of !== levelsOf) {
      levelsOf = of;
      levels = readLevels(page.canvas, { x: at.x, y: at.y, w: w * at.a, h: h * at.d }, at.a, page.fill);
    }
    if (!levels || !adapting?.read(levels)) return;
    answered = true;
    view.dirty = true;
    engine.wake();
  };

  const isSwellEnabled = () => opts.swell !== false;

  const view: GlassView = {
    canvas,
    ctx,
    dirty: true,
    visible: true,
    button: opts.button ?? isSwellEnabled(),
    flash: opts.flash ?? 0,
    choices: opts.choices,
    pull: Boolean(opts.pull && isSwellEnabled()),
    grow: 1,
    step: (dt, still) => {
      const answering = Boolean(adapting?.step(dt, still));
      if (adapting && (answering || answered)) {
        setTone();
        view.dirty = true;
      }
      answered = answering;
      if (still || !isSwellEnabled()) {
        const had = press.x !== 0 || growX.x !== 0 || growY.x !== 0 || scale.x !== 1;
        press.x = growX.x = growY.x = press.v = growX.v = growY.v = 0;
        scale.x = 1;
        scale.v = 0;
        view.grow = 1;
        if (had) view.dirty = true;
        return answering || Boolean(clear && opts.live && view.visible);
      }
      const hov = hovered ? 1 : 0;
      const down = pressed || view.held === true;
      const target = down ? Math.min(PRESS_SCALE, maxScale()) : hov ? Math.min(HOVER_SCALE, maxScale()) : 1;
      const a = stepSpring(press, down ? 1 : 0, SPRINGS.press, dt);
      const b = stepSpring(growX, hov, SPRINGS.hoverX, dt);
      const c = stepSpring(growY, hov, SPRINGS.hoverY, dt);
      const d = stepSpring(scale, target, SPRINGS.press, dt);
      view.grow = scale.x;
      return a || b || c || d || answering || Boolean(clear && opts.live && view.visible);
    },
    lens: (refresh) => {
      if (refresh) {
        w = host.offsetWidth;
        h = host.offsetHeight;
        const style = getComputedStyle(host);
        const pxOf = (rounding: string) =>
          rounding.endsWith('%') ? (Math.min(w, h) * parseFloat(rounding)) / 100 : parseFloat(rounding) || 0;
        const px = pxOf(style.borderTopLeftRadius);
        corner = px >= Math.min(w, h) / 2 - 0.5 ? null : px;
        const four: [number, number, number, number] = [
          px,
          pxOf(style.borderTopRightRadius),
          pxOf(style.borderBottomRightRadius),
          pxOf(style.borderBottomLeftRadius)
        ];
        corners = corner !== null && four.some((r) => Math.abs(r - px) > 0.01) ? four : null;

        const explicitDark = opts.theme ? opts.theme === 'dark' : null;
        // 中性基底色优先采用显式主题，避免误取宿主局部暖色背景导致玻璃发黄。
        const surfaceCss = explicitDark !== null
          ? (explicitDark ? '#131314' : '#ffffff')
          : surfaceColorOf(host.parentElement);
        const s = engine.resolveColor(surfaceCss);
        surface = [s[0], s[1], s[2]];

        const o = opts.optics;
        const luminance = 0.2126 * surface[0] + 0.7152 * surface[1] + 0.0722 * surface[2];
        darkGlass = explicitDark ?? luminance <= 0.5;
        const customTint = (darkGlass ? o?.dark?.tintColor : undefined) || o?.tintColor || '';
        const t = customTint ? engine.resolveColor(customTint) : null;
        const tc: Rgb = t ? [t[0], t[1], t[2]] : (darkGlass ? [32 / 255, 33 / 255, 36 / 255] : [1, 1, 1]);
        color = [tc, tc];

        const dye = opts.look?.color ?? '';
        const c = dye ? engine.resolveColor(dye) : null;
        dyed = c ? { color: [c[0], c[1], c[2]], alpha: c[3] } : undefined;

        const kind = opts.surface && opts.surface !== 'liquid' ? opts.surface : null;
        const adaptive = Boolean(opts.look?.adaptive && (kind === 'frosted' || kind === 'clear' || kind === 'hybrid'));
        const as = adaptive && kind ? `${kind}:${darkGlass}` : '';
        if (as !== adaptingAs) {
          adaptingAs = as;
          adapting = as ? createAdapting(kind === 'clear', darkGlass) : null;
          if (as) page.stale = true;
          readAt = 0;
        }
        setTone();

        const line = darkGlass ? { ...o, ...o?.dark } : o;
        const bc = line?.borderColor && (line.borderAlpha ?? 0) > 0 ? engine.resolveColor(line.borderColor) : null;
        border = bc ? [[bc[0], bc[1], bc[2]], [bc[0], bc[1], bc[2]]] : null;
        borderAlpha = bc ? clamp((line?.borderAlpha ?? 0) * bc[3]) : 1;
        const oc = (line?.outlineAlpha ?? 0) > 0 ? engine.resolveColor(line?.outlineColor || '#000000') : null;
        outline = oc ? { color: [oc[0], oc[1], oc[2]], alpha: clamp((line?.outlineAlpha ?? 0) * oc[3]) } : null;
      }

      if (w < 2 || h < 2) return null;

      const p = clamp(press.x, -0.12, 1.15);
      const s = Math.max(0.5, scale.x);
      const k = lerp(1, Math.min(PRESS_SCALE, maxScale()), p) / s;
      const grow = (h * HOVER_GROW) / s;
      const sh = Math.max(1, opts.restHeight ?? h);
      const hy = (h / 2) * k + grow * growY.x;
      const reach = (w / 2) * k + grow * growX.x;

      const px = view.pulled?.sx ?? 1;
      const py = view.pulled?.sy ?? 1;
      const most = px === 1 && py === 1 ? 0 : Math.max(w, h) <= PULL.smallUntil ? PULL.smallStretchMax : PULL.stretchMax;
      const melt = view.button ? Math.ceil(cohesionSoftness(h) / 4) + 3 : 0;

      const o = opts.optics;
      const cast = (o?.shadow ?? 1) > 0;
      const swell = isSwellEnabled();
      const softly = (swell ? 34 : 34 * 0.6) * Math.max(0.05, o?.shadowSoftness ?? 1) * 1.5;
      const below = ((swell ? 22 : 22 * 0.5) * Math.max(0, o?.shadowOffset ?? 1) * 1.6 + softly) / DESIGN_HEIGHT;
      const beside = cast && (o?.shadowSoftness ?? 1) > 1 ? Math.ceil((sh * softly) / DESIGN_HEIGHT) + 8 : 0;

      const bevelWidth = o?.bendMode !== 'bezel'
        ? 0
        : o.bendDepth === undefined
          ? Math.min(0.3 * Math.min(w, h), 36)
          : (clamp(o.bendDepth) * Math.min(w, h)) / 2;
      const bezel = bevelWidth > 0
        ? {
            depth: bevelWidth,
            bend: (o?.refraction ?? 2) * 0.5 * bevelWidth,
            zoom: o?.zoom,
            split: 0.2 * Math.max(0, o?.dispersion ?? 0.6),
            shine: o?.rimShine
          }
        : undefined;
      const outward = bezel && bezel.bend < 0 ? Math.ceil(-bezel.bend) + 2 : 0;

      const surfaced = opts.surface && opts.surface !== 'liquid' ? opts.surface : null;
      const kind = darkGlass ? (opts.darkSurface ?? surfaced) : surfaced;
      const face = kind && kind !== 'liquid'
        ? faceOf(kind, w, sh, darkGlass, Boolean(opts.floating), opts.look?.amount ?? 0.5, opts.look)
        : undefined;
      if (face) {
        face.squircle = true;
        face.tint = dyed;
        adapting?.apply(face, dyed && labelsOn(dyed.color, dyed.alpha));
      }
      const faceRoom = face ? Math.ceil(2.5 * Math.max(FROSTED.frost, face.frost ?? 0, face.shadow.sigma)) + 2 : 0;
      const frame = !face && o?.frame ? frameOf(darkGlass) : undefined;
      const frameRoom = frame ? 26 : 0;

      const besideFor = (stretch: number) =>
        Math.max(8, faceRoom, frameRoom, Math.ceil(reach * (1 + stretch) - w / 2 + 2), melt, beside, outward);
      const aboveFor = (stretch: number) =>
        Math.max(10, faceRoom, frameRoom, Math.ceil(hy * (1 + stretch) - h / 2 + 2), melt, Math.ceil(beside / 3), outward);
      const padX = besideFor(most);
      const padTop = aboveFor(most);
      const padBottom = Math.max(
        face ? faceRoom + face.shadow.y : !cast ? padTop : Math.round(sh * Math.max(0.8, below + 0.08) + 4) + (beside ? 8 : 0),
        outward
      );
      const pullRoom = most ? { x: padX - besideFor(0), top: padTop - aboveFor(0) } : undefined;

      const origin = `${padX + w / 2}px ${padTop + h / 2}px`;
      const undo = px === 1 && py === 1 ? '' : `${(1 / px).toFixed(6)} ${(1 / py).toFixed(6)}`;
      if (undo !== unstretched || (undo && origin !== unstretchedAt)) {
        canvas.style.transformOrigin = unstretchedAt = origin;
        canvas.style.scale = unstretched = undo;
      }

      const rect = host.getBoundingClientRect();
      const pc = clamp(press.x);
      const unit = sh / DESIGN_HEIGHT;
      const bevel = lerp(DESIGN_HEIGHT * 0.42, 62, pc);
      const radius = corner === null ? 999 : corner * (hy / (h / 2));
      const each = corners ? (corners.map((r) => r * (hy / (h / 2))) as [number, number, number, number]) : undefined;

      const baseTint = opts.tint ?? 0.6;
      const baseBlur = opts.blur ?? 0;
      const own = clamp(darkGlass ? (o?.dark?.tint ?? baseTint) : baseTint);
      if (face?.kitLight !== undefined) face.kitLight = own;
      const strength = Math.max(clamp(o?.light ?? 1, 0, 3), 1e-4);
      const seen: Seen | undefined = refresh ? new Map() : undefined;

      return {
        left: -padX - host.clientLeft,
        top: -padTop - host.clientTop,
        width: w + 2 * padX,
        height: h + padTop + padBottom,
        room: pullRoom,
        unit,
        cx: padX + w / 2,
        cy: padTop + h / 2,
        hx: ((w / 2) * k + grow * growX.x) * px,
        hy: hy * py,
        radius,
        corners: each,
        bodyX: opts.bodyX ?? 0,
        blob: opts.blob,
        bevel: (corner === null ? bevel : Math.min(bevel, (radius / unit) * 1.2)) * Math.max(0.05, o?.bevel ?? 1),
        band: corner === null ? undefined : bevel * 0.35 * Math.max(0.05, o?.bendDepth ?? 1),
        face,
        frame,
        shadow: (0.12 * lerp(0.55, 1, pc) * Math.max(0, o?.shadow ?? 1)) / strength,
        shadowSoftness: 34 * lerp(0.6, 1, pc) * Math.max(0.05, o?.shadowSoftness ?? 1),
        shadowOffset: 22 * lerp(0.5, 1, pc) * Math.max(0, o?.shadowOffset ?? 1),
        shadowFlush: o?.shadowFlush,
        strength,
        tune: o && {
          rim: o.rim,
          rimWidth: o.rimWidth,
          fresnel: o.fresnel,
          inner: o.inner,
          reflection: o.reflection,
          caustic: o.caustic,
          mirror: o.mirror,
          bendCurve: o.bendCurve,
          bendDepth: o.bendDepth,
          saturation: o.saturation,
          frostEdge: o.frostEdge
        },
        color: mixRgb(color[0], color[1], 1),
        border: border ? mixRgb(border[0], border[1], 1) : undefined,
        borderAlpha: clear ? borderAlpha : undefined,
        borderWidth: clear ? o?.borderWidth : undefined,
        outline: clear && outline ? { ...outline, width: Math.max(0, o?.outlineWidth ?? 1) } : undefined,
        surface,
        edgeClear: 0.2,
        cursorLight: o?.cursorLight ?? true,
        pointerLight: o?.pointerLight ?? true,
        reflection: !clear
          ? undefined
          : {
              height: sh,
              live: opts.live,
              paint: (around, reachPx) => {
                const r = host.getBoundingClientRect();
                const box = {
                  left: r.left + (r.width - w) / 2 - padX,
                  top: r.top + (r.height - h) / 2 - padTop,
                  width: w + 2 * padX,
                  height: h + padTop + padBottom
                };
                drawAround(around, resolveBackdropRoot(), box, reachPx, {
                  skip: shouldSkip,
                  onStale: dirty,
                  seen
                });
              }
            },
        refraction: clear
          ? {
              front: false,
              paint: (back, _front, held) => {
                back.translate(padX, padTop);
                const fill = rgbCss(surface);
                const recoloured = fill !== page.fill;
                page.fill = fill;
                const root = resolveBackdropRoot();
                const r = host.getBoundingClientRect();
                const lx = r.left + (r.width - w) / 2;
                const ly = r.top + (r.height - h) / 2;
                const target = back.canvas;
                const key = `${target.width}:${target.height}:${Math.round(lx * 2)}:${Math.round(ly * 2)}:${Math.round(scrollX)}:${Math.round(scrollY)}`;
                const now = performance.now();
                if (!page.ctx) page.ctx = page.canvas.getContext('2d');
                const region = { left: lx - padX, top: ly - padTop, right: lx + w + padX, bottom: ly + h + padBottom };
                const dx = lx - page.lx + scrollX - page.sx;
                const dy = ly - page.ly + scrollY - page.sy;
                const touching = page.pinned.filter((el) => {
                  const b = el.getBoundingClientRect();
                  return b.width > 0 && b.height > 0 && b.right > region.left && b.left < region.right && b.bottom > region.top && b.top < region.bottom;
                });
                const still =
                  scrollX === page.sx && scrollY === page.sy
                    ? touching.every((el) => page.painted.includes(el))
                    : page.rigid && !touching.length && !page.pins.some((b) => b.right > dx - padX && b.left < dx + w + padX && b.bottom > dy - padTop && b.top < dy + h + padBottom);
                const rides = !opts.live && still && page.size === `${target.width}:${target.height}` && Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05;
                const at = back.getTransform();
                const moved = key !== page.key;
                const byScroll = page.scrolled;
                page.scrolled = false;
                if (page.near !== view.near) {
                  page.near = view.near;
                  page.stale = true;
                }
                const aged = shouldAgeBackdropSnapshot(
                  now - page.at,
                  Boolean(opts.live),
                  Boolean(opts.backdropStatic)
                );
                const carried = rides && byScroll;
                let same = false;
                const again = Boolean(page.ctx && (page.stale || recoloured || (moved && !rides) || (aged && !carried)));
                if (page.ctx && again) {
                  page.stale = false;
                  page.key = key;
                  page.at = now;
                  page.size = `${target.width}:${target.height}`;
                  page.lx = lx;
                  page.ly = ly;
                  page.sx = scrollX;
                  page.sy = scrollY;
                  if (page.canvas.width !== target.width || page.canvas.height !== target.height) {
                    page.canvas.width = target.width;
                    page.canvas.height = target.height;
                  }
                  const watched = page.others < 4 || page.taken % 24 < 2;
                  page.taken++;
                  if (!watched) page.notes.length = 0;
                  const pc2 = watched ? noting(page.ctx, page.notes) : page.ctx;
                  pc2.setTransform(1, 0, 0, 1, 0, 0);
                  pc2.clearRect(0, 0, page.canvas.width, page.canvas.height);
                  pc2.setTransform(at.a, at.b, at.c, at.d, at.e, at.f);
                  const found = {
                    pinned: [] as Element[],
                    touched: false,
                    loose: false,
                    text: false,
                    within: { left: lx, top: ly, right: lx + w, bottom: ly + h }
                  };
                  drawDom(pc2, root, {
                    origin: { left: lx, top: ly },
                    region,
                    pinnedIn: region,
                    skip: shouldSkip,
                    onStale: () => {
                      page.stale = true;
                      view.dirty = true;
                      engine.wake();
                    },
                    found,
                    seen
                  });
                  same = watched && isSame();
                  if (watched) page.others = same ? 0 : page.others + 1;
                  if (!same) page.changes++;
                  if (adapting) readPage({ x: at.e, y: at.f, a: at.a, d: at.d });
                  page.pinned = found.pinned;
                  page.rigid = !found.loose;
                  page.painted = [];
                  page.pins = [];
                  for (const el of found.touched ? found.pinned : []) {
                    const b = el.getBoundingClientRect();
                    if (!(b.width > 0 && b.height > 0 && b.right > region.left && b.left < region.right && b.bottom > region.top && b.top < region.bottom)) continue;
                    page.painted.push(el);
                    page.pins.push({ left: b.left - lx, top: b.top - ly, right: b.right - lx, bottom: b.bottom - ly });
                  }
                }
                const read = `${target.width}:${target.height}`;
                const shifted = read !== page.read;
                page.read = read;
                const news = recoloured || shifted || (again && !same);
                if (news || !held) {
                  back.fillStyle = fill;
                  back.fillRect(-padX, -padTop, w + 2 * padX, h + padTop + padBottom);
                  back.save();
                  back.setTransform(1, 0, 0, 1, 0, 0);
                  back.drawImage(page.canvas, 0, 0);
                  back.restore();
                }
                return news || (same && 'same');
              },
              refract: lerp(44, 37, pc) * Math.max(0, o?.refraction ?? 1),
              magnify: Math.max(0, o?.magnify ?? 0),
              dispersion: Math.max(0, o?.dispersion ?? 0.12),
              blurCenter: Math.max(0, o?.clearBlur ?? 0.35),
              blurEdge: Math.max(0, o?.clearBlurEdge ?? 2.2),
              frost: face ? 0 : own,
              blur: face ? (face.frost ?? FROSTED.frost) : baseBlur,
              blurMix: o?.frostMix,
              radial: o?.bendMode === 'radial' ? 0.065 * Math.max(0, o?.refraction ?? 1) : undefined,
              bezel
            }
          : undefined,
        screenX: rect.left + rect.width / 2,
        screenY: rect.top + rect.height / 2,
        scale: rect.width / Math.max(w * px, 1e-3)
      };
    },
    drawn: () => {
      if (ready || destroyed) return;
      ready = true;
      host.dataset.glassReady = '';
    },
    lost: () => {
      ready = false;
      delete host.dataset.glassReady;
      delete host.dataset.glassTone;
      view.grow = 1;
    }
  };

  const isDisabled = () => host.matches(":disabled, [aria-disabled='true']");
  const dirty = () => {
    if (destroyed) return;
    view.dirty = true;
    engine.wake();
  };
  const repaint = () => {
    if (destroyed) return;
    page.stale = true;
    view.repaint = true;
    engine.wake();
  };

  const onDown = () => {
    if (!isSwellEnabled() || isDisabled()) return;
    pressed = true;
    engine.wake();
  };
  const onUp = () => {
    pressed = false;
    engine.wake();
  };
  const onEnter = (e: PointerEvent) => {
    if (!isSwellEnabled() || e.pointerType !== 'mouse' || isDisabled()) return;
    hovered = true;
    dirty();
  };
  const onLeave = () => {
    pressed = false;
    hovered = false;
    dirty();
  };
  host.addEventListener('pointerdown', onDown);
  host.addEventListener('pointerup', onUp);
  host.addEventListener('pointercancel', onUp);
  host.addEventListener('pointerenter', onEnter);
  host.addEventListener('pointerleave', onLeave);
  host.addEventListener('glass-measure', dirty);

  const io = typeof IntersectionObserver !== 'undefined'
    ? new IntersectionObserver((entries) => {
        const entry = entries[entries.length - 1];
        view.visible = entry.isIntersecting;
        const { width, height } = entry.boundingClientRect;
        if (clear && view.parts && !view.parts.includes('pass') && width * height * Math.min(window.devicePixelRatio || 1, 2) ** 2 >= 120_000) {
          engine.prepare((view.parts = [...view.parts, 'pass']));
        }
        dirty();
      })
    : null;
  io?.observe(host);

  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(dirty) : null;
  ro?.observe(host);

  const onScroll = (e: Event) => {
    if (!view.visible) return;
    if (page.stale && view.repaint) return;
    const target = typeof e.composedPath === 'function' ? e.composedPath()[0] : e.target;
    const box = target instanceof Element ? target : null;
    if (!box) {
      page.scrolled = true;
    } else if (box.contains(host)) {
      page.stale = true;
    } else {
      const root = resolveBackdropRoot();
      if (!isScrollRelevantToBackdrop(box, root, host)) return;
      const a = box.getBoundingClientRect();
      const b = canvas.getBoundingClientRect();
      if (!(a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom)) return;
      page.stale = true;
    }
    view.repaint = true;
    engine.wake();
  };
  if (clear) window.addEventListener('scroll', onScroll, { passive: true, capture: true });

  const parts: GlassPart[] = [];
  if (clear) {
    const surfaced = opts.surface && opts.surface !== 'liquid' ? opts.surface : null;
    const kind = darkGlass ? (opts.darkSurface ?? surfaced) : surfaced;
    const faced = Boolean(kind && kind !== 'liquid');
    if (faced) parts.push('face');
    else if (opts.optics?.frame) parts.push('frame');
    if (faced && darkGlass) parts.push('lit');
    if (!faced && opts.optics?.bendMode && opts.optics.bendMode !== 'edge') parts.push('bend');
    if (opts.optics?.frame || opts.optics?.bendMode || opts.restHeight !== undefined || faced) parts.push('pass');
    if (opts.blob) parts.push('blob');
  }
  view.parts = parts;
  engine.add(view);
  if (clear && opts.prepareBlob && !parts.includes('blob')) {
    engine.prepare([...parts, 'blob'], true);
  }

  return {
    active: true,
    update: (patch) => {
      if (destroyed) return;
      const geometryOnly =
        Object.keys(patch).length > 0 &&
        Object.keys(patch).every((key) => key === 'blob' || key === 'bodyX');
      opts = { ...opts, ...patch };
      view.button = opts.button ?? isSwellEnabled();
      view.pull = Boolean(opts.pull && isSwellEnabled());
      view.flash = opts.flash ?? 0;
      view.choices = opts.choices;
      if (!geometryOnly) page.stale = true;
      dirty();
    },
    measure: dirty,
    repaint,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      engine.remove(view);
      window.clearTimeout(readLater);
      io?.disconnect();
      ro?.disconnect();
      host.removeEventListener('pointerdown', onDown);
      host.removeEventListener('pointerup', onUp);
      host.removeEventListener('pointercancel', onUp);
      host.removeEventListener('pointerenter', onEnter);
      host.removeEventListener('pointerleave', onLeave);
      host.removeEventListener('glass-measure', dirty);
      if (clear) window.removeEventListener('scroll', onScroll, { capture: true });
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      canvas.width = 0;
      canvas.height = 0;
      page.canvas.width = 0;
      page.canvas.height = 0;
      canvas.remove();
      delete host.dataset.glassReady;
      delete host.dataset.glassTone;
      delete host.dataset.glassHost;
      host.style.translate = '';
      host.style.scale = '';
    }
  };
}
