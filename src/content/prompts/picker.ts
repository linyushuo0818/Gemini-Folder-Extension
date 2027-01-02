import { t } from '../../shared/i18n';
import { extractPromptVariables, fillPromptVariables } from '../../shared/prompts';
import { Prompt, PromptStore, promptStore } from './store';
import {
  captureComposer,
  ComposerSession,
  computePromptPickerPlacement,
  findComposerRoot,
  insertPrompt,
  isCurrentComposer,
  PROMPT_PICKER_GAP,
  PROMPT_PICKER_MARGIN,
  restoreComposerFocus,
  tokenizePromptPreview
} from './composer';
import { createPromptEditorModal, type PromptEditorModal } from './promptEditorModal';
import { showSurface, hideSurface, setSurfaceOrigin } from '../ui/motion';
import {
  clearAdaptReader,
  clearDomSnapshotScratch,
  mountGlassLayer,
  NEUTRAL_CONTROL_GLASS_OPTICS,
  PRIMARY_ACTION_GLASS_OPTICS,
  SHADOW_GLASS_CSS,
  type GlassLayerHandle
} from '../ui/liquidGlass';
import { PENDING_NEW_CHAT_LAYOUT_EVENT, PROMPT_PICKER_LAYOUT_EVENT } from '../ui/panel/floatingWidgets';
import { PANEL_TITLE_TYPOGRAPHY } from '../ui/typography';
import { SURFACE_THEME_CSS } from '../ui/surfaceTheme';
import { observeGeminiTheme, resolveGeminiTheme, type GeminiTheme } from '../ui/theme';
import { renderUiIcon } from '../ui/uiIcons';

const PICKER_ID = 'gp-prompt-picker-root';
const FLOATING_CONTROL_SIZE = 34;

const ICONS = {
  search: renderUiIcon('search', 18),
  plus: renderUiIcon('plus', 20),
  edit: renderUiIcon('pencilLine', 18),
  pin: renderUiIcon('pin', 14),
  pinFilled: renderUiIcon('pinFilled', 14),
  back: renderUiIcon('chevronRight', 18),
  check: renderUiIcon('check', 18)
};

export class PromptPicker {
  private static instance: PromptPicker | null = null;
  private shadow: ShadowRoot;
  private host: HTMLElement;
  private readonly store: PromptStore;
  private readonly editorModal: PromptEditorModal;
  private readonly lifecycleController = new AbortController();
  private readonly stopThemeObserver: () => void;
  private readonly unsubscribeStore: () => void;
  private disposed = false;
  private isOpen = false;
  private searchQuery = '';
  private session: ComposerSession | null = null;
  private opener: HTMLElement | null = null;
  private positionFrame = 0;
  private transitionDeadline = 0;
  private positionController: AbortController | null = null;
  private positionResizeObserver: ResizeObserver | null = null;
  private livenessTimer: number | null = null;
  private geometry = '';
  private desiredHeight = 0;
  private lockedHeight: number | null = null;
  private loadError = false;
  private lastAccountScopeKey: string | null = null;
  private selectedPromptId: string | null = null;
  private visiblePromptIds: string[] = [];
  private keyboardNavigating = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private hasPointerSample = false;
  private refreshAttemptSeq = 0;
  private searchGlass: GlassLayerHandle | null = null;
  private createGlass: GlassLayerHandle | null = null;
  private varRawGlass: GlassLayerHandle | null = null;
  private varInsertGlass: GlassLayerHandle | null = null;
  private glassRepaintFrame = 0;
  private currentTheme: GeminiTheme = 'light';
  private pendingVariableFill: { prompt: Prompt; variables: string[]; keepOpen: boolean } | null = null;
  private draggedPromptId: string | null = null;
  private draggedPinnedGroup: boolean | null = null;
  private draggedScopeKey: string | null = null;
  private dropTargetId: string | null = null;
  private dropPosition: 'before' | 'after' | null = null;

  constructor(store: PromptStore = promptStore) {
    this.store = store;
    this.host = document.createElement('div');
    this.host.id = PICKER_ID;
    this.host.style.position = 'fixed';
    this.host.style.zIndex = '2147483647';
    this.host.style.display = 'none';
    this.host.style.pointerEvents = 'none';
    document.body.appendChild(this.host);

    this.shadow = this.host.attachShadow({ mode: 'open' });
    this.render();
    this.editorModal = createPromptEditorModal({
      shadow: this.shadow,
      store: this.store
    });
    this.stopThemeObserver = observeGeminiTheme((theme) => {
      this.currentTheme = theme;
      this.host.dataset.gpTheme = theme;
      this.syncGlassTheme(theme);
      this.editorModal.syncTheme(theme);
    });

    this.unsubscribeStore = this.store.subscribe(() => {
      const account = this.store.getAccountContext();
      const nextScopeKey = account.status === 'resolved' ? account.scopeKey : null;
      const scopeChanged = nextScopeKey !== this.lastAccountScopeKey;
      this.lastAccountScopeKey = nextScopeKey;
      if (scopeChanged) {
        this.refreshAttemptSeq += 1;
      }
      if (scopeChanged && this.isEditing()) {
        // 账号切换或失联时关闭旧账号的编辑弹窗，防止误保存到新账号。
        this.editorModal.close(false, true);
      }
      if (scopeChanged && this.pendingVariableFill) {
        this.exitVariableFill(false);
      }
      if (scopeChanged) {
        this.clearPromptDragState();
      }
      this.loadError = false;
      if (this.searchQuery === '') this.lockedHeight = null;
      if (this.isOpen) {
        if (account.status === 'resolved' && !this.store.isLoadedForCurrentScope()) {
          void this.triggerRefresh();
        }
        this.updateList();
      }
    });

    const { signal } = this.lifecycleController;
    document.addEventListener('mousedown', (event) => {
      if (!this.isOpen || this.isEditing()) return;
      const path = event.composedPath();
      if (!path.includes(this.host) && !path.includes(document.getElementById('gp-prompt-btn')!)) this.close();
    }, { capture: true, signal });

    document.addEventListener('keydown', (event) => {
      if (!this.isOpen || event.isComposing || event.keyCode === 229) return;
      const editing = this.isEditing();
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (editing) {
          this.editorModal.requestClose('escape');
        } else if (this.pendingVariableFill) {
          this.exitVariableFill(true);
        } else if (this.searchQuery) {
          this.clearSearch(true);
        } else {
          this.close(true);
        }
        return;
      }
      if (!event.composedPath().includes(this.host)) return;
      if (event.key === 'Tab') {
        const scope = this.shadow.querySelector(
          editing ? '#modal-overlay' : this.pendingVariableFill ? '#var-fill-view' : '.picker'
        )!;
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
      if (editing || this.pendingVariableFill) return;
      const target = event.composedPath()[0];
      if (!(target instanceof HTMLElement) || !target.matches('.search-input, .item-insert')) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        this.setKeyboardNavigating(true);
        this.moveSelection(event.key === 'ArrowDown' ? 1 : -1);
      } else if (event.key === 'Enter' && (target.matches('.search-input') || event.ctrlKey || event.metaKey || event.shiftKey)) {
        event.preventDefault();
        if (target.matches('.item-insert')) this.selectedPromptId = target.closest<HTMLElement>('.item')?.dataset.id ?? null;
        this.insertSelectedPrompt(event.ctrlKey || event.metaKey, event.shiftKey);
      }
    }, { capture: true, signal });
  }

  public static getInstance(store: PromptStore = promptStore): PromptPicker {
    if (!PromptPicker.instance || PromptPicker.instance.disposed) {
      PromptPicker.instance = new PromptPicker(store);
    }
    return PromptPicker.instance;
  }

  public static getActiveInstance(): PromptPicker | null {
    return PromptPicker.instance && !PromptPicker.instance.disposed ? PromptPicker.instance : null;
  }

  public static disposeInstance(): void {
    PromptPicker.instance?.dispose();
    PromptPicker.instance = null;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.refreshAttemptSeq += 1;
    this.isOpen = false;
    this.session = null;
    this.opener = null;
    this.pendingVariableFill = null;
    this.clearPromptDragState();
    this.unmountGlass();
    this.stopPositionTracking();
    this.editorModal.dispose();
    this.lifecycleController.abort();
    this.stopThemeObserver();
    this.unsubscribeStore();
    this.host.remove();
    if (PromptPicker.instance === this) {
      PromptPicker.instance = null;
    }
  }

  public isVisible(): boolean {
    return !this.disposed && (this.isOpen || this.isEditing());
  }

  public isEditing(): boolean {
    return !this.disposed && this.editorModal.isOpen();
  }

  public toggle(composer: HTMLElement, opener: HTMLElement | null) {
    if (this.disposed || this.isEditing()) return;
    if (this.isOpen) this.close(true);
    else this.open(captureComposer(composer), opener);
  }

  public open(session: ComposerSession, opener: HTMLElement | null) {
    if (this.disposed || this.isOpen) return;
    this.currentTheme = resolveGeminiTheme();
    this.host.dataset.gpTheme = this.currentTheme;
    this.isOpen = true;
    this.session = session;
    this.opener = opener;
    this.geometry = '';
    this.lockedHeight = null;
    this.selectedPromptId = null;
    this.visiblePromptIds = [];
    this.searchQuery = '';
    this.loadError = false;
    this.exitVariableFill(false);
    this.clearPromptDragState();
    this.setKeyboardNavigating(false);
    this.hasPointerSample = false;
    const account = this.store.getAccountContext();
    this.lastAccountScopeKey = account.status === 'resolved' ? account.scopeKey : null;

    this.host.style.display = 'block';
    this.host.style.pointerEvents = 'auto';
    const picker = this.shadow.querySelector<HTMLElement>('.picker')!;
    const input = this.shadow.querySelector<HTMLInputElement>('.search-input')!;
    input.value = '';
    showSurface(picker, 'menu', 'flex', () => this.updateList());
    if (account.status === 'resolved') {
      input.focus({ preventScroll: true });
    }
    this.startPositionTracking();
    this.mountGlass();
    if (account.status === 'resolved') {
      void this.triggerRefresh();
    }
  }

  private async triggerRefresh(): Promise<void> {
    const startScope = this.lastAccountScopeKey;
    const attemptSeq = ++this.refreshAttemptSeq;
    try {
      await this.store.refresh();
    } catch {
      const current = this.store.getAccountContext();
      const currentScope = current.status === 'resolved' ? current.scopeKey : null;
      if (!this.disposed && attemptSeq === this.refreshAttemptSeq && currentScope === startScope) {
        this.loadError = true;
        if (this.isOpen) this.updateList();
      }
    }
  }

  public close(restoreFocus = false) {
    const { session, opener } = this;
    this.refreshAttemptSeq += 1;
    this.isOpen = false;
    this.session = null;
    this.opener = null;
    this.exitVariableFill(false);
    this.clearPromptDragState();
    this.unmountGlass();
    this.stopPositionTracking();
    if (this.isEditing()) this.editorModal.close(false, true);
    this.host.style.pointerEvents = 'none';
    const picker = this.shadow.querySelector<HTMLElement>('.picker')!;
    hideSurface(picker, () => {
      if (!this.isOpen) this.host.style.display = 'none';
    });
    this.notifyLayoutChanged();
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
    window.addEventListener(PENDING_NEW_CHAT_LAYOUT_EVENT, this.syncPositionOrClose, { signal });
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

  private notifyLayoutChanged() {
    if (typeof window.dispatchEvent !== 'function') return;
    try {
      window.dispatchEvent(new CustomEvent(PROMPT_PICKER_LAYOUT_EVENT));
    } catch {
      window.dispatchEvent(new Event(PROMPT_PICKER_LAYOUT_EVENT));
    }
  }

  private getPendingNewChatClearanceTop(composerTop: number): number | null {
    const overlayHost = document.getElementById('gemini-projects-overlay');
    const pill = overlayHost?.shadowRoot?.querySelector<HTMLElement>('.gp-pending-new-chat');
    if (!pill || pill.hidden || pill.style.visibility === 'hidden') return null;
    const pillRect = pill.getBoundingClientRect();
    const pillHeight = pillRect.height || pill.offsetHeight;
    if (pillHeight <= 0) return null;
    // 以胶囊在输入框上方的自然高度计算避让上沿，避免胶囊水平避让时引发循环重排。
    return Math.min(composerTop, composerTop - 8 - pillHeight);
  }

  private updatePosition() {
    if (!this.session) return;
    const picker = this.shadow.querySelector<HTMLElement>('.picker')!;
    const composer = this.session.composer;
    const anchorEl = findComposerRoot(composer);
    const rect = anchorEl.getBoundingClientRect();
    const effectiveAnchorTop = this.getPendingNewChatClearanceTop(rect.top) ?? rect.top;
    const margin = PROMPT_PICKER_MARGIN;
    const gap = PROMPT_PICKER_GAP;
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const width = Math.max(0, Math.min(400, viewportWidth - margin * 2));
    const left = Math.round(Math.max(margin, Math.min(rect.left, viewportWidth - width - margin)));
    // 侧栏过渡只改变输入区的位置，已打开的 Picker 仍需重新锚定。
    const geometry = [
      left,
      width,
      viewportHeight,
      Math.round(effectiveAnchorTop),
      Math.round(rect.bottom)
    ].join();
    if (geometry === this.geometry) return;
    const widthChanged = picker.style.width !== `${width}px`;
    if (widthChanged) {
      picker.style.width = `${width}px`;
      this.lockedHeight = null;
    }
    if (widthChanged || !this.geometry || !this.desiredHeight) {
      this.desiredHeight = this.measureDesiredHeight(picker);
    }
    this.geometry = geometry;

    const placement = computePromptPickerPlacement({
      anchorTop: effectiveAnchorTop,
      anchorBottom: rect.bottom,
      desiredHeight: this.desiredHeight,
      viewportHeight,
      margin,
      gap
    });
    picker.style.maxHeight = `${placement.maxHeight}px`;
    picker.style.height = `${placement.height}px`;
    const top = placement.top;
    this.host.style.left = `${left}px`;
    this.host.style.top = `${top}px`;
    setSurfaceOrigin(picker, rect, left, top);
    this.syncListScrollFade(picker.querySelector<HTMLElement>('.list'));
    this.measureGlass();
    this.notifyLayoutChanged();
  }

  private mountGlass() {
    this.unmountGlass();
    const picker = this.shadow.querySelector<HTMLElement>('.picker');
    const searchBox = this.shadow.querySelector<HTMLElement>('.search-box');
    const createBtn = this.shadow.querySelector<HTMLElement>('.btn-new');
    if (!picker) return;
    // 面板主体保持纯净中性实底，仅对顶部常驻液态玻璃搜索栏与新建按钮启用 WebGL2 光学折射。
    if (searchBox) {
      this.searchGlass = mountGlassLayer(searchBox, {
        surface: 'liquid',
        theme: this.currentTheme,
        tint: 0.72,
        blur: 2.0,
        restHeight: FLOATING_CONTROL_SIZE,
        swell: false,
        pull: false,
        button: false,
        backdropStatic: true,
        backdropRoot: () => picker,
        optics: NEUTRAL_CONTROL_GLASS_OPTICS
      });
    }
    if (createBtn) {
      this.createGlass = mountGlassLayer(createBtn, {
        surface: 'liquid',
        theme: this.currentTheme,
        tint: 0.72,
        blur: 2.0,
        restHeight: FLOATING_CONTROL_SIZE,
        swell: true,
        pull: true,
        button: true,
        backdropStatic: true,
        backdropRoot: () => picker,
        optics: NEUTRAL_CONTROL_GLASS_OPTICS
      });
    }
  }

  private unmountVarGlass() {
    this.varRawGlass?.destroy();
    this.varRawGlass = null;
    this.varInsertGlass?.destroy();
    this.varInsertGlass = null;
  }

  private unmountGlass() {
    if (this.glassRepaintFrame) {
      cancelAnimationFrame(this.glassRepaintFrame);
      this.glassRepaintFrame = 0;
    }
    this.unmountVarGlass();
    this.createGlass?.destroy();
    this.createGlass = null;
    this.searchGlass?.destroy();
    this.searchGlass = null;
    clearDomSnapshotScratch();
    clearAdaptReader();
  }

  private syncGlassTheme(theme: GeminiTheme) {
    this.searchGlass?.update({ theme });
    this.createGlass?.update({ theme });
    this.varRawGlass?.update({ theme });
    this.varInsertGlass?.update({ theme });
  }

  private clearSearch(keepFocus = true) {
    const input = this.shadow.querySelector<HTMLInputElement>('.search-input');
    if (!input) return;
    input.value = '';
    this.searchQuery = '';
    this.updateList();
    if (keepFocus) input.focus({ preventScroll: true });
  }

  private measureGlass() {
    this.searchGlass?.measure();
    this.createGlass?.measure();
  }

  private repaintControlGlass() {
    if ((!this.searchGlass && !this.createGlass) || this.glassRepaintFrame) return;
    this.glassRepaintFrame = requestAnimationFrame(() => {
      this.glassRepaintFrame = 0;
      if (!this.isOpen || this.disposed) return;
      this.searchGlass?.repaint();
      this.createGlass?.repaint();
    });
  }

  private measureDesiredHeight(picker: HTMLElement): number {
    if (this.pendingVariableFill) {
      const varView = picker.querySelector<HTMLElement>('#var-fill-view');
      const borders = picker.offsetHeight - picker.clientHeight;
      if (varView) {
        const measured = varView.scrollHeight || varView.offsetHeight;
        if (measured > 0) return Math.max(180, measured + borders);
      }
      return Math.min(360, 132 + this.pendingVariableFill.variables.length * 64);
    }
    if (this.searchQuery !== '' && this.lockedHeight !== null) {
      return this.lockedHeight;
    }
    const header = picker.querySelector<HTMLElement>('.header')!;
    const list = picker.querySelector<HTMLElement>('.list')!;
    const listStyle = getComputedStyle(list);
    const listPaddingTop = parseFloat(listStyle.paddingTop) || 0;
    const listPaddingBottom = parseFloat(listStyle.paddingBottom) || 0;
    const rows = Array.from(list.children).slice(0, 4);
    const rowsHeight = rows.reduce((height, row) => {
      const styles = getComputedStyle(row);
      const rowHeight = parseFloat(styles.height) || (row as HTMLElement).offsetHeight;
      const marginBottom = parseFloat(styles.marginBottom) || 0;
      return height + rowHeight + marginBottom;
    }, 0);
    // 顶部控件绝对浮动在列表上方，列表顶内边距已包含控件高度；测试桩无样式计算时回退到 header 高度。
    const topClearance = Math.max(header.offsetHeight, listPaddingTop);
    const listHeight = (list.querySelector('.empty-box') ? Math.max(rowsHeight, 112) : rowsHeight) + topClearance + listPaddingBottom;
    const borders = picker.offsetHeight - picker.clientHeight;
    const height = listHeight + borders;
    if (this.searchQuery === '' && this.visiblePromptIds.length > 0) {
      this.lockedHeight = height;
    }
    return height;
  }

  private getStyles(): string {
    return `
      ${SURFACE_THEME_CSS}
      ${SHADOW_GLASS_CSS}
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
        --gp-surface: light-dark(#ffffff, #202124);
        --gp-fg: light-dark(#141416, #f5f5f7);
        --gp-fg-secondary: light-dark(#48484c, #c4c5ca);
        --gp-fg-tertiary: light-dark(#76767c, #94969d);
        --gp-border: light-dark(rgb(0 0 0 / .09), rgb(255 255 255 / .12));
        --gp-control-border: light-dark(rgb(0 0 0 / .08), rgb(255 255 255 / .12));
        --gp-surface-sunken: light-dark(rgb(255 255 255 / .88), rgb(41 42 45 / .88));
        --gp-bg-active: light-dark(rgb(0 0 0 / .055), rgb(255 255 255 / .09));
        --gp-bg-hover: var(--gp-bg-active);
        --glass-edge: light-dark(rgb(255 255 255 / .95), rgb(255 255 255 / .18));
        --gp-shadow-menu: 0 14px 36px light-dark(rgb(0 0 0 / .12), rgb(0 0 0 / .48)), 0 2px 8px light-dark(rgb(0 0 0 / .05), rgb(0 0 0 / .24));
        background: var(--gp-surface); color: var(--gp-fg);
        border: 1px solid var(--gp-border); border-radius: var(--gp-radius-library); corner-shape: var(--gp-corner-shape);
        box-shadow: var(--gp-shadow-menu);
        font-family: var(--gp-font-sans); font-size: 14px;
        --gp-motion-open: 150ms;
      }
      .picker[data-gp-motion-state="open"]:has(+ .modal-overlay[data-gp-motion-state="open"]) {
        opacity: 0; pointer-events: none; transform: scale(.97);
      }
      .header { position: absolute; top: 0; left: 0; right: 0; z-index: 2; display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 10px 10px 0; pointer-events: none; }
      .modal-title { margin: 0; ${PANEL_TITLE_TYPOGRAPHY} }
      .sr-only, .library-count { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
      .btn-new, .search-box {
        position: relative; display: flex; align-items: center; justify-content: center; pointer-events: auto;
        height: ${FLOATING_CONTROL_SIZE}px; min-width: 0; padding: 0; border: none;
        background: var(--gp-surface-sunken); border-radius: var(--gp-radius-pill); corner-shape: round;
        box-shadow: inset 0 1px 0 var(--glass-edge), 0 0 0 1px var(--gp-control-border), 0 1px 3px rgb(0 0 0 / .05);
        transition: background-color var(--gp-transition);
      }
      .btn-new { flex: 0 0 ${FLOATING_CONTROL_SIZE}px; }
      .search-box { flex: 1 1 auto; cursor: text; }
      .btn-new:hover:not(:disabled) { background-color: var(--gp-bg-hover); }
      .search-box:has(.search-input:focus-visible) { outline: 1px solid var(--gp-control-border); outline-offset: 1px; }
      .search-icon { display: flex; position: absolute; left: 11px; pointer-events: none; color: var(--gp-fg-secondary); }
      .search-input {
        position: relative; width: 100%; height: 100%; min-width: 0; border: 0; background: transparent;
        padding: 0 14px 0 36px; font-size: 14px; border-radius: inherit;
      }
      .search-input:focus-visible { outline: none; }
      .search-input::placeholder { color: var(--gp-fg-tertiary); }
      .list { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 52px var(--gp-library-inset) var(--gp-library-inset); border-radius: inherit; corner-shape: inherit; scrollbar-width: thin; scrollbar-color: var(--gp-border) transparent; }
      .list[data-gp-fade-top] { mask-image: linear-gradient(to bottom, transparent 0, transparent 10px, black 48px); -webkit-mask-image: linear-gradient(to bottom, transparent 0, transparent 10px, black 48px); }
      .list[data-gp-fade-bottom] { mask-image: linear-gradient(to bottom, black calc(100% - 18px), transparent 100%); -webkit-mask-image: linear-gradient(to bottom, black calc(100% - 18px), transparent 100%); }
      .list[data-gp-fade-top][data-gp-fade-bottom] { mask-image: linear-gradient(to bottom, transparent 0, transparent 10px, black 48px, black calc(100% - 18px), transparent 100%); -webkit-mask-image: linear-gradient(to bottom, transparent 0, transparent 10px, black 48px, black calc(100% - 18px), transparent 100%); }
      .empty-box { min-height: 112px; display: grid; place-content: center; gap: 10px; padding: 16px; text-align: center; color: var(--gp-fg-secondary); font-size: 14px; }
      .empty-actions { display: flex; justify-content: center; flex-wrap: wrap; gap: 8px; }
      .empty-action-btn { height: 30px; padding: 0 12px; border-radius: var(--gp-radius-control); corner-shape: var(--gp-corner-shape); border: 1px solid var(--gp-border); background: transparent; color: var(--gp-fg); font-size: 13px; font-weight: 500; transition: background var(--gp-transition); }
      .empty-action-btn:hover { background: var(--gp-bg-hover); }
      .item { position: relative; border-radius: var(--gp-radius-library-item); corner-shape: round; transition: background var(--gp-transition); }
      .item:not(:last-child) { margin-bottom: 2px; }
      .item:hover, .item.selected, .item:focus-within { background: var(--gp-bg-active); }
      .item.dragging { opacity: .45; }
      .item.item-drop-before::before, .item.item-drop-after::after {
        content: ''; position: absolute; left: 10px; right: 10px; height: 2px; border-radius: 999px;
        background: var(--gp-accent); pointer-events: none; z-index: 2;
      }
      .item.item-drop-before::before { top: -1px; }
      .item.item-drop-after::after { bottom: -1px; }
      .list[data-gp-keyboard-nav] .item:hover:not(.selected):not(:focus-within) { background: transparent; }
      .list[data-gp-keyboard-nav] .item:hover:not(.selected):not(:focus-within) .item-actions { opacity: 0; pointer-events: none; }
      .list:not([data-gp-keyboard-nav]):has(.item:hover) .item.selected:not(:hover):not(:focus-within) { background: transparent; }
      .list:not([data-gp-keyboard-nav]):has(.item:hover) .item.selected:not(:hover):not(:focus-within) .item-actions { opacity: 0; pointer-events: none; }
      .item-insert { display: flex; align-items: flex-start; gap: 10px; width: 100%; border: 0; background: transparent; text-align: start; padding: 8px 66px 8px 12px; border-radius: inherit; corner-shape: inherit; }
      .item-content { flex: 1; min-width: 0; }
      .item-title { font-size: 14px; line-height: 19.6px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .item-preview { font-size: 13px; line-height: 19px; color: color-mix(in srgb, var(--gp-fg-secondary) 75%, var(--gp-fg-tertiary)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .item-var { padding: 0 5px; border-radius: 5px; background: var(--gp-surface-sunken); color: var(--gp-fg); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; border: .5px solid var(--gp-control-border); }
      .item-pin-indicator { position: absolute; top: 50%; right: 12px; transform: translateY(-50%); display: grid; place-items: center; color: var(--gp-fg-tertiary); pointer-events: none; transition: opacity var(--gp-transition); }
      .item-pin-indicator svg { width: 13px; height: 13px; }
      .item:hover .item-pin-indicator, .item:focus-within .item-pin-indicator { opacity: 0; }
      .item-actions { position: absolute; top: 50%; transform: translateY(-50%); right: 8px; display: flex; gap: 2px; opacity: 0; pointer-events: none; transition: opacity var(--gp-transition); }
      .item:hover .item-actions, .item:focus-within .item-actions { opacity: 1; pointer-events: auto; }
      .item-action-btn { width: 28px; height: 28px; display: grid; place-items: center; padding: 0; border: 0; border-radius: var(--gp-radius-circle); background: transparent; color: var(--gp-fg-secondary); }
      .item-action-btn:hover { background: var(--gp-control-border); color: var(--gp-fg); }
      .item-action-btn.pinned { color: var(--gp-fg); }
      .item-action-btn svg { width: 14px; height: 14px; stroke-width: 1.75; }
      .picker[data-gp-var-fill="true"] .header,
      .picker[data-gp-var-fill="true"] .list { display: none; }
      .var-fill-view { display: none; flex-direction: column; min-height: 0; max-height: 100%; padding: 12px 12px 12px; gap: 10px; }
      .picker[data-gp-var-fill="true"] .var-fill-view { display: flex; }
      .var-fill-header { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .var-fill-back { width: 30px; height: 30px; flex: 0 0 30px; display: grid; place-items: center; padding: 0; border: 0; border-radius: var(--gp-radius-circle); background: transparent; color: var(--gp-fg-secondary); }
      .var-fill-back:hover { background: var(--gp-bg-hover); color: var(--gp-fg); }
      .var-fill-back svg { transform: rotate(180deg); display: block; }
      .var-fill-title { font-size: 14px; font-weight: 600; color: var(--gp-fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0; }
      .var-fill-fields { display: flex; flex-direction: column; gap: 10px; overflow-y: auto; overscroll-behavior: contain; padding: 2px 2px 4px; max-height: 240px; scrollbar-width: thin; scrollbar-color: var(--gp-border) transparent; }
      .var-field { display: flex; flex-direction: column; gap: 4px; }
      .var-field-label { font-size: 12px; font-weight: 500; color: var(--gp-fg-secondary); padding-left: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
      .var-field-input { width: 100%; min-height: 36px; max-height: 112px; padding: 7px 14px; border: 1px solid var(--gp-control-border); border-radius: 18px; background: var(--gp-surface-sunken); color: var(--gp-fg); font-size: 13.5px; line-height: 20px; resize: none; overflow-y: auto; transition: background-color var(--gp-transition), border-color var(--gp-transition), box-shadow var(--gp-transition); }
      .var-field-input:focus { outline: none; background: var(--gp-input-focus-bg); border-color: var(--gp-input-focus-border); box-shadow: var(--gp-input-focus-shadow); }
      .var-field-input::placeholder { color: var(--gp-fg-tertiary); }
      .var-fill-footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-top: 2px; }
      .var-btn-raw { height: 34px; padding: 0 14px; border-radius: var(--gp-radius-pill); border: 1px solid var(--gp-control-border); background: var(--gp-surface-sunken); color: var(--gp-fg-secondary); font-size: 13px; font-weight: 500; }
      .var-btn-raw:hover { background: var(--gp-bg-hover); color: var(--gp-fg); }
      .var-btn-insert { width: 34px; height: 34px; padding: 0; display: grid; place-items: center; border-radius: var(--gp-radius-circle); border: 1px solid var(--gp-accent); background: var(--gp-accent); color: var(--gp-accent-fg); }
      .var-btn-insert:hover { opacity: .9; }
      .modal-footer { flex-shrink: 0; background: var(--gp-surface); }
      .modal-overlay { position: fixed; inset: 0; z-index: 2147483647; display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--gp-backdrop); backdrop-filter: var(--gp-backdrop-blur); }
      .modal { --gp-panel-inset: 14px; width: min(540px, 100%); max-height: calc(100dvh - 32px); display: flex; flex-direction: column; overflow: hidden; background: var(--gp-surface); border: .5px solid var(--gp-border); border-radius: var(--gp-radius-prompt-modal); corner-shape: var(--gp-corner-shape); box-shadow: var(--gp-shadow); font: 14px var(--gp-font-sans); color: var(--gp-fg); }
      .modal-header { display: flex; flex-shrink: 0; align-items: center; justify-content: space-between; gap: 16px; padding: 20px 20px 0; }
      .modal-body { min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 14px var(--gp-panel-inset) 12px; display: flex; flex-direction: column; gap: 12px; }
      .modal-body > * { flex-shrink: 0; }
      .form-group { display: flex; flex-direction: column; gap: 8px; }
      .form-input, .textarea-shell { width: 100%; border: 1px solid var(--gp-control-border); background: var(--gp-surface-sunken); color: var(--gp-fg); font-size: 14px; line-height: 19.6px; transition: background-color var(--gp-transition), border-color var(--gp-transition), box-shadow var(--gp-transition); }
      .form-input { height: 36px; padding: 0 16px; border-radius: var(--gp-radius-pill); corner-shape: round; }
      .form-input:focus, .textarea-shell:focus-within { outline: none; background: var(--gp-input-focus-bg); border-color: var(--gp-input-focus-border); box-shadow: var(--gp-input-focus-shadow); }
      .form-input::placeholder, .form-textarea::placeholder { color: var(--gp-fg-tertiary); }
      .textarea-shell { display: flex; flex-direction: column; border-radius: var(--gp-radius-prompt-textarea); corner-shape: var(--gp-corner-shape); overflow: hidden; cursor: text; }
      .form-textarea { display: block; width: 100%; height: clamp(132px, 28vh, 240px); border: 0; background: transparent; color: inherit; font: inherit; resize: none; padding: 13px 16px 6px; }
      .form-textarea:focus { outline: none; }
      .content-meta { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 2px 14px 9px; min-height: 24px; pointer-events: none; }
      .content-vars { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; min-width: 0; overflow: hidden; }
      .content-vars[hidden] { display: none; }
      .content-var-chip { max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--gp-fg-secondary); background: var(--gp-surface); padding: 1px 6px; border-radius: var(--gp-radius-pill); border: .5px solid var(--gp-control-border); }
      .content-var-more { font-size: 11px; color: var(--gp-fg-tertiary); }
      .textarea-token { margin-left: auto; color: var(--gp-fg-tertiary); font-size: 11.5px; white-space: nowrap; font-variant-numeric: tabular-nums; }
      .modal-footer { padding: 2px var(--gp-prompt-footer-inset) var(--gp-prompt-footer-inset); display: flex; justify-content: space-between; align-items: center; gap: 8px; }
      .modal-footer-left, .modal-footer-right { display: flex; align-items: center; gap: 8px; }
      .modal-footer-right { margin-left: auto; }
      .modal-footer .btn { white-space: nowrap; }
      @media (max-width: 400px) { .modal-footer .btn { padding-inline: 12px; } }
      .btn { display: inline-flex; align-items: center; justify-content: center; height: var(--gp-prompt-action-height); padding: 0 18px; border-radius: var(--gp-radius-pill); corner-shape: round; border: 1px solid var(--gp-control-border); font-size: 14px; font-weight: 500; color: var(--gp-fg-secondary); background: var(--gp-surface-sunken); transition: background var(--gp-transition), border-color var(--gp-transition), color var(--gp-transition), opacity var(--gp-transition); }
      .btn:hover:not(:disabled) { background: var(--gp-bg-hover); color: var(--gp-fg); border-color: var(--gp-border); }
      .btn-save { width: var(--gp-prompt-action-height); padding: 0; border-radius: var(--gp-radius-circle); border-color: var(--gp-accent); background: var(--gp-accent); color: var(--gp-accent-fg); font-weight: 600; }
      .btn-save svg { display: block; }
      .btn-save:hover:not(:disabled) { background: var(--gp-accent); color: var(--gp-accent-fg); opacity: .88; }
      .btn-save:disabled { background: var(--gp-surface-elevated); border-color: transparent; color: var(--gp-fg-tertiary); opacity: 1; cursor: not-allowed; }
      .modal[aria-busy="true"] .btn-save svg { display: none; }
      .modal[aria-busy="true"] .btn-save::after {
        content: '';
        width: 16px;
        height: 16px;
        border: 2px solid currentColor;
        border-right-color: transparent;
        border-radius: 50%;
        animation: gp-prompt-save-spin .8s linear infinite;
      }
      @keyframes gp-prompt-save-spin { to { transform: rotate(1turn); } }
      .btn-delete { color: var(--gp-danger); border-color: transparent; background: transparent; }
      .btn-delete:hover:not(:disabled) { color: var(--gp-danger); background: color-mix(in srgb, var(--gp-danger) 10%, transparent); border-color: transparent; }
      .btn-delete.confirming { border-color: var(--gp-danger); background: color-mix(in srgb, var(--gp-danger) 10%, transparent); }
      .form-status { margin: 0; padding: 0 var(--gp-panel-inset) 12px; font-size: 12px; color: var(--gp-danger); }
      .form-status:empty { display: none; }
      @media (hover: none) { .item-actions { opacity: 1; pointer-events: auto; } }
      @media (prefers-reduced-transparency: reduce) { .picker { background: var(--gp-surface); backdrop-filter: none; } }
      @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
    `;
  }

  private render() {
    this.shadow.innerHTML = `
      <style>${this.getStyles()}</style>
      <div class="picker" role="dialog" aria-label="${t('promptLibraryTitle', 'Prompt Library')}">
        <div class="header">
          <span class="library-count" id="library-count" aria-live="polite" aria-atomic="true"></span>
          <div class="search-box">
            <span class="search-icon" aria-hidden="true">${ICONS.search}</span>
            <input class="search-input" type="text" title="${t('promptSearchPlaceholder', 'Search')}" placeholder="${t('promptSearchPlaceholder', 'Search')}" aria-label="${t('promptSearchAria', 'Search prompts')}" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="list-container" />
          </div>
          <button class="btn-new" type="button" data-gp-press id="btn-primary-action" title="${t('newPromptTitle', 'New Prompt')}" aria-label="${t('newPromptTitle', 'New Prompt')}">${ICONS.plus}</button>
        </div>
        <div class="list" id="list-container" role="listbox" aria-label="${t('promptsListAria', 'Prompts')}"></div>
        <div class="var-fill-view" id="var-fill-view" role="region" aria-label="${t('promptFillVarsAria', 'Fill prompt variables')}"></div>
      </div>
      <div class="modal-overlay" id="modal-overlay" style="display:none;"></div>
    `;

    const input = this.shadow.querySelector('.search-input') as HTMLInputElement;
    const searchBox = this.shadow.querySelector<HTMLElement>('.search-box');
    const picker = this.shadow.querySelector<HTMLElement>('.picker');
    picker?.addEventListener('transitionend', (event) => {
      if (event.target === picker && this.isOpen) this.measureGlass();
    });
    searchBox?.addEventListener('mousedown', (event) => {
      if (event.target !== input) {
        event.preventDefault();
        input.focus({ preventScroll: true });
      }
    });
    input.addEventListener('input', () => {
      this.searchQuery = input.value.toLowerCase();
      this.updateList();
    });
    const header = this.shadow.querySelector('.header');
    header?.addEventListener('mousedown', (e) => e.stopPropagation());

    this.shadow.getElementById('btn-primary-action')?.addEventListener('click', () => {
      if (this.store.getAccountContext().status !== 'resolved') return;
      this.editorModal.open();
    });
    const list = this.shadow.getElementById('list-container');
    list?.addEventListener('scroll', () => {
      this.syncListScrollFade(list);
      this.repaintControlGlass();
    }, { passive: true });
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
    const hasMoreAbove = list.scrollTop > 2;
    const hasMoreBelow = list.scrollHeight - list.scrollTop - list.clientHeight > 6;
    list.toggleAttribute('data-gp-fade-top', hasMoreAbove);
    list.toggleAttribute('data-gp-fade-bottom', hasMoreBelow);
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

  private insertSelectedPrompt(keepOpen: boolean, skipVariableFill = false) {
    if (!this.selectedPromptId) return;
    const prompt = this.store.getAll().find((item) => item.id === this.selectedPromptId);
    if (!prompt) return;
    void this.onSelect(prompt, keepOpen, skipVariableFill);
  }

  private clearPromptDragState() {
    this.draggedPromptId = null;
    this.draggedPinnedGroup = null;
    this.draggedScopeKey = null;
    this.dropTargetId = null;
    this.dropPosition = null;
    const list = this.shadow.getElementById('list-container');
    list?.querySelectorAll('.item').forEach((el) => {
      el.classList.remove('dragging', 'item-drop-before', 'item-drop-after');
    });
  }

  private commitPromptDrop() {
    const draggedId = this.draggedPromptId;
    const pinnedGroup = this.draggedPinnedGroup;
    const originScopeKey = this.draggedScopeKey;
    const targetId = this.dropTargetId;
    const position = this.dropPosition;
    this.clearPromptDragState();
    const account = this.store.getAccountContext();
    const currentScopeKey = account.status === 'resolved' ? account.scopeKey : null;
    if (!originScopeKey || currentScopeKey !== originScopeKey) return;
    if (!draggedId || pinnedGroup === null || !targetId || !position || draggedId === targetId) return;
    const groupIds = this.store
      .getAll()
      .filter((p) => (p.isPinned === true) === pinnedGroup)
      .map((p) => p.id);
    const fromIdx = groupIds.indexOf(draggedId);
    const targetIdx = groupIds.indexOf(targetId);
    if (fromIdx < 0 || targetIdx < 0) return;
    const nextOrder = groupIds.filter((id) => id !== draggedId);
    const insertBase = nextOrder.indexOf(targetId);
    if (insertBase < 0) return;
    nextOrder.splice(position === 'after' ? insertBase + 1 : insertBase, 0, draggedId);
    if (nextOrder.every((id, i) => id === groupIds[i])) return;
    void this.store.reorder(nextOrder, pinnedGroup).catch((error) =>
      console.warn('[Gemini Projects] Could not reorder prompts', error)
    );
  }

  private exitVariableFill(restoreSearchFocus: boolean) {
    if (!this.pendingVariableFill) return;
    this.pendingVariableFill = null;
    this.unmountVarGlass();
    const picker = this.shadow.querySelector<HTMLElement>('.picker');
    const view = this.shadow.getElementById('var-fill-view');
    picker?.removeAttribute('data-gp-var-fill');
    if (view) view.replaceChildren();
    if (this.isOpen) {
      this.geometry = '';
      this.updatePosition();
      if (restoreSearchFocus) {
        this.shadow.querySelector<HTMLInputElement>('.search-input')?.focus({ preventScroll: true });
      }
      this.repaintControlGlass();
    }
  }

  private enterVariableFill(prompt: Prompt, variables: string[], keepOpen: boolean) {
    const picker = this.shadow.querySelector<HTMLElement>('.picker');
    const view = this.shadow.getElementById('var-fill-view');
    if (!picker || !view) return;
    this.pendingVariableFill = { prompt, variables, keepOpen };
    this.unmountVarGlass();
    picker.setAttribute('data-gp-var-fill', 'true');
    view.replaceChildren();

    const header = document.createElement('div');
    header.className = 'var-fill-header';
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'var-fill-back';
    backBtn.setAttribute('aria-label', t('promptBackToList', 'Back to prompts'));
    backBtn.title = t('actionBack', 'Back');
    backBtn.innerHTML = ICONS.back;
    backBtn.addEventListener('click', () => this.exitVariableFill(true));
    const titleEl = document.createElement('div');
    titleEl.className = 'var-fill-title';
    titleEl.textContent = prompt.title;
    header.appendChild(backBtn);
    header.appendChild(titleEl);

    const fields = document.createElement('div');
    fields.className = 'var-fill-fields';
    const inputs: Array<{ name: string; input: HTMLTextAreaElement }> = [];

    const submitFilled = (raw: boolean) => {
      if (!this.pendingVariableFill) return;
      const values: Record<string, string> = Object.create(null);
      if (!raw) {
        for (const item of inputs) values[item.name] = item.input.value;
      }
      const text = raw ? prompt.content : fillPromptVariables(prompt.content, values);
      const nextKeepOpen = this.pendingVariableFill.keepOpen;
      this.exitVariableFill(false);
      this.commitPromptInsert(prompt, text, nextKeepOpen);
    };

    variables.forEach((name, index) => {
      const field = document.createElement('label');
      field.className = 'var-field';
      const labelText = document.createElement('span');
      labelText.className = 'var-field-label';
      labelText.textContent = name;
      const input = document.createElement('textarea');
      input.rows = 1;
      input.className = 'var-field-input';
      input.dataset.gpVarName = name;
      input.placeholder = `{{${name}}}`;
      input.setAttribute('aria-label', name);
      input.addEventListener('input', () => {
        input.style.height = 'auto';
        if (input.scrollHeight > 0) {
          input.style.height = `${Math.min(112, Math.max(36, input.scrollHeight))}px`;
        }
      });
      input.addEventListener('keydown', (event) => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          event.stopPropagation();
          if (event.metaKey || event.ctrlKey || index === variables.length - 1) {
            submitFilled(false);
          } else {
            inputs[index + 1]?.input.focus();
          }
        }
      });
      field.appendChild(labelText);
      field.appendChild(input);
      fields.appendChild(field);
      inputs.push({ name, input });
    });

    const footer = document.createElement('div');
    footer.className = 'var-fill-footer';
    const rawBtn = document.createElement('button');
    rawBtn.type = 'button';
    rawBtn.className = 'var-btn-raw';
    rawBtn.dataset.gpPress = '';
    rawBtn.textContent = t('promptInsertRaw', 'Insert raw');
    rawBtn.addEventListener('click', () => submitFilled(true));

    const insertBtn = document.createElement('button');
    insertBtn.type = 'button';
    insertBtn.className = 'var-btn-insert';
    insertBtn.dataset.gpPress = '';
    insertBtn.setAttribute('aria-label', t('promptInsertAria', 'Insert prompt'));
    insertBtn.title = t('actionInsert', 'Insert');
    insertBtn.innerHTML = ICONS.check;
    insertBtn.addEventListener('click', () => submitFilled(false));

    footer.appendChild(rawBtn);
    footer.appendChild(insertBtn);

    view.appendChild(header);
    view.appendChild(fields);
    view.appendChild(footer);

    this.varRawGlass = mountGlassLayer(rawBtn, {
      surface: 'liquid',
      theme: this.currentTheme,
      tint: 0.72,
      blur: 2.0,
      restHeight: FLOATING_CONTROL_SIZE,
      swell: true,
      pull: true,
      button: true,
      backdropStatic: true,
      backdropRoot: () => picker,
      optics: NEUTRAL_CONTROL_GLASS_OPTICS
    });
    this.varInsertGlass = mountGlassLayer(insertBtn, {
      surface: 'liquid',
      theme: this.currentTheme,
      tint: 0.84,
      blur: 1.6,
      restHeight: FLOATING_CONTROL_SIZE,
      swell: true,
      pull: true,
      button: true,
      backdropStatic: true,
      backdropRoot: () => picker,
      optics: PRIMARY_ACTION_GLASS_OPTICS
    });

    this.geometry = '';
    this.updatePosition();
    inputs[0]?.input.focus({ preventScroll: true });
  }

  private updateList() {
    const list = this.shadow.getElementById('list-container');
    if (!list) return;

    const account = this.store.getAccountContext();
    const searchInput = this.shadow.querySelector<HTMLInputElement>('.search-input');
    const primaryBtn = this.shadow.getElementById('btn-primary-action') as HTMLButtonElement | null;
    const count = this.shadow.getElementById('library-count');

    if (account.status !== 'resolved') {
      list.replaceChildren();
      this.visiblePromptIds = [];
      this.selectedPromptId = null;
      if (count) count.textContent = '';
      if (searchInput) {
        searchInput.disabled = true;
        searchInput.removeAttribute('aria-activedescendant');
      }
      if (primaryBtn) primaryBtn.disabled = true;

      const box = document.createElement('div');
      box.className = 'empty-box';
      box.setAttribute('role', 'status');
      box.dataset.gpPromptAccountStatus = account.status;
      const msg = document.createElement('div');
      msg.textContent = account.status === 'resolving'
        ? t('accountConfirming', 'Confirming your Google account...')
        : t('accountUnavailable', "Couldn't confirm your Google account.");
      box.appendChild(msg);

      if (account.status === 'unavailable') {
        const actions = document.createElement('div');
        actions.className = 'empty-actions';
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'empty-action-btn';
        retryBtn.dataset.gpPromptAction = 'retry-account';
        retryBtn.textContent = t('actionTryAgain', 'Try again');
        retryBtn.addEventListener('click', () => this.store.retryAccount());
        actions.appendChild(retryBtn);

        if (account.canReload) {
          const reloadBtn = document.createElement('button');
          reloadBtn.type = 'button';
          reloadBtn.className = 'empty-action-btn';
          reloadBtn.dataset.gpPromptAction = 'reload-page';
          reloadBtn.textContent = t('actionReloadGemini', 'Reload Gemini');
          reloadBtn.addEventListener('click', () => this.store.reloadPage());
          actions.appendChild(reloadBtn);
        }
        box.appendChild(actions);
      }

      list.appendChild(box);
      this.geometry = '';
      this.updatePosition();
      return;
    }

    if (searchInput) searchInput.disabled = false;
    if (primaryBtn) primaryBtn.disabled = false;

    const allPrompts = this.store.getAll();
    const displayPrompts = allPrompts.filter((p) =>
      p.title.toLowerCase().includes(this.searchQuery) ||
      p.content.toLowerCase().includes(this.searchQuery)
    );

    const focused = this.shadow.activeElement as HTMLElement | null;
    const focusedId = focused?.closest<HTMLElement>('.item')?.dataset.id;
    const focusedIndex = focusedId ? this.visiblePromptIds.indexOf(focusedId) : -1;
    list.replaceChildren();
    this.visiblePromptIds = displayPrompts.map((prompt) => prompt.id);
    if (count) count.textContent = `${displayPrompts.length} ${displayPrompts.length === 1 ? 'prompt' : 'prompts'}`;

    if (displayPrompts.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-box';
      empty.textContent = this.loadError ? t('promptLoadError', 'Could not load prompts. Reopen to try again.')
        : !this.store.isLoadedForCurrentScope() ? t('promptLoading', 'Loading prompts...')
        : this.searchQuery ? t('promptNoMatch', 'No matching prompts') : t('promptEmptyLibrary', 'Your library is empty. Add your first prompt.');
      if (this.loadError) empty.setAttribute('role', 'status');
      list.appendChild(empty);
      this.selectedPromptId = null;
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
    const canDragReorder = this.searchQuery === '' && displayPrompts.length > 1;
    displayPrompts.forEach((prompt, index) => {
      const item = document.createElement('div');
      const isSelected = this.selectedPromptId === prompt.id;
      const isPinned = prompt.isPinned === true;
      item.id = `gp-prompt-opt-${index}`;
      item.className = 'item library';
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(isSelected));
      if (isSelected) {
        item.classList.add('selected');
        activeOptionId = item.id;
      }
      if (isPinned) {
        item.classList.add('is-pinned');
        item.dataset.pinned = 'true';
      }
      item.dataset.id = prompt.id;
      if (canDragReorder) {
        item.draggable = true;
        item.addEventListener('dragstart', (event) => {
          const account = this.store.getAccountContext();
          if (account.status !== 'resolved') return;
          this.draggedPromptId = prompt.id;
          this.draggedPinnedGroup = isPinned;
          this.draggedScopeKey = account.scopeKey;
          item.classList.add('dragging');
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', prompt.id);
          }
        });
        item.addEventListener('dragover', (event) => {
          if (!this.draggedPromptId || this.draggedPromptId === prompt.id || this.draggedPinnedGroup !== isPinned) return;
          event.preventDefault();
          const rect = item.getBoundingClientRect();
          const midY = rect.top + rect.height / 2;
          const pos: 'before' | 'after' = event.clientY >= midY ? 'after' : 'before';
          if (this.dropTargetId !== prompt.id || this.dropPosition !== pos) {
            list.querySelectorAll('.item-drop-before, .item-drop-after').forEach((el) => {
              el.classList.remove('item-drop-before', 'item-drop-after');
            });
            this.dropTargetId = prompt.id;
            this.dropPosition = pos;
            item.classList.add(pos === 'before' ? 'item-drop-before' : 'item-drop-after');
          }
        });
        item.addEventListener('drop', (event) => {
          if (!this.draggedPromptId || this.draggedPinnedGroup !== isPinned) return;
          event.preventDefault();
          this.commitPromptDrop();
        });
        item.addEventListener('dragend', () => {
          this.clearPromptDragState();
        });
      }

      const content = document.createElement('div');
      content.className = 'item-content';
      const title = document.createElement('div');
      title.className = 'item-title';
      title.textContent = prompt.title;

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
      content.appendChild(title);
      content.appendChild(preview);

      const insertButton = document.createElement('button');
      insertButton.type = 'button';
      insertButton.className = 'item-insert';
      insertButton.setAttribute('aria-label', `Insert ${prompt.title}`);
      insertButton.appendChild(content);
      item.appendChild(insertButton);

      if (isPinned) {
        const pinIndicator = document.createElement('span');
        pinIndicator.className = 'item-pin-indicator';
        pinIndicator.setAttribute('aria-hidden', 'true');
        pinIndicator.innerHTML = ICONS.pinFilled;
        item.appendChild(pinIndicator);
      }

      const actions = document.createElement('div');
      actions.className = 'item-actions';

      const pinBtn = document.createElement('button');
      pinBtn.className = `item-action-btn${isPinned ? ' pinned' : ''}`;
      pinBtn.dataset.action = 'pin';
      pinBtn.dataset.id = prompt.id;
      pinBtn.title = isPinned ? t('actionUnpin', 'Unpin') : t('actionPin', 'Pin');
      pinBtn.setAttribute('aria-label', `${isPinned ? t('actionUnpin', 'Unpin') : t('actionPin', 'Pin')} ${prompt.title}`);
      pinBtn.setAttribute('aria-pressed', String(isPinned));
      pinBtn.type = 'button';
      pinBtn.innerHTML = isPinned ? ICONS.pinFilled : ICONS.pin;
      pinBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void this.store.setPinned(prompt.id, !isPinned).catch((error) =>
          console.warn('[Gemini Projects] Could not toggle prompt pin', error)
        );
      });

      const editBtn = document.createElement('button');
      editBtn.className = 'item-action-btn';
      editBtn.dataset.action = 'edit';
      editBtn.dataset.id = prompt.id;
      editBtn.title = t('actionEdit', 'Edit');
      editBtn.setAttribute('aria-label', `${t('actionEdit', 'Edit')} ${prompt.title}`);
      editBtn.type = 'button';
      editBtn.innerHTML = ICONS.edit;
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.editorModal.open(prompt);
      });

      actions.appendChild(pinBtn);
      actions.appendChild(editBtn);
      item.appendChild(actions);

      item.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;
        if (target.closest('.item-actions')) return;
        this.selectedPromptId = prompt.id;
        void this.onSelect(prompt, false, e.shiftKey);
      });
      item.addEventListener('mouseenter', () => {
        if (this.keyboardNavigating || this.selectedPromptId === prompt.id) return;
        this.selectedPromptId = prompt.id;
        this.moveSelection(0, false);
      });

      list.appendChild(item);
      if (focusedId === prompt.id) {
        const focusAction = focused?.dataset.action;
        const targetBtn = focusAction === 'pin' ? pinBtn : focusAction === 'edit' ? editBtn : insertButton;
        targetBtn.focus({ preventScroll: true });
      } else if (focusedRemoved && index === fallbackFocusIndex) {
        insertButton.focus({ preventScroll: true });
      }
    });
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
    this.repaintControlGlass();
  }

  private commitPromptInsert(prompt: Prompt, text: string, keepOpen: boolean) {
    if (!this.session || this.isEditing()) return;
    if (!insertPrompt(this.session, text)) {
      this.close();
      return;
    }
    void this.store.trackUsage(prompt.id).catch((error) =>
      console.warn('[Gemini Projects] Could not record prompt usage', error));
    if (keepOpen) {
      this.session = captureComposer(this.session.composer);
      this.clearSearch(true);
    } else {
      this.close();
    }
  }

  private onSelect(prompt: Prompt, keepOpen: boolean, skipVariableFill = false) {
    if (!this.session || this.isEditing()) return;
    const variables = skipVariableFill ? [] : extractPromptVariables(prompt.content);
    if (variables.length > 0) {
      this.enterVariableFill(prompt, variables, keepOpen);
      return;
    }
    this.commitPromptInsert(prompt, prompt.content, keepOpen);
  }
}
