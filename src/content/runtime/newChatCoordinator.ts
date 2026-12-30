import { getGeminiAccountRouteIndex } from '../../shared/accountScope';
import { normalizeChatUrl } from '../../shared/storage';
import type { NativeChatMetadata, Project, RuntimeState } from '../../shared/types';
import { getConversationId } from '../dom/anchors';
import {
  evaluatePendingNewChatTransition,
  extractAppConversationId,
  extractUserSlot,
  findNativeNewChatButton,
  isBlankNewChatUrl,
  isNativeNewChatButtonElement,
  type PendingNewChatTarget
} from '../pendingNewChat';
import { findComposer } from '../prompts/composer';

const NEW_CHAT_NAV_TIMEOUT_MS = 1500;

export interface NewChatCoordinatorDeps {
  doc: Document;
  win: Window;
  signal: AbortSignal;
  state: RuntimeState;
  now: () => number;
  getSidebarRoot: () => HTMLElement | null;
  getChatsList: () => HTMLElement | null;
  setPendingNewChatProject: (project: Project | null) => void;
  findNativeLinkByConversationId: (conversationId: string) => HTMLAnchorElement | null;
  readNativeMetadata: (conversationId: string, link: HTMLAnchorElement) => NativeChatMetadata;
  trackLeftActiveConversation: (previousActiveId: string) => void;
  clearUnreadTracking: () => void;
  clearLatchedUnread: (conversationId: string) => void;
  resetSilentDeleteTracking: () => void;
  onExpandProject: (projectId: string) => void;
  onAssignNewChat: (conversationId: string, project: Project, initialMetadata: NativeChatMetadata) => void;
  onRenderPanel: () => void;
  scheduleRescan: (delay?: number) => void;
  onUrlUpdated?: (previousUrl: string, nextUrl: string) => void;
  onRouteSlotChanged?: (previousUrl: string, nextUrl: string) => void;
  onClearPendingOpenChat?: () => void;
  getScopeKey?: () => string | null;
  getContextVersion?: () => number;
}

export interface NewChatCoordinator {
  handleNewChatInProject(projectId: string): void;
  clearPendingNewChat(): void;
  syncPendingNewChatProject(): void;
  syncActiveConversationFromUrl(triggeredByPopstate?: boolean): void;
  getPendingProjectId(): string | null;
  dispose(): void;
}

export function createNewChatCoordinator(deps: NewChatCoordinatorDeps): NewChatCoordinator {
  const { doc, win, signal, state } = deps;

  let pendingNewChatTarget: PendingNewChatTarget | null = null;
  const pendingNewChatNavTimers = new Set<number>();
  let lastKnownUrl = win.location.href;
  let lastHistoryNavClickAt = 0;

  function clearPendingNewChatNavTimers() {
    for (const timer of pendingNewChatNavTimers) win.clearTimeout(timer);
    pendingNewChatNavTimers.clear();
  }

  function clearPendingNewChat() {
    clearPendingNewChatNavTimers();
    pendingNewChatTarget = null;
    deps.setPendingNewChatProject(null);
  }

  function syncPendingNewChatProject() {
    const target = pendingNewChatTarget;
    if (!target) return;
    const project = state.projects.find((item) => item.id === target.projectId);
    if (!project) {
      clearPendingNewChat();
      return;
    }
    deps.setPendingNewChatProject(isBlankNewChatUrl(win.location.href, win.location.origin) ? project : null);
  }

  function focusNewChatComposer() {
    const composer = findComposer();
    if (composer && composer.isConnected && !composer.contains(doc.activeElement)) {
      composer.focus({ preventScroll: true });
    }
  }

  function triggerNativeNewChat(target: PendingNewChatTarget) {
    const button = findNativeNewChatButton(deps.getSidebarRoot(), deps.getChatsList(), win.location.origin);
    if (!button) {
      clearPendingNewChat();
      return;
    }
    button.click();
    if (win.location.href !== lastKnownUrl) {
      syncActiveConversationFromUrl();
    }
    if (pendingNewChatTarget !== target) return;
    if (isBlankNewChatUrl(win.location.href, win.location.origin)) {
      clearPendingNewChatNavTimers();
      syncPendingNewChatProject();
      focusNewChatComposer();
      return;
    }
    for (const delay of [80, 260, 600, NEW_CHAT_NAV_TIMEOUT_MS]) {
      const timer = win.setTimeout(() => {
        pendingNewChatNavTimers.delete(timer);
        if (win.location.href !== lastKnownUrl) syncActiveConversationFromUrl();
        if (pendingNewChatTarget !== target) return;
        if (isBlankNewChatUrl(win.location.href, win.location.origin)) {
          clearPendingNewChatNavTimers();
          syncPendingNewChatProject();
          focusNewChatComposer();
        } else if (delay === NEW_CHAT_NAV_TIMEOUT_MS) {
          clearPendingNewChat();
        }
      }, delay);
      pendingNewChatNavTimers.add(timer);
    }
  }

  function handleNewChatInProject(projectId: string) {
    const scopeKey = deps.getScopeKey ? deps.getScopeKey() : 'default';
    if (!scopeKey) return;
    const project = state.projects.find((item) => item.id === projectId);
    if (!project) return;
    deps.onClearPendingOpenChat?.();
    lastHistoryNavClickAt = 0;
    lastKnownUrl = win.location.href;
    clearPendingNewChatNavTimers();
    pendingNewChatTarget = {
      projectId,
      scopeKey,
      contextVersion: deps.getContextVersion?.() ?? 0,
      baselineConversationIds: new Set([...state.nativeConversationIds, ...state.chatIndex.keys()])
    };
    if (isBlankNewChatUrl(win.location.href, win.location.origin)) {
      focusNewChatComposer();
      deps.setPendingNewChatProject(project);
    } else {
      deps.setPendingNewChatProject(null);
      triggerNativeNewChat(pendingNewChatTarget);
    }
  }

  function syncActiveConversationFromUrl(triggeredByPopstate = false) {
    const previousUrl = lastKnownUrl;
    const previousActiveId = state.activeConversationId;
    const nextUrl = win.location.href;
    lastKnownUrl = nextUrl;
    const nextId = getConversationId(nextUrl);
    const strictAppId = extractAppConversationId(nextUrl, win.location.origin);
    const activeChanged = nextId !== previousActiveId;
    const routeSlotChanged =
      previousUrl !== nextUrl &&
      getGeminiAccountRouteIndex(previousUrl) !== getGeminiAccountRouteIndex(nextUrl);
    const userSlotChanged =
      routeSlotChanged ||
      (previousUrl !== nextUrl &&
        extractUserSlot(previousUrl, win.location.origin) !== extractUserSlot(nextUrl, win.location.origin));
    let clearedUnread = false;
    if (userSlotChanged) {
      deps.clearUnreadTracking();
      deps.resetSilentDeleteTracking();
      if (state.unreadConversationIds.size > 0) {
        state.unreadConversationIds.clear();
        clearedUnread = true;
      }
    }
    state.activeConversationId = nextId;
    if (strictAppId) {
      deps.clearLatchedUnread(strictAppId);
      if (state.unreadConversationIds.delete(strictAppId)) {
        clearedUnread = true;
      }
    }
    if (!userSlotChanged && previousActiveId && previousActiveId !== nextId) {
      deps.trackLeftActiveConversation(previousActiveId);
    }
    deps.onUrlUpdated?.(previousUrl, nextUrl);
    if (routeSlotChanged) {
      deps.onRouteSlotChanged?.(previousUrl, nextUrl);
    }

    if (pendingNewChatTarget && userSlotChanged) {
      clearPendingNewChat();
    }

    const target = pendingNewChatTarget;
    if (target && (previousUrl !== nextUrl || triggeredByPopstate)) {
      const project = state.projects.find((item) => item.id === target.projectId);
      const previousWasBlankNewChat = isBlankNewChatUrl(previousUrl, win.location.origin);
      const nextIsBlankNewChat = isBlankNewChatUrl(nextUrl, win.location.origin);
      const decision = evaluatePendingNewChatTransition({
        target,
        previousWasBlankNewChat,
        nextIsBlankNewChat,
        nextConversationId: extractAppConversationId(nextUrl, win.location.origin),
        currentScopeKey: deps.getScopeKey ? deps.getScopeKey() : 'default',
        currentContextVersion: deps.getContextVersion?.() ?? 0,
        projectExists: Boolean(project),
        // 原生侧栏可能先于路由更新出现新对话，已有历史由点击时的快照覆盖。
        knownConversationIds: new Set(
          Array.from(state.chatIndex.values())
            .filter((chat) => Boolean(chat.projectId))
            .map((chat) => chat.conversationId)
        ),
        triggeredByHistoryClick: deps.now() - lastHistoryNavClickAt <= 1200,
        triggeredByPopstate
      });
      if (decision.kind === 'disarm') clearPendingNewChat();
      if (decision.kind === 'keep' && nextIsBlankNewChat) {
        clearPendingNewChatNavTimers();
        syncPendingNewChatProject();
        if (!previousWasBlankNewChat) {
          win.requestAnimationFrame(() => {
            if (pendingNewChatTarget !== target || !isBlankNewChatUrl(win.location.href, win.location.origin)) return;
            focusNewChatComposer();
            syncPendingNewChatProject();
          });
        }
      }
      if (decision.kind === 'assign' && project) {
        clearPendingNewChat();
        deps.onExpandProject(decision.projectId);
        const { conversationId } = decision;
        const link = deps.findNativeLinkByConversationId(conversationId);
        const initialMetadata = link ? deps.readNativeMetadata(conversationId, link) : {
          conversationId,
          title: 'New chat',
          lastUrl: normalizeChatUrl(nextUrl, conversationId) ?? `/app/${conversationId}`
        };
        deps.onAssignNewChat(conversationId, project, initialMetadata);
        return;
      }
    }
    if (activeChanged || clearedUnread) deps.onRenderPanel();
  }

  doc.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    // composedPath 保留 Projects Shadow DOM 内的真实链接。
    const path = event.composedPath();
    const link = path.find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement);
    if (link && extractAppConversationId(link.href, win.location.origin) !== null) {
      lastHistoryNavClickAt = deps.now();
      clearPendingNewChat();
      return;
    }
    const clickedNativeNewChat = path.some((node) =>
      node instanceof Element &&
      isNativeNewChatButtonElement(node, deps.getSidebarRoot(), deps.getChatsList(), win.location.origin)
    );
    if (clickedNativeNewChat) {
      deps.onClearPendingOpenChat?.();
      if (pendingNewChatTarget) {
        clearPendingNewChat();
      }
    }
  }, { capture: true, signal });

  win.addEventListener('popstate', () => {
    syncActiveConversationFromUrl(true);
    deps.scheduleRescan(0);
  }, { signal });

  // Gemini 切换对话走 SPA history.pushState（不触发 popstate），使用原生 Navigation API 实时同步活跃对话。
  const nav = (win as Window & { navigation?: EventTarget }).navigation;
  nav?.addEventListener?.('currententrychange', (event) => {
    // 历史遍历的 currententrychange 可能先于 popstate 到达。
    const { navigationType } = event as Event & { navigationType?: string };
    syncActiveConversationFromUrl(navigationType === 'traverse');
    deps.scheduleRescan(0);
  }, { signal });

  return {
    handleNewChatInProject,
    clearPendingNewChat,
    syncPendingNewChatProject,
    syncActiveConversationFromUrl,
    getPendingProjectId: () => pendingNewChatTarget?.projectId ?? null,
    dispose: clearPendingNewChat
  };
}
