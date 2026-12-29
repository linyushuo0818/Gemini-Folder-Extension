import { isSafeId, normalizeChatUrl } from '../../shared/storage';

export const EXTENSION_HOST_SELECTOR =
  '#gemini-projects-host, #gemini-projects-overlay, #gp-prompt-picker-root, #gp-review-prompt-host';

export const SIDEBAR_NAV_CONTAINER_SELECTOR =
  'bard-sidenav, nav, aside, [role="navigation"], [role="complementary"], side-nav, mat-sidenav';

const EXTENSION_MENU_ITEM_ATTR = 'data-gp-item';
const MENU_ACTION_ICON_SELECTOR = 'mat-icon, gem-icon, [aria-hidden="true"]';
const DEFAULT_GEMINI_ORIGIN = 'https://gemini.google.com';

export type ChatMenuActionKind = 'share' | 'pin' | 'rename' | 'delete';

export const CHAT_MENU_ACTION_KINDS: readonly ChatMenuActionKind[] = ['share', 'pin', 'rename', 'delete'];

export interface ChatMenuActionSpec {
  readonly testIds: readonly string[];
  readonly iconNames: readonly string[];
  readonly textTokens: readonly string[];
}

export const CHAT_MENU_ACTION_SPECS: Record<ChatMenuActionKind, ChatMenuActionSpec> = {
  share: {
    testIds: ['share-button'],
    iconNames: ['share_2', 'share', 'ios_share'],
    textTokens: [
      'share conversation',
      'share',
      '分享',
      '共享',
      '공유',
      '共有',
      'unterhaltung teilen',
      'chat teilen',
      'teilen',
      'partager la discussion',
      'partager',
      'compartir chat',
      'compartir conversación',
      'compartir',
      'condividi chat',
      'condividi conversazione',
      'condividi',
      'compartilhar conversa',
      'compartilhar',
      'chia sẻ cuộc trò chuyện',
      'chia sẻ'
    ]
  },
  pin: {
    testIds: ['pin-button'],
    iconNames: ['push_pin', 'keep', 'keep_off'],
    textTokens: [
      'pin',
      'unpin',
      '置顶',
      '置頂',
      '固定',
      '고정',
      'anheften',
      'loslösen',
      'nicht mehr anheften',
      'épingler',
      'détacher',
      'désépingler',
      'fijar',
      'desfijar',
      'fissa',
      'non fissare',
      'fixar',
      'desafixar',
      'ghim',
      'bỏ ghim'
    ]
  },
  rename: {
    testIds: ['rename-button'],
    iconNames: ['edit', 'drive_file_rename_outline'],
    textTokens: [
      'rename',
      '重命名',
      '重新命名',
      '이름 변경',
      '名前を変更',
      'umbenennen',
      'renommer',
      'cambiar nombre',
      'renombrar',
      'rinomina',
      'renomear',
      'đổi tên'
    ]
  },
  delete: {
    testIds: ['delete-button'],
    iconNames: ['delete', 'delete_outline'],
    textTokens: [
      'delete',
      '删除',
      '刪除',
      '삭제',
      '削除',
      'löschen',
      'supprimer',
      'eliminar',
      'borrar',
      'elimina',
      'excluir',
      'apagar',
      'xóa'
    ]
  }
};

export const CHAT_KEBAB_LABEL_TOKENS = [
  'more options',
  'more',
  'menu',
  'options',
  'open menu',
  'conversation actions',
  'open menu for conversation actions',
  '更多',
  '菜单',
  '选项',
  '菜單',
  '選單',
  '選項',
  '더보기',
  '옵션',
  'メニュー',
  'その他のオプション',
  'weitere optionen',
  'menü öffnen',
  'unterhaltungsaktionen',
  "plus d'options",
  'autres options',
  'ouvrir le menu',
  'actions de la discussion',
  'más opciones',
  'abrir menú',
  'acciones de la conversación',
  'altre opzioni',
  'apri menu',
  'azioni conversazione',
  'mais opções',
  'abrir menu',
  'ações da conversa',
  'tùy chọn khác',
  'thêm tùy chọn',
  'mở menu',
  'thao tác cuộc trò chuyện'
] as const;

const CHAT_KEBAB_DOT_TEXTS = new Set(['⋮', '...', '…']);
const CHAT_KEBAB_ICON_NAMES = new Set(['more_vert', 'more_horiz']);

export function isExtensionDomElement(el: Element | null): boolean {
  return Boolean(el && el.closest(EXTENSION_HOST_SELECTOR));
}

function resolveCurrentOrigin(origin?: string): string {
  if (origin) return origin;
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return DEFAULT_GEMINI_ORIGIN;
}

export function extractVerifiedConversationId(
  link: HTMLAnchorElement | null,
  origin?: string
): string | null {
  if (!link || isExtensionDomElement(link)) return null;
  const rawHref = link.getAttribute('href') ?? link.href;
  if (!rawHref) return null;
  const expectedOrigin = resolveCurrentOrigin(origin);
  try {
    const resolved = new URL(link.href || rawHref, expectedOrigin);
    if (resolved.origin !== expectedOrigin || resolved.username || resolved.password) {
      return null;
    }
    const match = /^\/(?:u\/\d+\/)?app\/([a-z0-9_-]+)\/?$/i.exec(resolved.pathname);
    const id = match?.[1] ?? null;
    if (!isSafeId(id) || !normalizeChatUrl(resolved.href, id)) {
      return null;
    }
    return id;
  } catch {
    return null;
  }
}

export function isVerifiedNativeChatLink(
  link: HTMLAnchorElement | null,
  origin?: string,
  expectedConversationId?: string
): boolean {
  const id = extractVerifiedConversationId(link, origin);
  if (!id) return false;
  return expectedConversationId === undefined || id === expectedConversationId;
}

export function queryVerifiedNativeChatLinks(root: ParentNode, origin?: string): HTMLAnchorElement[] {
  return Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href*="/app/"]')).filter((link) =>
    isVerifiedNativeChatLink(link, origin)
  );
}

const TARGETED_LINK_QUERY_LIMIT = 16;

// 变更仅波及少量对话 ID 时按 ID 定向查询链接，避免在长历史侧栏中全量遍历与解析 URL。
export function queryVerifiedNativeChatLinksByIds(
  root: ParentNode,
  conversationIds: ReadonlySet<string>,
  origin?: string
): HTMLAnchorElement[] {
  if (conversationIds.size === 0) return [];
  if (conversationIds.size <= TARGETED_LINK_QUERY_LIMIT) {
    const selectors: string[] = [];
    for (const id of conversationIds) {
      if (isSafeId(id)) selectors.push(`a[href*="/app/${id}"]`);
    }
    if (selectors.length === 0) return [];
    return Array.from(root.querySelectorAll<HTMLAnchorElement>(selectors.join(', '))).filter((link) => {
      const id = extractVerifiedConversationId(link, origin);
      return id !== null && conversationIds.has(id);
    });
  }
  return Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href*="/app/"]')).filter((link) => {
    const id = extractVerifiedConversationId(link, origin);
    return id !== null && conversationIds.has(id);
  });
}

export function findVerifiedNativeChatLink(
  conversationId: string,
  roots: ParentNode[],
  origin?: string
): HTMLAnchorElement | null {
  if (!isSafeId(conversationId)) return null;
  for (const root of roots) {
    const match = Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href*="/app/"]')).find((link) =>
      isVerifiedNativeChatLink(link, origin, conversationId)
    );
    if (match) return match;
  }
  return null;
}

export function findSidebarNativeChatLink(
  conversationId: string,
  origin?: string
): HTMLAnchorElement | null {
  if (!isSafeId(conversationId)) return null;
  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/app/"]'));
  return (
    links.find(
      (link) =>
        isVerifiedNativeChatLink(link, origin, conversationId) &&
        Boolean(link.closest(SIDEBAR_NAV_CONTAINER_SELECTOR))
    ) ?? null
  );
}

export function navigateToNativeConversation(conversationId: string, fallbackHref: string): void {
  if (!isSafeId(conversationId)) return;
  const expectedOrigin = resolveCurrentOrigin();
  const before = window.location.href;
  const slotMatch = /^\/u\/(\d+)(?:\/|$)/.exec(window.location.pathname || '');
  const fallbackPath = slotMatch ? `/u/${slotMatch[1]}/app/${conversationId}` : `/app/${conversationId}`;
  const targetUrl =
    normalizeChatUrl(fallbackHref, conversationId) ??
    new URL(fallbackPath, expectedOrigin).href;
  if (before === targetUrl) {
    return;
  }

  const nativeLink = findSidebarNativeChatLink(conversationId, expectedOrigin);
  if (nativeLink) {
    nativeLink.click();
    window.setTimeout(() => {
      if (window.location.href === before) {
        window.location.assign(targetUrl);
      }
    }, 200);
    return;
  }

  window.location.assign(targetUrl);
}

export interface NativeMenuActionDescriptor {
  testId?: string | null;
  iconNames?: string[];
  text?: string | null;
  isExtensionItem?: boolean;
  disabled?: boolean;
}

function matchesMenuActionToken(normalizedText: string, token: string): boolean {
  if (normalizedText === token) return true;
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(token)) {
    return normalizedText.includes(token);
  }
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<!\\p{L})${escaped}(?!\\p{L})`, 'u').test(normalizedText);
}

export function matchNativeMenuAction(
  item: NativeMenuActionDescriptor,
  kind: ChatMenuActionKind
): boolean {
  if (item.isExtensionItem || item.disabled) return false;
  const spec = CHAT_MENU_ACTION_SPECS[kind];

  const testId = (item.testId || '').trim().toLowerCase();
  if (testId && spec.testIds.includes(testId)) return true;

  const icons = (item.iconNames || []).map((name) => name.trim().toLowerCase()).filter(Boolean);
  if (icons.some((icon) => spec.iconNames.includes(icon))) return true;

  const normalizedText = (item.text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!normalizedText || normalizedText.length > 64) return false;
  return spec.textTokens.some((token) => matchesMenuActionToken(normalizedText, token));
}

export function collectNativeMenuItemIconNames(node: HTMLElement): string[] {
  const names: string[] = [];
  const iconNodes = Array.from(node.querySelectorAll<HTMLElement>(MENU_ACTION_ICON_SELECTOR));
  if (node.matches(MENU_ACTION_ICON_SELECTOR)) {
    iconNodes.push(node);
  }
  for (const icon of iconNodes) {
    const fontIcon = icon.getAttribute('fonticon');
    const matIconName = icon.getAttribute('data-mat-icon-name');
    if (fontIcon) names.push(fontIcon);
    if (matIconName) names.push(matIconName);
    if (icon.children.length === 0) {
      const leafText = (icon.textContent || '').trim();
      if (leafText) names.push(leafText);
    }
  }
  if (typeof getComputedStyle === 'function') {
    for (const span of Array.from(node.querySelectorAll<HTMLElement>('span'))) {
      if (span.children.length !== 0) continue;
      const text = (span.textContent || '').trim();
      if (!text || text.length > 32) continue;
      const fontFamily = (getComputedStyle(span).fontFamily || '').toLowerCase();
      if (/symbols|material\s+icons/.test(fontFamily)) {
        names.push(text);
      }
    }
  }
  return names;
}

export function matchesNativeChatMenuItem(
  node: HTMLElement,
  kind: ChatMenuActionKind,
  options?: { skipDisabled?: boolean }
): boolean {
  const isExtensionItem = Boolean(node.closest(`[${EXTENSION_MENU_ITEM_ATTR}]`));
  if (isExtensionItem) return false;

  const disabled = options?.skipDisabled
    ? (node instanceof HTMLButtonElement && node.disabled) || node.getAttribute('aria-disabled') === 'true'
    : false;
  if (disabled) return false;

  return matchNativeMenuAction(
    {
      testId: node.getAttribute('data-test-id') || node.getAttribute('data-testid'),
      iconNames: collectNativeMenuItemIconNames(node),
      text: node.textContent,
      isExtensionItem: false,
      disabled: false
    },
    kind
  );
}

export function isNativeKebabElement(
  element: HTMLElement,
  options?: { allowBroadLabelTokens?: boolean }
): boolean {
  const testId = (element.getAttribute('data-test-id') || element.getAttribute('data-testid') || '').trim().toLowerCase();
  if (testId === 'actions-menu-button') return true;

  if (element.getAttribute('aria-haspopup') === 'menu' || element.getAttribute('aria-expanded') === 'true') {
    return true;
  }

  if (collectNativeMenuItemIconNames(element).some((name) => CHAT_KEBAB_ICON_NAMES.has(name.trim().toLowerCase()))) {
    return true;
  }

  const text = (element.textContent || '').trim();
  if (CHAT_KEBAB_DOT_TEXTS.has(text)) return true;

  const label = (element.getAttribute('aria-label') || element.getAttribute('title') || '').trim().toLowerCase();
  if (!label) return false;

  const allowBroad = options?.allowBroadLabelTokens ?? true;
  return CHAT_KEBAB_LABEL_TOKENS.some((token) => {
    if (!allowBroad && (token === 'more' || token === 'menu' || token === 'options')) {
      return false;
    }
    return label.includes(token);
  });
}

export function dispatchMenuEscapeSequence(
  menu: HTMLElement | null,
  shouldDispatchToDocument: (menuEl: HTMLElement) => boolean = (menuEl) => menuEl.isConnected
): void {
  if (!menu) return;
  const escapeInit: KeyboardEventInit = {
    key: 'Escape',
    code: 'Escape',
    keyCode: 27,
    which: 27,
    bubbles: true,
    cancelable: true
  };
  if (menu.isConnected) {
    menu.dispatchEvent(new KeyboardEvent('keydown', escapeInit));
  }
  if (shouldDispatchToDocument(menu)) {
    document.dispatchEvent(new KeyboardEvent('keydown', escapeInit));
  }
}
