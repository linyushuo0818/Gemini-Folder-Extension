import { t } from '../../../shared/i18n';
import type { Project } from '../../../shared/types';
import { moveMenuFocus } from '../../dom/menus';
import { hideSurface, setSurfaceOrigin, showSurface } from '../motion';
import { renderUiIcon, type UiIconName } from '../uiIcons';

const PROJECT_ACTION_ICONS: Record<'pin' | 'unpin' | 'edit' | 'delete', UiIconName> = {
  pin: 'pin',
  unpin: 'pinOff',
  edit: 'pencil',
  delete: 'trash'
};

function renderProjectActionIcon(action: keyof typeof PROJECT_ACTION_ICONS): string {
  return renderUiIcon(PROJECT_ACTION_ICONS[action], 18);
}

export interface ProjectMenuCallbacks {
  openedByKeyboard?: boolean;
  onTogglePin: () => Promise<void>;
  onPinError: (error: unknown) => void;
  onEdit: () => void;
  onDelete: () => void;
  onReturnFocus: () => void;
}

export function createProjectMenu(layer: HTMLElement, signal: AbortSignal) {
  const menu = document.createElement('div');
  menu.className = 'gp-menu gp-project-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', t('projectActionsAria', 'Project actions'));
  menu.tabIndex = -1;
  layer.appendChild(menu);

  let callbacks: ProjectMenuCallbacks | null = null;
  let opener: HTMLElement | null = null;
  let deleteConfirming = false;
  let deleteConfirmTimer: number | null = null;

  function resetDeleteConfirm() {
    deleteConfirming = false;
    if (deleteConfirmTimer !== null) {
      window.clearTimeout(deleteConfirmTimer);
      deleteConfirmTimer = null;
    }
    const deleteButton = menu.querySelector<HTMLElement>('[data-gp-menu="delete"]');
    deleteButton?.classList.remove('confirming');
    const deleteSpan = deleteButton?.querySelector<HTMLElement>('span');
    if (deleteSpan) deleteSpan.textContent = t('actionDelete', 'Delete');
    const hint = menu.querySelector<HTMLElement>('[data-gp-menu-confirm-hint]');
    if (hint) hint.hidden = true;
  }

  function open(anchor: HTMLButtonElement, project: Project, nextCallbacks: ProjectMenuCallbacks) {
    resetDeleteConfirm();
    callbacks = nextCallbacks;
    opener = anchor;
    const anchorRect = anchor.getBoundingClientRect();
    menu.innerHTML = `
      <button type="button" role="menuitem" class="gp-menu-item" data-gp-menu="pin">${renderProjectActionIcon(project.isPinned ? 'unpin' : 'pin')}<span>${project.isPinned ? t('actionUnpin', 'Unpin') : t('actionPin', 'Pin')}</span></button>
      <button type="button" role="menuitem" class="gp-menu-item" data-gp-menu="edit">${renderProjectActionIcon('edit')}<span>${t('actionEdit', 'Edit')}</span></button>
      <div class="gp-menu-divider" role="separator"></div>
      <button type="button" role="menuitem" class="gp-menu-item danger" data-gp-menu="delete">${renderProjectActionIcon('delete')}<span>${t('actionDelete', 'Delete')}</span></button>
      <div class="gp-menu-confirm-hint" data-gp-menu-confirm-hint hidden>${t('projectDeleteChatsRemainHint', 'Chats stay in Gemini')}</div>
    `;
    showSurface(menu, 'menu', 'block', () => {
      const width = menu.offsetWidth;
      const height = menu.offsetHeight;
      const left = Math.max(8, Math.min(anchorRect.left, window.innerWidth - width - 8));
      const preferredTop = anchorRect.bottom + 6;
      const top = Math.max(8, Math.min(
        preferredTop + height <= window.innerHeight - 8 ? preferredTop : anchorRect.top - height - 6,
        window.innerHeight - height - 8
      ));
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
      setSurfaceOrigin(menu, anchorRect, left, top);
    });
    if (nextCallbacks.openedByKeyboard) {
      menu.querySelector<HTMLButtonElement>('[data-gp-menu]')?.focus({ preventScroll: true });
    } else {
      menu.focus({ preventScroll: true });
    }
  }

  function close(restoreFocus = false) {
    resetDeleteConfirm();
    hideSurface(menu);
    if (restoreFocus) callbacks?.onReturnFocus();
    callbacks = null;
    opener = null;
  }

  menu.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement).closest('[data-gp-menu]') as HTMLElement | null;
    if (!target || !callbacks) {
      return;
    }
    const action = target.dataset.gpMenu;
    if (action === 'pin') {
      const activeCallbacks = callbacks;
      // 乐观更新：立刻关闭菜单并触发 FLIP 位移，避免云同步推送期间锁死交互。
      close(true);
      void activeCallbacks.onTogglePin().catch((error) => {
        activeCallbacks.onPinError(error);
      });
      return;
    }
    if (action === 'delete') {
      if (!deleteConfirming) {
        deleteConfirming = true;
        target.classList.add('confirming');
        const label = target.querySelector('span');
        if (label) label.textContent = t('actionConfirmDelete', 'Confirm Delete');
        const hint = menu.querySelector<HTMLElement>('[data-gp-menu-confirm-hint]');
        if (hint) hint.hidden = false;
        if (menu.getBoundingClientRect().bottom > window.innerHeight - 8) {
          const top = Math.max(8, window.innerHeight - menu.offsetHeight - 8);
          menu.style.top = `${top}px`;
          if (opener) {
            setSurfaceOrigin(menu, opener.getBoundingClientRect(), parseFloat(menu.style.left) || 0, top);
          }
        }
        if (deleteConfirmTimer !== null) window.clearTimeout(deleteConfirmTimer);
        deleteConfirmTimer = window.setTimeout(() => resetDeleteConfirm(), 2200);
        return;
      }
      resetDeleteConfirm();
      callbacks.onDelete();
      close(true);
      return;
    }
    if (action === 'edit') callbacks.onEdit();
    close();
  });

  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'Tab') {
      close(true);
    } else {
      moveMenuFocus(menu, event);
    }
  });

  document.addEventListener('click', (event) => {
    const path = event.composedPath();
    if (!path.includes(menu) && !path.includes(opener!)) close();
  }, { signal, capture: true });
  window.addEventListener('resize', () => close(), { signal });

  return { open, close, isOpen: () => menu.dataset.gpMotionState === 'open' };
}
