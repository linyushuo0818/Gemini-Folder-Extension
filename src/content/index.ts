import { BackgroundRequest, BackgroundResponse, ChatRef, NativeChatMetadata, Project, RuntimeState, StoredState } from '../shared/types';
import { createEmptyState, isSafeId, normalizeChatUrl, STORAGE_KEY } from '../shared/storage';
import { CloudSyncStatus, createDefaultSyncStatus, SYNC_LOCAL_META_KEY, SyncLocalMeta } from '../shared/sync';
import { runtimeSendMessage, webext } from '../shared/webext';
import {
  findChatRowElement,
  findChatsListContainer,
  findChatsSection,
  findSidebarRoot,
  getConversationId,
  getConversationIdFromChatRow,
  injectProjectsSection
} from './dom/anchors';
import { attachChatMenuEnhancer } from './dom/menus';
import { hasNativeChatKebab, NativeChatAction, triggerNativeChatAction } from './dom/nativeChatActions';
import { clearActiveDraggedChat, getActiveDraggedChat, setActiveDraggedChat } from './dom/dragState';
import { buildBlankNewChatUrl, findNativeNewChatTrigger, isNativeNewChatTriggerElement } from './dom/newChatTrigger';
import {
  isNativeChatInProgress,
  isNativeChatUnread,
  isRelevantUnreadMutation,
  UNREAD_OBSERVED_ATTRIBUTES
} from './dom/unread';
import {
  initGeminiResponseFolding,
  isResponseFoldingEnabled,
  RESPONSE_FOLDING_ENABLED_KEY,
  setResponseFoldingEnabled
} from './gemini/responseFolding';
import {
  PendingChatMoveOverlay,
  PendingPinOverlay,
  projectOptimisticState
} from './optimisticState';
import {
  clearPendingNewChatStorage,
  consumePendingNewChatStorage,
  evaluatePendingNewChatTransition,
  extractAppConversationId,
  extractUserSlot,
  isBlankNewChatUrl,
  PendingNewChatTarget,
  savePendingNewChatStorage
} from './pendingNewChat';
import * as prompts from './prompts';
import { findComposer } from './prompts/composer';
import { promptStore } from './prompts/store';
import { createProjectsPanel } from './ui/projectsPanel';
import { showReviewPromptCard } from './ui/reviewPromptCard';
import { FEEDBACK_URL, resolveReviewUrl, REVIEW_PROMPT_STORAGE_KEY } from '../shared/reviewPrompt';

const BUILD_MARKER = webext.runtime?.getManifest?.()?.version || '2.0.7';
const HIDDEN_ATTR = 'data-gp-native-hidden';
const DRAG_SOURCE_ATTR = 'data-gp-drag-source';
const DROP_UNASSIGN_ATTR = 'data-gp-drop-unassign';
const RESCAN_DELAY_MS = 350;
const PANEL_READY_RETRY_MS = 120;
const PANEL_READY_RETRY_LIMIT = 40;
const MIN_EXPANDED_SIDEBAR_WIDTH = 180;
const NEW_CHAT_NAV_TIMEOUT_MS = 1000;
const EXPANDED_PROJECTS_SESSION_KEY = 'gp_expanded_projects_v1';

function loadExpandedProjectIds(): Set<string> {
  try {
    const raw = window.sessionStorage?.getItem(EXPANDED_PROJECTS_SESSION_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === 'string' && isSafeId(id)));
  } catch {
    return new Set();
  }
}

function saveExpandedProjectIds(ids: Set<string>) {
  try {
    window.sessionStorage?.setItem(EXPANDED_PROJECTS_SESSION_KEY, JSON.stringify(Array.from(ids)));
  } catch {
    // 隐私模式或禁用 storage 时静默降级为纯内存态。
  }
}

const state: RuntimeState = {
  projects: [],
  chatIndex: new Map(),
  expandedProjectIds: loadExpandedProjectIds(),
  nativeConversationIds: new Set(),
  unreadConversationIds: new Set(),
  nativeChatsReady: false,
  activeConversationId: getConversationId(window.location.href),
  ui: {
    createModalOpen: false,
    contextMenuOpen: false,
    pendingMoveConversationId: null
  },
  uiPrefs: createEmptyState().uiPrefs
};

let panel: ReturnType<typeof createProjectsPanel> | null = null;
let panelHost: HTMLElement | null = null;
let sidebarRoot: HTMLElement | null = null;
let chatsList: HTMLElement | null = null;
let rootObserver: MutationObserver | null = null;
let sidebarObserver: MutationObserver | null = null;
let sidebarResizeObserver: ResizeObserver | null = null;
let lastObservedSidebarExpanded: boolean | null = null;
let chatsObserver: MutationObserver | null = null;
let rescanTimer: number | null = null;
let pendingPanelRetryCount = 0;
let chatMenuOverlayShadow: ShadowRoot | null = null;
let detachChatMenu: (() => void) | null = null;
let stateReady = false;
let stateLoading = false;
let scanPending = false;
let unassignZone: HTMLElement | null = null;
let nativeDragSource: HTMLElement | null = null;
const DRIVE_POLL_INTERVAL_MS = 15_000;
let drivePollTimer: number | null = null;
let syncStatus: CloudSyncStatus = createDefaultSyncStatus(true, false);
let committedProjects: Project[] = [];
let committedChatIndex = new Map<string, ChatRef>();
let storageSyncSeq = 0;
let optimisticSeq = 0;
const pendingProjectPins = new Map<string, PendingPinOverlay>();
const pendingChatMoves = new Map<string, PendingChatMoveOverlay>();
const confirmedNativeDeletes = new Map<string, number>();
// 仅内存态：追踪当前正在生成的对话，以及后台生成完成（无原生 unread 标记）后的未读状态。
const inProgressConversationIds = new Set<string>();
const latchedUnreadConversationIds = new Set<string>();
const CONFIRMED_DELETE_TTL_MS = 20_000;
let reviewPromptTimer: number | null = null;
let reviewPromptCheckedInSession = false;
let reviewPromptInFlight = false;
let closeReviewPromptCard: (() => void) | null = null;
let responseFoldingEnabled = true;
let pendingNewChatTarget: PendingNewChatTarget | null = null;
let pendingNewChatStorageChecked = false;
let pendingNewChatNeedsNativeBaseline = false;
const pendingNewChatNavTimers = new Set<number>();
let lastKnownUrl = window.location.href;
let lastHistoryNavClickAt = 0;

function applyCommittedState(next: StoredState) {
  committedProjects = next.projects;
  committedChatIndex = new Map(Object.entries(next.chatIndex));
  state.uiPrefs = next.uiPrefs;
  reprojectState();
  syncPendingNewChatProject();
}

function reprojectState() {
  const projected = projectOptimisticState(
    committedProjects,
    committedChatIndex,
    pendingProjectPins,
    pendingChatMoves
  );
  state.projects = projected.projects;
  state.chatIndex = projected.chatIndex;
}

function sendMessage(message: BackgroundRequest): Promise<BackgroundResponse> {
  return runtimeSendMessage<BackgroundResponse>(message);
}

async function bootstrap() {
  document.documentElement.setAttribute('data-gp-build', BUILD_MARKER);

  installNativeHideStyle();
  installStorageSync();
  await Promise.all([loadInitialState(), loadResponseFoldingPreference()]);
  installNativeDragHandlers();
  observeDocumentForSidebar();
  installLifecycleRescans();
  runStage('responseFolding', () => initGeminiResponseFolding());
  runStage('prompts', () => prompts.bootstrap());
  promptStore.onUsage = () => scheduleReviewPromptCheck(2000);
  scheduleReviewPromptCheck(4000);
}

function isReviewPromptUiBusy(): boolean {
  return Boolean(panel?.hasActiveOverlay() || prompts.isUiOpen() || document.querySelector('[role="dialog"][aria-modal="true"]'));
}

function scheduleReviewPromptCheck(delayMs = 1500) {
  if (reviewPromptCheckedInSession) return;
  if (reviewPromptTimer !== null) {
    window.clearTimeout(reviewPromptTimer);
  }
  reviewPromptTimer = window.setTimeout(() => {
    reviewPromptTimer = null;
    void maybeShowReviewPrompt();
  }, delayMs);
}

async function maybeShowReviewPrompt() {
  if (reviewPromptCheckedInSession || reviewPromptInFlight || !stateReady || document.visibilityState !== 'visible') return;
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
  if (!response.ok || !response.shouldShowReviewPrompt) return;

  reviewPromptCheckedInSession = true;
  closeReviewPromptCard = showReviewPromptCard({
    onRate: () => {
      closeReviewPromptCard = null;
      void sendMessage({ type: 'updateReviewPrompt', action: 'rated' }).catch(() => undefined);
      window.open(resolveReviewUrl(), '_blank', 'noopener,noreferrer');
    },
    onFeedback: () => {
      closeReviewPromptCard = null;
      void sendMessage({ type: 'updateReviewPrompt', action: 'feedback' }).catch(() => undefined);
      window.open(FEEDBACK_URL, '_blank', 'noopener,noreferrer');
    },
    onDismiss: (permanent) => {
      closeReviewPromptCard = null;
      void sendMessage({ type: 'updateReviewPrompt', action: 'dismiss', permanent }).catch(() => undefined);
    }
  });
}

function updateDrivePolling() {
  const shouldPoll =
    syncStatus.enabled &&
    syncStatus.available &&
    syncStatus.state !== 'auth_expired' &&
    document.visibilityState === 'visible';
  if (shouldPoll) {
    if (drivePollTimer === null) {
      drivePollTimer = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          requestSyncIfStale();
        }
      }, DRIVE_POLL_INTERVAL_MS);
    }
  } else if (drivePollTimer !== null) {
    window.clearInterval(drivePollTimer);
    drivePollTimer = null;
  }
}

function updateSyncStatus(next: CloudSyncStatus | undefined) {
  if (!next) return;
  syncStatus = next;
  panel?.setSyncStatus(syncStatus);
  updateDrivePolling();
}

async function loadInitialState() {
  if (stateReady || stateLoading) return;
  stateLoading = true;
  try {
    const [stateResponse, syncResponse] = await Promise.all([
      withTimeout(sendMessage({ type: 'getState' }), 4000),
      withTimeout(sendMessage({ type: 'getSyncStatus' }), 4000).catch(() => null)
    ]);
    if (syncResponse?.syncStatus) {
      updateSyncStatus(syncResponse.syncStatus);
    }
    if (!stateResponse.ok) throw new Error(stateResponse.error);
    if (stateReady || !stateResponse.state) return;
    stateReady = true;
    applyCommittedState(stateResponse.state);
    pruneExpandedProjectIds();
    tryRestorePendingNewChatFromStorage(sidebarRoot ?? document);
    requestSyncIfStale();
  } catch (error) {
    console.warn('[gemini-projects] getState failed', error);
  } finally {
    stateLoading = false;
  }
}

async function loadResponseFoldingPreference() {
  try {
    responseFoldingEnabled = await isResponseFoldingEnabled();
    panel?.syncResponseFolding(responseFoldingEnabled);
  } catch {
    responseFoldingEnabled = true;
  }
}

// 监听 storage 变更，保证多标签页、云同步与备份恢复后状态实时同步。
function installStorageSync() {
  webext.storage?.onChanged?.addListener((
    changes: Record<string, chrome.storage.StorageChange>,
    area: string
  ) => {
    if (area !== 'local') return;
    if (changes[RESPONSE_FOLDING_ENABLED_KEY]) {
      responseFoldingEnabled = changes[RESPONSE_FOLDING_ENABLED_KEY].newValue !== false;
      panel?.syncResponseFolding(responseFoldingEnabled);
    }
    if (changes[REVIEW_PROMPT_STORAGE_KEY] && closeReviewPromptCard) {
      const next = changes[REVIEW_PROMPT_STORAGE_KEY].newValue;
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
    applyNativeChatVisibility();
    panel?.render(state);
  });
}

function observeDocumentForSidebar() {
  rootObserver?.disconnect();
  rootObserver = new MutationObserver((mutations) => {
    const hasRelevantChange = mutations.some((mutation) => {
      if (mutation.target instanceof HTMLElement) {
        if (mutation.target.closest('#gemini-projects-host, #gemini-projects-overlay, #gp-prompt-picker-root, #gp-review-prompt-host')) {
          return false;
        }
        // 流式输出在 main 区域频繁增删子节点，不影响侧栏结构时跳过。
        if (sidebarRoot && sidebarRoot.isConnected && mutation.target.closest('main, [role="main"]')) {
          return false;
        }
      }
      return mutation.addedNodes.length > 0 || mutation.removedNodes.length > 0;
    });
    if (hasRelevantChange) {
      scheduleRescan();
    }
  });
  rootObserver.observe(document.body, { childList: true, subtree: true });
  scheduleRescan(0);
}

function scheduleRescan(delay = RESCAN_DELAY_MS) {
  // 保留已调度的首次扫描，避免高频 DOM 变更导致扫描被无限推迟；仅立即扫描允许抢占。
  if (rescanTimer !== null) {
    if (delay > 0) return;
    window.clearTimeout(rescanTimer);
  }
  rescanTimer = window.setTimeout(() => {
    rescanTimer = null;
    runStage('rescanSidebar', rescanSidebar);
  }, delay);
}

function releaseSidebarWatchers() {
  sidebarObserver?.disconnect();
  sidebarObserver = null;
  sidebarResizeObserver?.disconnect();
  sidebarResizeObserver = null;
  lastObservedSidebarExpanded = null;
  sidebarRoot = null;
}

function attachSidebarWatchers(targetSidebar: HTMLElement) {
  sidebarObserver?.disconnect();
  sidebarObserver = new MutationObserver((mutations) => {
    const relevant = mutations.some((mutation) =>
      !(mutation.target instanceof HTMLElement && mutation.target.closest('#gemini-projects-host'))
    );
    if (relevant) scheduleRescan();
  });
  sidebarObserver.observe(targetSidebar, { childList: true, subtree: true });

  sidebarResizeObserver?.disconnect();
  lastObservedSidebarExpanded = isExpandedSidebar(targetSidebar);
  if (typeof ResizeObserver !== 'undefined') {
    // 监听侧栏纯样式/宽度开合动画，不依赖 DOM childList 增删即可实时重扫。
    sidebarResizeObserver = new ResizeObserver(() => {
      if (!targetSidebar.isConnected) {
        releaseSidebarWatchers();
        scheduleRescan(0);
        return;
      }
      const expanded = isExpandedSidebar(targetSidebar);
      if (expanded !== lastObservedSidebarExpanded) {
        lastObservedSidebarExpanded = expanded;
        scheduleRescan(0);
      }
    });
    sidebarResizeObserver.observe(targetSidebar);
  }
}

function rescanSidebar() {
  syncActiveConversationFromUrl();
  if (!stateReady) void loadInitialState().then(() => { if (stateReady) scheduleRescan(0); });

  if (isSparkSurface()) {
    clearPendingNewChat();
    inProgressConversationIds.clear();
    latchedUnreadConversationIds.clear();
    cleanupInjectedProjects(true);
    return;
  }

  const nextSidebar = findSidebarRoot();
  if (!nextSidebar) {
    if (panel || sidebarRoot) cleanupInjectedProjects(true);
    if (pendingPanelRetryCount < PANEL_READY_RETRY_LIMIT) {
      pendingPanelRetryCount += 1;
      scheduleRescan(PANEL_READY_RETRY_MS);
    }
    return;
  }

  if (sidebarRoot !== nextSidebar) {
    cleanupInjectedProjects(true);
    sidebarRoot = nextSidebar;
    attachSidebarWatchers(sidebarRoot);
    pendingPanelRetryCount = 0;
  }

  if (!isExpandedSidebar(nextSidebar)) {
    state.nativeConversationIds = new Set();
    state.unreadConversationIds = new Set();
    state.nativeChatsReady = false;
    cleanupInjectedProjects(false);
    if (stateReady) {
      tryRestorePendingNewChatFromStorage(nextSidebar);
    }
    return;
  }

  if (!ensurePanel()) {
    if (pendingPanelRetryCount < PANEL_READY_RETRY_LIMIT) {
      pendingPanelRetryCount += 1;
      scheduleRescan(PANEL_READY_RETRY_MS);
    }
    return;
  }
  pendingPanelRetryCount = 0;
  ensureChatsList();
  syncNativeChatsFromDom();
  if (
    pendingNewChatTarget &&
    pendingNewChatNeedsNativeBaseline &&
    isBlankNewChatUrl(window.location.href, window.location.origin) &&
    state.nativeConversationIds.size > 0
  ) {
    const nextBaseline = new Set(pendingNewChatTarget.baselineConversationIds);
    for (const id of state.nativeConversationIds) {
      nextBaseline.add(id);
    }
    pendingNewChatTarget = {
      ...pendingNewChatTarget,
      baselineConversationIds: nextBaseline
    };
    pendingNewChatNeedsNativeBaseline = false;
  }
  applyNativeChatVisibility();
  panel?.render(state);
  if (stateReady) {
    tryRestorePendingNewChatFromStorage();
  }
  syncPendingNewChatProject();
}

function buildBaselineConversationIds(fallbackRoot?: ParentNode | null): Set<string> {
  const ids = new Set<string>([...state.nativeConversationIds, ...state.chatIndex.keys()]);
  if (!state.nativeChatsReady && fallbackRoot) {
    for (const link of collectNativeChatLinks(fallbackRoot)) {
      const id = getConversationId(link.href);
      if (id) ids.add(id);
    }
  }
  return ids;
}

function clearPendingNewChatNavTimers() {
  for (const timer of pendingNewChatNavTimers) window.clearTimeout(timer);
  pendingNewChatNavTimers.clear();
}

function clearPendingNewChat() {
  clearPendingNewChatNavTimers();
  pendingNewChatTarget = null;
  pendingNewChatNeedsNativeBaseline = false;
  clearPendingNewChatStorage();
  panel?.setPendingNewChatProject(null);
}

function tryRestorePendingNewChatFromStorage(fallbackRoot?: ParentNode | null) {
  if (pendingNewChatStorageChecked || !stateReady) return;
  pendingNewChatStorageChecked = true;
  const currentHref = window.location.href;
  const origin = window.location.origin;
  const record = consumePendingNewChatStorage({
    expectedUserSlot: extractUserSlot(currentHref, origin)
  });
  if (!record || pendingNewChatTarget) return;
  if (!isBlankNewChatUrl(currentHref, origin)) return;

  const project = state.projects.find((item) => item.id === record.projectId);
  if (!project) return;

  pendingNewChatNeedsNativeBaseline = !state.nativeChatsReady;
  pendingNewChatTarget = {
    projectId: record.projectId,
    scopeKey: 'shared',
    contextVersion: 0,
    baselineConversationIds: buildBaselineConversationIds(fallbackRoot)
  };
  panel?.setPendingNewChatProject(project);
  focusNewChatComposer();
}

function syncPendingNewChatProject() {
  const target = pendingNewChatTarget;
  if (!target) return;
  const project = state.projects.find((item) => item.id === target.projectId);
  if (!project) {
    clearPendingNewChat();
    return;
  }
  panel?.setPendingNewChatProject(isBlankNewChatUrl(window.location.href, window.location.origin) ? project : null);
}

function focusNewChatComposer() {
  const composer = findComposer();
  if (composer && composer.isConnected && !composer.contains(document.activeElement)) {
    composer.focus({ preventScroll: true });
  }
}

function fallbackNavigateToBlankNewChat(target: PendingNewChatTarget) {
  clearPendingNewChatNavTimers();
  if (pendingNewChatTarget !== target) return;
  const currentHref = window.location.href;
  const origin = window.location.origin;
  savePendingNewChatStorage({
    projectId: target.projectId,
    userSlot: extractUserSlot(currentHref, origin)
  });
  window.location.assign(buildBlankNewChatUrl(currentHref, origin));
}

function triggerNativeNewChat(target: PendingNewChatTarget) {
  const trigger = findNativeNewChatTrigger({
    sidebarRoot,
    chatsList,
    document,
    origin: window.location.origin
  });
  if (!trigger) {
    fallbackNavigateToBlankNewChat(target);
    return;
  }
  trigger.click();
  if (window.location.href !== lastKnownUrl) {
    syncActiveConversationFromUrl();
  }
  if (pendingNewChatTarget !== target) return;
  if (isBlankNewChatUrl(window.location.href, window.location.origin)) {
    clearPendingNewChatNavTimers();
    clearPendingNewChatStorage();
    syncPendingNewChatProject();
    focusNewChatComposer();
    return;
  }
  for (const delay of [80, 260, 600, NEW_CHAT_NAV_TIMEOUT_MS]) {
    const timer = window.setTimeout(() => {
      pendingNewChatNavTimers.delete(timer);
      if (window.location.href !== lastKnownUrl) syncActiveConversationFromUrl();
      if (pendingNewChatTarget !== target) return;
      if (isBlankNewChatUrl(window.location.href, window.location.origin)) {
        clearPendingNewChatNavTimers();
        clearPendingNewChatStorage();
        syncPendingNewChatProject();
        focusNewChatComposer();
      } else if (delay === NEW_CHAT_NAV_TIMEOUT_MS) {
        fallbackNavigateToBlankNewChat(target);
      }
    }, delay);
    pendingNewChatNavTimers.add(timer);
  }
}

function handleNewChatInProject(projectId: string) {
  const project = state.projects.find((item) => item.id === projectId);
  if (!project) return;
  lastHistoryNavClickAt = 0;
  lastKnownUrl = window.location.href;
  clearPendingNewChatNavTimers();
  clearPendingNewChatStorage();
  pendingNewChatNeedsNativeBaseline = false;
  pendingNewChatTarget = {
    projectId,
    scopeKey: 'shared',
    contextVersion: 0,
    baselineConversationIds: buildBaselineConversationIds(sidebarRoot ?? document)
  };
  if (isBlankNewChatUrl(window.location.href, window.location.origin)) {
    focusNewChatComposer();
    panel?.setPendingNewChatProject(project);
  } else {
    panel?.setPendingNewChatProject(null);
    triggerNativeNewChat(pendingNewChatTarget);
  }
}

function syncActiveConversationFromUrl(triggeredByPopstate = false) {
  const previousUrl = lastKnownUrl;
  const previousActiveId = state.activeConversationId;
  const nextUrl = window.location.href;
  lastKnownUrl = nextUrl;
  const nextId = getConversationId(nextUrl);
  const activeChanged = nextId !== previousActiveId;
  const userSlotChanged =
    previousUrl !== nextUrl &&
    extractUserSlot(previousUrl, window.location.origin) !== extractUserSlot(nextUrl, window.location.origin);
  if (userSlotChanged) {
    inProgressConversationIds.clear();
    latchedUnreadConversationIds.clear();
  }
  state.activeConversationId = nextId;
  let clearedUnread = false;
  if (nextId) {
    latchedUnreadConversationIds.delete(nextId);
    clearedUnread = state.unreadConversationIds.delete(nextId);
  }
  if (!userSlotChanged && previousActiveId && previousActiveId !== nextId) {
    const previousLink = findNativeLinkByConversationId(previousActiveId);
    if (previousLink) {
      const previousRow = chatsList ? findChatRowElement(previousLink, chatsList) : null;
      const previousScope = isSingleConversationRow(previousRow, previousActiveId) ? previousRow : previousLink;
      if (isNativeChatInProgress(previousScope, previousLink)) {
        inProgressConversationIds.add(previousActiveId);
      } else {
        inProgressConversationIds.delete(previousActiveId);
      }
    }
  }

  if (pendingNewChatTarget && userSlotChanged) {
    clearPendingNewChat();
  }

  const target = pendingNewChatTarget;
  if (target && (previousUrl !== nextUrl || triggeredByPopstate)) {
    const project = state.projects.find((item) => item.id === target.projectId);
    const previousWasBlankNewChat = isBlankNewChatUrl(previousUrl, window.location.origin);
    const nextIsBlankNewChat = isBlankNewChatUrl(nextUrl, window.location.origin);
    const decision = evaluatePendingNewChatTransition({
      target,
      previousWasBlankNewChat,
      nextIsBlankNewChat,
      nextConversationId: extractAppConversationId(nextUrl, window.location.origin),
      currentScopeKey: 'shared',
      currentContextVersion: 0,
      projectExists: Boolean(project),
      // 原生侧栏可能先于路由更新出现新对话，已有历史由点击时的快照覆盖。
      knownConversationIds: new Set(
        Array.from(state.chatIndex.values())
          .filter((chat) => Boolean(chat.projectId))
          .map((chat) => chat.conversationId)
      ),
      triggeredByHistoryClick: Date.now() - lastHistoryNavClickAt <= 1200,
      triggeredByPopstate
    });
    if (decision.kind === 'disarm') clearPendingNewChat();
    if (decision.kind === 'keep' && nextIsBlankNewChat) {
      clearPendingNewChatNavTimers();
      clearPendingNewChatStorage();
      syncPendingNewChatProject();
      if (!previousWasBlankNewChat) {
        window.requestAnimationFrame(() => {
          if (pendingNewChatTarget !== target || !isBlankNewChatUrl(window.location.href, window.location.origin)) return;
          focusNewChatComposer();
          syncPendingNewChatProject();
        });
      }
    }
    if (decision.kind === 'assign' && project) {
      clearPendingNewChat();
      if (!state.expandedProjectIds.has(decision.projectId)) {
        state.expandedProjectIds.add(decision.projectId);
        saveExpandedProjectIds(state.expandedProjectIds);
      }
      const { conversationId, projectId } = decision;
      const link = findNativeLinkByConversationId(conversationId);
      const initialMetadata = link ? readNativeMetadata(conversationId, link) : {
        conversationId,
        title: 'New chat',
        lastUrl: normalizeChatUrl(nextUrl, conversationId) ?? `/app/${conversationId}`
      };
      void handleMoveChat(conversationId, projectId, null, initialMetadata).then((result) => {
        if (result.conflict !== false) return;
        panel?.showToast(`Added to ${project.name}`, {
          label: 'Undo',
          onAction: () => { void handleUndoMoveChat(conversationId, projectId, null).catch(showMoveError); }
        });
      }).catch(showMoveError);
      return;
    }
  }
  if (activeChanged || clearedUnread) panel?.render(state);
}

function installLifecycleRescans() {
  window.addEventListener('pageshow', () => scheduleRescan(0));
  window.addEventListener('focus', () => {
    scheduleRescan(0);
    requestSyncIfStale();
  });
  window.addEventListener('online', () => requestSyncIfStale(true));
  document.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    // composedPath 保留 Projects Shadow DOM 内的真实链接。
    const path = event.composedPath();
    const link = path.find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement);
    if (link && extractAppConversationId(link.href, window.location.origin) !== null) {
      lastHistoryNavClickAt = Date.now();
      clearPendingNewChat();
      return;
    }
    if (path.some((node) =>
      node instanceof Element &&
      isNativeNewChatTriggerElement(node, sidebarRoot, chatsList, window.location.origin)
    )) {
      clearPendingNewChat();
    }
  }, { capture: true });
  window.addEventListener('popstate', () => {
    syncActiveConversationFromUrl(true);
    scheduleRescan(0);
  });
  // Gemini 切换对话走 SPA history.pushState（不触发 popstate），使用原生 Navigation API 实时同步活跃对话。
  const nav = (window as Window & { navigation?: EventTarget }).navigation;
  nav?.addEventListener?.('currententrychange', (event) => {
    // 历史遍历的 currententrychange 可能先于 popstate 到达。
    const { navigationType } = event as Event & { navigationType?: string };
    syncActiveConversationFromUrl(navigationType === 'traverse');
    scheduleRescan(0);
  });
  document.addEventListener('visibilitychange', () => {
    updateDrivePolling();
    if (document.visibilityState === 'visible') {
      if (!reviewPromptCheckedInSession) scheduleReviewPromptCheck(2500);
      scheduleRescan(0);
      requestSyncIfStale();
    }
  });
}

function ensurePanel() {
  if (!sidebarRoot) return false;
  if (!isExpandedSidebar(sidebarRoot)) return false;
  const chats = findChatsSection(sidebarRoot);
  const { host, shadow, overlayShadow } = injectProjectsSection(sidebarRoot, chats);

  if (!panel || panelHost !== host) {
    panel?.destroy();
    panel = createProjectsPanel({
      shadow,
      overlayShadow,
      getSyncStatus: () => syncStatus,
      onSyncNow: handleSyncNow,
      onConnectGoogleDrive: handleConnectGoogleDrive,
      onDisconnectGoogleDrive: handleDisconnectGoogleDrive,
      onSaveProject: handleSaveProject,
      onToggleProjectPin: handleToggleProjectPin,
      onToggleProjectExpand: handleToggleProjectExpand,
      onDeleteProject: handleDeleteProject,
      onNewChatInProject: handleNewChatInProject,
      onCancelPendingNewChat: clearPendingNewChat,
      onToggleCollapse: handleToggleCollapse,
      onToggleIconMotion: handleToggleIconMotion,
      getResponseFoldingEnabled: () => responseFoldingEnabled,
      onToggleResponseFolding: handleToggleResponseFolding,
      onRemoveChatFromProject: async (conversationId) => { await handleMoveChat(conversationId, null); },
      onMoveChatToProject: async (conversationId, projectId) => { await handleMoveChat(conversationId, projectId); },
      onUndoMoveChat: handleUndoMoveChat,
      canRunNativeChatAction: (conversationId) => hasNativeChatKebab(conversationId, chatsList),
      onNativeChatAction: handleNativeChatAction
    });
    panel.setSyncStatus(syncStatus);
    panelHost = host;
  }

  if (chatMenuOverlayShadow !== overlayShadow) {
    detachChatMenu?.();
    detachChatMenu = attachChatMenuEnhancer({
      overlayShadow,
      getProjects: () => state.projects,
      getChatProjectId: (conversationId) => state.chatIndex.get(conversationId)?.projectId ?? null,
      onMoveChat: (conversationId, projectId) => {
        const previousProjectId = state.chatIndex.get(conversationId)?.projectId ?? null;
        const targetProject = projectId ? state.projects.find((p) => p.id === projectId) : null;
        const sourcePanel = panel;
        const message = targetProject
          ? `Moved to ${targetProject.name}`
          : 'Removed from project';
        panel?.showToast(message, {
          label: 'Undo',
          onAction: () => {
            void handleUndoMoveChat(conversationId, projectId, previousProjectId).catch(showMoveError);
          }
        });
        void handleMoveChat(conversationId, projectId).catch((error) => {
          if (panel === sourcePanel) showMoveError(error);
        });
      },
      onCreateProject: (conversationId) => panel?.openCreateModal({ assignConversationId: conversationId })
    });
    chatMenuOverlayShadow = overlayShadow;
  }
  return true;
}

function reconcileRowUnreadLifecycle(
  conversationId: string,
  link: HTMLAnchorElement,
  activeId: string | null
): { isUnread: boolean; transitionedToUnread: boolean } {
  const row = chatsList ? findChatRowElement(link, chatsList) : null;
  const scope = isSingleConversationRow(row, conversationId) ? row : link;
  const inProgress = isNativeChatInProgress(scope, link);
  const nativeUnread = isNativeChatUnread(scope, link);
  let transitionedToUnread = false;

  if (inProgress) {
    inProgressConversationIds.add(conversationId);
    latchedUnreadConversationIds.delete(conversationId);
  } else {
    const finishedGeneration = inProgressConversationIds.delete(conversationId);
    if (finishedGeneration && conversationId !== activeId && !nativeUnread) {
      latchedUnreadConversationIds.add(conversationId);
      transitionedToUnread = true;
    } else if (nativeUnread) {
      latchedUnreadConversationIds.delete(conversationId);
    }
  }

  if (conversationId === activeId) {
    latchedUnreadConversationIds.delete(conversationId);
  }

  const isUnread =
    conversationId !== activeId &&
    !inProgress &&
    (nativeUnread || latchedUnreadConversationIds.has(conversationId));
  return { isUnread, transitionedToUnread };
}

function collectAffectedConversationLinks(mutation: MutationRecord, listRoot: HTMLElement): Map<string, HTMLAnchorElement> {
  const affected = new Map<string, HTMLAnchorElement>();
  const targetElement = mutation.target instanceof Element ? mutation.target : null;
  if (targetElement && targetElement !== listRoot) {
    const targetRow = findChatRowElement(targetElement, listRoot);
    if (targetRow && targetRow !== listRoot) {
      for (const link of collectNativeChatLinks(targetRow)) {
        const id = getConversationId(link.href);
        if (id && isSingleConversationRow(targetRow, id)) {
          affected.set(id, link);
        }
      }
    }
  }
  for (const node of Array.from(mutation.addedNodes)) {
    if (!(node instanceof Element) || node.closest('#gemini-projects-host')) continue;
    if (node instanceof HTMLAnchorElement) {
      const id = getConversationId(node.href);
      if (id && isSafeId(id) && normalizeChatUrl(node.href, id)) {
        affected.set(id, node);
      }
    }
    for (const link of collectNativeChatLinks(node)) {
      const id = getConversationId(link.href);
      if (id) affected.set(id, link);
    }
  }
  return affected;
}

function ensureChatsList() {
  if (!sidebarRoot) return;
  const header = findChatsSection(sidebarRoot);
  if (!header) {
    clearDragFeedback();
    chatsList = null;
    chatsObserver?.disconnect();
    return;
  }

  const list = findChatsListContainer(header);
  if (!list) {
    clearDragFeedback();
    chatsList = null;
    chatsObserver?.disconnect();
    return;
  }
  if (list === chatsList) return;

  if (chatsList) clearDragFeedback();
  chatsList = list;
  chatsObserver?.disconnect();
  chatsObserver = new MutationObserver((mutations) => {
    const currentActiveId = getConversationId(window.location.href);
    let hasRelevant = false;
    let immediateUnreadChange = false;
    const affectedLinks = new Map<string, HTMLAnchorElement>();

    for (const mutation of mutations) {
      if (!isRelevantChatsMutation(mutation)) continue;
      hasRelevant = true;
      for (const [id, link] of collectAffectedConversationLinks(mutation, list)) {
        affectedLinks.set(id, link);
      }
    }

    for (const [conversationId, link] of affectedLinks) {
      const { isUnread, transitionedToUnread } = reconcileRowUnreadLifecycle(conversationId, link, currentActiveId);
      if (transitionedToUnread || isUnread !== state.unreadConversationIds.has(conversationId)) {
        immediateUnreadChange = true;
      }
    }

    if (hasRelevant) {
      scheduleRescan(immediateUnreadChange ? 0 : RESCAN_DELAY_MS);
    }
  });
  chatsObserver.observe(chatsList, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: [...UNREAD_OBSERVED_ATTRIBUTES]
  });
}

function syncNativeChatsFromDom() {
  if (!chatsList) {
    state.nativeConversationIds = new Set();
    state.unreadConversationIds = new Set();
    state.nativeChatsReady = false;
    reconcileConfirmedNativeDeletes();
    return;
  }

  if (state.activeConversationId) {
    latchedUnreadConversationIds.delete(state.activeConversationId);
  }

  const updates: NativeChatMetadata[] = [];
  const nativeConversationIds = new Set<string>();
  const unreadConversationIds = new Set<string>();
  for (const link of collectNativeChatLinks(chatsList)) {
    const conversationId = getConversationId(link.href);
    if (!conversationId) continue;
    nativeConversationIds.add(conversationId);

    const { isUnread } = reconcileRowUnreadLifecycle(conversationId, link, state.activeConversationId);
    if (isUnread) {
      unreadConversationIds.add(conversationId);
    }

    const chat = readNativeMetadata(conversationId, link);
    const existing = state.chatIndex.get(conversationId);
    if (existing?.title !== chat.title || existing?.lastUrl !== chat.lastUrl) updates.push(chat);
  }
  for (const id of Array.from(inProgressConversationIds)) {
    if (!nativeConversationIds.has(id)) {
      inProgressConversationIds.delete(id);
    }
  }
  if (nativeConversationIds.size > 0) {
    for (const id of Array.from(latchedUnreadConversationIds)) {
      if (!nativeConversationIds.has(id) && !state.chatIndex.get(id)?.projectId) {
        latchedUnreadConversationIds.delete(id);
      }
    }
  }
  state.nativeConversationIds = nativeConversationIds;
  state.unreadConversationIds = unreadConversationIds;
  state.nativeChatsReady = nativeConversationIds.size > 0;
  reconcileConfirmedNativeDeletes();

  if (!stateReady || scanPending || !updates.length) return;
  scanPending = true;
  void sendMessage({ type: 'upsertChatRefs', chats: updates }).then((response) => {
    if (!response.ok) throw new Error(response.error);
  }).catch((error) => {
    console.warn('[gemini-projects] could not sync chat metadata', error);
  }).finally(() => { scanPending = false; });
}

function applyNativeChatVisibility() {
  if (!chatsList) return;

  const touchedRows = new Set<HTMLElement>();
  for (const link of collectNativeChatLinks(chatsList)) {
    const row = findChatRowElement(link, chatsList);
    const conversationId = getConversationId(link.href) || getConversationIdFromChatRow(row);
    const target = getNativeChatVisibilityTarget(row, link, chatsList);
    if (!conversationId || !target) continue;

    touchedRows.add(target);
    if (state.chatIndex.get(conversationId)?.projectId) {
      target.setAttribute(HIDDEN_ATTR, 'true');
    } else if (target.hasAttribute(HIDDEN_ATTR)) {
      target.removeAttribute(HIDDEN_ATTR);
    }
  }

  chatsList.querySelectorAll<HTMLElement>(`[${HIDDEN_ATTR}]`).forEach((node) => {
    if (!touchedRows.has(node)) node.removeAttribute(HIDDEN_ATTR);
  });
}

function getNativeChatVisibilityTarget(
  row: HTMLElement | null,
  link: HTMLAnchorElement,
  listRoot: HTMLElement
): HTMLElement | null {
  if (row) {
    const safeRow = getSafeNativeChatRow(row, link, listRoot);
    if (safeRow) return safeRow;
  }
  return listRoot.contains(link) ? link : null;
}

function isSingleConversationRow(row: HTMLElement | null, expectedId: string): row is HTMLElement {
  if (!row || row === chatsList || row === sidebarRoot || row.closest('#gemini-projects-host')) {
    return false;
  }
  const ids = new Set<string>();
  for (const candidate of collectNativeChatLinks(row)) {
    const id = getConversationId(candidate.href);
    if (!id) continue;
    ids.add(id);
    if (ids.size > 1) return false;
  }
  return ids.size === 0 || (ids.size === 1 && ids.has(expectedId));
}

function collectNativeChatLinks(root: ParentNode): HTMLAnchorElement[] {
  return Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href*="/app/"]')).filter((link) => {
    const id = getConversationId(link.href);
    if (!isSafeId(id) || !normalizeChatUrl(link.href, id)) return false;
    if (link.closest('#gemini-projects-host')) return false;
    return true;
  });
}

function getSafeNativeChatRow(
  row: HTMLElement,
  link: HTMLAnchorElement,
  listRoot: HTMLElement
): HTMLElement | null {
  if (!listRoot.contains(row)) return null;
  if (row === listRoot || row === sidebarRoot || row === document.body || row === document.documentElement) return null;
  if (!row.contains(link)) return null;
  if (row.contains(document.getElementById('gemini-projects-host'))) return null;
  if (row.querySelectorAll<HTMLAnchorElement>('a[href*="/app/"]').length !== 1) return null;
  // 隐藏后的行没有布局尺寸，后续扫描继续使用已验证过的同一行。
  if (row.hasAttribute(HIDDEN_ATTR)) return row;

  const rect = row.getBoundingClientRect();
  const listRect = listRoot.getBoundingClientRect();
  if (rect.height <= 0 || rect.height > 96) return null;
  if (rect.width <= 0 || rect.width > listRect.width + 16) return null;

  const tag = row.tagName.toLowerCase();
  const role = row.getAttribute('role') || '';
  if (
    tag === 'li' ||
    tag === 'gem-nav-list-item' ||
    role === 'listitem' ||
    row.getAttribute('data-test-id') === 'conversation'
  ) {
    return row;
  }

  const parentConversationCount = row.parentElement
    ? collectNativeChatLinks(row.parentElement).length
    : Number.POSITIVE_INFINITY;
  return parentConversationCount > 1 ? row : null;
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

function requestSyncIfStale(bypassBackoff = false) {
  if (!syncStatus.enabled || !syncStatus.available || syncStatus.state === 'auth_expired') return;
  void sendMessage({ type: 'syncIfStale', ...(bypassBackoff ? { bypassBackoff: true } : {}) })
    .then((response) => {
      if (response.syncStatus) updateSyncStatus(response.syncStatus);
    })
    .catch(() => undefined);
}

async function handleSaveProject(project: Project, editing: boolean) {
  const beforeStorageSeq = storageSyncSeq;
  const response = await sendMessage({ type: 'upsertProject', project, editing });
  if (!response.ok) throw new Error(response.error);
  if (response.state && storageSyncSeq === beforeStorageSeq) {
    applyCommittedState(response.state);
    panel?.render(state);
  }
  if (!editing) {
    scheduleReviewPromptCheck(2000);
  }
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
  if (changed) saveExpandedProjectIds(state.expandedProjectIds);
}

function handleToggleProjectExpand(projectId: string) {
  state.activeConversationId = getConversationId(window.location.href);
  if (state.expandedProjectIds.has(projectId)) {
    state.expandedProjectIds.delete(projectId);
  } else {
    state.expandedProjectIds.add(projectId);
  }
  saveExpandedProjectIds(state.expandedProjectIds);
  panel?.render(state);
}

async function handleToggleProjectPin(projectId: string, isPinned: boolean) {
  const token = ++optimisticSeq;
  const beforeStorageSeq = storageSyncSeq;
  pendingProjectPins.set(projectId, { token, isPinned });
  reprojectState();
  panel?.render(state);

  try {
    const response = await sendMessage({ type: 'setProjectPinned', projectId, isPinned });
    if (!response.ok) throw new Error(response.error);
    // 仅当期间没有更新的 storage.onChanged 到达时才用响应快照兜底，防止覆盖 Drive 合并后的新状态。
    if (response.state && storageSyncSeq === beforeStorageSeq) {
      committedProjects = response.state.projects;
      committedChatIndex = new Map(Object.entries(response.state.chatIndex));
    }
  } finally {
    if (pendingProjectPins.get(projectId)?.token === token) {
      pendingProjectPins.delete(projectId);
    }
    reprojectState();
    panel?.render(state);
  }
}

function handleToggleCollapse(collapsed: boolean) {
  state.uiPrefs.projectsCollapsed = collapsed;
  sendMessage({ type: 'updateUiPrefs', prefs: { projectsCollapsed: collapsed } }).catch(() => undefined);
  panel?.render(state);
}

function handleToggleIconMotion(enabled: boolean) {
  state.uiPrefs.iconMotionEnabled = enabled;
  sendMessage({ type: 'updateUiPrefs', prefs: { iconMotionEnabled: enabled } }).catch(() => undefined);
  panel?.render(state);
}

function handleToggleResponseFolding(enabled: boolean) {
  responseFoldingEnabled = enabled;
  panel?.syncResponseFolding(enabled);
  void setResponseFoldingEnabled(enabled).catch(() => undefined);
}

async function handleDeleteProject(projectId: string) {
  const beforeStorageSeq = storageSyncSeq;
  const response = await sendMessage({ type: 'deleteProject', projectId });
  if (!response.ok || !response.state) return;
  if (pendingNewChatTarget?.projectId === projectId) clearPendingNewChat();
  if (storageSyncSeq === beforeStorageSeq) {
    applyCommittedState(response.state);
  }
  if (state.expandedProjectIds.delete(projectId)) {
    saveExpandedProjectIds(state.expandedProjectIds);
  }
  applyNativeChatVisibility();
  panel?.render(state);
  panel?.showToast('Project deleted — chats remain in Gemini');
}

async function handleMoveChat(
  conversationId: string,
  projectId: string | null,
  expectedCurrentProjectId?: string | null,
  fallbackMetadata?: NativeChatMetadata
): Promise<{ conflict?: boolean }> {
  const existing = state.chatIndex.get(conversationId);
  const link = !existing?.lastUrl && !fallbackMetadata ? findNativeLinkByConversationId(conversationId) : null;
  const metadata = link ? readNativeMetadata(conversationId, link) : fallbackMetadata;
  const token = ++optimisticSeq;
  const beforeStorageSeq = storageSyncSeq;

  const now = Date.now();
  const canOptimisticallyUpdate =
    Boolean(existing || metadata?.lastUrl) &&
    (projectId === null || state.projects.some((project) => project.id === projectId));
  if (canOptimisticallyUpdate) {
    const fallbackChat = {
      conversationId,
      title: existing?.title || metadata?.title || 'Untitled chat',
      isPinned: existing?.isPinned ?? false,
      projectId,
      updatedAt: existing ? Math.max(now, existing.updatedAt + 1) : now,
      lastUrl: existing?.lastUrl ?? metadata?.lastUrl
    };
    pendingChatMoves.set(conversationId, { token, projectId, fallbackChat });
    reprojectState();
    applyNativeChatVisibility();
    panel?.render(state);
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
    if (response.state && storageSyncSeq === beforeStorageSeq) {
      committedProjects = response.state.projects;
      committedChatIndex = new Map(Object.entries(response.state.chatIndex));
    }
    if (response.conflict) {
      return { conflict: true };
    }
    if (projectId !== null) {
      scheduleReviewPromptCheck(6000);
    }
    return { conflict: false };
  } finally {
    if (pendingChatMoves.get(conversationId)?.token === token) {
      pendingChatMoves.delete(conversationId);
    }
    reprojectState();
    applyNativeChatVisibility();
    panel?.render(state);
  }
}

async function handleUndoMoveChat(
  conversationId: string,
  expectedCurrentProjectId: string | null,
  restoreProjectId: string | null
) {
  const localProjectId = state.chatIndex.get(conversationId)?.projectId ?? null;
  if (localProjectId !== expectedCurrentProjectId) {
    panel?.showToast('Chat was already moved elsewhere');
    return;
  }
  const result = await handleMoveChat(conversationId, restoreProjectId, expectedCurrentProjectId);
  if (result.conflict) {
    panel?.showToast('Chat was already moved elsewhere');
  }
}

function reconcileConfirmedNativeDeletes() {
  if (!confirmedNativeDeletes.size || !sidebarRoot?.isConnected || !isExpandedSidebar(sidebarRoot)) return;
  const now = Date.now();
  for (const [conversationId, expiresAt] of Array.from(confirmedNativeDeletes.entries())) {
    if (now > expiresAt) {
      confirmedNativeDeletes.delete(conversationId);
      continue;
    }
    const stillInSidebar =
      state.nativeConversationIds.has(conversationId) ||
      collectNativeChatLinks(sidebarRoot).some((link) => getConversationId(link.href) === conversationId);
    if (!stillInSidebar) {
      confirmedNativeDeletes.delete(conversationId);
      inProgressConversationIds.delete(conversationId);
      latchedUnreadConversationIds.delete(conversationId);
      if (state.chatIndex.get(conversationId)?.projectId) {
        void handleMoveChat(conversationId, null).catch(() => undefined);
      }
    }
  }
}

async function handleNativeChatAction(conversationId: string, action: NativeChatAction): Promise<boolean> {
  return triggerNativeChatAction(conversationId, action, chatsList, {
    onDeleteConfirmed: () => {
      confirmedNativeDeletes.set(conversationId, Date.now() + CONFIRMED_DELETE_TTL_MS);
      scheduleRescan(350);
    }
  });
}

function readNativeMetadata(conversationId: string, link: HTMLAnchorElement): NativeChatMetadata {
  const titleNode = link.querySelector('.title-text, [tooltiptruncationtext]');
  const title = normalizeTitle(titleNode?.textContent ?? '') ||
    normalizeTitle(link.textContent || '') ||
    state.chatIndex.get(conversationId)?.title ||
    'Untitled chat';
  return { conversationId, title, lastUrl: link.href };
}

function showMoveError(error: unknown) {
  console.warn('[gemini-projects] move failed', error);
  panel?.showToast('Could not move chat. Please try again.');
}

function findNativeLinkByConversationId(conversationId: string): HTMLAnchorElement | null {
  const roots: ParentNode[] = [chatsList, sidebarRoot, document].filter(Boolean) as ParentNode[];
  for (const root of roots) {
    const link = collectNativeChatLinks(root).find((candidate) => getConversationId(candidate.href) === conversationId);
    if (link) return link;
  }
  return null;
}

function normalizeTitle(value: string): string {
  return value
    .replace(/\s+/g, ' ')
    .replace(/\s*(?:Pinned|已置顶|置顶)\s*$/i, '')
    .trim();
}

function clearUnassignHighlight() {
  unassignZone?.removeAttribute(DROP_UNASSIGN_ATTR);
  unassignZone = null;
}

function clearDragFeedback() {
  clearUnassignHighlight();
  nativeDragSource?.removeAttribute(DRAG_SOURCE_ATTR);
  nativeDragSource = null;
  panel?.clearDragFeedback();
  clearActiveDraggedChat();
}

function findUnassignZone(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element) || !sidebarRoot?.contains(target) || target.closest('#gemini-projects-host')) return null;
  if (chatsList?.contains(target)) return chatsList;
  const all = target.closest<HTMLElement>('.chat-history');
  if (all && sidebarRoot.contains(all)) return all;
  // 新版 All 分区折起或未加载对话链接时 chatsList 可能为空，直接复用 All 分区锚点判定放置区域。
  const chatsAnchor = findChatsSection(sidebarRoot);
  if (chatsAnchor) {
    const anchorSection = chatsAnchor.closest<HTMLElement>('section');
    const zone = anchorSection && sidebarRoot.contains(anchorSection) ? anchorSection : chatsAnchor;
    if (zone.contains(target)) return zone;
  }
  return null;
}

function installNativeDragHandlers() {
  document.addEventListener('dragstart', (event) => {
    if (!chatsList) return;
    const target = event.target as HTMLElement | null;
    if (!target || target.closest('#gemini-projects-host')) return;
    if (!chatsList.contains(target)) return;

    const link = target.closest<HTMLAnchorElement>('a[href]') || target.querySelector<HTMLAnchorElement>('a[href]');
    const row = findChatRowElement(link || target, chatsList);
    const conversationId = (link?.href ? getConversationId(link.href) : null) || getConversationIdFromChatRow(row);
    if (!conversationId) return;

    clearDragFeedback();
    setActiveDraggedChat({ conversationId, sourceProjectId: null });
    nativeDragSource = row ?? link;
    nativeDragSource?.setAttribute(DRAG_SOURCE_ATTR, 'true');
    if (event.dataTransfer) {
      event.dataTransfer.setData('application/x-gemini-chat-id', conversationId);
      event.dataTransfer.effectAllowed = 'move';
    }
  });

  document.addEventListener('dragover', (event) => {
    const zone = getActiveDraggedChat()?.sourceProjectId ? findUnassignZone(event.target) : null;
    if (zone !== unassignZone) {
      clearUnassignHighlight();
      unassignZone = zone;
      zone?.setAttribute(DROP_UNASSIGN_ATTR, 'true');
    }
    if (zone) {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    }
  });

  document.addEventListener('dragleave', (event) => {
    if (findUnassignZone(event.relatedTarget) !== unassignZone) clearUnassignHighlight();
  });

  document.addEventListener('drop', (event) => {
    const dragged = getActiveDraggedChat();
    const zone = findUnassignZone(event.target);
    clearDragFeedback();
    if (!dragged?.sourceProjectId || !zone) return;

    event.preventDefault();
    const sourcePanel = panel;
    const previousProjectId = dragged.sourceProjectId;
    panel?.showToast('Removed from project', {
      label: 'Undo',
      onAction: () => {
        void handleUndoMoveChat(dragged.conversationId, null, previousProjectId).catch(showMoveError);
      }
    });
    void handleMoveChat(dragged.conversationId, null).catch((error) => {
      if (panel === sourcePanel) showMoveError(error);
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && getActiveDraggedChat()) clearDragFeedback();
  }, true);
  document.addEventListener('dragend', clearDragFeedback);
  window.addEventListener('blur', clearDragFeedback);
}

function installNativeHideStyle() {
  if (document.getElementById('gp-native-hide-style')) return;
  const style = document.createElement('style');
  style.id = 'gp-native-hide-style';
  style.textContent = `
    [${HIDDEN_ATTR}="true"] { display: none !important; }
    [${DRAG_SOURCE_ATTR}="true"] { opacity: 0.45; }
    [${DROP_UNASSIGN_ATTR}="true"] {
      box-shadow: inset 0 0 0 1.5px rgb(128 128 128 / .65);
      border-radius: 16px;
      corner-shape: superellipse(1.4);
    }
  `;
  document.documentElement.appendChild(style);
}

function isExpandedSidebar(sidebar: HTMLElement): boolean {
  const rect = sidebar.getBoundingClientRect();
  const style = window.getComputedStyle(sidebar);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  if (rect.width < MIN_EXPANDED_SIDEBAR_WIDTH || rect.height <= 0) return false;
  if (rect.right <= 0 || rect.left >= window.innerWidth) return false;
  return true;
}

function isSparkSurface(): boolean {
  return window.location.pathname === '/spark' || window.location.pathname.startsWith('/spark/');
}

function cleanupInjectedProjects(releaseSidebar = false) {
  clearDragFeedback();
  detachChatMenu?.();
  detachChatMenu = null;
  panel?.destroy();
  panel = null;
  panelHost = null;
  chatMenuOverlayShadow = null;
  chatsList = null;
  chatsObserver?.disconnect();
  chatsObserver = null;
  if (releaseSidebar) {
    releaseSidebarWatchers();
  }
  state.nativeConversationIds = new Set();
  state.unreadConversationIds = new Set();
  state.nativeChatsReady = false;
  document.getElementById('gemini-projects-host')?.remove();
  document.getElementById('gemini-projects-overlay')?.remove();
  document.querySelectorAll<HTMLElement>(`[${HIDDEN_ATTR}]`).forEach((node) => node.removeAttribute(HIDDEN_ATTR));
}

function isRelevantChatsMutation(mutation: MutationRecord): boolean {
  if (mutation.target instanceof HTMLElement && mutation.target.closest('#gemini-projects-host')) {
    return false;
  }
  if (isRelevantUnreadMutation(mutation)) {
    return true;
  }
  if (mutation.type !== 'childList') {
    return false;
  }
  return Array.from(mutation.addedNodes).some(nodeHasConversationLink) ||
    Array.from(mutation.removedNodes).some(nodeHasConversationLink);
}

function nodeHasConversationLink(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  if (node.closest('#gemini-projects-host')) return false;
  if (node instanceof HTMLAnchorElement && getConversationId(node.href)) return true;
  return Boolean(Array.from(node.querySelectorAll<HTMLAnchorElement>('a[href]')).find((link) => getConversationId(link.href)));
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: number | null = null;
  const timeoutPromise = new Promise<T>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error(`timeout(${timeoutMs}ms)`)), timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer !== null) window.clearTimeout(timer);
  });
}

function runStage(name: string, fn: () => void) {
  try {
    fn();
  } catch (error) {
    console.error(`[gemini-projects] stage failed: ${name}`, error);
  }
}

bootstrap().catch((error) => {
  console.error('[gemini-projects] bootstrap failed', error);
});
