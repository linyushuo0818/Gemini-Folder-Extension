import {
  extractGeminiAccountEmailFromDom,
  getGeminiAccountRouteIndex,
  getScopeKeySet,
  isValidAccountScopeId,
  type ScopeKeySet,
  waitForGeminiAccountEmail
} from '../../shared/accountScope';
import { exportAllData, triggerImport } from '../../shared/backup';
import { t } from '../../shared/i18n';
import { FEEDBACK_URL, resolveReviewUrl, REVIEW_PROMPT_STORAGE_KEY } from '../../shared/reviewPrompt';
import { createEmptyState, isSafeId } from '../../shared/storage';
import { CloudSyncStatus, createDefaultSyncStatus, SyncLocalMeta } from '../../shared/sync';
import type {
  AccountUiState,
  BackgroundRequest,
  BackgroundResponse,
  ChatRef,
  LegacyDriveAction,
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
  getObservedResponseCount,
  initGeminiResponseFolding,
  isResponseFoldingEnabled,
  RESPONSE_FOLDING_ENABLED_KEY,
  type ResponseFoldingAccountContext,
  setAllResponsesFolded,
  setResponseFoldingAccountContext,
  setResponseFoldingEnabled
} from '../gemini/responseFolding';
import {
  type PendingChatMoveOverlay,
  type PendingPinOverlay,
  type PendingProjectReorderOverlay,
  projectOptimisticState
} from '../optimisticState';
import * as prompts from '../prompts';
import {
  createPromptStore,
  type PromptAccountContext,
  type PromptStore,
  type StorageChangedEventLike
} from '../prompts/store';
import { prefersReducedMotion } from '../ui/motion';
import { createConversationOutline, type ConversationOutlineHandle } from '../ui/conversationOutline';
import { createQuickSearchPalette, type QuickSearchPalette } from '../ui/quickSearchPalette';
import type { ConnectGoogleDriveResult, LegacyDriveChoiceResponse } from '../ui/projectsPanel';
import { showReviewPromptCard } from '../ui/reviewPromptCard';
import { createDeletedChatOpenTracker } from './deletedChatOpenTracker';
import { createDragCoordinator, DRAG_SOURCE_ATTR, DROP_UNASSIGN_ATTR } from './dragCoordinator';
import { createNativeChatSync, HIDDEN_ATTR } from './nativeChatSync';
import { createNewChatCoordinator } from './newChatCoordinator';
import { createSidebarLifecycle, type ProjectsPanelHandle } from './sidebarLifecycle';

const DRIVE_POLL_INTERVAL_MS = 15_000;
const ACCOUNT_DETECT_TIMEOUT_MS = 2500;
const ACCOUNT_DETECT_POLL_MS = 100;
const SCOPE_REQUEST_TIMEOUT_MS = 4000;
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
  accountDetectTimeoutMs?: number;
  accountDetectPollMs?: number;
  requestTimeoutMs?: number;
  onReloadPage?: () => void;
}

export interface ContentRuntime extends Disposable {
  start(): Promise<void>;
  getStateSnapshot(): Readonly<RuntimeState>;
  getAccountState(): Readonly<AccountUiState>;
  rescanNow(): void;
}

type AccountResolveTrigger = 'init' | 'route_slot_change' | 'avatar_change' | 'retry';

export function createContentRuntime(deps: ContentRuntimeDeps = {}): ContentRuntime {
  const doc = deps.doc ?? document;
  const win = deps.win ?? window;
  const sendMessage = deps.sendMessage ?? ((message: BackgroundRequest) => runtimeSendMessage<BackgroundResponse>(message));
  const now = deps.now ?? (() => Date.now());
  const buildMarker = deps.buildMarker ?? (getWebext()?.runtime?.getManifest?.()?.version || '2.0.7');
  const storageChanged = deps.storageChanged !== undefined
    ? deps.storageChanged
    : (getWebext()?.storage?.onChanged ?? null);
  const accountDetectTimeoutMs = deps.accountDetectTimeoutMs ?? ACCOUNT_DETECT_TIMEOUT_MS;
  const accountDetectPollMs = deps.accountDetectPollMs ?? ACCOUNT_DETECT_POLL_MS;
  const requestTimeoutMs = deps.requestTimeoutMs ?? SCOPE_REQUEST_TIMEOUT_MS;
  const reloadPage = deps.onReloadPage ?? (() => win.location.reload());

  const lifecycleController = new AbortController();
  const { signal } = lifecycleController;

  const state: RuntimeState = {
    projects: [],
    chatIndex: new Map(),
    expandedProjectIds: new Set(),
    nativeConversationIds: new Set(),
    unreadConversationIds: new Set(),
    activeConversationId: getConversationId(win.location.href),
    uiPrefs: createEmptyState().uiPrefs
  };

  let started = false;
  let disposed = false;
  let stateReady = false;
  let accountUiState: AccountUiState = { status: 'resolving' };
  let activeEmail: string | null = null;
  let activeScopeKey: string | null = null;
  let activeScopeKeys: ScopeKeySet | null = null;
  let accountContextGeneration = 0;
  let accountAbortController: AbortController | null = null;
  let currentRouteIndex = getGeminiAccountRouteIndex(win.location.href);
  // 纯内存槽位记忆：仅在聊天列表与账号一致后记录槽位对应的已确认邮箱，用于解决 A -> B -> A 与头像先到的排除条件问题。
  const slotEmailMemory = new Map<string, string>();
  // 跨槽位切号尚未确认新邮箱前持续保留排除约束，防止 Try again 或 unavailable 自动重查误确认旧账号。
  let pendingSlotSwitchExclusion: {
    fromRouteIndex: string;
    targetRouteIndex: string;
    excludedEmail: string;
  } | null = null;
  let activeConnectAttempt: { email: string; attemptId: string } | null = null;
  let detectionFailureCount = 0;
  let accountDomObserver: MutationObserver | null = null;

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
  let quickSearchPalette: QuickSearchPalette | null = null;
  let conversationOutline: ConversationOutlineHandle | null = null;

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
    sidebarLifecycle.showToast(t('toastMoveFailed', 'Could not move chat. Please try again.'));
  }

  function isAccountConfirmed(): boolean {
    return accountUiState.status === 'resolved' && Boolean(activeEmail) && Boolean(activeScopeKey);
  }

  function buildPromptAccountContext(): PromptAccountContext {
    if (accountUiState.status === 'resolved' && activeScopeKeys) {
      return {
        status: 'resolved',
        email: accountUiState.email,
        scopeKey: accountUiState.scopeKey,
        promptsKey: activeScopeKeys.promptsKey
      };
    }
    if (accountUiState.status === 'unavailable') {
      return { status: 'unavailable', canReload: accountUiState.canReload };
    }
    return { status: 'resolving' };
  }

  function buildResponseFoldingAccountContext(): ResponseFoldingAccountContext {
    if (accountUiState.status === 'resolved' && activeScopeKeys) {
      return {
        status: 'resolved',
        email: accountUiState.email,
        scopeKey: accountUiState.scopeKey,
        responseFoldsKey: activeScopeKeys.responseFoldsKey
      };
    }
    if (accountUiState.status === 'unavailable') {
      return { status: 'unavailable' };
    }
    return { status: 'resolving' };
  }

  function pushAccountContextToConsumers() {
    sidebarLifecycle.getPanel()?.setAccountState(accountUiState);
    promptStoreInstance?.setAccountContext(buildPromptAccountContext());
    setResponseFoldingAccountContext(buildResponseFoldingAccountContext());
  }

  function cancelPendingDriveConnectAttempts() {
    const cancelledIds = new Set<string>();
    const panel = sidebarLifecycle.getPanel();
    const modalAttempt = panel?.getActiveLegacyDriveAttempt();
    if (modalAttempt) {
      panel?.closeLegacyDriveModal();
      cancelledIds.add(modalAttempt.attemptId);
      void sendMessage({
        type: 'connectGoogleDrive',
        detectedEmail: modalAttempt.email,
        legacyDriveAction: 'cancel',
        connectAttemptId: modalAttempt.attemptId
      }).catch(() => undefined);
    }
    if (activeConnectAttempt && !cancelledIds.has(activeConnectAttempt.attemptId)) {
      const pending = activeConnectAttempt;
      void sendMessage({
        type: 'connectGoogleDrive',
        detectedEmail: pending.email,
        legacyDriveAction: 'cancel',
        connectAttemptId: pending.attemptId
      }).catch(() => undefined);
    }
    activeConnectAttempt = null;
  }

  function clearRuntimeAccountData(
    nextUiState: AccountUiState,
    options: { preservePendingOpenChat?: boolean } = {}
  ) {
    const prevScopeKey = activeScopeKey;
    cancelPendingDriveConnectAttempts();
    stateReady = false;
    activeEmail = null;
    activeScopeKey = null;
    activeScopeKeys = null;
    accountUiState = nextUiState;
    committedProjects = [];
    committedChatIndex = new Map();
    pendingProjectPins.clear();
    pendingProjectReorders.length = 0;
    pendingChatMoves.clear();
    state.projects = [];
    state.chatIndex = new Map();
    state.expandedProjectIds = new Set();
    state.nativeConversationIds = new Set();
    state.unreadConversationIds = new Set();
    syncStatus = createDefaultSyncStatus(true, false);
    updateDrivePolling();

    newChatCoordinator.clearPendingNewChat();
    if (!options.preservePendingOpenChat) {
      deletedChatOpenTracker.clear();
    }
    dragCoordinator.clearDragFeedback();
    nativeChatSync.onAccountContextChanged(null, prevScopeKey);
    quickSearchPalette?.close(false);
    conversationOutline?.setVisible(false);
    sidebarLifecycle.getPanel()?.closeAllOverlays();
    sidebarLifecycle.getPanel()?.setSyncStatus(syncStatus);
    pushAccountContextToConsumers();
    sidebarLifecycle.getPanel()?.render(state);
  }

  function sendScopedMessage(message: BackgroundRequest): Promise<BackgroundResponse> {
    if (!activeEmail) {
      return Promise.resolve({ ok: false, error: 'Google account could not be confirmed.' });
    }
    if (message.type === 'updateReviewPrompt' || message.type === 'setResponseFoldingEnabled') {
      return sendMessage(message);
    }
    return sendMessage({ ...message, detectedEmail: activeEmail });
  }

  function persistExpandedProjectsForScope(email: string, ids: Set<string>) {
    void sendMessage({
      type: 'setExpandedProjects',
      detectedEmail: email,
      projectIds: Array.from(ids)
    }).catch(() => undefined);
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
    if (changed && activeEmail) {
      persistExpandedProjectsForScope(activeEmail, state.expandedProjectIds);
    }
  }

  function isReviewPromptUiBusy(): boolean {
    return Boolean(
      sidebarLifecycle.hasActiveOverlay() ||
      prompts.isUiOpen() ||
      quickSearchPalette?.isOpen() ||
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
    if (
      disposed ||
      reviewPromptCheckedInSession ||
      reviewPromptInFlight ||
      !stateReady ||
      !isAccountConfirmed() ||
      doc.visibilityState !== 'visible'
    ) {
      return;
    }
    if (isReviewPromptUiBusy()) {
      scheduleReviewPromptCheck(6000);
      return;
    }

    const reqGen = accountContextGeneration;
    reviewPromptInFlight = true;
    let response: BackgroundResponse;
    try {
      response = await sendScopedMessage({ type: 'claimReviewPrompt' });
    } catch {
      return;
    } finally {
      reviewPromptInFlight = false;
    }
    if (disposed || reqGen !== accountContextGeneration || !response.ok || !response.shouldShowReviewPrompt) return;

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
    if (
      disposed ||
      !isAccountConfirmed() ||
      !syncStatus.enabled ||
      !syncStatus.available ||
      syncStatus.state === 'auth_expired'
    ) {
      return;
    }
    const reqGen = accountContextGeneration;
    const reqScope = activeScopeKey;
    void sendScopedMessage({ type: 'syncIfStale', ...(bypassBackoff ? { bypassBackoff: true } : {}) })
      .then((response) => {
        if (!disposed && reqGen === accountContextGeneration && reqScope === activeScopeKey && response.syncStatus) {
          updateSyncStatus(response.syncStatus);
        }
      })
      .catch(() => undefined);
  }

  function updateDrivePolling() {
    const shouldPoll =
      !disposed &&
      isAccountConfirmed() &&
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

  // 解析页面 Google 账号并加载作用域数据；新一轮导航或重试会立刻取代并中止旧轮次请求，绝不卡死在旧 in-flight。
  async function reconcileAccountContext(
    trigger: AccountResolveTrigger,
    previousRouteIndexForSwitch?: string
  ): Promise<void> {
    if (disposed) return;

    const gen = ++accountContextGeneration;
    accountAbortController?.abort();
    const controller = new AbortController();
    accountAbortController = controller;

    const nextRouteIndex = getGeminiAccountRouteIndex(win.location.href);
    const prevRouteIndex = previousRouteIndexForSwitch ?? currentRouteIndex;
    currentRouteIndex = nextRouteIndex;

    if (trigger === 'route_slot_change') {
      detectionFailureCount = 0;
    }

    // 跨槽位切号后，只要尚未确认新邮箱且未切回原槽位，Try again 与自动重查都必须持续保留旧邮箱排除，
    // 防止头像晚于 URL/聊天列表更新时误把 B 的聊天写进 A；切回原槽位时立刻解除排除以支持 A -> B -> A 恢复。
    if (pendingSlotSwitchExclusion && nextRouteIndex === pendingSlotSwitchExclusion.fromRouteIndex) {
      pendingSlotSwitchExclusion = null;
    }
    if (trigger === 'route_slot_change' && prevRouteIndex !== nextRouteIndex) {
      const prevSlotEmail = slotEmailMemory.get(prevRouteIndex) ?? null;
      const nextSlotEmail = slotEmailMemory.get(nextRouteIndex) ?? null;
      if (prevSlotEmail && prevSlotEmail !== nextSlotEmail) {
        pendingSlotSwitchExclusion = {
          fromRouteIndex: prevRouteIndex,
          targetRouteIndex: nextRouteIndex,
          excludedEmail: prevSlotEmail
        };
      } else if (pendingSlotSwitchExclusion) {
        pendingSlotSwitchExclusion = {
          ...pendingSlotSwitchExclusion,
          targetRouteIndex: nextRouteIndex
        };
      }
    }
    const excludedEmail =
      pendingSlotSwitchExclusion && nextRouteIndex !== pendingSlotSwitchExclusion.fromRouteIndex
        ? pendingSlotSwitchExclusion.excludedEmail
        : null;

    // 若当前已有旧作用域或尚未就绪，先切入 resolving 暂停读写与原生菜单注入。
    // 首次冷启动时保留 sessionStorage 中的跨重载删聊待检测意图，切号时则立刻清空。
    if (trigger === 'route_slot_change' || trigger === 'avatar_change' || !stateReady) {
      clearRuntimeAccountData({ status: 'resolving' }, { preservePendingOpenChat: trigger === 'init' });
    }

    let detectedEmail: string | null = null;
    try {
      detectedEmail = await waitForGeminiAccountEmail(accountDetectTimeoutMs, {
        doc,
        pollIntervalMs: accountDetectPollMs,
        ignoredEmail: excludedEmail,
        signal: controller.signal
      });
    } catch {
      detectedEmail = null;
    }

    if (disposed || gen !== accountContextGeneration || controller.signal.aborted) return;

    if (!detectedEmail) {
      detectionFailureCount += 1;
      clearRuntimeAccountData({ status: 'unavailable', canReload: detectionFailureCount >= 2 });
      return;
    }

    try {
      const scopeRes = await withTimeout(
        sendMessage({ type: 'resolveAccountScope', detectedEmail }),
        requestTimeoutMs
      );
      if (disposed || gen !== accountContextGeneration || controller.signal.aborted) return;
      if (!scopeRes.ok || !isValidAccountScopeId(scopeRes.scopeKey)) {
        throw new Error(!scopeRes.ok ? scopeRes.error : 'Invalid account scope.');
      }

      const scopeKey = scopeRes.scopeKey;
      const scopeKeys = getScopeKeySet(scopeKey);
      const expandedFromSession = Array.isArray(scopeRes.expandedProjectIds)
        ? scopeRes.expandedProjectIds.filter((id): id is string => isSafeId(id))
        : [];

      const [stateRes, syncRes] = await Promise.all([
        withTimeout(sendMessage({ type: 'getState', detectedEmail }), requestTimeoutMs),
        withTimeout(sendMessage({ type: 'getSyncStatus', detectedEmail }), requestTimeoutMs).catch(() => null)
      ]);
      if (disposed || gen !== accountContextGeneration || controller.signal.aborted) return;
      if (!stateRes.ok || !stateRes.state) {
        throw new Error(!stateRes.ok ? stateRes.error : 'Could not load account state.');
      }

      const prevScopeKey = activeScopeKey;
      detectionFailureCount = 0;
      pendingSlotSwitchExclusion = null;
      activeEmail = detectedEmail;
      activeScopeKey = scopeKey;
      activeScopeKeys = scopeKeys;
      accountUiState = { status: 'resolved', email: detectedEmail, scopeKey };
      state.expandedProjectIds = new Set(expandedFromSession);
      storageSyncSeq += 1;
      stateReady = true;

      if (syncRes?.syncStatus) {
        syncStatus = syncRes.syncStatus;
      } else {
        syncStatus = createDefaultSyncStatus(true, false);
      }

      applyCommittedState(stateRes.state);
      pruneExpandedProjectIds();
      nativeChatSync.onAccountContextChanged(scopeKey, prevScopeKey);
      sidebarLifecycle.getPanel()?.setSyncStatus(syncStatus);
      pushAccountContextToConsumers();
      conversationOutline?.refresh();
      updateDrivePolling();
      sidebarLifecycle.scheduleRescan(0);
      requestSyncIfStale();
    } catch (error) {
      if (disposed || gen !== accountContextGeneration || controller.signal.aborted) return;
      console.warn('[gemini-projects] account scope resolution failed', error);
      detectionFailureCount += 1;
      clearRuntimeAccountData({ status: 'unavailable', canReload: detectionFailureCount >= 2 });
    }
  }

  function handleRetryAccount() {
    if (disposed) return;
    void reconcileAccountContext('retry');
  }

  function checkAvatarAccountMutation() {
    if (disposed) return;
    const domEmail = extractGeminiAccountEmailFromDom(doc);
    if (!domEmail) return;

    if (accountUiState.status === 'resolved') {
      if (domEmail !== activeEmail) {
        void reconcileAccountContext('avatar_change');
      }
      return;
    }

    if (accountUiState.status === 'unavailable') {
      // 跨槽位切号尚未看到新邮箱时，忽略仍指向旧槽位被排除邮箱的 DOM 变动，避免误确认旧账号。
      const liveRouteIndex = getGeminiAccountRouteIndex(win.location.href);
      if (
        pendingSlotSwitchExclusion &&
        liveRouteIndex !== pendingSlotSwitchExclusion.fromRouteIndex &&
        domEmail === pendingSlotSwitchExclusion.excludedEmail
      ) {
        return;
      }
      // 之前识别失败或被旧槽位排除时，一旦 DOM 出现有效非排除账号锚点自动恢复。
      void reconcileAccountContext('avatar_change');
    }
  }

  function installAccountDomObserver() {
    if (accountDomObserver || !doc.body) return;
    const Observer = doc.defaultView?.MutationObserver ?? globalThis.MutationObserver;
    if (!Observer) return;
    accountDomObserver = new Observer(() => {
      checkAvatarAccountMutation();
    });
    accountDomObserver.observe(doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-label', 'title', 'href']
    });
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
    const reqGen = accountContextGeneration;
    const response = await sendScopedMessage({ type: 'syncNow' });
    if (reqGen === accountContextGeneration && response.syncStatus) updateSyncStatus(response.syncStatus);
    if (!response.ok) throw new Error(response.error);
    return response.syncStatus ?? syncStatus;
  }

  async function handleConnectGoogleDrive(): Promise<ConnectGoogleDriveResult> {
    const reqGen = accountContextGeneration;
    const reqEmail = activeEmail;
    if (!reqEmail) throw new Error('Google account could not be confirmed.');

    const attemptId =
      typeof globalThis.crypto?.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `conn_${now()}_${++optimisticSeq}`;
    activeConnectAttempt = { email: reqEmail, attemptId };

    let response: BackgroundResponse;
    try {
      response = await sendMessage({
        type: 'connectGoogleDrive',
        detectedEmail: reqEmail,
        connectAttemptId: attemptId
      });
    } finally {
      if (activeConnectAttempt?.attemptId === attemptId) {
        activeConnectAttempt = null;
      }
    }

    if (disposed || reqGen !== accountContextGeneration || activeEmail !== reqEmail) {
      // 连接返回时若已切号，立刻按同一 attemptId 发送非阻塞取消并丢弃响应。
      void sendMessage({
        type: 'connectGoogleDrive',
        detectedEmail: reqEmail,
        legacyDriveAction: 'cancel',
        connectAttemptId: response.ok && response.connectAttemptId ? response.connectAttemptId : attemptId
      }).catch(() => undefined);
      throw new Error('Google account changed during connection. Please try again.');
    }
    if (response.syncStatus) updateSyncStatus(response.syncStatus);
    if (!response.ok) throw new Error(response.error);
    return {
      ...(response.syncStatus ?? syncStatus),
      ...(response.needsLegacyDriveChoice ? { needsLegacyDriveChoice: true } : {}),
      ...(response.connectAttemptId ? { connectAttemptId: response.connectAttemptId } : { connectAttemptId: attemptId }),
      ...(response.accountEmail ? { accountEmail: response.accountEmail } : { accountEmail: reqEmail })
    };
  }

  async function handleResolveLegacyDriveChoice(
    email: string,
    action: LegacyDriveAction,
    attemptId: string
  ): Promise<LegacyDriveChoiceResponse> {
    const reqGen = accountContextGeneration;
    const response = await sendMessage({
      type: 'connectGoogleDrive',
      detectedEmail: email,
      legacyDriveAction: action,
      connectAttemptId: attemptId
    });
    const isSameAccount = !disposed && reqGen === accountContextGeneration && activeEmail === email;
    if (!isSameAccount) {
      return {
        ok: false,
        error: 'Google account changed during connection. Please try again.',
        status: syncStatus,
        staleAttempt: true
      };
    }
    if (response.syncStatus) {
      updateSyncStatus(response.syncStatus);
    }
    if (response.ok) {
      return {
        ok: true,
        status: response.syncStatus ?? syncStatus,
        ...(response.staleAttempt ? { staleAttempt: true } : {})
      };
    }
    return {
      ok: false,
      error: response.error,
      status: response.syncStatus ?? syncStatus,
      ...(response.needsLegacyDriveChoice ? { needsLegacyDriveChoice: true } : {}),
      ...(response.connectAttemptId ? { connectAttemptId: response.connectAttemptId } : {}),
      ...(response.staleAttempt ? { staleAttempt: true } : {})
    };
  }

  async function handleDisconnectGoogleDrive(): Promise<CloudSyncStatus> {
    const reqGen = accountContextGeneration;
    const response = await sendScopedMessage({ type: 'disconnectGoogleDrive' });
    if (reqGen === accountContextGeneration && response.syncStatus) updateSyncStatus(response.syncStatus);
    if (!response.ok) throw new Error(response.error);
    return response.syncStatus ?? syncStatus;
  }

  async function handleBackup(): Promise<void> {
    const reqGen = accountContextGeneration;
    const email = activeEmail;
    if (!email) throw new Error('Google account could not be confirmed.');
    await exportAllData({
      detectedEmail: email,
      sendMessage,
      isStillValid: () => !disposed && reqGen === accountContextGeneration && activeEmail === email
    });
  }

  function handleRestore(onComplete: (result: { success: boolean; message: string }) => void): void {
    const reqGen = accountContextGeneration;
    const email = activeEmail;
    if (!email) {
      onComplete({ success: false, message: 'Google account could not be confirmed.' });
      return;
    }
    triggerImport(onComplete, {
      detectedEmail: email,
      sendMessage,
      isStillValid: () => !disposed && reqGen === accountContextGeneration && activeEmail === email
    });
  }

  async function handleSaveProject(project: Project, editing: boolean) {
    if (!isAccountConfirmed()) throw new Error('Google account could not be confirmed.');
    const reqGen = accountContextGeneration;
    const beforeStorageSeq = storageSyncSeq;
    const response = await sendScopedMessage({ type: 'upsertProject', project, editing });
    if (!response.ok) throw new Error(response.error);
    if (disposed || reqGen !== accountContextGeneration) return;
    if (response.state && storageSyncSeq === beforeStorageSeq) {
      applyCommittedState(response.state);
      sidebarLifecycle.getPanel()?.render(state);
    }
    if (!editing) {
      scheduleReviewPromptCheck(2000);
    }
  }

  function handleToggleProjectExpand(projectId: string) {
    if (!isAccountConfirmed() || !activeEmail) return;
    state.activeConversationId = getConversationId(win.location.href);
    if (state.expandedProjectIds.has(projectId)) {
      state.expandedProjectIds.delete(projectId);
    } else {
      state.expandedProjectIds.add(projectId);
    }
    persistExpandedProjectsForScope(activeEmail, state.expandedProjectIds);
    sidebarLifecycle.getPanel()?.render(state);
  }

  async function handleToggleProjectPin(projectId: string, isPinned: boolean) {
    if (!isAccountConfirmed()) throw new Error('Google account could not be confirmed.');
    const reqGen = accountContextGeneration;
    const token = ++optimisticSeq;
    const beforeStorageSeq = storageSyncSeq;
    pendingProjectPins.set(projectId, { token, isPinned });
    reprojectState();
    sidebarLifecycle.getPanel()?.render(state);

    try {
      const response = await sendScopedMessage({ type: 'setProjectPinned', projectId, isPinned });
      if (!response.ok) throw new Error(response.error);
      // 仅当期间没有切号且没有更新的 storage.onChanged 到达时才用响应快照兜底。
      if (!disposed && reqGen === accountContextGeneration && response.state && storageSyncSeq === beforeStorageSeq) {
        committedProjects = response.state.projects;
        committedChatIndex = new Map(Object.entries(response.state.chatIndex));
      }
    } finally {
      if (pendingProjectPins.get(projectId)?.token === token) {
        pendingProjectPins.delete(projectId);
      }
      if (!disposed && reqGen === accountContextGeneration) {
        reprojectState();
        sidebarLifecycle.getPanel()?.render(state);
      }
    }
  }

  async function handleReorderProject(intent: ProjectReorderIntent) {
    if (!isAccountConfirmed()) return;
    const reqGen = accountContextGeneration;
    const token = ++optimisticSeq;
    const beforeStorageSeq = storageSyncSeq;
    pendingProjectReorders.push({ token, ...intent });
    reprojectState();
    sidebarLifecycle.getPanel()?.render(state);

    try {
      const response = await sendScopedMessage({
        type: 'reorderProject',
        projectId: intent.projectId,
        targetProjectId: intent.targetProjectId,
        position: intent.position,
        pinnedGroup: intent.pinnedGroup
      });
      if (!response.ok) throw new Error(response.error);
      if (!disposed && reqGen === accountContextGeneration && response.state && storageSyncSeq === beforeStorageSeq) {
        committedProjects = response.state.projects;
        committedChatIndex = new Map(Object.entries(response.state.chatIndex));
      }
    } finally {
      const index = pendingProjectReorders.findIndex((entry) => entry.token === token);
      if (index !== -1) {
        pendingProjectReorders.splice(index, 1);
      }
      if (!disposed && reqGen === accountContextGeneration) {
        reprojectState();
        sidebarLifecycle.getPanel()?.render(state);
      }
    }
  }

  function handleToggleCollapse(collapsed: boolean) {
    state.uiPrefs.projectsCollapsed = collapsed;
    if (isAccountConfirmed()) {
      sendScopedMessage({ type: 'updateUiPrefs', prefs: { projectsCollapsed: collapsed } }).catch(() => undefined);
    }
    sidebarLifecycle.getPanel()?.render(state);
  }

  function handleToggleIconMotion(enabled: boolean) {
    state.uiPrefs.iconMotionEnabled = enabled;
    if (isAccountConfirmed()) {
      sendScopedMessage({ type: 'updateUiPrefs', prefs: { iconMotionEnabled: enabled } }).catch(() => undefined);
    }
    sidebarLifecycle.getPanel()?.render(state);
  }

  function handleToggleResponseFolding(enabled: boolean) {
    responseFoldingEnabled = enabled;
    sidebarLifecycle.getPanel()?.syncResponseFolding(enabled);
    conversationOutline?.setVisible(enabled);
    void setResponseFoldingEnabled(enabled, sendMessage).catch(() => undefined);
  }

  async function handleDeleteProject(projectId: string) {
    if (!isAccountConfirmed() || !activeEmail) return;
    const reqGen = accountContextGeneration;
    const reqEmail = activeEmail;
    const beforeStorageSeq = storageSyncSeq;
    const response = await sendScopedMessage({ type: 'deleteProject', projectId });
    if (disposed || reqGen !== accountContextGeneration || !response.ok || !response.state) return;
    if (newChatCoordinator.getPendingProjectId() === projectId) newChatCoordinator.clearPendingNewChat();
    if (storageSyncSeq === beforeStorageSeq) {
      applyCommittedState(response.state);
    }
    if (state.expandedProjectIds.delete(projectId)) {
      persistExpandedProjectsForScope(reqEmail, state.expandedProjectIds);
    }
    nativeChatSync.applyNativeChatVisibility();
    sidebarLifecycle.getPanel()?.render(state);
    sidebarLifecycle.showToast(t('toastProjectDeleted', 'Project deleted — chats remain in Gemini'));
  }

  async function handleMoveChat(
    conversationId: string,
    projectId: string | null,
    expectedCurrentProjectId?: string | null,
    fallbackMetadata?: NativeChatMetadata
  ): Promise<{ conflict?: boolean }> {
    if (!isAccountConfirmed()) throw new Error('Google account could not be confirmed.');
    const reqGen = accountContextGeneration;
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
      const response = await sendScopedMessage({
        type: 'moveChat',
        conversationId,
        projectId,
        metadata,
        ...(expectedCurrentProjectId !== undefined ? { expectedCurrentProjectId } : {})
      });
      if (!response.ok) throw new Error(response.error);
      if (!disposed && reqGen === accountContextGeneration && response.state && storageSyncSeq === beforeStorageSeq) {
        committedProjects = response.state.projects;
        committedChatIndex = new Map(Object.entries(response.state.chatIndex));
      }
      if (response.conflict) {
        return { conflict: true };
      }
      if (!disposed && reqGen === accountContextGeneration && projectId !== null) {
        scheduleReviewPromptCheck(6000);
      }
      return { conflict: false };
    } finally {
      if (pendingChatMoves.get(conversationId)?.token === token) {
        pendingChatMoves.delete(conversationId);
      }
      if (!disposed && reqGen === accountContextGeneration) {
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
    if (!isAccountConfirmed()) return;
    const localProjectId = state.chatIndex.get(conversationId)?.projectId ?? null;
    if (localProjectId !== expectedCurrentProjectId) {
      sidebarLifecycle.showToast(t('toastChatAlreadyMoved', 'Chat was already moved elsewhere'));
      return;
    }
    const result = await handleMoveChat(conversationId, restoreProjectId, expectedCurrentProjectId);
    if (result.conflict) {
      sidebarLifecycle.showToast(t('toastChatAlreadyMoved', 'Chat was already moved elsewhere'));
    }
  }

  function handleNativeMenuMoveChat(
    conversationId: string,
    projectId: string | null,
    sourcePanel: ProjectsPanelHandle | null
  ) {
    if (!isAccountConfirmed() || !nativeChatSync.isNativeConversationAllowed(conversationId)) return;
    const previousProjectId = state.chatIndex.get(conversationId)?.projectId ?? null;
    const targetProject = projectId ? state.projects.find((p) => p.id === projectId) : null;
    const message = targetProject
      ? t('toastMovedToProject', 'Moved to $1', targetProject.name)
      : t('toastRemovedFromProject', 'Removed from project');
    sidebarLifecycle.showToast(message, {
      label: t('actionUndo', 'Undo'),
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
    isAccountConfirmed,
    getSidebarRoot: () => sidebarLifecycle.getSidebarRoot(),
    isSidebarExpanded: (sidebar) => sidebarLifecycle.isExpandedSidebar(sidebar),
    sendMessage: sendScopedMessage,
    scheduleRescan: (delay) => sidebarLifecycle.scheduleRescan(delay),
    clearDragFeedback: () => dragCoordinator.clearDragFeedback(),
    isPendingChatMove: (conversationId) => pendingChatMoves.has(conversationId),
    onChatListSettled: () => {
      if (activeEmail) {
        slotEmailMemory.set(getGeminiAccountRouteIndex(win.location.href), activeEmail);
      }
    },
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
    isStateReady: () => stateReady && isAccountConfirmed(),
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
    getScopeKey: () => activeScopeKey,
    getContextVersion: () => accountContextGeneration,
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
        if (activeEmail) persistExpandedProjectsForScope(activeEmail, state.expandedProjectIds);
      }
    },
    onAssignNewChat: (conversationId, project, initialMetadata) => {
      const reqGen = accountContextGeneration;
      void handleMoveChat(conversationId, project.id, null, initialMetadata).then((result) => {
        if (disposed || reqGen !== accountContextGeneration || result.conflict !== false) return;
        sidebarLifecycle.showToast(t('toastAddedToProject', 'Added to $1', project.name), {
          label: t('actionUndo', 'Undo'),
          onAction: () => {
            void handleUndoMoveChat(conversationId, project.id, null).catch(showMoveError);
          }
        });
      }).catch(showMoveError);
    },
    onRenderPanel: () => sidebarLifecycle.getPanel()?.render(state),
    scheduleRescan: (delay) => sidebarLifecycle.scheduleRescan(delay),
    onUrlUpdated: (previousUrl, nextUrl) => {
      deletedChatOpenTracker.syncFromUrl(previousUrl, nextUrl);
      conversationOutline?.refresh();
    },
    onRouteSlotChanged: (previousUrl) => {
      const prevSlot = getGeminiAccountRouteIndex(previousUrl);
      void reconcileAccountContext('route_slot_change', prevSlot);
    },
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
    canDragNativeChat: (conversationId, link) => nativeChatSync.isNativeConversationAllowed(conversationId, link),
    canUnassignChat: () => isAccountConfirmed() && nativeChatSync.isNativeChatListConsistent(),
    onUnassignChat: (conversationId, previousProjectId) => {
      if (!isAccountConfirmed()) return;
      const sourcePanel = sidebarLifecycle.getPanel();
      sidebarLifecycle.showToast(t('toastRemovedFromProject', 'Removed from project'), {
        label: t('actionUndo', 'Undo'),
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
    loadInitialState: async () => {
      // 账号状态由 reconcileAccountContext 统一驱动，避免 rescanSidebar 重复触发无代次的加载。
    },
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
      canRunNativeChatAction: (conversationId) =>
        nativeChatSync.isNativeChatListConsistent() && nativeChatSync.canRunNativeChatAction(conversationId),
      onNativeChatAction: (conversationId, action) => nativeChatSync.handleNativeChatAction(conversationId, action)
    },
    syncActions: {
      getSyncStatus: () => syncStatus,
      onSyncNow: handleSyncNow,
      onConnectGoogleDrive: handleConnectGoogleDrive,
      onResolveLegacyDriveChoice: handleResolveLegacyDriveChoice,
      onDisconnectGoogleDrive: handleDisconnectGoogleDrive,
      onBackup: handleBackup,
      onRestore: handleRestore
    },
    preferenceActions: {
      onToggleCollapse: handleToggleCollapse,
      onToggleIconMotion: handleToggleIconMotion,
      getResponseFoldingEnabled: () => responseFoldingEnabled,
      onToggleResponseFolding: handleToggleResponseFolding
    },
    accountActions: {
      getAccountState: () => accountUiState,
      onRetryAccount: handleRetryAccount,
      onReloadPage: reloadPage
    },
    canEnhanceNativeChatMenu: () => isAccountConfirmed() && nativeChatSync.isNativeChatListConsistent(),
    canEnhanceNativeChatConversation: (conversationId, link) =>
      nativeChatSync.isNativeConversationAllowed(conversationId, link),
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

  // 监听当前账号作用域对应的 storage 变更，保证多标签页、云同步与备份恢复后状态实时同步。
  function installStorageSync() {
    if (!storageChanged?.addListener || storageListener) return;
    storageListener = (changes, area) => {
      if (disposed || area !== 'local') return;
      if (changes[RESPONSE_FOLDING_ENABLED_KEY]) {
        responseFoldingEnabled = changes[RESPONSE_FOLDING_ENABLED_KEY].newValue !== false;
        sidebarLifecycle.getPanel()?.syncResponseFolding(responseFoldingEnabled);
        conversationOutline?.setVisible(responseFoldingEnabled);
      }
      if (changes[REVIEW_PROMPT_STORAGE_KEY] && closeReviewPromptCard) {
        const next = changes[REVIEW_PROMPT_STORAGE_KEY].newValue as { dismissedPermanently?: boolean; outcome?: unknown } | undefined;
        if (next?.dismissedPermanently === true || next?.outcome != null) {
          closeReviewPromptCard();
          closeReviewPromptCard = null;
        }
      }
      if (!activeScopeKeys) return;
      if (changes[activeScopeKeys.syncMetaKey]) {
        const meta = changes[activeScopeKeys.syncMetaKey].newValue as SyncLocalMeta | undefined;
        if (meta?.status) updateSyncStatus(meta.status);
      }
      if (!changes[activeScopeKeys.projectsKey]) return;
      const next = changes[activeScopeKeys.projectsKey].newValue as StoredState | undefined;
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
    win.addEventListener('pageshow', () => {
      checkAvatarAccountMutation();
      sidebarLifecycle.scheduleRescan(0);
    }, { signal });
    win.addEventListener('focus', () => {
      checkAvatarAccountMutation();
      sidebarLifecycle.scheduleRescan(0);
      requestSyncIfStale();
    }, { signal });
    win.addEventListener('online', () => requestSyncIfStale(true), { signal });
    doc.addEventListener('visibilitychange', () => {
      updateDrivePolling();
      if (doc.visibilityState === 'visible') {
        checkAvatarAccountMutation();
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
    installAccountDomObserver();

    runStage('responseFolding', () => {
      disposeResponseFolding = initGeminiResponseFolding({
        sendMessage,
        accountContext: buildResponseFoldingAccountContext()
      });
    });
    runStage('prompts', () => {
      promptStoreInstance = createPromptStore({
        sendMessage,
        storageChanged,
        accountContext: buildPromptAccountContext(),
        onRetryAccount: handleRetryAccount,
        onReloadPage: reloadPage
      });
      promptStoreInstance.onUsage = () => scheduleReviewPromptCheck(2000);
      promptsHandle = prompts.bootstrap({ store: promptStoreInstance });
    });
    runStage('quickSearch', () => {
      quickSearchPalette = createQuickSearchPalette(doc, win, {
        getState: () => state,
        isAccountConfirmed,
        isBlockedByOtherModal: () =>
          Boolean(
            sidebarLifecycle.hasActiveOverlay() ||
            prompts.isUiOpen() ||
            doc.querySelector('[role="dialog"][aria-modal="true"]')
          ),
        onSelectProject: (projectId) => {
          if (!isAccountConfirmed() || !activeEmail) return;
          if (state.uiPrefs.projectsCollapsed) {
            handleToggleCollapse(false);
          }
          if (!state.expandedProjectIds.has(projectId)) {
            state.expandedProjectIds.add(projectId);
            persistExpandedProjectsForScope(activeEmail, state.expandedProjectIds);
            sidebarLifecycle.getPanel()?.render(state);
          }
        },
        onNewChatInProject: (projectId) => newChatCoordinator.handleNewChatInProject(projectId),
        onOpenChat: (conversationId, projectId, fallbackHref) => {
          if (projectId && activeEmail) {
            if (state.uiPrefs.projectsCollapsed) {
              handleToggleCollapse(false);
            }
            if (!state.expandedProjectIds.has(projectId)) {
              state.expandedProjectIds.add(projectId);
              persistExpandedProjectsForScope(activeEmail, state.expandedProjectIds);
              sidebarLifecycle.getPanel()?.render(state);
            }
          }
          deletedChatOpenTracker.recordOpenChatAttempt(conversationId);
          navigateToNativeConversation(conversationId, fallbackHref);
        },
        getFoldableCount: () => (responseFoldingEnabled ? getObservedResponseCount() : 0),
        onSetAllResponsesFolded: (collapsed) => {
          setAllResponsesFolded(collapsed);
          conversationOutline?.refresh();
        }
      });
    });
    runStage('conversationOutline', () => {
      conversationOutline = createConversationOutline({
        doc,
        win,
        isEnabled: () => responseFoldingEnabled && isAccountConfirmed()
      });
    });

    sidebarLifecycle.observeDocumentForSidebar();
    installLifecycleRescans();

    await Promise.all([
      reconcileAccountContext('init'),
      loadResponseFoldingPreference()
    ]);
    if (disposed) return;

    scheduleReviewPromptCheck(4000);
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    accountContextGeneration += 1;
    accountAbortController?.abort();
    accountAbortController = null;
    accountDomObserver?.disconnect();
    accountDomObserver = null;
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

    cancelPendingDriveConnectAttempts();
    newChatCoordinator.dispose();
    deletedChatOpenTracker.dispose();
    dragCoordinator.dispose();
    sidebarLifecycle.dispose();
    nativeChatSync.dispose();
    promptsHandle?.dispose();
    promptsHandle = null;
    quickSearchPalette?.dispose();
    quickSearchPalette = null;
    conversationOutline?.dispose();
    conversationOutline = null;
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
    slotEmailMemory.clear();
    pendingSlotSwitchExclusion = null;
    doc.getElementById(NATIVE_HIDE_STYLE_ID)?.remove();
    doc.documentElement.removeAttribute('data-gp-build');
  }

  return {
    start,
    getStateSnapshot: () => ({
      ...state,
      projects: [...state.projects],
      chatIndex: new Map(state.chatIndex),
      expandedProjectIds: new Set(state.expandedProjectIds),
      nativeConversationIds: new Set(state.nativeConversationIds),
      unreadConversationIds: new Set(state.unreadConversationIds),
      uiPrefs: { ...state.uiPrefs }
    }),
    getAccountState: () => accountUiState,
    rescanNow: () => sidebarLifecycle.rescanSidebar(),
    dispose
  };
}
