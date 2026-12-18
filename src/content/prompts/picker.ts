import {
  exportPromptsToJson,
  extractPromptVariables,
  filterPrompts,
  parseImportedPromptsJson,
  PromptSortMode,
  sanitizePromptCategory,
  sanitizePromptShortcut,
  sanitizePromptTags,
  sortPrompts
} from '../../shared/prompts';
import { Prompt, promptStore } from './store';
import { captureComposer, ComposerSession, getComposerPlainText, insertPrompt, isCurrentComposer, restoreComposerFocus, tokenizePromptPreview } from './composer';
import { promptForTemplateVariables } from './variableModal';
import { triggerBrowserDownload } from '../gemini/zipBuilder';
import { showSurface, hideSurface, setSurfaceOrigin } from '../ui/motion';
import { PANEL_TITLE_TYPOGRAPHY } from '../ui/typography';
import { SURFACE_THEME_CSS } from '../ui/surfaceTheme';
import { observeGeminiTheme, resolveGeminiTheme } from '../ui/theme';
import { renderUiIcon } from '../ui/uiIcons';

const PICKER_ID = 'gp-prompt-picker-root';
const SUGGESTED_CATEGORIES = ['Coding', 'Writing', 'Research', 'Work', 'Analysis', 'Marketing'];

const ICONS = {
  search: renderUiIcon('search', 18),
  plus: renderUiIcon('plus', 16),
  close: renderUiIcon('x', 20),
  edit: renderUiIcon('pencilLine', 16),
  copy: renderUiIcon('copy', 15),
  check: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
  download: renderUiIcon('download', 14),
  upload: renderUiIcon('rotateCcw', 14)
};

// 兼顾中英文混排的粗略 token 估算（中日韩字符约 1 token，其余字符约 0.25 token）。
function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  let otherCount = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const isCjk =
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef);
    if (isCjk) cjkCount += 1;
    else otherCount += 1;
  }
  return Math.ceil(cjkCount + otherCount / 4);
}

export class PromptPicker {
  private static instance: PromptPicker;
  private shadow: ShadowRoot;
  private host: HTMLElement;
  private isOpen = false;
  private searchQuery = '';
  private activeCategory = 'all';
  private favoritesOnly = false;
  private activeTag = '';
  private sortMode: PromptSortMode = 'recent';
  private statusBannerTimer: number | null = null;
  private session: ComposerSession | null = null;
  private opener: HTMLElement | null = null;
  private editorOpener: HTMLElement | null = null;
  private positionFrame = 0;
  private transitionDeadline = 0;
  private positionController: AbortController | null = null;
  private positionResizeObserver: ResizeObserver | null = null;
  private livenessTimer: number | null = null;
  private geometry = '';
  private lockedHeight: number | null = null;
  private loadError = false;
  private selectedPromptId: string | null = null;
  private visiblePromptIds: string[] = [];
  private keyboardNavigating = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private hasPointerSample = false;
  private modalDeleteConfirm = false;
  private modalDeleteTimer: number | null = null;
  private modalInitialTitle = '';
  private modalInitialContent = '';
  private modalInitialCategory = '';
  private modalInitialTags = '';
  private modalInitialShortcut = '';
  private modalInitialFavorite = false;
  private modalDiscardConfirm = false;
  private modalDiscardTimer: number | null = null;
  private modalSaving = false;
  private modalSessionId = 0;
  private editingPrompt: Prompt | null = null;

  private constructor() {
    this.host = document.createElement('div');
    this.host.id = PICKER_ID;
    this.host.style.position = 'fixed';
    this.host.style.zIndex = '2147483647';
    this.host.style.display = 'none';
    this.host.style.pointerEvents = 'none';
    document.body.appendChild(this.host);

    this.shadow = this.host.attachShadow({ mode: 'open' });
    this.render();
    observeGeminiTheme((theme) => {
      this.host.dataset.gpTheme = theme;
    });

    promptStore.subscribe(() => {
      this.loadError = false;
      if (this.searchQuery === '') this.lockedHeight = null;
      if (this.isOpen) this.updateList();
    });

    document.addEventListener('mousedown', (event) => {
      if (!this.isOpen || this.isEditing()) return;
      const path = event.composedPath();
      if (!path.includes(this.host) && !path.includes(document.getElementById('gp-prompt-btn')!)) this.close();
    }, true);

    document.addEventListener('keydown', (event) => {
      if (!this.isOpen || event.isComposing || event.keyCode === 229) return;
      const editing = this.isEditing();
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (editing) this.requestCloseModal('escape');
        else this.close(true);
        return;
      }
      if (!event.composedPath().includes(this.host)) return;
      if (event.key === 'Tab') {
        const scope = this.shadow.querySelector(editing ? '#modal-overlay' : '.picker')!;
        const controls = Array.from(scope.querySelectorAll<HTMLElement>('button:not(:disabled), input, textarea'))
          .filter((control) => control.getClientRects().length > 0);
        const active = this.shadow.activeElement as HTMLElement;
        if (event.shiftKey && active === controls[0]) {
          event.preventDefault();
          controls.at(-1)?.focus();
        } else if (!event.shiftKey && active === controls.at(-1)) {
          event.preventDefault();
          controls[0]?.focus();
        }
        return;
      }
      if (editing) return;
      const target = event.composedPath()[0];
      if (!(target instanceof HTMLElement) || !target.matches('.search-input, .item-insert')) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        this.setKeyboardNavigating(true);
        this.moveSelection(event.key === 'ArrowDown' ? 1 : -1);
      } else if (event.key === 'Enter' && (target.matches('.search-input') || event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        if (target.matches('.item-insert')) this.selectedPromptId = target.closest<HTMLElement>('.item')?.dataset.id ?? null;
        this.insertSelectedPrompt(event.ctrlKey || event.metaKey);
      }
    }, true);


  }

  public static getInstance(): PromptPicker {
    return PromptPicker.instance ??= new PromptPicker();
  }

  public isVisible(): boolean {
    return this.isOpen || this.isEditing();
  }

  public isEditing(): boolean {
    return this.shadow.querySelector<HTMLElement>('#modal-overlay')?.dataset.gpMotionState === 'open';
  }

  public toggle(composer: HTMLElement, opener: HTMLElement | null) {
    if (this.isEditing()) return;
    if (this.isOpen) this.close(true);
    else this.open(captureComposer(composer), opener);
  }

  public open(session: ComposerSession, opener: HTMLElement | null) {
    if (this.isOpen) return;
    this.host.dataset.gpTheme = resolveGeminiTheme();
    this.isOpen = true;
    this.session = session;
    this.opener = opener;
    this.geometry = '';
    this.lockedHeight = null;
    this.selectedPromptId = null;
    this.visiblePromptIds = [];
    this.searchQuery = '';
    this.activeTag = '';
    this.setKeyboardNavigating(false);
    this.hasPointerSample = false;

    this.host.style.display = 'block';
    this.host.style.pointerEvents = 'auto';
    const picker = this.shadow.querySelector<HTMLElement>('.picker')!;
    const input = this.shadow.querySelector<HTMLInputElement>('.search-input')!;
    input.value = '';
    this.shadow.querySelector<HTMLButtonElement>('.search-clear')!.hidden = true;
    const draftBtn = this.shadow.getElementById('btn-from-draft') as HTMLButtonElement | null;
    if (draftBtn) {
      const hasDraft = getComposerPlainText(session.composer).trim().length > 0;
      draftBtn.hidden = !hasDraft;
    }
    showSurface(picker, 'menu', 'flex', () => this.updateList());
    input.focus({ preventScroll: true });
    this.startPositionTracking();
    void promptStore.refresh().catch(() => {
      this.loadError = true;
      if (this.isOpen) this.updateList();
    });
  }

  public openCreateFromDraft(session: ComposerSession, draftContent?: string) {
    if (!this.isOpen) {
      this.open(session, null);
    }
    const text = (draftContent ?? getComposerPlainText(session.composer)).trim();
    this.showModal(undefined, text);
  }

  public close(restoreFocus = false) {
    const { session, opener } = this;
    this.isOpen = false;
    this.session = null;
    this.opener = null;
    this.stopPositionTracking();
    if (this.isEditing()) this.closeModal(false, true);
    this.host.style.pointerEvents = 'none';
    const picker = this.shadow.querySelector<HTMLElement>('.picker')!;
    hideSurface(picker, () => {
      if (!this.isOpen) this.host.style.display = 'none';
    });
    if (restoreFocus && session && isCurrentComposer(session)) {
      if (opener && opener !== session.composer && opener.isConnected) opener.focus();
      else restoreComposerFocus(session);
    }
  }

  private setKeyboardNavigating(active: boolean) {
    if (this.keyboardNavigating === active) return;
    this.keyboardNavigating = active;
    this.shadow.getElementById('list-container')?.toggleAttribute('data-gp-keyboard-nav', active);
  }

  private isSessionAlive(): boolean {
    const composer = this.session?.composer;
    return Boolean(
      composer &&
      composer.isConnected &&
      this.session?.url === location.href &&
      composer.getClientRects().length > 0
    );
  }

  private syncPositionOrClose = () => {
    if (!this.isOpen) return;
    if (!this.isSessionAlive()) {
      this.close();
      return;
    }
    this.updatePosition();
  };

  private trackTransitionFrames = () => {
    this.positionFrame = 0;
    if (!this.isOpen) return;
    this.syncPositionOrClose();
    if (this.isOpen && performance.now() < this.transitionDeadline) {
      this.positionFrame = requestAnimationFrame(this.trackTransitionFrames);
    }
  };

  private pulsePositionTracking(durationMs = 360) {
    if (!this.isOpen) return;
    this.transitionDeadline = Math.max(this.transitionDeadline, performance.now() + durationMs);
    if (!this.positionFrame) {
      this.positionFrame = requestAnimationFrame(this.trackTransitionFrames);
    }
  }

  private startPositionTracking() {
    this.stopPositionTracking();
    const controller = new AbortController();
    this.positionController = controller;
    const { signal } = controller;

    // 仅在窗口变化、滚动、容器尺寸变动或侧栏过渡期间更新定位，静止时零帧开销。
    window.addEventListener('resize', this.syncPositionOrClose, { passive: true, signal });
    window.addEventListener('popstate', this.syncPositionOrClose, { signal });
    document.addEventListener('scroll', this.syncPositionOrClose, { capture: true, passive: true, signal });
    document.addEventListener('transitionrun', (event) => {
      const target = event.target;
      if (target instanceof HTMLElement && !target.closest(`#${PICKER_ID}`)) {
        this.pulsePositionTracking(380);
      }
    }, { capture: true, passive: true, signal });

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => this.syncPositionOrClose());
      this.positionResizeObserver = ro;
      const composer = this.session?.composer;
      if (composer) ro.observe(composer);
      const main = document.querySelector<HTMLElement>('main, [role="main"]');
      if (main) ro.observe(main);
      const sidenav = document.querySelector<HTMLElement>('bard-sidenav, nav, aside');
      if (sidenav) ro.observe(sidenav);
      ro.observe(document.documentElement);
    }

    this.livenessTimer = window.setInterval(() => {
      if (!this.isOpen) return;
      if (!this.isSessionAlive()) this.close();
    }, 400);

    this.syncPositionOrClose();
  }

  private stopPositionTracking() {
    if (this.positionFrame) {
      cancelAnimationFrame(this.positionFrame);
      this.positionFrame = 0;
    }
    this.transitionDeadline = 0;
    this.positionController?.abort();
    this.positionController = null;
    this.positionResizeObserver?.disconnect();
    this.positionResizeObserver = null;
    if (this.livenessTimer !== null) {
      window.clearInterval(this.livenessTimer);
      this.livenessTimer = null;
    }
  }

  private updatePosition() {
    if (!this.session) return;
    const picker = this.shadow.querySelector<HTMLElement>('.picker')!;
    const composer = this.session.composer;
    const anchorEl =
      composer.closest<HTMLElement>('input-area-v2, [data-node-type="input-area"], .input-area, form') ??
      composer;
    const rect = anchorEl.getBoundingClientRect();
    const margin = 12;
    const gap = 10;
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const width = Math.max(0, Math.min(400, viewportWidth - margin * 2));
    const left = Math.round(Math.max(margin, Math.min(rect.left, viewportWidth - width - margin)));
    // 侧栏过渡只改变输入区的位置，已打开的 Picker 仍需重新锚定。
    const geometry = [left, width, viewportHeight, Math.round(rect.top), Math.round(rect.bottom)].join();
    if (geometry === this.geometry) return;
    const widthChanged = picker.style.width !== `${width}px`;
    if (widthChanged) {
      picker.style.width = `${width}px`;
      this.lockedHeight = null;
    }
    if (widthChanged || !this.geometry) this.applyDynamicHeight(picker);
    this.geometry = geometry;

    const height = picker.offsetHeight;
    const above = rect.top - gap - margin;
    const below = viewportHeight - rect.bottom - gap - margin;
    const placeAbove = height <= above || above >= below;
    const anchoredTop = placeAbove ? rect.top - gap - height : rect.bottom + gap;
    // 两侧都放不下时让浮层向视口内移动，只有视口高度不足时才滚动。
    const top = Math.round(Math.max(margin, Math.min(anchoredTop, viewportHeight - margin - height)));
    this.host.style.left = `${left}px`;
    this.host.style.top = `${top}px`;
    setSurfaceOrigin(picker, rect, left, top);
    this.syncListScrollFade(picker.querySelector<HTMLElement>('.list'));
  }

  private applyDynamicHeight(picker: HTMLElement) {
    if (this.searchQuery !== '' && this.lockedHeight !== null) {
      picker.style.height = `${this.lockedHeight}px`;
      return;
    }
    const header = picker.querySelector<HTMLElement>('.header')!;
    const list = picker.querySelector<HTMLElement>('.list')!;
    const footer = picker.querySelector<HTMLElement>('.footer-action')!;
    const listPadding = parseFloat(getComputedStyle(list).paddingBottom) || 0;
    const rows = Array.from(list.children).slice(0, 4);
    const rowsHeight = rows.reduce((height, row) => {
      const styles = getComputedStyle(row);
      const rowHeight = parseFloat(styles.height) || (row as HTMLElement).offsetHeight;
      const marginBottom = parseFloat(styles.marginBottom) || 0;
      return height + rowHeight + marginBottom;
    }, 0);
    const listHeight = (list.querySelector('.empty-box') ? Math.max(rowsHeight, 112) : rowsHeight) + listPadding;
    const borders = picker.offsetHeight - picker.clientHeight;
    const height = Math.ceil(header.offsetHeight + listHeight + footer.offsetHeight + borders);
    picker.style.height = `${height}px`;
    if (this.searchQuery === '' && this.visiblePromptIds.length > 0) {
      this.lockedHeight = height;
    }
  }

  private getStyles(): string {
    return `
      ${SURFACE_THEME_CSS}
      :host {
        font-family: var(--gp-font-sans);
        color: var(--gp-fg);
      }
      * { box-sizing: border-box; }
      button, input, textarea { font: inherit; color: inherit; }
      button { cursor: pointer; }
      button:disabled { cursor: default; opacity: .5; }
      button:focus-visible, input:focus-visible, textarea:focus-visible {
        outline: 2px solid var(--gp-focus); outline-offset: 2px;
      }
      .picker {
        width: 400px; max-height: calc(100dvh - 24px); position: relative;
        display: flex; flex-direction: column; overflow: hidden;
        background: var(--gp-surface); color: var(--gp-fg);
        border: .5px solid var(--gp-border); border-radius: var(--gp-radius-library); corner-shape: var(--gp-corner-shape);
        box-shadow: var(--gp-shadow);
        font-family: var(--gp-font-sans); font-size: 14px;
        --gp-motion-open: 150ms;
      }
      .picker[data-gp-motion-state="open"]:has(+ .modal-overlay[data-gp-motion-state="open"]) {
        opacity: 0; pointer-events: none; transform: scale(.97);
      }
      .header { padding: 18px var(--gp-library-inset) 12px; flex-shrink: 0; }
      .library-heading { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; padding-inline: 8px; gap: 8px; }
      .library-title, .modal-title { margin: 0; ${PANEL_TITLE_TYPOGRAPHY} }
      .library-count { font-size: 12px; color: var(--gp-fg-secondary); font-variant-numeric: tabular-nums; }
      .search-row { border: 1px solid var(--gp-control-border); border-radius: var(--gp-radius-control); corner-shape: var(--gp-corner-shape); background: var(--gp-surface-sunken); transition: background-color var(--gp-transition), border-color var(--gp-transition), box-shadow var(--gp-transition); }
      .search-row:focus-within { background: var(--gp-input-focus-bg); border-color: var(--gp-input-focus-border); box-shadow: var(--gp-input-focus-shadow); }
      .search-box { display: flex; align-items: center; height: 38px; padding: 0 8px 0 14px; gap: 8px; }
      .search-icon { display: flex; color: var(--gp-fg-secondary); }
      .search-input { min-width: 0; width: 100%; flex: 1; border: 0; background: transparent; padding: 0; outline: none; font-size: 14px; }
      .search-input:focus-visible { outline: none; }
      .search-clear { display: grid; place-items: center; flex: 0 0 28px; width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--gp-radius-circle); background: transparent; color: var(--gp-fg-secondary); }
      .search-clear[hidden] { display: none; }
      .search-clear:hover { background: var(--gp-bg-hover); color: var(--gp-fg); }
      .search-clear svg { width: 14px; height: 14px; }
      .search-input::placeholder { color: var(--gp-fg-tertiary); }
      .list { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 0 var(--gp-library-inset) 8px; scrollbar-width: thin; scrollbar-color: var(--gp-border) transparent; }
      .list[data-gp-fade-bottom] { mask-image: linear-gradient(to bottom, black calc(100% - 18px), transparent 100%); -webkit-mask-image: linear-gradient(to bottom, black calc(100% - 18px), transparent 100%); }
      .empty-box { min-height: 112px; display: grid; place-content: center; padding: 16px; text-align: center; color: var(--gp-fg-secondary); font-size: 14px; }
      .item { position: relative; border-radius: var(--gp-radius-library-item); corner-shape: var(--gp-corner-shape); margin-bottom: 4px; border: .5px solid transparent; transition: background var(--gp-transition); }
      .item:hover, .item.selected, .item:focus-within { background: var(--gp-bg-active); }
      .list[data-gp-keyboard-nav] .item:hover:not(.selected):not(:focus-within) { background: transparent; }
      .list[data-gp-keyboard-nav] .item:hover:not(.selected):not(:focus-within) .item-actions { opacity: 0; pointer-events: none; }
      .list:not([data-gp-keyboard-nav]):has(.item:hover) .item.selected:not(:hover):not(:focus-within) { background: transparent; }
      .list:not([data-gp-keyboard-nav]):has(.item:hover) .item.selected:not(:hover):not(:focus-within) .item-actions { opacity: 0; pointer-events: none; }
      .item-insert { display: block; width: 100%; border: 0; background: transparent; text-align: left; padding: 12px 14px; border-radius: inherit; corner-shape: inherit; }
      .item-content { min-width: 0; }
      .item-head { display: flex; align-items: center; min-height: 24px; padding-right: 36px; margin-bottom: 4px; }
      .item-title { font-size: 14px; line-height: 19.6px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .item-preview { font-size: 14px; line-height: 19.6px; color: var(--gp-fg-secondary); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
      .item-var { display: inline-block; padding: 0 5px; border-radius: 5px; background: var(--gp-surface-sunken); color: var(--gp-fg); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; border: .5px solid var(--gp-control-border); }
      .item-actions { position: absolute; top: 10px; right: 10px; display: flex; opacity: 0; pointer-events: none; transition: opacity var(--gp-transition); }
      .item:hover .item-actions, .item.selected .item-actions, .item:focus-within .item-actions { opacity: 1; pointer-events: auto; }
      .item-action-btn { width: 28px; height: 28px; display: grid; place-items: center; padding: 0; border: .5px solid var(--gp-border); border-radius: var(--gp-radius-circle); background: var(--gp-surface); color: var(--gp-fg-secondary); box-shadow: 0 1px 2px #0000000a; transition: background var(--gp-transition), color var(--gp-transition), box-shadow var(--gp-transition); }
      .item-action-btn:hover { background: var(--gp-bg-hover); color: var(--gp-fg); box-shadow: 0 2px 5px #00000014; }
      .item-action-btn svg { width: 14px; height: 14px; stroke-width: 1.75; }
      .footer-action, .modal-footer { flex-shrink: 0; border-top: 1px solid var(--gp-border); background: var(--gp-surface-footer); }
      .footer-action { padding: var(--gp-library-inset); }
      .footer-buttons { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .footer-hint { padding-left: 8px; font-size: 12px; line-height: 16.8px; color: var(--gp-fg-secondary); }
      .btn-orb { display: inline-flex; align-items: center; justify-content: center; gap: 8px; height: var(--gp-prompt-action-height); padding: 0 16px; border: .5px solid var(--gp-accent); border-radius: var(--gp-radius-control); corner-shape: var(--gp-corner-shape); background: var(--gp-accent); color: var(--gp-accent-fg); font-size: 14px; font-weight: 600; transition: opacity var(--gp-transition); }
      .btn-orb:hover { opacity: .85; }
      .btn-orb svg { width: 16px; height: 16px; }
      .modal-overlay { position: fixed; inset: 0; z-index: 2147483647; display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--gp-backdrop); backdrop-filter: var(--gp-backdrop-blur); }
      .modal { --gp-panel-inset: 24px; width: min(560px, 100%); max-height: calc(100dvh - 32px); display: flex; flex-direction: column; overflow: hidden; background: var(--gp-surface); border: .5px solid var(--gp-border); border-radius: var(--gp-radius-prompt-modal); corner-shape: var(--gp-corner-shape); box-shadow: var(--gp-shadow); font: 14px var(--gp-font-sans); color: var(--gp-fg); }
      .modal-header { display: flex; flex-shrink: 0; align-items: center; justify-content: space-between; gap: 16px; padding: 16px 16px 0 var(--gp-panel-inset); }
      .modal-close { display: grid; place-items: center; flex: 0 0 32px; width: 32px; height: 32px; padding: 0; border: 0; border-radius: var(--gp-radius-circle); background: transparent; color: var(--gp-fg-secondary); }
      .modal-close:hover { background: var(--gp-bg-hover); }
      .modal-body { min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 20px var(--gp-panel-inset) 22px; display: flex; flex-direction: column; gap: 20px; }
      .modal-body > * { flex-shrink: 0; }
      .form-group { display: flex; flex-direction: column; gap: 8px; }
      .form-label { font-size: 14px; line-height: 19.6px; font-weight: 600; }
      .form-input, .form-textarea { width: 100%; border: 1px solid var(--gp-control-border); background: var(--gp-surface-sunken); color: var(--gp-fg); font-size: 14px; line-height: 19.6px; transition: background-color var(--gp-transition), border-color var(--gp-transition), box-shadow var(--gp-transition); }
      .form-input { height: 40px; padding: 0 16px; border-radius: var(--gp-radius-control); corner-shape: var(--gp-corner-shape); }
      .form-input:focus, .form-textarea:focus { outline: none; background: var(--gp-input-focus-bg); border-color: var(--gp-input-focus-border); box-shadow: var(--gp-input-focus-shadow); }
      .form-input::placeholder, .form-textarea::placeholder { color: var(--gp-fg-tertiary); }
      .form-textarea { display: block; height: clamp(120px, 28vh, 260px); resize: none; padding: 14px 16px; border-radius: var(--gp-radius-prompt-textarea); corner-shape: var(--gp-corner-shape); }
      .content-label { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
      .textarea-token { color: var(--gp-fg-tertiary); font-size: 12px; white-space: nowrap; font-variant-numeric: tabular-nums; }
      .form-hint { font-size: 12px; line-height: 16.8px; color: var(--gp-fg-tertiary); }
      .form-hint code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; color: var(--gp-fg-secondary); background: var(--gp-surface-sunken); padding: 1px 4px; border-radius: 4px; border: .5px solid var(--gp-control-border); }
      .modal-footer { padding: var(--gp-prompt-footer-inset); display: flex; justify-content: space-between; align-items: center; gap: 8px; }
      .modal-footer-left, .modal-footer-right { display: flex; align-items: center; gap: 8px; }
      .modal-footer-right { margin-left: auto; }
      .modal-footer .btn { white-space: nowrap; }
      @media (max-width: 400px) { .modal-footer .btn { padding-inline: 10px; } }
      .btn { height: var(--gp-prompt-action-height); padding: 0 16px; border-radius: var(--gp-radius-control); corner-shape: var(--gp-corner-shape); border: 1px solid var(--gp-border); font-size: 14px; font-weight: 500; color: var(--gp-fg-secondary); background: transparent; transition: background var(--gp-transition), border-color var(--gp-transition), color var(--gp-transition), opacity var(--gp-transition); }
      .btn:hover:not(:disabled) { background: var(--gp-bg-hover); color: var(--gp-fg); }
      .btn-save { border-color: var(--gp-accent); background: var(--gp-accent); color: var(--gp-accent-fg); font-weight: 600; }
      .btn-save:hover:not(:disabled) { background: var(--gp-accent); color: var(--gp-accent-fg); opacity: .88; }
      .btn-save:disabled { background: var(--gp-bg-hover); border-color: var(--gp-border); color: var(--gp-fg-tertiary); opacity: 1; cursor: not-allowed; }
      .btn-delete { color: var(--gp-danger); border-color: transparent; }
      .btn-delete:hover:not(:disabled) { color: var(--gp-danger); }
      .btn-delete.confirming { border-color: var(--gp-danger); }
      .form-status { margin: 0; padding: 0 var(--gp-panel-inset) 12px; font-size: 12px; color: var(--gp-danger); }
      .form-status:empty { display: none; }
      .search-row { display: flex; align-items: center; gap: 8px; }
      .search-box { flex: 1; min-width: 0; }
      .sort-select { height: 36px; padding: 0 10px; border-radius: var(--gp-radius-control); border: 1px solid var(--gp-control-border); background: var(--gp-surface-sunken); color: var(--gp-fg-secondary); font: 12px var(--gp-font-sans); cursor: pointer; flex-shrink: 0; }
      .sort-select:focus { outline: none; border-color: var(--gp-input-focus-border); }
      .filter-bar { display: flex; align-items: center; gap: 6px; padding: 6px 0 2px; overflow-x: auto; scrollbar-width: none; }
      .filter-bar::-webkit-scrollbar { display: none; }
      .filter-pill { flex-shrink: 0; height: 26px; padding: 0 10px; border-radius: 999px; border: 1px solid var(--gp-control-border); background: transparent; color: var(--gp-fg-secondary); font: 500 12px var(--gp-font-sans); cursor: pointer; display: inline-flex; align-items: center; gap: 4px; transition: background-color var(--gp-transition), border-color var(--gp-transition), color var(--gp-transition); }
      .filter-pill:hover { background: var(--gp-bg-hover); color: var(--gp-fg); }
      .filter-pill.active { background: color-mix(in srgb, var(--gp-accent) 16%, transparent); border-color: var(--gp-accent); color: var(--gp-accent); font-weight: 600; }
      .filter-pill-count { font-size: 10.5px; opacity: 0.78; }
      .active-tag-bar { display: flex; align-items: center; gap: 6px; padding: 4px 0 0; font-size: 11.5px; color: var(--gp-fg-secondary); }
      .active-tag-bar[hidden] { display: none; }
      .active-tag-clear { border: none; background: var(--gp-bg-hover); color: var(--gp-fg); border-radius: 999px; padding: 1px 7px; font-size: 11px; cursor: pointer; }
      .item-meta-row { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; margin-top: 4px; }
      .item-badge { font-size: 10.5px; padding: 1px 6px; border-radius: 999px; background: var(--gp-bg-hover); color: var(--gp-fg-secondary); line-height: 1.4; }
      .item-badge-shortcut { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background: color-mix(in srgb, var(--gp-accent) 14%, transparent); color: var(--gp-accent); font-weight: 600; }
      .item-badge-tag { cursor: pointer; border: none; font: inherit; font-size: 10.5px; }
      .item-badge-tag:hover { background: color-mix(in srgb, var(--gp-accent) 16%, transparent); color: var(--gp-accent); }
      .item-usage { font-size: 10.5px; color: var(--gp-fg-tertiary); margin-left: auto; }
      .item-action-btn.fav-active { color: #f59e0b; opacity: 1; }
      .item-star-pin { color: #f59e0b; margin-right: 4px; font-size: 12px; }
      .picker-status-banner { padding: 6px 14px; font-size: 12px; color: var(--gp-accent); background: color-mix(in srgb, var(--gp-accent) 10%, transparent); border-top: 1px solid var(--gp-border); }
      .picker-status-banner[hidden] { display: none; }
      .footer-tools { display: flex; align-items: center; gap: 4px; }
      .footer-tool-btn { height: 28px; padding: 0 8px; border-radius: 999px; border: 1px solid var(--gp-control-border); background: transparent; color: var(--gp-fg-secondary); font: 500 11.5px var(--gp-font-sans); cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }
      .footer-tool-btn:hover { background: var(--gp-bg-hover); color: var(--gp-fg); }
      .footer-tool-btn[hidden] { display: none; }
      .form-row-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
      .form-fav-toggle { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; color: var(--gp-fg-secondary); cursor: pointer; user-select: none; }
      .form-fav-toggle input { width: 15px; height: 15px; accent-color: var(--gp-accent); }
      @media (max-width: 440px) {
        .library-heading { flex-wrap: wrap; gap: 4px 12px; }
        .footer-buttons { flex-wrap: wrap; }
        .form-row-2 { grid-template-columns: 1fr; }
      }
      @media (hover: none) { .item-actions { opacity: 1; pointer-events: auto; } }
      @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
    `;
  }

  private showStatusBanner(msg: string) {
    const el = this.shadow.getElementById('picker-status-banner');
    if (el) {
      el.textContent = msg;
      el.hidden = !msg;
    }
    if (this.statusBannerTimer !== null) window.clearTimeout(this.statusBannerTimer);
    this.statusBannerTimer = window.setTimeout(() => {
      if (el) el.hidden = true;
      this.statusBannerTimer = null;
    }, 2800);
  }

  private render() {
    this.shadow.innerHTML = `
      <style>${this.getStyles()}</style>
      <div class="picker" role="dialog" aria-label="Prompt Library">
        <div class="header">
          <div class="library-heading">
            <h2 class="library-title">Prompt Library</h2>
            <span class="library-count" id="library-count" aria-live="polite" aria-atomic="true"></span>
          </div>
          <div class="search-row">
            <div class="search-box">
              <span class="search-icon">${ICONS.search}</span>
              <input class="search-input" type="text" placeholder="Search title, /shortcut, #tag, or text…" aria-label="Search prompts" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="list-container" />
              <button class="search-clear" type="button" aria-label="Clear search" hidden>${ICONS.close}</button>
            </div>
            <select class="sort-select" id="prompt-sort" aria-label="Sort prompts">
              <option value="recent">Recent</option>
              <option value="favorites">Favorites</option>
              <option value="most-used">Most used</option>
              <option value="az">A–Z</option>
              <option value="newest">Newest</option>
            </select>
          </div>
          <div class="filter-bar" id="filter-bar" role="tablist" aria-label="Filter by category"></div>
          <div class="active-tag-bar" id="active-tag-bar" hidden></div>
        </div>
        <div class="list" id="list-container" role="listbox" aria-label="Prompts"></div>
        <div class="picker-status-banner" id="picker-status-banner" role="status" hidden></div>
        <div class="footer-action">
          <div class="footer-buttons">
            <div class="footer-tools">
              <button type="button" class="footer-tool-btn" id="btn-export-prompts" title="Export prompts as JSON">${ICONS.download}<span>Export</span></button>
              <button type="button" class="footer-tool-btn" id="btn-import-prompts" title="Import prompts from JSON">${ICONS.upload}<span>Import</span></button>
              <button type="button" class="footer-tool-btn" id="btn-from-draft" title="Save current Gemini input as a prompt" hidden>${ICONS.plus}<span>From draft</span></button>
              <input type="file" id="prompt-import-input" accept="application/json,.json" hidden />
            </div>
            <div class="primary-cluster">
              <button class="btn-orb btn-new" data-gp-press id="btn-primary-action" title="New Prompt">
                ${ICONS.plus}<span>New Prompt</span>
              </button>
            </div>
          </div>
        </div>
      </div>
      <div class="modal-overlay" id="modal-overlay" style="display:none;"></div>
    `;

    const input = this.shadow.querySelector('.search-input') as HTMLInputElement;
    const clearSearch = this.shadow.querySelector<HTMLButtonElement>('.search-clear')!;
    input?.addEventListener('input', (e) => {
      this.searchQuery = (e.target as HTMLInputElement).value.toLowerCase();
      clearSearch.hidden = !input.value;
      this.updateList();
    });
    clearSearch.addEventListener('click', () => {
      input.value = '';
      this.searchQuery = '';
      clearSearch.hidden = true;
      this.updateList();
      input.focus();
    });
    const sortSelect = this.shadow.getElementById('prompt-sort') as HTMLSelectElement | null;
    sortSelect?.addEventListener('change', () => {
      this.sortMode = (sortSelect.value as PromptSortMode) || 'recent';
      this.updateList();
    });
    const header = this.shadow.querySelector('.header');
    header?.addEventListener('mousedown', (e) => e.stopPropagation());

    this.shadow.getElementById('btn-primary-action')?.addEventListener('click', () => {
      this.showModal();
    });
    this.shadow.getElementById('btn-from-draft')?.addEventListener('click', () => {
      const draft = this.session ? getComposerPlainText(this.session.composer).trim() : '';
      this.showModal(undefined, draft);
    });
    this.shadow.getElementById('btn-export-prompts')?.addEventListener('click', () => {
      const all = promptStore.getAll();
      if (!all.length) {
        this.showStatusBanner('No prompts to export.');
        return;
      }
      const json = exportPromptsToJson(all);
      const stamp = new Date().toISOString().slice(0, 10);
      triggerBrowserDownload(new Blob([json], { type: 'application/json;charset=utf-8' }), `gemini-prompts-${stamp}.json`);
      this.showStatusBanner(`Exported ${all.length} prompt${all.length === 1 ? '' : 's'} as JSON`);
    });
    const importInput = this.shadow.getElementById('prompt-import-input') as HTMLInputElement | null;
    this.shadow.getElementById('btn-import-prompts')?.addEventListener('click', () => {
      if (!importInput) return;
      importInput.value = '';
      importInput.click();
    });
    importInput?.addEventListener('change', async () => {
      const file = importInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = parseImportedPromptsJson(text);
        if (!parsed.length) {
          this.showStatusBanner('No valid prompts found in file.');
          return;
        }
        const imported = await promptStore.importPrompts(parsed);
        this.showStatusBanner(imported > 0 ? `Imported ${imported} prompt${imported === 1 ? '' : 's'}` : 'All prompts in file already exist');
      } catch (err) {
        this.showStatusBanner(err instanceof Error ? err.message : 'Could not import prompts');
      }
    });
    const list = this.shadow.getElementById('list-container');
    list?.addEventListener('scroll', () => this.syncListScrollFade(list), { passive: true });
    list?.addEventListener('pointermove', (event) => {
      if (!this.hasPointerSample) {
        this.lastPointerX = event.clientX;
        this.lastPointerY = event.clientY;
        this.hasPointerSample = true;
        return;
      }
      const dx = event.clientX - this.lastPointerX;
      const dy = event.clientY - this.lastPointerY;
      if (dx * dx + dy * dy >= 4) {
        this.lastPointerX = event.clientX;
        this.lastPointerY = event.clientY;
        this.setKeyboardNavigating(false);
      }
    }, { passive: true });
  }

  private syncListScrollFade(list: HTMLElement | null) {
    if (!list) return;
    const hasMoreBelow = list.scrollHeight - list.scrollTop - list.clientHeight > 6;
    list.toggleAttribute('data-gp-fade-bottom', hasMoreBelow);
  }

  private showModal(prompt?: Prompt, draftContent?: string) {
    this.editorOpener = this.shadow.activeElement as HTMLElement | null;
    this.editingPrompt = prompt || null;
    const initialContent = prompt?.content ?? draftContent ?? '';
    this.modalInitialTitle = prompt?.title || '';
    this.modalInitialContent = initialContent;
    this.modalInitialCategory = prompt?.category || '';
    this.modalInitialTags = (prompt?.tags || []).join(', ');
    this.modalInitialShortcut = prompt?.shortcut || '';
    this.modalInitialFavorite = Boolean(prompt?.isFavorite);
    this.modalSessionId += 1;
    this.modalSaving = false;
    this.resetDiscardConfirm();
    this.modalDeleteConfirm = false;
    if (this.modalDeleteTimer) {
      window.clearTimeout(this.modalDeleteTimer);
      this.modalDeleteTimer = null;
    }
    const safeTitle = this.escapeHtml(this.modalInitialTitle);
    const safeContent = this.escapeHtml(initialContent);
    const safeCategory = this.escapeHtml(this.modalInitialCategory);
    const safeTags = this.escapeHtml(this.modalInitialTags);
    const safeShortcut = this.escapeHtml(this.modalInitialShortcut);
    const allCategories = Array.from(new Set([...SUGGESTED_CATEGORIES, ...promptStore.getCategories()]));
    const datalistOptions = allCategories.map((c) => `<option value="${this.escapeHtml(c)}"></option>`).join('');

    const overlay = this.shadow.getElementById('modal-overlay') as HTMLElement;
    this.shadow.querySelector('.picker')?.setAttribute('inert', '');
    overlay.innerHTML = `
      <div class="modal" data-gp-motion-surface role="dialog" aria-modal="true" aria-labelledby="prompt-editor-title">
        <div class="modal-header">
          <h2 class="modal-title" id="prompt-editor-title">${prompt ? 'Edit Prompt' : 'New Prompt'}</h2>
          <button class="modal-close" id="modal-close" aria-label="Close editor">${ICONS.close}</button>
        </div>
        <div class="modal-body">
          <div class="form-group">
            <label class="form-label" for="prompt-title">Name</label>
            <input class="form-input" id="prompt-title" aria-label="Name" type="text" placeholder="e.g. Code Review" value="${safeTitle}" />
          </div>
          <div class="form-row-2">
            <div class="form-group">
              <label class="form-label" for="prompt-category">Category</label>
              <input class="form-input" id="prompt-category" list="gp-category-list" type="text" placeholder="e.g. Coding, Writing" value="${safeCategory}" />
              <datalist id="gp-category-list">${datalistOptions}</datalist>
            </div>
            <div class="form-group">
              <label class="form-label" for="prompt-shortcut">Slash Shortcut</label>
              <input class="form-input" id="prompt-shortcut" type="text" placeholder="e.g. review (for /review)" value="${safeShortcut}" />
            </div>
          </div>
          <div class="form-group">
            <label class="form-label" for="prompt-tags">Tags (comma-separated)</label>
            <input class="form-input" id="prompt-tags" type="text" placeholder="e.g. typescript, debug, email" value="${safeTags}" />
          </div>
          <label class="form-fav-toggle">
            <input type="checkbox" id="prompt-favorite" ${this.modalInitialFavorite ? 'checked' : ''} />
            <span>★ Pin to Favorites</span>
          </label>
          <div class="form-group content-group">
            <div class="content-label">
              <label class="form-label" for="prompt-content">Prompt Content</label>
              <span class="textarea-token" id="content-token-estimate">~0 tokens</span>
            </div>
            <textarea class="form-textarea" id="prompt-content" placeholder="Enter your prompt template...">${safeContent}</textarea>
            <div class="form-hint">Tip: Use <code>{{variable}}</code> placeholders for interactive fill-in prompts on insert.</div>
          </div>
        </div>
        <p class="form-status" id="form-status" role="alert"></p>
        <div class="modal-footer">
          <div class="modal-footer-left">
            ${prompt ? '<button class="btn btn-delete" data-gp-press id="modal-delete">Delete</button>' : ''}
          </div>
          <div class="modal-footer-right">
            <button class="btn btn-cancel" data-gp-press id="modal-cancel">Cancel</button>
            <button class="btn btn-save" data-gp-press id="modal-save">Save</button>
          </div>
        </div>
      </div>
    `;

    showSurface(overlay, 'modal', 'flex');

    const titleInput = overlay.querySelector('#prompt-title') as HTMLInputElement | null;
    const contentInput = overlay.querySelector('#prompt-content') as HTMLTextAreaElement | null;
    const tokenEstimateEl = overlay.querySelector('#content-token-estimate') as HTMLElement | null;
    const saveBtn = overlay.querySelector('#modal-save') as HTMLButtonElement | null;
    const updateContentMeta = () => {
      if (tokenEstimateEl) {
        const val = contentInput?.value || '';
        const vars = extractPromptVariables(val);
        const varNote = vars.length > 0 ? ` · ${vars.length} var${vars.length === 1 ? '' : 's'}` : '';
        tokenEstimateEl.textContent = `~${estimateTokens(val)} tokens${varNote}`;
      }
    };
    const updateSaveEnabled = () => {
      const currentTitle = (titleInput?.value || '').trim();
      const currentContent = (contentInput?.value || '').trim();
      if (saveBtn) {
        saveBtn.disabled = this.modalSaving || !(currentTitle.length > 0 && currentContent.length > 0);
      }
    };

    titleInput?.addEventListener('input', () => {
      this.resetDiscardConfirm(true);
      updateSaveEnabled();
    });
    titleInput?.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        if (!saveBtn?.disabled) void this.savePrompt();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        contentInput?.focus();
      }
    });
    contentInput?.addEventListener('input', () => {
      this.resetDiscardConfirm(true);
      updateContentMeta();
      updateSaveEnabled();
    });
    contentInput?.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        if (!saveBtn?.disabled) void this.savePrompt();
      }
    });
    updateContentMeta();
    updateSaveEnabled();

    overlay.querySelector('#modal-close')?.addEventListener('click', () => this.requestCloseModal('button'));
    overlay.querySelector('#modal-cancel')?.addEventListener('click', () => this.requestCloseModal('button'));
    overlay.querySelector('#modal-save')?.addEventListener('click', () => this.savePrompt());
    overlay.querySelector('#modal-delete')?.addEventListener('click', async () => {
      const deleteBtn = overlay.querySelector('#modal-delete') as HTMLButtonElement | null;
      if (!this.editingPrompt || !deleteBtn || this.modalSaving) return;

      if (!this.modalDeleteConfirm) {
        this.modalDeleteConfirm = true;
        deleteBtn.textContent = 'Confirm';
        deleteBtn.setAttribute('aria-label', 'Confirm Delete');
        deleteBtn.classList.add('confirming');
        if (this.modalDeleteTimer) {
          window.clearTimeout(this.modalDeleteTimer);
        }
        this.modalDeleteTimer = window.setTimeout(() => {
          this.modalDeleteConfirm = false;
          this.modalDeleteTimer = null;
          deleteBtn.textContent = 'Delete';
          deleteBtn.removeAttribute('aria-label');
          deleteBtn.classList.remove('confirming');
        }, 2200);
        return;
      }

      if (this.modalDeleteTimer) {
        window.clearTimeout(this.modalDeleteTimer);
        this.modalDeleteTimer = null;
      }
      const status = overlay.querySelector<HTMLElement>('#form-status')!;
      const deletingId = this.editingPrompt.id;
      const sessionId = this.modalSessionId;
      this.setModalBusy(true);
      try {
        await promptStore.delete(deletingId);
        if (this.modalSessionId !== sessionId) return;
        this.setModalBusy(false);
        if (status.isConnected && this.isEditing()) this.closeModal();
      } catch {
        if (this.modalSessionId !== sessionId) return;
        this.setModalBusy(false);
        status.textContent = 'Could not delete this prompt. Please try again.';
        updateSaveEnabled();
      }
    });

    overlay.onclick = (e) => {
      if (e.target === overlay) this.requestCloseModal('backdrop');
    };

    requestAnimationFrame(() => {
      if (overlay.dataset.gpMotionState === 'open') titleInput?.focus({ preventScroll: true });
    });
  }

  private hasUnsavedModalDraft(): boolean {
    const title = (this.shadow.getElementById('prompt-title') as HTMLInputElement | null)?.value ?? '';
    const content = (this.shadow.getElementById('prompt-content') as HTMLTextAreaElement | null)?.value ?? '';
    const category = (this.shadow.getElementById('prompt-category') as HTMLInputElement | null)?.value ?? '';
    const tags = (this.shadow.getElementById('prompt-tags') as HTMLInputElement | null)?.value ?? '';
    const shortcut = (this.shadow.getElementById('prompt-shortcut') as HTMLInputElement | null)?.value ?? '';
    const isFav = (this.shadow.getElementById('prompt-favorite') as HTMLInputElement | null)?.checked ?? false;
    return (
      title !== this.modalInitialTitle ||
      content !== this.modalInitialContent ||
      category !== this.modalInitialCategory ||
      tags !== this.modalInitialTags ||
      shortcut !== this.modalInitialShortcut ||
      isFav !== this.modalInitialFavorite
    );
  }

  private resetDiscardConfirm(clearMessage = false) {
    this.modalDiscardConfirm = false;
    if (this.modalDiscardTimer !== null) {
      window.clearTimeout(this.modalDiscardTimer);
      this.modalDiscardTimer = null;
    }
    if (clearMessage) {
      const status = this.shadow.getElementById('form-status');
      if (status?.dataset.gpDiscardNotice === '1') {
        status.textContent = '';
        delete status.dataset.gpDiscardNotice;
      }
    }
  }

  private requestCloseModal(source: 'escape' | 'backdrop' | 'button') {
    if (this.modalSaving) return;
    if (!this.hasUnsavedModalDraft() || this.modalDiscardConfirm) {
      this.closeModal();
      return;
    }
    this.modalDiscardConfirm = true;
    const status = this.shadow.getElementById('form-status');
    if (status) {
      status.dataset.gpDiscardNotice = '1';
      status.textContent = source === 'escape'
        ? 'Unsaved changes — press Esc again to discard.'
        : source === 'backdrop'
          ? 'Unsaved changes — click outside again to discard.'
          : 'Unsaved changes — click again to discard.';
    }
    if (this.modalDiscardTimer !== null) window.clearTimeout(this.modalDiscardTimer);
    this.modalDiscardTimer = window.setTimeout(() => {
      this.resetDiscardConfirm(true);
    }, 3000);
  }

  private setModalBusy(busy: boolean) {
    this.modalSaving = busy;
    const overlay = this.shadow.getElementById('modal-overlay');
    const dialog = overlay?.querySelector<HTMLElement>('.modal');
    dialog?.setAttribute('aria-busy', String(busy));
    overlay?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>(
      'input, textarea, button'
    ).forEach((control) => {
      control.disabled = busy;
    });
  }

  private closeModal(restoreFocus = true, force = false) {
    if (this.modalSaving && !force) return;
    this.modalSessionId += 1;
    this.modalSaving = false;
    this.resetDiscardConfirm();
    const overlay = this.shadow.getElementById('modal-overlay') as HTMLElement;
    hideSurface(overlay, () => { overlay.innerHTML = ''; });
    this.shadow.querySelector('.picker')?.removeAttribute('inert');
    if (restoreFocus) {
      const opener = this.editorOpener;
      const replacement = this.editingPrompt && Array.from(this.shadow.querySelectorAll<HTMLButtonElement>('.item-action-btn'))
        .find((button) => button.dataset.id === this.editingPrompt?.id);
      (opener?.isConnected ? opener : replacement || this.shadow.querySelector<HTMLButtonElement>('.btn-new'))?.focus();
    }
    this.editorOpener = null;
    this.editingPrompt = null;
    this.modalDeleteConfirm = false;
    if (this.modalDeleteTimer) {
      window.clearTimeout(this.modalDeleteTimer);
      this.modalDeleteTimer = null;
    }
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  private async savePrompt() {
    if (this.modalSaving) return;
    const titleInput = this.shadow.getElementById('prompt-title') as HTMLInputElement | null;
    const contentInput = this.shadow.getElementById('prompt-content') as HTMLTextAreaElement | null;
    const categoryInput = this.shadow.getElementById('prompt-category') as HTMLInputElement | null;
    const tagsInput = this.shadow.getElementById('prompt-tags') as HTMLInputElement | null;
    const shortcutInput = this.shadow.getElementById('prompt-shortcut') as HTMLInputElement | null;
    const favoriteInput = this.shadow.getElementById('prompt-favorite') as HTMLInputElement | null;
    const title = titleInput?.value.trim() ?? '';
    const content = contentInput?.value.trim() ?? '';
    const category = sanitizePromptCategory(categoryInput?.value ?? '');
    const tags = sanitizePromptTags(tagsInput?.value ?? '');
    const shortcut = sanitizePromptShortcut(shortcutInput?.value ?? '');
    const isFavorite = Boolean(favoriteInput?.checked);
    const status = this.shadow.getElementById('form-status');

    if (this.shadow.querySelector<HTMLButtonElement>('#modal-save')?.disabled) return;
    if (!title || !content) {
      if (status) status.textContent = 'Please fill in both Name and Prompt Content.';
      return;
    }

    const saveButton = this.shadow.getElementById('modal-save') as HTMLButtonElement | null;
    const sessionId = this.modalSessionId;
    this.setModalBusy(true);
    if (saveButton) saveButton.textContent = 'Saving…';
    if (status) status.textContent = '';
    try {
      await promptStore.save({
        id: this.editingPrompt?.id,
        title,
        content,
        category: category ?? '',
        tags: tags ?? [],
        shortcut: shortcut ?? '',
        isFavorite
      });
      if (this.modalSessionId !== sessionId) return;
      this.setModalBusy(false);
      if (status?.isConnected && this.isEditing()) this.closeModal();
    } catch {
      if (this.modalSessionId !== sessionId) return;
      this.setModalBusy(false);
      if (saveButton) {
        saveButton.textContent = 'Save';
        saveButton.disabled = !(title.length > 0 && content.length > 0);
      }
      if (status) status.textContent = 'Could not save this prompt. Your draft is still here; please try again.';
    }
  }

  private moveSelection(step: number, followFocus = true) {
    if (!this.visiblePromptIds.length) return;
    const currentIndex = this.selectedPromptId ? this.visiblePromptIds.indexOf(this.selectedPromptId) : -1;
    const baseIndex = currentIndex >= 0 ? currentIndex : 0;
    const nextIndex = (baseIndex + step + this.visiblePromptIds.length) % this.visiblePromptIds.length;
    this.selectedPromptId = this.visiblePromptIds[nextIndex];

    const list = this.shadow.getElementById('list-container') as HTMLElement | null;
    if (!list) return;
    let activeOptionId = '';
    list.querySelectorAll('.item').forEach((el) => {
      const row = el as HTMLElement;
      const isSelected = row.dataset.id === this.selectedPromptId;
      row.classList.toggle('selected', isSelected);
      row.setAttribute('aria-selected', String(isSelected));
      if (isSelected) {
        activeOptionId = row.id;
        row.scrollIntoView({ block: 'nearest' });
        if (followFocus && this.shadow.activeElement?.classList.contains('item-insert')) {
          row.querySelector<HTMLButtonElement>('.item-insert')?.focus();
        }
      }
    });
    const input = this.shadow.querySelector<HTMLInputElement>('.search-input');
    if (input) {
      if (activeOptionId) input.setAttribute('aria-activedescendant', activeOptionId);
      else input.removeAttribute('aria-activedescendant');
    }
  }

  private insertSelectedPrompt(keepOpen: boolean) {
    if (!this.selectedPromptId) return;
    const prompt = promptStore.getAll().find((item) => item.id === this.selectedPromptId);
    if (!prompt) return;
    void this.onSelect(prompt, keepOpen);
  }

  private renderFilterBar(allPrompts: Prompt[]) {
    const bar = this.shadow.getElementById('filter-bar');
    if (!bar) return;
    bar.replaceChildren();

    const favCount = allPrompts.filter((p) => p.isFavorite).length;
    const catCounts = new Map<string, number>();
    for (const p of allPrompts) {
      if (p.category) catCounts.set(p.category, (catCounts.get(p.category) ?? 0) + 1);
    }
    const categories = Array.from(catCounts.entries()).sort((a, b) => a[0].localeCompare(b[0]));

    const makePill = (label: string, count: number, active: boolean, onClick: () => void) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `filter-pill${active ? ' active' : ''}`;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(active));
      btn.innerHTML = `<span>${this.escapeHtml(label)}</span><span class="filter-pill-count">${count}</span>`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
      });
      bar.appendChild(btn);
    };

    makePill('All', allPrompts.length, !this.favoritesOnly && this.activeCategory === 'all', () => {
      this.favoritesOnly = false;
      this.activeCategory = 'all';
      this.updateList();
    });

    if (favCount > 0 || this.favoritesOnly) {
      makePill('★ Favorites', favCount, this.favoritesOnly, () => {
        this.favoritesOnly = !this.favoritesOnly;
        if (this.favoritesOnly) this.activeCategory = 'all';
        this.updateList();
      });
    }

    for (const [cat, count] of categories) {
      const lower = cat.toLowerCase();
      makePill(cat, count, !this.favoritesOnly && this.activeCategory === lower, () => {
        this.favoritesOnly = false;
        this.activeCategory = this.activeCategory === lower ? 'all' : lower;
        this.updateList();
      });
    }

    const tagBar = this.shadow.getElementById('active-tag-bar');
    if (tagBar) {
      if (this.activeTag) {
        tagBar.hidden = false;
        tagBar.innerHTML = `<span>Filtered by tag <strong>#${this.escapeHtml(this.activeTag)}</strong></span><button type="button" class="active-tag-clear">Clear ×</button>`;
        tagBar.querySelector('.active-tag-clear')?.addEventListener('click', (e) => {
          e.stopPropagation();
          this.activeTag = '';
          this.updateList();
        });
      } else {
        tagBar.hidden = true;
        tagBar.replaceChildren();
      }
    }
  }

  private updateList() {
    const list = this.shadow.getElementById('list-container');
    if (!list) return;

    const allPrompts = promptStore.getAll();
    this.renderFilterBar(allPrompts);

    const filtered = filterPrompts(allPrompts, {
      query: this.searchQuery,
      category: this.activeCategory,
      favoritesOnly: this.favoritesOnly,
      tag: this.activeTag
    });
    const displayPrompts = sortPrompts(filtered, this.sortMode);

    const focused = this.shadow.activeElement as HTMLElement | null;
    const focusedId = focused?.closest<HTMLElement>('.item')?.dataset.id;
    const focusedIndex = focusedId ? this.visiblePromptIds.indexOf(focusedId) : -1;
    list.replaceChildren();
    this.visiblePromptIds = displayPrompts.map((prompt) => prompt.id);
    const count = this.shadow.getElementById('library-count');
    if (count) count.textContent = `${displayPrompts.length} ${displayPrompts.length === 1 ? 'prompt' : 'prompts'}`;

    if (displayPrompts.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-box';
      const hasActiveFilter = Boolean(this.searchQuery || this.favoritesOnly || this.activeCategory !== 'all' || this.activeTag);
      empty.textContent = this.loadError ? 'Could not load prompts. Reopen to try again.'
        : hasActiveFilter ? 'No matching prompts' : 'Your library is empty. Add your first prompt.';
      if (this.loadError) empty.setAttribute('role', 'status');
      list.appendChild(empty);
      this.selectedPromptId = null;
      const searchInput = this.shadow.querySelector<HTMLInputElement>('.search-input');
      searchInput?.removeAttribute('aria-activedescendant');
      if (focusedId) {
        searchInput?.focus({ preventScroll: true });
      }
      if (this.searchQuery === '' || this.lockedHeight === null) {
        this.geometry = '';
        this.updatePosition();
      } else {
        this.syncListScrollFade(list);
      }
      return;
    }

    const focusedRemoved = Boolean(focusedId && !this.visiblePromptIds.includes(focusedId));
    const fallbackFocusIndex = focusedRemoved
      ? Math.min(Math.max(0, focusedIndex), displayPrompts.length - 1)
      : -1;
    if (focusedRemoved && fallbackFocusIndex >= 0) {
      this.selectedPromptId = this.visiblePromptIds[fallbackFocusIndex];
    } else if (!this.selectedPromptId || !this.visiblePromptIds.includes(this.selectedPromptId)) {
      this.selectedPromptId = this.visiblePromptIds[0];
    }

    let activeOptionId = '';
    displayPrompts.forEach((prompt, index) => {
      const item = document.createElement('div');
      const isSelected = this.selectedPromptId === prompt.id;
      item.id = `gp-prompt-opt-${index}`;
      item.className = 'item library';
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(isSelected));
      if (isSelected) {
        item.classList.add('selected');
        activeOptionId = item.id;
      }
      item.dataset.id = prompt.id;

      const content = document.createElement('div');
      content.className = 'item-content';
      const head = document.createElement('div');
      head.className = 'item-head';
      const title = document.createElement('div');
      title.className = 'item-title';
      if (prompt.isFavorite) {
        const star = document.createElement('span');
        star.className = 'item-star-pin';
        star.textContent = '★';
        title.appendChild(star);
      }
      title.appendChild(document.createTextNode(prompt.title));
      head.appendChild(title);

      const preview = document.createElement('div');
      preview.className = 'item-preview';
      for (const part of tokenizePromptPreview(prompt.content)) {
        if (part.isVariable) {
          const token = document.createElement('span');
          token.className = 'item-var';
          token.textContent = part.text;
          preview.appendChild(token);
        } else {
          preview.appendChild(document.createTextNode(part.text));
        }
      }
      content.appendChild(head);
      content.appendChild(preview);

      const hasMeta = Boolean(prompt.shortcut || prompt.category || prompt.tags?.length || prompt.usageCount > 0);
      if (hasMeta) {
        const metaRow = document.createElement('div');
        metaRow.className = 'item-meta-row';
        if (prompt.shortcut) {
          const badge = document.createElement('span');
          badge.className = 'item-badge item-badge-shortcut';
          badge.textContent = `/${prompt.shortcut}`;
          metaRow.appendChild(badge);
        }
        if (prompt.category) {
          const badge = document.createElement('span');
          badge.className = 'item-badge';
          badge.textContent = prompt.category;
          metaRow.appendChild(badge);
        }
        if (prompt.tags?.length) {
          for (const tag of prompt.tags.slice(0, 3)) {
            const tagBtn = document.createElement('button');
            tagBtn.type = 'button';
            tagBtn.className = 'item-badge item-badge-tag';
            tagBtn.textContent = `#${tag}`;
            tagBtn.title = `Filter by #${tag}`;
            tagBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              this.activeTag = this.activeTag === tag ? '' : tag;
              this.updateList();
            });
            metaRow.appendChild(tagBtn);
          }
        }
        if (prompt.usageCount > 0) {
          const usage = document.createElement('span');
          usage.className = 'item-usage';
          usage.textContent = `${prompt.usageCount}×`;
          metaRow.appendChild(usage);
        }
        content.appendChild(metaRow);
      }

      const insertButton = document.createElement('button');
      insertButton.type = 'button';
      insertButton.className = 'item-insert';
      insertButton.setAttribute('aria-label', `Insert ${prompt.title}`);
      insertButton.appendChild(content);
      item.appendChild(insertButton);

      const actions = document.createElement('div');
      actions.className = 'item-actions';

      const favBtn = document.createElement('button');
      favBtn.className = `item-action-btn${prompt.isFavorite ? ' fav-active' : ''}`;
      favBtn.dataset.action = 'favorite';
      favBtn.dataset.id = prompt.id;
      favBtn.title = prompt.isFavorite ? 'Remove from favorites' : 'Pin to favorites';
      favBtn.setAttribute('aria-label', favBtn.title);
      favBtn.type = 'button';
      favBtn.textContent = prompt.isFavorite ? '★' : '☆';
      favBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void promptStore.toggleFavorite(prompt);
      });

      const copyBtn = document.createElement('button');
      copyBtn.className = 'item-action-btn';
      copyBtn.dataset.action = 'copy';
      copyBtn.dataset.id = prompt.id;
      copyBtn.title = 'Copy prompt';
      copyBtn.setAttribute('aria-label', `Copy ${prompt.title}`);
      copyBtn.type = 'button';
      copyBtn.innerHTML = ICONS.copy;
      copyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void navigator.clipboard?.writeText(prompt.content).then(() => {
          copyBtn.innerHTML = ICONS.check;
          this.showStatusBanner(`Copied "${prompt.title}"`);
          window.setTimeout(() => { copyBtn.innerHTML = ICONS.copy; }, 1400);
        });
      });

      const dupBtn = document.createElement('button');
      dupBtn.className = 'item-action-btn';
      dupBtn.dataset.action = 'duplicate';
      dupBtn.dataset.id = prompt.id;
      dupBtn.title = 'Duplicate prompt';
      dupBtn.setAttribute('aria-label', `Duplicate ${prompt.title}`);
      dupBtn.type = 'button';
      dupBtn.innerHTML = ICONS.plus;
      dupBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void promptStore.duplicate(prompt).then(() => {
          this.showStatusBanner(`Duplicated "${prompt.title}"`);
        });
      });

      const editBtn = document.createElement('button');
      editBtn.className = 'item-action-btn';
      editBtn.dataset.action = 'edit';
      editBtn.dataset.id = prompt.id;
      editBtn.title = 'Edit';
      editBtn.setAttribute('aria-label', `Edit ${prompt.title}`);
      editBtn.type = 'button';
      editBtn.innerHTML = ICONS.edit;
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.showModal(prompt);
      });

      actions.append(favBtn, copyBtn, dupBtn, editBtn);
      item.appendChild(actions);

      item.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;
        if (target.closest('.item-actions') || target.closest('.item-badge-tag')) return;
        this.selectedPromptId = prompt.id;
        void this.onSelect(prompt, false);
      });
      item.addEventListener('mouseenter', () => {
        if (this.keyboardNavigating || this.selectedPromptId === prompt.id) return;
        this.selectedPromptId = prompt.id;
        this.moveSelection(0, false);
      });

      list.appendChild(item);
      if (focusedId === prompt.id) {
        (focused?.classList.contains('item-action-btn') ? editBtn : insertButton).focus({ preventScroll: true });
      } else if (focusedRemoved && index === fallbackFocusIndex) {
        insertButton.focus({ preventScroll: true });
      }
    });
    const searchInput = this.shadow.querySelector<HTMLInputElement>('.search-input');
    if (searchInput) {
      if (activeOptionId) searchInput.setAttribute('aria-activedescendant', activeOptionId);
      else searchInput.removeAttribute('aria-activedescendant');
    }
    if (this.searchQuery === '' || this.lockedHeight === null) {
      this.geometry = '';
      this.updatePosition();
    } else {
      this.syncListScrollFade(list);
    }
  }

  private async onSelect(prompt: Prompt, keepOpen: boolean) {
    if (!this.session || this.isEditing()) return;
    const session = this.session;
    let textToInsert = prompt.content;
    if (extractPromptVariables(prompt.content).length > 0) {
      if (!keepOpen) this.close();
      const filled = await promptForTemplateVariables(prompt.title, prompt.content);
      if (filled === null) return;
      textToInsert = filled;
    }
    if (!insertPrompt(session, textToInsert)) {
      this.close();
      return;
    }
    void promptStore.trackUsage(prompt.id).catch((error) =>
      console.warn('[Gemini Projects] Could not record prompt usage', error));
    if (keepOpen) {
      this.session = captureComposer(session.composer);
      this.searchQuery = '';
      const input = this.shadow.querySelector<HTMLInputElement>('.search-input')!;
      input.value = '';
      this.shadow.querySelector<HTMLButtonElement>('.search-clear')!.hidden = true;
      input.focus();
      this.updateList();
    } else {
      this.close();
    }
  }
}
