import { getResponseFoldingCounts, setAllResponsesFolded } from './responseFolding';
import { downloadCurrentConversationMarkdown } from './exportMarkdown';
import { exportCurrentConversationPdf } from './exportPdf';
import { shouldAnimateMotion } from '../ui/motion';
import { PILL_RADIUS } from '../ui/radii';
import { SURFACE_THEME_CSS } from '../ui/surfaceTheme';
import { observeGeminiTheme } from '../ui/theme';
import { UI_FONT_STACK } from '../ui/typography';
import { renderUiIcon } from '../ui/uiIcons';

const HOST_ID = 'gp-outline-host';
const HIGHLIGHT_CLASS = 'gp-outline-flash';
const HIGHLIGHT_STYLE_ID = 'gp-outline-highlight-style';

const USER_QUERY_SELECTORS = [
  'main user-query',
  'main [data-message-author-role="user"]',
  'main [class*="user-query"]'
];

export interface OutlineTurn {
  index: number;
  label: string;
  fullText: string;
  element: HTMLElement;
}

export function summarizeTurnLabel(text: string, maxLength = 78): string {
  const cleaned = (text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Untitled message';
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

export function filterOutlineTurns<T extends { label: string; fullText: string }>(
  turns: readonly T[],
  query: string
): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...turns];
  return turns.filter(
    (turn) => turn.label.toLowerCase().includes(needle) || turn.fullText.toLowerCase().includes(needle)
  );
}

function collectOutlineTurns(doc: ParentNode = document): OutlineTurn[] {
  const raw = USER_QUERY_SELECTORS.flatMap((selector) => Array.from(doc.querySelectorAll<HTMLElement>(selector)));
  const unique = Array.from(new Set(raw)).filter(
    (el) => !el.closest('#gemini-projects-host, #gemini-projects-overlay, #gp-outline-host, nav, aside')
  );
  const outermost = unique.filter((el) => !unique.some((other) => other !== el && other.contains(el)));

  outermost.sort((a, b) => {
    if (a === b) return 0;
    const pos = a.compareDocumentPosition(b);
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
    if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    return 0;
  });

  const turns: OutlineTurn[] = [];
  for (const element of outermost) {
    const textNode = element.querySelector<HTMLElement>('.query-text, [class*="query-text"], p') || element;
    const fullText = (textNode.textContent || '').replace(/\s+/g, ' ').trim();
    if (!fullText) continue;
    turns.push({
      index: turns.length + 1,
      label: summarizeTurnLabel(fullText),
      fullText,
      element
    });
  }
  return turns;
}

function ensureHighlightStyle(): void {
  if (document.getElementById(HIGHLIGHT_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = HIGHLIGHT_STYLE_ID;
  style.textContent = `
    .${HIGHLIGHT_CLASS} {
      outline: 2px solid #1a73e8 !important;
      outline-offset: 6px !important;
      border-radius: 12px !important;
      transition: outline-color 0.6s ease !important;
    }
  `;
  document.head.appendChild(style);
}

interface OutlineCallbacks {
  getConversationTitle?: () => string | undefined;
  onNotify?: (message: string) => void;
}

class ConversationOutlineController {
  private host: HTMLElement | null = null;
  private shadow: ShadowRoot | null = null;
  private observer: MutationObserver | null = null;
  private stopThemeObserver: (() => void) | null = null;
  private scanTimer: number | null = null;
  private isOpen = false;
  private filterQuery = '';
  private turns: OutlineTurn[] = [];
  private callbacks: OutlineCallbacks = {};

  public init(callbacks: OutlineCallbacks = {}): void {
    this.callbacks = callbacks;
    if (this.host) return;

    this.host = document.createElement('div');
    this.host.id = HOST_ID;
    this.host.style.position = 'fixed';
    this.host.style.top = '72px';
    this.host.style.right = '20px';
    this.host.style.zIndex = '2147483640';
    this.host.style.display = 'none';
    document.body.appendChild(this.host);

    this.shadow = this.host.attachShadow({ mode: 'open' });
    this.shadow.innerHTML = this.buildShellMarkup();
    this.bindEvents();

    this.stopThemeObserver = observeGeminiTheme((theme) => {
      if (this.host) this.host.dataset.gpTheme = theme;
    });

    this.observer = new MutationObserver((mutations) => {
      const relevant = mutations.some((m) => {
        if (m.target instanceof HTMLElement && m.target.closest(`#${HOST_ID}, #gemini-projects-host, #gemini-projects-overlay, #gp-prompt-picker-root, #gp-command-palette-host, #gp-slash-commands-host`)) {
          return false;
        }
        return m.addedNodes.length > 0 || m.removedNodes.length > 0;
      });
      if (relevant) this.scheduleRefresh();
    });
    this.observer.observe(document.body, { childList: true, subtree: true });

    window.addEventListener('popstate', () => this.scheduleRefresh(80));
    const nav = (window as Window & { navigation?: EventTarget }).navigation;
    nav?.addEventListener?.('currententrychange', () => {
      this.isOpen = false;
      this.filterQuery = '';
      this.scheduleRefresh(120);
    });

    this.scheduleRefresh(250);
  }

  public toggle(force?: boolean): void {
    const next = typeof force === 'boolean' ? force : !this.isOpen;
    this.refreshNow();
    if (next && this.turns.length === 0) {
      this.callbacks.onNotify?.('No conversation turns to outline yet');
      return;
    }
    this.isOpen = next;
    this.renderState();
    if (this.isOpen) {
      const input = this.shadow?.querySelector<HTMLInputElement>('.gp-outline-search');
      input?.focus();
    }
  }

  public isDrawerOpen(): boolean {
    return this.isOpen;
  }

  private scheduleRefresh(delay = 280): void {
    if (this.scanTimer !== null) return;
    this.scanTimer = window.setTimeout(() => {
      this.scanTimer = null;
      this.refreshNow();
    }, delay);
  }

  private refreshNow(): void {
    this.turns = collectOutlineTurns(document);
    if (this.turns.length < 2 && this.isOpen) {
      this.isOpen = false;
    }
    this.renderState();
  }

  private buildShellMarkup(): string {
    return `
      <style>
        ${SURFACE_THEME_CSS}
        :host {
          font-family: ${UI_FONT_STACK};
          color: var(--gp-text);
          --gp-accent: #1a73e8;
        }
        :host([data-gp-theme="dark"]) {
          --gp-accent: #8ab4f8;
        }
        .gp-outline-wrap {
          display: flex;
          flex-direction: column;
          align-items: flex-end;
          gap: 8px;
        }
        .gp-outline-pill {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          height: 34px;
          padding: 0 12px;
          border-radius: ${PILL_RADIUS};
          border: 1px solid var(--gp-border);
          background: var(--gp-surface);
          color: var(--gp-text);
          font-family: inherit;
          font-size: 12.5px;
          font-weight: 500;
          cursor: pointer;
          box-shadow: 0 4px 14px rgba(0, 0, 0, 0.14);
          transition: background-color 0.15s ease, transform 0.12s ease;
        }
        .gp-outline-pill:hover {
          background: var(--gp-hover);
        }
        .gp-outline-pill:active {
          transform: scale(0.97);
        }
        .gp-outline-count {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-width: 18px;
          height: 18px;
          padding: 0 5px;
          border-radius: ${PILL_RADIUS};
          background: color-mix(in srgb, var(--gp-accent) 16%, transparent);
          color: var(--gp-accent);
          font-size: 11px;
          font-weight: 600;
        }
        .gp-outline-drawer {
          width: 300px;
          max-height: min(62vh, 460px);
          display: none;
          flex-direction: column;
          border-radius: 16px;
          border: 1px solid var(--gp-border);
          background: var(--gp-surface);
          box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22);
          overflow: hidden;
        }
        .gp-outline-drawer[data-open="true"] {
          display: flex;
        }
        .gp-outline-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          padding: 10px 12px 8px;
          border-bottom: 1px solid var(--gp-border);
        }
        .gp-outline-title {
          font-size: 13px;
          font-weight: 600;
          color: var(--gp-text);
        }
        .gp-outline-actions {
          display: flex;
          align-items: center;
          gap: 2px;
        }
        .gp-outline-icon-btn {
          width: 28px;
          height: 28px;
          border: none;
          border-radius: 8px;
          background: transparent;
          color: var(--gp-muted);
          display: inline-flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
        }
        .gp-outline-icon-btn:hover {
          background: var(--gp-hover);
          color: var(--gp-text);
        }
        .gp-outline-search-wrap {
          padding: 8px 10px 6px;
        }
        .gp-outline-search {
          width: 100%;
          box-sizing: border-box;
          height: 30px;
          padding: 0 10px;
          border-radius: 8px;
          border: 1px solid var(--gp-border);
          background: var(--gp-input-bg, transparent);
          color: var(--gp-text);
          font-family: inherit;
          font-size: 12.5px;
          outline: none;
        }
        .gp-outline-search:focus {
          border-color: var(--gp-accent);
        }
        .gp-outline-list {
          overflow-y: auto;
          padding: 4px 6px 8px;
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .gp-outline-item {
          display: flex;
          align-items: flex-start;
          gap: 8px;
          width: 100%;
          padding: 7px 8px;
          border: none;
          border-radius: 10px;
          background: transparent;
          color: var(--gp-text);
          font-family: inherit;
          font-size: 12.5px;
          line-height: 1.35;
          text-align: left;
          cursor: pointer;
        }
        .gp-outline-item:hover {
          background: var(--gp-hover);
        }
        .gp-outline-num {
          flex: 0 0 auto;
          min-width: 18px;
          font-size: 11px;
          font-weight: 600;
          color: var(--gp-muted);
          padding-top: 1px;
        }
        .gp-outline-text {
          flex: 1 1 auto;
          overflow: hidden;
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
        }
        .gp-outline-empty {
          padding: 16px 10px;
          text-align: center;
          font-size: 12px;
          color: var(--gp-muted);
        }
      </style>
      <div class="gp-outline-wrap">
        <button type="button" class="gp-outline-pill" data-action="toggle" aria-label="Conversation outline" title="Conversation outline">
          ${renderUiIcon('list', 15)}
          <span>Outline</span>
          <span class="gp-outline-count">0</span>
        </button>
        <div class="gp-outline-drawer" data-open="false" role="region" aria-label="Conversation Outline">
          <div class="gp-outline-head">
            <span class="gp-outline-title">Conversation Outline</span>
            <div class="gp-outline-actions">
              <button type="button" class="gp-outline-icon-btn" data-action="jump-top" title="Jump to first turn" aria-label="Jump to first turn">${renderUiIcon('chevronUp', 16)}</button>
              <button type="button" class="gp-outline-icon-btn" data-action="jump-bottom" title="Jump to latest turn" aria-label="Jump to latest turn">${renderUiIcon('chevronDown', 16)}</button>
              <button type="button" class="gp-outline-icon-btn" data-action="fold-all" title="Fold all responses" aria-label="Fold all responses">${renderUiIcon('foldVertical', 16)}</button>
              <button type="button" class="gp-outline-icon-btn" data-action="expand-all" title="Expand all responses" aria-label="Expand all responses">${renderUiIcon('unfoldVertical', 16)}</button>
              <button type="button" class="gp-outline-icon-btn" data-action="export-md" title="Export Markdown (.md / .zip with images)" aria-label="Export Markdown">${renderUiIcon('fileDown', 16)}</button>
              <button type="button" class="gp-outline-icon-btn" data-action="export-pdf" title="Export PDF (.pdf)" aria-label="Export PDF">${renderUiIcon('download', 16)}</button>
              <button type="button" class="gp-outline-icon-btn" data-action="close" title="Close outline" aria-label="Close outline">${renderUiIcon('x', 16)}</button>
            </div>
          </div>
          <div class="gp-outline-search-wrap">
            <input type="text" class="gp-outline-search" placeholder="Filter turns..." aria-label="Filter conversation turns" />
          </div>
          <div class="gp-outline-list"></div>
        </div>
      </div>
    `;
  }

  private bindEvents(): void {
    if (!this.shadow) return;
    this.shadow.addEventListener('click', (event) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-action], [data-turn-index]');
      if (!target) return;
      const action = target.dataset.action;
      if (action === 'toggle') {
        this.toggle();
        return;
      }
      if (action === 'close') {
        this.isOpen = false;
        this.renderState();
        return;
      }
      if (action === 'jump-top' || action === 'jump-bottom') {
        const targetTurn = action === 'jump-top' ? this.turns[0] : this.turns[this.turns.length - 1];
        if (targetTurn?.element.isConnected) {
          ensureHighlightStyle();
          targetTurn.element.scrollIntoView({
            behavior: shouldAnimateMotion() ? 'smooth' : 'auto',
            block: 'center'
          });
          targetTurn.element.classList.add(HIGHLIGHT_CLASS);
          window.setTimeout(() => targetTurn.element.classList.remove(HIGHLIGHT_CLASS), 1200);
        }
        return;
      }
      if (action === 'fold-all') {
        void setAllResponsesFolded(true).then((count) => {
          this.callbacks.onNotify?.(count > 0 ? `Folded ${count} responses` : 'No foldable responses');
        });
        return;
      }
      if (action === 'expand-all') {
        void setAllResponsesFolded(false).then((count) => {
          this.callbacks.onNotify?.(count > 0 ? `Expanded ${count} responses` : 'No responses to expand');
        });
        return;
      }
      if (action === 'export-md') {
        void downloadCurrentConversationMarkdown(this.callbacks.getConversationTitle?.()).then((result) => {
          if (result.ok) {
            const suffix = result.packagedAsZip && result.imageCount > 0 ? ` (${result.imageCount} image${result.imageCount === 1 ? '' : 's'})` : '';
            this.callbacks.onNotify?.(`Exported ${result.filename}${suffix}`);
          } else {
            this.callbacks.onNotify?.(result.error || 'Export failed');
          }
        });
        return;
      }
      if (action === 'export-pdf') {
        void exportCurrentConversationPdf(this.callbacks.getConversationTitle?.()).then((result) => {
          this.callbacks.onNotify?.(result.ok ? 'Opened PDF print dialog' : (result.error || 'PDF export failed'));
        });
        return;
      }
      const index = Number(target.dataset.turnIndex);
      if (Number.isFinite(index)) {
        const turn = this.turns.find((item) => item.index === index);
        if (turn?.element.isConnected) {
          ensureHighlightStyle();
          turn.element.scrollIntoView({
            behavior: shouldAnimateMotion() ? 'smooth' : 'auto',
            block: 'center'
          });
          turn.element.classList.add(HIGHLIGHT_CLASS);
          window.setTimeout(() => turn.element.classList.remove(HIGHLIGHT_CLASS), 1200);
        }
      }
    });

    const input = this.shadow.querySelector<HTMLInputElement>('.gp-outline-search');
    input?.addEventListener('input', () => {
      this.filterQuery = input.value;
      this.renderTurnList();
    });
    input?.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.isOpen = false;
        this.renderState();
      }
    });

    document.addEventListener('mousedown', (event) => {
      if (!this.isOpen || !this.host) return;
      if (!event.composedPath().includes(this.host)) {
        this.isOpen = false;
        this.renderState();
      }
    });
  }

  private renderState(): void {
    if (!this.host || !this.shadow) return;
    const shouldShow = this.turns.length >= 2 || this.isOpen;
    this.host.style.display = shouldShow ? 'block' : 'none';
    if (!shouldShow) return;

    const countEl = this.shadow.querySelector<HTMLElement>('.gp-outline-count');
    if (countEl) countEl.textContent = String(this.turns.length);

    const drawer = this.shadow.querySelector<HTMLElement>('.gp-outline-drawer');
    if (drawer) drawer.dataset.open = this.isOpen ? 'true' : 'false';

    if (this.isOpen) {
      const counts = getResponseFoldingCounts();
      const foldBtn = this.shadow.querySelector<HTMLButtonElement>('[data-action="fold-all"]');
      const expandBtn = this.shadow.querySelector<HTMLButtonElement>('[data-action="expand-all"]');
      if (foldBtn) foldBtn.title = counts.total ? `Fold all (${counts.total})` : 'Fold all responses';
      if (expandBtn) expandBtn.title = counts.folded ? `Expand all (${counts.folded} folded)` : 'Expand all responses';
      this.renderTurnList();
    }
  }

  private renderTurnList(): void {
    const listEl = this.shadow?.querySelector<HTMLElement>('.gp-outline-list');
    if (!listEl) return;
    const filtered = filterOutlineTurns(this.turns, this.filterQuery);
    listEl.innerHTML = '';
    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'gp-outline-empty';
      empty.textContent = 'No matching turns';
      listEl.appendChild(empty);
      return;
    }
    for (const turn of filtered) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gp-outline-item';
      btn.dataset.turnIndex = String(turn.index);
      btn.title = turn.fullText;

      const num = document.createElement('span');
      num.className = 'gp-outline-num';
      num.textContent = `${turn.index}.`;

      const text = document.createElement('span');
      text.className = 'gp-outline-text';
      text.textContent = turn.label;

      btn.append(num, text);
      listEl.appendChild(btn);
    }
  }
}

const outlineController = new ConversationOutlineController();

export function initConversationOutline(callbacks?: OutlineCallbacks): void {
  outlineController.init(callbacks);
}

export function toggleConversationOutline(force?: boolean): void {
  outlineController.toggle(force);
}

export function isConversationOutlineOpen(): boolean {
  return outlineController.isDrawerOpen();
}
