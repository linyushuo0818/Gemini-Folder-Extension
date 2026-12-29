import { isSafeId } from '../../shared/storage';
import { isVerifiedNativeChatLink, queryVerifiedNativeChatLinks } from './chatDom';

const PROJECTS_HOST_ID = 'gemini-projects-host';
const OVERLAY_HOST_ID = 'gemini-projects-overlay';
const CONVERSATION_ROW_SELECTOR = 'gem-nav-list-item, [data-test-id="conversation"], [role="listitem"], li';
const GEMS_SECTION_LABELS_EN = ['Gem', 'Gems', 'Notebooks', 'My Stuff', 'Projects', 'Scheduled'];
const CHATS_SECTION_LABELS_EN = ['Chats', 'Recent', 'Recents', 'Recent chats', 'All', 'Pinned'];
const SIDEBAR_LANDMARK_LABELS_EN = [
  'New chat',
  'Search chats',
  'Gems',
  'Notebooks',
  'Recents',
  'Library',
  'My Stuff',
  'Projects',
  'Scheduled',
  'All',
  'Pinned'
];
const GEMS_SECTION_LABELS_ZH = ['\u5b9d\u77f3', '\u6211\u7684 Gem', '\u6211\u7684 Gems', '\u7b14\u8bb0\u672c', '\u6211\u7684\u5185\u5bb9', '\u9879\u76ee', '\u5df2\u8ba1\u5212'];
const CHATS_SECTION_LABELS_ZH = ['\u804a\u5929\u8bb0\u5f55', '\u6700\u8fd1', '\u6700\u8fd1\u804a\u5929', '\u6700\u8fd1\u5bf9\u8bdd', '\u5168\u90e8', '\u5df2\u7f6e\u9876'];
const SIDEBAR_LANDMARK_LABELS_ZH = [
  '\u65b0\u5bf9\u8bdd',
  '\u641c\u7d22\u804a\u5929',
  '\u641c\u7d22\u5bf9\u8bdd',
  '\u6211\u7684 Gem',
  '\u7b14\u8bb0\u672c',
  '\u6700\u8fd1',
  '\u6211\u7684\u5185\u5bb9',
  '\u9879\u76ee',
  '\u5df2\u8ba1\u5212',
  '\u5168\u90e8',
  '\u5df2\u7f6e\u9876'
];

function normalizeText(value: string | null): string {
  return (value || '').trim().toLowerCase();
}

function includesAnyLabel(text: string, labels: string[]): boolean {
  const normalized = normalizeText(text);
  return labels.some((label) => includesStandaloneLabel(normalized, normalizeText(label)));
}

function isZhLanguage(lang: string): boolean {
  return normalizeText(lang).startsWith('zh');
}

function detectUiLanguage(): 'zh' | 'en' {
  const docLang = document.documentElement?.lang || '';
  if (isZhLanguage(docLang)) {
    return 'zh';
  }

  const browserLangs = [navigator.language || '', ...(navigator.languages || [])];
  if (browserLangs.some((lang) => isZhLanguage(lang))) {
    return 'zh';
  }

  return 'en';
}

function getSectionLabelGroups(): {
  gemsPrimary: string[];
  chatsPrimary: string[];
  gemsFallback: string[];
  chatsFallback: string[];
} {
  if (detectUiLanguage() === 'zh') {
    return {
      gemsPrimary: GEMS_SECTION_LABELS_ZH,
      chatsPrimary: CHATS_SECTION_LABELS_ZH,
      gemsFallback: GEMS_SECTION_LABELS_EN,
      chatsFallback: CHATS_SECTION_LABELS_EN
    };
  }
  return {
    gemsPrimary: GEMS_SECTION_LABELS_EN,
    chatsPrimary: CHATS_SECTION_LABELS_EN,
    gemsFallback: GEMS_SECTION_LABELS_ZH,
    chatsFallback: CHATS_SECTION_LABELS_ZH
  };
}

function mergeLabels(primary: string[], fallback: string[]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const label of [...primary, ...fallback]) {
    const key = normalizeText(label);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(label);
    }
  }
  return merged;
}

function isVisibleElement(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect();
  const style = window.getComputedStyle(element);
  return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
}

function isGeminiSidebarRoot(element: HTMLElement): boolean {
  const tag = element.tagName.toLowerCase();
  const ariaLabel = normalizeText(element.getAttribute('aria-label'));
  return tag === 'bard-sidenav' || ariaLabel === 'side navigation' || ariaLabel === '侧边导航栏';
}

function collectNativeConversationLinks(root: ParentNode): HTMLAnchorElement[] {
  return queryVerifiedNativeChatLinks(root);
}

function hasConversationLinks(root: ParentNode): boolean {
  return collectNativeConversationLinks(root).length > 0;
}

function countConversationLinks(root: ParentNode): number {
  return collectNativeConversationLinks(root).length;
}

function getElementPath(element: Element): string {
  const parts: string[] = [];
  let current: Element | null = element;
  while (current && current !== document.documentElement) {
    const parent: HTMLElement | null = current.parentElement;
    const index = parent ? Array.from(parent.children).indexOf(current) + 1 : 1;
    parts.unshift(`${current.tagName.toLowerCase()}:nth-child(${index})`);
    current = parent;
  }
  return parts.join(' > ');
}

export function findSidebarRoot(): HTMLElement | null {
  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>(
      'bard-sidenav, nav, aside, [role="navigation"], [role="complementary"], side-nav, mat-sidenav'
    )
  ).filter(isVisibleElement);

  const explicitSidebar = candidates.find(isGeminiSidebarRoot);
  if (explicitSidebar) {
    return explicitSidebar;
  }

  const labels = getSectionLabelGroups();
  const gemLabels = mergeLabels(labels.gemsPrimary, labels.gemsFallback);
  const chatLabels = mergeLabels(labels.chatsPrimary, labels.chatsFallback);

  for (const candidate of candidates) {
    const text = candidate.textContent || '';
    if (
      (includesAnyLabel(text, gemLabels) && includesAnyLabel(text, chatLabels)) ||
      hasConversationLinks(candidate) ||
      candidate.querySelector('[data-test-id="new-chat-button"], [data-testid="new-chat-button"]')
    ) {
      return candidate;
    }
  }

  return findSidebarByLandmarks();
}

function isNonChatNavAnchor(anchor: HTMLAnchorElement | null): boolean {
  if (!anchor?.href) return false;
  try {
    const url = new URL(anchor.href, window.location.origin);
    return (
      url.origin === window.location.origin &&
      /^\/(?:u\/\d+\/)?(?:gems?|notebooks?|library|scheduled|images?|videos?|mystuff|my-stuff|projects?|agent|feature|spark|students|settings|activity)(?:\/|$)/i.test(
        url.pathname
      )
    );
  } catch {
    return false;
  }
}

function isConversationElement(element: HTMLElement): boolean {
  if (element.closest('#' + PROJECTS_HOST_ID)) return true;
  if (element.closest(CONVERSATION_ROW_SELECTOR)) return true;
  if (element instanceof HTMLAnchorElement && (isVerifiedNativeChatLink(element) || isNonChatNavAnchor(element))) {
    return true;
  }
  const enclosingAnchor = element.closest<HTMLAnchorElement>('a[href]');
  if (enclosingAnchor && (isVerifiedNativeChatLink(enclosingAnchor) || isNonChatNavAnchor(enclosingAnchor))) {
    return true;
  }
  return (
    hasConversationLinks(element) ||
    Array.from(element.querySelectorAll<HTMLAnchorElement>('a[href]')).some(isNonChatNavAnchor)
  );
}

function findSectionByTexts(root: HTMLElement, labels: string[]): HTMLElement | null {
  const targets = labels.map((label) => normalizeText(label));
  const elements = root.querySelectorAll<HTMLElement>('a, div, span, h1, h2, h3, h4, button, p');
  // 排除对话行及其内部标题，避免非中英文界面下含 All/Recent/Chats 的对话标题被误判为分组标题。
  const visibleElements = Array.from(elements).filter((el) => isVisibleElement(el) && !isConversationElement(el));
  for (const element of visibleElements) {
    const normalized = normalizeText(element.textContent);
    if (isPrimaryNavAction(normalized)) continue;
    if (targets.includes(normalized)) {
      return element;
    }
  }
  for (const element of visibleElements) {
    const normalized = normalizeText(element.textContent);
    if (isPrimaryNavAction(normalized)) continue;
    if (normalized.length <= 48 && targets.some((target) => includesStandaloneLabel(normalized, target))) {
      return element;
    }
  }
  return null;
}

function includesStandaloneLabel(text: string, label: string): boolean {
  if (text === label) return true;
  if (/[^\x00-\x7f]/.test(label)) return text.includes(label);
  return text.startsWith(`${label} `) || text.endsWith(` ${label}`) || text.includes(` ${label} `);
}

function isPrimaryNavAction(normalizedText: string): boolean {
  if (!normalizedText) return false;
  const labels = [
    'new chat',
    'search chat',
    'search chats',
    'images',
    'videos',
    'library',
    'gems',
    'notebooks',
    'my stuff',
    'projects',
    'scheduled',
    '\u65b0\u5bf9\u8bdd',
    '\u641c\u7d22\u804a\u5929',
    '\u641c\u7d22\u5bf9\u8bdd',
    '\u56fe\u50cf',
    '\u56fe\u7247',
    '\u667a\u80fd\u4f53',
    '\u89c6\u9891',
    '\u5a92\u4f53\u5e93',
    '\u8d44\u6599\u5e93',
    '\u6211\u7684 gem',
    '\u6211\u7684 gems',
    '\u7b14\u8bb0\u672c',
    '\u6211\u7684\u5185\u5bb9',
    '\u9879\u76ee',
    '\u5df2\u8ba1\u5212',
    '\u5c08\u6848',
    '\u5df2\u6392\u7a0b',
    '\u30de\u30a4 \u30b3\u30f3\u30c6\u30f3\u30c4',
    '\u30d7\u30ed\u30b8\u30a7\u30af\u30c8',
    '\u30b9\u30b1\u30b8\u30e5\u30fc\u30eb',
    '\ud504\ub85c\uc81d\ud2b8',
    '\uc608\uc57d\ub428',
    'meine inhalte',
    'projekte',
    'geplant',
    'i miei contenuti',
    'progetti',
    'pianificati',
    'meus conte\u00fados',
    'projetos',
    'programados',
    'd\u1ef1 \u00e1n',
    '\u0111\u00e3 l\u00ean l\u1ecbch'
  ];
  return labels.some((label) => normalizedText === label || normalizedText.startsWith(`${label} `));
}

function findSidebarByLandmarks(): HTMLElement | null {
  const landmarkLabels = mergeLabels(SIDEBAR_LANDMARK_LABELS_EN, SIDEBAR_LANDMARK_LABELS_ZH);
  const elements = Array.from(document.body.querySelectorAll<HTMLElement>('body *')).filter((element) => {
    const rect = element.getBoundingClientRect();
    if (!isVisibleElement(element)) return false;
    if (rect.left > 80) return false;
    if (rect.width < 180 || rect.width > 520) return false;
    if (rect.height < Math.min(360, window.innerHeight * 0.45)) return false;

    const text = element.textContent || '';
    const hits = landmarkLabels.filter((label) => includesAnyLabel(text, [label])).length;
    return hits >= 3;
  });

  if (!elements.length) return null;

  return elements
    .map((element) => {
      const rect = element.getBoundingClientRect();
      return { element, area: rect.width * rect.height };
    })
    .sort((a, b) => a.area - b.area)[0].element;
}

export function findChatsSection(root: HTMLElement): HTMLElement | null {
  // 优先匹配结构锚点 .chat-history，避免文本标签变化（如 Recents -> All）导致误定位。
  const chatHistory = root.querySelector<HTMLElement>('.chat-history');
  if (chatHistory) {
    return chatHistory;
  }

  const labels = getSectionLabelGroups();
  const byText = findSectionByTexts(root, labels.chatsPrimary) || findSectionByTexts(root, labels.chatsFallback);
  if (byText) {
    return byText;
  }

  const toggles = Array.from(root.querySelectorAll<HTMLElement>('[data-test-id="expandable-section-toggle"], button[aria-label]'));
  const chatLabels = mergeLabels(labels.chatsPrimary, labels.chatsFallback);
  for (const toggle of toggles) {
    if (isConversationElement(toggle)) {
      continue;
    }
    const label = toggle.getAttribute('aria-label') || '';
    const text = toggle.textContent || '';
    if (isPrimaryNavAction(normalizeText(label)) || isPrimaryNavAction(normalizeText(text))) {
      continue;
    }
    if (includesAnyLabel(label, chatLabels) || includesAnyLabel(text, chatLabels)) {
      return toggle;
    }
  }

  const conversationList = findFirstConversationList(root);
  if (!conversationList) {
    return null;
  }

  return findConversationSectionHeader(conversationList, root) || conversationList;
}

function findConversationSectionHeader(conversationList: HTMLElement, root: HTMLElement): HTMLElement | null {
  const labels = getSectionLabelGroups();
  const chatLabels = mergeLabels(labels.chatsPrimary, labels.chatsFallback);
  const listRect = conversationList.getBoundingClientRect();
  const candidates = Array.from(root.querySelectorAll<HTMLElement>('a, div, span, h1, h2, h3, h4, button, p'))
    .filter((element) => isVisibleElement(element) && !isConversationElement(element))
    .filter((element) => {
      if (element.contains(conversationList)) return false;
      if (conversationList.contains(element)) return false;
      const normalized = normalizeText(element.textContent);
      if (isPrimaryNavAction(normalized)) return false;
      if (!chatLabels.some((label) => normalizeText(label) === normalized)) return false;

      const rect = element.getBoundingClientRect();
      if (rect.top > listRect.top) return false;
      if (listRect.top - rect.bottom > 96) return false;
      if (Math.abs(rect.left - listRect.left) > 80) return false;
      return true;
    });

  return candidates[0] || null;
}

export function findChatsListContainer(
  chatsHeader: HTMLElement | null,
  sidebarRoot?: HTMLElement | null
): HTMLElement | null {
  if (!chatsHeader) {
    return null;
  }
  const boundary = sidebarRoot === undefined ? findSidebarRoot() : sidebarRoot;
  if (!boundary || !boundary.contains(chatsHeader)) {
    return null;
  }
  // 当侧栏将“已置顶”与“全部/最近”拆成多个同级列表时，避免只锁定单个子列表而漏掉其余对话。
  const totalSidebarLinks = countConversationLinks(boundary);
  const coversAllSidebarLinks = (el: HTMLElement) =>
    totalSidebarLinks > 0 ? countConversationLinks(el) >= totalSidebarLinks : hasConversationLinks(el);

  if (coversAllSidebarLinks(chatsHeader)) {
    return chatsHeader;
  }

  if (chatsHeader !== boundary) {
    let sibling = chatsHeader.nextElementSibling as HTMLElement | null;
    while (sibling) {
      if (coversAllSidebarLinks(sibling)) {
        return sibling;
      }
      sibling = sibling.nextElementSibling as HTMLElement | null;
    }

    let parent = chatsHeader.parentElement;
    for (let depth = 0; parent && depth < 5 && parent !== document.body && boundary.contains(parent); depth += 1) {
      const children = Array.from(parent.children) as HTMLElement[];
      const headerIndex = children.indexOf(chatsHeader);
      const afterHeader = headerIndex >= 0 ? children.slice(headerIndex + 1) : children;
      const siblingList = afterHeader.find((child) => coversAllSidebarLinks(child));
      if (siblingList) {
        return siblingList;
      }
      if (coversAllSidebarLinks(parent)) {
        return parent;
      }
      if (parent === boundary) {
        break;
      }
      parent = parent.parentElement;
    }
  }

  return findFirstConversationList(boundary);
}

function findFirstConversationList(root: ParentNode): HTMLElement | null {
  const links = collectNativeConversationLinks(root);
  if (!links.length) {
    return null;
  }

  const firstLink = links[0];
  const stopBoundary = root instanceof HTMLElement ? root : document.body;
  if (links.length === 1) {
    const row = (firstLink.closest(CONVERSATION_ROW_SELECTOR) as HTMLElement | null) ?? firstLink.parentElement;
    if (!row || row === stopBoundary || row === document.body) {
      return firstLink.parentElement;
    }

    const parent = row.parentElement;
    if (parent && parent !== document.body && parent !== stopBoundary && !isGeminiSidebarRoot(parent)) {
      return parent;
    }
    return row;
  }

  let candidate = firstLink.parentElement;
  while (candidate && candidate !== document.body) {
    if (links.every((link) => candidate!.contains(link))) {
      const parent = candidate.parentElement;
      if (
        candidate.matches(CONVERSATION_ROW_SELECTOR) &&
        parent && parent !== document.body && parent !== stopBoundary && !isGeminiSidebarRoot(parent)
      ) {
        return parent;
      }
      return candidate;
    }
    if (candidate === stopBoundary || isGeminiSidebarRoot(candidate)) {
      return candidate;
    }
    candidate = candidate.parentElement;
  }

  return firstLink.parentElement;
}

export function ensureOverlayHost(): { host: HTMLElement; shadow: ShadowRoot } {
  let host = document.getElementById(OVERLAY_HOST_ID) as HTMLElement | null;
  if (!host) {
    host = document.createElement('div');
    host.id = OVERLAY_HOST_ID;
    host.style.all = 'initial';
    document.documentElement.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        .gp-overlay {
          position: fixed;
          inset: 0;
          pointer-events: none;
          z-index: 2147483646;
          font-family: inherit;
        }
        .gp-layer {
          position: absolute;
          inset: 0;
          pointer-events: none;
        }
      </style>
      <div class="gp-overlay">
        <div class="gp-layer" id="gp-overlay-layer"></div>
      </div>
    `;
  }
  const shadow = host.shadowRoot as ShadowRoot;
  return { host, shadow };
}

export function injectProjectsSection(
  root: HTMLElement,
  chatsSection: HTMLElement | null
): { host: HTMLElement; shadow: ShadowRoot; overlayShadow: ShadowRoot } {
  let host = document.getElementById(PROJECTS_HOST_ID) as HTMLElement | null;
  const { parent, insertBefore } = getStableProjectsInsertion(root, chatsSection);
  const placementKey = `${getElementPath(parent)}|${insertBefore ? getElementPath(insertBefore) : 'end'}`;
  if (!host) {
    host = document.createElement('div');
    host.id = PROJECTS_HOST_ID;
    host.style.all = 'initial';
    host.style.display = 'block';
    host.style.width = '100%';
    host.style.pointerEvents = 'auto';
    host.style.position = 'relative';
    host.style.zIndex = '1';
    host.style.visibility = 'visible';
    parent.insertBefore(host, insertBefore);
  } else if (host.parentElement !== parent || host.nextElementSibling !== insertBefore) {
    host.style.display = 'block';
    host.style.width = '100%';
    host.style.pointerEvents = 'auto';
    host.style.position = 'relative';
    host.style.zIndex = '1';
    host.style.visibility = 'visible';
    parent.insertBefore(host, insertBefore);
  }
  host.style.visibility = 'visible';
  host.dataset.gpPlacementKey = placementKey;
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  if (!shadow.innerHTML) {
    shadow.innerHTML = `
      <style>
        :host { all: initial; display: block; width: 100%; pointer-events: auto; position: relative; isolation: isolate; }
        .gp-panel { font-family: inherit; }
      </style>
      <div class="gp-panel" id="gp-panel-root"></div>
    `;
  }

  const overlay = ensureOverlayHost();
  return { host, shadow, overlayShadow: overlay.shadow };
}

function getStableProjectsInsertion(
  root: HTMLElement,
  chatsSection: HTMLElement | null
): { parent: HTMLElement; insertBefore: Element | null } {
  const scroller = root.querySelector<HTMLElement>('infinite-scroller');
  if (scroller) {
    const history = root.querySelector<HTMLElement>('.chat-history');
    const chatAnchor = getDirectChildWithin(scroller, chatsSection) || getDirectChildWithin(scroller, history);
    const bottomGradient = Array.from(scroller.children).find((child) =>
      child.classList.contains('bottom-gradient-container')
    ) || null;

    // Projects is an independent extension feature. Keep it as a direct child
    // of the stable scroll region so collapsing/removing Recents cannot hide it.
    return {
      parent: scroller,
      insertBefore: chatAnchor || bottomGradient
    };
  }

  const overflowContainer = root.querySelector<HTMLElement>('.overflow-container');
  if (overflowContainer) {
    const desktopControls = Array.from(overflowContainer.children).find((child) =>
      child.matches('mat-action-list.desktop-controls, .desktop-controls')
    ) || null;
    return { parent: overflowContainer, insertBefore: desktopControls };
  }

  if (!chatsSection || chatsSection === root) {
    return { parent: root, insertBefore: null };
  }

  // 新版 React 侧栏以独立 <section> 包裹 Notebooks / All 分区；把 Projects 插入在 All 分区包裹块之前，
  // 避免侵入 React 管理的 <section> 内部或受其 overflow:hidden 裁切。
  const chatsSectionContainer = chatsSection.closest<HTMLElement>('section');
  if (chatsSectionContainer && root.contains(chatsSectionContainer)) {
    let block: HTMLElement = chatsSectionContainer;
    while (block.parentElement && block.parentElement !== root) {
      const parent = block.parentElement;
      const nonExtensionChildren = Array.from(parent.children).filter(
        (child) => child.id !== PROJECTS_HOST_ID
      );
      if (nonExtensionChildren.length >= 2) {
        return { parent, insertBefore: block };
      }
      block = parent;
    }
  }

  let candidate: HTMLElement = chatsSection;
  for (let depth = 0; candidate.parentElement && candidate.parentElement !== root && depth < 4; depth += 1) {
    const parent = candidate.parentElement;
    const siblings = Array.from(parent.children);
    const hasConversationSibling = siblings.some((child) => child !== candidate && hasConversationLinks(child));
    const parentLooksLikeSection = siblings.length >= 2 && hasConversationSibling;
    if (parentLooksLikeSection) {
      return { parent, insertBefore: candidate };
    }
    candidate = parent;
  }

  let directChild: HTMLElement | null = chatsSection;
  while (directChild?.parentElement && directChild.parentElement !== root) {
    directChild = directChild.parentElement;
  }

  return {
    parent: directChild?.parentElement === root ? root : chatsSection.parentElement || root,
    insertBefore: directChild?.parentElement === root ? directChild : chatsSection
  };
}

function getDirectChildWithin(container: HTMLElement, element: HTMLElement | null): HTMLElement | null {
  if (!element || !container.contains(element)) return null;
  let current = element;
  while (current.parentElement && current.parentElement !== container) {
    current = current.parentElement;
  }
  return current.parentElement === container ? current : null;
}

function extractIdFromPath(pathname: string): string | null {
  const parts = pathname.split('/').filter(Boolean);
  const appIndex = parts.indexOf('app');
  if (appIndex >= 0 && parts.length > appIndex + 1) {
    return parts[appIndex + 1];
  }
  return null;
}

export function getConversationId(input?: string | Element | null): string | null {
  if (!input) {
    return null;
  }

  if (typeof input === 'string') {
    try {
      const expectedOrigin = typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'https://gemini.google.com';
      const url = new URL(input, expectedOrigin);
      if (url.origin !== expectedOrigin || url.username || url.password) {
        return null;
      }
      const candidate =
        extractIdFromPath(url.pathname) ||
        url.searchParams.get('conversationId') ||
        url.searchParams.get('conversation_id') ||
        url.searchParams.get('id') ||
        url.searchParams.get('cid') ||
        (url.hash ? url.hash.replace('#', '') : null);
      return isSafeId(candidate) ? candidate : null;
    } catch {
      return null;
    }
  }

  const element = input as HTMLElement;
  const datasetId = element.dataset?.conversationId || element.dataset?.id;
  if (isSafeId(datasetId)) {
    return datasetId;
  }

  if (element instanceof HTMLAnchorElement && element.href) {
    return getConversationId(element.href);
  }

  const link = element.querySelector<HTMLAnchorElement>('a[href]');
  if (link?.href) {
    return getConversationId(link.href);
  }

  return null;
}

function looksLikeId(value: string): boolean {
  return value.length >= 8 && !/\s/.test(value) && isSafeId(value);
}

function pickIdFromElement(element: HTMLElement): string | null {
  const href = element.getAttribute('href') || element.getAttribute('data-href') || element.getAttribute('data-url');
  if (href) {
    const parsed = getConversationId(href);
    if (parsed) return parsed;
  }

  const dataset = element.dataset;
  if (dataset) {
    for (const [key, value] of Object.entries(dataset)) {
      if (!value) continue;
      const lowerKey = key.toLowerCase();
      if (
        lowerKey.includes('conversation') ||
        lowerKey.includes('chat') ||
        lowerKey === 'id' ||
        lowerKey.endsWith('id')
      ) {
        if (looksLikeId(value)) {
          return value;
        }
      }
    }
  }

  const attrCandidates = ['data-conversation-id', 'data-id', 'data-chat-id', 'data-uuid'];
  for (const attr of attrCandidates) {
    const value = element.getAttribute(attr);
    if (value && looksLikeId(value)) {
      return value;
    }
  }

  return null;
}

function findConversationIdDeep(root: HTMLElement): string | null {
  const direct = pickIdFromElement(root);
  if (direct) return direct;

  const anchor = root.querySelector<HTMLAnchorElement>('a[href]');
  if (anchor?.href) {
    const parsed = getConversationId(anchor.href);
    if (parsed) return parsed;
  }

  const descendants = root.querySelectorAll<HTMLElement>('*');
  for (const child of Array.from(descendants)) {
    const candidate = pickIdFromElement(child);
    if (candidate) return candidate;
    if (child instanceof HTMLAnchorElement && child.href) {
      const parsed = getConversationId(child.href);
      if (parsed) return parsed;
    }
  }

  return null;
}

function findConversationIdByTitle(title: string): string | null {
  const trimmed = title.trim();
  if (!trimmed) return null;
  const sidebar = findSidebarRoot();
  if (!sidebar) return null;

  const links = Array.from(sidebar.querySelectorAll<HTMLAnchorElement>('a[href]'));
  for (const link of links) {
    if (!isVerifiedNativeChatLink(link)) continue;
    if ((link.textContent || '').trim() === trimmed) {
      const parsed = getConversationId(link.href);
      if (parsed) return parsed;
    }
  }

  const dataNodes = Array.from(
    sidebar.querySelectorAll<HTMLElement>('[data-conversation-id], [data-id], [data-chat-id]')
  );
  for (const node of dataNodes) {
    if (node.closest('#' + PROJECTS_HOST_ID)) continue;
    if ((node.textContent || '').trim() === trimmed) {
      const datasetId = node.dataset?.conversationId || node.dataset?.id || node.dataset?.chatId;
      if (datasetId && looksLikeId(datasetId)) {
        return datasetId;
      }
    }
  }

  return null;
}

export function getConversationIdFromChatRow(row: Element | null): string | null {
  if (!row) return null;
  const element = row as HTMLElement;
  const datasetId = element.dataset?.conversationId || element.dataset?.id;
  if (isSafeId(datasetId)) {
    return datasetId;
  }
  const deep = findConversationIdDeep(element);
  if (deep && isSafeId(deep)) {
    return deep;
  }
  const title = (element.textContent || '').trim();
  if (title) {
    const byTitle = findConversationIdByTitle(title);
    return isSafeId(byTitle) ? byTitle : null;
  }
  return null;
}

export function findChatRowElement(target: Element | null, listRoot?: HTMLElement | null): HTMLElement | null {
  if (!target) return null;

  const directListItem = target.closest<HTMLElement>(CONVERSATION_ROW_SELECTOR);
  if (directListItem) {
    return directListItem;
  }

  const anchor = target.closest('a[href]') as HTMLAnchorElement | null;
  let current: HTMLElement | null = (anchor?.parentElement || target.closest('div') || target) as HTMLElement | null;
  const sidebar = findSidebarRoot();
  const boundary = listRoot || findChatsListContainer(sidebar ? findChatsSection(sidebar) : null, sidebar);

  while (current && current !== document.body) {
    if (boundary && !boundary.contains(current) && current !== boundary) {
      break;
    }

    const currentCount = countConversationLinks(current);
    if (currentCount === 1) {
      const parent = current.parentElement;
      if (!parent || parent === document.body || parent === boundary) {
        return current;
      }

      const parentCount = countConversationLinks(parent);
      if (parentCount !== 1) {
        return current;
      }

      current = parent;
      continue;
    }

    current = current.parentElement;
  }

  return (target.closest('[role="listitem"], li, div') as HTMLElement | null) || (anchor as HTMLElement | null);
}

export function getProjectsHostId(): string {
  return PROJECTS_HOST_ID;
}

