import { ChatRef, DEFAULT_PROJECT_ICON_STYLE, Project, ProjectIcon, ProjectIconStyle, PROJECT_ICON_STYLES, RuntimeState } from '../../shared/types';
import { exportAllData, triggerImport } from '../../shared/backup';
import { isProjectIconStyle } from '../../shared/storage';
import { CloudSyncStatus, createDefaultSyncStatus } from '../../shared/sync';
import {
  ADAPTIVE_PROJECT_COLOR, COLOR_OPTIONS, ICON_OPTIONS, MULTICOLOR_ICON_PALETTE,
  getIconLabel, getPaletteIconColor, renderIconSvg, resolveProjectIconColor
} from './icons';
import { renderUiIcon, UiIconName } from './uiIcons';
import { showSurface, hideSurface, setSurfaceOrigin, installMotionStyles, shouldAnimateMotion, isKeyboardInput, MOTION_EASE } from './motion';
import { createSubmenuIntent } from './submenuIntent';
import { NativeChatAction } from '../dom/nativeChatActions';
import { MOVE_PIN_CSS, renderProjectPin, sortedProjects } from './projectList';
import { PROJECT_ICON_STYLE_CSS } from './projectIconStyle';
import { bindProjectIconMotion } from './projectIconMotion';
import { PANEL_TITLE_TYPOGRAPHY, UI_FONT_STACK } from './typography';
import { SURFACE_THEME_CSS } from './surfaceTheme';
import { RADIUS_TOKENS_CSS } from './radii';
import { observeGeminiTheme } from './theme';
import { moveMenuFocus } from '../dom/menus';
import { clearActiveDraggedChat, getActiveDraggedChat, setActiveDraggedChat } from '../dom/dragState';

interface ProjectsPanelOptions {
  shadow: ShadowRoot;
  overlayShadow: ShadowRoot;
  getSyncStatus: () => CloudSyncStatus;
  onSyncNow: () => Promise<CloudSyncStatus>;
  onConnectGoogleDrive: () => Promise<CloudSyncStatus>;
  onDisconnectGoogleDrive: () => Promise<CloudSyncStatus>;
  onSaveProject: (project: Project, editing: boolean) => Promise<void>;
  onToggleProjectPin: (projectId: string, isPinned: boolean) => Promise<void>;
  onToggleProjectExpand: (projectId: string) => void;
  onDeleteProject: (projectId: string) => void;
  onToggleCollapse: (collapsed: boolean) => void;
  onToggleIconMotion: (enabled: boolean) => void;
  getResponseFoldingEnabled: () => boolean;
  onToggleResponseFolding: (enabled: boolean) => void;
  onRemoveChatFromProject: (conversationId: string) => Promise<void>;
  onMoveChatToProject: (conversationId: string, projectId: string) => Promise<void>;
  onUndoMoveChat: (
    conversationId: string,
    expectedCurrentProjectId: string | null,
    restoreProjectId: string | null
  ) => Promise<void>;
  canRunNativeChatAction: (conversationId: string) => boolean;
  onNativeChatAction: (conversationId: string, action: NativeChatAction) => Promise<boolean>;
  onNewChatInProject?: (projectId: string) => void;
  onReorderProjects?: (orderedIds: string[]) => Promise<void>;
  onBatchMoveChats?: (conversationIds: string[], projectId: string | null) => Promise<void>;
  onBatchExportChats?: (conversationIds: string[], format: 'markdown' | 'pdf') => Promise<void>;
  onExportFolderChats?: (projectId: string, format: 'markdown' | 'pdf') => Promise<void>;
  onExportChat?: (conversationId: string, format: 'markdown' | 'pdf') => void;
  onRenameSection?: (title: string) => Promise<void>;
  getAvailablePrompts?: () => Array<{ id: string; title: string }>;
  onRunPinnedPrompt?: (promptId: string) => void;
  onOpenCommandPalette?: () => void;
  onExportMarkdown?: () => void;
  onExportPdf?: () => void;
  onOpenShortcuts?: () => void;
}

type ModalMode = 'create' | 'edit';
export interface ToastAction {
  label: string;
  onAction: () => void;
}
const MULTICOLOR = 'multicolor';
const PANEL_COLLAPSE_ANIMATION_MS = 190;
const PROJECT_COLLAPSE_ANIMATION_MS = 180;
const DRAG_EXPAND_DELAY_MS = 450;

const PROJECT_ACTION_ICONS: Record<'pin' | 'unpin' | 'edit' | 'delete', UiIconName> = {
  pin: 'pin',
  unpin: 'pinOff',
  edit: 'pencil',
  delete: 'trash'
};

function renderProjectActionIcon(action: keyof typeof PROJECT_ACTION_ICONS): string {
  return renderUiIcon(PROJECT_ACTION_ICONS[action], 18);
}

export function createProjectsPanel(options: ProjectsPanelOptions) {
  const lifecycleController = new AbortController();
  const panelRoot = ensurePanelRoot(options.shadow);
  installMotionStyles(panelRoot);
  const overlayLayer = ensureOverlayLayer(options.overlayShadow);
  const modal = createModal(overlayLayer, lifecycleController.signal, () => {
    pendingAssignConversationId = null;
  });
  const projectMenu = createProjectMenu(overlayLayer, lifecycleController.signal);
  const sectionMenu = createSectionMenu(overlayLayer, lifecycleController.signal);
  const toast = createToast(overlayLayer);

  const stopThemeObserver = attachThemeObserver(panelRoot, overlayLayer);
  const isIconMotionEnabled = () => currentState?.uiPrefs.iconMotionEnabled !== false;
  const isResponseFoldingEnabled = () => options.getResponseFoldingEnabled();
  const sidebarIconMotion = bindProjectIconMotion(panelRoot, '.gp-row[data-gp-action="toggle-project"]', isIconMotionEnabled, lifecycleController.signal);
  const modalIconMotion = bindProjectIconMotion(modal.element, '.gp-template-chip', isIconMotionEnabled, lifecycleController.signal);

  // 用于存储当前 state 以供 chatMenu 获取项目列表
  let currentState: RuntimeState | null = null;
  let currentSyncStatus: CloudSyncStatus = options.getSyncStatus?.() ?? createDefaultSyncStatus();
  const chatMenu = createChatMenu(overlayLayer, () => currentState?.projects || [], lifecycleController.signal);
  let dragExpandTimer: number | null = null;
  let dragExpandProjectId: string | null = null;

  let modalMode: ModalMode = 'create';
  let modalProjectId: string | null = null;
  let modalProject: Project | null = null;
  let modalSelectedIcon: ProjectIcon = 'default';
  let modalIconStyle: ProjectIconStyle = DEFAULT_PROJECT_ICON_STYLE;
  let renderedModalIconStyle: ProjectIconStyle | null = null;
  let modalSelectedColor = MULTICOLOR;
  let modalPinnedPromptIds = new Set<string>();
  let pendingAssignConversationId: string | null = null;
  let inputDirty = false;
  let iconButton: HTMLButtonElement | null = null;
  let draggedProjectId: string | null = null;
  let projectDropPosition: 'before' | 'after' | null = null;
  const selectedChatIds = new Set<string>();
  let lastSelectedChatId: string | null = null;

  let list: HTMLElement | null = null;
  let collapsed: boolean | undefined;
  const rendered = new Map<string, RenderedProject>();

  const iconStyleSwitcher = modal.element.querySelector<HTMLElement>('.gp-icon-style-switcher');
  const iconStyleInputs = modal.element.querySelectorAll<HTMLInputElement>('[name="gp-project-icon-style"]');
  const iconOptions = modal.element.querySelectorAll<HTMLButtonElement>('[data-gp-template]');
  const colorOptions = modal.element.querySelectorAll<HTMLButtonElement>('[data-gp-color]');
  colorOptions.forEach((option) => {
    option.addEventListener('click', () => {
      modalSelectedColor = option.dataset.gpColor!;
      syncModalColorSelection();
      updateIconButton();
    }, { signal: lifecycleController.signal });
  });

  function renderModalIcons(instant = false) {
    if (instant && iconStyleSwitcher) {
      iconStyleSwitcher.setAttribute('data-gp-motion-instant', '');
    }
    iconStyleInputs.forEach((input) => { input.checked = input.value === modalIconStyle; });
    if (instant && iconStyleSwitcher) {
      void iconStyleSwitcher.offsetWidth;
      iconStyleSwitcher.removeAttribute('data-gp-motion-instant');
    }
    if (renderedModalIconStyle !== modalIconStyle) {
      renderedModalIconStyle = modalIconStyle;
      iconOptions.forEach((option) => {
        option.innerHTML = renderIconSvg(option.dataset.gpTemplate as ProjectIcon, modalIconStyle);
      });
    }
    updateIconButton();
  }

  modal.element.addEventListener('change', (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.name !== 'gp-project-icon-style' || !isProjectIconStyle(input.value)) return;
    modalIconStyle = input.value;
    renderModalIcons();
  }, { signal: lifecycleController.signal });

  function capturePanelFocus(): (() => HTMLElement | null) | null {
    const active = options.shadow.activeElement as HTMLElement | null;
    if (!active || !panelRoot.contains(active)) return null;
    const action = active.dataset.gpAction;
    const chatId = active.closest<HTMLElement>('[data-gp-chat-id]')?.dataset.gpChatId;
    const projectId = active.closest<HTMLElement>('[data-gp-project-id]')?.dataset.gpProjectId;
    if (chatId) {
      const selector = action
        ? `[data-gp-chat-id="${CSS.escape(chatId)}"] [data-gp-action="${CSS.escape(action)}"]`
        : `[data-gp-chat-id="${CSS.escape(chatId)}"] .gp-chat-link`;
      return () => panelRoot.querySelector<HTMLElement>(selector);
    }
    if (projectId) {
      const selector = action
        ? `.gp-project[data-gp-project-id="${CSS.escape(projectId)}"] [data-gp-action="${CSS.escape(action)}"]`
        : `.gp-project[data-gp-project-id="${CSS.escape(projectId)}"] [data-gp-action="toggle-project"]`;
      return () => panelRoot.querySelector<HTMLElement>(selector);
    }
    if (action) {
      return () => panelRoot.querySelector<HTMLElement>(`[data-gp-action="${CSS.escape(action)}"]`);
    }
    return null;
  }

  function render(state: RuntimeState) {
    currentState = state;
    for (const id of Array.from(selectedChatIds)) {
      if (!state.chatIndex.get(id)?.projectId) selectedChatIds.delete(id);
    }
    sectionMenu.syncIconMotion(isIconMotionEnabled());
    sectionMenu.syncResponseFolding(isResponseFoldingEnabled());
    const promptLookup = new Map((options.getAvailablePrompts?.() ?? []).map((p) => [p.id, p.title]));
    const rows = prepareProjectRows(state, promptLookup, selectedChatIds);
    const restoreFocus = capturePanelFocus();
    const animate = shouldAnimateMotion();
    const previousTops = new Map<string, number>();
    if (animate && rows.some(row => {
      const previous = rendered.get(row.project.id);
      return previous && previous.pinned !== row.pinned;
    })) {
      for (const [id, { element }] of rendered) {
        previousTops.set(id, element.getBoundingClientRect().top);
      }
    }

    // 仅空列表与非空列表切换时需要更换新建入口。
    if (!list || (rendered.size === 0) !== (rows.length === 0)) {
      panelRoot.innerHTML = buildPanelMarkup(state, currentSyncStatus, rows);
      list = panelRoot.querySelector<HTMLElement>('.gp-list-content')!;
      rendered.clear();
      const elements = list.children;
      rows.forEach((row, index) => {
        rendered.set(row.project.id, snapshotProject(row, elements[index] as HTMLElement));
      });
      collapsed = undefined;
    } else {
      const ids = new Set(rows.map(row => row.project.id));
      for (const [id, { element }] of rendered) {
        if (ids.has(id)) continue;
        element.remove();
        rendered.delete(id);
      }
      let cursor = list.firstElementChild;
      for (const row of rows) {
        const previous = rendered.get(row.project.id);
        let element: HTMLElement;
        if (!previous || previous.headerKey !== row.headerKey) {
          const template = document.createElement('template');
          template.innerHTML = renderProjectRow(row);
          element = template.content.firstElementChild as HTMLElement;
          if (previous) {
            previous.element.replaceWith(element);
            if (cursor === previous.element) cursor = element;
          }
        } else {
          element = previous.element;
          if (previous.chatKey !== row.chatKey) {
            updateProjectChats(element, row, animate);
          } else if (previous.activeIndex !== row.activeIndex) {
            updateActiveChat(element, row, previous.activeIndex);
          }
        }
        if (element !== cursor) list.insertBefore(element, cursor);
        cursor = element.nextElementSibling;
        rendered.set(row.project.id, snapshotProject(row, element));
      }
    }
    const sectionTitle = state.uiPrefs.sectionTitle?.trim() || 'Projects';
    const titleToggle = panelRoot.querySelector<HTMLElement>('[data-gp-action="toggle-section"]');
    if (titleToggle) {
      titleToggle.title = sectionTitle;
      const titleText = titleToggle.querySelector<HTMLElement>('span:first-child');
      if (titleText && titleText.textContent !== sectionTitle) {
        titleText.textContent = sectionTitle;
      }
    }
    const sectionMenuBtn = panelRoot.querySelector<HTMLElement>('[data-gp-action="section-menu"]');
    if (sectionMenuBtn) {
      sectionMenuBtn.setAttribute('aria-label', `${sectionTitle} options`);
    }
    if (collapsed !== state.uiPrefs.projectsCollapsed) {
      collapsed = state.uiPrefs.projectsCollapsed;
      setPanelCollapsed(collapsed);
    }
    const focusTarget = restoreFocus?.();
    if (focusTarget && focusTarget !== options.shadow.activeElement && !focusTarget.closest('[inert]')) {
      focusTarget.focus({ preventScroll: true });
    }
    for (const [id, top] of previousTops) {
      const element = rendered.get(id)?.element;
      if (!element) continue;
      const distance = top - element.getBoundingClientRect().top;
      if (Math.abs(distance) > 1) element.animate([
        { transform: `translateY(${distance}px)` }, { transform: 'translateY(0)' }
      ], { duration: 180, easing: MOTION_EASE });
    }
    syncBatchBar();
    chatMenu.reconcile(state, panelRoot);
  }

  function syncBatchBar() {
    const bar = panelRoot.querySelector<HTMLElement>('.gp-batch-bar');
    if (!bar) return;
    const count = selectedChatIds.size;
    bar.hidden = count === 0;
    if (count === 0) return;
    const countEl = bar.querySelector<HTMLElement>('.gp-batch-count');
    if (countEl) countEl.textContent = `${count} selected`;
    const select = bar.querySelector<HTMLSelectElement>('.gp-batch-move-select');
    if (select && currentState) {
      const projects = sortedProjects(currentState.projects);
      select.innerHTML = `<option value="">Move to…</option>${projects.map((p) => `<option value="${escapeAttr(p.id)}">${escapeHtml(p.name)}</option>`).join('')}`;
    }
    const exportSelect = bar.querySelector<HTMLSelectElement>('.gp-batch-export-select');
    if (exportSelect) exportSelect.value = '';
  }

  function clearDragExpandTimer() {
    if (dragExpandTimer !== null) {
      window.clearTimeout(dragExpandTimer);
      dragExpandTimer = null;
    }
    dragExpandProjectId = null;
  }

  function scheduleDragExpand(projectId: string) {
    if (!currentState || currentState.expandedProjectIds.has(projectId)) {
      clearDragExpandTimer();
      return;
    }
    if (dragExpandProjectId === projectId) return;
    clearDragExpandTimer();
    dragExpandProjectId = projectId;
    dragExpandTimer = window.setTimeout(() => {
      dragExpandTimer = null;
      const targetId = dragExpandProjectId;
      dragExpandProjectId = null;
      if (targetId && getActiveDraggedChat() && currentState && !currentState.expandedProjectIds.has(targetId)) {
        options.onToggleProjectExpand(targetId);
      }
    }, DRAG_EXPAND_DELAY_MS);
  }

  function installPanelEvents() {
    const signal = lifecycleController.signal;

    panelRoot.addEventListener('click', (event) => {
      const state = currentState;
      if (!state) return;
      const target = event.target as HTMLElement | null;
      if (!target) return;

      const commandPaletteButton = target.closest<HTMLButtonElement>('[data-gp-action="open-command-palette"]');
      if (commandPaletteButton) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        options.onOpenCommandPalette?.();
        return;
      }

      const pinnedPromptButton = target.closest<HTMLButtonElement>('[data-gp-action="run-pinned-prompt"]');
      if (pinnedPromptButton) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const promptId = pinnedPromptButton.dataset.gpPromptId;
        if (promptId) options.onRunPinnedPrompt?.(promptId);
        return;
      }

      const newChatInProjectButton = target.closest<HTMLButtonElement>('[data-gp-action="new-chat-in-project"]');
      if (newChatInProjectButton) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const projectId = newChatInProjectButton.closest<HTMLElement>('[data-gp-project-id]')?.dataset.gpProjectId;
        if (projectId) options.onNewChatInProject?.(projectId);
        return;
      }

      const batchActionBtn = target.closest<HTMLButtonElement>('[data-gp-batch-action]');
      if (batchActionBtn) {
        event.preventDefault();
        event.stopPropagation();
        const batchAction = batchActionBtn.dataset.gpBatchAction;
        if (batchAction === 'clear') {
          selectedChatIds.clear();
          lastSelectedChatId = null;
          render(state);
        } else if (batchAction === 'remove' && selectedChatIds.size > 0) {
          const ids = Array.from(selectedChatIds);
          selectedChatIds.clear();
          lastSelectedChatId = null;
          render(state);
          showToast(`Removed ${ids.length} chat${ids.length === 1 ? '' : 's'} from folders`);
          void options.onBatchMoveChats?.(ids, null).catch(showMoveError);
        }
        return;
      }

      const sectionMenuButton = target.closest<HTMLButtonElement>('[data-gp-action="section-menu"]');
      if (sectionMenuButton) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const openedByKeyboard = (event as MouseEvent).detail === 0 || isKeyboardInput();
        projectMenu.close();
        chatMenu.close();
        if (sectionMenu.isOpen()) {
          sectionMenu.close(true);
        } else {
          openSectionMenu(sectionMenuButton, openedByKeyboard);
        }
        return;
      }

      const chatMenuButton = target.closest<HTMLButtonElement>('[data-gp-action="chat-menu"]');
      if (chatMenuButton) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const openedByKeyboard = (event as MouseEvent).detail === 0 || isKeyboardInput();
        sectionMenu.close();
        projectMenu.close();
        const chatRow = chatMenuButton.closest<HTMLElement>('[data-gp-chat-id]');
        if (!chatRow) return;
        const chatId = chatRow.dataset.gpChatId as string;
        const chatProjectId = chatRow.dataset.gpProjectId as string;
        const project = state.projects.find((p) => p.id === chatProjectId);
        if (project) {
          const hasNativeActions = options.canRunNativeChatAction(chatId);
          chatMenu.open(
            chatMenuButton,
            chatId,
            chatProjectId,
            project.name,
            {
              hasNativeActions,
              openedByKeyboard,
              onRemove: () => {
                showToast(`Removed from ${project.name}`, {
                  label: 'Undo',
                  onAction: () => {
                    void options.onUndoMoveChat(chatId, null, chatProjectId).catch(showMoveError);
                  }
                });
                void options.onRemoveChatFromProject(chatId).catch(showMoveError);
              },
              onMoveToProject: (targetProjectId) => {
                const targetProject = currentState?.projects.find((p) => p.id === targetProjectId);
                if (targetProject) {
                  showToast(`Moved to ${targetProject.name}`, {
                    label: 'Undo',
                    onAction: () => {
                      void options.onUndoMoveChat(chatId, targetProjectId, chatProjectId).catch(showMoveError);
                    }
                  });
                }
                void options.onMoveChatToProject(chatId, targetProjectId).catch(showMoveError);
              },
              onExportChat: (format) => {
                options.onExportChat?.(chatId, format);
              },
              onNativeAction: async (action) => {
                const ok = await options.onNativeChatAction(chatId, action);
                if (!ok) {
                  showToast('Action unavailable right now. Please try again.');
                }
              }
            }
          );
        }
        return;
      }

      const chatRow = target.closest<HTMLElement>('[data-gp-chat-id]');
      if (chatRow) {
        const mouseEvent = event as MouseEvent;
        const chatId = chatRow.dataset.gpChatId as string;
        if (mouseEvent.button === 0 && (mouseEvent.ctrlKey || mouseEvent.metaKey || mouseEvent.shiftKey || selectedChatIds.size > 0)) {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation();
          if (mouseEvent.shiftKey && lastSelectedChatId) {
            const visibleIds = Array.from(panelRoot.querySelectorAll<HTMLElement>('[data-gp-chat-id]'))
              .map((el) => el.dataset.gpChatId)
              .filter((id): id is string => Boolean(id));
            const from = visibleIds.indexOf(lastSelectedChatId);
            const to = visibleIds.indexOf(chatId);
            if (from !== -1 && to !== -1) {
              const [lo, hi] = from < to ? [from, to] : [to, from];
              for (let i = lo; i <= hi; i += 1) selectedChatIds.add(visibleIds[i]);
            } else {
              selectedChatIds.add(chatId);
            }
          } else if (selectedChatIds.has(chatId)) {
            selectedChatIds.delete(chatId);
          } else {
            selectedChatIds.add(chatId);
          }
          lastSelectedChatId = chatId;
          render(state);
          return;
        }
        if (mouseEvent.button !== 0 || mouseEvent.altKey) {
          return;
        }
        const chatLink = chatRow.querySelector<HTMLAnchorElement>('.gp-chat-link');
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        navigateToProjectChat(chatId, chatLink?.href || `/app/${chatId}`);
        return;
      }

      const projectMenuButton = target.closest<HTMLButtonElement>('[data-gp-action="project-menu"]');
      if (projectMenuButton) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const openedByKeyboard = (event as MouseEvent).detail === 0 || isKeyboardInput();
        sectionMenu.close();
        chatMenu.close();
        const projectRow = projectMenuButton.closest<HTMLElement>('[data-gp-project-id]');
        const projectId = projectRow?.dataset.gpProjectId;
        const project = state.projects.find((item) => item.id === projectId);
        if (project) {
          openProjectMenu(project, projectMenuButton, openedByKeyboard);
        }
        return;
      }

      const newProjectRow = target.closest<HTMLElement>('[data-gp-action="new-project"]');
      if (newProjectRow) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        openCreateModal();
        return;
      }

      const header = target.closest<HTMLElement>('[data-gp-action="toggle-section"]');
      if (header) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const nextCollapsed = !state.uiPrefs.projectsCollapsed;
        options.onToggleCollapse(nextCollapsed);
        return;
      }

      const toggleRow = target.closest<HTMLElement>('[data-gp-action="toggle-project"]');
      if (toggleRow) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const projectRow = toggleRow.closest<HTMLElement>('[data-gp-project-id]');
        const projectId = projectRow?.dataset.gpProjectId;
        if (projectId) {
          options.onToggleProjectExpand(projectId);
        }
      }
    }, { capture: true, signal });

    panelRoot.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const target = event.target as HTMLElement;
      if (target.matches('[data-gp-action="toggle-section"], [data-gp-action="new-project"], [data-gp-action="toggle-project"]')) {
        event.preventDefault();
        target.click();
      }
    }, { signal });

    panelRoot.addEventListener('change', (event) => {
      const exportSelect = (event.target as HTMLElement | null)?.closest<HTMLSelectElement>('.gp-batch-export-select');
      if (exportSelect && exportSelect.value && selectedChatIds.size > 0) {
        const format = exportSelect.value === 'pdf' ? 'pdf' : 'markdown';
        const ids = Array.from(selectedChatIds);
        exportSelect.value = '';
        selectedChatIds.clear();
        lastSelectedChatId = null;
        if (currentState) render(currentState);
        void options.onBatchExportChats?.(ids, format);
        return;
      }
      const select = (event.target as HTMLElement | null)?.closest<HTMLSelectElement>('.gp-batch-move-select');
      if (!select || !select.value || !currentState || selectedChatIds.size === 0) return;
      const targetProjectId = select.value;
      const targetProject = currentState.projects.find((p) => p.id === targetProjectId);
      const ids = Array.from(selectedChatIds);
      selectedChatIds.clear();
      lastSelectedChatId = null;
      render(currentState);
      if (targetProject) {
        showToast(`Moved ${ids.length} chat${ids.length === 1 ? '' : 's'} to ${targetProject.name}`);
      }
      void options.onBatchMoveChats?.(ids, targetProjectId).catch(showMoveError);
    }, { signal });

    panelRoot.addEventListener('dragstart', (event) => {
      const target = event.target as HTMLElement | null;
      const chatRow = target?.closest<HTMLElement>('[data-gp-chat-id]');
      if (chatRow && !target?.closest('[data-gp-action="chat-menu"]')) {
        const conversationId = chatRow.dataset.gpChatId;
        const sourceProjectId = chatRow.dataset.gpProjectId || null;
        if (!conversationId) return;
        draggedProjectId = null;
        setActiveDraggedChat({ conversationId, sourceProjectId });
        chatRow.classList.add('gp-dragging');
        if (event.dataTransfer) {
          event.dataTransfer.setData('application/x-gemini-chat-id', conversationId);
          event.dataTransfer.effectAllowed = 'move';
        }
        return;
      }

      const projectRow = target?.closest<HTMLElement>('.gp-project-row');
      if (projectRow && !target?.closest('button')) {
        const projectId = projectRow.closest<HTMLElement>('.gp-project')?.dataset.gpProjectId;
        if (!projectId) return;
        clearActiveDraggedChat();
        draggedProjectId = projectId;
        projectDropPosition = null;
        projectRow.classList.add('gp-dragging');
        if (event.dataTransfer) {
          event.dataTransfer.setData('application/x-gemini-project-id', projectId);
          event.dataTransfer.effectAllowed = 'move';
        }
      }
    }, { signal });

    panelRoot.addEventListener('dragend', () => {
      draggedProjectId = null;
      projectDropPosition = null;
      clearDragFeedback();
    }, { signal });

    panelRoot.addEventListener('dragover', (event) => {
      if (draggedProjectId && currentState) {
        const target = event.target as HTMLElement | null;
        const projectEl = target?.closest<HTMLElement>('.gp-project');
        const targetProjectId = projectEl?.dataset.gpProjectId;
        const sourceProject = currentState.projects.find((p) => p.id === draggedProjectId);
        const targetProject = targetProjectId ? currentState.projects.find((p) => p.id === targetProjectId) : undefined;
        if (!projectEl || !targetProjectId || targetProjectId === draggedProjectId || !sourceProject || !targetProject || Boolean(sourceProject.isPinned) !== Boolean(targetProject.isPinned)) {
          clearDropTargets();
          projectDropPosition = null;
          return;
        }
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        const row = projectEl.querySelector<HTMLElement>('.gp-project-row');
        if (row) {
          const rect = row.getBoundingClientRect();
          const pos: 'before' | 'after' = (event as DragEvent).clientY < rect.top + rect.height / 2 ? 'before' : 'after';
          projectDropPosition = pos;
          clearDropTargets();
          row.classList.add(pos === 'before' ? 'gp-project-drop-before' : 'gp-project-drop-after');
        }
        return;
      }

      const dragged = getActiveDraggedChat();
      if (!dragged) return;
      const target = event.target as HTMLElement | null;
      const projectEl = target?.closest<HTMLElement>('.gp-project');
      const targetProjectId = projectEl?.dataset.gpProjectId;
      if (!projectEl || !targetProjectId || targetProjectId === dragged.sourceProjectId) {
        clearDragExpandTimer();
        clearDropTargets();
        return;
      }

      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      const row = projectEl.querySelector<HTMLElement>('.gp-project-row');
      if (row && !row.classList.contains('gp-drop-target')) {
        clearDropTargets();
        row.classList.add('gp-drop-target');
      }
      scheduleDragExpand(targetProjectId);
    }, { signal });

    panelRoot.addEventListener('dragleave', (event) => {
      const target = event.target as HTMLElement | null;
      const projectEl = target?.closest<HTMLElement>('.gp-project');
      const related = event.relatedTarget as Node | null;
      if (!projectEl || !related || !projectEl.contains(related)) {
        if (projectEl?.dataset.gpProjectId === dragExpandProjectId) {
          clearDragExpandTimer();
        }
        const row = projectEl?.querySelector<HTMLElement>('.gp-project-row');
        row?.classList.remove('gp-drop-target', 'gp-project-drop-before', 'gp-project-drop-after');
      }
    }, { signal });

    panelRoot.addEventListener('drop', (event) => {
      if (draggedProjectId && currentState) {
        const sourceId = draggedProjectId;
        const dropPos = projectDropPosition || 'after';
        draggedProjectId = null;
        projectDropPosition = null;
        clearDragFeedback();
        const target = event.target as HTMLElement | null;
        const targetProjectId = target?.closest<HTMLElement>('.gp-project')?.dataset.gpProjectId;
        if (!targetProjectId || targetProjectId === sourceId) return;
        const ordered = sortedProjects(currentState.projects).map((p) => p.id);
        const fromIdx = ordered.indexOf(sourceId);
        if (fromIdx === -1) return;
        ordered.splice(fromIdx, 1);
        const targetIdx = ordered.indexOf(targetProjectId);
        if (targetIdx === -1) return;
        ordered.splice(dropPos === 'before' ? targetIdx : targetIdx + 1, 0, sourceId);
        event.preventDefault();
        void options.onReorderProjects?.(ordered).catch(() => showToast('Could not reorder projects.'));
        return;
      }

      const dragged = getActiveDraggedChat();
      clearDragFeedback();
      if (!dragged) return;
      const target = event.target as HTMLElement | null;
      const targetProjectId = target?.closest<HTMLElement>('.gp-project')?.dataset.gpProjectId;
      if (!targetProjectId || targetProjectId === dragged.sourceProjectId) return;

      event.preventDefault();
      clearActiveDraggedChat();
      const targetProject = currentState?.projects.find((item) => item.id === targetProjectId);
      const previousProjectId = dragged.sourceProjectId;
      if (targetProject) {
        showToast(`Moved to ${targetProject.name}`, {
          label: 'Undo',
          onAction: () => {
            void options.onUndoMoveChat(dragged.conversationId, targetProjectId, previousProjectId).catch(showMoveError);
          }
        });
      }
      void options.onMoveChatToProject(dragged.conversationId, targetProjectId).catch(showMoveError);
    }, { signal });
  }

  installPanelEvents();

  function clearDropTargets() {
    panelRoot.querySelectorAll('.gp-drop-target, .gp-project-drop-before, .gp-project-drop-after').forEach((node) =>
      node.classList.remove('gp-drop-target', 'gp-project-drop-before', 'gp-project-drop-after')
    );
  }

  function clearDragFeedback() {
    clearDragExpandTimer();
    clearDropTargets();
    panelRoot.querySelectorAll('.gp-dragging').forEach((node) => node.classList.remove('gp-dragging'));
  }

  function showMoveError(error: unknown) {
    console.warn('[Gemini Projects] Could not move chat', error);
    showToast('Could not move chat. Please try again.');
  }

  function openCreateModal(config?: { assignConversationId?: string }) {
    if (modal.isSaving()) return;
    pendingAssignConversationId = config?.assignConversationId ?? null;
    modalMode = 'create';
    modalProjectId = null;
    modalSelectedIcon = 'default';
    modalIconStyle = DEFAULT_PROJECT_ICON_STYLE;
    modalSelectedColor = MULTICOLOR;
    modalPinnedPromptIds = new Set();
    showModal({
      title: 'Create Project',
      confirmLabel: 'Done',
      name: '',
      showIcons: true
    });
  }

  function openEditModal(project: Project) {
    if (modal.isSaving()) return;
    pendingAssignConversationId = null;
    modalMode = 'edit';
    modalProjectId = project.id;
    modalProject = project;
    modalSelectedIcon = project.icon;
    modalIconStyle = project.iconStyle;
    modalSelectedColor = project.useIconPalette ? MULTICOLOR : project.color ?? ADAPTIVE_PROJECT_COLOR;
    modalPinnedPromptIds = new Set(project.pinnedPromptIds ?? []);
    showModal({
      title: 'Edit Project',
      confirmLabel: 'Save',
      name: project.name,
      showIcons: true
    });
  }

  function getModalIconColor(): string {
    return modalSelectedColor === MULTICOLOR ? getPaletteIconColor(modalSelectedIcon) : modalSelectedColor;
  }

  function updateIconButton() {
    if (iconButton) {
      iconButton.innerHTML = renderIconSvg(modalSelectedIcon, modalIconStyle, getModalIconColor());
    }
  }

  function setPanelCollapsed(collapsed: boolean) {
    const title = panelRoot.querySelector<HTMLElement>('[data-gp-action="toggle-section"]');
    const container = panelRoot.querySelector<HTMLElement>('[data-gp-list-container]');
    title?.classList.toggle('collapsed', collapsed);
    title?.setAttribute('aria-expanded', String(!collapsed));
    container?.toggleAttribute('data-gp-motion-instant', !shouldAnimateMotion());
    title?.toggleAttribute('data-gp-motion-instant', !shouldAnimateMotion());
    container?.classList.toggle('collapsed', collapsed);
    if (container) container.inert = collapsed;
  }

  function syncModalIconSelection() {
    iconOptions.forEach((option) => {
      const isSelected = option.dataset.gpTemplate === modalSelectedIcon;
      option.classList.toggle('selected', isSelected);
      option.setAttribute('aria-pressed', String(isSelected));
    });
  }

  function syncModalColorSelection() {
    modal.element.toggleAttribute('data-gp-icon-palette', modalSelectedColor === MULTICOLOR);
    const color = resolveProjectIconColor(modalSelectedColor);
    modal.element.style.setProperty('--gp-grid-icon-color', color ?? '');
    const selection = modalSelectedColor.toLowerCase();
    colorOptions.forEach((option) => {
      const isSelected = option.dataset.gpColor!.toLowerCase() === selection;
      option.classList.toggle('selected', isSelected);
      option.setAttribute('aria-pressed', String(isSelected));
    });
  }

  function createProjectFromTemplate(
    templateName: string,
    templateIcon: ProjectIcon,
    input?: HTMLInputElement,
    confirm?: HTMLButtonElement,
    focusInput = false
  ) {
    modalSelectedIcon = templateIcon;
    updateIconButton();
    syncModalIconSelection();
    if (modalMode === 'create' && !inputDirty && input) {
      input.value = templateName;
      if (focusInput) {
        input.focus({ preventScroll: true });
        input.select();
      }
    }
    if (confirm && input) {
      confirm.disabled = input.value.trim().length === 0;
    }
  }

  function showModal(config: { title: string; confirmLabel: string; name: string; showIcons: boolean }) {
    if (modal.isSaving()) return;
    const editingId = modalProjectId;
    const saveMode = modalMode;
    const draftId = editingId || crypto.randomUUID();
    modal.open(config, () => {
      const project = Array.from(panelRoot.querySelectorAll<HTMLElement>('.gp-project'))
        .find((row) => row.dataset.gpProjectId === editingId);
      const target = project?.querySelector<HTMLElement>('[data-gp-action="project-menu"]')
        || panelRoot.querySelector<HTMLElement>('[data-gp-action="new-project"]');
      return target?.closest('[inert]')
        ? panelRoot.querySelector<HTMLElement>('[data-gp-action="toggle-section"]') : target;
    });
    inputDirty = false;
    const input = modal.element.querySelector<HTMLInputElement>('[data-gp-name-input]');
    const confirm = modal.element.querySelector<HTMLButtonElement>('[data-gp-action="confirm"]');
    const cancelButton = modal.element.querySelector<HTMLButtonElement>('[data-gp-action="cancel"]');
    const iconRow = modal.element.querySelector<HTMLElement>('[data-gp-template-row]');
    iconButton = modal.element.querySelector<HTMLButtonElement>('[data-gp-current-icon]');

    if (input) {
      input.value = config.name;
      input.focus();
    }

    if (iconRow) {
      iconRow.style.display = config.showIcons ? 'flex' : 'none';
    }

    confirm!.textContent = config.confirmLabel;
    confirm!.disabled = input?.value.trim().length === 0;
    renderModalIcons(true);
    syncModalIconSelection();
    syncModalColorSelection();

    const pinnedContainer = modal.element.querySelector<HTMLElement>('[data-gp-pinned-prompts]');
    if (pinnedContainer) {
      const prompts = options.getAvailablePrompts?.() ?? [];
      if (prompts.length === 0) {
        pinnedContainer.hidden = true;
        pinnedContainer.innerHTML = '';
      } else {
        pinnedContainer.hidden = false;
        pinnedContainer.innerHTML = `
          <div class="gp-pinned-prompts-label">Pinned prompts</div>
          <div class="gp-pinned-prompts-grid">
            ${prompts.slice(0, 12).map((p) => `
              <button type="button" class="gp-pinned-choice${modalPinnedPromptIds.has(p.id) ? ' selected' : ''}" data-gp-pin-prompt="${escapeAttr(p.id)}" aria-pressed="${modalPinnedPromptIds.has(p.id) ? 'true' : 'false'}">
                ${escapeHtml(p.title)}
              </button>
            `).join('')}
          </div>
        `;
        pinnedContainer.querySelectorAll<HTMLButtonElement>('[data-gp-pin-prompt]').forEach((btn) => {
          btn.onclick = () => {
            const id = btn.dataset.gpPinPrompt!;
            if (modalPinnedPromptIds.has(id)) modalPinnedPromptIds.delete(id);
            else modalPinnedPromptIds.add(id);
            const active = modalPinnedPromptIds.has(id);
            btn.classList.toggle('selected', active);
            btn.setAttribute('aria-pressed', String(active));
          };
        });
      }
    }

    if (input) {
      input.oninput = () => {
        inputDirty = true;
        confirm!.disabled = input.value.trim().length === 0;
      };
    }

    confirm!.onclick = async () => {
      if (modal.isSaving()) return;
      const name = input?.value.trim() ?? '';
      if (!name) {
        return;
      }

      const now = Date.now();
      const pinnedPromptIds = Array.from(modalPinnedPromptIds);
      const projectData: Project = {
        id: draftId,
        name,
        icon: modalSelectedIcon,
        iconStyle: modalIconStyle,
        color: getModalIconColor(),
        useIconPalette: modalSelectedColor === MULTICOLOR || undefined,
        isPinned: modalMode === 'edit' ? modalProject?.isPinned === true : false,
        ...(pinnedPromptIds.length > 0 ? { pinnedPromptIds } : {}),
        createdAt: modalMode === 'create' ? now : (modalProject?.createdAt || now),
        updatedAt: now,
        sortIndex: modalMode === 'create' ? now : (modalProject?.sortIndex || now)
      };

      const assignChatId = saveMode === 'create' ? pendingAssignConversationId : null;
      modal.setError('');
      modal.setSaving(true);
      try {
        await options.onSaveProject(projectData, modalMode === 'edit');
        modal.setSaving(false);
        modal.close();
        if (assignChatId) {
          const previousProjectId = currentState?.chatIndex.get(assignChatId)?.projectId ?? null;
          try {
            await options.onMoveChatToProject(assignChatId, projectData.id);
            showToast(`Created "${projectData.name}" & moved chat`, {
              label: 'Undo',
              onAction: () => {
                void options.onUndoMoveChat(assignChatId, projectData.id, previousProjectId).catch(showMoveError);
              }
            });
          } catch (moveError) {
            console.warn('[Gemini Projects] Project created but could not move chat', moveError);
            showToast('Project created, but could not move chat. Please try again.');
          }
        } else {
          showToast(saveMode === 'create' ? 'Project created' : 'Project saved');
        }
      } catch (error) {
        console.error('[Gemini Projects] Could not save project', error);
        modal.setSaving(false);
        modal.setError('Could not save this project. Your changes are still here. Please try again.');
        input?.focus();
      }
    };

    if (cancelButton) {
      cancelButton.onclick = () => modal.close();
    }

    iconOptions.forEach((chip) => {
      chip.onclick = (event) => {
        const iconId = chip.dataset.gpTemplate as ProjectIcon;
        const label = chip.dataset.gpTemplateLabel || getIconLabel(iconId);
        // 仅鼠标点击模板图标时将焦点移回名称框并选中默认名，保留键盘 Tab 遍历图标网格的体验。
        createProjectFromTemplate(label, iconId, input ?? undefined, confirm ?? undefined, event.detail > 0);
      };
    });
  }

  function openProjectMenu(project: Project, anchor: HTMLButtonElement, openedByKeyboard = false) {
    projectMenu.open(anchor, project, {
      openedByKeyboard,
      onReturnFocus: () => {
        const row = panelRoot.querySelector(`.gp-project[data-gp-project-id="${CSS.escape(project.id)}"]`);
        const target = row?.querySelector<HTMLElement>('[data-gp-action="project-menu"]') ??
          panelRoot.querySelector<HTMLElement>('[data-gp-action="new-project"]');
        target?.focus({ preventScroll: true });
      },
      onTogglePin: () => {
        const isPinned = !project.isPinned;
        showToast(isPinned ? 'Project pinned' : 'Project unpinned');
        return options.onToggleProjectPin(project.id, isPinned);
      },
      onPinError: (error) => {
        console.warn('[Gemini Projects] Pin update failed', error);
        showToast('Could not update project pin. Please try again.');
      },
      onEdit: () => openEditModal(project),
      onExportMarkdown: () => { void options.onExportFolderChats?.(project.id, 'markdown'); },
      onExportPdf: () => { void options.onExportFolderChats?.(project.id, 'pdf'); },
      onDelete: () => options.onDeleteProject(project.id)
    });
  }

  function showToast(message: string, action?: ToastAction) {
    if (!lifecycleController.signal.aborted) toast.show(message, action);
  }

  async function handleBackupClick() {
    try {
      await exportAllData();
    } catch (error) {
      console.error('[Gemini Projects] Backup failed', error);
      showToast('Backup failed. Please try again.');
    }
  }

  function handleRestoreClick() {
    triggerImport((result) => showToast(result.message));
  }

  function syncHeaderIndicator() {
    const button = panelRoot.querySelector<HTMLButtonElement>('[data-gp-action="section-menu"]');
    if (!button) return;
    const warning = getSyncWarningTitle(currentSyncStatus);
    button.classList.toggle('has-alert', warning !== null);
    if (warning) button.title = warning;
    else button.removeAttribute('title');
    const dot = button.querySelector<HTMLElement>('.gp-sync-dot');
    dot?.classList.toggle('visible', warning !== null);
  }

  function setSyncStatus(status: CloudSyncStatus) {
    currentSyncStatus = status;
    syncHeaderIndicator();
    sectionMenu.update(currentSyncStatus);
  }

  function openRenameSectionModal() {
    const currentTitle = currentState?.uiPrefs.sectionTitle?.trim() || 'Projects';
    const backdrop = document.createElement('div');
    backdrop.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:2147483646', 'display:flex', 'align-items:center',
      'justify-content:center', 'background:rgba(0,0,0,0.42)', 'backdrop-filter:blur(2px)',
      'pointer-events:auto', 'font-family:var(--gp-font, system-ui, sans-serif)'
    ].join(';');
    const dark = overlayLayer.closest(':host(.dark)') !== null || document.body.classList.contains('dark-theme') || window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const card = document.createElement('div');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', 'Rename section');
    card.style.cssText = [
      'width:min(360px, calc(100vw - 32px))',
      `background:${dark ? '#1e1f22' : '#ffffff'}`,
      `color:${dark ? '#e3e3e3' : '#1f1f1f'}`,
      `border:1px solid ${dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'}`,
      'border-radius:16px', 'padding:18px 20px', 'box-shadow:0 16px 40px rgba(0,0,0,0.28)',
      'display:flex', 'flex-direction:column', 'gap:12px'
    ].join(';');
    card.innerHTML = `
      <div style="font-size:15px;font-weight:600;">Rename section</div>
      <input type="text" maxlength="32" value="${escapeAttr(currentTitle)}" placeholder="Projects" aria-label="Section name" style="width:100%;padding:9px 12px;border-radius:10px;border:1px solid ${dark ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.18)'};background:${dark ? '#282a2e' : '#f8f9fa'};color:inherit;font-size:14px;outline:none;box-sizing:border-box;" />
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:4px;">
        <button type="button" data-gp-rename-action="reset" style="border:none;background:transparent;color:${dark ? '#8ab4f8' : '#1a73e8'};font-size:13px;font-weight:500;cursor:pointer;padding:6px 4px;">Reset to "Projects"</button>
        <div style="display:flex;gap:8px;">
          <button type="button" data-gp-rename-action="cancel" style="border:none;border-radius:999px;padding:7px 14px;font-size:13px;font-weight:500;cursor:pointer;background:${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)'};color:inherit;">Cancel</button>
          <button type="button" data-gp-rename-action="save" style="border:none;border-radius:999px;padding:7px 16px;font-size:13px;font-weight:600;cursor:pointer;background:#1a73e8;color:#fff;">Save</button>
        </div>
      </div>
    `;
    backdrop.appendChild(card);
    overlayLayer.appendChild(backdrop);

    const input = card.querySelector<HTMLInputElement>('input')!;
    input.focus();
    input.select();

    const closeDialog = () => {
      backdrop.remove();
      panelRoot.querySelector<HTMLElement>('[data-gp-action="section-menu"]')?.focus({ preventScroll: true });
    };
    const submit = async (value: string) => {
      const trimmed = value.trim().slice(0, 32);
      closeDialog();
      try {
        await options.onRenameSection?.(trimmed);
        showToast(trimmed ? `Renamed section to "${trimmed}"` : 'Reset section name to "Projects"');
      } catch {
        showToast('Could not rename section.');
      }
    };

    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) closeDialog();
    });
    card.addEventListener('click', (event) => {
      const btn = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-gp-rename-action]');
      if (!btn) return;
      const act = btn.dataset.gpRenameAction;
      if (act === 'cancel') closeDialog();
      else if (act === 'reset') void submit('');
      else if (act === 'save') void submit(input.value);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void submit(input.value);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeDialog();
      }
    });
  }

  function openSectionMenu(anchor: HTMLButtonElement, openedByKeyboard = false) {
    sectionMenu.open(anchor, currentSyncStatus, {
      openedByKeyboard,
      onReturnFocus: () => {
        panelRoot.querySelector<HTMLElement>('[data-gp-action="section-menu"]')?.focus({ preventScroll: true });
      },
      onSyncNow: async () => {
        const next = await options.onSyncNow();
        setSyncStatus(next);
        showToast('Synced with Google Drive');
      },
      onConnectGoogleDrive: async () => {
        const wasConnected = currentSyncStatus.enabled;
        const next = await options.onConnectGoogleDrive();
        setSyncStatus(next);
        showToast(wasConnected ? 'Reconnected to Google Drive' : 'Connected to Google Drive');
      },
      onDisconnectGoogleDrive: async () => {
        const next = await options.onDisconnectGoogleDrive();
        setSyncStatus(next);
        showToast('Disconnected from Google Drive');
      },
      onSyncError: (error) => {
        console.warn('[Gemini Projects] Sync failed', error);
        const message = error instanceof Error && error.message
          ? error.message
          : 'Sync failed. Please try again.';
        showToast(message);
      },
      onRenameSection: () => openRenameSectionModal(),
      onExportMarkdown: () => options.onExportMarkdown?.(),
      onExportPdf: () => options.onExportPdf?.(),
      onOpenShortcuts: () => options.onOpenShortcuts?.(),
      onBackup: () => {
        void handleBackupClick();
      },
      onRestore: () => handleRestoreClick(),
      getIconMotionEnabled: isIconMotionEnabled,
      onToggleIconMotion: (enabled) => {
        if (!enabled) {
          sidebarIconMotion.resetAll();
          modalIconMotion.resetAll();
        }
        options.onToggleIconMotion(enabled);
      },
      getResponseFoldingEnabled: isResponseFoldingEnabled,
      onToggleResponseFolding: (enabled) => options.onToggleResponseFolding(enabled)
    });
  }

  function closeAllOverlays() {
    modal.close();
    projectMenu.close();
    sectionMenu.close();
    chatMenu.close();
    toast.hide();
  }

  function destroy() {
    clearDragFeedback();
    closeAllOverlays();
    overlayLayer.replaceChildren();
    lifecycleController.abort();
    stopThemeObserver();
  }

  return {
    render,
    setSyncStatus,
    syncResponseFolding: (enabled: boolean) => sectionMenu.syncResponseFolding(enabled),
    hasActiveOverlay: () => modal.isOpen() || projectMenu.isOpen() || sectionMenu.isOpen() || chatMenu.isOpen() || toast.isOpen(),
    closeAllOverlays,
    showToast,
    clearDragFeedback,
    openCreateModal,
    destroy
  };
}

function prepareProjectRows(
  state: RuntimeState,
  promptLookup: Map<string, string> = new Map(),
  selectedChats: Set<string> = new Set()
) {
  const groups = new Map<string, ChatRef[]>();
  for (const chat of state.chatIndex.values()) {
    if (!chat.projectId) continue;
    const group = groups.get(chat.projectId);
    if (group) group.push(chat);
    else groups.set(chat.projectId, [chat]);
  }

  return sortedProjects(state.projects).map(project => {
    const group = groups.get(project.id) ?? [];
    const pinned = project.isPinned === true;
    const count = group.length;
    const headerKey = JSON.stringify([project.name, project.icon, project.iconStyle, project.color, pinned, count]);
    const isExpanded = state.expandedProjectIds.has(project.id);
    const pinnedPrompts = isExpanded
      ? (project.pinnedPromptIds ?? [])
          .map((id) => ({ id, title: promptLookup.get(id) || '' }))
          .filter((item) => Boolean(item.title))
      : [];
    const chats = isExpanded
      ? group.sort((a, b) => b.updatedAt - a.updatedAt).map(chat => {
          const absent = state.nativeChatsReady && !state.nativeConversationIds.has(chat.conversationId);
          const selected = selectedChats.has(chat.conversationId);
          return { conversationId: chat.conversationId, title: chat.title, lastUrl: chat.lastUrl, absent, selected };
        })
      : null;
    const activeIndex = chats?.findIndex(chat => chat.conversationId === state.activeConversationId) ?? -1;
    return {
      project,
      pinned,
      count,
      headerKey,
      chats,
      pinnedPrompts,
      activeIndex,
      chatKey: chats && JSON.stringify([chats, pinnedPrompts])
    };
  });
}

type ProjectRow = ReturnType<typeof prepareProjectRows>[number];

type RenderedProject = Pick<ProjectRow, 'pinned' | 'headerKey' | 'chatKey' | 'activeIndex'> & { element: HTMLElement };

function snapshotProject({ pinned, headerKey, chatKey, activeIndex }: ProjectRow, element: HTMLElement): RenderedProject {
  return { pinned, headerKey, chatKey, activeIndex, element };
}

const MISSING_CHAT_TITLE = 'Not in currently loaded history — click to open';
const MISSING_CHAT_BADGE = '<span class="gp-chat-missing">Missing</span>';

function updateActiveChat(element: HTMLElement, row: ProjectRow, previousIndex: number) {
  const items = element.querySelectorAll<HTMLElement>('.gp-project-chats > .gp-chat-row');
  for (const index of [previousIndex, row.activeIndex]) {
    if (index < 0 || index >= items.length) continue;
    const item = items[index];
    const active = index === row.activeIndex;
    item.classList.toggle('active', active);
    if (!row.chats?.[index].absent) continue;
    const link = item.querySelector<HTMLAnchorElement>('.gp-chat-link')!;
    item.classList.toggle('missing', !active);
    if (active) {
      link.removeAttribute('title');
      link.querySelector('.gp-chat-missing')?.remove();
    } else {
      link.title = MISSING_CHAT_TITLE;
      link.insertAdjacentHTML('beforeend', MISSING_CHAT_BADGE);
    }
  }
}

function renderChatRows({ project, chats, pinnedPrompts, activeIndex }: ProjectRow): string {
  if (!chats) return '';
  const promptsBar = pinnedPrompts.length > 0
    ? `<div class="gp-pinned-prompts-bar">${pinnedPrompts.map((p) => `<button type="button" class="gp-pinned-prompt-chip" data-gp-action="run-pinned-prompt" data-gp-prompt-id="${escapeAttr(p.id)}" title="Run pinned prompt: ${escapeAttr(p.title)}">${renderUiIcon('sparkles', 12)}<span>${escapeHtml(p.title)}</span></button>`).join('')}</div>`
    : '';
  if (!chats.length) return `${promptsBar}<div class="gp-chat-empty">No chats yet</div>`;
  return `${promptsBar}${chats.map((chat, index) => {
    const isActive = index === activeIndex;
    const isMissing = !isActive && chat.absent;
    return `
      <div class="gp-chat-row ${isActive ? 'active' : ''} ${isMissing ? 'missing' : ''} ${chat.selected ? 'selected' : ''}" draggable="true" data-gp-chat-id="${escapeAttr(chat.conversationId)}" data-gp-project-id="${escapeAttr(project.id)}">
        <a class="gp-chat-link" draggable="false" href="${escapeHtml(chat.lastUrl || `/app/${chat.conversationId}`)}" ${isMissing ? `title="${MISSING_CHAT_TITLE}"` : ''}>
          <span class="gp-chat-color" aria-hidden="true"></span>
          <span class="gp-chat-title">${escapeHtml(chat.title || 'Untitled chat')}</span>
          ${isMissing ? MISSING_CHAT_BADGE : ''}
        </a>
        <button class="gp-chat-kebab" draggable="false" data-gp-action="chat-menu" aria-label="Chat menu">${renderUiIcon('moreVertical', 18)}</button>
      </div>
    `;
  }).join('')}`;
}

function updateProjectChats(element: HTMLElement, row: ProjectRow, animate: boolean) {
  const expanded = row.chats !== null;
  const toggle = element.querySelector<HTMLElement>('.gp-project-row')!;
  const content = element.querySelector<HTMLElement>('.gp-project-collapse')!;
  const chats = content.querySelector<HTMLElement>('.gp-project-chats')!;
  if (expanded) chats.innerHTML = renderChatRows(row);
  toggle.classList.toggle('active', expanded);
  toggle.setAttribute('aria-expanded', String(expanded));
  content.toggleAttribute('data-gp-motion-instant', !animate);
  content.classList.toggle('collapsed', !expanded);
  content.inert = !expanded;
  if (expanded) return;

  // 折叠过渡结束前保留内容高度，快速重新展开时保留新节点。
  if (animate) {
    const first = chats.firstElementChild;
    window.setTimeout(() => {
      if (content.inert && chats.firstElementChild === first) chats.replaceChildren();
    }, PROJECT_COLLAPSE_ANIMATION_MS);
  } else {
    chats.replaceChildren();
  }
}

function renderProjectRow(row: ProjectRow): string {
  const { project, count } = row;
  const isExpanded = row.chats !== null;
  return `
    <div class="gp-project" data-gp-project-id="${escapeAttr(project.id)}">
      <div class="gp-row gp-project-row ${isExpanded ? 'active' : ''}" draggable="true" data-gp-action="toggle-project" role="button" tabindex="0" aria-label="${escapeAttr(project.name)}" aria-expanded="${isExpanded}">
        <span class="gp-icon">${renderIconSvg(project.icon, project.iconStyle, project.color)}</span>
        <span class="gp-label">${escapeHtml(project.name)}</span>
        ${renderProjectPin(project)}
        <span class="gp-row-trailing">
          ${count > 0 ? `<span class="gp-project-count" aria-hidden="true">${count}</span>` : ''}
          <button class="gp-kebab gp-folder-new-chat" data-gp-action="new-chat-in-project" aria-label="New chat in ${escapeAttr(project.name)}" title="New chat in folder">${renderUiIcon('plus', 16)}</button>
          <button class="gp-kebab" data-gp-action="project-menu" aria-label="Project menu">${renderUiIcon('moreVertical', 20)}</button>
        </span>
      </div>
      <div class="gp-project-collapse ${isExpanded ? '' : 'collapsed'}" ${isExpanded ? '' : 'inert'}>
        <div class="gp-project-chats" style="--gp-project-color: ${escapeAttr(getProjectAccentColor(project))};">
          ${renderChatRows(row)}
        </div>
      </div>
    </div>
  `;
}

function ensurePanelRoot(shadow: ShadowRoot): HTMLElement {
  let root = shadow.getElementById('gp-panel-root') as HTMLElement | null;
  if (!root) {
    root = document.createElement('div');
    root.id = 'gp-panel-root';
    shadow.appendChild(root);
  }
  if (!shadow.querySelector('style[data-gp="panel"]')) {
    const style = document.createElement('style');
    style.dataset.gp = 'panel';
    style.textContent = `
      ${RADIUS_TOKENS_CSS}
      :host {
        all: initial;
        color: var(--gp-fg, #1f1f1f);
        box-sizing: border-box;

        /* Native Fonts & Colors (Gemini) */
        --gp-font: ${UI_FONT_STACK};
        --gp-fg: #1f1f1f;
        --gp-fg-muted: #5f6368;
        --gp-section: rgba(0, 0, 0, 0.54);
        --gp-bg-hover: rgba(31, 31, 31, 0.06); 
        --gp-bg-active: #f1f3f4;

        --gp-spacing-row: 0px;

        display: block;
        width: 100%;
        pointer-events: auto;
        position: relative;
        isolation: isolate;
      }

      #gp-panel-root {
        font-family: var(--gp-font);
        padding-top: 14px;
        padding-bottom: 24px;
      }

      :host(.dark) {
        --gp-fg: #e3e3e3;
        --gp-tooltip-text: #1f1f1f;
        --gp-fg-muted: #bdc1c6;
        --gp-section: rgba(255, 255, 255, 0.62);
        --gp-bg-hover: rgba(255, 255, 255, 0.08); 
        --gp-bg-active: rgba(255, 255, 255, 0.12);
      }

      * {
        box-sizing: border-box;
      }

      .gp-panel {
        display: flex;
        flex-direction: column;
        gap: var(--gp-spacing-row);
        background: transparent;
        padding: 0;
        pointer-events: auto;
      }

      .gp-header {
        color: var(--lumi-sys-color--on-surface-variant, var(--gp-section));
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
      }

      .gp-title, .gp-label {
        font-family: var(--gp-font);
        font-size: var(--gem-sys-typography-type-scale--body-s-font-size, 13px);
        font-weight: var(--gem-sys-typography-type-scale--body-s-font-weight, 400);
        line-height: var(--gem-sys-typography-type-scale--body-s-line-height, 17px);
        font-variation-settings: "ROND" 0, "slnt" 0,
          var(--gem-sys-typography-type-scale--body-s-font-width, "wdth" 92),
          var(--gem-sys-typography-type-scale--body-s-font-wght, "wght" 400);
        -webkit-font-smoothing: antialiased;
      }

      .gp-title {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: center;
        justify-content: flex-start;
        gap: 4px;
        margin: 0;
        padding: 0 8px 0 16px;
        height: 32px;
        color: inherit;
        white-space: nowrap;
        cursor: pointer;
        user-select: none;
        border-radius: var(--gp-radius-pill);
        transition: background 0.1s ease;
      }

      .gp-title > span:first-child {
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .gp-header-menu {
        position: relative;
        width: 28px;
        height: 28px;
        margin-right: 4px;
        border-radius: var(--gp-radius-circle);
        border: none;
        background: transparent;
        display: flex;
        align-items: center;
        justify-content: center;
        color: inherit;
        cursor: pointer;
        transition: background 0.15s ease, color 0.15s ease;
        flex-shrink: 0;
      }

      .gp-create {
        padding: 0;
        margin-right: 0;
      }

      .gp-create::after {
        content: attr(aria-label);
        position: absolute;
        right: calc(100% + 4px);
        z-index: 1;
        padding: 5px 9px;
        border-radius: 6px;
        background: var(--gp-fg);
        color: var(--gp-tooltip-text, white);
        font: 500 12px/16px var(--gp-font);
        white-space: nowrap;
        pointer-events: none;
        visibility: hidden;
      }

      .gp-create:hover::after,
      .gp-create:focus-visible::after {
        visibility: visible;
        transition: visibility 0s 300ms;
      }

      .gp-header-menu svg {
        width: 18px;
        height: 18px;
      }

      .gp-header-menu:hover {
        background: var(--gp-bg-hover);
        color: var(--gp-fg);
      }

      .gp-sync-dot {
        position: absolute;
        top: 4px;
        right: 4px;
        width: 6px;
        height: 6px;
        border-radius: var(--gp-radius-circle);
        background: #b5653f;
        display: none;
        pointer-events: none;
      }

      :host(.dark) .gp-sync-dot {
        background: #e0a28b;
      }

      .gp-sync-dot.visible {
        display: block;
      }

      .gp-chevron {
        width: 16px;
        height: 16px;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: transform ${PANEL_COLLAPSE_ANIMATION_MS}ms var(--gp-motion-ease);
      }

      .gp-chevron svg {
        width: 13px;
        height: 13px;
        fill: none;
        display: block;
      }

      .gp-title.collapsed .gp-chevron {
        transform: rotate(-90deg);
      }

      .gp-list-container {
        display: grid;
        grid-template-rows: 1fr;
        overflow: hidden;
        opacity: 1;
        transition:
          grid-template-rows ${PANEL_COLLAPSE_ANIMATION_MS}ms var(--gp-motion-ease),
          opacity 140ms var(--gp-motion-ease);
      }

      .gp-list-container.collapsed {
        grid-template-rows: 0fr;
        opacity: 0;
      }

      .gp-list-content {
        min-height: 0;
        /* 折叠只裁切内容，避免 flex 将行高从 32px 挤到图标的最小高度。 */
        display: block;
        overflow: hidden;
      }

      .gp-project-collapse {
        display: grid;
        grid-template-rows: 1fr;
        opacity: 1;
        transition: grid-template-rows ${PROJECT_COLLAPSE_ANIMATION_MS}ms var(--gp-motion-ease),
                    opacity ${PROJECT_COLLAPSE_ANIMATION_MS}ms var(--gp-motion-ease);
      }
      .gp-project-collapse.collapsed { grid-template-rows: 0fr; opacity: 0; }
      .gp-project-collapse > .gp-project-chats { min-height: 0; overflow: hidden; }
      .gp-title:focus-visible, .gp-header-menu:focus-visible, .gp-row:focus-visible,
      .gp-kebab:focus-visible, .gp-chat-kebab:focus-visible, .gp-chat-link:focus-visible {
        outline: 2px solid var(--gp-fg-muted); outline-offset: -2px;
      }
      [data-gp-motion-instant], [data-gp-motion-instant] .gp-chevron { transition: none !important; }
      @media (prefers-reduced-motion: reduce) {
        .gp-project-collapse, .gp-list-container, .gp-chevron { transition: none; }
      }

      .gp-row {
        display: flex;
        align-items: center;
        gap: 10px;
        margin: 0 2px 0 8px;
        padding: 0 8px 0 6px;
        width: calc(100% - 10px);
        height: 32px;
        border-radius: var(--gp-radius-pill);
        text-decoration: none;
        color: var(--gp-fg);
        cursor: pointer;
        font-family: var(--gp-font);
        font-size: 13px;
        font-weight: 400;
        line-height: 17px;
        position: relative;
        transition: background 0.1s ease;
        pointer-events: auto;
      }

      .gp-row:hover, .gp-row:focus-within {
        background: var(--gp-bg-hover);
      }

      .gp-row.gp-force-hover {
        background: var(--gp-bg-hover);
      }

      .gp-row.gp-drop-target {
        background: var(--gp-bg-active);
        box-shadow: inset 0 0 0 1.5px var(--gp-fg-muted);
      }

      .gp-chat-row.gp-dragging {
        opacity: 0.45;
      }

      /* Removed: Active state background creates visual clutter with stacked pill shapes.
         Only hover is now highlighted for a cleaner look.
      .gp-row.active {
        background: var(--gp-bg-active);
      }
      */

      .gp-label {
        flex: 1;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .gp-new .gp-icon {
        color: var(--gp-fg-muted);
      }

      .gp-project-pin {
        display: flex;
        align-items: center;
        flex-shrink: 0;
        color: var(--gp-fg-muted);
      }
      .gp-project-pin svg {
        width: 14px;
        height: 14px;
      }

      .gp-icon {
        width: 24px;
        height: 24px;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        color: var(--gp-fg-muted);
        line-height: 0;
      }

      .gp-icon svg {
        width: 20px;
        height: 20px;
        display: block;
        flex: 0 0 20px;
      }

      .gp-row-trailing {
        position: relative;
        width: 32px;
        height: 32px;
        margin-right: -8px;
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: center;
      }

      .gp-project-count {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 11px;
        font-variant-numeric: tabular-nums;
        color: var(--gp-section);
        opacity: 1;
        transition: opacity 0.15s ease;
        pointer-events: none;
      }

      .gp-row:focus-within .gp-project-count,
      .gp-row:hover .gp-project-count,
      .gp-row.gp-force-hover .gp-project-count {
        opacity: 0;
      }

      .gp-kebab {
        width: 32px;
        height: 32px;
        border-radius: var(--gp-radius-circle);
        border: none;
        background: transparent;
        display: flex;
        align-items: center;
        justify-content: center;
        color: var(--gp-fg-muted);
        cursor: pointer;
        opacity: 0;
        transition: background 0.15s ease, opacity 0.15s ease;
        flex-shrink: 0;
      }

      .gp-kebab svg {
        width: 20px;
        height: 20px;
      }

      .gp-row:focus-within .gp-kebab,
      .gp-row:hover .gp-kebab, 
      .gp-row.gp-force-hover .gp-kebab,
      .gp-kebab:focus {
        opacity: 1;
      }

      .gp-kebab:hover {
        background: var(--gp-bg-active);
        color: var(--gp-fg);
      }

      .gp-project-chats {
        display: flex;
        flex-direction: column;
        gap: 0;
        position: relative;
        margin-left: 26px;
        padding-left: 6px;
        border-left: 1px solid color-mix(in srgb, var(--gp-project-color) 45%, transparent);
      }

      .gp-chat-row {
        height: 32px;
        padding: 0 8px 0 12px;
        margin: 0 2px 0 0;
        display: flex;
        align-items: center;
        text-decoration: none;
        color: var(--gp-fg-muted);
        font-family: var(--gp-font);
        font-size: 13px;
        font-weight: 400;
        line-height: 20px;
        border-radius: var(--gp-radius-pill);
        transition: background 0.1s;
        pointer-events: auto;
      }

      .gp-chat-row:hover {
        background: var(--gp-bg-hover);
      }

      .gp-chat-row.active {
        background: var(--gp-bg-active);
        color: var(--gp-fg);
        font-weight: 500;
      }

      .gp-chat-row.active .gp-chat-link {
        color: var(--gp-fg);
      }

      .gp-chat-row.gp-force-hover {
        background: var(--gp-bg-hover);
      }

      .gp-chat-row.missing {
        color: var(--gp-section);
      }

      .gp-chat-row:hover .gp-chat-link {
        color: var(--gp-fg);
      }

      .gp-chat-row.missing:hover .gp-chat-link {
        color: var(--gp-fg-muted);
      }

      .gp-chat-row.gp-force-hover .gp-chat-link {
        color: var(--gp-fg);
      }

      .gp-chat-link {
        border-radius: var(--gp-radius-pill);
        flex: 1;
        min-width: 0; /* Allow text truncation */
        display: flex;
        align-items: center;
        gap: 8px;
        height: 100%;
        text-decoration: none;
        color: inherit;
        pointer-events: auto;
      }

      .gp-chat-color {
        width: 6px;
        height: 6px;
        border-radius: var(--gp-radius-circle);
        background: var(--gp-project-color);
        flex: 0 0 6px;
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--gp-project-color) 18%, transparent);
      }

      .gp-chat-title {
        flex: 1;
        min-width: 0;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .gp-chat-missing {
        flex: 0 0 auto;
        margin-left: 4px;
        padding: 0 6px;
        border-radius: var(--gp-radius-pill);
        border: 1px solid rgba(95, 99, 104, 0.22);
        color: var(--gp-fg-muted);
        background: rgba(95, 99, 104, 0.06);
        font-size: 10px;
        font-weight: 600;
        line-height: 16px;
        text-transform: uppercase;
        letter-spacing: 0;
      }

      :host(.dark) .gp-chat-missing {
        border-color: rgba(189, 193, 198, 0.22);
        background: rgba(189, 193, 198, 0.1);
      }

      .gp-chat-kebab {
        position: relative;
        width: 24px;
        height: 24px;
        border-radius: var(--gp-radius-circle);
        border: none;
        background: transparent;
        display: flex;
        align-items: center;
        justify-content: center;
        color: var(--gp-fg-muted);
        cursor: pointer;
        opacity: 0;
        transition: background 0.15s ease, opacity 0.15s ease;
        margin-right: -4px;
        flex-shrink: 0;
      }
      /* 视觉保持 24px 克制尺寸，透明热区扩展至 32px 以对齐行高（菲茨定律）。 */
      .gp-chat-kebab::after {
        content: '';
        position: absolute;
        inset: -4px;
        border-radius: var(--gp-radius-circle);
      }

      .gp-chat-kebab svg {
        width: 18px;
        height: 18px;
      }

      .gp-chat-row:focus-within .gp-chat-kebab,
      .gp-chat-row:hover .gp-chat-kebab,
      .gp-chat-row.gp-force-hover .gp-chat-kebab {
        opacity: 1;
      }

      .gp-chat-kebab:hover {
        background: var(--gp-bg-active);
        color: var(--gp-fg);
      }

      .gp-chat-empty {
        padding: 8px 16px 8px 52px;
        margin: 0;
        font-size: 12px;
        color: var(--gp-section);
        font-style: italic;
      }
      .gp-project-row.gp-project-drop-before {
        box-shadow: inset 0 2px 0 0 #1a73e8;
      }
      .gp-project-row.gp-project-drop-after {
        box-shadow: inset 0 -2px 0 0 #1a73e8;
      }
      .gp-row-trailing {
        width: auto;
        min-width: 32px;
        gap: 0;
      }
      .gp-folder-new-chat {
        width: 26px;
        height: 26px;
      }
      .gp-chat-row.selected {
        background: color-mix(in srgb, #1a73e8 16%, transparent);
        color: var(--gp-fg);
      }
      .gp-pinned-prompts-bar {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        padding: 4px 8px 6px 8px;
      }
      .gp-pinned-prompt-chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        max-width: 100%;
        padding: 2px 8px;
        border-radius: var(--gp-radius-pill);
        border: 1px solid color-mix(in srgb, var(--gp-fg-muted) 25%, transparent);
        background: var(--gp-bg-hover);
        color: var(--gp-fg);
        font-family: var(--gp-font);
        font-size: 11px;
        cursor: pointer;
      }
      .gp-pinned-prompt-chip span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .gp-pinned-prompt-chip:hover {
        background: var(--gp-bg-active);
      }
      .gp-batch-bar {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
        margin: 6px 8px 4px;
        padding: 6px 8px;
        border-radius: 10px;
        background: var(--gp-bg-active);
        font-size: 11.5px;
        color: var(--gp-fg);
      }
      .gp-batch-bar[hidden] { display: none; }
      .gp-batch-count { font-weight: 600; margin-right: auto; }
      .gp-batch-move-select,
      .gp-batch-export-select {
        max-width: 96px;
        height: 24px;
        border-radius: 6px;
        border: 1px solid color-mix(in srgb, var(--gp-fg-muted) 30%, transparent);
        background: transparent;
        color: var(--gp-fg);
        font-family: var(--gp-font);
        font-size: 11px;
      }
      .gp-batch-btn {
        height: 24px;
        padding: 0 7px;
        border-radius: 6px;
        border: none;
        background: var(--gp-bg-hover);
        color: var(--gp-fg);
        font-family: var(--gp-font);
        font-size: 11px;
        cursor: pointer;
      }
      .gp-batch-btn:hover { opacity: 0.85; }
    `;
    shadow.appendChild(style);
  }
  return root;
}

function getSyncWarningTitle(status: CloudSyncStatus): string | null {
  if (!status.enabled) return null;
  if (status.state === 'auth_expired') {
    return 'Google Drive session expired. Click to reconnect.';
  }
  if (status.state === 'error') {
    return status.lastError || 'Google Drive sync error';
  }
  return null;
}

function formatDriveStatusLabel(status: CloudSyncStatus): string {
  if (!status.available || status.state === 'unavailable') return 'Unavailable';
  if (status.state === 'syncing') return 'Syncing…';
  if (status.state === 'auth_expired') return 'Reconnect needed';
  if (status.state === 'error') return 'Error';
  return 'Synced';
}

export function buildPanelMarkup(state: RuntimeState, syncStatus: CloudSyncStatus, rows = prepareProjectRows(state)): string {
  const collapsed = state.uiPrefs.projectsCollapsed;
  const hasProjects = state.projects.length > 0;
  const sectionTitle = state.uiPrefs.sectionTitle?.trim() || 'Projects';
  const chevronSvg = renderUiIcon('chevronDown', 13);
  const warningTitle = getSyncWarningTitle(syncStatus);

  return `
    <div class="gp-panel">
      <!-- Header with Chevron and Section Options -->
      <div class="gp-header">
        <div class="gp-title ${collapsed ? 'collapsed' : ''}" data-gp-action="toggle-section" tabindex="0" role="button" aria-expanded="${String(!collapsed)}" title="${escapeAttr(sectionTitle)}">
          <span>${escapeHtml(sectionTitle)}</span>
          <span class="gp-chevron">${chevronSvg}</span>
        </div>
        <button class="gp-header-menu gp-create" type="button" data-gp-action="open-command-palette" aria-label="Command Palette (Ctrl+K)" title="Search & commands (Ctrl+K)">
          ${renderUiIcon('search', 16)}
        </button>
        ${hasProjects ? `
          <button class="gp-header-menu gp-create" type="button" data-gp-action="new-project" aria-label="New Project">
            ${renderUiIcon('plus', 18)}
          </button>
        ` : ''}
        <button class="gp-header-menu${warningTitle ? ' has-alert' : ''}" type="button" data-gp-action="section-menu" aria-label="${escapeAttr(sectionTitle)} options" aria-haspopup="menu" aria-expanded="false"${warningTitle ? ` title="${escapeAttr(warningTitle)}"` : ''}>
          ${renderUiIcon('moreVertical', 18)}
          <span class="gp-sync-dot${warningTitle ? ' visible' : ''}" aria-hidden="true"></span>
        </button>
      </div>

      <div class="gp-batch-bar" hidden>
        <span class="gp-batch-count">0 selected</span>
        <select class="gp-batch-move-select" aria-label="Move selected chats to folder"></select>
        <select class="gp-batch-export-select" aria-label="Export selected chats">
          <option value="">Export…</option>
          <option value="markdown">Markdown (.zip)</option>
          <option value="pdf">PDF (.pdf)</option>
        </select>
        <button type="button" class="gp-batch-btn" data-gp-batch-action="remove">Remove</button>
        <button type="button" class="gp-batch-btn" data-gp-batch-action="clear" aria-label="Clear selection">×</button>
      </div>

      <!-- Collapsible Container -->
      <div class="gp-list-container ${collapsed ? 'collapsed' : ''}" data-gp-list-container>
        <div class="gp-list-content">
          ${hasProjects ? '' : `
            <div class="gp-row gp-new" data-gp-action="new-project" role="button" tabindex="0">
              <span class="gp-icon">${renderUiIcon('plus', 20)}</span>
              <span class="gp-label">New Project</span>
            </div>
          `}
          ${rows.map(renderProjectRow).join('')}
        </div>
      </div>
    </div>
  `;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/`/g, '&#96;');
}

function getProjectAccentColor(project: Project): string {
  const color = project.color || '';
  if (/^#[0-9a-f]{3,8}$/i.test(color) && color.toLowerCase() !== '#1f1f1f') {
    return color;
  }
  return 'var(--gp-fg-muted)';
}

function ProjectNameInputWithIcon(): string {
  return `
    <div class="gp-namebox" data-gp-namebox>
      <span class="gp-icon-button" data-gp-current-icon aria-hidden="true"></span>
      <input class="gp-name-input" data-gp-name-input type="text" placeholder="Project name" aria-label="Project name" />
    </div>
  `;
}


function ensureOverlayLayer(shadow: ShadowRoot): HTMLElement {
  let layer = shadow.getElementById('gp-overlay-layer') as HTMLElement | null;
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'gp-overlay-layer';
    shadow.appendChild(layer);
  }
  if (!shadow.querySelector('style[data-gp="overlay"]')) {
    const style = document.createElement('style');
    style.dataset.gp = 'overlay';
    style.textContent = `
      ${SURFACE_THEME_CSS}
      ${PROJECT_ICON_STYLE_CSS}
      :host {
        all: initial;
        color-scheme: light;
        color: var(--gp-fg);
        --gp-font: var(--gp-font-sans);
        --gp-fg-muted: var(--gp-fg-secondary);
        --gp-muted: var(--gp-fg-tertiary);
        --gp-hover: var(--gp-bg-hover);
        --gp-hover-strong: var(--gp-bg-active);
        --gp-selected: var(--gp-surface-selected);
        --gp-chip-idle-opacity: .9;
        --gp-chip-hover-bg: var(--gp-surface-footer);
        --gp-selected-pillow-shadow: inset 0 1px 2px rgb(20 20 19 / .04);
        --gp-on-accent: var(--gp-accent-fg);
        --gp-name-inset: 4px;
      }
      :host(.dark), :host([data-gp-theme="dark"]) {
        --gp-chip-idle-opacity: .88;
        --gp-chip-hover-bg: #333330;
        --gp-selected-pillow-shadow: inset 0 1px 0 rgb(255 255 255 / .08);
      }

      .gp-modal-backdrop {
        position: fixed;
        inset: 0;
        background: var(--gp-backdrop);
        backdrop-filter: var(--gp-backdrop-blur);
        display: none;
      }
      .gp-pinned-prompts-section {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .gp-pinned-prompts-section[hidden] { display: none; }
      .gp-pinned-prompts-label {
        font-size: 12px;
        font-weight: 600;
        color: var(--gp-fg-muted);
      }
      .gp-pinned-prompts-grid {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .gp-pinned-choice {
        padding: 4px 10px;
        border-radius: 999px;
        border: 1px solid var(--gp-control-border);
        background: var(--gp-surface-sunken);
        color: var(--gp-fg);
        font-family: var(--gp-font);
        font-size: 12px;
        cursor: pointer;
        transition: background 0.12s ease, border-color 0.12s ease;
      }
      .gp-pinned-choice:hover {
        background: var(--gp-hover);
      }
      .gp-pinned-choice.selected {
        background: var(--gp-selected);
        border-color: var(--gp-fg-muted);
        font-weight: 600;
      }
      .gp-modal-backdrop {
        align-items: center;
        justify-content: center;
        pointer-events: auto;
      }
      .gp-modal {
        --gp-icon-columns: 10;
        --gp-action-width: 124px;
        --gp-action-height: var(--gp-project-action-height);
        --gp-panel-inset: 24px;
        background: var(--gp-surface);
        box-sizing: border-box;
        width: 600px;
        max-width: calc(100vw - 32px);
        max-height: calc(100dvh - 32px);
        box-shadow: var(--gp-shadow);
        border: .5px solid var(--gp-border);
        border-radius: var(--gp-radius-project-modal);
        corner-shape: var(--gp-corner-shape);
        display: flex;
        flex-direction: column;
        overflow: hidden;
        font: 14px/1.4 var(--gp-font);
        color: var(--gp-fg);
        position: relative;
      }
      .gp-modal-body {
        min-height: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        scrollbar-width: thin;
        padding: 20px var(--gp-panel-inset) 22px;
        display: flex;
        flex-direction: column;
        gap: 20px;
      }
      .gp-modal-body > * { flex-shrink: 0; }
      .gp-modal-header, .gp-modal-actions { flex-shrink: 0; }
      .gp-modal,
      .gp-modal * {
        box-sizing: border-box;
      }
      .gp-form-status { margin: 0; font: 13px/1.5 var(--gp-font); color: var(--gp-danger); }
      .gp-form-status:empty { display: none; }
      .gp-modal[aria-busy="true"] { cursor: progress; }
      .gp-modal-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        padding: 18px 18px 0 var(--gp-panel-inset);
        width: 100%;
        font-size: 19px;
        font-weight: 800;
        font-family: var(--gp-font);
        letter-spacing: 0.01em;
        color: var(--gp-fg);
      }
      .gp-modal-header [data-gp-modal-title] {
        ${PANEL_TITLE_TYPOGRAPHY}
        margin: 0;
        font-style: normal;
      }
      .gp-modal-close {
        border: none;
        background: transparent;
        font-size: 18px;
        cursor: pointer;
        color: var(--gp-muted);
        width: 32px;
        height: 32px;
        flex: 0 0 32px;
        border-radius: var(--gp-radius-circle);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        margin-right: 0;
        transition: background var(--gp-transition);
      }
      .gp-modal-close svg { width: 18px; height: 18px; }
      .gp-modal-close:hover { background: var(--gp-hover); }
      .gp-namebox {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        border: 1px solid var(--gp-control-border);
        border-radius: var(--gp-radius-control);
        corner-shape: var(--gp-corner-shape);
        padding: var(--gp-name-inset) 16px var(--gp-name-inset) var(--gp-name-inset);
        position: relative;
        background: var(--gp-surface-sunken);
        transition: background-color var(--gp-transition), border-color var(--gp-transition), box-shadow var(--gp-transition);
      }
      .gp-namebox:focus-within {
        background: var(--gp-input-focus-bg);
        border-color: var(--gp-input-focus-border);
        box-shadow: var(--gp-input-focus-shadow);
      }
      .gp-icon-button {
        width: 30px;
        height: 30px;
        border: none;
        border-radius: var(--gp-radius-circle);
        background: transparent;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: default;
        color: var(--gp-fg);
        flex: 0 0 30px;
        margin-left: 6px;
      }
      .gp-icon-button svg {
        width: 22px;
        height: 22px;
        stroke-width: 1.8;
      }
      .gp-name-input {
        flex: 1;
        min-width: 0;
        border: none;
        outline: none;
        background: transparent;
        font-size: 14px;
        color: var(--gp-fg);
        font-family: var(--gp-font);
      }
      .gp-name-input::placeholder { color: var(--gp-muted); }
      .gp-template-row {
        display: flex;
        flex-direction: column;
        gap: 12px;
        width: 100%;
      }
      .gp-template-grid {
        display: grid;
        grid-template-columns: repeat(var(--gp-icon-columns), minmax(0, 1fr));
        gap: 8px;
        width: 100%;
      }
      .gp-template-chip {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        min-width: 0;
        aspect-ratio: 1;
        min-height: 36px;
        padding: 0;
        border-radius: var(--gp-radius-chip);
        corner-shape: var(--gp-corner-shape);
        border: 0;
        cursor: pointer;
        color: var(--gp-fg);
        background: transparent;
        transition: background-color var(--gp-transition), box-shadow var(--gp-transition);
        flex: 0 0 auto;
      }
      .gp-template-chip:hover {
        background: var(--gp-chip-hover-bg);
      }
      .gp-template-chip:active { transform: translateY(0); }
      .gp-template-chip.selected {
        background: var(--gp-selected);
        color: var(--gp-fg);
        box-shadow: var(--gp-selected-pillow-shadow);
        border-radius: var(--gp-radius-chip);
        corner-shape: var(--gp-corner-shape);
      }
      .gp-template-chip svg {
        width: 24px;
        height: 24px;
        stroke-width: 1.8;
        opacity: var(--gp-chip-idle-opacity);
        transition: opacity var(--gp-transition), transform var(--gp-transition);
      }
      .gp-template-chip:hover svg {
        opacity: 1;
      }
      .gp-template-chip.selected svg {
        opacity: 1;
        transform: scale(1.06);
      }
      .gp-template-chip:focus-visible, .gp-color-dot:focus-visible, .gp-modal-close:focus-visible, .gp-tool-button:focus-visible, .gp-primary:focus-visible { outline: 2px solid var(--gp-focus); outline-offset: 2px; }

      .gp-color-row {
        display: grid;
        grid-template-columns: repeat(${COLOR_OPTIONS.length + 1}, minmax(0, 1fr));
        gap: 2px;
        width: min(302px, 100%);
      }
      .gp-color-dot {
        width: 100%;
        aspect-ratio: 1;
        border-radius: var(--gp-radius-circle);
        border: 0;
        background: transparent;
        cursor: pointer;
        padding: 0;
        position: relative;
        transition: background-color var(--gp-transition), box-shadow var(--gp-transition);
      }
      .gp-color-dot::before {
        content: '';
        position: absolute;
        inset: 6px;
        border-radius: var(--gp-radius-circle);
        background: var(--gp-choice-color);
        opacity: .88;
        transform: scale(.9);
        transition: opacity var(--gp-transition), transform var(--gp-transition), box-shadow var(--gp-transition);
      }
      .gp-color-dot:hover { background: var(--gp-chip-hover-bg); }
      .gp-color-dot:hover::before { opacity: 1; transform: scale(.98); }
      .gp-color-dot.selected {
        background: var(--gp-selected);
        box-shadow: var(--gp-selected-pillow-shadow);
      }
      .gp-color-dot.selected::before {
        opacity: 1;
        transform: scale(1);
        box-shadow: 0 1px 3px rgb(20 20 19 / .16);
      }
      .gp-color-adaptive { --gp-choice-color: var(--gp-fg); }
      .gp-color-multicolor {
        --gp-choice-color: conic-gradient(${MULTICOLOR_ICON_PALETTE.map((color, index) => {
          const step = 1 / MULTICOLOR_ICON_PALETTE.length;
          return `${color} ${index * step}turn ${(index + 1) * step}turn`;
        }).join(', ')});
      }

      .gp-modal-actions {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 8px;
        padding: var(--gp-project-footer-inset);
        border-top: 1px solid var(--gp-border);
        background: var(--gp-surface-footer);
      }
      .gp-primary,
      .gp-tool-button {
        min-width: 92px;
        height: var(--gp-action-height);
        border-radius: var(--gp-radius-control);
        corner-shape: var(--gp-corner-shape);
        font-family: var(--gp-font);
        letter-spacing: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        box-shadow: none;
        -webkit-font-smoothing: antialiased;
        -webkit-text-stroke: 0 transparent;
        text-shadow: none;
        paint-order: normal;
      }
      .gp-tool-button {
        padding: 0 12px;
        border: 1px solid var(--gp-border);
        background: transparent;
        color: var(--gp-fg-secondary);
        font-size: 14px;
        font-weight: 500;
        gap: 9px;
        transition: background var(--gp-transition), border-color var(--gp-transition), color var(--gp-transition);
      }
      .gp-tool-button:first-child {
        margin-left: 0;
      }
      .gp-tool-button:hover {
        background: var(--gp-hover);
        border-color: var(--gp-border);
        color: var(--gp-fg);
      }
      .gp-tool-button svg {
        width: 20px;
        height: 20px;
        fill: none;
        flex: 0 0 20px;
        display: block;
      }
      .gp-tool-button span {
        display: inline-block;
        line-height: 1;
        -webkit-text-stroke: 0 transparent;
        -webkit-text-fill-color: currentColor;
        text-shadow: none;
        paint-order: normal;
      }
      .gp-primary {
        background: var(--gp-accent);
        color: var(--gp-on-accent);
        border: 1px solid var(--gp-accent);
        padding: 0 22px;
        font-size: 14px;
        font-weight: 600;
        transition: background var(--gp-transition), border-color var(--gp-transition), transform var(--gp-transition);
        overflow: hidden;
      }
      .gp-primary:hover {
        background: var(--gp-accent);
        border-color: var(--gp-accent);
        opacity: .88;
        transform: none;
      }
      :host(.dark) .gp-primary:hover {
        background: var(--gp-accent);
        border-color: var(--gp-accent);
      }
      .gp-primary:disabled {
        background: var(--gp-hover);
        border-color: var(--gp-border);
        color: var(--gp-muted);
        cursor: not-allowed;
        box-shadow: none;
      }
      .gp-menu {
        position: fixed;
        min-width: 220px;
        background: var(--gp-surface);
        border-radius: var(--gp-radius-menu);
        corner-shape: var(--gp-corner-shape);
        box-shadow: var(--gp-shadow-menu);
        border: .5px solid var(--gp-border);
        padding: var(--gp-menu-inset);
        display: none;
        pointer-events: auto;
        font-family: var(--gp-font);
        color: var(--gp-fg);
        z-index: 2147483647;
      }
      .gp-menu:focus {
        outline: none;
      }
      .gp-menu-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 6px 12px; /* Tighter padding */
        border-radius: var(--gp-radius-menu-item);
        corner-shape: var(--gp-corner-shape);
        cursor: pointer;
        font-size: 14px;
        font-weight: 500;
        color: var(--gp-fg);
        line-height: 20px;
        transition: background var(--gp-transition), color var(--gp-transition);
      }
      .gp-menu-item:hover {
        background: var(--gp-hover);
        transform: none;
      }
      .gp-menu-item.danger { color: var(--gp-danger); }
      .gp-project-menu {
        width: max-content;
        min-width: 0;
        max-width: calc(100vw - 16px);
        box-sizing: border-box;
        padding: var(--gp-menu-inset);
        border-radius: var(--gp-radius-menu);
      }
      .gp-menu .gp-menu-item {
        width: 100%;
        min-height: var(--gp-menu-item-height);
        justify-content: flex-start;
        gap: 10px;
        padding: 0 12px;
        border: 0;
        background: transparent;
        box-sizing: border-box;
        font-family: inherit;
        text-align: left;
        font-size: 14px;
        font-weight: 500;
      }
      .gp-menu .gp-menu-item svg {
        flex: 0 0 18px;
      }
      .gp-menu .gp-menu-item:hover,
      .gp-menu .gp-menu-item:focus-visible {
        background: var(--gp-hover);
      }
      .gp-menu .gp-menu-item:focus-visible {
        outline: 2px solid var(--gp-focus);
        outline-offset: -2px;
      }
      .gp-menu .gp-menu-item:disabled {
        cursor: wait;
        opacity: 0.6;
      }
      .gp-menu .gp-menu-item.danger.confirming,
      .gp-menu .gp-menu-item.danger.confirming:hover,
      .gp-menu .gp-menu-item.danger.confirming:focus-visible {
        background: color-mix(in srgb, var(--gp-danger) 12%, transparent);
        box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--gp-danger) 55%, transparent);
        font-weight: 600;
      }
      .gp-menu-confirm-hint {
        font-size: 11.5px;
        line-height: 1.35;
        color: var(--gp-muted);
        padding: 4px 12px 2px;
        max-width: 196px;
      }
      .gp-menu-confirm-hint[hidden] {
        display: none;
      }
      .gp-section-menu {
        width: 264px;
        max-width: calc(100vw - 16px);
        max-height: calc(100vh - 16px);
        overflow-y: auto;
        overscroll-behavior: contain;
        box-sizing: border-box;
        padding: var(--gp-menu-inset);
        border-radius: var(--gp-radius-menu);
        corner-shape: var(--gp-corner-shape);
      }
      .gp-section-menu [hidden] { display: none; }
      .gp-section-menu-list {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .gp-section-menu .gp-menu-item {
        min-height: 36px;
        padding: 6px 12px;
        gap: 10px;
        border-radius: var(--gp-radius-menu-item);
        corner-shape: var(--gp-corner-shape);
      }
      .gp-section-menu .gp-menu-item svg {
        width: 18px;
        height: 18px;
        flex: 0 0 18px;
        display: block;
      }
      .gp-section-menu .gp-sync-row {
        min-height: 44px;
        padding: 7px 12px;
        align-items: center;
      }
      .gp-section-menu .gp-sync-header {
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 44px;
        padding: 7px 12px;
        box-sizing: border-box;
        border-radius: var(--gp-radius-menu-item);
        corner-shape: var(--gp-corner-shape);
      }
      .gp-section-menu .gp-sync-header svg {
        width: 18px;
        height: 18px;
        flex: 0 0 18px;
        display: block;
      }
      .gp-sync-copy {
        flex: 1 1 auto;
        display: flex;
        flex-direction: column;
        gap: 1px;
        min-width: 0;
      }
      .gp-sync-title {
        font-size: 14px;
        font-weight: 500;
        line-height: 18px;
        color: var(--gp-fg);
      }
      .gp-sync-meta {
        font-size: 12px;
        font-weight: 400;
        line-height: 15px;
        color: var(--gp-muted);
      }
      .gp-drive-status-dot {
        width: 7px;
        height: 7px;
        flex: 0 0 7px;
        margin-left: 10px;
        border-radius: var(--gp-radius-circle);
        background: #2f9e5b;
      }
      .gp-drive-status-dot.warn {
        background: #b5653f;
      }
      :host(.dark) .gp-drive-status-dot.warn,
      :host([data-gp-theme="dark"]) .gp-drive-status-dot.warn {
        background: #e0a28b;
      }
      .gp-menu-divider {
        height: 1px;
        background: var(--gp-border);
        margin: 4px 12px;
      }
      .gp-menu-toggle-label {
        flex: 1 1 auto;
        min-width: 0;
      }
      .gp-menu-switch {
        flex: 0 0 auto;
        width: 30px;
        height: 18px;
        padding: 2px;
        box-sizing: border-box;
        border-radius: var(--gp-radius-pill);
        background: color-mix(in srgb, var(--gp-fg) 22%, transparent);
        display: inline-flex;
        align-items: center;
        transition: background-color 180ms ease;
      }
      .gp-menu-switch.checked {
        background: var(--gp-accent);
      }
      .gp-menu-switch-knob {
        width: 14px;
        height: 14px;
        border-radius: var(--gp-radius-circle);
        background: #ffffff;
        box-shadow: 0 1px 2px rgb(0 0 0 / .22);
        transform: translateX(0);
        transition: transform 180ms var(--gp-motion-ease), background-color 180ms ease;
      }
      .gp-menu-switch.checked .gp-menu-switch-knob {
        background: var(--gp-accent-fg);
        transform: translateX(12px);
      }
      :host(:dir(rtl)) .gp-menu-switch.checked .gp-menu-switch-knob {
        transform: translateX(-12px);
      }
      .gp-sync-row-wrap {
        display: flex;
        align-items: center;
        gap: 2px;
      }
      .gp-sync-row-wrap .gp-sync-row,
      .gp-sync-row-wrap .gp-sync-header {
        flex: 1 1 auto;
        min-width: 0;
        width: auto;
      }
      .gp-sync-help-btn {
        width: 28px;
        height: 28px;
        flex: 0 0 28px;
        margin-right: 4px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border: 0;
        border-radius: var(--gp-radius-circle);
        background: transparent;
        color: var(--gp-muted);
        opacity: 0.72;
        cursor: pointer;
        padding: 0;
        transition: background-color 0.15s ease, color 0.15s ease, opacity 0.15s ease;
      }
      .gp-sync-help-btn svg {
        width: 16px;
        height: 16px;
        flex: 0 0 16px;
        display: block;
      }
      .gp-sync-help-btn:hover,
      .gp-sync-help-btn.active {
        background: var(--gp-hover);
        color: var(--gp-fg);
        opacity: 1;
      }
      .gp-sync-help-btn:focus-visible {
        outline: 2px solid var(--gp-focus);
        outline-offset: -2px;
        opacity: 1;
      }
      .gp-sync-help-collapse {
        display: grid;
        grid-template-rows: 0fr;
        opacity: 0;
        transition: grid-template-rows 180ms var(--gp-motion-ease), opacity 150ms var(--gp-motion-ease);
      }
      .gp-sync-help-collapse.open {
        grid-template-rows: 1fr;
        opacity: 1;
      }
      .gp-sync-help-inner {
        overflow: hidden;
      }
      .gp-sync-help-card {
        margin: 2px 0 4px;
        padding: 8px 12px;
        border-radius: var(--gp-radius-menu-item);
        corner-shape: var(--gp-corner-shape);
        background: var(--gp-surface-footer);
        color: var(--gp-muted);
        font-size: 12px;
        line-height: 1.45;
        white-space: normal;
      }

      /* Chat menu item with icons */
      .gp-chat-menu {
        width: max-content;
        min-width: 0;
        max-width: calc(100vw - 16px);
        box-sizing: border-box;
        padding: var(--gp-menu-inset);
        border-radius: var(--gp-radius-menu);
      }
      .gp-chat-menu .gp-menu-item {
        justify-content: flex-start;
        gap: 10px;
        min-height: var(--gp-menu-item-height);
        padding: 0 12px;
        font-size: 14px;
        font-weight: 500;
      }
      .gp-chat-menu .gp-menu-item svg {
        width: 18px;
        height: 18px;
        flex-shrink: 0;
      }
      .gp-chat-menu .gp-menu-item span {
        flex: 1 1 auto;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .gp-chat-menu .gp-submenu-arrow {
        flex: 0 0 16px;
        width: 16px;
        height: 16px;
      }

      /* Submenu trigger arrow */
      .gp-submenu-arrow {
        width: 16px;
        height: 16px;
        margin-left: auto;
        opacity: 0.6;
      }

      /* Submenu panel */
      .gp-submenu {
        position: fixed;
        width: max-content;
        min-width: 0;
        max-width: calc(100vw - 16px);
        max-height: calc(100vh - 16px);
        overflow-y: auto;
        overscroll-behavior: contain;
        box-sizing: border-box;
        background: var(--gp-surface);
        border-radius: var(--gp-radius-menu);
        corner-shape: var(--gp-corner-shape);
        box-shadow: var(--gp-shadow-menu);
        border: .5px solid var(--gp-border);
        padding: var(--gp-menu-inset);
        display: none;
        z-index: 2147483647;
        font-family: var(--gp-font);
      }
      .gp-submenu .gp-menu-item {
        justify-content: flex-start;
        gap: 10px;
        min-height: var(--gp-menu-item-height);
        padding: 0 12px;
        font-size: 14px;
      }
      .gp-submenu .gp-menu-item svg {
        width: 18px;
        height: 18px;
      }
      ${MOVE_PIN_CSS}
      @media (max-width: 560px) {
        .gp-modal { --gp-icon-columns: 8; }
      }
      @media (max-width: 440px) {
        .gp-modal { --gp-icon-columns: 6; }
        .gp-template-grid { gap: 4px; }
      }
      @media (max-width: 360px) { .gp-modal { --gp-icon-columns: 5; } }
      @media (prefers-reduced-motion: reduce) { .gp-modal *, .gp-menu *, .gp-submenu * { transition: none !important; } }
      .gp-toast {
        position: fixed;
        bottom: 24px;
        right: 24px;
        background: var(--gp-toast-bg);
        color: var(--gp-toast-fg);
        padding: 10px 16px;
        border-radius: var(--gp-radius-pill);
        font-size: 13px;
        font-weight: 500;
        display: none;
        align-items: center;
        gap: 10px;
        pointer-events: auto;
        border: .5px solid var(--gp-border);
        box-shadow: var(--gp-shadow-menu);
        font-family: var(--gp-font);
      }
      .gp-toast-action {
        border: 0;
        background: color-mix(in srgb, currentColor 16%, transparent);
        color: inherit;
        font: inherit;
        font-size: 12px;
        font-weight: 600;
        line-height: 1;
        padding: 5px 10px;
        margin: -3px -6px -3px 2px;
        border-radius: var(--gp-radius-pill);
        cursor: pointer;
        transition: background-color 140ms ease, transform 120ms var(--gp-motion-ease);
      }
      .gp-toast-action:hover {
        background: color-mix(in srgb, currentColor 26%, transparent);
      }
      .gp-toast-action:active {
        transform: scale(.96);
      }
      .gp-toast-action:focus-visible {
        outline: 2px solid currentColor;
        outline-offset: 2px;
      }
    `;
    shadow.appendChild(style);
  }
  return layer;
}

function createModal(layer: HTMLElement, signal: AbortSignal, onClose?: () => void) {
  const backdrop = document.createElement('div');
  backdrop.className = 'gp-modal-backdrop';
  backdrop.innerHTML = `
    <div class="gp-modal" data-gp-motion-surface role="dialog" tabindex="-1" aria-modal="true" aria-labelledby="gp-project-dialog-title">
      <div class="gp-modal-header">
        <h2 id="gp-project-dialog-title" data-gp-modal-title>Create Project</h2>
        <button class="gp-modal-close" data-gp-action="close" aria-label="Close">
          ${renderUiIcon('x', 18)}
        </button>
      </div>
      <div class="gp-modal-body">
      ${ProjectNameInputWithIcon()}
      <p class="gp-form-status" role="alert" data-gp-form-status></p>
      <div class="gp-template-row" data-gp-template-row role="group" aria-label="Project icon">
        <div class="gp-icon-toolbar">
          <div class="gp-color-row" role="group" aria-label="Project color">
            <button class="gp-color-dot gp-color-multicolor" type="button" data-gp-color="${MULTICOLOR}"
              title="Multicolor" aria-label="Multicolor" aria-pressed="false"></button>
            ${COLOR_OPTIONS.map(({ color, label }) => `
              <button class="gp-color-dot${color === ADAPTIVE_PROJECT_COLOR ? ' gp-color-adaptive' : ''}"
                type="button" data-gp-color="${color}" title="${label}" aria-label="${label}" aria-pressed="false"
                ${color === ADAPTIVE_PROJECT_COLOR ? '' : `style="--gp-choice-color:${color}"`}></button>
            `).join('')}
          </div>
          <div class="gp-icon-style-switcher" role="radiogroup" aria-label="Project icon style">
            ${PROJECT_ICON_STYLES.map((style) => `
              <label class="gp-icon-style-option">
                <input type="radio" name="gp-project-icon-style" value="${style}" ${style === DEFAULT_PROJECT_ICON_STYLE ? 'checked' : ''}>
                <span>${style[0].toUpperCase() + style.slice(1)}</span>
              </label>
            `).join('')}
            <span class="gp-icon-style-thumb" aria-hidden="true"></span>
          </div>
        </div>
        <div class="gp-template-grid">
          ${ICON_OPTIONS.map((icon) => `
            <button class="gp-template-chip" type="button" data-gp-template="${icon.id}" data-gp-template-label="${icon.label}"
              title="${icon.label}" aria-label="${icon.label}" aria-pressed="false"
              style="--gp-icon-palette-color:${getPaletteIconColor(icon.id)}">
            </button>
          `).join('')}
        </div>
      </div>
      <div class="gp-pinned-prompts-section" data-gp-pinned-prompts hidden></div>
      </div>
      <div class="gp-modal-actions">
        <button class="gp-tool-button" type="button" data-gp-action="cancel" data-gp-press>Cancel</button>
        <button class="gp-primary" data-gp-action="confirm" data-gp-press disabled>Done</button>
      </div>
    </div>
  `;
  layer.appendChild(backdrop);

  let saving = false;
  let returnFocus: (() => HTMLElement | null) | null = null;
  let confirmLabel = 'Done';
  const dialog = backdrop.querySelector<HTMLElement>('.gp-modal')!;
  const disabledBeforeSave = new Map<HTMLInputElement | HTMLButtonElement, boolean>();

  function open(
    config: { title: string; confirmLabel: string; name: string; showIcons: boolean },
    resolveFocus: () => HTMLElement | null
  ) {
    if (saving) return;
    returnFocus = resolveFocus;
    confirmLabel = config.confirmLabel;
    const title = backdrop.querySelector<HTMLElement>('[data-gp-modal-title]');
    const confirm = backdrop.querySelector<HTMLButtonElement>('[data-gp-action="confirm"]');
    const input = backdrop.querySelector<HTMLInputElement>('[data-gp-name-input]');
    const templateRow = backdrop.querySelector<HTMLElement>('[data-gp-template-row]');
    if (title) title.textContent = config.title;
    if (confirm) confirm.textContent = config.confirmLabel;
    if (input) input.value = config.name;
    if (templateRow) templateRow.style.display = config.showIcons ? 'flex' : 'none';
    setError('');
    showSurface(backdrop, 'modal', 'flex');
  }

  function close() {
    if (saving || backdrop.dataset.gpMotionState !== 'open') return;
    hideSurface(backdrop);
    onClose?.();
    const target = returnFocus?.();
    if (target?.isConnected) target.focus({ preventScroll: true });
  }

  function setError(message: string) {
    backdrop.querySelector<HTMLElement>('[data-gp-form-status]')!.textContent = message;
  }

  function setSaving(next: boolean) {
    if (saving === next) return;
    saving = next;
    const confirm = backdrop.querySelector<HTMLButtonElement>('[data-gp-action="confirm"]')!;
    dialog.setAttribute('aria-busy', String(saving));
    if (saving) {
      backdrop.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button').forEach((control) => {
        disabledBeforeSave.set(control, control.disabled);
        control.disabled = true;
      });
      confirm.textContent = 'Saving…';
      dialog.focus({ preventScroll: true });
    } else {
      disabledBeforeSave.forEach((disabled, control) => { control.disabled = disabled; });
      disabledBeforeSave.clear();
      confirm.textContent = confirmLabel;
    }
  }

  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });
  backdrop.querySelector('[data-gp-action="close"]')?.addEventListener('click', close);

  document.addEventListener('keydown', (event) => {
    if (backdrop.dataset.gpMotionState !== 'open') return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    } else if (event.key === 'Tab') {
      const controls = Array.from(backdrop.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)'))
        .filter((control) => control.getBoundingClientRect().height > 0);
      const active = event.composedPath()[0] as HTMLElement;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!first) {
        event.preventDefault();
        dialog.focus();
      } else if (event.shiftKey && (active === first || !controls.includes(active))) {
        event.preventDefault(); last?.focus();
      } else if (!event.shiftKey && (active === last || !controls.includes(active))) {
        event.preventDefault(); first.focus();
      }
    } else if (event.key === 'Enter' && !event.isComposing && !saving
      && event.composedPath()[0] === backdrop.querySelector('[data-gp-name-input]')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      backdrop.querySelector<HTMLButtonElement>('[data-gp-action="confirm"]')?.click();
    }
  }, { capture: true, signal });

  return { element: backdrop, open, close, setError, setSaving, isSaving: () => saving, isOpen: () => backdrop.dataset.gpMotionState === 'open' };

}

function createProjectMenu(layer: HTMLElement, signal: AbortSignal) {
  const menu = document.createElement('div');
  menu.className = 'gp-menu gp-project-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Project actions');
  menu.tabIndex = -1;
  layer.appendChild(menu);

  type ProjectMenuCallbacks = {
    openedByKeyboard?: boolean;
    onTogglePin: () => Promise<void>;
    onPinError: (error: unknown) => void;
    onEdit: () => void;
    onExportMarkdown?: () => void;
    onExportPdf?: () => void;
    onDelete: () => void;
    onReturnFocus: () => void;
  };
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
    if (deleteSpan) deleteSpan.textContent = 'Delete';
    const hint = menu.querySelector<HTMLElement>('[data-gp-menu-confirm-hint]');
    if (hint) hint.hidden = true;
  }

  function open(anchor: HTMLButtonElement, project: Project, nextCallbacks: ProjectMenuCallbacks) {
    resetDeleteConfirm();
    callbacks = nextCallbacks;
    opener = anchor;
    const anchorRect = anchor.getBoundingClientRect();
    menu.innerHTML = `
      <button type="button" role="menuitem" class="gp-menu-item" data-gp-menu="pin">${renderProjectActionIcon(project.isPinned ? 'unpin' : 'pin')}<span>${project.isPinned ? 'Unpin' : 'Pin'}</span></button>
      <button type="button" role="menuitem" class="gp-menu-item" data-gp-menu="edit">${renderProjectActionIcon('edit')}<span>Edit</span></button>
      <div class="gp-menu-divider" role="separator"></div>
      <button type="button" role="menuitem" class="gp-menu-item" data-gp-menu="export-md">${renderUiIcon('fileDown', 18)}<span>Export folder (.zip)</span></button>
      <button type="button" role="menuitem" class="gp-menu-item" data-gp-menu="export-pdf">${renderUiIcon('download', 18)}<span>Export folder (.pdf)</span></button>
      <div class="gp-menu-divider" role="separator"></div>
      <button type="button" role="menuitem" class="gp-menu-item danger" data-gp-menu="delete">${renderProjectActionIcon('delete')}<span>Delete</span></button>
      <div class="gp-menu-confirm-hint" data-gp-menu-confirm-hint hidden>Chats stay in Gemini</div>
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
        if (label) label.textContent = 'Confirm Delete';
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
    else if (action === 'export-md') callbacks.onExportMarkdown?.();
    else if (action === 'export-pdf') callbacks.onExportPdf?.();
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

export function getSectionMenuBounds(anchor: Pick<DOMRect, 'top' | 'bottom'>, height: number, viewportHeight: number) {
  const margin = 8;
  const gap = 6;
  const bottom = viewportHeight - margin;
  const below = anchor.bottom + gap;
  const preferred = below + height <= bottom ? below : anchor.top - gap - height;
  const top = Math.max(margin, Math.min(preferred, bottom - height));
  return { top, maxHeight: bottom - top };
}

function createSectionMenu(layer: HTMLElement, signal: AbortSignal) {
  const menu = document.createElement('div');
  menu.className = 'gp-menu gp-section-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Projects options');
  menu.tabIndex = -1;
  layer.appendChild(menu);

  type SectionMenuCallbacks = {
    openedByKeyboard?: boolean;
    onReturnFocus: () => void;
    onSyncNow: () => Promise<void>;
    onConnectGoogleDrive: () => Promise<void>;
    onDisconnectGoogleDrive: () => Promise<void>;
    onSyncError: (error: unknown) => void;
    onRenameSection: () => void;
    onExportMarkdown: () => void;
    onExportPdf: () => void;
    onOpenShortcuts: () => void;
    onBackup: () => void;
    onRestore: () => void;
    getIconMotionEnabled: () => boolean;
    onToggleIconMotion: (enabled: boolean) => void;
    getResponseFoldingEnabled: () => boolean;
    onToggleResponseFolding: (enabled: boolean) => void;
  };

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
      ? 'Syncing via a hidden app-only Drive folder. Connect on other devices too — syncs automatically every ~15s, or anytime with Sync now.'
      : 'Sync across browsers (Chrome, Aside, Edge, Brave) via a hidden app-only Drive folder. Never accesses your Drive files. Off by default.';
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
          <button type="button" class="gp-sync-help-btn" data-gp-section-action="toggle-sync-help" aria-label="About Google Drive sync" aria-expanded="false">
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
          <span>Disconnect</span>
        </button>
        <div class="gp-menu-divider" role="separator"></div>
        <button type="button" role="menuitem" class="gp-menu-item" data-gp-section-action="rename-section">
          ${renderUiIcon('pencil', 18)}
          <span>Rename section</span>
        </button>
        <button type="button" role="menuitem" class="gp-menu-item" data-gp-section-action="export-markdown">
          ${renderUiIcon('fileDown', 18)}
          <span>Export chat (.md / .zip)</span>
        </button>
        <button type="button" role="menuitem" class="gp-menu-item" data-gp-section-action="export-pdf">
          ${renderUiIcon('download', 18)}
          <span>Export chat (.pdf)</span>
        </button>
        <button type="button" role="menuitem" class="gp-menu-item" data-gp-section-action="shortcuts">
          ${renderUiIcon('helpCircle', 18)}
          <span>Keyboard shortcuts</span>
        </button>
        <button type="button" role="menuitem" class="gp-menu-item" data-gp-section-action="backup">
          ${renderUiIcon('download', 18)}
          <span>Backup</span>
        </button>
        <button type="button" role="menuitem" class="gp-menu-item" data-gp-section-action="restore">
          ${renderUiIcon('rotateCcw', 18)}
          <span>Restore</span>
        </button>
        <div class="gp-menu-divider" role="separator"></div>
        <button type="button" role="menuitemcheckbox" aria-checked="${iconMotionEnabled ? 'true' : 'false'}" class="gp-menu-item" data-gp-section-action="toggle-icon-motion">
          ${renderUiIcon('sparkles', 18)}
          <span class="gp-menu-toggle-label">Icon motion</span>
          <span class="gp-menu-switch${iconMotionEnabled ? ' checked' : ''}" aria-hidden="true">
            <span class="gp-menu-switch-knob"></span>
          </span>
        </button>
        <button type="button" role="menuitemcheckbox" aria-checked="${responseFoldingEnabled ? 'true' : 'false'}" class="gp-menu-item" data-gp-section-action="toggle-response-folding">
          ${renderUiIcon('chevronUp', 18)}
          <span class="gp-menu-toggle-label">Response folding</span>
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
    let label = status.enabled ? formatDriveStatusLabel(status) : status.available ? 'Connect' : 'Unavailable';
    if (connectingDrive) label = status.enabled ? 'Reconnecting…' : 'Connecting…';
    if (meta.textContent !== label) meta.textContent = label;
    const help = menu.querySelector<HTMLElement>('.gp-sync-help-card')!;
    if (help.textContent !== getSyncHelpText()) help.textContent = getSyncHelpText();

    const action = menu.querySelector<HTMLButtonElement>('.gp-drive-action')!;
    action.hidden = !status.enabled;
    action.disabled = disabled;
    action.dataset.gpSectionAction = expired ? 'reconnect-drive' : 'sync-now';
    const text = action.querySelector('span')!;
    const actionLabel = expired
      ? (connectingDrive ? 'Reconnecting…' : 'Reconnect')
      : (status.state === 'syncing' ? 'Syncing…' : 'Sync now');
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

    if (action === 'rename-section') {
      const cb = callbacks.onRenameSection;
      close(false);
      cb();
      return;
    }

    if (action === 'export-markdown') {
      const cb = callbacks.onExportMarkdown;
      close(true);
      cb();
      return;
    }

    if (action === 'export-pdf') {
      const cb = callbacks.onExportPdf;
      close(true);
      cb();
      return;
    }

    if (action === 'shortcuts') {
      const cb = callbacks.onOpenShortcuts;
      close(true);
      cb();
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

  return { open, update, close, isOpen, syncIconMotion, syncResponseFolding };
}

// 聊天项右键菜单 (Chat row context menu)
function createChatMenu(layer: HTMLElement, getProjects: () => Project[], signal: AbortSignal) {
  const menu = document.createElement('div');
  menu.className = 'gp-menu gp-chat-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('data-gp-motion-fixed-children', '');
  menu.tabIndex = -1;
  layer.appendChild(menu);

  let callbacks: {
    hasNativeActions?: boolean;
    openedByKeyboard?: boolean;
    onRemove: () => void;
    onMoveToProject: (projectId: string) => void;
    onExportChat?: (format: 'markdown' | 'pdf') => void;
    onNativeAction: (action: NativeChatAction) => Promise<void>;
  } | null = null;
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
    nextCallbacks: {
      hasNativeActions?: boolean;
      openedByKeyboard?: boolean;
      onRemove: () => void;
      onMoveToProject: (projectId: string) => void;
      onExportChat?: (format: 'markdown' | 'pdf') => void;
      onNativeAction: (action: NativeChatAction) => Promise<void>;
    }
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
        <span>Share</span>
      </button>
      <button type="button" role="menuitem" class="gp-menu-item" data-gp-chat-action="native-rename">
        ${renderUiIcon('pencil', 18)}
        <span>Rename</span>
      </button>
      <button type="button" role="menuitem" class="gp-menu-item danger" data-gp-chat-action="native-delete">
        ${renderUiIcon('trash', 18)}
        <span>Delete</span>
      </button>
    ` : '';

    menu.innerHTML = `
      <button type="button" role="menuitem" class="gp-menu-item" data-gp-chat-action="remove">
        ${renderUiIcon('logOut', 18)}
        <span>Remove from ${escapeHtml(projectName)}</span>
      </button>
      ${otherProjects.length > 0 ? `
        <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded="false" class="gp-menu-item gp-submenu-trigger" data-gp-chat-action="move-trigger">
          ${renderUiIcon('folderPlus', 18)}
          <span>Move to Project</span>
          ${renderUiIcon('chevronRight', 16, 'gp-submenu-arrow')}
        </button>
        <div class="gp-submenu" role="menu" aria-label="Move to Project">
          ${otherProjects.map(p => `
            <button type="button" role="menuitem" class="gp-menu-item" data-gp-chat-action="move" data-gp-target-project="${escapeAttr(p.id)}">
              ${renderIconSvg(p.icon, p.iconStyle, p.color)}
              <span>${escapeHtml(p.name)}</span>
              ${renderProjectPin(p)}
            </button>
          `).join('')}
        </div>
      ` : ''}
      <div class="gp-menu-divider" role="separator"></div>
      <button type="button" role="menuitem" class="gp-menu-item" data-gp-chat-action="export-markdown">
        ${renderUiIcon('fileDown', 18)}
        <span>Export chat (.md / .zip)</span>
      </button>
      <button type="button" role="menuitem" class="gp-menu-item" data-gp-chat-action="export-pdf">
        ${renderUiIcon('download', 18)}
        <span>Export chat (.pdf)</span>
      </button>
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
        const panelHost = document.getElementById('gemini-projects-host')?.shadowRoot;
        const fallback =
          (prevProjectId
            ? panelHost?.querySelector<HTMLElement>(`.gp-project[data-gp-project-id="${CSS.escape(prevProjectId)}"] .gp-project-row`)
            : null) ??
          panelHost?.querySelector<HTMLElement>('[data-gp-action="toggle-section"]');
        fallback?.focus({ preventScroll: true });
      }
    }
  }

  function reconcile(state: RuntimeState, panelRoot: HTMLElement) {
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
          ? panelRoot.querySelector<HTMLElement>(`.gp-project[data-gp-project-id="${CSS.escape(prevProjectId)}"] .gp-project-row`)
          : null) ??
        panelRoot.querySelector<HTMLElement>('[data-gp-action="toggle-section"]');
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
    } else if (action === 'export-markdown' || action === 'export-pdf') {
      const format = action === 'export-pdf' ? 'pdf' : 'markdown';
      const activeCallbacks = callbacks;
      close(true);
      activeCallbacks.onExportChat?.(format);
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
    if (event.target.contains(opener) || event.target.contains(document.getElementById('gemini-projects-host'))) {
      close();
    }
  }, { signal, capture: true });
  window.addEventListener('resize', () => close(), { signal });

  return { open, close, reconcile, isOpen: () => menu.dataset.gpMotionState === 'open' };
}

function createToast(layer: HTMLElement) {
  const toast = document.createElement('div');
  toast.className = 'gp-toast';
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');
  toast.setAttribute('aria-atomic', 'true');
  layer.appendChild(toast);
  let timeoutId: number | null = null;
  let currentDuration = 2200;
  let pointerHovering = false;
  let focusInside = false;

  function clearTimer() {
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
      timeoutId = null;
    }
  }

  function scheduleHide(delayMs = currentDuration) {
    clearTimer();
    if (pointerHovering || focusInside) return;
    timeoutId = window.setTimeout(() => {
      timeoutId = null;
      hideSurface(toast);
    }, delayMs);
  }

  toast.addEventListener('mouseenter', () => {
    pointerHovering = true;
    clearTimer();
  });
  toast.addEventListener('mouseleave', () => {
    pointerHovering = false;
    if (toast.dataset.gpMotionState === 'open') scheduleHide(1400);
  });
  toast.addEventListener('focusin', () => {
    focusInside = true;
    clearTimer();
  });
  toast.addEventListener('focusout', () => {
    focusInside = false;
    if (toast.dataset.gpMotionState === 'open') scheduleHide(1400);
  });

  function show(message: string, action?: ToastAction) {
    const wasOpen = toast.dataset.gpMotionState === 'open';
    toast.replaceChildren();
    const copy = document.createElement('span');
    copy.textContent = message;
    toast.appendChild(copy);

    if (action) {
      let invoked = false;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'gp-toast-action';
      button.textContent = action.label;
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        if (invoked) return;
        invoked = true;
        hide();
        action.onAction();
      });
      toast.appendChild(button);
    }

    currentDuration = action ? 4500 : 2200;
    const reviewCard = document.getElementById('gp-review-prompt-host')?.shadowRoot?.querySelector<HTMLElement>('.gp-review-card');
    const reviewRect = reviewCard?.dataset.open === 'true' ? reviewCard.getBoundingClientRect() : null;
    if (reviewRect && reviewRect.height > 0) {
      const offset = Math.min(Math.ceil(reviewRect.height + 32), Math.max(24, window.innerHeight - 64));
      toast.style.bottom = `${offset}px`;
    } else {
      toast.style.bottom = '';
    }
    showSurface(toast, 'toast', 'inline-flex');
    if (wasOpen && shouldAnimateMotion()) {
      toast.animate(
        [{ transform: 'scale(1)' }, { transform: 'scale(1.028)' }, { transform: 'scale(1)' }],
        { duration: 180, easing: MOTION_EASE }
      );
    }
    scheduleHide(currentDuration);
  }

  function hide() {
    clearTimer();
    pointerHovering = false;
    focusInside = false;
    hideSurface(toast);
  }

  return { show, hide, isOpen: () => toast.dataset.gpMotionState === 'open' };
}

function navigateToProjectChat(conversationId: string, fallbackHref: string) {
  const before = window.location.href;
  const targetUrl = new URL(fallbackHref, window.location.origin).href;
  if (before === targetUrl) {
    return;
  }

  const nativeLink = findNativeChatLink(conversationId);
  if (nativeLink) {
    nativeLink.click();
    window.setTimeout(() => {
      if (window.location.href === before) {
        window.location.assign(targetUrl);
      }
    }, 200);
    return;
  }

  window.location.assign(targetUrl);
}

function findNativeChatLink(conversationId: string): HTMLAnchorElement | null {
  const nativeLinks = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/app/"]'));
  return nativeLinks.find((link) => {
    if (!link.href.includes(`/app/${conversationId}`)) return false;
    if (!link.closest('nav, aside, [role="navigation"], [role="complementary"]')) return false;
    return true;
  }) || null;
}

function attachThemeObserver(panelRoot: HTMLElement, overlayLayer: HTMLElement): () => void {
  const getHost = (el: HTMLElement) => (el.getRootNode() as ShadowRoot).host as HTMLElement;
  const panelHost = getHost(panelRoot);
  const overlayHost = getHost(overlayLayer);

  return observeGeminiTheme((theme) => {
    const isDark = theme === 'dark';
    if (panelHost) {
      panelHost.classList.toggle('dark', isDark);
      panelHost.dataset.gpTheme = theme;
    }
    if (overlayHost) {
      overlayHost.classList.toggle('dark', isDark);
      overlayHost.dataset.gpTheme = theme;
    }
  });
}
