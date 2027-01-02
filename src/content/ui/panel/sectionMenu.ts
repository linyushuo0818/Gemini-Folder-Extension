import { t } from '../../../shared/i18n';
import { type CloudSyncStatus, createDefaultSyncStatus } from '../../../shared/sync';
import { moveMenuFocus } from '../../dom/menus';
import { hideSurface, setSurfaceOrigin, showSurface } from '../motion';
import { renderUiIcon } from '../uiIcons';

export function getSyncWarningTitle(status: CloudSyncStatus): string | null {
  if (!status.enabled) return null;
  if (status.state === 'auth_expired') {
    return t('syncSessionExpired', 'Google Drive session expired. Click to reconnect.');
  }
  if (status.state === 'error') {
    return status.lastError || t('syncErrorGeneric', 'Google Drive sync error');
  }
  return null;
}

export function formatDriveStatusLabel(status: CloudSyncStatus): string {
  if (!status.available || status.state === 'unavailable') return t('syncStatusUnavailable', 'Unavailable');
  if (status.state === 'syncing') return t('syncStatusSyncing', 'Syncing…');
  if (status.state === 'auth_expired') return t('syncStatusReconnectNeeded', 'Reconnect needed');
  if (status.state === 'error') return t('syncStatusError', 'Error');
  return t('syncStatusSynced', 'Synced');
}

export function getSectionMenuBounds(anchor: Pick<DOMRect, 'top' | 'bottom'>, height: number, viewportHeight: number) {
  const margin = 8;
  const gap = 6;
  const bottom = viewportHeight - margin;
  const below = anchor.bottom + gap;
  const preferred = below + height <= bottom ? below : anchor.top - gap - height;
  const top = Math.max(margin, Math.min(preferred, bottom - height));
  return { top, maxHeight: bottom - top };
}

export interface SectionMenuCallbacks {
  openedByKeyboard?: boolean;
  onReturnFocus: () => void;
  onSyncNow: () => Promise<void>;
  onConnectGoogleDrive: () => Promise<void>;
  onDisconnectGoogleDrive: () => Promise<void>;
  onSyncError: (error: unknown) => void;
  onBackup: () => void;
  onRestore: () => void;
  getIconMotionEnabled: () => boolean;
  onToggleIconMotion: (enabled: boolean) => void;
  getResponseFoldingEnabled: () => boolean;
  onToggleResponseFolding: (enabled: boolean) => void;
}

export function createSectionMenu(layer: HTMLElement, signal: AbortSignal) {
  const menu = document.createElement('div');
  menu.className = 'gp-menu gp-section-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', t('projectsOptionsAria', 'Projects options'));
  menu.tabIndex = -1;
  layer.appendChild(menu);

  let callbacks: SectionMenuCallbacks | null = null;
  let opener: HTMLElement | null = null;
  let status: CloudSyncStatus = createDefaultSyncStatus();
  let iconMotionEnabled = true;
  let responseFoldingEnabled = true;
  let busy = false;
  let connectingDrive = false;
  let helpExpanded = false;

  function getSyncHelpText(): string {
    return status.enabled
      ? t(
          'syncHelpEnabled',
          'Syncing via a hidden app-only Drive folder. Connect on other devices too — syncs automatically every ~15s, or anytime with Sync now.'
        )
      : t(
          'syncHelpDisabled',
          'Sync across browsers (Chrome, Aside, Edge, Brave) via a hidden app-only Drive folder. Never accesses your Drive files. Off by default.'
        );
  }

  function isOpen(): boolean {
    return menu.dataset.gpMotionState === 'open';
  }

  function syncIconMotion(enabled: boolean) {
    iconMotionEnabled = enabled;
    if (!isOpen()) return;
    const button = menu.querySelector('[data-gp-section-action="toggle-icon-motion"]');
    button?.setAttribute('aria-checked', String(enabled));
    button?.querySelector('.gp-menu-switch')?.classList.toggle('checked', enabled);
  }

  function syncResponseFolding(enabled: boolean) {
    responseFoldingEnabled = enabled;
    if (!isOpen()) return;
    const button = menu.querySelector('[data-gp-section-action="toggle-response-folding"]');
    button?.setAttribute('aria-checked', String(enabled));
    button?.querySelector('.gp-menu-switch')?.classList.toggle('checked', enabled);
  }

  function renderItems() {
    menu.innerHTML = `
      <div class="gp-section-menu-list">
        <div class="gp-sync-row-wrap">
          <button type="button" class="gp-sync-help-btn" data-gp-section-action="toggle-sync-help" aria-label="${t('syncHelpAria', 'About Google Drive sync')}" aria-expanded="false">
            ${renderUiIcon('helpCircle', 16)}
          </button>
        </div>
        <div class="gp-sync-help-collapse" aria-hidden="true">
          <div class="gp-sync-help-inner">
            <div class="gp-sync-help-card"></div>
          </div>
        </div>
        <button type="button" role="menuitem" class="gp-menu-item gp-drive-action">
          ${renderUiIcon('refreshCw', 18)}
          <span></span>
        </button>
        <button type="button" role="menuitem" class="gp-menu-item" data-gp-section-action="disconnect-drive">
          ${renderUiIcon('logOut', 18)}
          <span>${t('syncDisconnect', 'Disconnect')}</span>
        </button>
        <div class="gp-menu-divider" role="separator"></div>
        <button type="button" role="menuitem" class="gp-menu-item" data-gp-section-action="backup">
          ${renderUiIcon('download', 18)}
          <span>${t('actionBackup', 'Backup')}</span>
        </button>
        <button type="button" role="menuitem" class="gp-menu-item" data-gp-section-action="restore">
          ${renderUiIcon('rotateCcw', 18)}
          <span>${t('actionRestore', 'Restore')}</span>
        </button>
        <div class="gp-menu-divider" role="separator"></div>
        <button type="button" role="menuitemcheckbox" aria-checked="${iconMotionEnabled ? 'true' : 'false'}" class="gp-menu-item" data-gp-section-action="toggle-icon-motion">
          ${renderUiIcon('sparkles', 18)}
          <span class="gp-menu-toggle-label">${t('prefIconMotion', 'Icon motion')}</span>
          <span class="gp-menu-switch${iconMotionEnabled ? ' checked' : ''}" aria-hidden="true">
            <span class="gp-menu-switch-knob"></span>
          </span>
        </button>
        <button type="button" role="menuitemcheckbox" aria-checked="${responseFoldingEnabled ? 'true' : 'false'}" class="gp-menu-item" data-gp-section-action="toggle-response-folding">
          ${renderUiIcon('chevronUp', 18)}
          <span class="gp-menu-toggle-label">${t('prefResponseFolding', 'Response folding')}</span>
          <span class="gp-menu-switch${responseFoldingEnabled ? ' checked' : ''}" aria-hidden="true">
            <span class="gp-menu-switch-knob"></span>
          </span>
        </button>
      </div>
    `;

    updateDriveControls();
  }

  function updateDriveControls(restoreAction?: string) {
    const root = layer.getRootNode() as ShadowRoot;
    const active = root.activeElement as HTMLElement | null;
    const hadFocus = active !== null && menu.contains(active);
    const activeAction = active?.dataset?.gpSectionAction;
    const expired = status.enabled && status.state === 'auth_expired';
    const clickable = !status.enabled || expired;
    const disabled = busy || !status.available || status.state === 'syncing';
    const warning = getSyncWarningTitle(status);
    const wrap = menu.querySelector<HTMLElement>('.gp-sync-row-wrap')!;
    let header = wrap.querySelector<HTMLElement>('.gp-sync-header, .gp-sync-row');
    if (!header || (header instanceof HTMLButtonElement) !== clickable) {
      header?.remove();
      header = document.createElement(clickable ? 'button' : 'div');
      header.className = clickable ? 'gp-menu-item gp-sync-row' : 'gp-sync-header';
      if (header instanceof HTMLButtonElement) {
        header.type = 'button';
        header.setAttribute('role', 'menuitem');
      }
      header.innerHTML = `
        ${renderUiIcon('googleDrive', 18)}
        <span class="gp-sync-copy">
          <span class="gp-sync-title">Google Drive</span>
          <span class="gp-sync-meta"></span>
        </span>
        <span class="gp-drive-status-dot" aria-hidden="true"></span>
      `;
      wrap.prepend(header);
    }
    if (header instanceof HTMLButtonElement) {
      header.dataset.gpSectionAction = expired ? 'drive-header' : 'connect-drive';
      header.disabled = disabled;
    }
    if (warning) header.title = warning;
    else header.removeAttribute('title');
    const dot = header.querySelector<HTMLElement>('.gp-drive-status-dot')!;
    dot.hidden = !status.enabled;
    dot.classList.toggle('warn', warning !== null);
    const meta = header.querySelector<HTMLElement>('.gp-sync-meta')!;
    let label = status.enabled
      ? formatDriveStatusLabel(status)
      : status.available ? t('syncConnect', 'Connect') : t('syncStatusUnavailable', 'Unavailable');
    if (connectingDrive) label = status.enabled ? t('syncReconnecting', 'Reconnecting…') : t('syncConnecting', 'Connecting…');
    if (meta.textContent !== label) meta.textContent = label;
    const help = menu.querySelector<HTMLElement>('.gp-sync-help-card')!;
    if (help.textContent !== getSyncHelpText()) help.textContent = getSyncHelpText();

    const action = menu.querySelector<HTMLButtonElement>('.gp-drive-action')!;
    action.hidden = !status.enabled;
    action.disabled = disabled;
    action.dataset.gpSectionAction = expired ? 'reconnect-drive' : 'sync-now';
    const text = action.querySelector('span')!;
    const actionLabel = expired
      ? (connectingDrive ? t('syncReconnecting', 'Reconnecting…') : t('syncReconnect', 'Reconnect'))
      : (status.state === 'syncing' ? t('syncStatusSyncing', 'Syncing…') : t('syncNow', 'Sync now'));
    if (text.textContent !== actionLabel) text.textContent = actionLabel;
    const disconnect = menu.querySelector<HTMLButtonElement>('[data-gp-section-action="disconnect-drive"]')!;
    disconnect.hidden = !status.enabled;
    disconnect.disabled = busy;

    // 替换 header 或禁用当前按钮会把焦点踢出菜单，导致 Esc 与方向键失效；保持焦点留在菜单内。
    if (!hadFocus) return;
    const targetAction = restoreAction ?? activeAction;
    if (targetAction) {
      const target = menu.querySelector<HTMLButtonElement>(
        `[data-gp-section-action="${CSS.escape(targetAction)}"]:not(:disabled):not([hidden])`
      );
      if (target) {
        if (root.activeElement !== target) target.focus({ preventScroll: true });
        return;
      }
    }
    const nextActive = root.activeElement as HTMLElement | null;
    if (
      !nextActive ||
      !menu.contains(nextActive) ||
      (nextActive instanceof HTMLButtonElement && (nextActive.disabled || nextActive.hidden))
    ) {
      menu.focus({ preventScroll: true });
    }
  }

  function positionMenu(anchorRect: DOMRect) {
    // 每次打开只按初始内容定位，说明展开和同步状态变化只影响内部滚动。
    menu.style.removeProperty('max-height');
    menu.scrollTop = 0;
    const width = menu.offsetWidth;
    const left = Math.max(8, Math.min(anchorRect.right - width, window.innerWidth - width - 8));
    const { top, maxHeight } = getSectionMenuBounds(anchorRect, menu.offsetHeight, window.innerHeight);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    menu.style.maxHeight = `${maxHeight}px`;
    setSurfaceOrigin(menu, anchorRect, left, top);
  }

  function open(anchor: HTMLButtonElement, nextStatus: CloudSyncStatus, nextCallbacks: SectionMenuCallbacks) {
    helpExpanded = false;
    callbacks = nextCallbacks;
    opener = anchor;
    status = nextStatus;
    iconMotionEnabled = nextCallbacks.getIconMotionEnabled();
    responseFoldingEnabled = nextCallbacks.getResponseFoldingEnabled();
    anchor.setAttribute('aria-expanded', 'true');
    const anchorRect = anchor.getBoundingClientRect();
    renderItems();
    showSurface(menu, 'menu', 'block', () => positionMenu(anchorRect));
    if (nextCallbacks.openedByKeyboard) {
      menu.querySelector<HTMLButtonElement>('button:not(:disabled):not([hidden])')?.focus({ preventScroll: true });
    } else {
      menu.focus({ preventScroll: true });
    }
  }

  function update(nextStatus: CloudSyncStatus) {
    status = nextStatus;
    if (isOpen()) updateDriveControls();
  }

  function close(restoreFocus = false) {
    helpExpanded = false;
    const currentOpener = opener;
    const currentCallbacks = callbacks;
    currentOpener?.setAttribute('aria-expanded', 'false');
    hideSurface(menu);
    callbacks = null;
    opener = null;
    if (restoreFocus) currentCallbacks?.onReturnFocus();
  }

  menu.addEventListener('click', async (event) => {
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-gp-section-action]');
    if (!target || !callbacks || target.disabled) return;
    const action = target.dataset.gpSectionAction;

    if (action === 'toggle-sync-help') {
      helpExpanded = !helpExpanded;
      target.classList.toggle('active', helpExpanded);
      target.setAttribute('aria-expanded', helpExpanded ? 'true' : 'false');
      const collapse = menu.querySelector<HTMLElement>('.gp-sync-help-collapse');
      if (collapse) {
        collapse.classList.toggle('open', helpExpanded);
        collapse.setAttribute('aria-hidden', helpExpanded ? 'false' : 'true');
      }
      return;
    }

    if (action === 'sync-now' || (action === 'drive-header' && status.state !== 'auth_expired')) {
      if (busy || !status.available || !status.enabled) return;
      const activeCallbacks = callbacks;
      busy = true;
      updateDriveControls();
      try {
        await activeCallbacks.onSyncNow();
        if (isOpen()) close(true);
      } catch (error) {
        activeCallbacks.onSyncError(error);
      } finally {
        busy = false;
        if (isOpen()) updateDriveControls(action);
      }
      return;
    }

    if (
      action === 'connect-drive' ||
      action === 'reconnect-drive' ||
      (action === 'drive-header' && status.state === 'auth_expired')
    ) {
      if (busy || !status.available) return;
      const activeCallbacks = callbacks;
      busy = true;
      connectingDrive = true;
      updateDriveControls();
      try {
        await activeCallbacks.onConnectGoogleDrive();
        if (isOpen()) close(true);
      } catch (error) {
        activeCallbacks.onSyncError(error);
      } finally {
        busy = false;
        connectingDrive = false;
        if (isOpen()) updateDriveControls(action);
      }
      return;
    }

    if (action === 'disconnect-drive') {
      if (busy) return;
      const activeCallbacks = callbacks;
      busy = true;
      updateDriveControls();
      try {
        await activeCallbacks.onDisconnectGoogleDrive();
        if (isOpen()) close(true);
      } catch (error) {
        activeCallbacks.onSyncError(error);
      } finally {
        busy = false;
        if (isOpen()) updateDriveControls(action);
      }
      return;
    }

    if (action === 'backup') {
      const cb = callbacks.onBackup;
      close(true);
      cb();
      return;
    }

    if (action === 'restore') {
      const cb = callbacks.onRestore;
      close(true);
      cb();
      return;
    }

    if (action === 'toggle-icon-motion') {
      const enabled = !callbacks.getIconMotionEnabled();
      syncIconMotion(enabled);
      callbacks.onToggleIconMotion(enabled);
    }

    if (action === 'toggle-response-folding') {
      const enabled = !callbacks.getResponseFoldingEnabled();
      syncResponseFolding(enabled);
      callbacks.onToggleResponseFolding(enabled);
    }
  });

  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'Tab') {
      close(true);
    } else if (!busy) {
      moveMenuFocus(menu, event);
    }
  });

  document.addEventListener('click', (event) => {
    if (!isOpen()) return;
    const path = event.composedPath();
    if (!path.includes(menu) && !path.includes(opener!)) close();
  }, { signal, capture: true });
  window.addEventListener('resize', () => { if (isOpen()) close(); }, { signal });

  return { element: menu, open, update, close, isOpen, syncIconMotion, syncResponseFolding };
}
