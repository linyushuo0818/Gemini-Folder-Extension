export interface PointerPoint {
  x: number;
  y: number;
}

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const SUBMENU_HOVER_OPEN_DELAY_MS = 65;
export const SUBMENU_BASE_CLOSE_DELAY_MS = 180;
export const SUBMENU_AWAY_CLOSE_DELAY_MS = 60;
export const SUBMENU_SAFE_TRIANGLE_GRACE_MS = 320;
const SUBMENU_SAFE_TRIANGLE_MAX_MS = 700;

function cross(o: PointerPoint, a: PointerPoint, b: PointerPoint): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function isPointInTriangle(p: PointerPoint, a: PointerPoint, b: PointerPoint, c: PointerPoint): boolean {
  const d1 = cross(p, a, b);
  const d2 = cross(p, b, c);
  const d3 = cross(p, c, a);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

// 导引定律安全三角：判断指针是否正朝子菜单边缘移动，避免斜线滑动时子菜单中途闪关。
export function isPointerMovingTowardSubmenu(
  prev: PointerPoint,
  curr: PointerPoint,
  rect: RectLike,
  tolerancePx = 10
): boolean {
  if (
    curr.x >= rect.left - tolerancePx &&
    curr.x <= rect.right + tolerancePx &&
    curr.y >= rect.top - tolerancePx &&
    curr.y <= rect.bottom + tolerancePx
  ) {
    return true;
  }

  if (prev.x === curr.x && prev.y === curr.y) {
    return false;
  }

  if (prev.x <= rect.left) {
    if (curr.x < prev.x - 1 || curr.x > rect.left + tolerancePx) return false;
    return isPointInTriangle(
      curr,
      prev,
      { x: rect.left, y: rect.top - tolerancePx },
      { x: rect.left, y: rect.bottom + tolerancePx }
    );
  }

  if (prev.x >= rect.right) {
    if (curr.x > prev.x + 1 || curr.x < rect.right - tolerancePx) return false;
    return isPointInTriangle(
      curr,
      prev,
      { x: rect.right, y: rect.top - tolerancePx },
      { x: rect.right, y: rect.bottom + tolerancePx }
    );
  }

  if (prev.y <= rect.top) {
    if (curr.y < prev.y - 1 || curr.y > rect.top + tolerancePx) return false;
    return isPointInTriangle(
      curr,
      prev,
      { x: rect.left - tolerancePx, y: rect.top },
      { x: rect.right + tolerancePx, y: rect.top }
    );
  }

  if (prev.y >= rect.bottom) {
    if (curr.y > prev.y + 1 || curr.y < rect.bottom - tolerancePx) return false;
    return isPointInTriangle(
      curr,
      prev,
      { x: rect.left - tolerancePx, y: rect.bottom },
      { x: rect.right + tolerancePx, y: rect.bottom }
    );
  }

  return false;
}

export interface SubmenuIntentOptions {
  getSubmenu: () => HTMLElement | null;
  getTrigger: () => HTMLElement | null;
  isFocusInsideSubmenu: () => boolean;
  onClose: () => void;
  signal?: AbortSignal;
}

export interface SubmenuIntentController {
  scheduleOpen: (openNow: () => void) => void;
  cancelOpen: () => void;
  scheduleClose: (origin?: PointerPoint | null) => void;
  cancelClose: () => void;
  reset: () => void;
}

export function computeShortenedCloseDelay(
  now: number,
  currentDeadline: number,
  requestedDelayMs: number
): number | null {
  const target = now + Math.max(0, requestedDelayMs);
  if (currentDeadline > 0 && target >= currentDeadline) {
    return null;
  }
  return Math.max(0, target - now);
}

export function createSubmenuIntent(options: SubmenuIntentOptions): SubmenuIntentController {
  let openTimer: number | undefined;
  let closeTimer: number | undefined;
  let closeDeadline = 0;
  let trackController: AbortController | null = null;
  let lastPoint: PointerPoint | null = null;
  let graceDeadline = 0;

  function stopTracking() {
    trackController?.abort();
    trackController = null;
    lastPoint = null;
  }

  function cancelOpen() {
    if (openTimer !== undefined) {
      window.clearTimeout(openTimer);
      openTimer = undefined;
    }
  }

  function cancelClose() {
    if (closeTimer !== undefined) {
      window.clearTimeout(closeTimer);
      closeTimer = undefined;
    }
    closeDeadline = 0;
    stopTracking();
  }

  function armCloseTimer(delayMs: number) {
    const safeDelay = Math.max(0, delayMs);
    if (closeTimer !== undefined) window.clearTimeout(closeTimer);
    closeDeadline = performance.now() + safeDelay;
    closeTimer = window.setTimeout(() => {
      closeTimer = undefined;
      closeDeadline = 0;
      stopTracking();
      if (!options.isFocusInsideSubmenu()) {
        options.onClose();
      }
    }, safeDelay);
  }

  function shortenCloseTimer(delayMs: number) {
    const shortened = computeShortenedCloseDelay(performance.now(), closeDeadline, delayMs);
    if (shortened !== null) {
      armCloseTimer(shortened);
    }
  }

  function scheduleOpen(openNow: () => void) {
    cancelClose();
    if (options.getSubmenu()) return;
    cancelOpen();
    openTimer = window.setTimeout(() => {
      openTimer = undefined;
      openNow();
    }, SUBMENU_HOVER_OPEN_DELAY_MS);
  }

  function scheduleClose(origin?: PointerPoint | null) {
    cancelOpen();
    const submenu = options.getSubmenu();
    if (!submenu) {
      cancelClose();
      return;
    }

    stopTracking();
    const now = performance.now();
    graceDeadline = now + SUBMENU_SAFE_TRIANGLE_MAX_MS;
    lastPoint = origin ?? null;
    armCloseTimer(SUBMENU_BASE_CLOSE_DELAY_MS);

    if (!lastPoint) return;

    const controller = new AbortController();
    trackController = controller;
    document.addEventListener('pointermove', (event) => {
      const currentSubmenu = options.getSubmenu();
      if (!currentSubmenu) {
        cancelClose();
        return;
      }
      const path = event.composedPath();
      const trigger = options.getTrigger();
      if (path.includes(currentSubmenu) || (trigger && path.includes(trigger))) {
        cancelClose();
        return;
      }
      const curr: PointerPoint = { x: event.clientX, y: event.clientY };
      const prev = lastPoint;
      if (!prev) {
        lastPoint = curr;
        return;
      }
      const dx = curr.x - prev.x;
      const dy = curr.y - prev.y;
      if (dx * dx + dy * dy < 4) return;

      const remaining = graceDeadline - performance.now();
      const movingToward = remaining > 0 && isPointerMovingTowardSubmenu(prev, curr, currentSubmenu.getBoundingClientRect());
      lastPoint = curr;
      if (movingToward) {
        armCloseTimer(Math.min(SUBMENU_SAFE_TRIANGLE_GRACE_MS, remaining));
      } else {
        // 远离方向只缩短已有关闭期限，避免持续移动不断推迟关闭。
        shortenCloseTimer(SUBMENU_AWAY_CLOSE_DELAY_MS);
      }
    }, { capture: true, passive: true, signal: controller.signal });
  }

  function reset() {
    cancelOpen();
    cancelClose();
  }

  options.signal?.addEventListener('abort', reset, { once: true });

  return { scheduleOpen, cancelOpen, scheduleClose, cancelClose, reset };
}
