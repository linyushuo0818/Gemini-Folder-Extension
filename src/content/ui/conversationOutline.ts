import {
  getConversationOutline,
  getObservedResponseCount,
  RESPONSE_FOLDING_UPDATED_EVENT,
  setAllResponsesFolded,
  type ConversationOutlineItem
} from '../gemini/responseFolding';
import { t } from '../../shared/i18n';
import { shouldAnimateMotion } from './motion';
import { SURFACE_THEME_CSS } from './surfaceTheme';
import { observeGeminiTheme, resolveGeminiTheme } from './theme';
import { renderUiIcon } from './uiIcons';

const OUTLINE_HOST_ID = 'gp-conversation-outline-root';
const MIN_OUTLINE_TURNS = 3;

export interface ConversationOutlineOptions {
  doc: Document;
  win: Window;
  isEnabled: () => boolean;
}

export interface ConversationOutlineHandle {
  refresh(): void;
  setVisible(visible: boolean): void;
  dispose(): void;
}

const ICONS = {
  collapseAll: renderUiIcon('chevronUp', 15),
  expandAll: renderUiIcon('chevronDown', 15)
};

export function createConversationOutline(options: ConversationOutlineOptions): ConversationOutlineHandle {
  const { doc, win, isEnabled } = options;
  const host = doc.createElement('div');
  host.id = OUTLINE_HOST_ID;
  host.style.position = 'fixed';
  host.style.right = '14px';
  host.style.top = '50%';
  host.style.transform = 'translateY(-50%)';
  host.style.zIndex = '2147483640';
  host.style.display = 'none';
  host.style.pointerEvents = 'none';
  doc.body.appendChild(host);

  const shadow = host.attachShadow({ mode: 'open' });
  const lifecycle = new AbortController();
  const { signal } = lifecycle;

  let disposed = false;
  let expanded = false;
  let refreshTimer: number | null = null;
  let currentItems: ConversationOutlineItem[] = [];
  let mutationObserver: MutationObserver | null = null;

  host.dataset.gpTheme = resolveGeminiTheme();
  const stopThemeObserver = observeGeminiTheme((theme) => {
    host.dataset.gpTheme = theme;
  });

  shadow.innerHTML = `
    <style>
      ${SURFACE_THEME_CSS}
      :host { font-family: var(--gp-font-sans); color: var(--gp-fg); }
      * { box-sizing: border-box; }
      button { font: inherit; color: inherit; cursor: pointer; }
      .co-shell {
        position: relative; display: flex; flex-direction: column; align-items: flex-end;
        pointer-events: auto;
      }
      .co-pill {
        display: inline-flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
        width: 28px; min-height: 44px; padding: 8px 4px; border-radius: var(--gp-radius-pill);
        border: .5px solid var(--gp-border);
        background: light-dark(rgb(255 255 255 / .86), rgb(32 33 36 / .86));
        backdrop-filter: blur(18px) saturate(120%);
        box-shadow: var(--gp-shadow-menu);
        color: var(--gp-fg-secondary);
        transition: background var(--gp-transition), color var(--gp-transition), transform var(--gp-transition);
      }
      .co-pill:hover, .co-pill:focus-visible { background: var(--gp-surface); color: var(--gp-fg); }
      .co-pill:focus-visible { outline: 2px solid var(--gp-focus); outline-offset: 2px; }
      .co-bars { display: flex; flex-direction: column; gap: 3px; width: 12px; }
      .co-bars span { display: block; height: 1.5px; border-radius: 99px; background: currentColor; }
      .co-bars span:nth-child(2) { width: 9px; }
      .co-bars span:nth-child(3) { width: 11px; }
      .co-count { font-size: 10.5px; font-weight: 600; line-height: 1; font-variant-numeric: tabular-nums; }
      .co-popover {
        position: absolute; right: 0; top: 50%; transform: translateY(-50%);
        width: 268px; max-width: calc(100vw - 32px); max-height: min(380px, 64dvh);
        display: none; flex-direction: column; overflow: hidden;
        border: .5px solid var(--gp-border); border-radius: var(--gp-radius-menu); corner-shape: round;
        background: light-dark(rgb(252 253 255 / .9), rgb(32 33 36 / .92));
        backdrop-filter: blur(24px) saturate(120%);
        box-shadow: var(--gp-shadow-menu);
      }
      .co-shell[data-open="true"] .co-pill { opacity: 0; pointer-events: none; }
      .co-shell[data-open="true"] .co-popover { display: flex; }
      .co-header {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        padding: 10px 10px 6px 12px; border-bottom: .5px solid var(--gp-border);
      }
      .co-title { font-size: 12.5px; font-weight: 600; color: var(--gp-fg-secondary); }
      .co-actions { display: inline-flex; align-items: center; gap: 2px; }
      .co-icon-btn {
        width: 26px; height: 26px; display: grid; place-items: center; padding: 0; border: 0;
        border-radius: var(--gp-radius-circle); background: transparent; color: var(--gp-fg-secondary);
        transition: background var(--gp-transition), color var(--gp-transition);
      }
      .co-icon-btn:hover { background: var(--gp-bg-hover); color: var(--gp-fg); }
      .co-icon-btn:focus-visible { outline: 2px solid var(--gp-focus); outline-offset: -2px; }
      .co-list {
        flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain;
        padding: 6px; display: flex; flex-direction: column; gap: 2px;
        scrollbar-width: thin; scrollbar-color: var(--gp-border) transparent;
      }
      .co-item {
        display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 8px; border: 0;
        border-radius: var(--gp-radius-menu-item); background: transparent; text-align: left;
        font-size: 12.5px; line-height: 1.35; color: var(--gp-fg);
        transition: background var(--gp-transition);
      }
      .co-item:hover, .co-item:focus-visible { background: var(--gp-bg-hover); outline: none; }
      .co-item-idx {
        flex: 0 0 auto; min-width: 18px; font-size: 11px; font-weight: 600; color: var(--gp-fg-tertiary);
        font-variant-numeric: tabular-nums;
      }
      .co-item-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .co-folded-dot {
        width: 6px; height: 6px; flex: 0 0 6px; border-radius: 50%; background: var(--gp-accent);
      }
      @media (prefers-reduced-transparency: reduce) {
        .co-pill, .co-popover { background: var(--gp-surface); backdrop-filter: none; }
      }
      @media (prefers-reduced-motion: reduce) {
        .co-pill, .co-icon-btn, .co-item { transition: none; }
      }
    </style>
    <div class="co-shell" id="co-shell">
      <button class="co-pill" id="co-pill" type="button" aria-expanded="false" aria-label="${t('outlineToggleAria', 'Conversation outline')}">
        <span class="co-bars" aria-hidden="true"><span></span><span></span><span></span></span>
        <span class="co-count" id="co-count">0</span>
      </button>
      <div class="co-popover" id="co-popover" role="region" aria-label="${t('outlineTitle', 'Outline')}">
        <div class="co-header">
          <span class="co-title" id="co-title">${t('outlineTitle', 'Outline')}</span>
          <div class="co-actions">
            <button class="co-icon-btn" id="co-fold-all" type="button" title="${t('quickSearchFoldAll', 'Collapse all responses')}" aria-label="${t('quickSearchFoldAll', 'Collapse all responses')}">${ICONS.collapseAll}</button>
            <button class="co-icon-btn" id="co-expand-all" type="button" title="${t('quickSearchExpandAll', 'Expand all responses')}" aria-label="${t('quickSearchExpandAll', 'Expand all responses')}">${ICONS.expandAll}</button>
          </div>
        </div>
        <div class="co-list" id="co-list"></div>
      </div>
    </div>
  `;

  const shell = shadow.getElementById('co-shell') as HTMLElement;
  const pill = shadow.getElementById('co-pill') as HTMLButtonElement;
  const countEl = shadow.getElementById('co-count') as HTMLElement;
  const titleEl = shadow.getElementById('co-title') as HTMLElement;
  const listEl = shadow.getElementById('co-list') as HTMLElement;
  const foldAllBtn = shadow.getElementById('co-fold-all') as HTMLButtonElement;
  const expandAllBtn = shadow.getElementById('co-expand-all') as HTMLButtonElement;

  function setExpanded(next: boolean) {
    expanded = next;
    shell.dataset.open = String(next);
    pill.setAttribute('aria-expanded', String(next));
  }

  function render() {
    if (disposed) return;
    if (!isEnabled()) {
      host.style.display = 'none';
      setExpanded(false);
      return;
    }
    currentItems = getConversationOutline(doc);
    const foldableCount = getObservedResponseCount();
    if (currentItems.length < MIN_OUTLINE_TURNS) {
      host.style.display = 'none';
      setExpanded(false);
      return;
    }
    host.style.display = 'block';
    countEl.textContent = String(currentItems.length);
    titleEl.textContent = `${t('outlineTitle', 'Outline')} (${currentItems.length})`;
    foldAllBtn.disabled = foldableCount === 0;
    expandAllBtn.disabled = foldableCount === 0;

    listEl.replaceChildren();
    for (const item of currentItems) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'co-item';
      const idx = doc.createElement('span');
      idx.className = 'co-item-idx';
      idx.textContent = String(item.index);
      const label = doc.createElement('span');
      label.className = 'co-item-label';
      label.textContent = item.label;
      btn.appendChild(idx);
      btn.appendChild(label);
      if (item.isFolded) {
        const dot = doc.createElement('span');
        dot.className = 'co-folded-dot';
        dot.title = t('outlineFoldedBadge', 'Collapsed');
        btn.appendChild(dot);
      }
      btn.addEventListener('click', () => {
        if (item.element.isConnected) {
          item.element.scrollIntoView({
            behavior: shouldAnimateMotion() ? 'smooth' : 'auto',
            block: 'start'
          });
        }
        setExpanded(false);
      });
      listEl.appendChild(btn);
    }
  }

  function scheduleRefresh(delayMs = 260) {
    if (disposed) return;
    if (refreshTimer !== null) win.clearTimeout(refreshTimer);
    refreshTimer = win.setTimeout(() => {
      refreshTimer = null;
      render();
    }, delayMs);
  }

  pill.addEventListener('click', (e) => {
    e.stopPropagation();
    setExpanded(!expanded);
  }, { signal });
  shell.addEventListener('mouseleave', () => {
    if (expanded) setExpanded(false);
  }, { signal });
  foldAllBtn.addEventListener('click', () => {
    setAllResponsesFolded(true);
    render();
  }, { signal });
  expandAllBtn.addEventListener('click', () => {
    setAllResponsesFolded(false);
    render();
  }, { signal });

  doc.addEventListener('mousedown', (event) => {
    if (!expanded) return;
    if (!event.composedPath().includes(host)) setExpanded(false);
  }, { capture: true, signal });
  doc.addEventListener('keydown', (event) => {
    if (expanded && event.key === 'Escape') {
      event.preventDefault();
      setExpanded(false);
    }
  }, { capture: true, signal });
  win.addEventListener(RESPONSE_FOLDING_UPDATED_EVENT, () => scheduleRefresh(60), { signal });
  win.addEventListener('popstate', () => scheduleRefresh(200), { signal });

  if (typeof MutationObserver !== 'undefined') {
    mutationObserver = new MutationObserver((mutations) => {
      for (const m of mutations) {
        const target = m.target instanceof Element ? m.target : m.target.parentElement;
        if (!target || target.closest(`#${OUTLINE_HOST_ID}, #gemini-projects-host, #gemini-projects-overlay, #gp-prompt-picker-root, #gp-quick-search-root, nav, aside, bard-sidenav`)) {
          continue;
        }
        if (target.closest('main, [role="main"]')) {
          scheduleRefresh(300);
          return;
        }
      }
    });
    const observeRoot = doc.body ?? doc.documentElement;
    if (observeRoot) {
      mutationObserver.observe(observeRoot, { childList: true, subtree: true });
    }
  }

  scheduleRefresh(400);

  return {
    refresh: () => render(),
    setVisible: (visible: boolean) => {
      if (!visible) {
        host.style.display = 'none';
        setExpanded(false);
      } else {
        scheduleRefresh(0);
      }
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (refreshTimer !== null) {
        win.clearTimeout(refreshTimer);
        refreshTimer = null;
      }
      mutationObserver?.disconnect();
      mutationObserver = null;
      lifecycle.abort();
      stopThemeObserver();
      host.remove();
    }
  };
}
