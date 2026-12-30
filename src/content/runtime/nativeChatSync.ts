import { getGeminiAccountRouteIndex } from '../../shared/accountScope';
import { TRAILING_PINNED_TITLE_PATTERN } from '../../shared/storage';
import type { BackgroundRequest, BackgroundResponse, NativeChatMetadata, RuntimeState } from '../../shared/types';
import {
  findChatRowElement,
  findChatsListContainer,
  findChatsSection,
  getConversationId,
  getConversationIdFromChatRow
} from '../dom/anchors';
import {
  extractVerifiedConversationId,
  findVerifiedNativeChatLink,
  isVerifiedNativeChatLink,
  queryVerifiedNativeChatLinks,
  queryVerifiedNativeChatLinksByIds
} from '../dom/chatDom';
import { hasNativeChatKebab, type NativeChatAction, triggerNativeChatAction } from '../dom/nativeChatActions';
import {
  type ConversationDomStatus,
  isNativeChatInProgress,
  isNativeChatNeedsInput,
  isNativeChatUnread,
  isRelevantUnreadMutation,
  mergeMissingProjectUnreadIds,
  reconcileConversationStatus,
  UNREAD_OBSERVED_ATTRIBUTES
} from '../dom/unread';
import { extractAppConversationId } from '../pendingNewChat';

export const HIDDEN_ATTR = 'data-gp-native-hidden';
export const SILENT_DELETE_CONFIRM_MS = 350;
const CONFIRMED_DELETE_TTL_MS = 20_000;
const RESCAN_DELAY_MS = 350;

export interface NativeChatSyncDeps {
  doc: Document;
  win: Window;
  state: RuntimeState;
  now: () => number;
  isStateReady: () => boolean;
  isDisposed: () => boolean;
  isAccountConfirmed?: () => boolean;
  getSidebarRoot: () => HTMLElement | null;
  isSidebarExpanded: (sidebar: HTMLElement) => boolean;
  sendMessage: (message: BackgroundRequest) => Promise<BackgroundResponse>;
  scheduleRescan: (delay?: number) => void;
  clearDragFeedback: () => void;
  onConfirmedNativeDelete: (conversationId: string) => void;
  onSilentNativeDelete: (conversationId: string) => void;
  onChatListSettled?: () => void;
  isPendingChatMove?: (conversationId: string) => boolean;
}

export interface NativeChatSync {
  getChatsList(): HTMLElement | null;
  ensureChatsList(): void;
  detachChatsList(): void;
  syncNativeChatsFromDom(): void;
  applyNativeChatVisibility(): void;
  findNativeLinkByConversationId(conversationId: string): HTMLAnchorElement | null;
  readNativeMetadata(conversationId: string, link: HTMLAnchorElement): NativeChatMetadata;
  canRunNativeChatAction(conversationId: string): boolean;
  handleNativeChatAction(conversationId: string, action: NativeChatAction): Promise<boolean>;
  trackLeftActiveConversation(previousActiveId: string): void;
  clearUnreadTracking(): void;
  clearLatchedUnread(conversationId: string): void;
  clearConversationTracking(conversationId: string): void;
  resetSilentDeleteTracking(): void;
  onAccountContextChanged(nextScopeKey: string | null, previousScopeKey: string | null): void;
  isNativeChatListConsistent(): boolean;
  isNativeConversationAllowed(conversationId: string, link?: HTMLAnchorElement | null): boolean;
  dispose(): void;
}

interface PendingSilentDelete {
  detectedAt: number;
  olderAnchorIds: string[];
  hadNewerAnchor: boolean;
}

function hasNewOlderTail(
  prevOrder: readonly string[],
  currOrder: readonly string[],
  prevSet: ReadonlySet<string>
): boolean {
  if (prevOrder.length === 0 || currOrder.length === 0) return false;
  let lastPrevIdx = -1;
  for (let i = currOrder.length - 1; i >= 0; i -= 1) {
    if (prevSet.has(currOrder[i])) {
      lastPrevIdx = i;
      break;
    }
  }
  return lastPrevIdx >= 0 && lastPrevIdx < currOrder.length - 1;
}

function normalizeTitle(value: string): string {
  return value
    .replace(/\s+/g, ' ')
    .replace(TRAILING_PINNED_TITLE_PATTERN, '')
    .trim();
}

export function createNativeChatSync(deps: NativeChatSyncDeps): NativeChatSync {
  const { doc, win, state } = deps;

  let chatsList: HTMLElement | null = null;
  let chatsObserver: MutationObserver | null = null;
  let scanPending = false;
  const confirmedNativeDeletes = new Map<string, number>();
  let previousNativeOrder: string[] = [];
  const pendingSilentDeletes = new Map<string, PendingSilentDelete>();
  // 纯内存态：追踪后台流式生成中的对话，以及无原生 unread 标记时的生成完成未读锁存。
  const inProgressConversationIds = new Set<string>();
  const latchedUnreadConversationIds = new Set<string>();
  // 切号防串写屏障：记录旧对话列表所属作用域；切回同一账号时解除屏障，切到其他账号时等待列表替换。
  const staleAccountChatIds = new Set<string>();
  let staleBarrierOwnerScopeKey: string | null = null;
  let activeScopeKey: string | null = null;
  let settledScopeKey: string | null = null;
  let lastConsistent = false;

  function isAccountReady(): boolean {
    return deps.isStateReady() && (deps.isAccountConfirmed ? deps.isAccountConfirmed() : true);
  }

  function linkMatchesCurrentRouteSlot(link: HTMLAnchorElement): boolean {
    return getGeminiAccountRouteIndex(link.href) === getGeminiAccountRouteIndex(win.location.href);
  }

  function clearNativeHiddenMarks(root: ParentNode | null) {
    if (!root) return;
    root.querySelectorAll<HTMLElement>(`[${HIDDEN_ATTR}]`).forEach((node) => node.removeAttribute(HIDDEN_ATTR));
  }

  function evaluateChatListConsistency(listRoot: HTMLElement | null): {
    consistent: boolean;
    matchingLinks: HTMLAnchorElement[];
    hasPendingListMismatch: boolean;
  } {
    if (!isAccountReady() || deps.isDisposed()) {
      lastConsistent = false;
      return { consistent: false, matchingLinks: [], hasPendingListMismatch: false };
    }
    if (!listRoot) {
      lastConsistent = staleAccountChatIds.size === 0;
      if (lastConsistent && activeScopeKey && settledScopeKey !== activeScopeKey) {
        settledScopeKey = activeScopeKey;
        deps.onChatListSettled?.();
      }
      return { consistent: lastConsistent, matchingLinks: [], hasPendingListMismatch: false };
    }

    const allLinks = queryVerifiedNativeChatLinks(listRoot, win.location.origin);
    const matchingLinks: HTMLAnchorElement[] = [];
    let hasMismatchedSlot = false;
    let hasStaleOverlap = false;

    for (const link of allLinks) {
      const id = extractVerifiedConversationId(link, win.location.origin);
      if (!id) continue;
      if (!linkMatchesCurrentRouteSlot(link)) {
        hasMismatchedSlot = true;
        continue;
      }
      if (staleAccountChatIds.has(id)) {
        hasStaleOverlap = true;
      }
      matchingLinks.push(link);
    }

    if (hasMismatchedSlot || hasStaleOverlap) {
      lastConsistent = false;
      return { consistent: false, matchingLinks: [], hasPendingListMismatch: true };
    }

    // 聊天列表已无跨槽位链接且不再包含旧账号对话，确认列表已切换到当前账号。
    staleAccountChatIds.clear();
    staleBarrierOwnerScopeKey = null;
    lastConsistent = true;
    if (activeScopeKey && settledScopeKey !== activeScopeKey) {
      settledScopeKey = activeScopeKey;
      deps.onChatListSettled?.();
    }
    return { consistent: true, matchingLinks, hasPendingListMismatch: false };
  }

  function onAccountContextChanged(nextScopeKey: string | null, previousScopeKey: string | null) {
    if (nextScopeKey === previousScopeKey) return;
    // 在切离上一已确认账号前记录其当前侧栏原生对话 ID 与归属作用域，防止新账号先确认而列表延迟切换时串写。
    if (previousScopeKey !== null) {
      const observedIds = new Set<string>(state.nativeConversationIds);
      if (chatsList) {
        for (const link of queryVerifiedNativeChatLinks(chatsList, win.location.origin)) {
          const id = extractVerifiedConversationId(link, win.location.origin);
          if (id) observedIds.add(id);
        }
      }
      if (observedIds.size > 0) {
        staleAccountChatIds.clear();
        for (const id of observedIds) staleAccountChatIds.add(id);
        staleBarrierOwnerScopeKey = previousScopeKey;
      }
    }
    // A -> B(未确认) -> A 切回原账号时，当前聊天列表即属于原账号本身，立即解除旧账号屏障。
    if (nextScopeKey !== null && nextScopeKey === staleBarrierOwnerScopeKey) {
      staleAccountChatIds.clear();
      staleBarrierOwnerScopeKey = null;
    }
    activeScopeKey = nextScopeKey;
    settledScopeKey = null;
    lastConsistent = false;
    confirmedNativeDeletes.clear();
    resetSilentDeleteTracking();
    clearUnreadTracking();
    state.nativeConversationIds = new Set();
    state.unreadConversationIds = new Set();
    clearNativeHiddenMarks(chatsList);
  }

  function isNativeChatListConsistent(): boolean {
    if (!isAccountReady() || deps.isDisposed()) return false;
    if (!chatsList) return lastConsistent;
    return evaluateChatListConsistency(chatsList).consistent;
  }

  function isNativeConversationAllowed(conversationId: string, link?: HTMLAnchorElement | null): boolean {
    if (!isNativeChatListConsistent()) return false;
    if (staleAccountChatIds.has(conversationId)) return false;
    if (link && !linkMatchesCurrentRouteSlot(link)) return false;
    return true;
  }

  function resetSilentDeleteTracking() {
    previousNativeOrder = [];
    pendingSilentDeletes.clear();
  }

  function isAtListTop(listRoot: HTMLElement, sidebarRoot: HTMLElement | null): boolean {
    let current: HTMLElement | null = listRoot;
    while (current && current !== doc.body) {
      if ((current.scrollTop || 0) > 2) return false;
      if (current === sidebarRoot) break;
      current = current.parentElement;
    }
    return true;
  }

  function isSingleConversationRow(row: HTMLElement | null, expectedId: string): row is HTMLElement {
    const sidebarRoot = deps.getSidebarRoot();
    if (!row || row === chatsList || row === sidebarRoot || row.closest('#gemini-projects-host')) {
      return false;
    }
    const ids = new Set<string>();
    for (const candidate of queryVerifiedNativeChatLinks(row)) {
      const id = extractVerifiedConversationId(candidate);
      if (!id) continue;
      ids.add(id);
      if (ids.size > 1) return false;
    }
    return ids.size === 0 || (ids.size === 1 && ids.has(expectedId));
  }

  function getSafeNativeChatRow(
    row: HTMLElement,
    link: HTMLAnchorElement,
    listRoot: HTMLElement
  ): HTMLElement | null {
    const sidebarRoot = deps.getSidebarRoot();
    if (!listRoot.contains(row)) return null;
    if (row === listRoot || row === sidebarRoot || row === doc.body || row === doc.documentElement) return null;
    if (!row.contains(link)) return null;
    if (row.contains(doc.getElementById('gemini-projects-host'))) return null;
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
      ? queryVerifiedNativeChatLinks(row.parentElement).length
      : Number.POSITIVE_INFINITY;
    return parentConversationCount > 1 ? row : null;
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

  function readRowStatus(conversationId: string, link: HTMLAnchorElement): ConversationDomStatus {
    const row = chatsList ? findChatRowElement(link, chatsList) : null;
    const scope = isSingleConversationRow(row, conversationId) ? row : link;
    return {
      inProgress: isNativeChatInProgress(scope, link),
      needsInput: isNativeChatNeedsInput(scope, link),
      nativeUnread: isNativeChatUnread(scope, link)
    };
  }

  function aggregateConversationLinks(
    links: HTMLAnchorElement[],
    targetIds?: ReadonlySet<string>
  ): Map<string, { links: HTMLAnchorElement[]; status: ConversationDomStatus }> {
    const aggregated = new Map<string, { links: HTMLAnchorElement[]; status: ConversationDomStatus }>();
    for (const link of links) {
      const conversationId = getConversationId(link.href);
      if (!conversationId) continue;
      if (targetIds && !targetIds.has(conversationId)) continue;
      const rowStatus = readRowStatus(conversationId, link);
      const entry = aggregated.get(conversationId);
      if (entry) {
        entry.links.push(link);
        entry.status.inProgress = entry.status.inProgress || rowStatus.inProgress;
        entry.status.needsInput = entry.status.needsInput || rowStatus.needsInput;
        entry.status.nativeUnread = entry.status.nativeUnread || rowStatus.nativeUnread;
      } else {
        aggregated.set(conversationId, { links: [link], status: rowStatus });
      }
    }
    return aggregated;
  }

  function collectAffectedConversationIds(mutation: MutationRecord, listRoot: HTMLElement): Set<string> {
    const affected = new Set<string>();
    const targetElement = mutation.target instanceof Element ? mutation.target : null;
    if (targetElement && targetElement !== listRoot) {
      const directLink = targetElement.closest<HTMLAnchorElement>('a[href*="/app/"]');
      if (directLink && listRoot.contains(directLink)) {
        const id = extractVerifiedConversationId(directLink);
        if (id) {
          affected.add(id);
        }
      }
      const targetRow = findChatRowElement(targetElement, listRoot);
      if (targetRow && targetRow !== listRoot) {
        for (const link of queryVerifiedNativeChatLinks(targetRow)) {
          const id = extractVerifiedConversationId(link);
          if (id && isSingleConversationRow(targetRow, id)) {
            affected.add(id);
          }
        }
      }
    }
    for (const node of Array.from(mutation.addedNodes)) {
      if (!(node instanceof Element) || node.closest('#gemini-projects-host')) continue;
      if (node instanceof HTMLAnchorElement) {
        const id = extractVerifiedConversationId(node);
        if (id) affected.add(id);
      }
      for (const link of queryVerifiedNativeChatLinks(node)) {
        const id = extractVerifiedConversationId(link);
        if (id) affected.add(id);
      }
    }
    return affected;
  }

  function nodeHasConversationLink(node: Node): boolean {
    if (!(node instanceof Element)) return false;
    if (node.closest('#gemini-projects-host')) return false;
    if (node instanceof HTMLAnchorElement && isVerifiedNativeChatLink(node)) return true;
    return queryVerifiedNativeChatLinks(node).length > 0;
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

  function detachChatsList() {
    chatsList = null;
    chatsObserver?.disconnect();
    chatsObserver = null;
    resetSilentDeleteTracking();
  }

  function ensureChatsList() {
    const sidebarRoot = deps.getSidebarRoot();
    if (!sidebarRoot) return;
    const header = findChatsSection(sidebarRoot);
    if (!header) {
      deps.clearDragFeedback();
      detachChatsList();
      return;
    }

    const list = findChatsListContainer(header, sidebarRoot);
    if (!list) {
      deps.clearDragFeedback();
      detachChatsList();
      return;
    }
    if (list === chatsList) return;

    if (chatsList) deps.clearDragFeedback();
    resetSilentDeleteTracking();
    chatsList = list;
    chatsObserver?.disconnect();
    chatsObserver = new MutationObserver((mutations) => {
      if (deps.isDisposed()) return;
      const currentActiveId = extractAppConversationId(win.location.href, win.location.origin);
      let hasRelevant = false;
      let immediateUnreadChange = false;
      const affectedIds = new Set<string>();

      for (const mutation of mutations) {
        if (!isRelevantChatsMutation(mutation)) continue;
        hasRelevant = true;
        for (const id of collectAffectedConversationIds(mutation, list)) {
          affectedIds.add(id);
        }
      }

      if (affectedIds.size > 0) {
        const aggregated = aggregateConversationLinks(
          queryVerifiedNativeChatLinksByIds(list, affectedIds),
          affectedIds
        );
        for (const conversationId of affectedIds) {
          const entry = aggregated.get(conversationId);
          if (!entry) continue;
          const { isUnread, transitionedToUnread } = reconcileConversationStatus(
            conversationId,
            entry.status,
            currentActiveId,
            inProgressConversationIds,
            latchedUnreadConversationIds
          );
          if (transitionedToUnread || isUnread !== state.unreadConversationIds.has(conversationId)) {
            immediateUnreadChange = true;
          }
        }
      }

      if (hasRelevant) {
        deps.scheduleRescan(immediateUnreadChange ? 0 : RESCAN_DELAY_MS);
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

  function reconcileConfirmedNativeDeletes() {
    const sidebarRoot = deps.getSidebarRoot();
    if (!confirmedNativeDeletes.size || !sidebarRoot?.isConnected || !deps.isSidebarExpanded(sidebarRoot)) return;
    const now = deps.now();
    for (const [conversationId, expiresAt] of Array.from(confirmedNativeDeletes.entries())) {
      if (now > expiresAt) {
        confirmedNativeDeletes.delete(conversationId);
        continue;
      }
      const stillInSidebar =
        state.nativeConversationIds.has(conversationId) ||
        queryVerifiedNativeChatLinks(sidebarRoot).some((link) => extractVerifiedConversationId(link) === conversationId);
      if (!stillInSidebar) {
        confirmedNativeDeletes.delete(conversationId);
        pendingSilentDeletes.delete(conversationId);
        inProgressConversationIds.delete(conversationId);
        latchedUnreadConversationIds.delete(conversationId);
        state.unreadConversationIds.delete(conversationId);
        if (state.chatIndex.get(conversationId)?.projectId) {
          deps.onConfirmedNativeDelete(conversationId);
        }
      }
    }
  }

  function readNativeMetadata(conversationId: string, link: HTMLAnchorElement): NativeChatMetadata {
    const titleNode = link.querySelector('.title-text, [tooltiptruncationtext]');
    const title = normalizeTitle(titleNode?.textContent ?? '') ||
      normalizeTitle(link.textContent || '') ||
      state.chatIndex.get(conversationId)?.title ||
      'Untitled chat';
    return { conversationId, title, lastUrl: link.href };
  }

  function syncNativeChatsFromDom() {
    const activeAppId = extractAppConversationId(win.location.href, win.location.origin);
    if (activeAppId) {
      latchedUnreadConversationIds.delete(activeAppId);
    }

    const consistency = evaluateChatListConsistency(chatsList);
    if (!consistency.consistent) {
      resetSilentDeleteTracking();
      state.nativeConversationIds = new Set();
      state.unreadConversationIds = new Set();
      clearNativeHiddenMarks(chatsList);
      if (consistency.hasPendingListMismatch) {
        deps.scheduleRescan(120);
      }
      return;
    }

    if (!chatsList) {
      resetSilentDeleteTracking();
      state.nativeConversationIds = new Set();
      state.unreadConversationIds = mergeMissingProjectUnreadIds(
        new Set(),
        latchedUnreadConversationIds,
        inProgressConversationIds,
        state.chatIndex,
        activeAppId
      );
      reconcileConfirmedNativeDeletes();
      return;
    }

    const updates: NativeChatMetadata[] = [];
    const nativeConversationIds = new Set<string>();
    const unreadConversationIds = new Set<string>();
    const aggregated = aggregateConversationLinks(consistency.matchingLinks);
    const currOrder = Array.from(aggregated.keys());
    const currSet = nativeConversationIds;
    for (const [conversationId, { links, status }] of aggregated) {
      nativeConversationIds.add(conversationId);

      const { isUnread } = reconcileConversationStatus(
        conversationId,
        status,
        activeAppId,
        inProgressConversationIds,
        latchedUnreadConversationIds
      );
      if (isUnread) unreadConversationIds.add(conversationId);

      const metadataLink = links.find((link) => Boolean(link.querySelector('.title-text, [tooltiptruncationtext]'))) ?? links[0];
      const chat = readNativeMetadata(conversationId, metadataLink);
      const existing = state.chatIndex.get(conversationId);
      if (existing?.title !== chat.title || existing?.lastUrl !== chat.lastUrl) updates.push(chat);
    }

    // 窗口跃迁安全检测：仅在侧栏展开且存在稳定更旧锚点时静默解除跨端/原生侧栏已删对话归属。
    const sidebarRoot = deps.getSidebarRoot();
    const confirmedSilentDeletes: string[] = [];
    let nextConfirmDelay: number | null = null;
    if (
      !chatsList.isConnected ||
      !sidebarRoot?.isConnected ||
      !deps.isSidebarExpanded(sidebarRoot) ||
      currOrder.length === 0
    ) {
      resetSilentDeleteTracking();
    } else if (!deps.isStateReady() || deps.isDisposed()) {
      pendingSilentDeletes.clear();
      previousNativeOrder = [];
    } else {
      for (const id of Array.from(pendingSilentDeletes.keys())) {
        if (
          currSet.has(id) ||
          confirmedNativeDeletes.has(id) ||
          !state.chatIndex.get(id)?.projectId ||
          deps.isPendingChatMove?.(id)
        ) {
          pendingSilentDeletes.delete(id);
        }
      }

      const prevSet = new Set(previousNativeOrder);
      const newOlderTail =
        previousNativeOrder.length > 0 &&
        hasNewOlderTail(previousNativeOrder, currOrder, prevSet);
      const atListTop = isAtListTop(chatsList, sidebarRoot);
      const now = deps.now();

      if (previousNativeOrder.length > 0) {
        for (let i = 0; i < previousNativeOrder.length; i += 1) {
          const id = previousNativeOrder[i];
          if (
            currSet.has(id) ||
            pendingSilentDeletes.has(id) ||
            confirmedNativeDeletes.has(id) ||
            deps.isPendingChatMove?.(id) ||
            !state.chatIndex.get(id)?.projectId
          ) {
            continue;
          }
          const olderAnchorIds = previousNativeOrder.slice(i + 1).filter((anchorId) => currSet.has(anchorId));
          const hadNewerAnchor = previousNativeOrder.slice(0, i).some((anchorId) => currSet.has(anchorId));
          if (olderAnchorIds.length > 0 && (hadNewerAnchor || (!newOlderTail && atListTop))) {
            pendingSilentDeletes.set(id, { detectedAt: now, olderAnchorIds, hadNewerAnchor });
          }
        }
      }

      for (const [id, candidate] of Array.from(pendingSilentDeletes.entries())) {
        const stillHasOlderAnchor = candidate.olderAnchorIds.some((anchorId) => currSet.has(anchorId));
        if (!stillHasOlderAnchor || (!candidate.hadNewerAnchor && (newOlderTail || !atListTop))) {
          pendingSilentDeletes.delete(id);
          continue;
        }
        const elapsed = now - candidate.detectedAt;
        if (elapsed < SILENT_DELETE_CONFIRM_MS) {
          const remaining = Math.max(16, SILENT_DELETE_CONFIRM_MS - elapsed);
          nextConfirmDelay = nextConfirmDelay === null ? remaining : Math.min(nextConfirmDelay, remaining);
          continue;
        }
        const stillInSidebar = queryVerifiedNativeChatLinks(sidebarRoot).some(
          (link) => extractVerifiedConversationId(link) === id
        );
        if (stillInSidebar) {
          pendingSilentDeletes.delete(id);
          continue;
        }
        pendingSilentDeletes.delete(id);
        inProgressConversationIds.delete(id);
        latchedUnreadConversationIds.delete(id);
        unreadConversationIds.delete(id);
        confirmedSilentDeletes.push(id);
      }

      previousNativeOrder = currOrder;
    }

    for (const id of Array.from(inProgressConversationIds)) {
      if (!nativeConversationIds.has(id) && !state.chatIndex.get(id)?.projectId) {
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
    mergeMissingProjectUnreadIds(
      unreadConversationIds,
      latchedUnreadConversationIds,
      inProgressConversationIds,
      state.chatIndex,
      activeAppId
    );
    state.nativeConversationIds = nativeConversationIds;
    state.unreadConversationIds = unreadConversationIds;
    reconcileConfirmedNativeDeletes();

    if (nextConfirmDelay !== null) {
      deps.scheduleRescan(nextConfirmDelay);
    }
    for (const id of confirmedSilentDeletes) {
      deps.onSilentNativeDelete(id);
    }

    if (!isAccountReady() || scanPending || !updates.length || deps.isDisposed()) return;
    scanPending = true;
    void deps.sendMessage({ type: 'upsertChatRefs', chats: updates }).then((response) => {
      if (!response.ok) throw new Error(response.error);
    }).catch((error) => {
      console.warn('[gemini-projects] could not sync chat metadata', error);
    }).finally(() => { scanPending = false; });
  }

  function applyNativeChatVisibility() {
    if (!chatsList) return;
    if (!isNativeChatListConsistent()) {
      clearNativeHiddenMarks(chatsList);
      return;
    }

    const touchedRows = new Set<HTMLElement>();
    for (const link of queryVerifiedNativeChatLinks(chatsList, win.location.origin)) {
      if (!linkMatchesCurrentRouteSlot(link)) continue;
      const row = findChatRowElement(link, chatsList);
      const conversationId = getConversationId(link.href) || getConversationIdFromChatRow(row);
      const target = getNativeChatVisibilityTarget(row, link, chatsList);
      if (!conversationId || !target || staleAccountChatIds.has(conversationId)) continue;

      touchedRows.add(target);
      if (state.chatIndex.get(conversationId)?.projectId) {
        if (target.getAttribute(HIDDEN_ATTR) !== 'true') {
          target.setAttribute(HIDDEN_ATTR, 'true');
        }
      } else if (target.hasAttribute(HIDDEN_ATTR)) {
        target.removeAttribute(HIDDEN_ATTR);
      }
    }

    chatsList.querySelectorAll<HTMLElement>(`[${HIDDEN_ATTR}]`).forEach((node) => {
      if (!touchedRows.has(node)) node.removeAttribute(HIDDEN_ATTR);
    });
  }

  function findNativeLinkByConversationId(conversationId: string): HTMLAnchorElement | null {
    if (staleAccountChatIds.has(conversationId)) return null;
    const sidebarRoot = deps.getSidebarRoot();
    const roots: ParentNode[] = [chatsList, sidebarRoot, doc].filter(Boolean) as ParentNode[];
    const link = findVerifiedNativeChatLink(conversationId, roots, win.location.origin);
    if (!link || !linkMatchesCurrentRouteSlot(link)) return null;
    return link;
  }

  function trackLeftActiveConversation(previousActiveId: string) {
    const previousLink = findNativeLinkByConversationId(previousActiveId);
    if (!previousLink) return;
    const previousRow = chatsList ? findChatRowElement(previousLink, chatsList) : null;
    const previousScope = isSingleConversationRow(previousRow, previousActiveId) ? previousRow : previousLink;
    if (isNativeChatInProgress(previousScope, previousLink)) {
      inProgressConversationIds.add(previousActiveId);
    } else {
      inProgressConversationIds.delete(previousActiveId);
    }
  }

  function clearUnreadTracking() {
    inProgressConversationIds.clear();
    latchedUnreadConversationIds.clear();
  }

  function clearLatchedUnread(conversationId: string) {
    latchedUnreadConversationIds.delete(conversationId);
  }

  function clearConversationTracking(conversationId: string) {
    confirmedNativeDeletes.delete(conversationId);
    pendingSilentDeletes.delete(conversationId);
    inProgressConversationIds.delete(conversationId);
    latchedUnreadConversationIds.delete(conversationId);
    state.unreadConversationIds.delete(conversationId);
  }

  function canRunNativeChatAction(conversationId: string): boolean {
    return hasNativeChatKebab(conversationId, chatsList);
  }

  async function handleNativeChatAction(conversationId: string, action: NativeChatAction): Promise<boolean> {
    return triggerNativeChatAction(conversationId, action, chatsList, {
      onDeleteConfirmed: () => {
        confirmedNativeDeletes.set(conversationId, deps.now() + CONFIRMED_DELETE_TTL_MS);
        deps.scheduleRescan(RESCAN_DELAY_MS);
      }
    });
  }

  function dispose() {
    detachChatsList();
    confirmedNativeDeletes.clear();
    staleAccountChatIds.clear();
    staleBarrierOwnerScopeKey = null;
    activeScopeKey = null;
    settledScopeKey = null;
    lastConsistent = false;
    clearUnreadTracking();
    doc.querySelectorAll<HTMLElement>(`[${HIDDEN_ATTR}]`).forEach((node) => node.removeAttribute(HIDDEN_ATTR));
  }

  return {
    getChatsList: () => chatsList,
    ensureChatsList,
    detachChatsList,
    syncNativeChatsFromDom,
    applyNativeChatVisibility,
    findNativeLinkByConversationId,
    readNativeMetadata,
    canRunNativeChatAction,
    handleNativeChatAction,
    trackLeftActiveConversation,
    clearUnreadTracking,
    clearLatchedUnread,
    clearConversationTracking,
    resetSilentDeleteTracking,
    onAccountContextChanged,
    isNativeChatListConsistent,
    isNativeConversationAllowed,
    dispose
  };
}
