import { t } from '../../../shared/i18n';
import type { LegacyDriveAction } from '../../../shared/types';
import { hideSurface, showSurface } from '../motion';
import { renderUiIcon } from '../uiIcons';

export interface LegacyDriveChoiceOutcome {
  done: boolean;
  retryable?: boolean;
  error?: string;
  nextAttemptId?: string;
}

export interface LegacyDriveModalOpenOptions {
  email: string;
  attemptId: string;
  onChoose: (action: LegacyDriveAction, attemptId: string) => Promise<LegacyDriveChoiceOutcome>;
  onReturnFocus?: () => void;
}

export function createLegacyDriveModal(layer: HTMLElement, signal: AbortSignal) {
  const backdrop = document.createElement('div');
  backdrop.className = 'gp-modal-backdrop gp-legacy-drive-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-labelledby', 'gp-legacy-drive-title');
  backdrop.innerHTML = `
    <div class="gp-modal gp-legacy-drive-modal">
      <div class="gp-modal-header">
        <span id="gp-legacy-drive-title" data-gp-modal-title>${t('legacyDriveTitle', 'Copy previous Drive sync data?')}</span>
        <button type="button" class="gp-modal-close" data-gp-legacy-action="cancel" aria-label="${t('actionClose', 'Close')}">
          ${renderUiIcon('x', 18)}
        </button>
      </div>
      <div class="gp-modal-body gp-legacy-drive-body">
        <p class="gp-legacy-drive-copy" data-gp-legacy-copy></p>
        <p class="gp-form-status" role="alert" data-gp-legacy-error></p>
      </div>
      <div class="gp-modal-actions gp-legacy-drive-actions">
        <button type="button" class="gp-tool-button" data-gp-legacy-action="cancel">${t('actionCancel', 'Cancel')}</button>
        <button type="button" class="gp-tool-button" data-gp-legacy-action="skip">${t('legacyDriveSkip', 'Connect without copying')}</button>
        <button type="button" class="gp-primary" data-gp-legacy-action="copy">${t('legacyDriveCopy', 'Copy previous data and connect')}</button>
      </div>
    </div>
  `;
  layer.appendChild(backdrop);

  const modal = backdrop.querySelector<HTMLElement>('.gp-legacy-drive-modal')!;
  const copyEl = backdrop.querySelector<HTMLElement>('[data-gp-legacy-copy]')!;
  const errorEl = backdrop.querySelector<HTMLElement>('[data-gp-legacy-error]')!;
  const primaryButton = backdrop.querySelector<HTMLButtonElement>('[data-gp-legacy-action="copy"]')!;
  const actionButtons = Array.from(backdrop.querySelectorAll<HTMLButtonElement>('[data-gp-legacy-action]'));

  let openState = false;
  let busy = false;
  let activeOptions: LegacyDriveModalOpenOptions | null = null;

  function setBusy(nextBusy: boolean) {
    busy = nextBusy;
    modal.setAttribute('aria-busy', String(nextBusy));
    for (const btn of actionButtons) {
      btn.disabled = nextBusy;
    }
  }

  function setError(message: string) {
    errorEl.textContent = message;
  }

  function open(options: LegacyDriveModalOpenOptions) {
    activeOptions = options;
    openState = true;
    setBusy(false);
    setError('');
    copyEl.textContent = t(
      'legacyDriveBody',
      'Previous Google Drive sync data was found for $1. Choose whether to copy it into this account before connecting.',
      options.email
    );
    showSurface(backdrop, 'modal', 'flex');
    primaryButton.focus({ preventScroll: true });
  }

  function close(restoreFocus = false) {
    if (!openState) return;
    const returnFocus = activeOptions?.onReturnFocus;
    openState = false;
    setBusy(false);
    setError('');
    activeOptions = null;
    hideSurface(backdrop);
    if (restoreFocus) returnFocus?.();
  }

  async function triggerAction(action: LegacyDriveAction) {
    if (!openState || busy || !activeOptions) return;
    const current = activeOptions;
    setBusy(true);
    setError('');
    try {
      const outcome = await current.onChoose(action, current.attemptId);
      if (!openState || activeOptions !== current) return;
      if (outcome.done || action === 'cancel') {
        close(true);
        return;
      }
      if (outcome.retryable) {
        if (outcome.nextAttemptId) {
          current.attemptId = outcome.nextAttemptId;
        }
        setBusy(false);
        setError(outcome.error || t('legacyDriveError', 'Could not complete Google Drive migration. Please try again.'));
        return;
      }
      close(true);
    } catch (error) {
      if (!openState || activeOptions !== current) return;
      setBusy(false);
      setError(error instanceof Error && error.message ? error.message : 'Could not connect Google Drive.');
    }
  }

  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) {
      void triggerAction('cancel');
      return;
    }
    const btn = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-gp-legacy-action]');
    if (!btn) return;
    const action = btn.dataset.gpLegacyAction as LegacyDriveAction | undefined;
    if (action) {
      void triggerAction(action);
    }
  }, { signal });

  backdrop.addEventListener('keydown', (event) => {
    if (!openState) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      void triggerAction('cancel');
      return;
    }
    if (event.key === 'Tab') {
      const focusable = actionButtons.filter((btn) => !btn.disabled && btn.getClientRects().length > 0);
      if (!focusable.length) return;
      const root = layer.getRootNode() as ShadowRoot;
      const active = root.activeElement as HTMLElement | null;
      if (event.shiftKey && active === focusable[0]) {
        event.preventDefault();
        focusable[focusable.length - 1].focus();
      } else if (!event.shiftKey && active === focusable[focusable.length - 1]) {
        event.preventDefault();
        focusable[0].focus();
      }
    }
  }, { signal });

  return {
    open,
    close,
    isOpen: () => openState,
    getActiveAttempt: () => (openState && activeOptions
      ? { attemptId: activeOptions.attemptId, email: activeOptions.email }
      : null),
    dispose: () => close(false)
  };
}
