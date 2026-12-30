import { getGeminiAccountRouteIndex } from '../../shared/accountScope';
import { isRecord, isSafeId } from '../../shared/storage';
import type { RuntimeState } from '../../shared/types';
import { findDeletedChatAlert } from '../dom/deletedChatAlert';
import { extractAppConversationId, extractUserSlot, isBlankNewChatUrl } from '../pendingNewChat';

export const PENDING_OPEN_CHAT_SESSION_KEY = 'gp_pending_open_chat_v1';
export const PENDING_OPEN_CHAT_TTL_MS = 20_000;
export const POST_RENDER_FADE_DELAY_MS = 60;

const USER_SLOT_VALUE_PATTERN = /^\/u\/\d+$/;

interface PendingOpenChat {
  conversationId: string;
  projectId: string;
  userSlot: string | null;
  startedAt: number;
}

export interface DeletedChatOpenTrackerDeps {
  doc: Document;
  win: Window;
  state: RuntimeState;
  now: () => number;
  isStateReady: () => boolean;
  isDisposed: () => boolean;
  shouldDelayForFade: () => boolean;
  onDetectedDeletedChat: (conversationId: string) => void;
}

export interface DeletedChatOpenTracker {
  recordOpenChatAttempt(conversationId: string): void;
  clear(): void;
  hasPending(): boolean;
  syncFromUrl(previousUrl: string, nextUrl: string): void;
  reconcileAfterRender(): void;
  dispose(): void;
}

function normalizeStoredSlotToRouteIndex(slot: string | null): string {
  if (!slot) return '0';
  return getGeminiAccountRouteIndex(slot);
}

export function createDeletedChatOpenTracker(deps: DeletedChatOpenTrackerDeps): DeletedChatOpenTracker {
  const { doc, win, state } = deps;

  let fadeDelayTimer: number | null = null;
  let renderedConversationIds = new Set<string>();

  function removeFromSessionStorage() {
    try {
      win.sessionStorage?.removeItem(PENDING_OPEN_CHAT_SESSION_KEY);
    } catch {
      // 隐私模式或禁用 storage 时静默降级为纯内存态。
    }
  }

  function saveToSessionStorage(entry: PendingOpenChat) {
    try {
      win.sessionStorage?.setItem(PENDING_OPEN_CHAT_SESSION_KEY, JSON.stringify(entry));
    } catch {
      // 隐私模式或禁用 storage 时静默降级为纯内存态。
    }
  }

  function loadFromSessionStorage(): PendingOpenChat | null {
    try {
      const raw = win.sessionStorage?.getItem(PENDING_OPEN_CHAT_SESSION_KEY);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) {
        removeFromSessionStorage();
        return null;
      }
      const { conversationId, projectId, userSlot, startedAt } = parsed;
      const validUserSlot =
        userSlot === null || (typeof userSlot === 'string' && USER_SLOT_VALUE_PATTERN.test(userSlot));
      if (
        !isSafeId(conversationId) ||
        !isSafeId(projectId) ||
        !validUserSlot ||
        typeof startedAt !== 'number' ||
        !Number.isFinite(startedAt)
      ) {
        removeFromSessionStorage();
        return null;
      }
      const elapsed = deps.now() - startedAt;
      if (elapsed < 0 || elapsed > PENDING_OPEN_CHAT_TTL_MS) {
        removeFromSessionStorage();
        return null;
      }
      return { conversationId, projectId, userSlot, startedAt };
    } catch {
      return null;
    }
  }

  let pending: PendingOpenChat | null = loadFromSessionStorage();

  function cancelFadeDelayTimer() {
    if (fadeDelayTimer !== null) {
      win.clearTimeout(fadeDelayTimer);
      fadeDelayTimer = null;
    }
  }

  function clear() {
    pending = null;
    cancelFadeDelayTimer();
    removeFromSessionStorage();
  }

  function getValidPending(): PendingOpenChat | null {
    if (!pending) return null;
    const elapsed = deps.now() - pending.startedAt;
    if (elapsed < 0 || elapsed > PENDING_OPEN_CHAT_TTL_MS) {
      clear();
      return null;
    }
    const currentRouteIndex = getGeminiAccountRouteIndex(win.location.href);
    if (normalizeStoredSlotToRouteIndex(pending.userSlot) !== currentRouteIndex) {
      clear();
      return null;
    }
    return pending;
  }

  function recordRenderedConversations() {
    const next = new Set<string>();
    for (const [id, ref] of state.chatIndex) {
      if (ref.projectId && state.expandedProjectIds.has(ref.projectId)) {
        next.add(id);
      }
    }
    renderedConversationIds = next;
  }

  function recordOpenChatAttempt(conversationId: string) {
    cancelFadeDelayTimer();
    if (!isSafeId(conversationId)) {
      clear();
      return;
    }
    const projectId = state.chatIndex.get(conversationId)?.projectId ?? null;
    if (!projectId || !isSafeId(projectId)) {
      clear();
      return;
    }
    // 仅保存公开路由标识与时间戳，避免将任何账号邮箱或凭证写入页面可读的 sessionStorage。
    const entry: PendingOpenChat = {
      conversationId,
      projectId,
      userSlot: extractUserSlot(win.location.href, win.location.origin),
      startedAt: deps.now()
    };
    pending = entry;
    saveToSessionStorage(entry);
  }

  function hasPending(): boolean {
    return getValidPending() !== null;
  }

  function syncFromUrl(previousUrl: string, nextUrl: string) {
    if (
      previousUrl !== nextUrl &&
      getGeminiAccountRouteIndex(previousUrl) !== getGeminiAccountRouteIndex(nextUrl)
    ) {
      clear();
      return;
    }
    const nextId = extractAppConversationId(nextUrl, win.location.origin);
    if (!nextId) return;

    const current = getValidPending();
    if (current) {
      if (current.conversationId !== nextId) {
        clear();
      }
      return;
    }

    if (!deps.isStateReady() || !isSafeId(nextId)) return;
    const projectId = state.chatIndex.get(nextId)?.projectId ?? null;
    if (!projectId || !isSafeId(projectId)) return;
    // 地址栏/书签直达后若触发 SPA 重定向回 /app，仅用纯内存态捕捉告警而不覆写 sessionStorage。
    pending = {
      conversationId: nextId,
      projectId,
      userSlot: extractUserSlot(nextUrl, win.location.origin),
      startedAt: deps.now()
    };
  }

  function reconcileAfterRender() {
    if (!deps.isStateReady() || deps.isDisposed()) return;
    const current = getValidPending();
    if (!current) {
      recordRenderedConversations();
      return;
    }
    if (state.chatIndex.get(current.conversationId)?.projectId !== current.projectId) {
      clear();
      recordRenderedConversations();
      return;
    }
    const currentAppId = extractAppConversationId(win.location.href, win.location.origin);
    const urlMatchesAttempt =
      isBlankNewChatUrl(win.location.href, win.location.origin) ||
      currentAppId === current.conversationId;
    if (!urlMatchesAttempt) {
      recordRenderedConversations();
      return;
    }
    if (!findDeletedChatAlert(doc, current.conversationId)) {
      recordRenderedConversations();
      return;
    }

    const targetId = current.conversationId;
    const shouldDelay =
      deps.shouldDelayForFade() &&
      state.expandedProjectIds.has(current.projectId) &&
      !renderedConversationIds.has(targetId);
    clear();

    if (shouldDelay) {
      // 整页刷新后先保留一帧条目渲染，再触发静默淡出补位。
      fadeDelayTimer = win.setTimeout(() => {
        fadeDelayTimer = null;
        if (!deps.isDisposed()) {
          deps.onDetectedDeletedChat(targetId);
        }
      }, POST_RENDER_FADE_DELAY_MS);
    } else {
      deps.onDetectedDeletedChat(targetId);
    }
  }

  function dispose() {
    // 保留 sessionStorage 中的跳转意图，避免硬刷新卸载前误清待检测记录。
    cancelFadeDelayTimer();
    pending = null;
    renderedConversationIds.clear();
  }

  return {
    recordOpenChatAttempt,
    clear,
    hasPending,
    syncFromUrl,
    reconcileAfterRender,
    dispose
  };
}
