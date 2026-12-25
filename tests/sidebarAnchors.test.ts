import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  findChatRowElement,
  findChatsListContainer,
  findChatsSection,
  findSidebarRoot,
  getConversationId,
  injectProjectsSection
} from '../src/content/dom/anchors';
import { findMenuListContainer, isGeminiChatMenu } from '../src/content/dom/menus';
import { isNativeChatUnread, isRelevantUnreadMutation } from '../src/content/dom/unread';

const GEMINI_ORIGIN = 'https://gemini.google.com';
const PROJECTS_HOST_ID = 'gemini-projects-host';

class FixtureElement {
  readonly tagName: string;
  readonly children: FixtureElement[] = [];
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  parentElement: FixtureElement | null = null;
  shadowRoot: { innerHTML: string } | null = null;

  constructor(
    tagName: string,
    private readonly attributes: Record<string, string> = {},
    private readonly text = ''
  ) {
    this.tagName = tagName.toUpperCase();
    for (const [name, value] of Object.entries(attributes)) {
      if (name.startsWith('data-')) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
        this.dataset[key] = value;
      }
    }
  }

  get id() {
    return this.getAttribute('id') ?? '';
  }

  set id(value: string) {
    this.attributes.id = value;
  }

  get lang() {
    return this.getAttribute('lang') ?? '';
  }

  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join('');
  }

  get previousElementSibling() {
    const siblings = this.parentElement?.children;
    return siblings?.[siblings.indexOf(this) - 1] ?? null;
  }

  get nextElementSibling() {
    const siblings = this.parentElement?.children;
    return siblings?.[siblings.indexOf(this) + 1] ?? null;
  }

  get classList() {
    return { contains: (name: string) => this.matches(`.${name}`) };
  }

  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }

  attachShadow() {
    this.shadowRoot = { innerHTML: '' };
    return this.shadowRoot;
  }

  contains(node: FixtureElement): boolean {
    return node === this || this.children.some((child) => child.contains(node));
  }

  matches(selectors: string): boolean {
    return selectors.split(',').some((selector) => {
      const parts = selector.trim().split(/\s+/);
      const compound = parts.pop()!;
      const match = /^([\w*-]+)?(?:#([\w-]+))?((?:\.[\w-]+)*)?(?:\[([\w-]+)(?:="([^"]*)")?\])?$/.exec(compound);
      assert.ok(match, `Unsupported fixture selector ${compound}`);
      const [, tag, id, classPart, attribute, value] = match;
      if (tag && tag !== '*' && this.tagName.toLowerCase() !== tag) return false;
      if (id && this.id !== id) return false;
      if (classPart) {
        const classes = this.getAttribute('class')?.split(/\s+/) ?? [];
        const required = classPart.slice(1).split('.');
        if (!required.every((name) => classes.includes(name))) return false;
      }
      if (attribute && (value === undefined ? this.getAttribute(attribute) === null : this.getAttribute(attribute) !== value)) {
        return false;
      }
      return parts.length === 0 || Boolean(this.parentElement?.closest(parts.join(' ')));
    });
  }

  closest(selector: string): FixtureElement | null {
    return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null;
  }

  querySelector(selector: string) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): FixtureElement[] {
    const matches: FixtureElement[] = [];
    for (const child of this.children) {
      if (child.matches(selector)) matches.push(child);
      matches.push(...child.querySelectorAll(selector));
    }
    return matches;
  }

  appendChild(child: FixtureElement) {
    return this.insertBefore(child, null);
  }

  insertBefore(child: FixtureElement, reference: FixtureElement | null) {
    assert.ok(!reference || reference.parentElement === this);
    if (child === reference) return child;
    const previousParent = child.parentElement;
    if (previousParent) previousParent.children.splice(previousParent.children.indexOf(child), 1);
    const index = reference ? this.children.indexOf(reference) : this.children.length;
    this.children.splice(index, 0, child);
    child.parentElement = this;
    return child;
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, bottom: 32, width: 240, height: 32 };
  }
}

class FixtureAnchor extends FixtureElement {
  constructor(attributes: Record<string, string>, text: string) {
    super('a', attributes, text);
  }

  get href() {
    const href = this.getAttribute('href');
    return href === null ? '' : new URL(href, GEMINI_ORIGIN).href;
  }
}

function addElement(parent: FixtureElement, tag: string, attributes: Record<string, string> = {}, text = '') {
  const element = tag === 'a' ? new FixtureAnchor(attributes, text) : new FixtureElement(tag, attributes, text);
  return parent.appendChild(element);
}

const originalGlobals = new Map<string, PropertyDescriptor | undefined>();

afterEach(() => {
  for (const [name, descriptor] of originalGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  originalGlobals.clear();
});

function createDocument(lang: string) {
  const documentElement = new FixtureElement('html', { lang });
  const body = addElement(documentElement, 'body');
  const globals = {
    document: {
      documentElement,
      body,
      createElement: (tag: string) => new FixtureElement(tag),
      getElementById: (id: string) => documentElement.querySelector(`#${id}`),
      querySelectorAll: (selector: string) => documentElement.querySelectorAll(selector)
    },
    window: {
      location: { origin: GEMINI_ORIGIN },
      innerHeight: 900,
      getComputedStyle: (element: FixtureElement) => element.style
    },
    navigator: { language: lang, languages: [lang] },
    HTMLElement: FixtureElement,
    HTMLAnchorElement: FixtureAnchor,
    Element: FixtureElement
  };
  for (const [name, value] of Object.entries(globals)) {
    originalGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  return body;
}

const baseUiLabels = {
  ko: { navigation: '탐색', heading: '전체', history: '최근 채팅', newChat: '새 채팅' },
  en: { navigation: 'Navigation', heading: 'All', history: 'Recent chats', newChat: 'New chat' },
  zh: { navigation: '导航', heading: '全部', history: '最近聊天', newChat: '新对话' }
};

function createBaseSidebar(lang: keyof typeof baseUiLabels, chatCount: number, newChatTag = 'a') {
  const labels = baseUiLabels[lang];
  const sideNav = addElement(createDocument(lang), 'div', { 'data-test-id': 'side-nav' });
  const sidebar = addElement(sideNav, 'nav', { 'aria-label': labels.navigation });
  const newChatAttributes: Record<string, string> = { 'data-test-id': 'new-chat-button' };
  if (newChatTag === 'a') newChatAttributes.href = '/app';
  addElement(sidebar, newChatTag, newChatAttributes, labels.newChat);
  const section = addElement(sidebar, 'section');
  const heading = addElement(section, 'h2', {}, labels.heading);
  const list = addElement(section, 'nav', { 'aria-label': labels.history });
  const rows = Array.from({ length: chatCount }, (_, index) => {
    const id = `chat-${index + 1}`;
    const row = addElement(list, 'div', { 'data-test-id': 'conversation' });
    const link = addElement(row, 'a', { href: `/app/${id}` }, `Conversation ${index + 1}`);
    return { id, row, link };
  });
  return { sidebar, section, heading, list, rows };
}

function createChatMenu(lang: string) {
  const menu = addElement(createDocument(lang), 'div', { role: 'menu' });
  return { root: menu as unknown as HTMLElement, menu };
}

function assertChatRows(chatsList: HTMLElement, rows: ReturnType<typeof createBaseSidebar>['rows']) {
  for (const { row, link } of rows) {
    assert.ok(chatsList.contains(row as unknown as HTMLElement));
    assert.equal(findChatRowElement(link as unknown as HTMLElement, chatsList), row);
  }
  assert.deepEqual(
    Array.from(chatsList.querySelectorAll<HTMLAnchorElement>('a[href]'), (link) => getConversationId(link)),
    rows.map(({ id }) => id)
  );
}

test('Korean Base UI resolves the full chat list and inserts Projects before the chat section', () => {
  const { sidebar, section, list, rows } = createBaseSidebar('ko', 3);
  const root = findSidebarRoot();
  assert.equal(root, sidebar);
  assert.ok(root);
  const chatsSection = findChatsSection(root);
  assert.equal(chatsSection, list);
  const chatsList = findChatsListContainer(chatsSection);
  assert.equal(chatsList, list);
  assert.ok(chatsList);
  assertChatRows(chatsList, rows);

  const { host } = injectProjectsSection(root, chatsSection);
  assert.equal(host.id, PROJECTS_HOST_ID);
  assert.equal(host.parentElement, sidebar);
  assert.equal(host.nextElementSibling, section);
  assert.equal(section.previousElementSibling, host);
});

test('Korean Base UI returns the list around a single conversation row', () => {
  const { list, rows } = createBaseSidebar('ko', 1);
  const root = findSidebarRoot();
  assert.ok(root);
  const chatsSection = findChatsSection(root);
  assert.equal(chatsSection, list);
  const chatsList = findChatsListContainer(chatsSection);
  assert.equal(chatsList, list);
  assert.ok(chatsList);
  assertChatRows(chatsList, rows);
});

test('Korean Base UI returns the list when one row contains multiple conversation anchors', () => {
  const { list, rows } = createBaseSidebar('ko', 1);
  addElement(rows[0].row, 'a', { href: '/app/chat-1' }, 'Open conversation');
  const root = findSidebarRoot();
  assert.ok(root);
  const chatsSection = findChatsSection(root);
  assert.equal(chatsSection, list);
  assert.equal(findChatsListContainer(chatsSection), list);
});

for (const tag of ['a', 'button']) {
  test(`Korean Base UI locates an empty sidebar by its new-chat ${tag}`, () => {
    const { sidebar, section } = createBaseSidebar('ko', 0, tag);
    const root = findSidebarRoot();
    assert.equal(root, sidebar);
    assert.ok(root);
    const chatsSection = findChatsSection(root);
    assert.equal(chatsSection, null);
    assert.equal(findChatsListContainer(chatsSection), null);
    const { host } = injectProjectsSection(root, chatsSection);
    assert.equal(host.parentElement, sidebar);
    assert.equal(host.previousElementSibling, section);
  });
}

test('Projects light-DOM links do not contribute to native chat anchors', () => {
  const { sidebar, section, heading, list } = createBaseSidebar('ko', 3);
  const projects = addElement(sidebar, 'div', { id: PROJECTS_HOST_ID });
  sidebar.insertBefore(projects, section);
  addElement(projects, 'a', { href: '/app/project-chat' }, 'Assigned conversation');
  const root = findSidebarRoot();
  assert.ok(root);
  const chatsSection = findChatsSection(root);
  assert.equal(chatsSection, list);
  assert.equal(findChatsListContainer(chatsSection), list);

  section.insertBefore(projects, list);
  assert.equal(findChatsListContainer(heading as unknown as HTMLElement), list);
});

test('Korean Base UI resolves native rows with third-party bulk-delete controls', () => {
  const { section, list, rows } = createBaseSidebar('ko', 3);
  const toolbar = new FixtureElement('div', { role: 'toolbar' });
  section.insertBefore(toolbar, list);
  addElement(toolbar, 'button', {}, '선택 항목 삭제');
  const checkboxes = rows.map(({ row }) => {
    const checkbox = new FixtureElement('input', { type: 'checkbox' });
    row.insertBefore(checkbox, row.children[0]);
    addElement(row, 'button', {}, '삭제');
    return checkbox;
  });

  const root = findSidebarRoot();
  assert.ok(root);
  const chatsList = findChatsListContainer(findChatsSection(root));
  assert.equal(chatsList, list);
  assert.ok(chatsList);
  assertChatRows(chatsList, rows);
  for (const [index, checkbox] of checkboxes.entries()) {
    assert.equal(findChatRowElement(checkbox as unknown as HTMLElement, chatsList), rows[index].row);
  }
});

for (const lang of ['en', 'zh'] as const) {
  test(`Base UI resolves the ${baseUiLabels[lang].heading} heading and chat list`, () => {
    const { sidebar, heading, list, rows } = createBaseSidebar(lang, 3);
    const root = findSidebarRoot();
    assert.equal(root, sidebar);
    assert.ok(root);
    const chatsSection = findChatsSection(root);
    assert.equal(chatsSection, heading);
    const chatsList = findChatsListContainer(chatsSection);
    assert.equal(chatsList, list);
    assert.ok(chatsList);
    assertChatRows(chatsList, rows);
  });
}

test('Legacy Angular resolves .chat-history and inserts Projects in the scroller', () => {
  const sidebar = addElement(createDocument('ko'), 'bard-sidenav');
  const scroller = addElement(sidebar, 'infinite-scroller');
  const history = addElement(scroller, 'div', { class: 'chat-history' });
  const row = addElement(history, 'gem-nav-list-item');
  const link = addElement(row, 'a', { href: '/app/legacy-chat' }, 'Legacy conversation');
  addElement(scroller, 'div', { class: 'bottom-gradient-container' });

  const root = findSidebarRoot();
  assert.equal(root, sidebar);
  assert.ok(root);
  const chatsSection = findChatsSection(root);
  assert.equal(chatsSection, history);
  const chatsList = findChatsListContainer(chatsSection);
  assert.equal(chatsList, history);
  assert.equal(findChatRowElement(link as unknown as HTMLElement, chatsList), row);
  const { host } = injectProjectsSection(root, chatsSection);
  assert.equal(host.parentElement, scroller);
  assert.equal(host.nextElementSibling, history);
});

const baseUiChatMenus = [
  { lang: 'ko', labels: ['공유', '고정', '이름 변경', '삭제'], deleteIcon: 'delete', deleteTestId: true },
  { lang: 'de', labels: ['Teilen', 'Anheften', 'Umbenennen', 'Löschen'], deleteIcon: 'delete_outline', deleteTestId: true },
  { lang: 'fr', labels: ['Partager', 'Épingler', 'Renommer', 'Supprimer'], deleteIcon: 'delete_outline', deleteTestId: false }
];

for (const { lang, labels, deleteIcon, deleteTestId } of baseUiChatMenus) {
  test(`Base UI identifies the ${lang} chat menu and locates its delete item`, () => {
    const { root, menu } = createChatMenu(lang);
    const list = addElement(menu, 'div');
    const [shareLabel, pinLabel, renameLabel, deleteLabel] = labels;
    const share = addElement(list, 'div', { role: 'menuitem' }, shareLabel);
    addElement(share, 'span', { 'aria-hidden': 'true' }, 'share_2');
    const pin = addElement(list, 'div', { role: 'menuitem' }, pinLabel);
    addElement(pin, 'span', { 'aria-hidden': 'true' }, 'keep');
    const rename = addElement(list, 'div', { role: 'menuitem' }, renameLabel);
    addElement(rename, 'mat-icon', {}, 'edit');
    const deleteAttributes: Record<string, string> = { role: 'menuitem' };
    if (deleteTestId) deleteAttributes['data-test-id'] = 'delete-button';
    const deleteItem = addElement(list, 'div', deleteAttributes, deleteLabel);
    addElement(deleteItem, 'mat-icon', {}, deleteIcon);

    assert.equal(isGeminiChatMenu(root), true);
    const result = findMenuListContainer(root);
    assert.equal(result.container, list);
    assert.equal(result.deleteItem, deleteItem);
  });
}

test('Base UI uses exact action IDs and leaf icons with Arabic labels', () => {
  const { root, menu } = createChatMenu('ar');
  addElement(menu, 'button', { 'data-test-id': ' SHARE-BUTTON ' }, 'مشاركة');
  const rename = addElement(menu, 'button', {}, 'إعادة التسمية');
  const wrapper = addElement(rename, 'span', { 'aria-hidden': 'true' });
  addElement(wrapper, 'span', {}, 'edit');
  assert.equal(isGeminiChatMenu(root), false);

  addElement(rename, 'span', { 'aria-hidden': 'true' }, ' EDIT ');
  assert.equal(isGeminiChatMenu(root), true);
});

test('Legacy chat menus support localized labels on div items without a menuitem role', () => {
  const { root, menu } = createChatMenu('ja');
  addElement(menu, 'div', {}, '名前を変更');
  const deleteItem = addElement(menu, 'div', {}, '削除');
  assert.equal(isGeminiChatMenu(root), true);
  assert.equal(findMenuListContainer(root).deleteItem, deleteItem);
});

test('A single native action and unrelated menu items cannot qualify as a chat menu', () => {
  const { root, menu } = createChatMenu('en');
  addElement(menu, 'button', {}, 'Pin');
  assert.equal(isGeminiChatMenu(root), false);

  addElement(menu, 'button', {}, 'Settings');
  addElement(menu, 'button', {}, 'Credit');
  const billing = addElement(menu, 'button', { 'data-test-id': 'rename-button-settings' }, 'Billing');
  addElement(billing, 'mat-icon', {}, 'credit');
  assert.equal(isGeminiChatMenu(root), false);
});

test('Injected menu items and their descendants do not count as native chat actions', () => {
  const { root, menu } = createChatMenu('es');
  addElement(menu, 'button', { 'data-test-id': 'share-button' }, 'Compartir');
  const injected = addElement(menu, 'div', {
    role: 'menuitem',
    'data-gp-item': 'move-to-project',
    'data-test-id': 'delete-button'
  });
  addElement(injected, 'button', { 'data-test-id': 'delete-button' }, 'Delete');
  assert.equal(isGeminiChatMenu(root), false);
  assert.equal(findMenuListContainer(root).deleteItem, undefined);

  const deleteItem = addElement(menu, 'button', { 'data-test-id': 'delete-button' }, 'Eliminar');
  assert.equal(isGeminiChatMenu(root), true);
  assert.equal(findMenuListContainer(root).deleteItem, deleteItem);
});

test('isNativeChatUnread detects Gemini unread badges on hidden project rows while ignoring in-progress, hidden, or title text', () => {
  const { rows } = createBaseSidebar('en', 5);

  // 1. Modern <remy-goal-status-badge> unread dot (hidden native row)
  const [r1, r2, r3, r4, r5] = rows;
  r1.row.attributes['data-gp-native-hidden'] = 'true';
  const badgeHost1 = addElement(r1.link, 'remy-goal-status-badge');
  addElement(badgeHost1, 'span', { 'aria-hidden': 'true', class: 'badge-icon unread' });
  assert.equal(isNativeChatUnread(r1.row as unknown as Element, r1.link as unknown as Element), true);

  // 2. Modern <remy-goal-status-badge> still generating (in-progress, NOT unread)
  const badgeHost2 = addElement(r2.link, 'remy-goal-status-badge');
  addElement(badgeHost2, 'gem-icon', { 'aria-hidden': 'true', class: 'badge-icon in-progress spinning' });
  assert.equal(isNativeChatUnread(r2.row as unknown as Element, r2.link as unknown as Element), false);

  // 3. Soft badge dot & legacy xap-count-badge
  addElement(r3.link, 'span', { class: 'soft-badge-dot', 'aria-hidden': 'true' });
  assert.equal(isNativeChatUnread(r3.row as unknown as Element, r3.link as unknown as Element), true);
  addElement(r4.link, 'xap-count-badge', {
    'data-test-id': 'unread-icon',
    class: 'xap-count-badge-dot conversation-unread-status'
  });
  assert.equal(isNativeChatUnread(r4.row as unknown as Element, r4.link as unknown as Element), true);

  // 4. Negative guards: mat-badge-hidden inside actions button, hidden attribute, or "Unread" title text
  const actionsBtn = addElement(r5.row, 'div', { 'data-test-id': 'actions-menu-button' });
  addElement(actionsBtn, 'button', { class: 'mat-badge-hidden', 'data-test-id': 'unread-icon' });
  const hiddenBadge = addElement(r5.link, 'span', { class: 'soft-badge-dot', hidden: '' });
  addElement(r5.link, 'span', {}, 'Unread');
  assert.equal(isNativeChatUnread(r5.row as unknown as Element, r5.link as unknown as Element), false);

  // Removing hidden attribute flips to unread; [data-unread="true"] on row also counts
  delete (hiddenBadge as unknown as { attributes: Record<string, string> }).attributes.hidden;
  assert.equal(isNativeChatUnread(r5.row as unknown as Element, r5.link as unknown as Element), true);
});

test('isRelevantUnreadMutation reacts to unread badge changes and ignores native hover/ripple attribute churn', () => {
  const { rows } = createBaseSidebar('en', 2);
  const badgeHost = addElement(rows[0].link, 'remy-goal-status-badge');
  const unreadDot = addElement(badgeHost, 'span', { class: 'badge-icon unread' });

  assert.equal(isRelevantUnreadMutation({
    type: 'childList',
    target: badgeHost as unknown as Node,
    addedNodes: [unreadDot] as unknown as NodeList,
    removedNodes: [] as unknown as NodeList
  } as unknown as MutationRecord), true);

  assert.equal(isRelevantUnreadMutation({
    type: 'attributes',
    attributeName: 'class',
    target: unreadDot as unknown as Node,
    oldValue: 'badge-icon'
  } as unknown as MutationRecord), true);

  // Hovering a native chat toggles .visible / .is-active — must not trigger rescan
  const hoverNode = addElement(rows[1].row, 'div', { class: 'hovered-trailing-content visible' });
  assert.equal(isRelevantUnreadMutation({
    type: 'attributes',
    attributeName: 'class',
    target: hoverNode as unknown as Node,
    oldValue: 'hovered-trailing-content'
  } as unknown as MutationRecord), false);
});
