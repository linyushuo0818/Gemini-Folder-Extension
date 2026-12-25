const NEW_CHAT_TEST_ID_SELECTOR = '[data-test-id="new-chat-button"], [data-testid="new-chat-button"]';
const CLICKABLE_SELECTOR = 'a, button, [role="button"]';
const EXCLUDED_NEW_CHAT_HOST_SELECTOR = '#gemini-projects-host, #gemini-projects-overlay, #gp-prompt-picker-root, #gp-review-prompt-host';
const USER_SLOT_PATTERN = /^\/u\/(\d+)(?:\/|$)/;

export interface PendingNewChatTarget {
  projectId: string;
  scopeKey: string;
  contextVersion: number;
  baselineConversationIds: ReadonlySet<string>;
}

export type PendingNewChatDecision =
  | { kind: 'keep' }
  | { kind: 'disarm' }
  | { kind: 'assign'; projectId: string; conversationId: string };

export function extractAppConversationId(href: string, origin = 'https://gemini.google.com'): string | null {
  try {
    const trimmed = href.trim();
    if (!trimmed || trimmed.startsWith('#')) return null;
    const url = new URL(trimmed, origin);
    if (url.origin !== origin || url.username || url.password) return null;
    return /^\/(?:u\/\d+\/)?app\/([a-z0-9_-]+)\/?$/i.exec(url.pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function extractUserSlot(href: string, origin = 'https://gemini.google.com'): string | null {
  try {
    const trimmed = href.trim();
    if (!trimmed || trimmed.startsWith('#')) return null;
    const url = new URL(trimmed, origin);
    if (url.origin !== origin || url.username || url.password) return null;
    const slot = USER_SLOT_PATTERN.exec(url.pathname)?.[1];
    return slot ? `/u/${slot}` : null;
  } catch {
    return null;
  }
}

export function isBlankNewChatUrl(href: string, origin = 'https://gemini.google.com'): boolean {
  try {
    const trimmed = href.trim();
    if (!trimmed || trimmed.startsWith('#')) return false;
    const url = new URL(trimmed, origin);
    if (url.origin !== origin || url.username || url.password) return false;
    return /^\/(?:u\/\d+\/)?app\/?$/.test(url.pathname) &&
      url.hash.length <= 1 &&
      !['conversationId', 'conversation_id', 'id', 'cid'].some((key) => url.searchParams.getAll(key).some(Boolean));
  } catch {
    return false;
  }
}

function isUsableNewChatControl(
  el: Element,
  sidebarRoot: HTMLElement | null,
  chatsList: HTMLElement | null
): el is HTMLElement {
  if (el.closest(EXCLUDED_NEW_CHAT_HOST_SELECTOR)) return false;
  // 新版 Gemini Base UI 将 bard-sidenav 包在 main 内，因此仅对侧栏外元素排除 main 区域。
  if (!(sidebarRoot && sidebarRoot.contains(el)) && el.closest('main, [role="main"]')) return false;
  if (chatsList?.contains(el)) return false;
  if ((el as HTMLButtonElement).disabled || el.closest('[disabled], [aria-disabled="true"]')) {
    return false;
  }
  if (el.getAttribute('hidden') !== null) return false;
  const style = typeof window !== 'undefined' && window.getComputedStyle ? window.getComputedStyle(el) : null;
  if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
  if (typeof el.getBoundingClientRect === 'function') {
    const rect = el.getBoundingClientRect();
    const docRect = document.body?.getBoundingClientRect?.();
    if ((rect.width <= 0 || rect.height <= 0) && docRect && docRect.width > 0 && docRect.height > 0) {
      return false;
    }
  }
  return true;
}

function resolveTestIdControl(
  match: Element,
  sidebarRoot: HTMLElement | null,
  chatsList: HTMLElement | null
): HTMLElement | null {
  if (match.matches(CLICKABLE_SELECTOR)) {
    return isUsableNewChatControl(match, sidebarRoot, chatsList) ? match : null;
  }
  const innerClickables = Array.from(match.querySelectorAll(CLICKABLE_SELECTOR));
  if (innerClickables.length > 0) {
    const inner = innerClickables.find((el) => isUsableNewChatControl(el, sidebarRoot, chatsList));
    return (inner as HTMLElement | undefined) ?? null;
  }
  return isUsableNewChatControl(match, sidebarRoot, chatsList) ? match : null;
}

export function findNativeNewChatButton(
  sidebarRoot: HTMLElement | null,
  chatsList: HTMLElement | null,
  origin = typeof window !== 'undefined' ? window.location.origin : 'https://gemini.google.com'
): HTMLElement | null {
  // 优先匹配显式 test-id（先侧栏后全局，支持外层 wrapper 内嵌 button/a）。
  const scopes: ParentNode[] = sidebarRoot ? [sidebarRoot, document] : [document];
  for (const scope of scopes) {
    for (const match of Array.from(scope.querySelectorAll(NEW_CHAT_TEST_ID_SELECTOR))) {
      const resolved = resolveTestIdControl(match, sidebarRoot, chatsList);
      if (resolved) return resolved;
    }
  }

  // 回退到侧栏内指向空白 /app 的原生导航链接，不触发整页 location.assign 硬刷新。
  if (sidebarRoot) {
    const links = Array.from(sidebarRoot.querySelectorAll<HTMLAnchorElement>('a[href]')).filter((link) =>
      isUsableNewChatControl(link, sidebarRoot, chatsList) && isBlankNewChatUrl(link.getAttribute('href') || '', origin)
    );
    if (links.length > 0) {
      return links.find((link) => Boolean(link.closest('nav, [role="navigation"]'))) ?? links[0];
    }
  }
  return null;
}

export function isNativeNewChatButtonElement(
  node: Element,
  sidebarRoot: HTMLElement | null,
  chatsList: HTMLElement | null,
  origin = typeof window !== 'undefined' ? window.location.origin : 'https://gemini.google.com'
): boolean {
  if (node.closest(EXCLUDED_NEW_CHAT_HOST_SELECTOR) || chatsList?.contains(node)) return false;
  if (node.matches(NEW_CHAT_TEST_ID_SELECTOR)) return true;
  if (!node.matches(CLICKABLE_SELECTOR)) return false;
  if (node.closest(NEW_CHAT_TEST_ID_SELECTOR)) return true;
  return Boolean(
    sidebarRoot?.contains(node) &&
    node.tagName.toLowerCase() === 'a' &&
    isBlankNewChatUrl(node.getAttribute('href') || '', origin)
  );
}

export function evaluatePendingNewChatTransition(input: {
  target: PendingNewChatTarget | null;
  previousWasBlankNewChat: boolean;
  nextIsBlankNewChat: boolean;
  nextConversationId: string | null;
  currentScopeKey: string | null;
  currentContextVersion: number;
  projectExists: boolean;
  knownConversationIds: ReadonlySet<string>;
  triggeredByHistoryClick: boolean;
  triggeredByPopstate: boolean;
}): PendingNewChatDecision {
  const { target, nextConversationId } = input;
  if (!target) return { kind: 'keep' };
  if (
    input.triggeredByPopstate ||
    target.contextVersion !== input.currentContextVersion ||
    target.scopeKey !== input.currentScopeKey ||
    !input.projectExists
  ) return { kind: 'disarm' };
  if (input.nextIsBlankNewChat) return { kind: 'keep' };
  if (nextConversationId === null) return { kind: 'disarm' };
  if (
    input.previousWasBlankNewChat &&
    !input.triggeredByHistoryClick &&
    !target.baselineConversationIds.has(nextConversationId) &&
    !input.knownConversationIds.has(nextConversationId)
  ) return { kind: 'assign', projectId: target.projectId, conversationId: nextConversationId };
  return { kind: 'disarm' };
}
