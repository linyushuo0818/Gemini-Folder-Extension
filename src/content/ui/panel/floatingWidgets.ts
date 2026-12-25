import type { Project } from '../../../shared/types';
import { findComposer } from '../../prompts/composer';
import { renderIconSvg } from '../icons';
import { renderUiIcon } from '../uiIcons';

export const NEW_CHAT_ACTION_SELECTOR = '[data-gp-action="new-chat-in-project"]';
const FLOATING_OVERLAY_MARGIN = 8;

function clampOverlayOffset(offset: number, size: number, viewportSize: number): number {
  return Math.max(FLOATING_OVERLAY_MARGIN, Math.min(offset, viewportSize - size - FLOATING_OVERLAY_MARGIN));
}

export function computeNewChatTooltipPosition(
  anchor: Pick<DOMRect, 'left' | 'width' | 'top' | 'bottom'>,
  tooltip: { width: number; height: number },
  viewport: { width: number; height: number }
) {
  const gap = 6;
  const above = anchor.top - tooltip.height - gap;
  const preferredTop = above >= FLOATING_OVERLAY_MARGIN ? above : anchor.bottom + gap;
  return {
    left: clampOverlayOffset(anchor.left + (anchor.width - tooltip.width) / 2, tooltip.width, viewport.width),
    top: clampOverlayOffset(preferredTop, tooltip.height, viewport.height)
  };
}

export function createNewChatTooltip(panelRoot: HTMLElement, layer: HTMLElement, signal: AbortSignal) {
  const tooltip = document.createElement('div');
  tooltip.className = 'gp-floating-tooltip';
  tooltip.setAttribute('role', 'tooltip');
  tooltip.hidden = true;
  layer.appendChild(tooltip);
  let anchor: HTMLElement | null = null;
  let timer: number | undefined;

  function hide() {
    window.clearTimeout(timer);
    timer = undefined;
    anchor = null;
    tooltip.hidden = true;
  }

  function reconcile() {
    if (anchor && (!panelRoot.contains(anchor) || anchor.closest('[inert]'))) hide();
  }

  function position() {
    if (!anchor || tooltip.hidden) return;
    const { left, top } = computeNewChatTooltipPosition(
      anchor.getBoundingClientRect(),
      tooltip.getBoundingClientRect(),
      { width: window.innerWidth, height: window.innerHeight }
    );
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  }

  function show() {
    reconcile();
    if (!anchor) return;
    tooltip.textContent = anchor.getAttribute('aria-label');
    tooltip.hidden = false;
    position();
  }

  panelRoot.addEventListener('pointerover', (event) => {
    const button = (event.target as Element).closest<HTMLElement>(NEW_CHAT_ACTION_SELECTOR);
    if (event.pointerType === 'touch' || !button || button === anchor) return;
    hide();
    anchor = button;
    timer = window.setTimeout(show, 250);
  }, { signal });
  panelRoot.addEventListener('pointerout', (event) => {
    if (anchor?.contains(event.target as Node) && !anchor.contains(event.relatedTarget as Node | null)) hide();
  }, { signal });
  panelRoot.addEventListener('focusin', (event) => {
    const button = event.target as HTMLElement;
    if (!button.matches(`${NEW_CHAT_ACTION_SELECTOR}:focus-visible`)) return;
    hide();
    anchor = button;
    show();
  }, { signal });
  panelRoot.addEventListener('focusout', (event) => {
    if (event.target === anchor) hide();
  }, { signal });
  panelRoot.addEventListener('transitionend', (event) => {
    if (event.target === anchor && event.propertyName === 'width') position();
  }, { signal });
  panelRoot.addEventListener('scroll', hide, { capture: true, signal });
  window.addEventListener('scroll', hide, { capture: true, signal });
  window.addEventListener('click', hide, { capture: true, signal });
  window.addEventListener('resize', hide, { signal });
  return { hide, reconcile };
}

export function createPendingNewChatPill(layer: HTMLElement, onCancel: (() => void) | undefined) {
  const pill = document.createElement('div');
  pill.className = 'gp-pending-new-chat';
  pill.hidden = true;
  pill.innerHTML = `
    <span class="gp-pending-chat-icon" aria-hidden="true"></span>
    <span class="gp-pending-chat-label" role="status"><span>New chat in</span><strong></strong></span>
    <button type="button" class="gp-pending-chat-cancel" aria-label="Cancel new chat in project">${renderUiIcon('x', 14)}</button>
  `;
  const icon = pill.querySelector<HTMLElement>('.gp-pending-chat-icon')!;
  const name = pill.querySelector<HTMLElement>('strong')!;
  pill.querySelector('button')!.addEventListener('click', () => onCancel?.());
  layer.appendChild(pill);
  let currentProject: Project | null = null;
  let positionListeners: AbortController | null = null;
  let observedContainer: Element | null = null;
  let observedMain: Element | null = null;
  let composerResizeObserver: ResizeObserver | null = null;
  let retryTimer: number | null = null;
  let retryDeadline = 0;
  let settleRaf: number | null = null;
  let settleDeadline = 0;

  function cancelRetry() {
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (settleRaf !== null) {
      window.cancelAnimationFrame(settleRaf);
      settleRaf = null;
    }
  }

  function scheduleSettleTracking() {
    if (!currentProject || settleRaf !== null || typeof window.requestAnimationFrame !== 'function') return;
    if (Date.now() >= settleDeadline) return;
    settleRaf = window.requestAnimationFrame(() => {
      settleRaf = null;
      position();
      if (currentProject && Date.now() < settleDeadline) {
        scheduleSettleTracking();
      }
    });
  }

  function position() {
    if (!currentProject) return;
    const composer = findComposer();
    const liveComposer = composer?.isConnected ? composer : null;
    const container = liveComposer?.closest('input-area-v2, [data-node-type="input-area"], .input-area, form, input-area, rich-textarea') ?? liveComposer;
    const liveContainer = container?.isConnected ? container : null;
    const main = document.querySelector('main, [role="main"]');
    const liveMain = main?.isConnected ? main : null;
    if ((liveContainer !== observedContainer || liveMain !== observedMain) && typeof ResizeObserver !== 'undefined') {
      composerResizeObserver?.disconnect();
      observedContainer = liveContainer;
      observedMain = liveMain;
      if (liveContainer || liveMain) {
        composerResizeObserver ??= new ResizeObserver(position);
        if (liveContainer) composerResizeObserver.observe(liveContainer);
        if (liveMain) composerResizeObserver.observe(liveMain);
      }
    }
    const rect = liveContainer?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      // 输入框尚未完成布局时保持不可见，避免先在默认位置闪现再跳位。
      pill.style.visibility = 'hidden';
      if (retryTimer === null && Date.now() < retryDeadline) {
        retryTimer = window.setTimeout(() => {
          retryTimer = null;
          position();
        }, 80);
      }
      return;
    }
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
    const { width, height } = pill.getBoundingClientRect();
    const left = clampOverlayOffset(rect.left + (rect.width - width) / 2, width, window.innerWidth);
    const bottom = clampOverlayOffset(
      window.innerHeight - rect.top + FLOATING_OVERLAY_MARGIN,
      height,
      window.innerHeight
    );
    pill.style.left = `${left + width / 2}px`;
    pill.style.bottom = `${bottom}px`;
    pill.style.visibility = '';
  }

  function setProject(project: Project | null) {
    if (!project) {
      cancelRetry();
      retryDeadline = 0;
      settleDeadline = 0;
      currentProject = null;
      pill.hidden = true;
      pill.style.visibility = '';
      positionListeners?.abort();
      positionListeners = null;
      composerResizeObserver?.disconnect();
      observedContainer = null;
      observedMain = null;
      return;
    }
    const projectChanged = currentProject?.id !== project.id;
    const wasHidden = pill.hidden;
    const nameChanged = project.name !== currentProject?.name;
    const iconChanged = project.icon !== currentProject?.icon || project.color !== currentProject?.color ||
      project.iconStyle !== currentProject?.iconStyle;
    if (nameChanged) name.textContent = project.name;
    if (iconChanged) icon.innerHTML = renderIconSvg(project.icon, project.iconStyle, project.color);
    currentProject = project;
    if (!positionListeners) {
      positionListeners = new AbortController();
      const { signal } = positionListeners;
      window.addEventListener('resize', position, { signal });
      window.addEventListener('scroll', position, { capture: true, signal });
    }
    if (projectChanged || wasHidden) {
      cancelRetry();
      const now = Date.now();
      retryDeadline = now + 1500;
      // 仅在切换项目或从隐藏转为显示时启动短窗帧跟踪，避免每次 rescanSidebar 重复续期 500ms rAF。
      settleDeadline = now + 500;
      pill.hidden = false;
      position();
      scheduleSettleTracking();
    } else if (nameChanged || iconChanged || pill.style.visibility === 'hidden') {
      position();
    }
  }

  return { setProject };
}
