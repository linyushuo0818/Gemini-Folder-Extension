import type { CloudSyncStatus } from '../../shared/sync';
import type { Project, RuntimeState } from '../../shared/types';
import { ensureOverlayHost, findChatsSection, findSidebarRoot, injectProjectsSection } from '../dom/anchors';
import { EXTENSION_HOST_SELECTOR, navigateToNativeConversation } from '../dom/chatDom';
import { DELETED_CHAT_ALERT_SELECTOR } from '../dom/deletedChatAlert';
import { attachChatMenuEnhancer } from '../dom/menus';
import { createPendingNewChatPill } from '../ui/panel/floatingWidgets';
import { ensureOverlayLayer } from '../ui/panel/overlayStyles';
import { createToast } from '../ui/panel/toast';
import {
  createProjectsPanel,
  type ProjectsPanelAccountActions,
  type ProjectsPanelChatActions,
  type ProjectsPanelPreferenceActions,
  type ProjectsPanelProjectActions,
  type ProjectsPanelSyncActions,
  type ToastAction
} from '../ui/projectsPanel';
import { getOpenReviewPromptCardHeight } from '../ui/reviewPromptCard';
import { observeGeminiTheme } from '../ui/theme';
import { HIDDEN_ATTR } from './nativeChatSync';

const RESCAN_DELAY_MS = 350;
const PANEL_READY_RETRY_MS = 120;
const PANEL_READY_RETRY_LIMIT = 40;
const MIN_EXPANDED_SIDEBAR_WIDTH = 180;

export type ProjectsPanelHandle = ReturnType<typeof createProjectsPanel>;

export interface SidebarLifecycleDeps {
  doc: Document;
  win: Window;
  state: RuntimeState;
  isDisposed: () => boolean;
  isStateReady: () => boolean;
  loadInitialState: () => Promise<void>;
  getSyncStatus: () => CloudSyncStatus;
  projectActions: ProjectsPanelProjectActions;
  chatActions: ProjectsPanelChatActions;
  syncActions: ProjectsPanelSyncActions;
  preferenceActions: ProjectsPanelPreferenceActions;
  accountActions?: ProjectsPanelAccountActions;
  canEnhanceNativeChatMenu?: () => boolean;
  canEnhanceNativeChatConversation?: (conversationId: string, link: HTMLAnchorElement | null) => boolean;
  onSyncUrl: () => void;
  onSparkSurface: () => void;
  onEnsureChatsList: () => void;
  onDetachChatsList: () => void;
  onSyncNativeChats: () => void;
  onApplyNativeVisibility: () => void;
  onSyncPendingNewChat: () => void;
  onClearDragFeedback: () => void;
  onNativeMenuMoveChat: (conversationId: string, projectId: string | null, sourcePanel: ProjectsPanelHandle | null) => void;
  hasPendingDeletedChatCheck?: () => boolean;
  onAfterPanelRender?: () => void;
  runStage: (name: string, fn: () => void) => void;
}

export interface SidebarLifecycle {
  observeDocumentForSidebar(): void;
  scheduleRescan(delay?: number): void;
  rescanSidebar(): void;
  getSidebarRoot(): HTMLElement | null;
  getPanel(): ProjectsPanelHandle | null;
  isExpandedSidebar(sidebar: HTMLElement): boolean;
  setPendingNewChatProject(project: Project | null): void;
  hasActiveOverlay(): boolean;
  showToast(message: string, action?: ToastAction): void;
  dispose(): void;
}

export function createSidebarLifecycle(deps: SidebarLifecycleDeps): SidebarLifecycle {
  const { doc, win, state } = deps;

  let panel: ProjectsPanelHandle | null = null;
  let panelHost: HTMLElement | null = null;
  let sidebarRoot: HTMLElement | null = null;
  let rootObserver: MutationObserver | null = null;
  let sidebarObserver: MutationObserver | null = null;
  let sidebarResizeObserver: ResizeObserver | null = null;
  let lastObservedSidebarExpanded: boolean | null = null;
  let rescanTimer: number | null = null;
  let pendingPanelRetryCount = 0;
  let chatMenuOverlayShadow: ShadowRoot | null = null;
  let detachChatMenu: (() => void) | null = null;
  let sharedOverlay: {
    host: HTMLElement;
    shadow: ShadowRoot;
    layer: HTMLElement;
    pill: ReturnType<typeof createPendingNewChatPill>;
    toast: ReturnType<typeof createToast>;
    stopThemeObserver: () => void;
  } | null = null;

  function teardownSharedOverlay() {
    if (sharedOverlay) {
      sharedOverlay.pill.destroy();
      sharedOverlay.toast.hide();
      sharedOverlay.stopThemeObserver();
      sharedOverlay.layer.replaceChildren();
      sharedOverlay.host.remove();
      sharedOverlay = null;
    }
    doc.getElementById('gemini-projects-overlay')?.remove();
  }

  function ensureSharedOverlay() {
    if (sharedOverlay && sharedOverlay.host.isConnected) {
      return sharedOverlay;
    }
    teardownSharedOverlay();
    const { host, shadow } = ensureOverlayHost();
    const layer = ensureOverlayLayer(shadow);
    const toast = createToast(layer, {
      getBottomObstacleHeight: () => getOpenReviewPromptCardHeight()
    });
    const pill = createPendingNewChatPill(layer, deps.projectActions.onCancelPendingNewChat);
    const stopThemeObserver = observeGeminiTheme((theme) => {
      const isDark = theme === 'dark';
      host.classList.toggle('dark', isDark);
      host.dataset.gpTheme = theme;
    });
    sharedOverlay = { host, shadow, layer, pill, toast, stopThemeObserver };
    return sharedOverlay;
  }

  function isExpandedSidebar(sidebar: HTMLElement): boolean {
    const rect = sidebar.getBoundingClientRect();
    const style = win.getComputedStyle(sidebar);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (rect.width < MIN_EXPANDED_SIDEBAR_WIDTH || rect.height <= 0) return false;
    if (rect.right <= 0 || rect.left >= win.innerWidth) return false;
    return true;
  }

  function isSparkSurface(): boolean {
    return /^\/(?:u\/\d+\/)?spark(?:\/|$)/.test(win.location.pathname);
  }

  function releaseSidebarWatchers() {
    sidebarObserver?.disconnect();
    sidebarObserver = null;
    sidebarResizeObserver?.disconnect();
    sidebarResizeObserver = null;
    lastObservedSidebarExpanded = null;
    sidebarRoot = null;
  }

  function cleanupInjectedProjects(releaseSidebar = false, teardownOverlay = false) {
    deps.onClearDragFeedback();
    detachChatMenu?.();
    detachChatMenu = null;
    panel?.destroy();
    panel = null;
    panelHost = null;
    chatMenuOverlayShadow = null;
    deps.onDetachChatsList();
    if (releaseSidebar) {
      releaseSidebarWatchers();
    }
    state.nativeConversationIds = new Set();
    state.unreadConversationIds = new Set();
    doc.getElementById('gemini-projects-host')?.remove();
    if (teardownOverlay) {
      teardownSharedOverlay();
    } else {
      // 侧栏收起或重建期间保留跨侧栏悬浮胶囊与 Toast，并跟随主区过渡动画重新居中。
      sharedOverlay?.pill.reposition(true);
    }
    doc.querySelectorAll<HTMLElement>(`[${HIDDEN_ATTR}]`).forEach((node) => node.removeAttribute(HIDDEN_ATTR));
  }

  function scheduleRescan(delay = RESCAN_DELAY_MS) {
    if (deps.isDisposed()) return;
    // 保留已调度的首次扫描，避免高频 DOM 变更导致扫描被无限推迟；仅立即扫描允许抢占。
    if (rescanTimer !== null) {
      if (delay > 0) return;
      win.clearTimeout(rescanTimer);
    }
    rescanTimer = win.setTimeout(() => {
      rescanTimer = null;
      if (deps.isDisposed()) return;
      deps.runStage('rescanSidebar', rescanSidebar);
    }, delay);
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
          sharedOverlay?.pill.reposition(true);
          scheduleRescan(0);
        }
      });
      sidebarResizeObserver.observe(targetSidebar);
    }
  }

  function ensurePanel(): boolean {
    if (!sidebarRoot) return false;
    if (!isExpandedSidebar(sidebarRoot)) return false;
    const chats = findChatsSection(sidebarRoot);
    const overlay = ensureSharedOverlay();
    const { host, shadow } = injectProjectsSection(sidebarRoot, chats);

    if (!panel || panelHost !== host) {
      panel?.destroy();
      panel = createProjectsPanel({
        shadow,
        overlayShadow: overlay.shadow,
        projectActions: deps.projectActions,
        chatActions: {
          ...deps.chatActions,
          onOpenChat: deps.chatActions.onOpenChat ?? navigateToNativeConversation
        },
        syncActions: deps.syncActions,
        preferenceActions: deps.preferenceActions,
        accountActions: deps.accountActions,
        sharedOverlayWidgets: {
          pendingNewChat: overlay.pill,
          toast: overlay.toast
        }
      });
      panel.setSyncStatus(deps.getSyncStatus());
      panelHost = host;
    }

    if (chatMenuOverlayShadow !== overlay.shadow) {
      detachChatMenu?.();
      detachChatMenu = attachChatMenuEnhancer({
        overlayShadow: overlay.shadow,
        getProjects: (): Project[] => state.projects,
        getChatProjectId: (conversationId) => state.chatIndex.get(conversationId)?.projectId ?? null,
        onMoveChat: (conversationId, projectId) => {
          deps.onNativeMenuMoveChat(conversationId, projectId, panel);
        },
        onCreateProject: (conversationId) => panel?.openCreateModal({ assignConversationId: conversationId }),
        canEnhance: deps.canEnhanceNativeChatMenu,
        canEnhanceConversation: deps.canEnhanceNativeChatConversation
      });
      chatMenuOverlayShadow = overlay.shadow;
    }
    return true;
  }

  function rescanSidebar() {
    if (deps.isDisposed()) return;
    deps.onSyncUrl();
    if (!deps.isStateReady()) {
      void deps.loadInitialState().then(() => {
        if (!deps.isDisposed() && deps.isStateReady()) scheduleRescan(0);
      });
    }

    if (isSparkSurface()) {
      deps.onSparkSurface();
      cleanupInjectedProjects(true, true);
      return;
    }

    const nextSidebar = findSidebarRoot();
    if (!nextSidebar) {
      if (panel || sidebarRoot) cleanupInjectedProjects(true, false);
      if (pendingPanelRetryCount < PANEL_READY_RETRY_LIMIT) {
        pendingPanelRetryCount += 1;
        scheduleRescan(PANEL_READY_RETRY_MS);
      }
      return;
    }

    if (sidebarRoot !== nextSidebar) {
      cleanupInjectedProjects(true, false);
      sidebarRoot = nextSidebar;
      attachSidebarWatchers(sidebarRoot);
      pendingPanelRetryCount = 0;
    }

    if (!isExpandedSidebar(nextSidebar)) {
      state.nativeConversationIds = new Set();
      state.unreadConversationIds = new Set();
      cleanupInjectedProjects(false, false);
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
    deps.onEnsureChatsList();
    deps.onSyncNativeChats();
    deps.onApplyNativeVisibility();
    panel?.render(state);
    deps.onAfterPanelRender?.();
    deps.onSyncPendingNewChat();
  }

  function nodeHasAlertElement(node: Node): boolean {
    if (!(node instanceof Element)) return false;
    if (node.closest(EXTENSION_HOST_SELECTOR)) {
      return false;
    }
    if (node.matches(DELETED_CHAT_ALERT_SELECTOR)) return true;
    return Boolean(node.querySelector(DELETED_CHAT_ALERT_SELECTOR));
  }

  function observeDocumentForSidebar() {
    rootObserver?.disconnect();
    rootObserver = new MutationObserver((mutations) => {
      const checkPendingAlert = Boolean(deps.hasPendingDeletedChatCheck?.());
      let hasRelevantChange = false;
      let sawPendingAlert = false;
      for (const mutation of mutations) {
        const targetEl = mutation.target instanceof Element ? mutation.target : null;
        if (targetEl) {
          if (targetEl.closest(EXTENSION_HOST_SELECTOR)) {
            continue;
          }
          // 流式输出与对话水合在 main 区域高频增删子节点；保留 f2cdd3a 跳过子树 querySelector 扫描的优化，
          // 仅在等待删除告警时对直接插入的 alert/snackbar 节点做 O(1) matches 检查。
          if (sidebarRoot && sidebarRoot.isConnected && targetEl.closest('main, [role="main"]')) {
            if (
              checkPendingAlert &&
              mutation.addedNodes.length > 0 &&
              Array.from(mutation.addedNodes).some(
                (node) => node instanceof Element && !node.closest(EXTENSION_HOST_SELECTOR) && node.matches(DELETED_CHAT_ALERT_SELECTOR)
              )
            ) {
              sawPendingAlert = true;
              hasRelevantChange = true;
              break;
            }
            continue;
          }
        }
        if (checkPendingAlert && mutation.addedNodes.length > 0) {
          const targetInsideAlert = Boolean(targetEl?.closest(DELETED_CHAT_ALERT_SELECTOR));
          if (targetInsideAlert || Array.from(mutation.addedNodes).some(nodeHasAlertElement)) {
            sawPendingAlert = true;
            hasRelevantChange = true;
            break;
          }
        }
        if (mutation.addedNodes.length > 0 || mutation.removedNodes.length > 0) {
          hasRelevantChange = true;
        }
      }
      if (sawPendingAlert) {
        scheduleRescan(0);
      } else if (hasRelevantChange) {
        scheduleRescan();
      }
    });
    rootObserver.observe(doc.body, { childList: true, subtree: true });
    scheduleRescan(0);
  }

  function setPendingNewChatProject(project: Project | null) {
    if (deps.isDisposed()) return;
    if (!project) {
      sharedOverlay?.pill.setProject(null);
      return;
    }
    ensureSharedOverlay().pill.setProject(project);
  }

  function showToast(message: string, action?: ToastAction) {
    if (deps.isDisposed() || isSparkSurface()) return;
    ensureSharedOverlay().toast.show(message, action);
  }

  function hasActiveOverlay(): boolean {
    return Boolean(panel?.hasActiveOverlay() || sharedOverlay?.toast.isOpen());
  }

  function dispose() {
    if (rescanTimer !== null) {
      win.clearTimeout(rescanTimer);
      rescanTimer = null;
    }
    rootObserver?.disconnect();
    rootObserver = null;
    cleanupInjectedProjects(true, true);
    pendingPanelRetryCount = 0;
  }

  return {
    observeDocumentForSidebar,
    scheduleRescan,
    rescanSidebar,
    getSidebarRoot: () => sidebarRoot,
    getPanel: () => panel,
    isExpandedSidebar,
    setPendingNewChatProject,
    hasActiveOverlay,
    showToast,
    dispose
  };
}
