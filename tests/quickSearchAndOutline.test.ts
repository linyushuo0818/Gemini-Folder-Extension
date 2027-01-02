import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildQuickSearchEntries,
  createQuickSearchPalette
} from '../src/content/ui/quickSearchPalette';
import { createConversationOutline } from '../src/content/ui/conversationOutline';
import {
  disposeGeminiResponseFolding,
  getConversationOutline,
  initGeminiResponseFolding,
  setAllResponsesFolded,
  setResponseFoldingAccountContext
} from '../src/content/gemini/responseFolding';
import type { Project, RuntimeState } from '../src/shared/types';
import {
  addElement,
  createDomFixture,
  FixtureButtonElement,
  FixtureElement,
  FixtureEvent,
  FixtureInputElement,
  FixtureKeyboardEvent,
  restoreDomGlobals
} from './helpers/domFixture';

const cleanups: (() => void)[] = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  restoreDomGlobals();
});

function makeProject(id: string, name: string, isPinned = false): Project {
  return {
    id,
    name,
    icon: 'default',
    iconStyle: 'duotone',
    isPinned,
    createdAt: 1000,
    updatedAt: 1000,
    sortIndex: 0
  };
}

function makeState(): RuntimeState {
  const p1 = makeProject('p1', 'Research', true);
  const p2 = makeProject('p2', 'Engineering', false);
  return {
    projects: [p1, p2],
    chatIndex: new Map([
      ['c1', { conversationId: 'c1', title: 'WebGL2 Refraction Notes', projectId: 'p2', updatedAt: 3000, lastUrl: '/app/c1' }],
      ['c2', { conversationId: 'c2', title: 'Literature Review Plan', projectId: 'p1', updatedAt: 2000, lastUrl: '/app/c2' }],
      ['c3', { conversationId: 'c3', title: 'Unassigned Chat', projectId: null, updatedAt: 4000, lastUrl: '/app/c3' }]
    ]),
    expandedProjectIds: new Set(),
    nativeConversationIds: new Set(['c1', 'c2', 'c3']),
    unreadConversationIds: new Set(),
    activeConversationId: 'c1',
    uiPrefs: { projectsCollapsed: false, iconMotionEnabled: true }
  };
}

test('buildQuickSearchEntries ranks matching projects and project chats without leaking unassigned chats', () => {
  const state = makeState();

  const defaultEntries = buildQuickSearchEntries(state, '');
  assert.equal(defaultEntries.filter((e) => e.kind === 'project').length, 2);
  assert.equal(defaultEntries.filter((e) => e.kind === 'chat').length, 2);
  assert.equal(defaultEntries.some((e) => e.kind === 'chat' && e.chat.conversationId === 'c3'), false);

  const webglEntries = buildQuickSearchEntries(state, 'webgl');
  assert.equal(webglEntries.length, 1);
  assert.equal(webglEntries[0].kind, 'chat');
  assert.equal(webglEntries[0].kind === 'chat' && webglEntries[0].chat.conversationId, 'c1');
});

test('QuickSearchPalette opens on Alt+K (leaving Cmd/Ctrl+K to Gemini), filters projects/chats, and invokes callbacks', () => {
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  const state = makeState();
  const openedChats: string[] = [];
  const newChatProjects: string[] = [];
  const selectedProjects: string[] = [];
  let accountConfirmed = true;

  const palette = createQuickSearchPalette(dom.document as unknown as Document, dom.window as unknown as Window, {
    getState: () => state,
    isAccountConfirmed: () => accountConfirmed,
    onSelectProject: (id) => selectedProjects.push(id),
    onNewChatInProject: (id) => newChatProjects.push(id),
    onOpenChat: (id) => openedChats.push(id)
  });
  cleanups.push(() => palette.dispose());

  // Cmd+K must NOT hijack Gemini native search
  dom.document.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }));
  assert.equal(palette.isOpen(), false);

  // Alt+K opens palette
  dom.document.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'k', altKey: true, bubbles: true, cancelable: true }));
  assert.equal(palette.isOpen(), true);

  const host = dom.document.getElementById('gp-quick-search-root')!;
  const shadow = host.shadowRoot!;
  const input = shadow.querySelector<FixtureInputElement>('#qs-input')!;

  // Filter for "research", Shift+Enter starts new chat in that project
  input.value = 'research';
  input.dispatchEvent(new FixtureEvent('input', { bubbles: true }));
  dom.document.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
  assert.deepEqual(newChatProjects, ['p1']);
  assert.equal(palette.isOpen(), false);

  // Reopen, filter for "refraction", press Enter to open chat
  palette.open();
  input.value = 'refraction';
  input.dispatchEvent(new FixtureEvent('input', { bubbles: true }));
  dom.document.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.deepEqual(openedChats, ['c1']);
  assert.equal(palette.isOpen(), false);

  // Unconfirmed account refuses to open
  accountConfirmed = false;
  palette.open();
  assert.equal(palette.isOpen(), false);
  assert.deepEqual(selectedProjects, []);
});

test('ConversationOutline appears for long chats (>= 3 turns) and folds/expands all responses cleanly', async () => {
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  const main = addElement(dom.body, 'main');
  const scrolledTo: HTMLElement[] = [];

  for (let i = 1; i <= 3; i += 1) {
    const query = addElement(main, 'user-query', {}, `Question number ${i} about Gemini architecture`);
    (query as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {
      scrolledTo.push(query as unknown as HTMLElement);
    };
    const resp = addElement(main, 'model-response', { 'data-message-id': `resp-turn-${i}` });
    const markdown = addElement(resp, 'div', { class: 'markdown' }, 'A'.repeat(260));
    markdown.setBoundingClientRect({ left: 0, top: i * 400, width: 600, height: 420 });
    Object.defineProperty(markdown, 'scrollHeight', { value: 640, configurable: true });
    Object.defineProperty(markdown, 'clientHeight', { value: 420, configurable: true });
  }

  initGeminiResponseFolding({
    minTextLength: 100,
    sendMessage: async (msg) => {
      if (msg.type === 'getResponseFoldingState') {
        return { ok: true, responseFoldingEnabled: true, foldedKeys: [] };
      }
      return { ok: true };
    }
  });
  cleanups.push(() => disposeGeminiResponseFolding());
  await new Promise((r) => setTimeout(r, 40));

  const outlineItems = getConversationOutline(dom.document as unknown as Document);
  assert.equal(outlineItems.length, 3);
  assert.match(outlineItems[0].label, /Question number 1/);

  const outline = createConversationOutline({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    isEnabled: () => true
  });
  cleanups.push(() => outline.dispose());
  outline.refresh();

  const host = dom.document.getElementById('gp-conversation-outline-root')!;
  assert.equal(host.style.display, 'block');
  const shadow = host.shadowRoot!;
  assert.equal(shadow.querySelector('#co-count')?.textContent, '3');

  // Fold all & expand all via outline controls
  shadow.querySelector<FixtureButtonElement>('#co-pill')!.click();
  shadow.querySelector<FixtureButtonElement>('#co-fold-all')!.click();
  assert.equal(getConversationOutline(dom.document as unknown as Document).every((item) => item.isFolded), true);

  const expandedCount = setAllResponsesFolded(false);
  assert.equal(expandedCount, 3);
  assert.equal(getConversationOutline(dom.document as unknown as Document).every((item) => !item.isFolded), true);

  // Clicking first outline item scrolls to first user query
  shadow.querySelector<FixtureButtonElement>('.co-item')!.click();
  assert.equal(scrolledTo.length, 1);
});

test('setAllResponsesFolded fails closed when account is unconfirmed and skips non-foldable short turns without shifting outline markers', async () => {
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  const main = addElement(dom.body, 'main');

  // Turn 1: short non-foldable response (text meets minTextLength, but height <= collapsedHeight)
  addElement(main, 'user-query', {}, 'Short turn 1');
  const resp1 = addElement(main, 'model-response', { 'data-message-id': 'resp-short-1' });
  const md1 = addElement(resp1, 'div', { class: 'markdown' }, 'B'.repeat(220));
  md1.setBoundingClientRect({ left: 0, top: 100, width: 600, height: 120 });
  Object.defineProperty(md1, 'scrollHeight', { value: 120, configurable: true });
  Object.defineProperty(md1, 'clientHeight', { value: 120, configurable: true });

  // Turn 2: tall foldable response
  addElement(main, 'user-query', {}, 'Tall turn 2');
  const resp2 = addElement(main, 'model-response', { 'data-message-id': 'resp-tall-2' });
  const md2 = addElement(resp2, 'div', { class: 'markdown' }, 'C'.repeat(300));
  md2.setBoundingClientRect({ left: 0, top: 300, width: 600, height: 420 });
  Object.defineProperty(md2, 'scrollHeight', { value: 680, configurable: true });
  Object.defineProperty(md2, 'clientHeight', { value: 420, configurable: true });

  initGeminiResponseFolding({
    minTextLength: 100,
    accountContext: { status: 'resolving' },
    sendMessage: async (msg) => {
      if (msg.type === 'getResponseFoldingState') {
        return { ok: true, responseFoldingEnabled: true, foldedKeys: [] };
      }
      return { ok: true };
    }
  });
  cleanups.push(() => disposeGeminiResponseFolding());
  await new Promise((r) => setTimeout(r, 40));

  // Unconfirmed account must fail closed on batch fold
  assert.equal(setAllResponsesFolded(true), 0);

  // Confirm account and verify only Turn 2 folds, and outline marks Turn 2 (NOT Turn 1)
  setResponseFoldingAccountContext({
    status: 'resolved',
    email: 'outline@example.com',
    scopeKey: 'scope_outline',
    responseFoldsKey: 'gp_response_folds_v1:scope_outline'
  });
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(setAllResponsesFolded(true), 1);
  const outline = getConversationOutline(dom.document as unknown as Document);
  assert.equal(outline.length, 2);
  assert.equal(outline[0].isFolded, false);
  assert.equal(outline[0].responseKey, null);
  assert.equal(outline[1].isFolded, true);
  assert.match(outline[1].responseKey ?? '', /id:resp-tall-2$/);
});
