import { hideSurface, showSurface } from '../ui/motion';
import { renderUiIcon } from '../ui/uiIcons';
import type { Prompt, PromptStore } from './store';

const CLOSE_ICON = renderUiIcon('x', 20);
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
  }

  function close(restoreFocus = true, force = false) {
    if (saving && !force) return;
    sessionId += 1;
    saving = false;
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
        ? 'Unsaved changes — press Esc again to discard.'
        : source === 'backdrop'
          ? 'Unsaved changes — click outside again to discard.'
          : 'Unsaved changes — click again to discard.';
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
      if (status) status.textContent = 'Please fill in both Name and Prompt Content.';
      return;
    }

    const saveButton = shadow.getElementById('modal-save') as HTMLButtonElement | null;
    const currentSession = sessionId;
    setBusy(true);
    if (saveButton) {
      saveButton.setAttribute('aria-label', 'Saving…');
      saveButton.title = 'Saving…';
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
        saveButton.setAttribute('aria-label', 'Save');
        saveButton.title = 'Save';
        saveButton.disabled = !(title.length > 0 && content.length > 0);
      }
      if (status) status.textContent = 'Could not save this prompt. Your draft is still here; please try again.';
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
          <h2 class="modal-title" id="prompt-editor-title">${prompt ? 'Edit Prompt' : 'New Prompt'}</h2>
          <button class="modal-close" id="modal-close" aria-label="Close editor">${CLOSE_ICON}</button>
        </div>
        <div class="modal-body">
          <div class="form-group">
            <label class="form-label" for="prompt-title">Name</label>
            <input class="form-input" id="prompt-title" aria-label="Name" type="text" placeholder="e.g. Code Review" value="${safeTitle}" />
          </div>
          <div class="form-group content-group">
            <div class="content-label">
              <label class="form-label" for="prompt-content">Prompt Content</label>
              <span class="textarea-token" id="content-token-estimate">~0 tokens</span>
            </div>
            <textarea class="form-textarea" id="prompt-content" placeholder="Enter your prompt template...">${safeContent}</textarea>
            <div class="form-hint">Tip: Use <code>{{variable}}</code> placeholders to auto-select them on insert.</div>
          </div>
        </div>
        <p class="form-status" id="form-status" role="alert"></p>
        <div class="modal-footer">
          <div class="modal-footer-left">
            <button class="btn btn-cancel" type="button" data-gp-press id="modal-cancel">Cancel</button>
            ${prompt ? '<button class="btn btn-delete" type="button" data-gp-press id="modal-delete">Delete</button>' : ''}
          </div>
          <div class="modal-footer-right">
            <button class="btn btn-save" type="button" data-gp-press id="modal-save" aria-label="Save" title="Save">${SAVE_ICON}</button>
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
        tokenEstimateEl.textContent = `~${estimateTokens(contentInput?.value || '')} tokens`;
      }
    };
    const updateSaveEnabled = () => {
      const currentTitle = (titleInput?.value || '').trim();
      const currentContent = (contentInput?.value || '').trim();
      if (saveBtn) {
        saveBtn.disabled = saving || !(currentTitle.length > 0 && currentContent.length > 0);
      }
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

    overlay.querySelector('#modal-close')?.addEventListener('click', () => requestClose('button'));
    overlay.querySelector('#modal-cancel')?.addEventListener('click', () => requestClose('button'));
    overlay.querySelector('#modal-save')?.addEventListener('click', () => { void savePrompt(); });
    overlay.querySelector('#modal-delete')?.addEventListener('click', async () => {
      const deleteBtn = overlay.querySelector('#modal-delete') as HTMLButtonElement | null;
      if (!editingPrompt || !deleteBtn || saving) return;

      if (!deleteConfirm) {
        deleteConfirm = true;
        deleteBtn.textContent = 'Confirm';
        deleteBtn.setAttribute('aria-label', 'Confirm Delete');
        deleteBtn.classList.add('confirming');
        clearDeleteTimer();
        deleteTimer = window.setTimeout(() => {
          deleteConfirm = false;
          deleteTimer = null;
          deleteBtn.textContent = 'Delete';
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
        status.textContent = 'Could not delete this prompt. Please try again.';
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
    isOpen,
    dispose
  };
}
