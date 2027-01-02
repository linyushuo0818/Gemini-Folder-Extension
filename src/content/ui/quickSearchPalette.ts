import { sortedProjects } from './projectList';
import { renderIconSvg, resolveProjectIconColor, getPaletteIconColor } from './icons';
import {
  clearAdaptReader,
  clearDomSnapshotScratch,
  mountGlassLayer,
  NEUTRAL_CONTROL_GLASS_OPTICS,
  SHADOW_GLASS_CSS,
  type GlassLayerHandle
} from './liquidGlass';
import { hideSurface, showSurface } from './motion';
import { SURFACE_THEME_CSS } from './surfaceTheme';
import { observeGeminiTheme, resolveGeminiTheme, type GeminiTheme } from './theme';
import { renderUiIcon } from './uiIcons';
import type { ChatRef, Project, RuntimeState } from '../../shared/types';
import { t } from '../../shared/i18n';

const QUICK_SEARCH_HOST_ID = 'gp-quick-search-root';
const FLOATING_SEARCH_HEIGHT = 34;

export type QuickSearchEntry =
  | { kind: 'project'; project: Project; chatCount: number; score: number }
  | { kind: 'chat'; chat: ChatRef; project: Project | null; score: number };

export interface QuickSearchCallbacks {
  getState: () => Readonly<RuntimeState>;
  isAccountConfirmed: () => boolean;
  isBlockedByOtherModal?: () => boolean;
  onSelectProject: (projectId: string) => void;
  onNewChatInProject: (projectId: string) => void;
  onOpenChat: (conversationId: string, projectId: string | null, fallbackHref: string) => void;
}

export interface QuickSearchPalette {
  open(): void;
  close(restoreFocus?: boolean): void;
  toggle(): void;
  isOpen(): boolean;
  dispose(): void;
}

function scoreMatch(haystack: string, query: string): number {
  if (!query) return 1;
  const lower = haystack.toLowerCase();
  if (lower === query) return 100;
  if (lower.startsWith(query)) return 80;
  const wordIdx = lower.indexOf(` ${query}`);
  if (wordIdx >= 0) return 60;
  const idx = lower.indexOf(query);
  if (idx >= 0) return Math.max(20, 50 - Math.min(idx, 25));
  return 0;
}

export function buildQuickSearchEntries(
  state: Readonly<RuntimeState>,
  rawQuery: string
): QuickSearchEntry[] {
  const query = rawQuery.trim().toLowerCase();
  const projects = sortedProjects(state.projects);
  const projectMap = new Map<string, Project>();
  const chatCounts = new Map<string, number>();

  for (const project of projects) {
    projectMap.set(project.id, project);
    chatCounts.set(project.id, 0);
  }
  for (const chat of state.chatIndex.values()) {
    if (chat.projectId && chatCounts.has(chat.projectId)) {
      chatCounts.set(chat.projectId, (chatCounts.get(chat.projectId) ?? 0) + 1);
    }
  }

  const projectMatches: QuickSearchEntry[] = [];
  for (const project of projects) {
    const score = query ? scoreMatch(project.name, query) : (project.isPinned ? 60 : 50);
    if (score > 0) {
      projectMatches.push({
        kind: 'project',
        project,
        chatCount: chatCounts.get(project.id) ?? 0,
        score: score + (project.isPinned ? 5 : 0)
      });
    }
  }
  if (query) {
    projectMatches.sort((a, b) => b.score - a.score);
  }

  const chatMatches: QuickSearchEntry[] = [];
  const allChats = Array.from(state.chatIndex.values())
    .filter((chat) => Boolean(chat.projectId && projectMap.has(chat.projectId)))
    .sort((a, b) => b.updatedAt - a.updatedAt);

  for (const chat of allChats) {
    const project = chat.projectId ? projectMap.get(chat.projectId) ?? null : null;
    const titleScore = scoreMatch(chat.title || 'Untitled chat', query);
    const projectScore = project ? Math.floor(scoreMatch(project.name, query) * 0.6) : 0;
    const score = query ? Math.max(titleScore, projectScore) : 30;
    if (score > 0) {
      chatMatches.push({ kind: 'chat', chat, project, score });
    }
  }
  if (query) {
    chatMatches.sort(
      (a, b) =>
        b.score - a.score ||
        (b.kind === 'chat' && a.kind === 'chat' ? b.chat.updatedAt - a.chat.updatedAt : 0)
    );
  }

  const maxProjects = query ? 8 : 5;
  const maxChats = query ? 20 : 10;
  return [...projectMatches.slice(0, maxProjects), ...chatMatches.slice(0, maxChats)];
}

const ICONS = {
  search: renderUiIcon('search', 17),
  newChat: renderUiIcon('squarePen', 15),
  pinFilled: renderUiIcon('pinFilled', 12)
};

export function createQuickSearchPalette(
  doc: Document,
  win: Window,
  callbacks: QuickSearchCallbacks
): QuickSearchPalette {
  const host = doc.createElement('div');
  host.id = QUICK_SEARCH_HOST_ID;
  host.style.position = 'fixed';
  host.style.inset = '0';
  host.style.zIndex = '2147483647';
  host.style.display = 'none';
  host.style.pointerEvents = 'none';
  doc.body.appendChild(host);

  const shadow = host.attachShadow({ mode: 'open' });
  const lifecycle = new AbortController();
  const { signal } = lifecycle;

  let currentTheme: GeminiTheme = resolveGeminiTheme();
  host.dataset.gpTheme = currentTheme;
  let openState = false;
  let disposed = false;
  let query = '';
  let entries: QuickSearchEntry[] = [];
  let selectedIndex = 0;
  let returnFocusTarget: HTMLElement | null = null;
  let searchGlass: GlassLayerHandle | null = null;
  let repaintFrame = 0;

  shadow.innerHTML = `
    <style>
      ${SURFACE_THEME_CSS}
      ${SHADOW_GLASS_CSS}
      :host { font-family: var(--gp-font-sans); color: var(--gp-fg); }
      * { box-sizing: border-box; }
      button, input { font: inherit; color: inherit; }
      button { cursor: pointer; }
      .qs-backdrop {
        position: fixed; inset: 0; display: none; align-items: flex-start; justify-content: center;
        padding: min(14vh, 108px) 16px 24px;
        background: var(--gp-backdrop); backdrop-filter: var(--gp-backdrop-blur);
        pointer-events: auto;
      }
      .qs-card {
        width: min(440px, 100%); max-height: min(420px, calc(100dvh - 140px));
        display: flex; flex-direction: column; overflow: hidden; position: relative;
        background: var(--gp-surface); color: var(--gp-fg);
        border: .5px solid var(--gp-border); border-radius: var(--gp-radius-library); corner-shape: var(--gp-corner-shape);
        box-shadow: var(--gp-shadow);
      }
      .qs-header {
        position: absolute; top: 0; left: 0; right: 0; z-index: 2;
        padding: 10px 10px 0; pointer-events: none;
      }
      .qs-search-box {
        position: relative; display: flex; align-items: center; height: ${FLOATING_SEARCH_HEIGHT}px;
        border-radius: var(--gp-radius-pill); corner-shape: round; pointer-events: auto;
        background: var(--gp-surface-sunken);
        box-shadow: inset 0 1px 0 light-dark(rgb(255 255 255 / .95), rgb(255 255 255 / .16)), 0 0 0 1px var(--gp-control-border), 0 1px 3px rgb(0 0 0 / .05);
      }
      .qs-search-icon {
        position: absolute; left: 11px; display: flex; color: var(--gp-fg-secondary); pointer-events: none;
      }
      .qs-input {
        width: 100%; height: 100%; border: 0; background: transparent; padding: 0 14px 0 36px;
        font-size: 14px; color: var(--gp-fg); border-radius: inherit;
      }
      .qs-input:focus { outline: none; }
      .qs-input::placeholder { color: var(--gp-fg-tertiary); }
      .qs-list {
        flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain;
        padding: 52px var(--gp-library-inset) var(--gp-library-inset);
        border-radius: inherit; corner-shape: inherit;
        scrollbar-width: thin; scrollbar-color: var(--gp-border) transparent;
      }
      .qs-list[data-gp-fade-top] { mask-image: linear-gradient(to bottom, transparent 0, transparent 10px, black 48px); -webkit-mask-image: linear-gradient(to bottom, transparent 0, transparent 10px, black 48px); }
      .qs-list[data-gp-fade-bottom] { mask-image: linear-gradient(to bottom, black calc(100% - 18px), transparent 100%); -webkit-mask-image: linear-gradient(to bottom, black calc(100% - 18px), transparent 100%); }
      .qs-list[data-gp-fade-top][data-gp-fade-bottom] { mask-image: linear-gradient(to bottom, transparent 0, transparent 10px, black 48px, black calc(100% - 18px), transparent 100%); -webkit-mask-image: linear-gradient(to bottom, transparent 0, transparent 10px, black 48px, black calc(100% - 18px), transparent 100%); }
      .qs-group-label {
        padding: 6px 12px 3px; font-size: 11px; font-weight: 600; letter-spacing: .02em;
        color: var(--gp-fg-tertiary);
      }
      .qs-group-label:first-child { padding-top: 2px; }
      .qs-row {
        display: flex; align-items: center; gap: 10px; width: 100%; min-height: 36px;
        padding: 6px 10px 6px 12px; border: 0; border-radius: var(--gp-radius-library-item); corner-shape: round;
        background: transparent; text-align: left; cursor: pointer;
        transition: background var(--gp-transition);
      }
      .qs-row:not(:last-child) { margin-bottom: 1px; }
      .qs-row:hover, .qs-row.selected { background: var(--gp-bg-active); }
      .qs-row-icon {
        width: 20px; height: 20px; flex: 0 0 20px; display: grid; place-items: center; color: var(--gp-fg-secondary);
      }
      .qs-row-icon svg { width: 17px; height: 17px; display: block; }
      .qs-chat-dot {
        width: 6px; height: 6px; border-radius: 50%; background: var(--qs-dot-color, var(--gp-fg-tertiary));
      }
      .qs-row-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
      .qs-row-title {
        font-size: 13.5px; font-weight: 500; line-height: 18px; color: var(--gp-fg);
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .qs-row-sub {
        font-size: 12px; line-height: 16px; color: var(--gp-fg-tertiary);
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .qs-row-meta {
        display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; color: var(--gp-fg-tertiary); font-size: 12px;
      }
      .qs-new-chat-btn {
        width: 26px; height: 26px; display: grid; place-items: center; padding: 0; border: 0;
        border-radius: var(--gp-radius-circle); background: transparent; color: var(--gp-fg-secondary);
        opacity: 0; transition: opacity var(--gp-transition), background var(--gp-transition), color var(--gp-transition);
      }
      .qs-row:hover .qs-new-chat-btn, .qs-row.selected .qs-new-chat-btn, .qs-new-chat-btn:focus-visible { opacity: 1; }
      .qs-new-chat-btn:hover { background: var(--gp-control-border); color: var(--gp-fg); }
      .qs-empty {
        min-height: 96px; display: grid; place-content: center; padding: 16px;
        text-align: center; font-size: 13.5px; color: var(--gp-fg-tertiary);
      }
      @media (prefers-reduced-motion: reduce) { .qs-row, .qs-new-chat-btn { transition: none; } }
    </style>
    <div class="qs-backdrop" id="qs-backdrop">
      <div class="qs-card" role="dialog" aria-modal="true" aria-label="${t('quickSearchAria', 'Quick search projects and chats')}">
        <div class="qs-header">
          <div class="qs-search-box" id="qs-search-box">
            <span class="qs-search-icon" aria-hidden="true">${ICONS.search}</span>
            <input class="qs-input" id="qs-input" type="text" placeholder="${t('quickSearchPlaceholder', 'Search projects & chats...')}" aria-label="${t('quickSearchPlaceholder', 'Search projects & chats...')}" />
          </div>
        </div>
        <div class="qs-list" id="qs-list" role="listbox"></div>
      </div>
    </div>
  `;

  const backdrop = shadow.getElementById('qs-backdrop') as HTMLElement;
  const card = shadow.querySelector<HTMLElement>('.qs-card')!;
  const searchBox = shadow.getElementById('qs-search-box') as HTMLElement;
  const input = shadow.getElementById('qs-input') as HTMLInputElement;
  const list = shadow.getElementById('qs-list') as HTMLElement;

  const stopThemeObserver = observeGeminiTheme((theme) => {
    currentTheme = theme;
    host.dataset.gpTheme = theme;
    searchGlass?.update({ theme });
  });

  function syncListScrollFade() {
    list.toggleAttribute('data-gp-fade-top', list.scrollTop > 2);
    list.toggleAttribute('data-gp-fade-bottom', list.scrollHeight - list.scrollTop - list.clientHeight > 6);
  }

  function scheduleGlassRepaint() {
    if (!searchGlass || repaintFrame) return;
    repaintFrame = requestAnimationFrame(() => {
      repaintFrame = 0;
      if (openState && !disposed) searchGlass?.repaint();
    });
  }

  function unmountGlass() {
    if (repaintFrame) {
      cancelAnimationFrame(repaintFrame);
      repaintFrame = 0;
    }
    searchGlass?.destroy();
    searchGlass = null;
    clearDomSnapshotScratch();
    clearAdaptReader();
  }

  function mountGlass() {
    unmountGlass();
    searchGlass = mountGlassLayer(searchBox, {
      surface: 'liquid',
      theme: currentTheme,
      tint: 0.72,
      blur: 2.0,
      restHeight: FLOATING_SEARCH_HEIGHT,
      swell: false,
      pull: false,
      button: false,
      backdropStatic: true,
      backdropRoot: () => card,
      optics: NEUTRAL_CONTROL_GLASS_OPTICS
    });
  }

  function activateEntry(entry: QuickSearchEntry, shiftKey = false) {
    close(false);
    if (entry.kind === 'project') {
      if (shiftKey) callbacks.onNewChatInProject(entry.project.id);
      else callbacks.onSelectProject(entry.project.id);
    } else {
      callbacks.onOpenChat(
        entry.chat.conversationId,
        entry.chat.projectId ?? null,
        entry.chat.lastUrl || `/app/${entry.chat.conversationId}`
      );
    }
  }

  function updateSelectionUi() {
    const rows = list.querySelectorAll<HTMLElement>('.qs-row');
    rows.forEach((row, idx) => {
      const active = idx === selectedIndex;
      row.classList.toggle('selected', active);
      row.setAttribute('aria-selected', String(active));
      if (active) row.scrollIntoView({ block: 'nearest' });
    });
  }

  function renderList() {
    const state = callbacks.getState();
    entries = buildQuickSearchEntries(state, query);
    selectedIndex = entries.length > 0 ? Math.min(selectedIndex, entries.length - 1) : 0;
    list.replaceChildren();

    if (entries.length === 0) {
      const empty = doc.createElement('div');
      empty.className = 'qs-empty';
      empty.textContent = query.trim()
        ? t('quickSearchEmptyQuery', 'No matching projects or chats')
        : t('quickSearchEmptyDefault', 'Create a project to organize and jump to chats');
      list.appendChild(empty);
      syncListScrollFade();
      return;
    }

    let lastGroup: QuickSearchEntry['kind'] | null = null;
    entries.forEach((entry, index) => {
      if (entry.kind !== lastGroup) {
        lastGroup = entry.kind;
        const label = doc.createElement('div');
        label.className = 'qs-group-label';
        label.textContent = entry.kind === 'project'
          ? t('quickSearchGroupProjects', 'Projects')
          : t('quickSearchGroupChats', 'Chats');
        list.appendChild(label);
      }

      const row = doc.createElement('div');
      row.className = `qs-row${index === selectedIndex ? ' selected' : ''}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(index === selectedIndex));
      row.dataset.qsIndex = String(index);

      const iconWrap = doc.createElement('span');
      iconWrap.className = 'qs-row-icon';
      iconWrap.setAttribute('aria-hidden', 'true');

      const body = doc.createElement('div');
      body.className = 'qs-row-body';
      const title = doc.createElement('div');
      title.className = 'qs-row-title';
      body.appendChild(title);

      const meta = doc.createElement('span');
      meta.className = 'qs-row-meta';

      if (entry.kind === 'project') {
        const iconColor = entry.project.useIconPalette
          ? getPaletteIconColor(entry.project.icon)
          : (resolveProjectIconColor(entry.project.color || '') ?? 'currentColor');
        iconWrap.innerHTML = renderIconSvg(entry.project.icon, entry.project.iconStyle, iconColor);
        title.textContent = entry.project.name;
        if (entry.project.isPinned) {
          const pinSpan = doc.createElement('span');
          pinSpan.innerHTML = ICONS.pinFilled;
          meta.appendChild(pinSpan);
        }
        if (entry.chatCount > 0) {
          const countSpan = doc.createElement('span');
          countSpan.textContent = String(entry.chatCount);
          meta.appendChild(countSpan);
        }
        const newChatBtn = doc.createElement('button');
        newChatBtn.type = 'button';
        newChatBtn.className = 'qs-new-chat-btn';
        newChatBtn.title = t('newChatInProject', 'New chat in project');
        newChatBtn.setAttribute('aria-label', `${t('newChatInProject', 'New chat in project')}: ${entry.project.name}`);
        newChatBtn.innerHTML = ICONS.newChat;
        newChatBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          activateEntry(entry, true);
        });
        meta.appendChild(newChatBtn);
      } else {
        const dot = doc.createElement('span');
        dot.className = 'qs-chat-dot';
        const dotColor = entry.project
          ? (entry.project.useIconPalette ? getPaletteIconColor(entry.project.icon) : entry.project.color)
          : undefined;
        if (dotColor && /^#[0-9a-f]{3,8}$/i.test(dotColor)) {
          dot.style.setProperty('--qs-dot-color', dotColor);
        }
        iconWrap.appendChild(dot);
        title.textContent = entry.chat.title || t('untitledChat', 'Untitled chat');
        if (entry.project) {
          const sub = doc.createElement('div');
          sub.className = 'qs-row-sub';
          sub.textContent = entry.project.name;
          body.appendChild(sub);
        }
      }

      row.appendChild(iconWrap);
      row.appendChild(body);
      if (meta.childNodes.length > 0) row.appendChild(meta);

      row.addEventListener('mouseenter', () => {
        selectedIndex = index;
        updateSelectionUi();
      });
      row.addEventListener('click', (e) => {
        activateEntry(entry, e.shiftKey);
      });
      list.appendChild(row);
    });
    syncListScrollFade();
  }

  function open() {
    if (disposed || openState) return;
    if (!callbacks.isAccountConfirmed()) return;
    if (callbacks.isBlockedByOtherModal?.()) return;
    currentTheme = resolveGeminiTheme();
    host.dataset.gpTheme = currentTheme;
    returnFocusTarget = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
    openState = true;
    query = '';
    selectedIndex = 0;
    input.value = '';
    host.style.display = 'block';
    host.style.pointerEvents = 'auto';
    renderList();
    showSurface(backdrop, 'modal', 'flex');
    mountGlass();
    input.focus({ preventScroll: true });
  }

  function close(restoreFocus = false) {
    if (!openState) return;
    openState = false;
    unmountGlass();
    host.style.pointerEvents = 'none';
    hideSurface(backdrop, () => {
      if (!openState) host.style.display = 'none';
    });
    if (restoreFocus && returnFocusTarget?.isConnected) {
      returnFocusTarget.focus({ preventScroll: true });
    }
    returnFocusTarget = null;
  }

  function toggle() {
    if (openState) close(true);
    else open();
  }

  input.addEventListener('input', () => {
    query = input.value;
    selectedIndex = 0;
    renderList();
    scheduleGlassRepaint();
  }, { signal });

  list.addEventListener('scroll', () => {
    syncListScrollFade();
    scheduleGlassRepaint();
  }, { passive: true, signal });

  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close(true);
  }, { signal });

  doc.addEventListener('keydown', (event) => {
    if (disposed || event.isComposing || event.keyCode === 229) return;
    // 使用 Alt+K，不劫持 Gemini 原生 Cmd/Ctrl+K 全局搜索，与 Alt+/ 提示词库快捷键体系保持一致。
    const isShortcut =
      event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      (event.code === 'KeyK' || event.key.toLowerCase() === 'k');
    if (isShortcut) {
      if (openState) {
        event.preventDefault();
        event.stopPropagation();
        close(true);
        return;
      }
      if (!callbacks.isAccountConfirmed() || callbacks.isBlockedByOtherModal?.()) return;
      event.preventDefault();
      event.stopPropagation();
      open();
      return;
    }

    if (!openState) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (query) {
        query = '';
        input.value = '';
        selectedIndex = 0;
        renderList();
        scheduleGlassRepaint();
      } else {
        close(true);
      }
    } else if (event.key === 'Tab') {
      const focusable = Array.from(
        card.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)')
      ).filter((el) => el.getClientRects().length > 0);
      if (focusable.length === 0) return;
      const active = shadow.activeElement as HTMLElement | null;
      const idx = active ? focusable.indexOf(active) : -1;
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) {
        const prev = idx <= 0 ? focusable.length - 1 : idx - 1;
        focusable[prev]?.focus({ preventScroll: true });
      } else {
        const next = idx < 0 || idx >= focusable.length - 1 ? 0 : idx + 1;
        focusable[next]?.focus({ preventScroll: true });
      }
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      if (entries.length > 0) {
        selectedIndex = (selectedIndex + 1) % entries.length;
        updateSelectionUi();
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      if (entries.length > 0) {
        selectedIndex = (selectedIndex - 1 + entries.length) % entries.length;
        updateSelectionUi();
      }
    } else if (event.key === 'Enter') {
      const composedTarget = typeof event.composedPath === 'function' ? event.composedPath()[0] : event.target;
      if (composedTarget instanceof HTMLElement && composedTarget.closest('button')) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const target = entries[selectedIndex];
      if (target) activateEntry(target, event.shiftKey);
    }
  }, { capture: true, signal });

  function dispose() {
    if (disposed) return;
    disposed = true;
    close(false);
    lifecycle.abort();
    stopThemeObserver();
    host.remove();
  }

  return {
    open,
    close,
    toggle,
    isOpen: () => openState,
    dispose
  };
}
