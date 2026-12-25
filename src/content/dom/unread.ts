const PROJECTS_HOST_SELECTOR = '#gemini-projects-host';
const IGNORED_BADGE_ANCESTOR_SELECTOR = `${PROJECTS_HOST_SELECTOR}, [data-test-id="actions-menu-button"], .hovered-trailing-content`;
const NON_BADGE_ELEMENT_SELECTOR = '.title-text, [tooltiptruncationtext], .badge-icon.in-progress, .badge-icon.needs-input';
const TITLE_ELEMENT_SELECTOR = '.title-text, [tooltiptruncationtext]';
const UNREAD_HOST_CONTAINER_SELECTOR = 'remy-goal-status-badge, .trailing-content, .trailing-slot-content, .label-and-badge, .conversation-actions-container, .trailing-icon-container';
const IN_PROGRESS_STATUS_VALUES = new Set(['in-progress', 'generating', 'streaming']);

export const NATIVE_UNREAD_BADGE_SELECTOR = [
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
  '.unread-badge',
  'remy-goal-status-badge [aria-label="Unread"]',
  'remy-goal-status-badge [aria-label="unread"]',
  'remy-goal-status-badge [aria-label="未读"]',
  '.trailing-content [aria-label="Unread"]',
  '.trailing-content [aria-label="unread"]',
  '.trailing-content [aria-label="未读"]'
].join(', ');

export const NATIVE_IN_PROGRESS_SELECTOR = [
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
  '[aria-busy="true"]',
  'remy-goal-status-badge [aria-label="In progress"]',
  'remy-goal-status-badge [aria-label="in progress"]',
  'remy-goal-status-badge [aria-label="生成中"]',
  'remy-goal-status-badge [aria-label="正在生成"]',
  '.trailing-content [aria-label="In progress"]',
  '.trailing-content [aria-label="in progress"]',
  '.trailing-content [aria-label="生成中"]',
  '.trailing-content [aria-label="正在生成"]'
].join(', ');

const DETACHED_UNREAD_BADGE_SELECTOR = [
  'remy-goal-status-badge',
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

export const UNREAD_OBSERVED_ATTRIBUTES = [
  'class',
  'data-unread',
  'data-status',
  'aria-busy',
  'data-test-id',
  'data-testid',
  'hidden',
  'style',
  'aria-label'
] as const;

const UNREAD_CLASS_PATTERN = /(?:^|\s)(?:unread|unread-dot|unread-badge|soft-badge-dot|conversation-unread-status|xap-count-badge-dot)(?=\s|$)/;
const IN_PROGRESS_CLASS_PATTERN = /(?:^|\s)(?:in-progress|pending-animation|pending-conversation-animation|pending)(?=\s|$)/;
const VISIBILITY_CLASS_PATTERN = /(?:^|\s)(?:mat-badge-hidden|hidden|removed)(?=\s|$)/;
const STATUS_ARIA_LABEL_PATTERN = /^(?:unread|未读|in progress|生成中|正在生成)$/i;
const NON_IN_PROGRESS_ELEMENT_SELECTOR = '.title-text, [tooltiptruncationtext], .badge-icon.unread, .badge-icon.needs-input';

function isConversationAnchor(element: Element): boolean {
  if (element.tagName.toLowerCase() !== 'a') return false;
  const href = element.getAttribute('href') || (element as HTMLAnchorElement).href || '';
  return href.includes('/app/');
}

function isNonBadgeElement(element: Element): boolean {
  return isConversationAnchor(element) || element.matches(NON_BADGE_ELEMENT_SELECTOR);
}

function hasHiddenAncestorBelowScope(element: Element, scope: Element | null = null): boolean {
  let current: Element | null = element;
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

function isHiddenBadgeElement(badge: Element, scope: Element | null = null): boolean {
  if (isNonBadgeElement(badge) || badge.closest(TITLE_ELEMENT_SELECTOR)) return true;
  if (badge.closest(IGNORED_BADGE_ANCESTOR_SELECTOR)) return true;
  return hasHiddenAncestorBelowScope(badge, scope);
}

function hasDirectUnreadMarker(element: Element | null | undefined): boolean {
  if (!element) return false;
  if (element.closest(IGNORED_BADGE_ANCESTOR_SELECTOR)) return false;
  if (element.matches(TITLE_ELEMENT_SELECTOR)) return false;
  if (element.getAttribute('hidden') !== null) return false;
  if (element.getAttribute('data-unread') === 'true' || element.getAttribute('data-status') === 'unread') {
    return true;
  }
  return Boolean(element.classList?.contains('unread'));
}

function hasDirectInProgressMarker(element: Element | null | undefined): boolean {
  if (!element) return false;
  if (element.closest(IGNORED_BADGE_ANCESTOR_SELECTOR)) return false;
  if (element.matches(TITLE_ELEMENT_SELECTOR)) return false;
  if (element.getAttribute('hidden') !== null) return false;
  if (element.getAttribute('aria-busy') === 'true') return true;
  const status = (element.getAttribute('data-status') || '').toLowerCase();
  if (IN_PROGRESS_STATUS_VALUES.has(status)) return true;
  if (
    element.classList?.contains('pending-animation') ||
    element.classList?.contains('pending-conversation-animation') ||
    element.classList?.contains('in-progress')
  ) {
    return true;
  }
  return Boolean(element.classList?.contains('conversation') && element.classList?.contains('pending'));
}

function isHiddenInProgressElement(indicator: Element, scope: Element | null = null): boolean {
  if (indicator.matches(NON_IN_PROGRESS_ELEMENT_SELECTOR) || indicator.closest(TITLE_ELEMENT_SELECTOR)) return true;
  if (indicator.closest(IGNORED_BADGE_ANCESTOR_SELECTOR)) return true;
  if (isConversationAnchor(indicator) && !hasDirectInProgressMarker(indicator)) return true;
  return hasHiddenAncestorBelowScope(indicator, scope);
}

/**
 * Checks whether a native Gemini sidebar row (or its link) currently displays an unread marker.
 * Relies on narrow badge selectors and never inspects chat titles or layout rects (since project rows are display:none).
 */
export function isNativeChatUnread(row: Element | null, link?: Element | null): boolean {
  const scope = row ?? link;
  if (!scope || scope.closest(PROJECTS_HOST_SELECTOR)) return false;

  if (hasDirectUnreadMarker(row) || hasDirectUnreadMarker(link)) {
    return true;
  }

  const badges = scope.querySelectorAll(NATIVE_UNREAD_BADGE_SELECTOR);
  for (const badge of Array.from(badges)) {
    if (!isHiddenBadgeElement(badge, scope)) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether a native Gemini sidebar row (or its link) currently displays an in-progress/streaming marker.
 * Relies on narrow badge/state selectors and ignores chat titles and layout rects (project rows may be display:none).
 */
export function isNativeChatInProgress(row: Element | null, link?: Element | null): boolean {
  const scope = row ?? link;
  if (!scope || scope.closest(PROJECTS_HOST_SELECTOR)) return false;

  if (hasDirectInProgressMarker(row) || hasDirectInProgressMarker(link)) {
    return true;
  }

  const indicators = scope.querySelectorAll(NATIVE_IN_PROGRESS_SELECTOR);
  for (const indicator of Array.from(indicators)) {
    if (!isHiddenInProgressElement(indicator, scope)) {
      return true;
    }
  }
  return false;
}

function isUnreadBadgeCandidate(element: Element): boolean {
  if (element.closest(IGNORED_BADGE_ANCESTOR_SELECTOR) || isNonBadgeElement(element)) return false;
  return element.matches(NATIVE_UNREAD_BADGE_SELECTOR) || element.matches(DETACHED_UNREAD_BADGE_SELECTOR);
}

function isInProgressCandidate(element: Element): boolean {
  if (element.closest(IGNORED_BADGE_ANCESTOR_SELECTOR)) return false;
  if (element.matches(NON_IN_PROGRESS_ELEMENT_SELECTOR) || element.closest(TITLE_ELEMENT_SELECTOR)) return false;
  if (isConversationAnchor(element)) return hasDirectInProgressMarker(element);
  return hasDirectInProgressMarker(element) || element.matches(NATIVE_IN_PROGRESS_SELECTOR);
}

function nodeHasStatusIndicator(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  if (node.closest(IGNORED_BADGE_ANCESTOR_SELECTOR)) return false;
  if (isUnreadBadgeCandidate(node) || isInProgressCandidate(node)) {
    return true;
  }
  for (const descendant of Array.from(node.querySelectorAll(NATIVE_UNREAD_BADGE_SELECTOR))) {
    if (isUnreadBadgeCandidate(descendant)) return true;
  }
  for (const descendant of Array.from(node.querySelectorAll(DETACHED_UNREAD_BADGE_SELECTOR))) {
    if (isUnreadBadgeCandidate(descendant)) return true;
  }
  for (const descendant of Array.from(node.querySelectorAll(NATIVE_IN_PROGRESS_SELECTOR))) {
    if (isInProgressCandidate(descendant)) return true;
  }
  return false;
}

/**
 * Filters MutationObserver records inside the native chats container to unread and in-progress status updates,
 * ignoring hover/ripple/focus state changes on native rows.
 */
export function isRelevantUnreadMutation(mutation: MutationRecord): boolean {
  const target = mutation.target instanceof Element ? mutation.target : null;
  if (target?.closest(IGNORED_BADGE_ANCESTOR_SELECTOR)) return false;

  if (mutation.type === 'childList') {
    if (
      target?.matches(UNREAD_HOST_CONTAINER_SELECTOR) &&
      (mutation.addedNodes.length > 0 || mutation.removedNodes.length > 0)
    ) {
      return true;
    }
    return Array.from(mutation.addedNodes).some(nodeHasStatusIndicator) ||
      Array.from(mutation.removedNodes).some(nodeHasStatusIndicator);
  }

  if (mutation.type !== 'attributes' || !target) return false;
  switch (mutation.attributeName) {
    case 'aria-busy':
    case 'data-unread':
    case 'data-status':
      return !target.matches(TITLE_ELEMENT_SELECTOR);
    case 'class': {
      if (target.matches(TITLE_ELEMENT_SELECTOR)) return false;
      const nextClass = target.getAttribute('class') || '';
      const prevClass = mutation.oldValue || '';
      if (
        UNREAD_CLASS_PATTERN.test(nextClass) ||
        UNREAD_CLASS_PATTERN.test(prevClass) ||
        IN_PROGRESS_CLASS_PATTERN.test(nextClass) ||
        IN_PROGRESS_CLASS_PATTERN.test(prevClass)
      ) {
        return true;
      }
      if (
        target.tagName.toLowerCase() === 'remy-goal-status-badge' ||
        (!isNonBadgeElement(target) && target.matches(NATIVE_UNREAD_BADGE_SELECTOR)) ||
        (!target.matches(NON_IN_PROGRESS_ELEMENT_SELECTOR) && target.matches(NATIVE_IN_PROGRESS_SELECTOR))
      ) {
        return VISIBILITY_CLASS_PATTERN.test(nextClass) || VISIBILITY_CLASS_PATTERN.test(prevClass);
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
      return target.tagName.toLowerCase() === 'remy-goal-status-badge' ||
        (!isNonBadgeElement(target) && target.matches(NATIVE_UNREAD_BADGE_SELECTOR)) ||
        isInProgressCandidate(target);
    case 'aria-label': {
      if (target.matches('a, .title-text, [tooltiptruncationtext]')) return false;
      if (!target.closest('remy-goal-status-badge, .trailing-content')) return false;
      const nextLabel = (target.getAttribute('aria-label') || '').trim();
      const prevLabel = (mutation.oldValue || '').trim();
      return (!isNonBadgeElement(target) && target.matches(NATIVE_UNREAD_BADGE_SELECTOR)) ||
        isInProgressCandidate(target) ||
        STATUS_ARIA_LABEL_PATTERN.test(nextLabel) ||
        STATUS_ARIA_LABEL_PATTERN.test(prevLabel);
    }
    default:
      return false;
  }
}
