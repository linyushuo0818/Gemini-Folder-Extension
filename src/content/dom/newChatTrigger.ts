import { extractAppConversationId, extractUserSlot, isBlankNewChatUrl } from '../pendingNewChat';

export interface FindNativeNewChatTriggerOptions {
  sidebarRoot?: HTMLElement | null;
  chatsList?: HTMLElement | null;
  document?: Document;
  origin?: string;
}

const EXCLUDED_HOST_SELECTOR =
  '#gemini-projects-host, #gemini-projects-overlay, #gp-prompt-picker-root, #gp-review-prompt-host';
const MAIN_ANCESTOR_SELECTOR = 'main, [role="main"]';
const CONVERSATION_ROW_ANCESTOR_SELECTOR = '[data-test-id="conversation"], gem-nav-list-item';
const TEST_ID_NEW_CHAT_SELECTOR = '[data-test-id="new-chat-button"], [data-testid="new-chat-button"]';
const CLICKABLE_SELECTOR = 'a, button, [role="button"]';
const HEADER_CHROME_SELECTOR = 'header, [role="banner"], bard-header, top-bar, nav';
const MAX_LOCALIZED_LABEL_LENGTH = 48;

const NEW_CHAT_EXACT_TOKENS = new Set([
  'new chat',
  '新对话',
  '发起新对话',
  '新聊天',
  '新對話',
  '發起新對話',
  '새 채팅',
  '新しいチャット',
  'nouvelle discussion',
  'nuevo chat',
  'neuer chat',
  'nuova chat',
  'novo chat'
]);

const EXCLUDED_LABEL_PATTERN =
  /(?:\b(?:search|notebook|notebooks|gem|gems|rechercher|buscar|pesquisar|suchen|cerca|cercare)\b|搜索|搜尋|笔记本|筆記本|宝石|寶石|검색|노트북|検索|ノートブック)/i;

function normalizeLabelText(value: string | null | undefined): string {
  return (value || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function getDefaultDocument(): Document {
  return document;
}

function getDefaultOrigin(doc: Document): string {
  return doc.defaultView?.location?.origin ||
    (typeof window !== 'undefined' ? window.location?.origin : '') ||
    'https://gemini.google.com';
}

function isNodeInside(container: Element | null | undefined, node: Element): boolean {
  return Boolean(container && (container === node || container.contains(node)));
}

function getComputedStyleSafe(element: Element, doc: Document): CSSStyleDeclaration | null {
  try {
    const view = doc.defaultView ?? (typeof window !== 'undefined' ? window : null);
    return view?.getComputedStyle ? view.getComputedStyle(element) : null;
  } catch {
    return null;
  }
}

function hasNonZeroRect(element: Element | null | undefined): boolean {
  if (!element || typeof element.getBoundingClientRect !== 'function') return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function documentHasLayoutRects(doc: Document, sidebarRoot: HTMLElement | null): boolean {
  if (hasNonZeroRect(sidebarRoot) || hasNonZeroRect(doc.body) || hasNonZeroRect(doc.documentElement)) {
    return true;
  }
  const sampleRoot = sidebarRoot ?? doc.body ?? doc.documentElement;
  if (!sampleRoot || typeof sampleRoot.querySelectorAll !== 'function') return false;
  const sample = Array.from(sampleRoot.querySelectorAll('a, button, div, nav')).slice(0, 24);
  return sample.some((el) => hasNonZeroRect(el));
}

function isElementVisible(
  element: Element,
  doc: Document,
  sidebarRoot: HTMLElement | null,
  checkRect = true
): boolean {
  let current: Element | null = element;
  while (current && current !== doc.documentElement) {
    if (current.getAttribute('hidden') !== null) return false;
    const inlineStyle = (current as HTMLElement).style;
    if (inlineStyle?.display === 'none' || inlineStyle?.visibility === 'hidden') return false;
    const computed = getComputedStyleSafe(current, doc);
    if (computed && (computed.display === 'none' || computed.visibility === 'hidden')) return false;
    current = current.parentElement;
  }

  if (checkRect && typeof element.getBoundingClientRect === 'function') {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      if (documentHasLayoutRects(doc, sidebarRoot)) {
        return false;
      }
    }
  }
  return true;
}

function isElementDisabled(element: Element): boolean {
  return (
    element.getAttribute('disabled') !== null ||
    Boolean((element as HTMLButtonElement).disabled) ||
    element.getAttribute('aria-disabled') === 'true'
  );
}

function resolveAnchorHref(element: Element, origin: string): string | null {
  const rawHref = element.getAttribute('href');
  if (rawHref === null) return null;
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith('#')) return '';
  const resolved = (element as HTMLAnchorElement).href;
  if (typeof resolved === 'string' && resolved.trim()) {
    return resolved;
  }
  try {
    return new URL(trimmed, origin).href;
  } catch {
    return '';
  }
}

function hasConversationIdInUrl(href: string, origin: string): boolean {
  if (extractAppConversationId(href, origin) !== null) return true;
  try {
    const url = new URL(href, origin);
    if (url.origin !== origin || url.username || url.password) return true;
    return ['conversationId', 'conversation_id', 'id', 'cid'].some((key) =>
      url.searchParams.getAll(key).some(Boolean)
    );
  } catch {
    return true;
  }
}

function hasInvalidOrConversationAnchor(element: Element, origin: string): boolean {
  const tag = element.tagName.toLowerCase();
  if (tag === 'a' || element.getAttribute('href') !== null) {
    const href = resolveAnchorHref(element, origin);
    if (href === '' || (href !== null && hasConversationIdInUrl(href, origin))) {
      return true;
    }
  }
  const nestedLinks = Array.from(element.querySelectorAll('a[href]'));
  return nestedLinks.some((link) => {
    const href = resolveAnchorHref(link, origin);
    return href === '' || (href !== null && hasConversationIdInUrl(href, origin));
  });
}

function isEligibleScopeAndStyle(
  element: Element,
  sidebarRoot: HTMLElement | null,
  chatsList: HTMLElement | null,
  doc: Document,
  origin: string
): element is HTMLElement {
  if (element.closest(EXCLUDED_HOST_SELECTOR)) return false;
  if (element.closest(MAIN_ANCESTOR_SELECTOR)) return false;
  if (isNodeInside(chatsList, element)) return false;
  if (element.closest(CONVERSATION_ROW_ANCESTOR_SELECTOR)) return false;
  if (isElementDisabled(element)) return false;
  if (hasInvalidOrConversationAnchor(element, origin)) return false;
  if (!isElementVisible(element, doc, sidebarRoot, false)) return false;
  return true;
}

function isEligibleTriggerCandidate(
  element: Element,
  sidebarRoot: HTMLElement | null,
  chatsList: HTMLElement | null,
  doc: Document,
  origin: string
): element is HTMLElement {
  if (!isEligibleScopeAndStyle(element, sidebarRoot, chatsList, doc, origin)) return false;
  if (!isElementVisible(element, doc, sidebarRoot, true)) return false;
  return true;
}

function isBlankChatAnchor(element: Element, origin: string): boolean {
  if (element.tagName.toLowerCase() !== 'a') return false;
  const rawHref = element.getAttribute('href');
  if (rawHref === null) return false;
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith('#')) return false;
  const resolved = resolveAnchorHref(element, origin);
  return Boolean(resolved && isBlankNewChatUrl(resolved, origin));
}

function isIconOrHiddenChild(element: Element): boolean {
  if (element.getAttribute('aria-hidden') === 'true') return true;
  const tag = element.tagName.toLowerCase();
  if (tag === 'mat-icon' || tag === 'svg') return true;
  return (
    element.classList?.contains('mat-icon') ||
    element.classList?.contains('google-symbols') ||
    element.classList?.contains('material-icons') ||
    element.classList?.contains('material-symbols-outlined') ||
    element.classList?.contains('material-symbols-rounded') ||
    false
  );
}

function extractReadableLabelText(element: Element): string {
  const nodeWithChildren = element as Element & { childNodes?: NodeListOf<ChildNode> };
  if (nodeWithChildren.childNodes && nodeWithChildren.childNodes.length > 0) {
    let text = '';
    for (const child of Array.from(nodeWithChildren.childNodes)) {
      if (child.nodeType === 3) {
        text += child.textContent || '';
      } else if (child.nodeType === 1 && child instanceof Element && !isIconOrHiddenChild(child)) {
        text += ` ${extractReadableLabelText(child)} `;
      }
    }
    return text;
  }
  return element.textContent || '';
}

function matchesLocalizedNewChatLabel(element: Element): boolean {
  const ariaLabel = normalizeLabelText(element.getAttribute('aria-label'));
  const title = normalizeLabelText(element.getAttribute('title'));
  const readableText = normalizeLabelText(extractReadableLabelText(element));
  const rawText = normalizeLabelText(element.textContent);

  if ([ariaLabel, title, readableText, rawText].some((value) => value && EXCLUDED_LABEL_PATTERN.test(value))) {
    return false;
  }

  if (NEW_CHAT_EXACT_TOKENS.has(ariaLabel) || NEW_CHAT_EXACT_TOKENS.has(title)) {
    return true;
  }

  if (readableText.length > 0 && readableText.length <= MAX_LOCALIZED_LABEL_LENGTH && NEW_CHAT_EXACT_TOKENS.has(readableText)) {
    return true;
  }

  return rawText.length > 0 && rawText.length <= MAX_LOCALIZED_LABEL_LENGTH && NEW_CHAT_EXACT_TOKENS.has(rawText);
}

function unwrapTestIdTrigger(
  element: Element,
  sidebarRoot: HTMLElement | null,
  chatsList: HTMLElement | null,
  doc: Document,
  origin: string
): HTMLElement | null {
  if (element.matches(CLICKABLE_SELECTOR)) {
    return isEligibleTriggerCandidate(element, sidebarRoot, chatsList, doc, origin) ? element : null;
  }
  if (!isEligibleScopeAndStyle(element, sidebarRoot, chatsList, doc, origin)) {
    return null;
  }
  const innerClickables = Array.from(element.querySelectorAll(CLICKABLE_SELECTOR));
  if (innerClickables.length > 0) {
    for (const inner of innerClickables) {
      if (isEligibleTriggerCandidate(inner, sidebarRoot, chatsList, doc, origin)) {
        return inner;
      }
    }
    return null;
  }
  return isEligibleTriggerCandidate(element, sidebarRoot, chatsList, doc, origin) ? element : null;
}

function getSidebarAnchorScore(anchor: HTMLElement): number {
  let score = 0;
  if (matchesLocalizedNewChatLabel(anchor)) score += 4;
  if (anchor.closest('nav, [role="navigation"]')) score += 2;
  return score;
}

export function buildBlankNewChatUrl(currentHref: string, origin = 'https://gemini.google.com'): string {
  const slot = extractUserSlot(currentHref, origin);
  const path = slot ? `${slot}/app` : '/app';
  try {
    return new URL(path, origin).href;
  } catch {
    return `https://gemini.google.com${path}`;
  }
}

export function findNativeNewChatTrigger(options: FindNativeNewChatTriggerOptions): HTMLElement | null {
  const doc = options.document ?? getDefaultDocument();
  const origin = options.origin ?? getDefaultOrigin(doc);
  const sidebarRoot = options.sidebarRoot ?? null;
  const chatsList = options.chatsList ?? null;

  // Step 1: Explicit test-id selector inside sidebarRoot ?? document (unwrapping inner clickable if wrapped).
  const step1Scope: ParentNode = sidebarRoot ?? doc;
  for (const match of Array.from(step1Scope.querySelectorAll(TEST_ID_NEW_CHAT_SELECTOR))) {
    const resolved = unwrapTestIdTrigger(match, sidebarRoot, chatsList, doc, origin);
    if (resolved) return resolved;
  }

  // Step 2 & Step 3 require sidebarRoot.
  if (sidebarRoot) {
    // Step 2: Blank-chat anchor inside sidebarRoot (outside chatsList), prioritizing nav or New Chat label.
    const blankAnchors: HTMLElement[] = [];
    for (const anchor of Array.from(sidebarRoot.querySelectorAll('a[href]'))) {
      if (isBlankChatAnchor(anchor, origin) && isEligibleTriggerCandidate(anchor, sidebarRoot, chatsList, doc, origin)) {
        blankAnchors.push(anchor);
      }
    }
    if (blankAnchors.length > 0) {
      blankAnchors.sort((a, b) => getSidebarAnchorScore(b) - getSidebarAnchorScore(a));
      return blankAnchors[0];
    }

    // Step 3: Localized New Chat control inside sidebarRoot with exact normalized label matching.
    for (const control of Array.from(sidebarRoot.querySelectorAll(CLICKABLE_SELECTOR))) {
      if (
        matchesLocalizedNewChatLabel(control) &&
        isEligibleTriggerCandidate(control, sidebarRoot, chatsList, doc, origin)
      ) {
        return control;
      }
    }
  }

  // Step 4: Top-bar / header chrome blank-chat anchor outside main, chatsList, and extension hosts.
  for (const chrome of Array.from(doc.querySelectorAll(HEADER_CHROME_SELECTOR))) {
    if (
      chrome.closest(EXCLUDED_HOST_SELECTOR) ||
      chrome.closest(MAIN_ANCESTOR_SELECTOR) ||
      isNodeInside(chatsList, chrome)
    ) {
      continue;
    }
    for (const anchor of Array.from(chrome.querySelectorAll('a[href]'))) {
      if (isBlankChatAnchor(anchor, origin) && isEligibleTriggerCandidate(anchor, sidebarRoot, chatsList, doc, origin)) {
        return anchor;
      }
    }
  }

  return null;
}

export function isNativeNewChatTriggerElement(
  node: Element,
  sidebarRoot: HTMLElement | null,
  origin: string
): boolean;
export function isNativeNewChatTriggerElement(
  node: Element,
  sidebarRoot: HTMLElement | null,
  chatsList: HTMLElement | null,
  origin: string
): boolean;
export function isNativeNewChatTriggerElement(
  node: Element,
  sidebarRoot: HTMLElement | null,
  chatsListOrOrigin: HTMLElement | null | string,
  maybeOrigin?: string
): boolean {
  const chatsList = typeof chatsListOrOrigin === 'string' ? null : chatsListOrOrigin;
  const doc = node.ownerDocument ?? getDefaultDocument();
  const origin =
    typeof chatsListOrOrigin === 'string'
      ? chatsListOrOrigin
      : (maybeOrigin ?? getDefaultOrigin(doc));

  const inSidebar = sidebarRoot ? isNodeInside(sidebarRoot, node) : true;
  if (inSidebar && node.matches(TEST_ID_NEW_CHAT_SELECTOR)) {
    return Boolean(unwrapTestIdTrigger(node, sidebarRoot, chatsList, doc, origin));
  }

  if (!isEligibleTriggerCandidate(node, sidebarRoot, chatsList, doc, origin)) {
    return false;
  }

  if (inSidebar && node.closest(TEST_ID_NEW_CHAT_SELECTOR)) {
    const wrapper = node.closest(TEST_ID_NEW_CHAT_SELECTOR);
    if (wrapper && unwrapTestIdTrigger(wrapper, sidebarRoot, chatsList, doc, origin) === node) {
      return true;
    }
  }

  if (sidebarRoot && isNodeInside(sidebarRoot, node)) {
    if (isBlankChatAnchor(node, origin)) return true;
    if (node.matches(CLICKABLE_SELECTOR) && matchesLocalizedNewChatLabel(node)) return true;
  }

  if (isBlankChatAnchor(node, origin) && node.closest(HEADER_CHROME_SELECTOR)) {
    return true;
  }

  return false;
}
