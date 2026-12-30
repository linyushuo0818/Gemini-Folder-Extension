import { FEEDBACK_URL, resolveReviewUrl, REVIEW_PROMPT_STORAGE_KEY } from '../../shared/reviewPrompt';
import { createEmptyState, isSafeId, STORAGE_KEY } from '../../shared/storage';
import { CloudSyncStatus, createDefaultSyncStatus, SYNC_LOCAL_META_KEY, SyncLocalMeta } from '../../shared/sync';
import type {
  BackgroundRequest,
  BackgroundResponse,
  ChatRef,
  NativeChatMetadata,
  Project,
  ProjectReorderIntent,
  RuntimeState,
  StoredState
} from '../../shared/types';
import { getWebext, runtimeSendMessage } from '../../shared/webext';
import { getConversationId } from '../dom/anchors';
import { navigateToNativeConversation } from '../dom/chatDom';
import {
  disposeGeminiResponseFolding,
  initGeminiResponseFolding,
  isResponseFoldingEnabled,
  RESPONSE_FOLDING_ENABLED_KEY,
  setResponseFoldingEnabled
} from '../gemini/responseFolding';
import {
  type PendingChatMoveOverlay,
  type PendingPinOverlay,
  type PendingProjectReorderOverlay,
  projectOptimisticState
} from '../optimisticState';
import * as prompts from '../prompts';
import { createPromptStore, type PromptStore, type StorageChangedEventLike } from '../prompts/store';
import { prefersReducedMotion } from '../ui/motion';
import { showReviewPromptCard } from '../ui/reviewPromptCard';
import { createDeletedChatOpenTracker } from './deletedChatOpenTracker';
import { createDragCoordinator, DRAG_SOURCE_ATTR, DROP_UNASSIGN_ATTR } from './dragCoordinator';
import { createNativeChatSync, HIDDEN_ATTR } from './nativeChatSync';
import { createNewChatCoordinator } from './newChatCoordinator';
import { createSidebarLifecycle, type ProjectsPanelHandle } from './sidebarLifecycle';

const DRIVE_POLL_INTERVAL_MS = 15_000;
const EXPANDED_PROJECTS_SESSION_KEY = 'gp_expanded_projects_v1';
const NATIVE_HIDE_STYLE_ID = 'gp-native-hide-style';

export interface Disposable {
  dispose(): void;
}

export interface ContentRuntimeDeps {
  doc?: Document;
  win?: Window;
  sendMessage?: (message: BackgroundRequest) => Promise<BackgroundResponse>;
  storageChanged?: StorageChangedEventLike | null;
  now?: () => number;
  buildMarker?: string;
}

export interface ContentRuntime extends Disposable {
  start(): Promise<void>;
  getStateSnapshot(): Readonly<RuntimeState>;
  rescanNow(): void;
}

function loadExpandedProjectIds(win: Window): Set<string> {
  try {
    const raw = win.sessionStorage?.getItem(EXPANDED_PROJECTS_SESSION_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === 'string' && isSafeId(id)));
  } catch {
    return new Set();
  }
}

function saveExpandedProjectIds(win: Window, ids: Set<string>) {
  try {
    win.sessionStorage?.setItem(EXPANDED_PROJECTS_SESSION_KEY, JSON.stringify(Array.from(ids)));
  } catch {
    // 隐私模式或禁用 storage 时静默降级为纯内存态。
  }
}

export function createContentRuntime(deps: ContentRuntimeDeps = {}): ContentRuntime {
  const doc = deps.doc ?? document;
  const win = deps.win ?? window;
  const sendMessage = deps.sendMessage ?? ((message: BackgroundRequest) => runtimeSendMessage<BackgroundResponse>(message));
  const now = deps.now ?? (() => Date.now());
  const buildMarker = deps.buildMarker ?? (getWebext()?.runtime?.getManifest?.()?.version || '2.0.7');
  const storageChanged = deps.storageChanged !== undefined
    ? deps.storageChanged
    : (getWebext()?.storage?.onChanged ?? null);

  const lifecycleController = new AbortController();
  const { signal } = lifecycleController;

  const state: RuntimeState = {
    projects: [],
    chatIndex: new Map(),
    expandedProjectIds: loadExpandedProjectIds(win),
    nativeConversationIds: new Set(),
    unreadConversationIds: new Set(),
    activeConversationId: getConversationId(win.location.href),
    uiPrefs: createEmptyState().uiPrefs
  };

  let started = false;
  let disposed = false;
  let stateReady = false;
  let stateLoading = false;
  let drivePollTimer: number | null = null;
  let syncStatus: CloudSyncStatus = createDefaultSyncStatus(true, false);
  let committedProjects: Project[] = [];
  let committedChatIndex = new Map<string, ChatRef>();
  let storageSyncSeq = 0;
  let optimisticSeq = 0;
  const pendingProjectPins = new Map<string, PendingPinOverlay>();
  const pendingProjectReorders: PendingProjectReorderOverlay[] = [];
  const pendingChatMoves = new Map<string, PendingChatMoveOverlay>();
  let reviewPromptTimer: number | null = null;
  let reviewPromptCheckedInSession = false;
  let reviewPromptInFlight = false;
  let closeReviewPromptCard: (() => void) | null = null;
  let responseFoldingEnabled = true;
  let storageListener: ((changes: Record<string, chrome.storage.StorageChange>, area: string) => void) | null = null;
  let promptStoreInstance: PromptStore | null = null;
  let promptsHandle: { dispose(): void } | null = null;
  let disposeResponseFolding: (() => void) | null = null;

  function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: number | null = null;
    const timeoutPromise = new Promise<T>((_, reject) => {
      timer = win.setTimeout(() => reject(new Error(`timeout(${timeoutMs}ms)`)), timeoutMs);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => {
      if (timer !== null) win.clearTimeout(timer);
    });
  }

  function runStage(name: string, fn: () => void) {
    try {
      fn();
    } catch (error) {
      console.error(`[gemini-projects] stage failed: ${name}`, error);
    }
  }

  function showMoveError(error: unknown) {
    console.warn('[gemini-projects] move failed', error);
    sidebarLifecycle.showToast('Could not move chat. Please try again.');
  }

  function reprojectState() {
    const projected = projectOptimisticState(
      committedProjects,
      committedChatIndex,
      pendingProjectPins,
      pendingChatMoves,
      pendingProjectReorders
    );
    state.projects = projected.projects;
    state.chatIndex = projected.chatIndex;
  }

  function applyCommittedState(next: StoredState) {
    committedProjects = next.projects;
    committedChatIndex = new Map(Object.entries(next.chatIndex));
    state.uiPrefs = next.uiPrefs;
    reprojectState();
    newChatCoordinator.syncPendingNewChatProject();
  }

  function pruneExpandedProjectIds() {
    if (!state.expandedProjectIds.size) return;
    const validIds = new Set(state.projects.map((project) => project.id));
    let changed = false;
    for (const id of Array.from(state.expandedProjectIds)) {
      if (!validIds.has(id)) {
        state.expandedProjectIds.delete(id);
        changed = true;
      }
    }
    if (changed) saveExpandedProjectIds(win, state.expandedProjectIds);
  }

  function isReviewPromptUiBusy(): boolean {
    return Boolean(
      sidebarLifecycle.hasActiveOverlay() ||
      prompts.isUiOpen() ||
      doc.querySelector('[role="dialog"][aria-modal="true"]')
    );
  }

  function scheduleReviewPromptCheck(delayMs = 1500) {
    if (disposed || reviewPromptCheckedInSession) return;
    if (reviewPromptTimer !== null) {
      win.clearTimeout(reviewPromptTimer);
    }
    reviewPromptTimer = win.setTimeout(() => {
      reviewPromptTimer = null;
      void maybeShowReviewPrompt();
    }, delayMs);
  }

  async function maybeShowReviewPrompt() {
    if (disposed || reviewPromptCheckedInSession || reviewPromptInFlight || !stateReady || doc.visibilityState !== 'visible') {
      return;
    }
    if (isReviewPromptUiBusy()) {
      scheduleReviewPromptCheck(6000);
      return;
    }

    reviewPromptInFlight = true;
    let response: BackgroundResponse;
    try {
      response = await sendMessage({ type: 'claimReviewPrompt' });
    } catch {
      return;
    } finally {
      reviewPromptInFlight = false;
    }
    if (disposed || !response.ok || !response.shouldShowReviewPrompt) return;

    reviewPromptCheckedInSession = true;
    closeReviewPromptCard = showReviewPromptCard({
      onRate: () => {
        closeReviewPromptCard = null;
        void sendMessage({ type: 'updateReviewPrompt', action: 'rated' }).catch(() => undefined);
        win.open(resolveReviewUrl(), '_blank', 'noopener,noreferrer');
      },
      onFeedback: () => {
        closeReviewPromptCard = null;
        void sendMessage({ type: 'updateReviewPrompt', action: 'feedback' }).catch(() => undefined);
        win.open(FEEDBACK_URL, '_blank', 'noopener,noreferrer');
      },
      onDismiss: (permanent) => {
        closeReviewPromptCard = null;
        void sendMessage({ type: 'updateReviewPrompt', action: 'dismiss', permanent }).catch(() => undefined);
      }
    });
  }

  function requestSyncIfStale(bypassBackoff = false) {
    if (disposed || !syncStatus.enabled || !syncStatus.available || syncStatus.state === 'auth_expired') return;
    void sendMessage({ type: 'syncIfStale', ...(bypassBackoff ? { bypassBackoff: true } : {}) })
      .then((response) => {
        if (!disposed && response.syncStatus) updateSyncStatus(response.syncStatus);
      })
      .catch(() => undefined);
  }

  function updateDrivePolling() {
    const shouldPoll =
      !disposed &&
      syncStatus.enabled &&
      syncStatus.available &&
      syncStatus.state !== 'auth_expired' &&
      doc.visibilityState === 'visible';
    if (shouldPoll) {
      if (drivePollTimer === null) {
        drivePollTimer = win.setInterval(() => {
          if (!disposed && doc.visibilityState === 'visible') {
            requestSyncIfStale();
          }
        }, DRIVE_POLL_INTERVAL_MS);
      }
    } else if (drivePollTimer !== null) {
      win.clearInterval(drivePollTimer);
      drivePollTimer = null;
    }
  }

  function updateSyncStatus(next: CloudSyncStatus | undefined) {
    if (!next || disposed) return;
    syncStatus = next;
    sidebarLifecycle.getPanel()?.setSyncStatus(syncStatus);
    updateDrivePolling();
  }

  async function loadInitialState() {
    if (disposed || stateReady || stateLoading) return;
    stateLoading = true;
    try {
      const [stateResponse, syncResponse] = await Promise.all([
        withTimeout(sendMessage({ type: 'getState' }), 4000),
        withTimeout(sendMessage({ type: 'getSyncStatus' }), 4000).catch(() => null)
      ]);
      if (disposed) return;
      if (syncResponse?.syncStatus) {
        updateSyncStatus(syncResponse.syncStatus);
      }
      if (!stateResponse.ok) throw new Error(stateResponse.error);
      if (stateReady || !stateResponse.state) return;
      stateReady = true;
      applyCommittedState(stateResponse.state);
      pruneExpandedProjectIds();
      requestSyncIfStale();
    } catch (error) {
      console.warn('[gemini-projects] getState failed', error);
    } finally {
      stateLoading = false;
    }
  }

  async function loadResponseFoldingPreference() {
    try {
      const enabled = await isResponseFoldingEnabled(sendMessage);
      if (disposed) return;
      responseFoldingEnabled = enabled;
      sidebarLifecycle.getPanel()?.syncResponseFolding(responseFoldingEnabled);
    } catch {
      responseFoldingEnabled = true;
    }
  }

  async function handleSyncNow(): Promise<CloudSyncStatus> {
    const response = await sendMessage({ type: 'syncNow' });
    if (response.syncStatus) updateSyncStatus(response.syncStatus);
    if (!response.ok) throw new Error(response.error);
    return response.syncStatus ?? syncStatus;
  }

  async function handleConnectGoogleDrive(): Promise<CloudSyncStatus> {
    const response = await sendMessage({ type: 'connectGoogleDrive' });
    if (response.syncStatus) updateSyncStatus(response.syncStatus);
    if (!response.ok) throw new Error(response.error);
    return response.syncStatus ?? syncStatus;
  }

  async function handleDisconnectGoogleDrive(): Promise<CloudSyncStatus> {
    const response = await sendMessage({ type: 'disconnectGoogleDrive' });
    if (response.syncStatus) updateSyncStatus(response.syncStatus);
    if (!response.ok) throw new Error(response.error);
    return response.syncStatus ?? syncStatus;
  }

  async function handleSaveProject(project: Project, editing: boolean) {
    const beforeStorageSeq = storageSyncSeq;
    const response = await sendMessage({ type: 'upsertProject', project, editing });
    if (!response.ok) throw new Error(response.error);
    if (disposed) return;
    if (response.state && storageSyncSeq === beforeStorageSeq) {
      applyCommittedState(response.state);
      sidebarLifecycle.getPanel()?.render(state);
    }
    if (!editing) {
      scheduleReviewPromptCheck(2000);
    }
  }

  function handleToggleProjectExpand(projectId: string) {
    state.activeConversationId = getConversationId(win.location.href);
    if (state.expandedProjectIds.has(projectId)) {
      state.expandedProjectIds.delete(projectId);
    } else {
      state.expandedProjectIds.add(projectId);
    }
    saveExpandedProjectIds(win, state.expandedProjectIds);
    sidebarLifecycle.getPanel()?.render(state);
  }

  async function handleToggleProjectPin(projectId: string, isPinned: boolean) {
    const token = ++optimisticSeq;
    const beforeStorageSeq = storageSyncSeq;
    pendingProjectPins.set(projectId, { token, isPinned });
    reprojectState();
    sidebarLifecycle.getPanel()?.render(state);

    try {
      const response = await sendMessage({ type: 'setProjectPinned', projectId, isPinned });
      if (!response.ok) throw new Error(response.error);
      // 仅当期间没有更新的 storage.onChanged 到达时才用响应快照兜底，防止覆盖 Drive 合并后的新状态。
      if (!disposed && response.state && storageSyncSeq === beforeStorageSeq) {
        committedProjects = response.state.projects;
        committedChatIndex = new Map(Object.entries(response.state.chatIndex));
      }
    } finally {
      if (pendingProjectPins.get(projectId)?.token === token) {
        pendingProjectPins.delete(projectId);
      }
      if (!disposed) {
        reprojectState();
        sidebarLifecycle.getPanel()?.render(state);
      }
    }
  }

  async function handleReorderProject(intent: ProjectReorderIntent) {
    const token = ++optimisticSeq;
    const beforeStorageSeq = storageSyncSeq;
    pendingProjectReorders.push({ token, ...intent });
    reprojectState();
    sidebarLifecycle.getPanel()?.render(state);

    try {
      const response = await sendMessage({
        type: 'reorderProject',
        projectId: intent.projectId,
        targetProjectId: intent.targetProjectId,
        position: intent.position,
        pinnedGroup: intent.pinnedGroup
      });
      if (!response.ok) throw new Error(response.error);
      if (!disposed && response.state && storageSyncSeq === beforeStorageSeq) {
        committedProjects = response.state.projects;
        committedChatIndex = new Map(Object.entries(response.state.chatIndex));
      }
    } finally {
      const index = pendingProjectReorders.findIndex((entry) => entry.token === token);
      if (index !== -1) {
        pendingProjectReorders.splice(index, 1);
      }
      if (!disposed) {
        reprojectState();
        sidebarLifecycle.getPanel()?.render(state);
      }
    }
  }

  function handleToggleCollapse(collapsed: boolean) {
    state.uiPrefs.projectsCollapsed = collapsed;
    sendMessage({ type: 'updateUiPrefs', prefs: { projectsCollapsed: collapsed } }).catch(() => undefined);
    sidebarLifecycle.getPanel()?.render(state);
  }

  function handleToggleIconMotion(enabled: boolean) {
    state.uiPrefs.iconMotionEnabled = enabled;
    sendMessage({ type: 'updateUiPrefs', prefs: { iconMotionEnabled: enabled } }).catch(() => undefined);
    sidebarLifecycle.getPanel()?.render(state);
  }

  function handleToggleResponseFolding(enabled: boolean) {
    responseFoldingEnabled = enabled;
    sidebarLifecycle.getPanel()?.syncResponseFolding(enabled);
    void setResponseFoldingEnabled(enabled, sendMessage).catch(() => undefined);
  }

  async function handleDeleteProject(projectId: string) {
    const beforeStorageSeq = storageSyncSeq;
    const response = await sendMessage({ type: 'deleteProject', projectId });
    if (disposed || !response.ok || !response.state) return;
    if (newChatCoordinator.getPendingProjectId() === projectId) newChatCoordinator.clearPendingNewChat();
    if (storageSyncSeq === beforeStorageSeq) {
      applyCommittedState(response.state);
    }
    if (state.expandedProjectIds.delete(projectId)) {
      saveExpandedProjectIds(win, state.expandedProjectIds);
    }
    nativeChatSync.applyNativeChatVisibility();
    sidebarLifecycle.getPanel()?.render(state);
    sidebarLifecycle.showToast('Project deleted — chats remain in Gemini');
  }

  async function handleMoveChat(
    conversationId: string,
    projectId: string | null,
    expectedCurrentProjectId?: string | null,
    fallbackMetadata?: NativeChatMetadata
  ): Promise<{ conflict?: boolean }> {
    const existing = state.chatIndex.get(conversationId);
    const link = !existing?.lastUrl && !fallbackMetadata
      ? nativeChatSync.findNativeLinkByConversationId(conversationId)
      : null;
    const metadata = link ? nativeChatSync.readNativeMetadata(conversationId, link) : fallbackMetadata;
    const token = ++optimisticSeq;
    const beforeStorageSeq = storageSyncSeq;

    const timestamp = now();
    const canOptimisticallyUpdate =
      Boolean(existing || metadata?.lastUrl) &&
      (projectId === null || state.projects.some((project) => project.id === projectId));
    if (canOptimisticallyUpdate) {
      const fallbackChat = {
        conversationId,
        title: existing?.title || metadata?.title || 'Untitled chat',
        isPinned: existing?.isPinned ?? false,
        projectId,
        updatedAt: existing ? Math.max(timestamp, existing.updatedAt + 1) : timestamp,
        lastUrl: existing?.lastUrl ?? metadata?.lastUrl
      };
      pendingChatMoves.set(conversationId, { token, projectId, fallbackChat });
      reprojectState();
      nativeChatSync.applyNativeChatVisibility();
      sidebarLifecycle.getPanel()?.render(state);
    }

    try {
      const response = await sendMessage({
        type: 'moveChat',
        conversationId,
        projectId,
        metadata,
        ...(expectedCurrentProjectId !== undefined ? { expectedCurrentProjectId } : {})
      });
      if (!response.ok) throw new Error(response.error);
      if (!disposed && response.state && storageSyncSeq === beforeStorageSeq) {
        committedProjects = response.state.projects;
        committedChatIndex = new Map(Object.entries(response.state.chatIndex));
      }
      if (response.conflict) {
        return { conflict: true };
      }
      if (!disposed && projectId !== null) {
        scheduleReviewPromptCheck(6000);
      }
      return { conflict: false };
    } finally {
      if (pendingChatMoves.get(conversationId)?.token === token) {
        pendingChatMoves.delete(conversationId);
      }
      if (!disposed) {
        reprojectState();
        nativeChatSync.applyNativeChatVisibility();
        sidebarLifecycle.getPanel()?.render(state);
      }
    }
  }

  async function handleUndoMoveChat(
    conversationId: string,
    expectedCurrentProjectId: string | null,
    restoreProjectId: string | null
  ) {
    const localProjectId = state.chatIndex.get(conversationId)?.projectId ?? null;
    if (localProjectId !== expectedCurrentProjectId) {
      sidebarLifecycle.showToast('Chat was already moved elsewhere');
      return;
    }
    const result = await handleMoveChat(conversationId, restoreProjectId, expectedCurrentProjectId);
    if (result.conflict) {
      sidebarLifecycle.showToast('Chat was already moved elsewhere');
    }
  }

  function handleNativeMenuMoveChat(
    conversationId: string,
    projectId: string | null,
    sourcePanel: ProjectsPanelHandle | null
  ) {
    const previousProjectId = state.chatIndex.get(conversationId)?.projectId ?? null;
    const targetProject = projectId ? state.projects.find((p) => p.id === projectId) : null;
    const message = targetProject
      ? `Moved to ${targetProject.name}`
      : 'Removed from project';
    sidebarLifecycle.showToast(message, {
      label: 'Undo',
      onAction: () => {
        void handleUndoMoveChat(conversationId, projectId, previousProjectId).catch(showMoveError);
      }
    });
    void handleMoveChat(conversationId, projectId).catch((error) => {
      if (sidebarLifecycle.getPanel() === sourcePanel) showMoveError(error);
    });
  }

  const nativeChatSync = createNativeChatSync({
    doc,
    win,
    state,
    now,
    isStateReady: () => stateReady,
    isDisposed: () => disposed,
    getSidebarRoot: () => sidebarLifecycle.getSidebarRoot(),
    isSidebarExpanded: (sidebar) => sidebarLifecycle.isExpandedSidebar(sidebar),
    sendMessage,
    scheduleRescan: (delay) => sidebarLifecycle.scheduleRescan(delay),
    clearDragFeedback: () => dragCoordinator.clearDragFeedback(),
    isPendingChatMove: (conversationId) => pendingChatMoves.has(conversationId),
    onConfirmedNativeDelete: (conversationId) => {
      void handleMoveChat(conversationId, null).catch(() => undefined);
    },
    onSilentNativeDelete: (conversationId) => {
      void handleMoveChat(conversationId, null).catch(() => undefined);
    }
  });

  const deletedChatOpenTracker = createDeletedChatOpenTracker({
    doc,
    win,
    state,
    now,
    isStateReady: () => stateReady,
    isDisposed: () => disposed,
    shouldDelayForFade: () => !prefersReducedMotion(),
    onDetectedDeletedChat: (conversationId) => {
      nativeChatSync.clearConversationTracking(conversationId);
      void handleMoveChat(conversationId, null).catch(() => undefined);
    }
  });

  const newChatCoordinator = createNewChatCoordinator({
    doc,
    win,
    signal,
    state,
    now,
    getSidebarRoot: () => sidebarLifecycle.getSidebarRoot(),
    getChatsList: () => nativeChatSync.getChatsList(),
    setPendingNewChatProject: (project) => sidebarLifecycle.setPendingNewChatProject(project),
    findNativeLinkByConversationId: (conversationId) => nativeChatSync.findNativeLinkByConversationId(conversationId),
    readNativeMetadata: (conversationId, link) => nativeChatSync.readNativeMetadata(conversationId, link),
    trackLeftActiveConversation: (previousActiveId) => nativeChatSync.trackLeftActiveConversation(previousActiveId),
    clearUnreadTracking: () => nativeChatSync.clearUnreadTracking(),
    clearLatchedUnread: (conversationId) => nativeChatSync.clearLatchedUnread(conversationId),
    resetSilentDeleteTracking: () => nativeChatSync.resetSilentDeleteTracking(),
    onExpandProject: (projectId) => {
      if (!state.expandedProjectIds.has(projectId)) {
        state.expandedProjectIds.add(projectId);
        saveExpandedProjectIds(win, state.expandedProjectIds);
      }
    },
    onAssignNewChat: (conversationId, project, initialMetadata) => {
      void handleMoveChat(conversationId, project.id, null, initialMetadata).then((result) => {
        if (disposed || result.conflict !== false) return;
        sidebarLifecycle.showToast(`Added to ${project.name}`, {
          label: 'Undo',
          onAction: () => {
            void handleUndoMoveChat(conversationId, project.id, null).catch(showMoveError);
          }
        });
      }).catch(showMoveError);
    },
    onRenderPanel: () => sidebarLifecycle.getPanel()?.render(state),
    scheduleRescan: (delay) => sidebarLifecycle.scheduleRescan(delay),
    onUrlUpdated: (previousUrl, nextUrl) => deletedChatOpenTracker.syncFromUrl(previousUrl, nextUrl),
    onClearPendingOpenChat: () => deletedChatOpenTracker.clear()
  });

  const dragCoordinator = createDragCoordinator({
    doc,
    win,
    signal,
    getSidebarRoot: () => sidebarLifecycle.getSidebarRoot(),
    getChatsList: () => nativeChatSync.getChatsList(),
    clearPanelDragFeedback: () => sidebarLifecycle.getPanel()?.clearDragFeedback(),
    showToast: (message, action) => sidebarLifecycle.showToast(message, action),
    onUnassignChat: (conversationId, previousProjectId) => {
      const sourcePanel = sidebarLifecycle.getPanel();
      sidebarLifecycle.showToast('Removed from project', {
        label: 'Undo',
        onAction: () => {
          void handleUndoMoveChat(conversationId, null, previousProjectId).catch(showMoveError);
        }
      });
      void handleMoveChat(conversationId, null).catch((error) => {
        if (sidebarLifecycle.getPanel() === sourcePanel) showMoveError(error);
      });
    }
  });

  const sidebarLifecycle = createSidebarLifecycle({
    doc,
    win,
    state,
    isDisposed: () => disposed,
    isStateReady: () => stateReady,
    loadInitialState,
    getSyncStatus: () => syncStatus,
    projectActions: {
      onSaveProject: handleSaveProject,
      onToggleProjectPin: handleToggleProjectPin,
      onToggleProjectExpand: handleToggleProjectExpand,
      onDeleteProject: handleDeleteProject,
      onReorderProject: handleReorderProject,
      onNewChatInProject: (projectId) => newChatCoordinator.handleNewChatInProject(projectId),
      onCancelPendingNewChat: () => newChatCoordinator.clearPendingNewChat()
    },
    chatActions: {
      onOpenChat: (conversationId, fallbackHref) => {
        deletedChatOpenTracker.recordOpenChatAttempt(conversationId);
        navigateToNativeConversation(conversationId, fallbackHref);
      },
      onRemoveChatFromProject: async (conversationId) => { await handleMoveChat(conversationId, null); },
      onMoveChatToProject: async (conversationId, projectId) => { await handleMoveChat(conversationId, projectId); },
      onUndoMoveChat: handleUndoMoveChat,
      canRunNativeChatAction: (conversationId) => nativeChatSync.canRunNativeChatAction(conversationId),
      onNativeChatAction: (conversationId, action) => nativeChatSync.handleNativeChatAction(conversationId, action)
    },
    syncActions: {
      getSyncStatus: () => syncStatus,
      onSyncNow: handleSyncNow,
      onConnectGoogleDrive: handleConnectGoogleDrive,
      onDisconnectGoogleDrive: handleDisconnectGoogleDrive
    },
    preferenceActions: {
      onToggleCollapse: handleToggleCollapse,
      onToggleIconMotion: handleToggleIconMotion,
      getResponseFoldingEnabled: () => responseFoldingEnabled,
      onToggleResponseFolding: handleToggleResponseFolding
    },
    onSyncUrl: () => newChatCoordinator.syncActiveConversationFromUrl(),
    onSparkSurface: () => {
      newChatCoordinator.clearPendingNewChat();
      deletedChatOpenTracker.clear();
      nativeChatSync.clearUnreadTracking();
      nativeChatSync.resetSilentDeleteTracking();
    },
    onEnsureChatsList: () => nativeChatSync.ensureChatsList(),
    onDetachChatsList: () => nativeChatSync.detachChatsList(),
    onSyncNativeChats: () => nativeChatSync.syncNativeChatsFromDom(),
    onApplyNativeVisibility: () => nativeChatSync.applyNativeChatVisibility(),
    onSyncPendingNewChat: () => newChatCoordinator.syncPendingNewChatProject(),
    onClearDragFeedback: () => dragCoordinator.clearDragFeedback(),
    onNativeMenuMoveChat: handleNativeMenuMoveChat,
    hasPendingDeletedChatCheck: () => deletedChatOpenTracker.hasPending(),
    onAfterPanelRender: () => deletedChatOpenTracker.reconcileAfterRender(),
    runStage
  });

  function installNativeHideStyle() {
    if (doc.getElementById(NATIVE_HIDE_STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = NATIVE_HIDE_STYLE_ID;
    style.textContent = `
      [${HIDDEN_ATTR}="true"] { display: none !important; }
      [${DRAG_SOURCE_ATTR}="true"] { opacity: 0.45; }
      [${DROP_UNASSIGN_ATTR}="true"] {
        box-shadow: inset 0 0 0 1.5px rgb(128 128 128 / .65);
        border-radius: 16px;
        corner-shape: superellipse(1.4);
      }
    `;
    doc.documentElement.appendChild(style);
  }

  // 监听 storage 变更，保证多标签页、云同步与备份恢复后状态实时同步。
  function installStorageSync() {
    if (!storageChanged?.addListener || storageListener) return;
    storageListener = (changes, area) => {
      if (disposed || area !== 'local') return;
      if (changes[RESPONSE_FOLDING_ENABLED_KEY]) {
        responseFoldingEnabled = changes[RESPONSE_FOLDING_ENABLED_KEY].newValue !== false;
        sidebarLifecycle.getPanel()?.syncResponseFolding(responseFoldingEnabled);
      }
      if (changes[REVIEW_PROMPT_STORAGE_KEY] && closeReviewPromptCard) {
        const next = changes[REVIEW_PROMPT_STORAGE_KEY].newValue as { dismissedPermanently?: boolean; outcome?: unknown } | undefined;
        if (next?.dismissedPermanently === true || next?.outcome != null) {
          closeReviewPromptCard();
          closeReviewPromptCard = null;
        }
      }
      if (changes[SYNC_LOCAL_META_KEY]) {
        const meta = changes[SYNC_LOCAL_META_KEY].newValue as SyncLocalMeta | undefined;
        if (meta?.status) updateSyncStatus(meta.status);
      }
      if (!changes[STORAGE_KEY]) return;
      const next = changes[STORAGE_KEY].newValue as StoredState | undefined;
      if (!next) return;
      stateReady = true;
      storageSyncSeq += 1;
      applyCommittedState(next);
      pruneExpandedProjectIds();
      nativeChatSync.applyNativeChatVisibility();
      sidebarLifecycle.getPanel()?.render(state);
    };
    storageChanged.addListener(storageListener);
  }

  function installLifecycleRescans() {
    win.addEventListener('pageshow', () => sidebarLifecycle.scheduleRescan(0), { signal });
    win.addEventListener('focus', () => {
      sidebarLifecycle.scheduleRescan(0);
      requestSyncIfStale();
    }, { signal });
    win.addEventListener('online', () => requestSyncIfStale(true), { signal });
    doc.addEventListener('visibilitychange', () => {
      updateDrivePolling();
      if (doc.visibilityState === 'visible') {
        if (!reviewPromptCheckedInSession) scheduleReviewPromptCheck(2500);
        sidebarLifecycle.scheduleRescan(0);
        requestSyncIfStale();
      }
    }, { signal });
  }

  async function start(): Promise<void> {
    if (started || disposed) return;
    started = true;
    doc.documentElement.setAttribute('data-gp-build', buildMarker);

    installNativeHideStyle();
    installStorageSync();
    await Promise.all([loadInitialState(), loadResponseFoldingPreference()]);
    if (disposed) return;

    sidebarLifecycle.observeDocumentForSidebar();
    installLifecycleRescans();
    runStage('responseFolding', () => {
      disposeResponseFolding = initGeminiResponseFolding({ sendMessage });
    });
    runStage('prompts', () => {
      promptStoreInstance = createPromptStore({ sendMessage, storageChanged });
      promptStoreInstance.onUsage = () => scheduleReviewPromptCheck(2000);
      promptsHandle = prompts.bootstrap({ store: promptStoreInstance });
    });
    scheduleReviewPromptCheck(4000);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    lifecycleController.abort();

    if (storageListener && storageChanged?.removeListener) {
      storageChanged.removeListener(storageListener);
    }
    storageListener = null;

    if (drivePollTimer !== null) {
      win.clearInterval(drivePollTimer);
      drivePollTimer = null;
    }
    if (reviewPromptTimer !== null) {
      win.clearTimeout(reviewPromptTimer);
      reviewPromptTimer = null;
    }
    closeReviewPromptCard?.();
    closeReviewPromptCard = null;

    newChatCoordinator.dispose();
    deletedChatOpenTracker.dispose();
    dragCoordinator.dispose();
    sidebarLifecycle.dispose();
    nativeChatSync.dispose();
    promptsHandle?.dispose();
    promptsHandle = null;
    promptStoreInstance?.dispose();
    promptStoreInstance = null;
    if (disposeResponseFolding) {
      disposeResponseFolding();
      disposeResponseFolding = null;
    } else {
      disposeGeminiResponseFolding();
    }

    pendingProjectPins.clear();
    pendingProjectReorders.length = 0;
    pendingChatMoves.clear();
    doc.getElementById(NATIVE_HIDE_STYLE_ID)?.remove();
    doc.getElementById('gp-review-prompt-host')?.remove();
    doc.documentElement.removeAttribute('data-gp-build');
  }

  function getStateSnapshot(): Readonly<RuntimeState> {
    return {
      projects: state.projects.map((project) => ({ ...project })),
      chatIndex: new Map(Array.from(state.chatIndex.entries(), ([id, ref]) => [id, { ...ref }])),
      expandedProjectIds: new Set(state.expandedProjectIds),
      nativeConversationIds: new Set(state.nativeConversationIds),
      unreadConversationIds: new Set(state.unreadConversationIds),
      activeConversationId: state.activeConversationId,
      uiPrefs: { ...state.uiPrefs }
    };
  }

  return {
    start,
    dispose,
    getStateSnapshot,
    rescanNow: () => sidebarLifecycle.rescanSidebar()
  };
}
