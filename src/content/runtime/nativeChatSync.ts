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
  queryVerifiedNativeChatLinks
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
const CONFIRMED_DELETE_TTL_MS = 20_000;
const RESCAN_DELAY_MS = 350;

export interface NativeChatSyncDeps {
  doc: Document;
  win: Window;
  state: RuntimeState;
  now: () => number;
  isStateReady: () => boolean;
  isDisposed: () => boolean;
  getSidebarRoot: () => HTMLElement | null;
  isSidebarExpanded: (sidebar: HTMLElement) => boolean;
  sendMessage: (message: BackgroundRequest) => Promise<BackgroundResponse>;
  scheduleRescan: (delay?: number) => void;
  clearDragFeedback: () => void;
  onConfirmedNativeDelete: (conversationId: string) => void;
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
  dispose(): void;
}

function normalizeTitle(value: string): string {
  return value
    .replace(/\s+/g, ' ')
    .replace(/\s*(?:Pinned|已置顶|置顶)\s*$/i, '')
    .trim();
}

export function createNativeChatSync(deps: NativeChatSyncDeps): NativeChatSync {
  const { doc, win, state } = deps;

  let chatsList: HTMLElement | null = null;
  let chatsObserver: MutationObserver | null = null;
  let scanPending = false;
  const confirmedNativeDeletes = new Map<string, number>();
  // 纯内存态：追踪后台流式生成中的对话，以及无原生 unread 标记时的生成完成未读锁存。
  const inProgressConversationIds = new Set<string>();
  const latchedUnreadConversationIds = new Set<string>();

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

  function aggregateConversationLinks(links: HTMLAnchorElement[]): Map<string, { links: HTMLAnchorElement[]; status: ConversationDomStatus }> {
    const aggregated = new Map<string, { links: HTMLAnchorElement[]; status: ConversationDomStatus }>();
    for (const link of links) {
      const conversationId = getConversationId(link.href);
      if (!conversationId) continue;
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
        const aggregated = aggregateConversationLinks(queryVerifiedNativeChatLinks(list));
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
        inProgressConversationIds.delete(conversationId);
        latchedUnreadConversationIds.delete(conversationId);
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

    if (!chatsList) {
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
    const aggregated = aggregateConversationLinks(queryVerifiedNativeChatLinks(chatsList));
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

    if (!deps.isStateReady() || scanPending || !updates.length || deps.isDisposed()) return;
    scanPending = true;
    void deps.sendMessage({ type: 'upsertChatRefs', chats: updates }).then((response) => {
      if (!response.ok) throw new Error(response.error);
    }).catch((error) => {
      console.warn('[gemini-projects] could not sync chat metadata', error);
    }).finally(() => { scanPending = false; });
  }

  function applyNativeChatVisibility() {
    if (!chatsList) return;

    const touchedRows = new Set<HTMLElement>();
    for (const link of queryVerifiedNativeChatLinks(chatsList)) {
      const row = findChatRowElement(link, chatsList);
      const conversationId = getConversationId(link.href) || getConversationIdFromChatRow(row);
      const target = getNativeChatVisibilityTarget(row, link, chatsList);
      if (!conversationId || !target) continue;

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
    const sidebarRoot = deps.getSidebarRoot();
    const roots: ParentNode[] = [chatsList, sidebarRoot, doc].filter(Boolean) as ParentNode[];
    return findVerifiedNativeChatLink(conversationId, roots);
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
    dispose
  };
}
