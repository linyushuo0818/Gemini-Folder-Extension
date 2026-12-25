const IGNORED_ANCESTOR_SELECTOR = '#gemini-projects-host, [data-test-id="actions-menu-button"], .hovered-trailing-content';
const TITLE_SELECTOR = '.title-text, [tooltiptruncationtext]';
const UNREAD_HOST_SELECTOR = 'remy-goal-status-badge, .trailing-content, .trailing-slot-content, .label-and-badge, .conversation-actions-container, .trailing-icon-container';
const IN_PROGRESS_STATUS_VALUES = new Set(['in-progress', 'generating', 'streaming']);

const UNREAD_BADGE_SELECTOR = [
  'remy-goal-status-badge .badge-icon.unread',
  '.badge-icon.unread',
  '.soft-badge-dot',
  '.conversation-unread-status',
  'xap-count-badge.xap-count-badge-dot',
  '[data-test-id="unread-icon"]',
  '[data-test-id="unread-badge"]',
  '[data-testid="unread-icon"]',
  '[data-testid="unread-badge"]',
  '[data-unread="true"]',
  '[data-status="unread"]',
  '.unread-dot',
  '.unread-badge'
].join(', ');

const IN_PROGRESS_SELECTOR = [
  'remy-goal-status-badge .badge-icon.in-progress',
  '.badge-icon.in-progress',
  '.gem-nav-list-item.pending-animation',
  '.pending-animation',
  '.conversation.pending',
  '.pending-conversation-animation',
  '[data-test-id="in-progress-icon"]',
  '[data-test-id="in-progress-badge"]',
  '[data-testid="in-progress-icon"]',
  '[data-testid="in-progress-badge"]',
  '[data-status="in-progress"]',
  '[data-status="generating"]',
  '[data-status="streaming"]',
  '[aria-busy="true"]'
].join(', ');

const NEEDS_INPUT_SELECTOR = '.badge-icon.needs-input';

export const UNREAD_OBSERVED_ATTRIBUTES = [
  'class',
  'href',
  'data-unread',
  'data-status',
  'aria-busy',
  'data-test-id',
  'data-testid',
  'hidden',
  'style'
] as const;

const STATUS_CLASSES = new Set([
  'unread',
  'unread-dot',
  'unread-badge',
  'soft-badge-dot',
  'conversation-unread-status',
  'xap-count-badge-dot',
  'in-progress',
  'pending-animation',
  'pending-conversation-animation',
  'pending',
  'needs-input'
]);
const VISIBILITY_CLASSES = new Set(['mat-badge-hidden', 'hidden', 'removed']);

export interface ConversationDomStatus {
  inProgress: boolean;
  needsInput: boolean;
  nativeUnread: boolean;
}

function extractClasses(value: string, targetSet: ReadonlySet<string>): string {
  return Array.from(new Set(value.split(/\s+/).filter((name) => targetSet.has(name)))).sort().join(' ');
}

function isIgnoredElement(el: Element): boolean {
  return Boolean(el.closest(IGNORED_ANCESTOR_SELECTOR) || el.closest(TITLE_SELECTOR));
}

function isHiddenBelowScope(el: Element, scope: Element): boolean {
  let current: Element | null = el;
  while (current && current !== scope) {
    if (current.getAttribute('hidden') !== null) return true;
    if (
      current.classList?.contains('mat-badge-hidden') ||
      current.classList?.contains('hidden') ||
      current.classList?.contains('removed')
    ) {
      return true;
    }
    const style = (current as HTMLElement).style;
    if (style?.display === 'none' || style?.visibility === 'hidden') return true;
    current = current.parentElement;
  }
  return false;
}

function hasDirectUnreadMarker(el: Element | null | undefined): boolean {
  if (!el || isIgnoredElement(el) || el.getAttribute('hidden') !== null) return false;
  return (
    el.getAttribute('data-unread') === 'true' ||
    el.getAttribute('data-status') === 'unread' ||
    Boolean(el.classList?.contains('unread'))
  );
}

function hasDirectInProgressMarker(el: Element | null | undefined): boolean {
  if (!el || isIgnoredElement(el) || el.getAttribute('hidden') !== null) return false;
  if (el.getAttribute('aria-busy') === 'true') return true;
  if (IN_PROGRESS_STATUS_VALUES.has((el.getAttribute('data-status') || '').toLowerCase())) return true;
  return Boolean(
    el.classList?.contains('in-progress') ||
    el.classList?.contains('pending-animation') ||
    el.classList?.contains('pending-conversation-animation') ||
    (el.classList?.contains('conversation') && el.classList?.contains('pending'))
  );
}

function isConversationLink(el: Element): boolean {
  return el.tagName.toLowerCase() === 'a' && Boolean((el.getAttribute('href') || '').includes('/app/'));
}

// 仅检查窄范围状态标记，不读标题文本、不依赖布局尺寸（归入项目的原生行处于 display:none）。
export function isNativeChatUnread(row: Element | null, link?: Element | null): boolean {
  const scope = row ?? link;
  if (!scope || scope.closest('#gemini-projects-host')) return false;
  if (hasDirectUnreadMarker(row) || hasDirectUnreadMarker(link)) return true;

  for (const badge of Array.from(scope.querySelectorAll(UNREAD_BADGE_SELECTOR))) {
    if (isConversationLink(badge) || isIgnoredElement(badge)) continue;
    if (badge.matches('.badge-icon.in-progress, .badge-icon.needs-input')) continue;
    if (!isHiddenBelowScope(badge, scope)) return true;
  }
  return false;
}

export function isNativeChatInProgress(row: Element | null, link?: Element | null): boolean {
  const scope = row ?? link;
  if (!scope || scope.closest('#gemini-projects-host')) return false;
  if (hasDirectInProgressMarker(row) || hasDirectInProgressMarker(link)) return true;

  for (const indicator of Array.from(scope.querySelectorAll(IN_PROGRESS_SELECTOR))) {
    if (isIgnoredElement(indicator)) continue;
    if (indicator.matches('.badge-icon.unread, .badge-icon.needs-input')) continue;
    if (isConversationLink(indicator) && !hasDirectInProgressMarker(indicator)) continue;
    if (!isHiddenBelowScope(indicator, scope)) return true;
  }
  return false;
}

export function isNativeChatNeedsInput(row: Element | null, link?: Element | null): boolean {
  const scope = row ?? link;
  if (!scope || scope.closest('#gemini-projects-host')) return false;
  if (
    (row && !isIgnoredElement(row) && row.getAttribute('hidden') === null && row.matches(NEEDS_INPUT_SELECTOR)) ||
    (link && !isIgnoredElement(link) && link.getAttribute('hidden') === null && link.matches(NEEDS_INPUT_SELECTOR))
  ) {
    return true;
  }
  for (const badge of Array.from(scope.querySelectorAll(NEEDS_INPUT_SELECTOR))) {
    if (isConversationLink(badge) || isIgnoredElement(badge)) continue;
    if (!isHiddenBelowScope(badge, scope)) return true;
  }
  return false;
}

export function reconcileConversationStatus(
  conversationId: string,
  status: ConversationDomStatus,
  activeId: string | null,
  inProgressIds: Set<string>,
  latchedUnreadIds: Set<string>
): { isUnread: boolean; transitionedToUnread: boolean } {
  let transitionedToUnread = false;

  if (status.inProgress) {
    inProgressIds.add(conversationId);
    latchedUnreadIds.delete(conversationId);
  } else if (status.needsInput) {
    // needs-input 属于等待用户输入状态，不视为生成完成未读。
    inProgressIds.delete(conversationId);
    latchedUnreadIds.delete(conversationId);
  } else {
    const finished = inProgressIds.delete(conversationId);
    if (finished && conversationId !== activeId && !status.nativeUnread) {
      latchedUnreadIds.add(conversationId);
      transitionedToUnread = true;
    } else if (status.nativeUnread) {
      latchedUnreadIds.delete(conversationId);
    }
  }

  if (conversationId === activeId) {
    latchedUnreadIds.delete(conversationId);
  }

  const isUnread =
    conversationId !== activeId &&
    !status.inProgress &&
    !status.needsInput &&
    (status.nativeUnread || latchedUnreadIds.has(conversationId));
  return { isUnread, transitionedToUnread };
}

export function mergeMissingProjectUnreadIds(
  unreadIds: Set<string>,
  latchedUnreadIds: ReadonlySet<string>,
  inProgressIds: ReadonlySet<string>,
  chatIndex: ReadonlyMap<string, { projectId?: string | null }>,
  activeId: string | null
): Set<string> {
  for (const id of latchedUnreadIds) {
    if (id !== activeId && !inProgressIds.has(id) && chatIndex.get(id)?.projectId) {
      unreadIds.add(id);
    }
  }
  return unreadIds;
}

function isStatusElement(el: Element): boolean {
  if (isIgnoredElement(el)) return false;
  if (el.tagName.toLowerCase() === 'remy-goal-status-badge') return true;
  if (!isConversationLink(el) && (el.matches(UNREAD_BADGE_SELECTOR) || el.matches(NEEDS_INPUT_SELECTOR))) return true;
  return hasDirectInProgressMarker(el) || (!isConversationLink(el) && el.matches(IN_PROGRESS_SELECTOR));
}

function nodeHasStatusElement(node: Node): boolean {
  if (!(node instanceof Element) || isIgnoredElement(node)) return false;
  if (isStatusElement(node)) return true;
  for (const el of Array.from(node.querySelectorAll(`remy-goal-status-badge, ${UNREAD_BADGE_SELECTOR}, ${IN_PROGRESS_SELECTOR}, ${NEEDS_INPUT_SELECTOR}`))) {
    if (isStatusElement(el)) return true;
  }
  return false;
}

export function isRelevantUnreadMutation(mutation: MutationRecord): boolean {
  const target = mutation.target instanceof Element ? mutation.target : null;
  if (target?.closest(IGNORED_ANCESTOR_SELECTOR)) return false;

  if (mutation.type === 'childList') {
    if (target?.matches(UNREAD_HOST_SELECTOR) && (mutation.addedNodes.length > 0 || mutation.removedNodes.length > 0)) {
      const hasNonIgnored =
        Array.from(mutation.addedNodes).some((node) => !(node instanceof Element && node.closest(IGNORED_ANCESTOR_SELECTOR))) ||
        Array.from(mutation.removedNodes).some((node) => !(node instanceof Element && node.closest(IGNORED_ANCESTOR_SELECTOR)));
      if (hasNonIgnored) return true;
    }
    return Array.from(mutation.addedNodes).some(nodeHasStatusElement) ||
      Array.from(mutation.removedNodes).some(nodeHasStatusElement);
  }

  if (mutation.type !== 'attributes' || !target || target.matches(TITLE_SELECTOR)) return false;
  switch (mutation.attributeName) {
    case 'aria-busy':
    case 'data-unread':
    case 'data-status':
      return true;
    case 'href':
      return target.tagName.toLowerCase() === 'a';
    case 'class': {
      const nextClass = target.getAttribute('class') || '';
      const prevClass = mutation.oldValue || '';
      if (extractClasses(nextClass, STATUS_CLASSES) !== extractClasses(prevClass, STATUS_CLASSES)) {
        return true;
      }
      if (extractClasses(nextClass, VISIBILITY_CLASSES) !== extractClasses(prevClass, VISIBILITY_CLASSES)) {
        return nodeHasStatusElement(target);
      }
      return false;
    }
    case 'data-test-id':
    case 'data-testid': {
      const nextId = target.getAttribute(mutation.attributeName) || '';
      const prevId = mutation.oldValue || '';
      return /unread|in-progress/i.test(nextId) || /unread|in-progress/i.test(prevId);
    }
    case 'hidden':
    case 'style':
      return nodeHasStatusElement(target);
    default:
      return false;
  }
}
