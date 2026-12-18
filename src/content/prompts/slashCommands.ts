import { extractPromptVariables } from '../../shared/prompts';
import { Prompt, promptStore } from './store';
import { captureComposer, findComposer, getComposerPlainText, insertPrompt } from './composer';
import { promptForTemplateVariables } from './variableModal';
import { SURFACE_THEME_CSS } from '../ui/surfaceTheme';
import { observeGeminiTheme } from '../ui/theme';
import { UI_FONT_STACK } from '../ui/typography';
import { renderUiIcon } from '../ui/uiIcons';

const HOST_ID = 'gp-slash-commands-host';

export interface SlashQueryMatch {
  query: string;
  startOffset: number;
  tokenLength: number;
}

export function extractSlashCommandQuery(textBeforeCursor: string): SlashQueryMatch | null {
  if (!textBeforeCursor) return null;
  const match = /(?:^|[\s\n])(\/([^\s/]{0,40}))$/.exec(textBeforeCursor);
  if (!match) return null;
  const fullToken = match[1];
  const query = match[2] ?? '';
  return {
    query,
    startOffset: textBeforeCursor.length - fullToken.length,
    tokenLength: fullToken.length
  };
}

export function filterSlashPrompts(prompts: readonly Prompt[], query: string, limit = 8): Prompt[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    const sorted = [...prompts].sort((a, b) => {
      const favDiff = Number(Boolean(b.isFavorite)) - Number(Boolean(a.isFavorite));
      if (favDiff !== 0) return favDiff;
      return b.lastUsedAt - a.lastUsedAt || b.updatedAt - a.updatedAt;
    });
    return sorted.slice(0, limit);
  }
  const scored = prompts
    .map((prompt) => {
      const shortcut = (prompt.shortcut || '').toLowerCase();
      const title = prompt.title.toLowerCase();
      const category = (prompt.category || '').toLowerCase();
      const tags = (prompt.tags || []).map((t) => t.toLowerCase());
      const content = prompt.content.toLowerCase();
      let score = 0;
      if (shortcut && shortcut === needle) score = 120;
      else if (title === needle) score = 105;
      else if (shortcut && shortcut.startsWith(needle)) score = 95;
      else if (title.startsWith(needle)) score = 80;
      else if (title.includes(needle)) score = 55;
      else if (tags.some((t) => t === needle || t.startsWith(needle))) score = 48;
      else if (category && category.includes(needle)) score = 40;
      else if (content.includes(needle)) score = 20;
      if (score > 0 && prompt.isFavorite) score += 5;
      return { prompt, score };
    })
    .filter((item) => item.score > 0);
  scored.sort((a, b) => b.score - a.score || b.prompt.lastUsedAt - a.prompt.lastUsedAt || b.prompt.updatedAt - a.prompt.updatedAt);
  return scored.slice(0, limit).map((item) => item.prompt);
}

function getTextBeforeCursorInComposer(composer: HTMLElement): string | null {
  if (composer instanceof HTMLTextAreaElement) {
    if (composer.selectionStart !== composer.selectionEnd) return null;
    return composer.value.slice(0, composer.selectionStart);
  }
  const selection = window.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!range.collapsed || !composer.contains(range.commonAncestorContainer)) return null;
  const prefix = document.createRange();
  prefix.selectNodeContents(composer);
  prefix.setEnd(range.startContainer, range.startOffset);
  return prefix.toString().replace(/[\u200B\uFEFF]/g, '');
}

function selectRangeByTextOffsets(composer: HTMLElement, start: number, end: number): boolean {
  if (composer instanceof HTMLTextAreaElement) {
    composer.focus({ preventScroll: true });
    composer.setSelectionRange(start, end);
    return true;
  }
  const walker = document.createTreeWalker(composer, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let offset = 0;
  let hasStart = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = (node.nodeValue || '').replace(/[\u200B\uFEFF]/g, '');
    const nextOffset = offset + value.length;
    if (!hasStart && start <= nextOffset) {
      range.setStart(node, Math.max(0, start - offset));
      hasStart = true;
    }
    if (hasStart && end <= nextOffset) {
      range.setEnd(node, Math.max(0, end - offset));
      const selection = window.getSelection();
      if (!selection) return false;
      selection.removeAllRanges();
      selection.addRange(range);
      return true;
    }
    offset = nextOffset;
  }
  return false;
}

export function insertPromptDirectly(prompt: Prompt): boolean {
  const composer = findComposer();
  if (!composer) return false;
  composer.focus({ preventScroll: true });
  const session = captureComposer(composer, false);
  if (extractPromptVariables(prompt.content).length > 0) {
    void promptForTemplateVariables(prompt.title, prompt.content).then((filled) => {
      if (filled === null) return;
      if (insertPrompt(session, filled)) {
        void promptStore.trackUsage(prompt.id).catch(() => undefined);
      }
    });
    return true;
  }
  const ok = insertPrompt(session, prompt.content);
  if (ok) {
    void promptStore.trackUsage(prompt.id).catch(() => undefined);
  }
  return ok;
}

class SlashCommandsController {
  private host: HTMLElement | null = null;
  private shadow: ShadowRoot | null = null;
  private installed = false;
  private visible = false;
  private activeIndex = 0;
  private items: Prompt[] = [];
  private activeComposer: HTMLElement | null = null;
  private activeMatch: SlashQueryMatch | null = null;
  private composing = false;
  private onOpenLibrary: (() => void) | null = null;

  public install(options: { onOpenLibrary?: () => void } = {}): void {
    this.onOpenLibrary = options.onOpenLibrary ?? null;
    if (this.installed) return;
    this.installed = true;

    this.host = document.createElement('div');
    this.host.id = HOST_ID;
    this.host.style.position = 'fixed';
    this.host.style.zIndex = '2147483646';
    this.host.style.display = 'none';
    document.body.appendChild(this.host);

    this.shadow = this.host.attachShadow({ mode: 'open' });
    this.shadow.innerHTML = this.buildMarkup();
    this.bindShadowEvents();

    observeGeminiTheme((theme) => {
      if (this.host) this.host.dataset.gpTheme = theme;
    });

    promptStore.subscribe(() => {
      if (this.visible) this.updateFromComposer();
    });

    document.addEventListener('compositionstart', () => {
      this.composing = true;
      this.close();
    }, true);
    document.addEventListener('compositionend', () => {
      this.composing = false;
      this.updateFromComposer();
    }, true);

    document.addEventListener('input', () => {
      if (!this.composing) this.updateFromComposer();
    }, true);

    document.addEventListener('keyup', (event) => {
      if (this.composing) return;
      if (['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(event.key)) return;
      this.updateFromComposer();
    }, true);

    document.addEventListener('keydown', (event) => {
      if (!this.visible || this.composing || event.isComposing) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        if (this.items.length) {
          this.activeIndex = (this.activeIndex + 1) % this.items.length;
          this.renderList();
        }
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        if (this.items.length) {
          this.activeIndex = (this.activeIndex - 1 + this.items.length) % this.items.length;
          this.renderList();
        }
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        const selected = this.items[this.activeIndex];
        if (!selected) return;
        event.preventDefault();
        event.stopPropagation();
        this.applyPrompt(selected);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.close();
      }
    }, true);

    document.addEventListener('mousedown', (event) => {
      if (!this.visible || !this.host) return;
      const path = event.composedPath();
      if (!path.includes(this.host) && !(this.activeComposer && path.includes(this.activeComposer))) {
        this.close();
      }
    }, true);
  }

  public isOpen(): boolean {
    return this.visible;
  }

  public close(): void {
    this.visible = false;
    this.activeMatch = null;
    if (this.host) this.host.style.display = 'none';
  }

  private buildMarkup(): string {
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
        .gp-slash-pop {
          width: min(380px, calc(100vw - 32px));
          border-radius: 14px;
          border: 1px solid var(--gp-border);
          background: var(--gp-surface);
          box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22);
          overflow: hidden;
        }
        .gp-slash-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 7px 12px;
          border-bottom: 1px solid var(--gp-border);
          font-size: 11.5px;
          color: var(--gp-muted);
        }
        .gp-slash-head-title {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          font-weight: 600;
          color: var(--gp-text);
        }
        .gp-slash-lib-btn {
          border: none;
          background: transparent;
          color: var(--gp-accent);
          font-family: inherit;
          font-size: 11.5px;
          font-weight: 500;
          cursor: pointer;
          padding: 2px 6px;
          border-radius: 6px;
        }
        .gp-slash-lib-btn:hover {
          background: var(--gp-hover);
        }
        .gp-slash-list {
          max-height: 260px;
          overflow-y: auto;
          padding: 4px;
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .gp-slash-item {
          width: 100%;
          border: none;
          border-radius: 10px;
          background: transparent;
          color: var(--gp-text);
          padding: 8px 10px;
          text-align: left;
          font-family: inherit;
          cursor: pointer;
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .gp-slash-item[data-active="true"],
        .gp-slash-item:hover {
          background: var(--gp-hover);
        }
        .gp-slash-item[data-active="true"] {
          box-shadow: inset 2px 0 0 var(--gp-accent);
        }
        .gp-slash-item-row {
          display: flex;
          align-items: center;
          gap: 6px;
          min-width: 0;
        }
        .gp-slash-item-title {
          font-size: 13px;
          font-weight: 600;
          color: var(--gp-text);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .gp-slash-badge {
          flex-shrink: 0;
          font-size: 10.5px;
          font-weight: 600;
          padding: 1px 6px;
          border-radius: 999px;
          background: color-mix(in srgb, var(--gp-accent) 14%, transparent);
          color: var(--gp-accent);
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        }
        .gp-slash-cat {
          flex-shrink: 0;
          font-size: 10.5px;
          padding: 1px 6px;
          border-radius: 999px;
          background: var(--gp-hover);
          color: var(--gp-muted);
        }
        .gp-slash-item-preview {
          font-size: 11.5px;
          color: var(--gp-muted);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .gp-slash-empty {
          padding: 14px 12px;
          font-size: 12px;
          color: var(--gp-muted);
          text-align: center;
        }
        .gp-slash-foot {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 6px 12px;
          border-top: 1px solid var(--gp-border);
          font-size: 11px;
          color: var(--gp-muted);
        }
      </style>
      <div class="gp-slash-pop" role="listbox" aria-label="Slash prompt suggestions">
        <div class="gp-slash-head">
          <span class="gp-slash-head-title">${renderUiIcon('messageSquareText', 14)} Slash Prompts</span>
          <button type="button" class="gp-slash-lib-btn" data-action="open-library">Manage library</button>
        </div>
        <div class="gp-slash-list"></div>
        <div class="gp-slash-foot">
          <span>↑↓ navigate · Enter / Tab insert · Esc close</span>
        </div>
      </div>
    `;
  }

  private bindShadowEvents(): void {
    if (!this.shadow) return;
    this.shadow.addEventListener('mousedown', (event) => {
      // Keep composer focus & selection intact while clicking a suggestion.
      event.preventDefault();
    });
    this.shadow.addEventListener('click', (event) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-prompt-id], [data-action]');
      if (!target) return;
      if (target.dataset.action === 'open-library') {
        this.close();
        this.onOpenLibrary?.();
        return;
      }
      const promptId = target.dataset.promptId;
      const prompt = this.items.find((item) => item.id === promptId);
      if (prompt) this.applyPrompt(prompt);
    });
  }

  private updateFromComposer(): void {
    const composer = findComposer();
    if (!composer || !composer.contains(document.activeElement)) {
      this.close();
      return;
    }
    const beforeCursor = getTextBeforeCursorInComposer(composer);
    const match = beforeCursor ? extractSlashCommandQuery(beforeCursor) : null;
    if (!match) {
      this.close();
      return;
    }

    this.activeComposer = composer;
    this.activeMatch = match;

    const allPrompts = promptStore.getAll();
    if (!allPrompts.length) {
      void promptStore.refresh().catch(() => undefined);
    }

    this.items = filterSlashPrompts(allPrompts, match.query, 8);
    this.activeIndex = 0;
    this.visible = true;
    this.positionAboveComposer(composer);
    this.renderList();
  }

  private positionAboveComposer(composer: HTMLElement): void {
    if (!this.host) return;
    const rect = composer.getBoundingClientRect();
    const width = Math.min(380, window.innerWidth - 32);
    const left = Math.max(16, Math.min(rect.left, window.innerWidth - width - 16));
    const bottom = Math.max(16, window.innerHeight - rect.top + 8);
    this.host.style.left = `${Math.round(left)}px`;
    this.host.style.bottom = `${Math.round(bottom)}px`;
    this.host.style.top = 'auto';
    this.host.style.display = 'block';
  }

  private renderList(): void {
    const listEl = this.shadow?.querySelector<HTMLElement>('.gp-slash-list');
    if (!listEl) return;
    listEl.innerHTML = '';
    if (!this.items.length) {
      const empty = document.createElement('div');
      empty.className = 'gp-slash-empty';
      empty.textContent = this.activeMatch?.query
        ? `No prompts matching "/${this.activeMatch.query}"`
        : 'No saved prompts yet';
      listEl.appendChild(empty);
      return;
    }
    this.items.forEach((prompt, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gp-slash-item';
      btn.dataset.promptId = prompt.id;
      btn.dataset.active = idx === this.activeIndex ? 'true' : 'false';

      const row = document.createElement('div');
      row.className = 'gp-slash-item-row';
      const title = document.createElement('div');
      title.className = 'gp-slash-item-title';
      title.textContent = `${prompt.isFavorite ? '★ ' : ''}${prompt.title}`;
      row.appendChild(title);
      if (prompt.shortcut) {
        const badge = document.createElement('span');
        badge.className = 'gp-slash-badge';
        badge.textContent = `/${prompt.shortcut}`;
        row.appendChild(badge);
      }
      if (prompt.category) {
        const cat = document.createElement('span');
        cat.className = 'gp-slash-cat';
        cat.textContent = prompt.category;
        row.appendChild(cat);
      }

      const preview = document.createElement('div');
      preview.className = 'gp-slash-item-preview';
      preview.textContent = prompt.content.replace(/\s+/g, ' ').trim();

      btn.append(row, preview);
      listEl.appendChild(btn);
    });
  }

  private applyPrompt(prompt: Prompt): void {
    const composer = this.activeComposer;
    const match = this.activeMatch;
    this.close();
    if (!composer || !composer.isConnected || !match) return;

    const selectSlashToken = () => {
      const wholeText = getComposerPlainText(composer);
      const isWholeSlash = wholeText.trim() === `/${match.query}`;
      if (isWholeSlash) {
        if (composer instanceof HTMLTextAreaElement) {
          composer.focus({ preventScroll: true });
          composer.select();
        } else {
          composer.focus({ preventScroll: true });
          const selection = window.getSelection();
          if (selection) {
            const range = document.createRange();
            range.selectNodeContents(composer);
            selection.removeAllRanges();
            selection.addRange(range);
          }
        }
      } else {
        selectRangeByTextOffsets(composer, match.startOffset, match.startOffset + match.tokenLength);
      }
    };

    const doInsert = (text: string) => {
      if (!composer.isConnected) return;
      selectSlashToken();
      const session = captureComposer(composer, false);
      const inserted = insertPrompt(session, text);
      if (inserted) {
        void promptStore.trackUsage(prompt.id).catch(() => undefined);
      }
    };

    if (extractPromptVariables(prompt.content).length > 0) {
      void promptForTemplateVariables(prompt.title, prompt.content).then((filled) => {
        if (filled !== null) doInsert(filled);
      });
      return;
    }
    doInsert(prompt.content);
  }
}

const slashController = new SlashCommandsController();

export function initSlashCommands(options?: { onOpenLibrary?: () => void }): void {
  slashController.install(options);
}

export function isSlashCommandsOpen(): boolean {
  return slashController.isOpen();
}
