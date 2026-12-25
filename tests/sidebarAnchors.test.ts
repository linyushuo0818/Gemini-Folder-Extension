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
import {
  isNativeChatInProgress,
  isNativeChatNeedsInput,
  isNativeChatUnread,
  isRelevantUnreadMutation,
  mergeMissingProjectUnreadIds,
  reconcileConversationStatus,
  UNREAD_OBSERVED_ATTRIBUTES
} from '../src/content/dom/unread';
import { findNativeNewChatButton, isNativeNewChatButtonElement } from '../src/content/pendingNewChat';
import { findNativeChatLink, prepareProjectRows, updateProjectChatUnreads } from '../src/content/ui/projectsPanel';
import type { RuntimeState } from '../src/shared/types';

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

  get className() {
    return this.getAttribute('class') ?? '';
  }

  set className(value: string) {
    if (value) this.setAttribute('class', value);
    else this.removeAttribute('class');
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

  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }

  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }

  removeAttribute(name: string) {
    delete this.attributes[name];
  }

  remove() {
    if (!this.parentElement) return;
    const index = this.parentElement.children.indexOf(this);
    if (index >= 0) this.parentElement.children.splice(index, 1);
    this.parentElement = null;
  }

  get firstElementChild() {
    return this.children[0] ?? null;
  }

  get firstChild() {
    return this.children[0] ?? null;
  }

  attachShadow() {
    this.shadowRoot = { innerHTML: '' };
    return this.shadowRoot;
  }

  get classList() {
    const getClasses = () => (this.getAttribute('class') || '').split(/\s+/).filter(Boolean);
    const setClasses = (classes: string[]) => {
      if (classes.length) this.setAttribute('class', classes.join(' '));
      else this.removeAttribute('class');
    };
    return {
      contains: (name: string) => getClasses().includes(name),
      add: (name: string) => {
        const classes = getClasses();
        if (!classes.includes(name)) setClasses([...classes, name]);
      },
      remove: (name: string) => {
        setClasses(getClasses().filter((item) => item !== name));
      },
      toggle: (name: string, force?: boolean) => {
        const classes = getClasses();
        const exists = classes.includes(name);
        const shouldHave = force ?? !exists;
        if (shouldHave && !exists) setClasses([...classes, name]);
        else if (!shouldHave && exists) setClasses(classes.filter((item) => item !== name));
        return shouldHave;
      }
    };
  }

  contains(node: FixtureElement): boolean {
    return node === this || this.children.some((child) => child.contains(node));
  }

  matches(selectors: string): boolean {
    return selectors.split(',').some((selector) => {
      const parts = selector.trim().split(/\s+/);
      const compound = parts.pop()!;
      const match = /^([\w*-]+)?(?:#([\w-]+))?((?:\.[\w-]+)*)?(?:\[([\w-]+)(?:(\*)?="([^"]*)")?\])?$/.exec(compound);
      assert.ok(match, `Unsupported fixture selector ${compound}`);
      const [, tag, id, classPart, attribute, attrOp, value] = match;
      if (tag && tag !== '*' && this.tagName.toLowerCase() !== tag) return false;
      if (id && this.id !== id) return false;
      if (classPart) {
        const classes = this.getAttribute('class')?.split(/\s+/) ?? [];
        const required = classPart.slice(1).split('.');
        if (!required.every((name) => classes.includes(name))) return false;
      }
      if (attribute) {
        const actual = this.getAttribute(attribute);
        if (value === undefined ? actual === null : attrOp === '*' ? !actual?.includes(value) : actual !== value) {
          return false;
        }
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

test('unread and in-progress detection handles hidden project rows, ancestor visibility toggles, and ignores hover churn', () => {
  const { rows } = createBaseSidebar('en', 4);
  const [r1, r2, r3, r4] = rows;

  // 归入项目被隐藏的原生行仍可检测原生未读点
  r1.row.setAttribute('data-gp-native-hidden', 'true');
  const badge1 = addElement(r1.link, 'remy-goal-status-badge');
  addElement(badge1, 'span', { class: 'badge-icon unread', 'aria-hidden': 'true' });
  assert.equal(isNativeChatUnread(r1.row as unknown as Element, r1.link as unknown as Element), true);
  assert.equal(isNativeChatInProgress(r1.row as unknown as Element, r1.link as unknown as Element), false);

  // 生成中状态不应误判为未读；已有状态类时仅增删 hovered 不触发重扫，状态类切换才触发
  const badge2 = addElement(r2.link, 'remy-goal-status-badge');
  const spinner = addElement(badge2, 'span', { class: 'badge-icon in-progress hovered' });
  assert.equal(isNativeChatUnread(r2.row as unknown as Element, r2.link as unknown as Element), false);
  assert.equal(isNativeChatInProgress(r2.row as unknown as Element, r2.link as unknown as Element), true);
  assert.equal(isRelevantUnreadMutation({
    type: 'attributes',
    attributeName: 'class',
    target: spinner as unknown as Node,
    oldValue: 'badge-icon in-progress'
  } as unknown as MutationRecord), false);
  spinner.setAttribute('class', 'badge-icon needs-input');
  assert.equal(isRelevantUnreadMutation({
    type: 'attributes',
    attributeName: 'class',
    target: spinner as unknown as Node,
    oldValue: 'badge-icon in-progress'
  } as unknown as MutationRecord), true);
  assert.equal(isNativeChatNeedsInput(r2.row as unknown as Element, r2.link as unknown as Element), true);
  assert.equal(isNativeChatInProgress(r2.row as unknown as Element, r2.link as unknown as Element), false);
  assert.equal(isNativeChatUnread(r2.row as unknown as Element, r2.link as unknown as Element), false);

  // 父容器隐藏状态切换应被 observer 捕获
  const wrapper = addElement(r3.link, 'div', { class: 'badge-wrapper', hidden: '' });
  addElement(wrapper, 'span', { class: 'soft-badge-dot' });
  assert.equal(isNativeChatUnread(r3.row as unknown as Element, r3.link as unknown as Element), false);
  wrapper.removeAttribute('hidden');
  assert.equal(isNativeChatUnread(r3.row as unknown as Element, r3.link as unknown as Element), true);
  assert.equal(isRelevantUnreadMutation({
    type: 'attributes',
    attributeName: 'hidden',
    target: wrapper as unknown as Node,
    oldValue: ''
  } as unknown as MutationRecord), true);

  // Hover 菜单按钮增删与标题文本不应触发未读或重扫
  addElement(r4.link, 'span', { class: 'title-text' }, 'Unread');
  const actionsContainer = addElement(r4.row, 'div', { class: 'conversation-actions-container' });
  const kebab = addElement(actionsContainer, 'button', { 'data-test-id': 'actions-menu-button' });
  assert.equal(isNativeChatUnread(r4.row as unknown as Element, r4.link as unknown as Element), false);
  assert.equal(isRelevantUnreadMutation({
    type: 'childList',
    target: actionsContainer as unknown as Node,
    addedNodes: [kebab] as unknown as NodeList,
    removedNodes: [] as unknown as NodeList
  } as unknown as MutationRecord), false);
});

test('findNativeNewChatButton resolves direct test-id, wrapped buttons, and /u/N/app links without hard reload', () => {
  const { sidebar: baseSidebar, list } = createBaseSidebar('en', 2, 'a');
  const direct = findNativeNewChatButton(baseSidebar as unknown as HTMLElement, list as unknown as HTMLElement, GEMINI_ORIGIN);
  assert.equal(direct?.getAttribute('data-test-id'), 'new-chat-button');
  assert.equal(isNativeNewChatButtonElement(direct as unknown as Element, baseSidebar as unknown as HTMLElement, list as unknown as HTMLElement, GEMINI_ORIGIN), true);

  // 外层 wrapper 包裹内部 button 的场景
  const body = createDocument('en');
  const sidebar = addElement(body, 'bard-sidenav');
  const wrapper = addElement(sidebar, 'div', { 'data-testid': 'new-chat-button' });
  const innerBtn = addElement(wrapper, 'button', {}, 'New chat');
  const resolvedWrapped = findNativeNewChatButton(sidebar as unknown as HTMLElement, null, GEMINI_ORIGIN);
  assert.equal(resolvedWrapped, innerBtn as unknown as HTMLElement);
  assert.equal(isNativeNewChatButtonElement(innerBtn as unknown as Element, sidebar as unknown as HTMLElement, null, GEMINI_ORIGIN), true);
  assert.equal(isNativeNewChatButtonElement(body as unknown as Element, sidebar as unknown as HTMLElement, null, GEMINI_ORIGIN), false);

  // 无 test-id 时回退到侧栏内 /u/2/app 链接
  const body2 = createDocument('en');
  const sidebar2 = addElement(body2, 'bard-sidenav');
  const nav2 = addElement(sidebar2, 'nav');
  const fallbackLink = addElement(nav2, 'a', { href: '/u/2/app' }, 'New chat');
  const resolvedFallback = findNativeNewChatButton(sidebar2 as unknown as HTMLElement, null, GEMINI_ORIGIN);
  assert.equal(resolvedFallback, fallbackLink as unknown as HTMLElement);

  // 新版 Base UI 将 bard-sidenav 嵌套在 main 内时仍能定位侧栏内的 new-chat-button
  const body3 = createDocument('en');
  const main3 = addElement(body3, 'main');
  const sidebar3 = addElement(main3, 'bard-sidenav');
  const baseUiNewChat = addElement(sidebar3, 'a', { 'data-test-id': 'new-chat-button', href: '/app' }, 'New chat');
  assert.equal(
    findNativeNewChatButton(sidebar3 as unknown as HTMLElement, null, GEMINI_ORIGIN),
    baseUiNewChat as unknown as HTMLElement
  );
});

test('Korean Base UI does not mistake a chat title containing English keywords for the Chats section header', () => {
  const { sidebar, list, rows } = createBaseSidebar('ko', 3);
  addElement(rows[0].link, 'span', {}, 'All my recent notes');
  addElement(rows[1].link, 'span', {}, 'Recent chats summary');

  const section = findChatsSection(sidebar as unknown as HTMLElement);
  assert.ok(section);
  assert.equal(findChatsListContainer(section, sidebar as unknown as HTMLElement), list as unknown as HTMLElement);
});

test('findChatsListContainer stays inside sidebarRoot and findSidebarRoot recognizes data-testid new-chat wrappers', () => {
  const body = createDocument('en');
  const main = addElement(body, 'main');
  const sidebar = addElement(main, 'bard-sidenav');
  addElement(sidebar, 'div', { 'data-testid': 'new-chat-button' });
  const section = addElement(sidebar, 'section');
  const heading = addElement(section, 'h2', {}, 'All');
  addElement(main, 'a', { href: '/app/body-link' }, 'Body conversation');

  assert.equal(findSidebarRoot(), sidebar);
  assert.equal(findChatsListContainer(heading as unknown as HTMLElement, sidebar as unknown as HTMLElement), null);
  assert.equal(findChatsListContainer(heading as unknown as HTMLElement), null);
  assert.equal(findChatsListContainer(heading as unknown as HTMLElement, null), null);
});

test('findChatsSection skips conversation menu buttons and Gem/Notebook links matching section labels', () => {
  const body = createDocument('ko');
  const sidebar = addElement(body, 'bard-sidenav');
  const gemRow = addElement(sidebar, 'div');
  addElement(gemRow, 'a', { href: '/gem/recent-chats' }, 'Recent Chats');
  const notebookLink = addElement(sidebar, 'a', { href: '/notebook/all-notes' }, 'All');
  addElement(notebookLink, 'span', {}, ' my notes');
  const list = addElement(sidebar, 'div', { class: 'chat-list' });
  const row = addElement(list, 'div', { 'data-test-id': 'conversation' });
  addElement(row, 'button', { 'aria-label': 'More options for All my notes' }, '⋮');
  addElement(row, 'a', { href: '/app/chat-real' }, 'Real chat');

  const section = findChatsSection(sidebar as unknown as HTMLElement);
  assert.ok(section);
  assert.notEqual(section, gemRow as unknown as HTMLElement);
  assert.notEqual(section, notebookLink as unknown as HTMLElement);
  assert.equal(findChatsListContainer(section, sidebar as unknown as HTMLElement), list as unknown as HTMLElement);
});

test('resolveTestIdControl skips disabled inner buttons and aria-disabled wrappers', () => {
  const body = createDocument('en');
  const sidebar = addElement(body, 'bard-sidenav');
  const disabledInnerWrapper = addElement(sidebar, 'div', { 'data-testid': 'new-chat-button' });
  addElement(disabledInnerWrapper, 'button', { disabled: '' }, 'Disabled inner');
  const disabledOuterWrapper = addElement(sidebar, 'div', {
    'data-testid': 'new-chat-button',
    'aria-disabled': 'true'
  });
  addElement(disabledOuterWrapper, 'button', {}, 'Inside disabled outer');
  const usableBtn = addElement(sidebar, 'button', { 'data-test-id': 'new-chat-button' }, 'New chat');

  assert.equal(
    findNativeNewChatButton(sidebar as unknown as HTMLElement, null, GEMINI_ORIGIN),
    usableBtn as unknown as HTMLElement
  );
});

test('reconcileConversationStatus handles needs-input, duplicate-row aggregation, virtualized project retention, and href mutations', () => {
  const inProgress = new Set<string>();
  const latched = new Set<string>();

  // 任一重复行仍在生成中时保持生成中状态，不提前锁存未读
  assert.deepEqual(
    reconcileConversationStatus('c1', { inProgress: true, needsInput: false, nativeUnread: false }, 'active', inProgress, latched),
    { isUnread: false, transitionedToUnread: false }
  );
  assert.equal(inProgress.has('c1'), true);

  // in-progress -> needs-input 直接清理生成态且不锁存未读
  assert.deepEqual(
    reconcileConversationStatus('c1', { inProgress: false, needsInput: true, nativeUnread: false }, 'active', inProgress, latched),
    { isUnread: false, transitionedToUnread: false }
  );
  assert.equal(inProgress.has('c1'), false);
  assert.equal(latched.has('c1'), false);

  // 正常完成生成锁存未读，并在项目对话被虚拟列表卸载时保留
  reconcileConversationStatus('proj-chat', { inProgress: true, needsInput: false, nativeUnread: false }, 'active', inProgress, latched);
  assert.deepEqual(
    reconcileConversationStatus('proj-chat', { inProgress: false, needsInput: false, nativeUnread: false }, 'active', inProgress, latched),
    { isUnread: true, transitionedToUnread: true }
  );
  latched.add('unassigned-chat');
  const chatIndex = new Map([['proj-chat', { projectId: 'p1' }], ['unassigned-chat', { projectId: null }]]);
  const merged = mergeMissingProjectUnreadIds(new Set(), latched, inProgress, chatIndex, 'active');
  assert.deepEqual(Array.from(merged), ['proj-chat']);

  // 虚拟列表原地修改 href 属性可被 observer 捕获
  assert.equal(UNREAD_OBSERVED_ATTRIBUTES.includes('href'), true);
  const body = createDocument('en');
  const anchor = addElement(body, 'a', { href: '/app/c2' });
  const div = addElement(body, 'div');
  assert.equal(isRelevantUnreadMutation({
    type: 'attributes',
    attributeName: 'href',
    target: anchor as unknown as Node,
    oldValue: '/app/c1'
  } as unknown as MutationRecord), true);
  assert.equal(isRelevantUnreadMutation({
    type: 'attributes',
    attributeName: 'href',
    target: div as unknown as Node,
    oldValue: '/app/c1'
  } as unknown as MutationRecord), false);
});

test('updateProjectChatUnreads updates unread UI in place without replacing existing chat menu buttons', () => {
  const body = createDocument('en');
  const projectEl = addElement(body, 'div', { class: 'gp-project', 'data-gp-project-id': 'p1' });
  const chatsEl = addElement(projectEl, 'div', { class: 'gp-project-chats' });

  const makeChatDom = (id: string, title: string) => {
    const row = addElement(chatsEl, 'div', { class: 'gp-chat-row', 'data-gp-chat-id': id });
    const link = addElement(row, 'a', { class: 'gp-chat-link', href: `/app/${id}` }, title);
    const trailing = addElement(row, 'span', { class: 'gp-chat-trailing' });
    const kebab = addElement(trailing, 'button', { class: 'gp-chat-kebab', 'data-gp-action': 'chat-menu' });
    return { row, link, trailing, kebab };
  };
  const chatA = makeChatDom('cA', 'Chat A');
  const chatB = makeChatDom('cB', 'Chat B');

  const state: RuntimeState = {
    projects: [{ id: 'p1', name: 'P1', icon: 'default', iconStyle: 'duotone', isPinned: false, createdAt: 1, updatedAt: 1, sortIndex: 0 }],
    chatIndex: new Map([
      ['cA', { conversationId: 'cA', title: 'Chat A', projectId: 'p1', updatedAt: 20 }],
      ['cB', { conversationId: 'cB', title: 'Chat B', projectId: 'p1', updatedAt: 10 }]
    ]),
    expandedProjectIds: new Set(['p1']),
    nativeConversationIds: new Set(['cA', 'cB']),
    unreadConversationIds: new Set(),
    activeConversationId: null,
    ui: { createModalOpen: false, contextMenuOpen: false, pendingMoveConversationId: null },
    uiPrefs: { projectsCollapsed: false }
  };
  const [beforeRow] = prepareProjectRows(state);

  state.unreadConversationIds.add('cB');
  const [afterRow] = prepareProjectRows(state);
  assert.equal(beforeRow.chatKey, afterRow.chatKey);
  assert.notEqual(beforeRow.unreadKey, afterRow.unreadKey);
  assert.equal(afterRow.hasUnread, true);

  updateProjectChatUnreads(projectEl as unknown as HTMLElement, afterRow);
  assert.equal(chatB.row.classList.contains('unread'), true);
  assert.equal(chatB.row.getAttribute('data-gp-unread'), 'true');
  assert.equal(chatB.link.getAttribute('aria-label'), 'Chat B (Unread)');
  assert.ok(chatB.trailing.querySelector('.gp-chat-unread'));
  assert.equal(chatA.kebab.parentElement, chatA.trailing);
  assert.equal(chatB.kebab.parentElement, chatB.trailing);

  // 清除未读后原位移除圆点与 aria-label
  state.unreadConversationIds.delete('cB');
  const [clearedRow] = prepareProjectRows(state);
  updateProjectChatUnreads(projectEl as unknown as HTMLElement, clearedRow);
  assert.equal(chatB.row.classList.contains('unread'), false);
  assert.equal(chatB.row.getAttribute('data-gp-unread'), null);
  assert.equal(chatB.link.getAttribute('aria-label'), null);
  assert.equal(chatB.trailing.querySelector('.gp-chat-unread'), null);
});

test('findNativeChatLink enforces same-origin Gemini URLs without credentials', () => {
  const body = createDocument('en');
  const sidebar = addElement(body, 'bard-sidenav');
  addElement(sidebar, 'a', { href: 'https://evil.example/app/chat-1' }, 'Evil');
  addElement(sidebar, 'a', { href: 'https://user:pass@gemini.google.com/app/chat-1' }, 'Creds');
  const valid = addElement(sidebar, 'a', { href: 'https://gemini.google.com/app/chat-1' }, 'Valid');

  assert.equal(findNativeChatLink('chat-1'), valid as unknown as HTMLAnchorElement);
});
