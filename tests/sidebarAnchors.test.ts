import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  findChatRowElement,
  findChatsListContainer,
  findChatsSection,
  findSidebarRoot,
  getConversationId,
  getConversationIdFromChatRow,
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
import {
  collectNativeMenuItemIconNames,
  findVerifiedNativeChatLink,
  isNativeKebabElement,
  navigateToNativeConversation,
  queryVerifiedNativeChatLinks
} from '../src/content/dom/chatDom';
import {
  findNativeChatRowById,
  findNativeKebabControl,
  isDeleteConfirmButtonDescriptor,
  matchNativeMenuAction
} from '../src/content/dom/nativeChatActions';
import { findNativeChatLink, prepareProjectRows, updateProjectChatUnreads } from '../src/content/ui/projectsPanel';
import type { RuntimeState } from '../src/shared/types';
import {
  addElement,
  createDomFixture,
  DEFAULT_GEMINI_ORIGIN,
  FixtureHTMLElement as FixtureElement,
  restoreDomGlobals
} from './helpers/domFixture';

const GEMINI_ORIGIN = DEFAULT_GEMINI_ORIGIN;
const PROJECTS_HOST_ID = 'gemini-projects-host';

afterEach(() => {
  restoreDomGlobals();
});

function createDocument(lang: string) {
  return createDomFixture({ lang, url: `${GEMINI_ORIGIN}/app` }).body;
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

test('unified chatDom link queries reject cross-origin, downgraded-scheme, prototype-key, and extension-host links across all callers', () => {
  const body = createDocument('en');
  const sidebar = addElement(body, 'bard-sidenav');
  const list = addElement(sidebar, 'div', { class: 'chat-history' });

  const evilRow = addElement(list, 'div', { 'data-test-id': 'conversation' });
  addElement(evilRow, 'a', { href: 'https://evil.invalid/app/chat-target' }, 'Cross-origin');

  const httpRow = addElement(list, 'div', { 'data-test-id': 'conversation' });
  addElement(httpRow, 'a', { href: 'http://gemini.google.com/app/chat-target' }, 'Insecure HTTP');

  const protoRow = addElement(list, 'div', { 'data-test-id': 'conversation' });
  addElement(protoRow, 'a', { href: '/app/constructor' }, 'Prototype key');

  const extHost = addElement(sidebar, 'div', { id: PROJECTS_HOST_ID });
  addElement(extHost, 'a', { href: '/app/chat-target' }, 'Extension mirror');

  // Before any valid same-origin link exists, every unified query returns empty/null
  assert.deepEqual(queryVerifiedNativeChatLinks(sidebar as unknown as ParentNode), []);
  assert.equal(findVerifiedNativeChatLink('chat-target', [sidebar as unknown as ParentNode]), null);
  assert.equal(findNativeChatRowById('chat-target', list as unknown as HTMLElement), null);
  assert.equal(findNativeChatRowById('constructor', list as unknown as HTMLElement), null);

  // Add valid /u/1/app/chat-target native row
  const validRow = addElement(list, 'div', { 'data-test-id': 'conversation' });
  const validLink = addElement(validRow, 'a', { href: '/u/1/app/chat-target' }, 'Verified chat');
  let nativeClicks = 0;
  validLink.addEventListener('click', () => {
    nativeClicks += 1;
    window.location.href = 'https://gemini.google.com/u/1/app/chat-target';
  });

  assert.deepEqual(queryVerifiedNativeChatLinks(sidebar as unknown as ParentNode), [validLink]);
  assert.equal(findVerifiedNativeChatLink('chat-target', [list as unknown as ParentNode]), validLink);
  assert.equal(findNativeChatRowById('chat-target', list as unknown as HTMLElement), validRow);

  // navigateToNativeConversation clicks verified native sidebar link for SPA routing, and falls back to location.assign when absent
  navigateToNativeConversation('chat-target', '/u/1/app/chat-target');
  assert.equal(nativeClicks, 1);
  assert.equal(window.location.href, 'https://gemini.google.com/u/1/app/chat-target');

  navigateToNativeConversation('chat-unmounted', 'https://evil.invalid/app/chat-unmounted');
  assert.equal(window.location.href, 'https://gemini.google.com/u/1/app/chat-unmounted');

  // Outside /u/<n>/, invalid fallbackHref falls back to /app/<id>
  window.location.href = 'https://gemini.google.com/app/chat-target';
  navigateToNativeConversation('chat-unmounted', '');
  assert.equal(window.location.href, 'https://gemini.google.com/app/chat-unmounted');
});

test('non-chat nav anchors, primary nav labels, and verified title fallback avoid misclassifying Gemini hubs', () => {
  const body = createDocument('en');
  const sidebar = addElement(body, 'bard-sidenav');

  const nonChatPaths = [
    '/library',
    '/u/1/library',
    '/scheduled',
    '/images',
    '/u/0/image',
    '/videos',
    '/mystuff',
    '/my-stuff',
    '/projects',
    '/u/2/project/alpha',
    '/agent',
    '/feature/agent',
    '/u/1/feature/agent',
    '/image',
    '/spark',
    '/students',
    '/settings',
    '/activity'
  ];
  for (const path of nonChatPaths) {
    addElement(sidebar, 'a', { href: path }, 'All');
  }
  addElement(sidebar, 'a', { href: '/my-stuff' }, 'My Stuff');
  addElement(sidebar, 'a', { href: '/projects' }, 'Projects');
  addElement(sidebar, 'a', { href: '/scheduled' }, 'Scheduled');

  const section = addElement(sidebar, 'section');
  const chatsHeading = addElement(section, 'h2', {}, 'All');
  const list = addElement(section, 'div', { class: 'chat-list' });
  const row = addElement(list, 'div', { 'data-test-id': 'conversation' });
  addElement(row, 'a', { href: '/app/real-chat-1' }, 'Real chat');

  const foundSection = findChatsSection(sidebar as unknown as HTMLElement);
  assert.equal(foundSection, chatsHeading);
  assert.equal(findChatsListContainer(foundSection, sidebar as unknown as HTMLElement), list);

  // findConversationIdByTitle must ignore non-/app/ links (e.g. /library?cid=...) and extension mirrors
  addElement(sidebar, 'a', { href: '/library?cid=spoofed-id' }, 'Library Item');
  const extHost = addElement(sidebar, 'div', { id: PROJECTS_HOST_ID });
  addElement(extHost, 'a', { href: '/app/ext-only-id' }, 'Extension Only');

  const libraryRow = addElement(body, 'div', {}, 'Library Item');
  const extRow = addElement(body, 'div', {}, 'Extension Only');
  const realTitleRow = addElement(body, 'div', {}, 'Real chat');
  assert.equal(getConversationIdFromChatRow(libraryRow as unknown as Element), null);
  assert.equal(getConversationIdFromChatRow(extRow as unknown as Element), null);
  assert.equal(getConversationIdFromChatRow(realTitleRow as unknown as Element), 'real-chat-1');
});

test('gem-icon, ligature span, [role="button"] kebabs, and shipped locale action/confirm tokens are supported', () => {
  const body = createDocument('de');

  // gem-icon kebab trigger inside [role="button"]
  const gemRow = addElement(body, 'div', { 'data-test-id': 'conversation' });
  const gemTrigger = addElement(gemRow, 'div', { role: 'button' });
  addElement(gemTrigger, 'gem-icon', { fonticon: 'more_vert' });
  assert.equal(isNativeKebabElement(gemTrigger as unknown as HTMLElement, { allowBroadLabelTokens: false }), true);
  assert.deepEqual(findNativeKebabControl(gemRow as unknown as HTMLElement), {
    triggerHost: gemTrigger,
    clickTarget: gemTrigger
  });

  // ligature span icon with Material/Google Symbols font family
  const ligatureRow = addElement(body, 'div', { 'data-test-id': 'conversation' });
  const ligatureBtn = addElement(ligatureRow, 'button');
  const ligatureSpan = addElement(ligatureBtn, 'span', {}, 'more_horiz');
  ligatureSpan.style.setProperty('font-family', 'Google Symbols');
  assert.equal(isNativeKebabElement(ligatureBtn as unknown as HTMLElement, { allowBroadLabelTokens: false }), true);
  assert.deepEqual(findNativeKebabControl(ligatureRow as unknown as HTMLElement), {
    triggerHost: ligatureBtn,
    clickTarget: ligatureBtn
  });

  // gem-icon inside menu item
  const menuItem = addElement(body, 'button', { role: 'menuitem' });
  addElement(menuItem, 'gem-icon', { 'data-mat-icon-name': 'delete' });
  assert.ok(collectNativeMenuItemIconNames(menuItem as unknown as HTMLElement).includes('delete'));

  // Localized kebab labels (de, fr, es, it, pt_BR, vi)
  for (const label of [
    'Weitere Optionen',
    "Plus d'options",
    'Más opciones',
    'Altre opzioni',
    'Mais opções',
    'Tùy chọn khác'
  ]) {
    const btn = addElement(body, 'button', { 'aria-label': label });
    assert.equal(isNativeKebabElement(btn as unknown as HTMLElement), true, `Expected kebab match for "${label}"`);
  }

  // Localized menu action & delete confirm tokens
  assert.equal(matchNativeMenuAction({ text: 'Unterhaltung teilen' }, 'share'), true);
  assert.equal(matchNativeMenuAction({ text: 'Teilen' }, 'share'), true);
  assert.equal(matchNativeMenuAction({ text: 'Mitteilen' }, 'share'), false);
  assert.equal(matchNativeMenuAction({ text: 'Verteilen' }, 'share'), false);
  assert.equal(matchNativeMenuAction({ text: 'Anheften' }, 'pin'), true);
  assert.equal(matchNativeMenuAction({ text: 'Umbenennen' }, 'rename'), true);
  assert.equal(matchNativeMenuAction({ text: 'Löschen' }, 'delete'), true);
  assert.equal(matchNativeMenuAction({ text: 'Condividi' }, 'share'), true);
  assert.equal(matchNativeMenuAction({ text: 'Fissa' }, 'pin'), true);
  assert.equal(matchNativeMenuAction({ text: 'Rinomina' }, 'rename'), true);
  assert.equal(matchNativeMenuAction({ text: 'Elimina' }, 'delete'), true);
  assert.equal(matchNativeMenuAction({ text: 'Compartilhar' }, 'share'), true);
  assert.equal(matchNativeMenuAction({ text: 'Fixar' }, 'pin'), true);
  assert.equal(matchNativeMenuAction({ text: 'Renomear' }, 'rename'), true);
  assert.equal(matchNativeMenuAction({ text: 'Excluir' }, 'delete'), true);
  assert.equal(matchNativeMenuAction({ text: 'Chia sẻ' }, 'share'), true);
  assert.equal(matchNativeMenuAction({ text: 'Ghim' }, 'pin'), true);
  assert.equal(matchNativeMenuAction({ text: 'Đổi tên' }, 'rename'), true);
  assert.equal(matchNativeMenuAction({ text: 'Xóa' }, 'delete'), true);
  assert.equal(matchNativeMenuAction({ text: 'Épingler' }, 'pin'), true);
  assert.equal(matchNativeMenuAction({ text: 'Fijar' }, 'pin'), true);
  assert.equal(matchNativeMenuAction({ text: 'Cambiar nombre' }, 'rename'), true);
  assert.equal(matchNativeMenuAction({ text: 'Eliminar' }, 'delete'), true);

  for (const confirmText of ['Löschen', 'Supprimer', 'Eliminar', 'Elimina', 'Excluir', 'Xóa']) {
    assert.equal(isDeleteConfirmButtonDescriptor({ text: confirmText }), true, `Expected confirm match for "${confirmText}"`);
  }
  for (const cancelText of ['Abbrechen', 'Annuler', 'Cancelar', 'Annulla', 'Hủy']) {
    assert.equal(isDeleteConfirmButtonDescriptor({ text: cancelText }), false, `Expected cancel reject for "${cancelText}"`);
  }
});

test('findChatsListContainer spans both Pinned and All sections when sidebar splits them into sibling lists', () => {
  const body = createDocument('en');
  const sidebar = addElement(body, 'bard-sidenav');
  const scroller = addElement(sidebar, 'div', { class: 'history-scroller' });

  const pinnedSection = addElement(scroller, 'section', { class: 'pinned-section' });
  const pinnedHeading = addElement(pinnedSection, 'h2', {}, 'Pinned');
  const pinnedList = addElement(pinnedSection, 'div', { class: 'pinned-list' });
  const pinnedRow = addElement(pinnedList, 'div', { 'data-test-id': 'conversation' });
  const pinnedLink = addElement(pinnedRow, 'a', { href: '/app/pinned-chat-1' }, 'Pinned Chat');

  const allSection = addElement(scroller, 'section', { class: 'all-section' });
  addElement(allSection, 'h2', {}, 'All');
  const allList = addElement(allSection, 'div', { class: 'all-list' });
  const chatRow1 = addElement(allList, 'div', { 'data-test-id': 'conversation' });
  const chatLink1 = addElement(chatRow1, 'a', { href: '/app/recent-chat-1' }, 'Recent Chat 1');
  const chatRow2 = addElement(allList, 'div', { 'data-test-id': 'conversation' });
  const chatLink2 = addElement(chatRow2, 'a', { href: '/app/recent-chat-2' }, 'Recent Chat 2');

  const foundSection = findChatsSection(sidebar as unknown as HTMLElement);
  assert.equal(foundSection, pinnedHeading);

  const listContainer = findChatsListContainer(foundSection, sidebar as unknown as HTMLElement);
  assert.equal(listContainer, scroller);
  assert.equal(listContainer?.contains(pinnedLink as unknown as Node), true);
  assert.equal(listContainer?.contains(chatLink1 as unknown as Node), true);
  assert.equal(listContainer?.contains(chatLink2 as unknown as Node), true);
});
