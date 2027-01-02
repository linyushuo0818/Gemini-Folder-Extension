import { t } from '../../shared/i18n';
import { extractPromptVariables } from '../../shared/prompts';
import {
  clearAdaptReader,
  clearDomSnapshotScratch,
  DISABLED_ACTION_GLASS_OPTICS,
  mountGlassLayer,
  NEUTRAL_CONTROL_GLASS_OPTICS,
  PRIMARY_ACTION_GLASS_OPTICS,
  type GlassLayerHandle
} from '../ui/liquidGlass';
import { hideSurface, showSurface } from '../ui/motion';
import { resolveGeminiTheme, type GeminiTheme } from '../ui/theme';
import { renderUiIcon } from '../ui/uiIcons';
import type { Prompt, PromptStore } from './store';

const SAVE_ICON = renderUiIcon('check', 22);

// 兼顾中英文混排的粗略 token 估算（中日韩字符约 1 token，其余字符约 0.25 token）。
export function estimateTokens(text: string): number {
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

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface PromptEditorModalOptions {
  shadow: ShadowRoot;
  store: PromptStore;
}

export interface PromptEditorModal {
  open(prompt?: Prompt, opener?: HTMLElement | null): void;
  close(restoreFocus?: boolean, force?: boolean): void;
  requestClose(source: 'escape' | 'backdrop' | 'button'): void;
  syncTheme(theme: GeminiTheme): void;
  isOpen(): boolean;
  dispose(): void;
}

export function createPromptEditorModal(options: PromptEditorModalOptions): PromptEditorModal {
  const { shadow, store } = options;

  let editorOpener: HTMLElement | null = null;
  let editingPrompt: Prompt | null = null;
  let initialTitle = '';
  let initialContent = '';
  let deleteConfirm = false;
  let deleteTimer: number | null = null;
  let discardConfirm = false;
  let discardTimer: number | null = null;
  let saving = false;
  let sessionId = 0;
  let currentTheme: GeminiTheme = resolveGeminiTheme();
  let saveGlass: GlassLayerHandle | null = null;
  let cancelGlass: GlassLayerHandle | null = null;
  let deleteGlass: GlassLayerHandle | null = null;
  let lastSaveGlassKey = '';

  function getSaveGlassPatch(disabled: boolean) {
    return {
      theme: currentTheme,
      tint: disabled ? 0.86 : 0.84,
      swell: !disabled,
      pull: !disabled,
      button: !disabled,
      optics: disabled ? DISABLED_ACTION_GLASS_OPTICS : PRIMARY_ACTION_GLASS_OPTICS
    };
  }

  function syncSaveGlass() {
    if (!saveGlass) return;
    const saveBtn = shadow.getElementById('modal-save') as HTMLButtonElement | null;
    const disabled = Boolean(saveBtn?.disabled || saving);
    const key = `${currentTheme}:${disabled}`;
    if (key === lastSaveGlassKey) return;
    lastSaveGlassKey = key;
    saveGlass.update(getSaveGlassPatch(disabled));
  }

  function unmountGlass() {
    lastSaveGlassKey = '';
    saveGlass?.destroy();
    saveGlass = null;
    cancelGlass?.destroy();
    cancelGlass = null;
    deleteGlass?.destroy();
    deleteGlass = null;
    clearDomSnapshotScratch();
    clearAdaptReader();
  }

  function mountGlass(overlay: HTMLElement) {
    unmountGlass();
    currentTheme = resolveGeminiTheme();
    const dialog = overlay.querySelector<HTMLElement>('.modal');
    const saveBtn = overlay.querySelector<HTMLButtonElement>('#modal-save');
    const cancelBtn = overlay.querySelector<HTMLButtonElement>('#modal-cancel');
    const deleteBtn = overlay.querySelector<HTMLButtonElement>('#modal-delete');
    if (!dialog) return;

    if (saveBtn) {
      const disabled = Boolean(saveBtn.disabled || saving);
      lastSaveGlassKey = `${currentTheme}:${disabled}`;
      saveGlass = mountGlassLayer(saveBtn, {
        surface: 'liquid',
        blur: 1.6,
        restHeight: 36,
        backdropStatic: true,
        backdropRoot: () => dialog,
        ...getSaveGlassPatch(disabled)
      });
    }
    if (cancelBtn) {
      cancelGlass = mountGlassLayer(cancelBtn, {
        surface: 'liquid',
        theme: currentTheme,
        tint: 0.72,
        blur: 2.0,
        restHeight: 36,
        swell: true,
        pull: true,
        button: true,
        backdropStatic: true,
        backdropRoot: () => dialog,
        optics: NEUTRAL_CONTROL_GLASS_OPTICS
      });
    }
    if (deleteBtn) {
      deleteGlass = mountGlassLayer(deleteBtn, {
        surface: 'liquid',
        theme: currentTheme,
        tint: 0.72,
        blur: 2.0,
        restHeight: 36,
        swell: true,
        pull: true,
        button: true,
        backdropStatic: true,
        backdropRoot: () => dialog,
        optics: NEUTRAL_CONTROL_GLASS_OPTICS
      });
    }
    dialog.addEventListener('transitionend', (event) => {
      if (event.target === dialog && isOpen()) {
        saveGlass?.measure();
        cancelGlass?.measure();
        deleteGlass?.measure();
      }
    });
  }

  function syncTheme(theme: GeminiTheme) {
    currentTheme = theme;
    syncSaveGlass();
    cancelGlass?.update({ theme });
    deleteGlass?.update({ theme });
  }

  function getOverlay(): HTMLElement | null {
    return shadow.getElementById('modal-overlay');
  }

  function isOpen(): boolean {
    return getOverlay()?.dataset.gpMotionState === 'open';
  }

  function hasUnsavedDraft(): boolean {
    const title = (shadow.getElementById('prompt-title') as HTMLInputElement | null)?.value ?? '';
    const content = (shadow.getElementById('prompt-content') as HTMLTextAreaElement | null)?.value ?? '';
    return title !== initialTitle || content !== initialContent;
  }

  function clearDeleteTimer() {
    if (deleteTimer !== null) {
      window.clearTimeout(deleteTimer);
      deleteTimer = null;
    }
  }

  function resetDiscardConfirm(clearMessage = false) {
    discardConfirm = false;
    if (discardTimer !== null) {
      window.clearTimeout(discardTimer);
      discardTimer = null;
    }
    if (clearMessage) {
      const status = shadow.getElementById('form-status');
      if (status?.dataset.gpDiscardNotice === '1') {
        status.textContent = '';
        delete status.dataset.gpDiscardNotice;
      }
    }
  }

  function setBusy(busy: boolean) {
    saving = busy;
    const overlay = getOverlay();
    const dialog = overlay?.querySelector<HTMLElement>('.modal');
    dialog?.setAttribute('aria-busy', String(busy));
    overlay?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>(
      'input, textarea, button'
    ).forEach((control) => {
      control.disabled = busy;
    });
    syncSaveGlass();
  }

  function close(restoreFocus = true, force = false) {
    if (saving && !force) return;
    sessionId += 1;
    saving = false;
    unmountGlass();
    resetDiscardConfirm();
    clearDeleteTimer();
    const overlay = getOverlay();
    if (overlay) {
      hideSurface(overlay, () => { overlay.innerHTML = ''; });
    }
    shadow.querySelector('.picker')?.removeAttribute('inert');
    if (restoreFocus) {
      const opener = editorOpener;
      const replacement = editingPrompt && Array.from(shadow.querySelectorAll<HTMLButtonElement>('.item-action-btn'))
        .find((button) => button.dataset.id === editingPrompt?.id);
      (opener?.isConnected ? opener : replacement || shadow.querySelector<HTMLButtonElement>('.btn-new'))?.focus();
    }
    editorOpener = null;
    editingPrompt = null;
    deleteConfirm = false;
  }

  function requestClose(source: 'escape' | 'backdrop' | 'button') {
    if (saving) return;
    if (!hasUnsavedDraft() || discardConfirm) {
      close();
      return;
    }
    discardConfirm = true;
    const status = shadow.getElementById('form-status');
    if (status) {
      status.dataset.gpDiscardNotice = '1';
      status.textContent = source === 'escape'
        ? t('promptUnsavedEsc', 'Unsaved changes — press Esc again to discard.')
        : source === 'backdrop'
          ? t('promptUnsavedBackdrop', 'Unsaved changes — click outside again to discard.')
          : t('promptUnsavedButton', 'Unsaved changes — click again to discard.');
    }
    if (discardTimer !== null) window.clearTimeout(discardTimer);
    discardTimer = window.setTimeout(() => {
      resetDiscardConfirm(true);
    }, 3000);
  }

  async function savePrompt() {
    if (saving) return;
    const titleInput = shadow.getElementById('prompt-title') as HTMLInputElement | null;
    const contentInput = shadow.getElementById('prompt-content') as HTMLTextAreaElement | null;
    const title = titleInput?.value.trim() ?? '';
    const content = contentInput?.value.trim() ?? '';
    const status = shadow.getElementById('form-status');

    if (shadow.querySelector<HTMLButtonElement>('#modal-save')?.disabled) return;
    if (!title || !content) {
      if (status) status.textContent = t('promptRequiredFields', 'Please fill in both Name and Prompt Content.');
      return;
    }

    const saveButton = shadow.getElementById('modal-save') as HTMLButtonElement | null;
    const currentSession = sessionId;
    setBusy(true);
    if (saveButton) {
      const savingLabel = t('actionSaving', 'Saving…');
      saveButton.setAttribute('aria-label', savingLabel);
      saveButton.title = savingLabel;
    }
    if (status) status.textContent = '';
    try {
      await store.save({
        id: editingPrompt?.id,
        title,
        content
      });
      if (sessionId !== currentSession) return;
      setBusy(false);
      if (status?.isConnected && isOpen()) close();
    } catch {
      if (sessionId !== currentSession) return;
      setBusy(false);
      if (saveButton) {
        const saveLabel = t('actionSave', 'Save');
        saveButton.setAttribute('aria-label', saveLabel);
        saveButton.title = saveLabel;
        saveButton.disabled = !(title.length > 0 && content.length > 0);
      }
      syncSaveGlass();
      if (status) status.textContent = t('promptSaveError', 'Could not save this prompt. Your draft is still here; please try again.');
    }
  }

  function open(prompt?: Prompt, opener?: HTMLElement | null) {
    editorOpener = opener !== undefined ? opener : (shadow.activeElement as HTMLElement | null);
    editingPrompt = prompt || null;
    initialTitle = prompt?.title || '';
    initialContent = prompt?.content || '';
    sessionId += 1;
    saving = false;
    resetDiscardConfirm();
    deleteConfirm = false;
    clearDeleteTimer();
    const safeTitle = escapeHtml(prompt?.title || '');
    const safeContent = escapeHtml(prompt?.content || '');

    const overlay = getOverlay();
    if (!overlay) return;
    shadow.querySelector('.picker')?.setAttribute('inert', '');
    overlay.innerHTML = `
      <div class="modal" data-gp-motion-surface role="dialog" aria-modal="true" aria-labelledby="prompt-editor-title">
        <div class="modal-header">
          <h2 class="modal-title" id="prompt-editor-title">${prompt ? t('editPromptTitle', 'Edit Prompt') : t('newPromptTitle', 'New Prompt')}</h2>
        </div>
        <div class="modal-body">
          <div class="form-group">
            <input class="form-input" id="prompt-title" aria-label="${t('promptNamePlaceholder', 'Name')}" type="text" placeholder="${t('promptNamePlaceholder', 'Name')}" value="${safeTitle}" />
          </div>
          <div class="form-group content-group">
            <div class="textarea-shell">
              <textarea class="form-textarea" id="prompt-content" aria-label="${t('promptContentPlaceholder', 'Prompt')}" placeholder="${t('promptContentPlaceholder', 'Prompt')}">${safeContent}</textarea>
              <div class="content-meta">
                <div class="content-vars" id="content-vars" hidden></div>
                <span class="textarea-token" id="content-token-estimate">~0 tokens</span>
              </div>
            </div>
          </div>
        </div>
        <p class="form-status" id="form-status" role="alert"></p>
        <div class="modal-footer">
          <div class="modal-footer-left">
            <button class="btn btn-cancel" type="button" data-gp-press id="modal-cancel">${t('actionCancel', 'Cancel')}</button>
            ${prompt ? `<button class="btn btn-delete" type="button" data-gp-press id="modal-delete">${t('actionDelete', 'Delete')}</button>` : ''}
          </div>
          <div class="modal-footer-right">
            <button class="btn btn-save" type="button" data-gp-press id="modal-save" aria-label="${t('actionSave', 'Save')}" title="${t('actionSave', 'Save')}">${SAVE_ICON}</button>
          </div>
        </div>
      </div>
    `;

    showSurface(overlay, 'modal', 'flex');

    const titleInput = overlay.querySelector('#prompt-title') as HTMLInputElement | null;
    const contentShell = overlay.querySelector('.textarea-shell') as HTMLElement | null;
    const contentInput = overlay.querySelector('#prompt-content') as HTMLTextAreaElement | null;
    contentShell?.addEventListener('mousedown', (event) => {
      if (event.target !== contentInput) {
        event.preventDefault();
        contentInput?.focus({ preventScroll: true });
      }
    });
    const contentVarsEl = overlay.querySelector('#content-vars') as HTMLElement | null;
    const tokenEstimateEl = overlay.querySelector('#content-token-estimate') as HTMLElement | null;
    const saveBtn = overlay.querySelector('#modal-save') as HTMLButtonElement | null;
    const updateContentMeta = () => {
      const value = contentInput?.value || '';
      if (tokenEstimateEl) {
        tokenEstimateEl.textContent = `~${estimateTokens(value)} tokens`;
      }
      if (contentVarsEl) {
        const vars = extractPromptVariables(value);
        contentVarsEl.replaceChildren();
        contentVarsEl.hidden = vars.length === 0;
        for (const name of vars.slice(0, 6)) {
          const chip = document.createElement('code');
          chip.className = 'content-var-chip';
          chip.textContent = `{{${name}}}`;
          contentVarsEl.appendChild(chip);
        }
        if (vars.length > 6) {
          const more = document.createElement('span');
          more.className = 'content-var-more';
          more.textContent = `+${vars.length - 6}`;
          contentVarsEl.appendChild(more);
        }
      }
    };
    const updateSaveEnabled = () => {
      const currentTitle = (titleInput?.value || '').trim();
      const currentContent = (contentInput?.value || '').trim();
      if (saveBtn) {
        saveBtn.disabled = saving || !(currentTitle.length > 0 && currentContent.length > 0);
      }
      syncSaveGlass();
    };

    titleInput?.addEventListener('input', () => {
      resetDiscardConfirm(true);
      updateSaveEnabled();
    });
    titleInput?.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        if (!saveBtn?.disabled) void savePrompt();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        contentInput?.focus();
      }
    });
    contentInput?.addEventListener('input', () => {
      resetDiscardConfirm(true);
      updateContentMeta();
      updateSaveEnabled();
    });
    contentInput?.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        if (!saveBtn?.disabled) void savePrompt();
      }
    });
    updateContentMeta();
    updateSaveEnabled();
    mountGlass(overlay);

    overlay.querySelector('#modal-cancel')?.addEventListener('click', () => requestClose('button'));
    overlay.querySelector('#modal-save')?.addEventListener('click', () => { void savePrompt(); });
    overlay.querySelector('#modal-delete')?.addEventListener('click', async () => {
      const deleteBtn = overlay.querySelector('#modal-delete') as HTMLButtonElement | null;
      if (!editingPrompt || !deleteBtn || saving) return;

      if (!deleteConfirm) {
        deleteConfirm = true;
        deleteBtn.textContent = t('actionConfirm', 'Confirm');
        deleteBtn.setAttribute('aria-label', t('actionConfirmDelete', 'Confirm Delete'));
        deleteBtn.classList.add('confirming');
        clearDeleteTimer();
        deleteTimer = window.setTimeout(() => {
          deleteConfirm = false;
          deleteTimer = null;
          deleteBtn.textContent = t('actionDelete', 'Delete');
          deleteBtn.removeAttribute('aria-label');
          deleteBtn.classList.remove('confirming');
        }, 2200);
        return;
      }

      clearDeleteTimer();
      const status = overlay.querySelector<HTMLElement>('#form-status')!;
      const deletingId = editingPrompt.id;
      const currentSession = sessionId;
      setBusy(true);
      try {
        await store.delete(deletingId);
        if (sessionId !== currentSession) return;
        setBusy(false);
        if (status.isConnected && isOpen()) close();
      } catch {
        if (sessionId !== currentSession) return;
        setBusy(false);
        status.textContent = t('promptDeleteError', 'Could not delete this prompt. Please try again.');
        updateSaveEnabled();
      }
    });

    overlay.onclick = (e) => {
      if (e.target === overlay) requestClose('backdrop');
    };

    requestAnimationFrame(() => {
      if (overlay.dataset.gpMotionState === 'open') titleInput?.focus({ preventScroll: true });
    });
  }

  function dispose() {
    close(false, true);
    const overlay = getOverlay();
    if (overlay) {
      overlay.onclick = null;
      overlay.innerHTML = '';
    }
  }

  return {
    open,
    close,
    requestClose,
    syncTheme,
    isOpen,
    dispose
  };
}
