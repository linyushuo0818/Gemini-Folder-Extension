import type { ChatRef, Project } from '../../shared/types';
import type { Prompt } from '../prompts/store';
import { SURFACE_THEME_CSS } from './surfaceTheme';
import { observeGeminiTheme } from './theme';
import { UI_FONT_STACK } from './typography';
import { renderUiIcon, UiIconName } from './uiIcons';

const HOST_ID = 'gp-command-palette-host';

export type CommandItemKind = 'action' | 'project' | 'chat' | 'prompt';

export interface CommandPaletteItem {
  id: string;
  kind: CommandItemKind;
  title: string;
  subtitle?: string;
  keywords?: string;
  icon: UiIconName;
  onSelect: () => void;
}

export function scoreCommandMatch(
  query: string,
  title: string,
  subtitle = '',
  keywords = ''
): number {
  const needle = query.trim().toLowerCase();
  if (!needle) return 1;
  const t = title.toLowerCase();
  const s = subtitle.toLowerCase();
  const k = keywords.toLowerCase();

  if (t === needle) return 120;
  if (t.startsWith(needle)) return 90;
  if (t.includes(needle)) return 65;
  if (s.includes(needle)) return 40;
  if (k.includes(needle)) return 30;

  const tokens = needle.split(/\s+/).filter(Boolean);
  if (tokens.length > 1) {
    const haystack = `${t} ${s} ${k}`;
    if (tokens.every((token) => haystack.includes(token))) return 45;
  }
  return 0;
}

export function filterCommandItems<T extends Pick<CommandPaletteItem, 'title' | 'subtitle' | 'keywords'>>(
  items: readonly T[],
  query: string,
  limit = 40
): T[] {
  const needle = query.trim();
  if (!needle) return items.slice(0, limit);
  const scored = items
    .map((item, idx) => ({
      item,
      idx,
      score: scoreCommandMatch(needle, item.title, item.subtitle, item.keywords)
    }))
    .filter((entry) => entry.score > 0);
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.slice(0, limit).map((entry) => entry.item);
}

export interface CommandPaletteDeps {
  getProjects: () => Project[];
  getChats: () => ChatRef[];
  getPrompts: () => Prompt[];
  onOpenChat: (chat: ChatRef) => void;
  onSelectProject: (project: Project) => void;
  onNewChatInProject: (project: Project) => void;
  onInsertPrompt: (prompt: Prompt) => void;
  onCreateProject: () => void;
  onExportMarkdown: () => void;
  onExportPdf: () => void;
  onCopyMarkdown: () => void;
  onFoldAll: () => void;
  onExpandAll: () => void;
  onToggleOutline: () => void;
  onOpenPromptLibrary: () => void;
  onOpenShortcuts?: () => void;
  isBlocked?: () => boolean;
}

class CommandPaletteController {
  private host: HTMLElement | null = null;
  private shadow: ShadowRoot | null = null;
  private deps: CommandPaletteDeps | null = null;
  private visible = false;
  private query = '';
  private activeIndex = 0;
  private visibleItems: CommandPaletteItem[] = [];
  private shortcutBound = false;

  public init(deps: CommandPaletteDeps): void {
    this.deps = deps;
    if (!this.host) {
      this.host = document.createElement('div');
      this.host.id = HOST_ID;
      this.host.style.position = 'fixed';
      this.host.style.inset = '0';
      this.host.style.zIndex = '2147483647';
      this.host.style.display = 'none';
      document.body.appendChild(this.host);

      this.shadow = this.host.attachShadow({ mode: 'open' });
      this.shadow.innerHTML = this.buildMarkup();
      this.bindShadowEvents();

      observeGeminiTheme((theme) => {
        if (this.host) this.host.dataset.gpTheme = theme;
      });
    }

    if (!this.shortcutBound) {
      this.shortcutBound = true;
      document.addEventListener('keydown', (event) => {
        const isTrigger =
          ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') ||
          (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'k');
        if (!isTrigger) return;
        if (this.deps?.isBlocked?.() && !this.visible) return;
        event.preventDefault();
        event.stopPropagation();
        this.toggle();
      }, true);
    }
  }

  public isOpen(): boolean {
    return this.visible;
  }

  public open(): void {
    if (!this.host || !this.shadow || !this.deps) return;
    this.visible = true;
    this.query = '';
    this.activeIndex = 0;
    this.host.style.display = 'block';
    const input = this.shadow.querySelector<HTMLInputElement>('.gp-cp-input');
    if (input) {
      input.value = '';
      input.focus();
    }
    this.refreshItems();
  }

  public close(): void {
    if (!this.visible) return;
    this.visible = false;
    if (this.host) this.host.style.display = 'none';
  }

  public toggle(): void {
    if (this.visible) this.close();
    else this.open();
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
        .gp-cp-backdrop {
          position: fixed;
          inset: 0;
          background: rgba(0, 0, 0, 0.36);
          backdrop-filter: blur(2px);
          display: flex;
          align-items: flex-start;
          justify-content: center;
          padding-top: min(14vh, 110px);
        }
        .gp-cp-dialog {
          width: min(580px, calc(100vw - 32px));
          max-height: min(70vh, 520px);
          display: flex;
          flex-direction: column;
          border-radius: 18px;
          border: 1px solid var(--gp-border);
          background: var(--gp-surface);
          box-shadow: 0 20px 54px rgba(0, 0, 0, 0.32);
          overflow: hidden;
        }
        .gp-cp-search {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 12px 16px;
          border-bottom: 1px solid var(--gp-border);
          color: var(--gp-muted);
        }
        .gp-cp-input {
          flex: 1 1 auto;
          border: none;
          outline: none;
          background: transparent;
          color: var(--gp-text);
          font-family: inherit;
          font-size: 15px;
        }
        .gp-cp-kbd {
          font-size: 11px;
          padding: 2px 6px;
          border-radius: 6px;
          border: 1px solid var(--gp-border);
          color: var(--gp-muted);
        }
        .gp-cp-results {
          overflow-y: auto;
          padding: 8px;
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .gp-cp-group {
          padding: 8px 10px 4px;
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.04em;
          text-transform: uppercase;
          color: var(--gp-muted);
        }
        .gp-cp-item {
          display: flex;
          align-items: center;
          gap: 10px;
          width: 100%;
          padding: 9px 10px;
          border: none;
          border-radius: 10px;
          background: transparent;
          color: var(--gp-text);
          font-family: inherit;
          text-align: left;
          cursor: pointer;
        }
        .gp-cp-item[data-active="true"],
        .gp-cp-item:hover {
          background: var(--gp-hover);
        }
        .gp-cp-item[data-active="true"] {
          box-shadow: inset 2.5px 0 0 var(--gp-accent);
        }
        .gp-cp-icon {
          flex: 0 0 auto;
          color: var(--gp-muted);
          display: inline-flex;
        }
        .gp-cp-body {
          flex: 1 1 auto;
          min-width: 0;
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .gp-cp-title {
          font-size: 13.5px;
          font-weight: 500;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .gp-cp-sub {
          font-size: 11.5px;
          color: var(--gp-muted);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .gp-cp-badge {
          flex: 0 0 auto;
          font-size: 11px;
          padding: 2px 7px;
          border-radius: 999px;
          background: color-mix(in srgb, var(--gp-accent) 12%, transparent);
          color: var(--gp-accent);
          font-weight: 500;
        }
        .gp-cp-empty {
          padding: 28px 16px;
          text-align: center;
          font-size: 13px;
          color: var(--gp-muted);
        }
        .gp-cp-foot {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 8px 14px;
          border-top: 1px solid var(--gp-border);
          font-size: 11.5px;
          color: var(--gp-muted);
        }
      </style>
      <div class="gp-cp-backdrop" data-action="backdrop">
        <div class="gp-cp-dialog" role="dialog" aria-modal="true" aria-label="Command Palette">
          <div class="gp-cp-search">
            ${renderUiIcon('search', 18)}
            <input type="text" class="gp-cp-input" placeholder="Search chats, folders, prompts, or actions..." aria-label="Search command palette" />
            <span class="gp-cp-kbd">Esc</span>
          </div>
          <div class="gp-cp-results" role="listbox"></div>
          <div class="gp-cp-foot">
            <span>↑↓ navigate · Enter run · Esc close</span>
            <span>Ctrl+K / Alt+K</span>
          </div>
        </div>
      </div>
    `;
  }

  private bindShadowEvents(): void {
    if (!this.shadow) return;
    const input = this.shadow.querySelector<HTMLInputElement>('.gp-cp-input');
    input?.addEventListener('input', () => {
      this.query = input.value;
      this.activeIndex = 0;
      this.refreshItems();
    });

    this.shadow.addEventListener('keydown', (rawEvent) => {
      const event = rawEvent as KeyboardEvent;
      if (!this.visible) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.close();
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (this.visibleItems.length) {
          this.activeIndex = (this.activeIndex + 1) % this.visibleItems.length;
          this.renderResults();
        }
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (this.visibleItems.length) {
          this.activeIndex = (this.activeIndex - 1 + this.visibleItems.length) % this.visibleItems.length;
          this.renderResults();
        }
        return;
      }
      if (event.key === 'Enter') {
        const selected = this.visibleItems[this.activeIndex];
        if (!selected) return;
        event.preventDefault();
        this.close();
        selected.onSelect();
      }
    });

    this.shadow.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      if (target?.dataset.action === 'backdrop') {
        this.close();
        return;
      }
      const itemBtn = target?.closest<HTMLElement>('[data-item-index]');
      if (!itemBtn) return;
      const idx = Number(itemBtn.dataset.itemIndex);
      const item = this.visibleItems[idx];
      if (!item) return;
      this.close();
      item.onSelect();
    });
  }

  private buildAllItems(): CommandPaletteItem[] {
    if (!this.deps) return [];
    const deps = this.deps;
    const projects = deps.getProjects();
    const projectMap = new Map(projects.map((p) => [p.id, p]));
    const chats = deps.getChats();
    const prompts = deps.getPrompts();

    const actions: CommandPaletteItem[] = [
      {
        id: 'action:new-project',
        kind: 'action',
        title: 'New folder',
        subtitle: 'Create a new project folder',
        keywords: 'create folder project add',
        icon: 'folderPlus',
        onSelect: () => deps.onCreateProject()
      },
      {
        id: 'action:export-md',
        kind: 'action',
        title: 'Export conversation to Markdown (.md / .zip)',
        subtitle: 'Download as .md, or .zip with embedded images',
        keywords: 'download save markdown export md zip images',
        icon: 'fileDown',
        onSelect: () => deps.onExportMarkdown()
      },
      {
        id: 'action:export-pdf',
        kind: 'action',
        title: 'Export conversation to PDF (.pdf)',
        subtitle: 'Open polished printable PDF with embedded images',
        keywords: 'download save pdf print export document',
        icon: 'download',
        onSelect: () => deps.onExportPdf()
      },
      {
        id: 'action:copy-md',
        kind: 'action',
        title: 'Copy conversation as Markdown',
        subtitle: 'Copy current conversation to clipboard',
        keywords: 'clipboard copy markdown md',
        icon: 'copy',
        onSelect: () => deps.onCopyMarkdown()
      },
      {
        id: 'action:toggle-outline',
        kind: 'action',
        title: 'Toggle conversation outline',
        subtitle: 'Jump between turns in the current chat',
        keywords: 'minimap outline jump turns toc',
        icon: 'list',
        onSelect: () => deps.onToggleOutline()
      },
      {
        id: 'action:fold-all',
        kind: 'action',
        title: 'Fold all responses',
        subtitle: 'Collapse all long Gemini replies in this chat',
        keywords: 'collapse fold responses',
        icon: 'foldVertical',
        onSelect: () => deps.onFoldAll()
      },
      {
        id: 'action:expand-all',
        kind: 'action',
        title: 'Expand all responses',
        subtitle: 'Expand all collapsed Gemini replies in this chat',
        keywords: 'unfold expand responses',
        icon: 'unfoldVertical',
        onSelect: () => deps.onExpandAll()
      },
      {
        id: 'action:open-prompts',
        kind: 'action',
        title: 'Open Prompt Library',
        subtitle: 'Browse, create, or edit saved prompts',
        keywords: 'prompts templates slash library',
        icon: 'messageSquareText',
        onSelect: () => deps.onOpenPromptLibrary()
      },
      {
        id: 'action:shortcuts',
        kind: 'action',
        title: 'Keyboard shortcuts & tips',
        subtitle: 'View all productivity shortcuts and gestures',
        keywords: 'help keys hotkeys shortcuts cheat sheet',
        icon: 'helpCircle',
        onSelect: () => deps.onOpenShortcuts?.()
      }
    ];

    const projectItems: CommandPaletteItem[] = projects.flatMap((project) => [
      {
        id: `project:open:${project.id}`,
        kind: 'project' as const,
        title: project.name,
        subtitle: 'Toggle folder in sidebar',
        keywords: `folder project ${project.name}`,
        icon: 'sparkles' as UiIconName,
        onSelect: () => deps.onSelectProject(project)
      },
      {
        id: `project:newchat:${project.id}`,
        kind: 'action' as const,
        title: `New chat in ${project.name}`,
        subtitle: 'Start a fresh Gemini chat assigned to this folder',
        keywords: `new chat folder ${project.name}`,
        icon: 'plus' as UiIconName,
        onSelect: () => deps.onNewChatInProject(project)
      }
    ]);

    const chatItems: CommandPaletteItem[] = chats
      .filter((chat) => Boolean(chat.title?.trim()))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((chat) => {
        const folderName = chat.projectId ? projectMap.get(chat.projectId)?.name : undefined;
        return {
          id: `chat:${chat.conversationId}`,
          kind: 'chat' as const,
          title: chat.title,
          subtitle: folderName ? `In ${folderName}` : 'Unassigned chat',
          keywords: `chat conversation ${folderName || ''}`,
          icon: 'messageSquareText' as UiIconName,
          onSelect: () => deps.onOpenChat(chat)
        };
      });

    const promptItems: CommandPaletteItem[] = prompts.map((prompt) => ({
      id: `prompt:${prompt.id}`,
      kind: 'prompt' as const,
      title: prompt.title,
      subtitle: prompt.content.replace(/\s+/g, ' ').trim().slice(0, 90),
      keywords: `prompt slash insert ${prompt.content.slice(0, 120)}`,
      icon: 'sparkles' as UiIconName,
      onSelect: () => deps.onInsertPrompt(prompt)
    }));

    return [...actions, ...projectItems, ...chatItems, ...promptItems];
  }

  private refreshItems(): void {
    const all = this.buildAllItems();
    this.visibleItems = filterCommandItems(all, this.query, 36);
    if (this.activeIndex >= this.visibleItems.length) {
      this.activeIndex = 0;
    }
    this.renderResults();
  }

  private renderResults(): void {
    const container = this.shadow?.querySelector<HTMLElement>('.gp-cp-results');
    if (!container) return;
    container.innerHTML = '';

    if (!this.visibleItems.length) {
      const empty = document.createElement('div');
      empty.className = 'gp-cp-empty';
      empty.textContent = `No results for "${this.query}"`;
      container.appendChild(empty);
      return;
    }

    const kindLabels: Record<CommandItemKind, string> = {
      action: 'Actions',
      project: 'Folders',
      chat: 'Chats',
      prompt: 'Prompts'
    };

    let lastKind: CommandItemKind | null = null;
    this.visibleItems.forEach((item, index) => {
      if (!this.query.trim() && item.kind !== lastKind) {
        lastKind = item.kind;
        const header = document.createElement('div');
        header.className = 'gp-cp-group';
        header.textContent = kindLabels[item.kind];
        container.appendChild(header);
      }

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gp-cp-item';
      btn.dataset.itemIndex = String(index);
      btn.dataset.active = index === this.activeIndex ? 'true' : 'false';

      const icon = document.createElement('span');
      icon.className = 'gp-cp-icon';
      icon.innerHTML = renderUiIcon(item.icon, 16);

      const body = document.createElement('span');
      body.className = 'gp-cp-body';

      const title = document.createElement('span');
      title.className = 'gp-cp-title';
      title.textContent = item.title;
      body.appendChild(title);

      if (item.subtitle) {
        const sub = document.createElement('span');
        sub.className = 'gp-cp-sub';
        sub.textContent = item.subtitle;
        body.appendChild(sub);
      }

      const badge = document.createElement('span');
      badge.className = 'gp-cp-badge';
      badge.textContent = kindLabels[item.kind].replace(/s$/, '');

      btn.append(icon, body, badge);
      container.appendChild(btn);

      if (index === this.activeIndex) {
        btn.scrollIntoView({ block: 'nearest' });
      }
    });
  }
}

const commandPaletteController = new CommandPaletteController();

export function initCommandPalette(deps: CommandPaletteDeps): void {
  commandPaletteController.init(deps);
}

export function openCommandPalette(): void {
  commandPaletteController.open();
}

export function isCommandPaletteOpen(): boolean {
  return commandPaletteController.isOpen();
}
