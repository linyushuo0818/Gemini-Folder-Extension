import { t } from '../../../shared/i18n';
import type { Project, RuntimeState } from '../../../shared/types';
import { moveMenuFocus } from '../../dom/menus';
import type { NativeChatAction } from '../../dom/nativeChatActions';
import { renderIconSvg } from '../icons';
import { hideSurface, setSurfaceOrigin, showSurface } from '../motion';
import { renderProjectPin, sortedProjects } from '../projectList';
import { createSubmenuIntent } from '../submenuIntent';
import { renderUiIcon } from '../uiIcons';
import { escapeAttr, escapeHtml } from './projectListView';

export interface ChatMenuCallbacks {
  hasNativeActions?: boolean;
  openedByKeyboard?: boolean;
  onRemove: () => void;
  onMoveToProject: (projectId: string) => void;
  onNativeAction: (action: NativeChatAction) => Promise<void>;
}

export function createChatMenu(
  layer: HTMLElement,
  getProjects: () => Project[],
  signal: AbortSignal,
  panelRoot?: HTMLElement
) {
  const menu = document.createElement('div');
  menu.className = 'gp-menu gp-chat-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('data-gp-motion-fixed-children', '');
  menu.tabIndex = -1;
  layer.appendChild(menu);

  let callbacks: ChatMenuCallbacks | null = null;
  let opener: HTMLElement | null = null;
  let activeChatId: string | null = null;
  let activeProjectId: string | null = null;
  let closeSubmenu: ((restoreFocus?: boolean) => void) | null = null;
  let activeSubmenuEl: HTMLElement | null = null;
  let activeTriggerEl: HTMLElement | null = null;
  let hoverController: AbortController | null = null;
  const submenuIntent = createSubmenuIntent({
    getSubmenu: () => activeSubmenuEl,
    getTrigger: () => activeTriggerEl,
    isFocusInsideSubmenu: () => Boolean(activeSubmenuEl?.contains((layer.getRootNode() as ShadowRoot).activeElement)),
    onClose: () => closeSubmenu?.(),
    signal
  });

  function open(
    anchor: HTMLElement,
    chatId: string,
    projectId: string,
    projectName: string,
    nextCallbacks: ChatMenuCallbacks
  ) {
    close();
    hoverController = new AbortController();
    callbacks = nextCallbacks;
    opener = anchor;
    activeChatId = chatId;
    activeProjectId = projectId;
    const anchorRect = anchor.getBoundingClientRect();

    // 获取其他项目列表（排除当前项目）
    const otherProjects = sortedProjects(getProjects()).filter(p => p.id !== projectId);

    const nativeActionsMarkup = nextCallbacks.hasNativeActions ? `
      <div class="gp-menu-divider" role="separator"></div>
      <button type="button" role="menuitem" class="gp-menu-item" data-gp-chat-action="native-share">
        ${renderUiIcon('share', 18)}
        <span>${escapeHtml(t('actionShare', 'Share'))}</span>
      </button>
      <button type="button" role="menuitem" class="gp-menu-item" data-gp-chat-action="native-rename">
        ${renderUiIcon('pencil', 18)}
        <span>${escapeHtml(t('actionRename', 'Rename'))}</span>
      </button>
      <button type="button" role="menuitem" class="gp-menu-item danger" data-gp-chat-action="native-delete">
        ${renderUiIcon('trash', 18)}
        <span>${escapeHtml(t('actionDelete', 'Delete'))}</span>
      </button>
    ` : '';

    const moveToProjectLabel = t('moveToProject', 'Move to Project');
    menu.innerHTML = `
      <button type="button" role="menuitem" class="gp-menu-item" data-gp-chat-action="remove">
        ${renderUiIcon('logOut', 18)}
        <span>${escapeHtml(t('removeFromProjectNamed', 'Remove from $1', projectName))}</span>
      </button>
      ${otherProjects.length > 0 ? `
        <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded="false" class="gp-menu-item gp-submenu-trigger" data-gp-chat-action="move-trigger">
          ${renderUiIcon('folderPlus', 18)}
          <span>${escapeHtml(moveToProjectLabel)}</span>
          ${renderUiIcon('chevronRight', 16, 'gp-submenu-arrow')}
        </button>
        <div class="gp-submenu" role="menu" aria-label="${escapeAttr(moveToProjectLabel)}">
          ${otherProjects.map(p => `
            <button type="button" role="menuitem" class="gp-menu-item" data-gp-chat-action="move" data-gp-target-project="${escapeAttr(p.id)}">
              ${renderIconSvg(p.icon, p.iconStyle, p.color)}
              <span>${escapeHtml(p.name)}</span>
              ${renderProjectPin(p)}
            </button>
          `).join('')}
        </div>
      ` : ''}
      ${nativeActionsMarkup}
    `;

    // 显示后按实际内容尺寸定位，不再依赖固定宽度。
    showSurface(menu, 'menu', 'block', () => {
      const menuRect = { width: menu.offsetWidth, height: menu.offsetHeight };
      const left = Math.max(8, Math.min(anchorRect.left, window.innerWidth - menuRect.width - 8));
      const preferredTop = anchorRect.bottom + 6;
      const top = Math.max(8, Math.min(
        preferredTop + menuRect.height <= window.innerHeight - 8 ? preferredTop : anchorRect.top - menuRect.height - 6,
        window.innerHeight - menuRect.height - 8
      ));
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
      setSurfaceOrigin(menu, anchorRect, left, top);
    });
    if (nextCallbacks.openedByKeyboard) {
      menu.querySelector('button')?.focus({ preventScroll: true });
    } else {
      menu.focus({ preventScroll: true });
    }

    const trigger = menu.querySelector<HTMLButtonElement>('.gp-submenu-trigger');
    const submenu = menu.querySelector<HTMLElement>('.gp-submenu');
    if (trigger && submenu) {
      activeTriggerEl = trigger;
      const listeners = { signal: hoverController.signal };
      const openSubmenu = (focus: boolean) => {
        submenuIntent.reset();
        activeSubmenuEl = submenu;
        trigger.setAttribute('aria-expanded', 'true');
        showSurface(submenu, 'menu', 'block', () => {
          const triggerRect = trigger.getBoundingClientRect();
          const submenuRect = { width: submenu.offsetWidth, height: submenu.offsetHeight };
          const preferredLeft = triggerRect.right - 4;
          const submenuLeft = Math.max(8, Math.min(
            preferredLeft + submenuRect.width <= window.innerWidth - 8
              ? preferredLeft : triggerRect.left - submenuRect.width + 4,
            window.innerWidth - submenuRect.width - 8
          ));
          const submenuTop = Math.max(8, Math.min(triggerRect.top, window.innerHeight - submenuRect.height - 8));
          submenu.style.left = `${submenuLeft}px`;
          submenu.style.top = `${submenuTop}px`;
          setSurfaceOrigin(submenu, triggerRect, submenuLeft, submenuTop);
        });
        if (focus) submenu.querySelector('button')?.focus({ preventScroll: true });
      };
      closeSubmenu = (restoreFocus = false) => {
        submenuIntent.reset();
        activeSubmenuEl = null;
        trigger.setAttribute('aria-expanded', 'false');
        hideSurface(submenu);
        if (restoreFocus) trigger.focus({ preventScroll: true });
      };
      trigger.addEventListener('mouseenter', () => submenuIntent.scheduleOpen(() => openSubmenu(false)), listeners);
      trigger.addEventListener('click', () => openSubmenu(true), listeners);
      trigger.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowRight') return;
        event.preventDefault();
        openSubmenu(true);
      }, listeners);
      trigger.addEventListener('mouseleave', (e) => {
        const related = (e as MouseEvent).relatedTarget as HTMLElement | null;
        if (related && submenu.contains(related)) return;
        submenuIntent.scheduleClose({ x: e.clientX, y: e.clientY });
      }, listeners);
      submenu.addEventListener('mouseenter', () => submenuIntent.cancelClose(), listeners);
      submenu.addEventListener('mouseleave', (event) => {
        if (event.relatedTarget instanceof Node && trigger.contains(event.relatedTarget)) return;
        submenuIntent.scheduleClose({ x: event.clientX, y: event.clientY });
      }, listeners);
    }
  }

  function close(restoreFocus = false) {
    closeSubmenu?.();
    closeSubmenu = null;
    activeSubmenuEl = null;
    activeTriggerEl = null;
    hoverController?.abort();
    hoverController = null;
    submenuIntent.reset();
    hideSurface(menu);
    callbacks = null;
    const prevOpener = opener;
    const prevProjectId = activeProjectId;
    opener = null;
    activeChatId = null;
    activeProjectId = null;
    if (restoreFocus) {
      if (prevOpener?.isConnected) {
        prevOpener.focus({ preventScroll: true });
      } else {
        const fallbackRoot = panelRoot ?? document.getElementById('gemini-projects-host')?.shadowRoot ?? null;
        const fallback =
          (prevProjectId
            ? fallbackRoot?.querySelector<HTMLElement>(`.gp-project[data-gp-project-id="${CSS.escape(prevProjectId)}"] .gp-project-row`)
            : null) ??
          fallbackRoot?.querySelector<HTMLElement>('[data-gp-action="toggle-section"]');
        fallback?.focus({ preventScroll: true });
      }
    }
  }

  function reconcile(state: RuntimeState, targetPanelRoot: HTMLElement) {
    if (menu.dataset.gpMotionState !== 'open') return;
    const stillValid =
      Boolean(opener?.isConnected) &&
      Boolean(activeChatId && activeProjectId) &&
      state.chatIndex.get(activeChatId!)?.projectId === activeProjectId &&
      state.expandedProjectIds.has(activeProjectId!);
    if (stillValid) return;
    const shadow = layer.getRootNode() as ShadowRoot;
    const focusInsideMenu = Boolean(shadow.activeElement && menu.contains(shadow.activeElement));
    const prevProjectId = activeProjectId;
    close(false);
    if (focusInsideMenu) {
      const fallback =
        (prevProjectId
          ? targetPanelRoot.querySelector<HTMLElement>(`.gp-project[data-gp-project-id="${CSS.escape(prevProjectId)}"] .gp-project-row`)
          : null) ??
        targetPanelRoot.querySelector<HTMLElement>('[data-gp-action="toggle-section"]');
      fallback?.focus({ preventScroll: true });
    }
  }

  menu.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement).closest('[data-gp-chat-action]') as HTMLElement | null;
    if (!target || !callbacks) return;

    const action = target.dataset.gpChatAction;
    if (action === 'remove') {
      callbacks.onRemove();
      close(true);
    } else if (action === 'move') {
      const targetProjectId = target.dataset.gpTargetProject;
      if (targetProjectId) {
        callbacks.onMoveToProject(targetProjectId);
        close(true);
      }
    } else if (action === 'native-share' || action === 'native-rename' || action === 'native-delete') {
      event.stopPropagation();
      const activeCallbacks = callbacks;
      const nativeAction = action.slice('native-'.length) as NativeChatAction;
      // 不把焦点抢回侧栏按钮，让 Gemini 官方 Share / Rename / Delete 弹窗自然获得焦点。
      close(false);
      void activeCallbacks.onNativeAction(nativeAction);
    }
  });

  menu.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement;
    const submenu = target.closest<HTMLElement>('.gp-submenu');
    if (event.key === 'Escape' || (submenu && event.key === 'ArrowLeft')) {
      event.preventDefault();
      event.stopPropagation();
      if (submenu) closeSubmenu?.(true);
      else close(true);
    } else if (event.key === 'Tab') {
      close(true);
    } else {
      moveMenuFocus(submenu ?? menu, event);
    }
  });

  document.addEventListener('click', (event) => {
    if (!event.composedPath().includes(menu)) close();
  }, { signal, capture: true });
  document.addEventListener('scroll', (event) => {
    if (menu.dataset.gpMotionState !== 'open' || !opener || !(event.target instanceof Node)) return;
    const panelHost = (panelRoot?.getRootNode() as ShadowRoot | undefined)?.host ?? document.getElementById('gemini-projects-host');
    if (event.target.contains(opener) || (panelHost && event.target.contains(panelHost))) {
      close();
    }
  }, { signal, capture: true });
  window.addEventListener('resize', () => close(), { signal });

  return { open, close, reconcile, isOpen: () => menu.dataset.gpMotionState === 'open' };
}
