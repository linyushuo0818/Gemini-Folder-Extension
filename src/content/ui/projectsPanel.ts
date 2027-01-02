import { exportAllData, triggerImport } from '../../shared/backup';
import { t } from '../../shared/i18n';
import { CloudSyncStatus, createDefaultSyncStatus } from '../../shared/sync';
import type {
  AccountUiState,
  LegacyDriveAction,
  Project,
  ProjectReorderIntent,
  ProjectReorderPosition,
  RuntimeState
} from '../../shared/types';
import { findSidebarNativeChatLink, navigateToNativeConversation } from '../dom/chatDom';
import {
  clearActiveDraggedChat,
  clearActiveDraggedProject,
  getActiveDraggedChat,
  getActiveDraggedProject,
  setActiveDraggedChat,
  setActiveDraggedProject
} from '../dom/dragState';
import type { NativeChatAction } from '../dom/nativeChatActions';
import { installMotionStyles, isKeyboardInput } from './motion';
import { createChatMenu } from './panel/chatMenu';
import {
  computeNewChatTooltipPosition,
  computePendingNewChatPillPosition,
  createNewChatTooltip,
  createPendingNewChatPill,
  NEW_CHAT_ACTION_SELECTOR
} from './panel/floatingWidgets';
import { createLegacyDriveModal } from './panel/legacyDriveModal';
import { ensureOverlayLayer } from './panel/overlayStyles';
import { ensurePanelRoot } from './panel/panelStyles';
import {
  buildPanelMarkup,
  createProjectListView,
  prepareProjectRows,
  updateProjectChatUnreads
} from './panel/projectListView';
import { createProjectMenu } from './panel/projectMenu';
import { createProjectModal, type ProjectModalCreateOptions } from './panel/projectModal';
import { createSectionMenu, getSectionMenuBounds, getSyncWarningTitle } from './panel/sectionMenu';
import { createToast, type ToastAction } from './panel/toast';
import { bindProjectIconMotion } from './projectIconMotion';
import { canApplyProjectReorder } from './projectList';
import { getOpenReviewPromptCardHeight } from './reviewPromptCard';
import { observeGeminiTheme } from './theme';

export type { ToastAction } from './panel/toast';
export {
  buildPanelMarkup,
  computeNewChatTooltipPosition,
  computePendingNewChatPillPosition,
  findSidebarNativeChatLink as findNativeChatLink,
  getSectionMenuBounds,
  prepareProjectRows,
  updateProjectChatUnreads
};

export interface ProjectsPanelProjectActions {
  onSaveProject: (project: Project, editing: boolean) => Promise<void>;
  onToggleProjectPin: (projectId: string, isPinned: boolean) => Promise<void>;
  onToggleProjectExpand: (projectId: string) => void;
  onDeleteProject: (projectId: string) => void;
  onReorderProject?: (intent: ProjectReorderIntent) => Promise<void>;
  onNewChatInProject?: (projectId: string) => void;
  onCancelPendingNewChat?: () => void;
}

export interface ProjectsPanelChatActions {
  onRemoveChatFromProject: (conversationId: string) => Promise<void>;
  onMoveChatToProject: (conversationId: string, projectId: string) => Promise<void>;
  onUndoMoveChat: (
    conversationId: string,
    expectedCurrentProjectId: string | null,
    restoreProjectId: string | null
  ) => Promise<void>;
  canRunNativeChatAction: (conversationId: string) => boolean;
  onNativeChatAction: (conversationId: string, action: NativeChatAction) => Promise<boolean>;
  onOpenChat?: (conversationId: string, fallbackHref: string) => void;
}

export interface ConnectGoogleDriveResult extends CloudSyncStatus {
  needsLegacyDriveChoice?: boolean;
  connectAttemptId?: string;
  accountEmail?: string;
}

export interface LegacyDriveChoiceResponse {
  ok: boolean;
  status: CloudSyncStatus;
  error?: string;
  needsLegacyDriveChoice?: boolean;
  connectAttemptId?: string;
  staleAttempt?: boolean;
}

export interface ProjectsPanelSyncActions {
  getSyncStatus: () => CloudSyncStatus;
  onSyncNow: () => Promise<CloudSyncStatus>;
  onConnectGoogleDrive: () => Promise<ConnectGoogleDriveResult>;
  onResolveLegacyDriveChoice?: (
    email: string,
    action: LegacyDriveAction,
    attemptId: string
  ) => Promise<LegacyDriveChoiceResponse>;
  onDisconnectGoogleDrive: () => Promise<CloudSyncStatus>;
  onBackup?: () => Promise<void>;
  onRestore?: (onComplete: (result: { success: boolean; message: string }) => void) => void;
}

export interface ProjectsPanelAccountActions {
  getAccountState?: () => AccountUiState;
  onRetryAccount?: () => void;
  onReloadPage?: () => void;
}

export interface ProjectsPanelPreferenceActions {
  onToggleCollapse: (collapsed: boolean) => void;
  onToggleIconMotion: (enabled: boolean) => void;
  getResponseFoldingEnabled: () => boolean;
  onToggleResponseFolding: (enabled: boolean) => void;
}

export interface SharedOverlayWidgets {
  pendingNewChat: ReturnType<typeof createPendingNewChatPill>;
  toast: ReturnType<typeof createToast>;
}

export interface GroupedProjectsPanelOptions {
  shadow: ShadowRoot;
  overlayShadow: ShadowRoot;
  projectActions: ProjectsPanelProjectActions;
  chatActions: ProjectsPanelChatActions;
  syncActions: ProjectsPanelSyncActions;
  preferenceActions: ProjectsPanelPreferenceActions;
  accountActions?: ProjectsPanelAccountActions;
  getToastBottomObstacleHeight?: () => number;
  sharedOverlayWidgets?: SharedOverlayWidgets;
}

export interface LegacyProjectsPanelOptions
  extends ProjectsPanelProjectActions,
    ProjectsPanelChatActions,
    ProjectsPanelSyncActions,
    ProjectsPanelPreferenceActions {
  shadow: ShadowRoot;
  overlayShadow: ShadowRoot;
  getToastBottomObstacleHeight?: () => number;
}

export type ProjectsPanelOptions = GroupedProjectsPanelOptions | LegacyProjectsPanelOptions;

function resolvePanelDelegates(options: ProjectsPanelOptions): GroupedProjectsPanelOptions {
  if ('projectActions' in options) {
    return options;
  }
  return {
    shadow: options.shadow,
    overlayShadow: options.overlayShadow,
    getToastBottomObstacleHeight: options.getToastBottomObstacleHeight,
    projectActions: {
      onSaveProject: options.onSaveProject,
      onToggleProjectPin: options.onToggleProjectPin,
      onToggleProjectExpand: options.onToggleProjectExpand,
      onDeleteProject: options.onDeleteProject,
      onReorderProject: options.onReorderProject,
      onNewChatInProject: options.onNewChatInProject,
      onCancelPendingNewChat: options.onCancelPendingNewChat
    },
    chatActions: {
      onRemoveChatFromProject: options.onRemoveChatFromProject,
      onMoveChatToProject: options.onMoveChatToProject,
      onUndoMoveChat: options.onUndoMoveChat,
      canRunNativeChatAction: options.canRunNativeChatAction,
      onNativeChatAction: options.onNativeChatAction,
      onOpenChat: options.onOpenChat
    },
    syncActions: {
      getSyncStatus: options.getSyncStatus,
      onSyncNow: options.onSyncNow,
      onConnectGoogleDrive: options.onConnectGoogleDrive,
      onDisconnectGoogleDrive: options.onDisconnectGoogleDrive
    },
    preferenceActions: {
      onToggleCollapse: options.onToggleCollapse,
      onToggleIconMotion: options.onToggleIconMotion,
      getResponseFoldingEnabled: options.getResponseFoldingEnabled,
      onToggleResponseFolding: options.onToggleResponseFolding
    }
  };
}

const DRAG_EXPAND_DELAY_MS = 450;
export const PROJECT_DRAG_MIME = 'application/x-gemini-project-id';
const PROJECT_ROW_CONTROL_SELECTOR = 'button, [data-gp-action="new-chat-in-project"], [data-gp-action="project-menu"]';

function getProjectDropPlacement(projectEl: HTMLElement, clientY: number): ProjectReorderPosition {
  const rowEl = projectEl.querySelector<HTMLElement>('.gp-project-row') ?? projectEl;
  const rect = rowEl.getBoundingClientRect();
  return clientY < rect.top + rect.height / 2 ? 'before' : 'after';
}

export function createProjectsPanel(rawOptions: ProjectsPanelOptions) {
  const {
    shadow,
    overlayShadow,
    projectActions,
    chatActions,
    syncActions,
    preferenceActions,
    accountActions,
    getToastBottomObstacleHeight,
    sharedOverlayWidgets
  } = resolvePanelDelegates(rawOptions);

  const lifecycleController = new AbortController();
  const panelRoot = ensurePanelRoot(shadow);
  installMotionStyles(panelRoot);
  const overlayLayer = ensureOverlayLayer(overlayShadow);
  // 共享覆盖层模式下，侧栏专属浮层挂载在独立分组内，便于侧栏收起销毁面板时保留跨侧栏悬浮胶囊与 Toast。
  const panelOverlayLayer = sharedOverlayWidgets
    ? (() => {
        const container = document.createElement('div');
        container.dataset.gpPanelOverlays = '1';
        overlayLayer.appendChild(container);
        return container;
      })()
    : overlayLayer;

  let currentState: RuntimeState | null = null;
  let currentSyncStatus: CloudSyncStatus = syncActions.getSyncStatus?.() ?? createDefaultSyncStatus();
  let currentAccountState: AccountUiState | undefined = accountActions?.getAccountState?.();
  let accountGeneration = 0;
  let dragExpandTimer: number | null = null;
  let dragExpandProjectId: string | null = null;
  let activeProjectDrop: { projectId: string; placement: ProjectReorderPosition } | null = null;
  let suppressNextProjectDrag = false;

  const isAccountConfirmed = () => !currentAccountState || currentAccountState.status === 'resolved';

  const isIconMotionEnabled = () => currentState?.uiPrefs.iconMotionEnabled !== false;
  const isResponseFoldingEnabled = () => preferenceActions.getResponseFoldingEnabled();

  const newChatTooltip = createNewChatTooltip(panelRoot, panelOverlayLayer, lifecycleController.signal);
  const pendingNewChat = sharedOverlayWidgets?.pendingNewChat
    ?? createPendingNewChatPill(overlayLayer, projectActions.onCancelPendingNewChat);
  const listView = createProjectListView({
    shadow,
    panelRoot,
    onBeforeRestoreFocus: () => newChatTooltip.reconcile(),
    onProjectElementInvalidated: (projectIds) => {
      const draggedProject = getActiveDraggedProject();
      if (draggedProject && projectIds.has(draggedProject.projectId)) {
        clearDragFeedback();
        clearActiveDraggedProject();
        return;
      }
      if (activeProjectDrop && projectIds.has(activeProjectDrop.projectId)) {
        clearProjectDropIndicator();
      }
    }
  });
  const toast = sharedOverlayWidgets?.toast ?? createToast(overlayLayer, {
    getBottomObstacleHeight: getToastBottomObstacleHeight ?? (() => getOpenReviewPromptCardHeight())
  });

  function showToast(message: string, action?: ToastAction) {
    if (!lifecycleController.signal.aborted) toast.show(message, action);
  }

  function showMoveError(error: unknown) {
    console.warn('[Gemini Projects] Could not move chat', error);
    showToast('Could not move chat. Please try again.');
  }

  const modal = createProjectModal(panelOverlayLayer, lifecycleController.signal, {
    isIconMotionEnabled,
    onBeforeOpen: () => newChatTooltip.hide(),
    resolveReturnFocus: (editingId) => {
      const project = Array.from(panelRoot.querySelectorAll<HTMLElement>('.gp-project'))
        .find((row) => row.dataset.gpProjectId === editingId);
      const target = project?.querySelector<HTMLElement>('[data-gp-action="project-menu"]')
        || panelRoot.querySelector<HTMLElement>('[data-gp-action="new-project"]');
      return (target?.closest('[inert]')
        ? panelRoot.querySelector<HTMLElement>('[data-gp-action="toggle-section"]')
        : target) ?? null;
    },
    onSaveProject: (projectData, editing) => projectActions.onSaveProject(projectData, editing),
    onSaved: async (projectData, editing, assignChatId) => {
      if (assignChatId) {
        const previousProjectId = currentState?.chatIndex.get(assignChatId)?.projectId ?? null;
        try {
          await chatActions.onMoveChatToProject(assignChatId, projectData.id);
          showToast(`Created "${projectData.name}" & moved chat`, {
            label: t('actionUndo', 'Undo'),
            onAction: () => {
              void chatActions.onUndoMoveChat(assignChatId, projectData.id, previousProjectId).catch(showMoveError);
            }
          });
        } catch (moveError) {
          console.warn('[Gemini Projects] Project created but could not move chat', moveError);
          showToast(t('toastProjectCreatedMoveFailed', 'Project created, but could not move chat. Please try again.'));
        }
      } else {
        showToast(editing ? t('toastProjectSaved', 'Project saved') : t('toastProjectCreated', 'Project created'));
      }
    }
  });

  const projectMenu = createProjectMenu(panelOverlayLayer, lifecycleController.signal);
  const sectionMenu = createSectionMenu(panelOverlayLayer, lifecycleController.signal);
  const chatMenu = createChatMenu(panelOverlayLayer, () => currentState?.projects || [], lifecycleController.signal, panelRoot);
  const legacyDriveModal = createLegacyDriveModal(panelOverlayLayer, lifecycleController.signal);

  const stopThemeObserver = attachThemeObserver(panelRoot, overlayLayer);
  const sidebarIconMotion = bindProjectIconMotion(
    panelRoot,
    '.gp-row[data-gp-action="toggle-project"]',
    isIconMotionEnabled,
    lifecycleController.signal
  );

  function render(state: RuntimeState) {
    currentState = state;
    sectionMenu.syncIconMotion(isIconMotionEnabled());
    sectionMenu.syncResponseFolding(isResponseFoldingEnabled());
    listView.render(state, currentSyncStatus, currentAccountState);
    if (isAccountConfirmed()) {
      chatMenu.reconcile(state, panelRoot);
    } else {
      chatMenu.close();
    }
  }

  function setAccountState(next: AccountUiState) {
    const prevKey = currentAccountState
      ? (currentAccountState.status === 'resolved'
        ? `resolved:${currentAccountState.scopeKey}`
        : `${currentAccountState.status}:${currentAccountState.status === 'unavailable' ? currentAccountState.canReload : ''}`)
      : null;
    const nextKey = next.status === 'resolved'
      ? `resolved:${next.scopeKey}`
      : `${next.status}:${next.status === 'unavailable' ? next.canReload : ''}`;
    currentAccountState = next;
    if (prevKey !== nextKey) {
      accountGeneration += 1;
      if (next.status !== 'resolved') {
        closeAllOverlays();
      }
    }
    if (currentState) {
      render(currentState);
    }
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
        projectActions.onToggleProjectExpand(targetId);
      }
    }, DRAG_EXPAND_DELAY_MS);
  }

  function clearDropTargets() {
    panelRoot.querySelectorAll('.gp-drop-target').forEach((node) => node.classList.remove('gp-drop-target'));
  }

  function clearProjectDropIndicator() {
    activeProjectDrop = null;
    panelRoot
      .querySelectorAll('.gp-project-drop-before, .gp-project-drop-after')
      .forEach((node) => node.classList.remove('gp-project-drop-before', 'gp-project-drop-after'));
  }

  function setProjectDropIndicator(projectEl: HTMLElement, projectId: string, placement: 'before' | 'after') {
    const nextClass = placement === 'before' ? 'gp-project-drop-before' : 'gp-project-drop-after';
    if (
      activeProjectDrop?.projectId === projectId &&
      activeProjectDrop.placement === placement &&
      projectEl.classList.contains(nextClass)
    ) {
      return;
    }
    clearProjectDropIndicator();
    projectEl.classList.add(nextClass);
    activeProjectDrop = { projectId, placement };
  }

  function clearDragFeedback() {
    clearDragExpandTimer();
    clearDropTargets();
    clearProjectDropIndicator();
    panelRoot.querySelectorAll('.gp-dragging').forEach((node) => node.classList.remove('gp-dragging'));
  }

  function openCreateModal(config?: ProjectModalCreateOptions) {
    modal.openCreate(config);
  }

  function openEditModal(project: Project) {
    modal.openEdit(project);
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
        showToast(isPinned ? t('toastProjectPinned', 'Project pinned') : t('toastProjectUnpinned', 'Project unpinned'));
        return projectActions.onToggleProjectPin(project.id, isPinned);
      },
      onPinError: (error) => {
        console.warn('[Gemini Projects] Pin update failed', error);
        showToast(t('toastProjectPinFailed', 'Could not update project pin. Please try again.'));
      },
      onEdit: () => openEditModal(project),
      onDelete: () => projectActions.onDeleteProject(project.id)
    });
  }

  async function handleBackupClick() {
    if (!isAccountConfirmed()) return;
    try {
      if (syncActions.onBackup) {
        await syncActions.onBackup();
      } else {
        await exportAllData();
      }
    } catch (error) {
      console.error('[Gemini Projects] Backup failed', error);
      const message = error instanceof Error && /account changed/i.test(error.message)
        ? error.message
        : t('toastBackupFailed', 'Backup failed. Please try again.');
      showToast(message);
    }
  }

  function handleRestoreClick() {
    if (!isAccountConfirmed()) return;
    if (syncActions.onRestore) {
      syncActions.onRestore((result) => showToast(result.message));
    } else {
      triggerImport((result) => showToast(result.message));
    }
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

  function openSectionMenu(anchor: HTMLButtonElement, openedByKeyboard = false) {
    sectionMenu.open(anchor, currentSyncStatus, {
      openedByKeyboard,
      onReturnFocus: () => {
        panelRoot.querySelector<HTMLElement>('[data-gp-action="section-menu"]')?.focus({ preventScroll: true });
      },
      onSyncNow: async () => {
        const gen = accountGeneration;
        const next = await syncActions.onSyncNow();
        if (gen !== accountGeneration) return;
        setSyncStatus(next);
        showToast(t('toastSyncedWithDrive', 'Synced with Google Drive'));
      },
      onConnectGoogleDrive: async () => {
        const gen = accountGeneration;
        const wasConnected = currentSyncStatus.enabled;
        const next = await syncActions.onConnectGoogleDrive();
        if (gen !== accountGeneration) return;
        setSyncStatus(next);
        if (next.needsLegacyDriveChoice && next.connectAttemptId && syncActions.onResolveLegacyDriveChoice) {
          const accountEmail =
            next.accountEmail ||
            (currentAccountState?.status === 'resolved' ? currentAccountState.email : 'this account');
          const attemptId = next.connectAttemptId;
          sectionMenu.close(false);
          legacyDriveModal.open({
            email: accountEmail,
            attemptId,
            onReturnFocus: () => {
              panelRoot.querySelector<HTMLElement>('[data-gp-action="section-menu"]')?.focus({ preventScroll: true });
            },
            onChoose: async (action, currentAttemptId) => {
              const choiceGen = accountGeneration;
              const res = await syncActions.onResolveLegacyDriveChoice!(accountEmail, action, currentAttemptId);
              if (choiceGen !== accountGeneration) {
                return { done: true };
              }
              setSyncStatus(res.status);
              if (action === 'cancel') {
                return { done: true };
              }
              if (res.ok) {
                showToast('Connected to Google Drive');
                return { done: true };
              }
              if (res.needsLegacyDriveChoice) {
                return {
                  done: false,
                  retryable: true,
                  error: res.error || 'Could not finish Google Drive sync. Please try again.',
                  nextAttemptId: res.connectAttemptId
                };
              }
              showToast(res.error || 'Could not connect Google Drive.');
              return { done: true };
            }
          });
          return;
        }
        showToast(wasConnected ? 'Reconnected to Google Drive' : 'Connected to Google Drive');
      },
      onDisconnectGoogleDrive: async () => {
        const gen = accountGeneration;
        const next = await syncActions.onDisconnectGoogleDrive();
        if (gen !== accountGeneration) return;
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
      onBackup: () => {
        void handleBackupClick();
      },
      onRestore: () => handleRestoreClick(),
      getIconMotionEnabled: isIconMotionEnabled,
      onToggleIconMotion: (enabled) => {
        if (!enabled) {
          sidebarIconMotion.resetAll();
          modal.resetIconMotion();
        }
        preferenceActions.onToggleIconMotion(enabled);
      },
      getResponseFoldingEnabled: isResponseFoldingEnabled,
      onToggleResponseFolding: (enabled) => preferenceActions.onToggleResponseFolding(enabled)
    });
  }

  function installPanelEvents() {
    const signal = lifecycleController.signal;

    panelRoot.addEventListener('click', (event) => {
      const state = currentState;
      if (!state) return;
      const target = event.target as HTMLElement | null;
      if (!target) return;

      const retryAccountButton = target.closest<HTMLButtonElement>('[data-gp-action="retry-account"]');
      if (retryAccountButton) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        accountActions?.onRetryAccount?.();
        return;
      }

      const reloadPageButton = target.closest<HTMLButtonElement>('[data-gp-action="reload-page"]');
      if (reloadPageButton) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        accountActions?.onReloadPage?.();
        return;
      }

      const header = target.closest<HTMLElement>('[data-gp-action="toggle-section"]');
      if (header) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const nextCollapsed = !state.uiPrefs.projectsCollapsed;
        preferenceActions.onToggleCollapse(nextCollapsed);
        return;
      }

      if (!isAccountConfirmed()) return;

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

      const newChatButton = target.closest(NEW_CHAT_ACTION_SELECTOR);
      if (newChatButton) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        sectionMenu.close();
        projectMenu.close();
        chatMenu.close();
        const projectId = newChatButton.closest<HTMLElement>('[data-gp-project-id]')?.dataset.gpProjectId;
        if (projectId) projectActions.onNewChatInProject?.(projectId);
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
        if (!chatRow || chatRow.hasAttribute('data-gp-chat-exiting')) return;
        const chatId = chatRow.dataset.gpChatId as string;
        const chatProjectId = chatRow.dataset.gpProjectId as string;
        const project = state.projects.find((p) => p.id === chatProjectId);
        if (project) {
          const hasNativeActions = chatActions.canRunNativeChatAction(chatId);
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
                    void chatActions.onUndoMoveChat(chatId, null, chatProjectId).catch(showMoveError);
                  }
                });
                void chatActions.onRemoveChatFromProject(chatId).catch(showMoveError);
              },
              onMoveToProject: (targetProjectId) => {
                const targetProject = currentState?.projects.find((p) => p.id === targetProjectId);
                if (targetProject) {
                  showToast(`Moved to ${targetProject.name}`, {
                    label: 'Undo',
                    onAction: () => {
                      void chatActions.onUndoMoveChat(chatId, targetProjectId, chatProjectId).catch(showMoveError);
                    }
                  });
                }
                void chatActions.onMoveChatToProject(chatId, targetProjectId).catch(showMoveError);
              },
              onNativeAction: async (action) => {
                const ok = await chatActions.onNativeChatAction(chatId, action);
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
        if (chatRow.hasAttribute('data-gp-chat-exiting')) return;
        const mouseEvent = event as MouseEvent;
        if (mouseEvent.button !== 0 || mouseEvent.metaKey || mouseEvent.ctrlKey || mouseEvent.shiftKey || mouseEvent.altKey) {
          return;
        }
        const chatId = chatRow.dataset.gpChatId as string;
        const chatLink = chatRow.querySelector<HTMLAnchorElement>('.gp-chat-link');
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const openChat = chatActions.onOpenChat ?? navigateToNativeConversation;
        openChat(chatId, chatLink?.href || `/app/${chatId}`);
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

      const toggleRow = target.closest<HTMLElement>('[data-gp-action="toggle-project"]');
      if (toggleRow) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        const projectRow = toggleRow.closest<HTMLElement>('[data-gp-project-id]');
        const projectId = projectRow?.dataset.gpProjectId;
        if (projectId) {
          projectActions.onToggleProjectExpand(projectId);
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

    // 按 HTML 拖放规范，操作按钮起拖时浏览器会把 dragstart 派发在可拖祖先 .gp-project-row 上，需记录按下起点并取消。
    const recordProjectDragSuppression = (event: Event) => {
      const target = event.target as HTMLElement | null;
      suppressNextProjectDrag = Boolean(
        target?.closest('.gp-project-row') && target.closest(PROJECT_ROW_CONTROL_SELECTOR)
      );
    };
    const clearProjectDragSuppression = () => {
      suppressNextProjectDrag = false;
    };
    panelRoot.addEventListener('pointerdown', recordProjectDragSuppression, { signal });
    panelRoot.addEventListener('mousedown', recordProjectDragSuppression, { signal });
    window.addEventListener('pointerup', clearProjectDragSuppression, { signal });
    window.addEventListener('mouseup', clearProjectDragSuppression, { signal });
    window.addEventListener('pointercancel', clearProjectDragSuppression, { signal });
    window.addEventListener('blur', clearProjectDragSuppression, { signal });

    panelRoot.addEventListener('dragstart', (event) => {
      const target = event.target as HTMLElement | null;
      const chatRow = target?.closest<HTMLElement>('[data-gp-chat-id]');
      if (chatRow) {
        suppressNextProjectDrag = false;
        if (chatRow.hasAttribute('data-gp-chat-exiting') || target?.closest('[data-gp-action="chat-menu"]')) return;
        const conversationId = chatRow.dataset.gpChatId;
        const sourceProjectId = chatRow.dataset.gpProjectId || null;
        if (!conversationId) return;

        clearProjectDropIndicator();
        setActiveDraggedChat({ conversationId, sourceProjectId });
        chatRow.classList.add('gp-dragging');
        if (event.dataTransfer) {
          event.dataTransfer.setData('application/x-gemini-chat-id', conversationId);
          event.dataTransfer.effectAllowed = 'move';
        }
        return;
      }

      const projectRow = target?.closest<HTMLElement>('.gp-project-row');
      if (!projectRow) {
        suppressNextProjectDrag = false;
        return;
      }
      const shouldSuppress = suppressNextProjectDrag;
      suppressNextProjectDrag = false;
      if (shouldSuppress || target?.closest(PROJECT_ROW_CONTROL_SELECTOR)) {
        event.preventDefault();
        return;
      }
      const projectId = projectRow.closest<HTMLElement>('.gp-project')?.dataset.gpProjectId;
      const project = projectId ? currentState?.projects.find((item) => item.id === projectId) : undefined;
      if (!projectId || !project) return;

      clearDragExpandTimer();
      clearDropTargets();
      clearProjectDropIndicator();
      projectMenu.close();
      sectionMenu.close();
      chatMenu.close();
      newChatTooltip.hide();
      setActiveDraggedProject({ projectId, isPinned: project.isPinned === true });
      projectRow.classList.add('gp-dragging');
      if (event.dataTransfer) {
        event.dataTransfer.setData(PROJECT_DRAG_MIME, projectId);
        event.dataTransfer.effectAllowed = 'move';
      }
    }, { signal });

    panelRoot.addEventListener('dragover', (event) => {
      const draggedProject = getActiveDraggedProject();
      if (draggedProject) {
        const target = event.target as HTMLElement | null;
        const projectEl = target?.closest<HTMLElement>('.gp-project');
        const targetProjectId = projectEl?.dataset.gpProjectId;
        if (!projectEl || !targetProjectId || !currentState) {
          clearProjectDropIndicator();
          return;
        }
        const placement = getProjectDropPlacement(projectEl, event.clientY);
        const canReorder = canApplyProjectReorder(currentState.projects, {
          projectId: draggedProject.projectId,
          targetProjectId,
          position: placement,
          pinnedGroup: draggedProject.isPinned
        });
        if (!canReorder) {
          clearProjectDropIndicator();
          return;
        }
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        setProjectDropIndicator(projectEl, targetProjectId, placement);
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
      if (getActiveDraggedProject()) {
        if (!projectEl || !related || !projectEl.contains(related)) {
          if (projectEl && activeProjectDrop?.projectId === projectEl.dataset.gpProjectId) {
            clearProjectDropIndicator();
          } else {
            projectEl?.classList.remove('gp-project-drop-before', 'gp-project-drop-after');
          }
        }
        return;
      }

      if (!projectEl || !related || !projectEl.contains(related)) {
        if (projectEl?.dataset.gpProjectId === dragExpandProjectId) {
          clearDragExpandTimer();
        }
        projectEl?.querySelector<HTMLElement>('.gp-project-row')?.classList.remove('gp-drop-target');
      }
    }, { signal });

    panelRoot.addEventListener('drop', (event) => {
      const draggedProject = getActiveDraggedProject();
      if (draggedProject) {
        const target = event.target as HTMLElement | null;
        const projectEl = target?.closest<HTMLElement>('.gp-project');
        const targetProjectId = projectEl?.dataset.gpProjectId;
        let placement: ProjectReorderPosition | null = null;
        if (projectEl && targetProjectId) {
          const rowEl = projectEl.querySelector<HTMLElement>('.gp-project-row') ?? projectEl;
          const rowRect = rowEl.getBoundingClientRect();
          // 合成测试事件省略 clientY（默认 0）时，复用最近一次有效 dragover 记录的落点方向。
          placement =
            event.clientY === 0 &&
            rowRect.top > 0 &&
            activeProjectDrop?.projectId === targetProjectId
              ? activeProjectDrop.placement
              : getProjectDropPlacement(projectEl, event.clientY);
        }
        const intent: ProjectReorderIntent | null =
          currentState &&
          targetProjectId &&
          placement &&
          canApplyProjectReorder(currentState.projects, {
            projectId: draggedProject.projectId,
            targetProjectId,
            position: placement,
            pinnedGroup: draggedProject.isPinned
          })
            ? {
                projectId: draggedProject.projectId,
                targetProjectId,
                position: placement,
                pinnedGroup: draggedProject.isPinned
              }
            : null;
        clearDragFeedback();
        clearActiveDraggedProject();
        if (!intent) return;

        event.preventDefault();
        void projectActions.onReorderProject?.(intent)?.catch((error) => {
          console.warn('[Gemini Projects] Could not reorder projects', error);
          showToast('Could not reorder projects. Please try again.');
        });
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
            void chatActions.onUndoMoveChat(dragged.conversationId, targetProjectId, previousProjectId).catch(showMoveError);
          }
        });
      }
      void chatActions.onMoveChatToProject(dragged.conversationId, targetProjectId).catch(showMoveError);
    }, { signal });

    panelRoot.addEventListener('dragend', () => {
      suppressNextProjectDrag = false;
      clearDragFeedback();
      clearActiveDraggedProject();
      clearActiveDraggedChat();
    }, { signal });
  }

  installPanelEvents();

  function closeAllOverlays() {
    modal.close();
    legacyDriveModal.close();
    projectMenu.close();
    sectionMenu.close();
    chatMenu.close();
    if (!sharedOverlayWidgets) toast.hide();
    newChatTooltip.hide();
  }

  function destroy() {
    clearDragFeedback();
    clearActiveDraggedProject();
    closeAllOverlays();
    legacyDriveModal.dispose();
    listView.dispose();
    if (!sharedOverlayWidgets) {
      pendingNewChat.destroy();
    }
    lifecycleController.abort();
    if (sharedOverlayWidgets) {
      panelOverlayLayer.remove();
    } else {
      overlayLayer.replaceChildren();
    }
    stopThemeObserver();
  }

  return {
    render,
    setSyncStatus,
    setAccountState,
    getActiveLegacyDriveAttempt: () => legacyDriveModal.getActiveAttempt(),
    closeLegacyDriveModal: () => legacyDriveModal.close(false),
    setPendingNewChatProject: pendingNewChat.setProject,
    syncResponseFolding: (enabled: boolean) => sectionMenu.syncResponseFolding(enabled),
    hasActiveOverlay: () =>
      modal.isOpen() ||
      legacyDriveModal.isOpen() ||
      projectMenu.isOpen() ||
      sectionMenu.isOpen() ||
      chatMenu.isOpen() ||
      toast.isOpen(),
    closeAllOverlays,
    showToast,
    clearDragFeedback,
    openCreateModal,
    destroy
  };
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
