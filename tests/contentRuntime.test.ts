import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundService as createRawBackgroundService } from '../src/background/service';
import type { StorageAreaLike } from '../src/background/cloudSync';
import { createContentRuntime } from '../src/content/runtime/contentRuntime';
import {
  PENDING_OPEN_CHAT_SESSION_KEY,
  PENDING_OPEN_CHAT_TTL_MS,
  POST_RENDER_FADE_DELAY_MS
} from '../src/content/runtime/deletedChatOpenTracker';
import { SILENT_DELETE_CONFIRM_MS } from '../src/content/runtime/nativeChatSync';
import { PromptPicker } from '../src/content/prompts/picker';
import { createPromptStore, type StorageChangedEventLike } from '../src/content/prompts/store';
import { getScopeKeySet } from '../src/shared/accountScope';
import type { BackgroundRequest, BackgroundResponse, Project, StoredState } from '../src/shared/types';
import {
  addElement,
  createDomFixture,
  DEFAULT_GEMINI_ORIGIN,
  FakeMutationObserver,
  FakeResizeObserver,
  FixtureButtonElement,
  FixtureElement,
  FixtureEvent,
  FixtureInputElement,
  FixtureKeyboardEvent,
  FixtureMouseEvent,
  FixtureTextAreaElement,
  restoreDomGlobals
} from './helpers/domFixture';

function cloneJson<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

class InMemoryStorageArea implements StorageAreaLike {
  readonly data: Record<string, unknown> = {};
  readonly listeners = new Set<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void>();

  readonly onChanged: StorageChangedEventLike = {
    addListener: (cb) => {
      this.listeners.add(cb);
    },
    removeListener: (cb) => {
      this.listeners.delete(cb);
    }
  };

  emitChange(key: string, newValue: unknown, oldValue?: unknown): void {
    const changes: Record<string, chrome.storage.StorageChange> = {
      [key]: { newValue: cloneJson(newValue), oldValue: cloneJson(oldValue) }
    };
    for (const cb of [...this.listeners]) {
      cb(changes, 'local');
    }
  }

  async get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>> {
    if (keys === undefined || keys === null) return cloneJson(this.data);
    if (typeof keys === 'string') {
      return Object.hasOwn(this.data, keys) ? { [keys]: cloneJson(this.data[keys]) } : {};
    }
    if (Array.isArray(keys)) {
      const out: Record<string, unknown> = {};
      for (const k of keys) {
        if (Object.hasOwn(this.data, k)) out[k] = cloneJson(this.data[k]);
      }
      return out;
    }
    const out: Record<string, unknown> = {};
    for (const [k, def] of Object.entries(keys)) {
      out[k] = Object.hasOwn(this.data, k) ? cloneJson(this.data[k]) : cloneJson(def);
    }
    return out;
  }

  async set(items: Record<string, unknown>): Promise<void> {
    for (const [k, v] of Object.entries(items)) {
      this.data[k] = cloneJson(v);
    }
  }

  async remove(keys: string | string[]): Promise<void> {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const k of list) {
      delete this.data[k];
    }
  }
}

const activeCleanups: (() => void)[] = [];

const DEFAULT_TEST_EMAIL = 'user@example.com';

function createBackgroundService(
  deps: Parameters<typeof createRawBackgroundService>[0],
  defaultEmail = DEFAULT_TEST_EMAIL
) {
  const raw = createRawBackgroundService(deps);
  return {
    ...raw,
    handleMessage: (msg: BackgroundRequest) =>
      raw.handleMessage(
        'detectedEmail' in msg && msg.detectedEmail !== undefined
          ? msg
          : ({ ...msg, detectedEmail: defaultEmail } as BackgroundRequest)
      )
  };
}

function flushTicks(ms = 25): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildGeminiSurface(
  dom: ReturnType<typeof createDomFixture>,
  chats: { id: string; title: string }[],
  accountEmail = DEFAULT_TEST_EMAIL
) {
  const accountBar = addElement(dom.body, 'div', { id: 'gb' });
  const accountAnchor = addElement(accountBar, 'a', {
    href: 'https://accounts.google.com/SignOutOptions?hl=en',
    'aria-label': `Google Account: Test User (${accountEmail})`
  });

  const sideNav = addElement(dom.body, 'div', { 'data-test-id': 'side-nav' });
  const sidebar = addElement(sideNav, 'nav', { 'aria-label': 'Navigation' });
  sidebar.setBoundingClientRect({ left: 0, top: 0, width: 280, height: 860 });

  const newChatBtn = addElement(sidebar, 'a', { 'data-test-id': 'new-chat-button', href: '/app' }, 'New chat');
  newChatBtn.setBoundingClientRect({ left: 12, top: 16, width: 220, height: 36 });

  const section = addElement(sidebar, 'section');
  addElement(section, 'h2', {}, 'All');
  const list = addElement(section, 'nav', { 'aria-label': 'Recent chats' });
  list.setBoundingClientRect({ left: 0, top: 80, width: 260, height: 700 });

  const rows = chats.map(({ id, title }) => {
    const row = addElement(list, 'div', { 'data-test-id': 'conversation' });
    row.setBoundingClientRect({ left: 0, top: 100, width: 240, height: 36 });
    const link = addElement(row, 'a', { href: `/app/${id}` });
    addElement(link, 'span', { class: 'title-text' }, title);
    return { id, row, link };
  });

  const main = addElement(dom.body, 'main');
  const form = addElement(main, 'form');
  form.setBoundingClientRect({ left: 320, top: 760, width: 680, height: 80 });
  const composer = addElement(form, 'div', { role: 'textbox', contenteditable: 'true' });
  composer.setBoundingClientRect({ left: 330, top: 770, width: 660, height: 60 });

  return { accountAnchor, sidebar, newChatBtn, section, list, rows, main, form, composer };
}

function makeProject(id: string, name: string, sortIndex: number): Project {
  return {
    id,
    name,
    icon: 'default',
    iconStyle: 'duotone',
    isPinned: false,
    createdAt: sortIndex * 10,
    updatedAt: sortIndex * 10,
    sortIndex
  };
}

afterEach(() => {
  while (activeCleanups.length > 0) {
    activeCleanups.pop()?.();
  }
  restoreDomGlobals();
});

test('ContentRuntime optimistic projection + storageSyncSeq prevents stale moveChat/pin responses from reverting newer state', async () => {
  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app`, reducedMotion: true });
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  activeCleanups.push(() => service.dispose());

  await service.handleMessage({ type: 'upsertProject', project: makeProject('pA', 'Alpha', 1), editing: false });
  await service.handleMessage({ type: 'upsertProject', project: makeProject('pB', 'Beta', 2), editing: false });
  await service.handleMessage({ type: 'upsertProject', project: makeProject('pC', 'Gamma', 3), editing: false });
  await service.handleMessage({
    type: 'upsertChatRefs',
    chats: [{ conversationId: 'chat-1', title: 'Race Chat', lastUrl: `${DEFAULT_GEMINI_ORIGIN}/app/chat-1` }]
  });
  await service.handleMessage({ type: 'moveChat', conversationId: 'chat-1', projectId: 'pA' });

  buildGeminiSurface(dom, [{ id: 'chat-1', title: 'Race Chat' }]);

  // Hold the first moveChat response (A -> B) in flight to simulate slow IPC while A -> C commits and storage.onChanged fires
  let releaseFirstMove: (() => void) | null = null;
  let heldFirstMove = false;
  const sendMessage = async (msg: BackgroundRequest): Promise<BackgroundResponse> => {
    if (msg.type === 'moveChat' && msg.projectId === 'pB' && !heldFirstMove) {
      heldFirstMove = true;
      const res = await service.handleMessage(msg);
      await new Promise<void>((resolve) => { releaseFirstMove = resolve; });
      return res;
    }
    return service.handleMessage(msg);
  };

  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    sendMessage,
    storageChanged: local.onChanged
  });
  activeCleanups.push(() => runtime.dispose());

  await runtime.start();
  await flushTicks();
  runtime.rescanNow();

  const panelHost = dom.document.getElementById('gemini-projects-host')!;
  const overlayHost = dom.document.getElementById('gemini-projects-overlay')!;
  const panelShadow = panelHost.shadowRoot!;
  const overlayShadow = overlayHost.shadowRoot!;

  // Expand Alpha so chat-1 renders inside project Alpha
  panelShadow.querySelector('.gp-project[data-gp-project-id="pA"] [data-gp-action="toggle-project"]')!.click();
  // Expand Beta and Gamma as well
  panelShadow.querySelector('.gp-project[data-gp-project-id="pB"] [data-gp-action="toggle-project"]')!.click();
  panelShadow.querySelector('.gp-project[data-gp-project-id="pC"] [data-gp-action="toggle-project"]')!.click();

  // Move 1: Alpha -> Beta (held in flight; optimistic projection places chat-1 in pB)
  panelShadow.querySelector('.gp-chat-row[data-gp-chat-id="chat-1"] [data-gp-action="chat-menu"]')!.click();
  overlayShadow.querySelector('[data-gp-chat-action="move"][data-gp-target-project="pB"]')!.click();
  assert.equal(runtime.getStateSnapshot().chatIndex.get('chat-1')?.projectId, 'pB');

  // Move 2: Beta -> Gamma immediately while Move 1 response is still pending
  panelShadow.querySelector('.gp-chat-row[data-gp-chat-id="chat-1"] [data-gp-action="chat-menu"]')!.click();
  overlayShadow.querySelector('[data-gp-chat-action="move"][data-gp-target-project="pC"]')!.click();
  await flushTicks();

  // Simulate storage.onChanged broadcasting the committed Gamma snapshot (bumps storageSyncSeq)
  const scopeRes = await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: DEFAULT_TEST_EMAIL });
  assert.equal(scopeRes.ok, true);
  assert.ok(scopeRes.scopeKey);
  const latestRes = await service.handleMessage({ type: 'getState' });
  assert.equal(latestRes.ok, true);
  assert.ok(latestRes.state);
  local.emitChange(getScopeKeySet(scopeRes.scopeKey).projectsKey, latestRes.state as StoredState);

  assert.equal(runtime.getStateSnapshot().chatIndex.get('chat-1')?.projectId, 'pC');

  // Now release the stale Move 1 (pB) response; storageSyncSeq guard must prevent reverting committed state back to pB
  releaseFirstMove?.();
  await flushTicks();

  assert.equal(runtime.getStateSnapshot().chatIndex.get('chat-1')?.projectId, 'pC');
  assert.ok(panelShadow.querySelector('.gp-project[data-gp-project-id="pC"] [data-gp-chat-id="chat-1"]'));
  assert.equal(panelShadow.querySelector('.gp-project[data-gp-project-id="pB"] [data-gp-chat-id="chat-1"]'), null);
});

test('ContentRuntime assigns new chat created from /app into target project and disarms cleanly on popstate', async () => {
  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app`, reducedMotion: true });
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  activeCleanups.push(() => service.dispose());

  await service.handleMessage({ type: 'upsertProject', project: makeProject('p-work', 'Work', 1), editing: false });
  const surface = buildGeminiSurface(dom, []);

  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged
  });
  activeCleanups.push(() => runtime.dispose());

  await runtime.start();
  await flushTicks();
  runtime.rescanNow();

  const panelShadow = dom.document.getElementById('gemini-projects-host')!.shadowRoot!;
  const overlayShadow = dom.document.getElementById('gemini-projects-overlay')!.shadowRoot!;

  // 1. Arm pending new chat in Work, then verify popstate disarms it cleanly
  panelShadow.querySelector('.gp-project[data-gp-project-id="p-work"] [data-gp-action="new-chat-in-project"]')!.click();
  const pill = overlayShadow.querySelector<FixtureElement>('.gp-pending-new-chat')!;
  assert.equal(pill.hidden, false);
  assert.ok(pill.textContent.includes('Work'));
  assert.equal(dom.document.activeElement, surface.composer);

  dom.window.dispatchEvent(new FixtureEvent('popstate'));
  assert.equal(pill.hidden, true);

  // Navigating to a chat after popstate disarm must NOT assign it
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/app/chat-ignored`;
  runtime.rescanNow();
  await flushTicks();
  assert.equal(runtime.getStateSnapshot().chatIndex.get('chat-ignored')?.projectId ?? null, null);

  // 2. Return to blank /app, arm again, and navigate to /app/chat-fresh-1 -> auto-assigns to Work with Undo toast
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/app`;
  runtime.rescanNow();

  panelShadow.querySelector('.gp-project[data-gp-project-id="p-work"] [data-gp-action="new-chat-in-project"]')!.click();
  assert.equal(pill.hidden, false);

  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/app/chat-fresh-1`;
  runtime.rescanNow();
  await flushTicks();

  assert.equal(pill.hidden, true);
  assert.equal(runtime.getStateSnapshot().chatIndex.get('chat-fresh-1')?.projectId, 'p-work');
  assert.equal(runtime.getStateSnapshot().expandedProjectIds.has('p-work'), true);

  const toast = overlayShadow.querySelector('.gp-toast')!;
  assert.equal(toast.dataset.gpMotionState, 'open');
  assert.ok(toast.textContent.includes('Added to Work'));

  // Clicking Undo reverts assignment atomically
  toast.querySelector<FixtureButtonElement>('.gp-toast-action')!.click();
  await flushTicks();
  assert.equal(runtime.getStateSnapshot().chatIndex.get('chat-fresh-1')?.projectId, null);
});

test('ContentRuntime retains virtualized project unread latch and clears tracking on /u/N account slot or /spark switch', async () => {
  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/u/0/app/chat-active`, reducedMotion: true });
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  activeCleanups.push(() => service.dispose());

  await service.handleMessage({ type: 'upsertProject', project: makeProject('p-res', 'Research', 1), editing: false });
  await service.handleMessage({
    type: 'upsertChatRefs',
    chats: [{ conversationId: 'chat-gen', title: 'Streaming Report', lastUrl: `${DEFAULT_GEMINI_ORIGIN}/u/0/app/chat-gen` }]
  });
  await service.handleMessage({ type: 'moveChat', conversationId: 'chat-gen', projectId: 'p-res' });

  const surface = buildGeminiSurface(dom, [
    { id: 'chat-active', title: 'Active Chat' },
    { id: 'chat-gen', title: 'Streaming Report' }
  ]);
  const genRow = surface.rows[1];
  const badge = addElement(genRow.link, 'remy-goal-status-badge');
  const spinner = addElement(badge, 'span', { class: 'badge-icon in-progress' });

  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged
  });
  activeCleanups.push(() => runtime.dispose());

  await runtime.start();
  await flushTicks();
  runtime.rescanNow();

  // Streaming in progress -> not unread yet, native project row hidden
  assert.equal(runtime.getStateSnapshot().unreadConversationIds.has('chat-gen'), false);
  assert.equal(genRow.row.getAttribute('data-gp-native-hidden'), 'true');

  // Streaming completes -> latches unread on chat-gen
  spinner.remove();
  runtime.rescanNow();
  assert.equal(runtime.getStateSnapshot().unreadConversationIds.has('chat-gen'), true);

  // Virtual list unmounts chat-gen DOM row -> latched project unread survives
  genRow.row.remove();
  runtime.rescanNow();
  assert.equal(runtime.getStateSnapshot().unreadConversationIds.has('chat-gen'), true);

  // Switching Google account slot /u/0 -> /u/1 clears latched unread state
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/1/app`;
  runtime.rescanNow();
  assert.equal(runtime.getStateSnapshot().unreadConversationIds.size, 0);

  // Navigating to /spark tears down injected panel hosts and pending state cleanly
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/spark`;
  runtime.rescanNow();
  assert.equal(dom.document.getElementById('gemini-projects-host'), null);
  assert.equal(dom.document.getElementById('gemini-projects-overlay'), null);
});

test('ContentRuntime.dispose() tears down all observers, timers, storage listeners, styles, and DOM hosts', async () => {
  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app`, reducedMotion: true });
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  activeCleanups.push(() => service.dispose());

  await service.handleMessage({ type: 'upsertProject', project: makeProject('p-clean', 'Cleanup', 1), editing: false });
  await service.handleMessage({
    type: 'upsertChatRefs',
    chats: [{ conversationId: 'chat-clean', title: 'Hidden Row', lastUrl: `${DEFAULT_GEMINI_ORIGIN}/app/chat-clean` }]
  });
  await service.handleMessage({ type: 'moveChat', conversationId: 'chat-clean', projectId: 'p-clean' });

  const surface = buildGeminiSurface(dom, [{ id: 'chat-clean', title: 'Hidden Row' }]);

  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged
  });

  await runtime.start();
  await flushTicks(40);
  runtime.rescanNow();

  assert.ok(dom.document.getElementById('gemini-projects-host'));
  assert.ok(dom.document.getElementById('gemini-projects-overlay'));
  assert.ok(dom.document.getElementById('gp-native-hide-style'));
  assert.equal(surface.rows[0].row.getAttribute('data-gp-native-hidden'), 'true');
  assert.ok(FakeMutationObserver.instances.size > 0);
  assert.ok(local.listeners.size > 0);

  runtime.dispose();
  await flushTicks(40);

  assert.equal(FakeMutationObserver.instances.size, 0);
  assert.equal(FakeResizeObserver.instances.size, 0);
  assert.equal(local.listeners.size, 0);
  assert.equal(dom.document.getElementById('gemini-projects-host'), null);
  assert.equal(dom.document.getElementById('gemini-projects-overlay'), null);
  assert.equal(dom.document.getElementById('gp-native-hide-style'), null);
  assert.equal(dom.document.getElementById('gp-prompt-picker-root'), null);
  assert.equal(dom.document.getElementById('gp-prompt-btn'), null);
  assert.equal(dom.document.getElementById('gp-prompt-button-style'), null);
  assert.equal(dom.document.getElementById('gp-response-fold-style'), null);
  assert.equal(dom.document.documentElement.getAttribute('data-gp-build'), null);
  assert.equal(surface.rows[0].row.getAttribute('data-gp-native-hidden'), null);
});

test('PromptPicker + extracted promptEditorModal guard unsaved drafts on Escape and clean up on dispose()', async () => {
  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app`, reducedMotion: true });
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  activeCleanups.push(() => service.dispose());

  const surface = buildGeminiSurface(dom, []);
  const scopeRes = await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: DEFAULT_TEST_EMAIL });
  assert.equal(scopeRes.ok, true);
  assert.ok(scopeRes.scopeKey);
  const store = createPromptStore({
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged,
    accountContext: {
      status: 'resolved',
      email: DEFAULT_TEST_EMAIL,
      scopeKey: scopeRes.scopeKey,
      promptsKey: getScopeKeySet(scopeRes.scopeKey).promptsKey
    }
  });
  const picker = new PromptPicker(store);
  activeCleanups.push(() => {
    picker.dispose();
    store.dispose();
  });

  picker.toggle(surface.composer as unknown as HTMLElement, null);
  await flushTicks();
  assert.equal(picker.isVisible(), true);

  const pickerHost = dom.document.getElementById('gp-prompt-picker-root')!;
  const shadow = pickerHost.shadowRoot!;
  const newPrompt = shadow.querySelector('.header .btn-new')!;
  assert.equal(newPrompt.getAttribute('aria-label'), 'New Prompt');
  assert.equal(shadow.querySelector('.library-title'), null);
  assert.equal(shadow.querySelector('.footer-action'), null);
  const search = shadow.querySelector<FixtureInputElement>('.search-input')!;
  assert.equal(search.getAttribute('placeholder'), 'Search');
  assert.equal(shadow.querySelector('.search-clear'), null);
  search.value = 'nonexistent-picker-result';
  search.dispatchEvent(new FixtureEvent('input', { bubbles: true }));
  assert.equal(shadow.querySelector('.empty-box')!.textContent, 'No matching prompts');
  dom.document.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(picker.isVisible(), true);
  assert.equal(search.value, '');
  newPrompt.click();
  assert.equal(picker.isEditing(), true);

  const titleInput = shadow.getElementById('prompt-title') as FixtureInputElement;
  const contentInput = shadow.getElementById('prompt-content') as FixtureTextAreaElement;
  const statusEl = shadow.getElementById('form-status')!;
  assert.equal(shadow.getElementById('modal-close'), null);
  assert.equal(titleInput.getAttribute('placeholder'), 'Name');
  assert.equal(contentInput.getAttribute('placeholder'), 'Prompt');

  titleInput.value = 'Draft Title';
  titleInput.dispatchEvent(new FixtureEvent('input', { bubbles: true }));
  contentInput.value = 'Inspect {{target}} carefully';
  contentInput.dispatchEvent(new FixtureEvent('input', { bubbles: true }));

  // First Escape warns about unsaved draft without closing editor
  dom.document.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(picker.isEditing(), true);
  assert.equal(statusEl.textContent, 'Unsaved changes — press Esc again to discard.');

  // Typing clears discard warning; clicking Save persists through background service and closes modal
  contentInput.value = 'Inspect {{target}} thoroughly';
  contentInput.dispatchEvent(new FixtureEvent('input', { bubbles: true }));
  assert.equal(statusEl.textContent, '');

  shadow.getElementById('modal-save')!.click();
  await flushTicks();
  assert.equal(picker.isEditing(), false);

  const promptsRes = await service.handleMessage({ type: 'getPrompts' });
  assert.equal(promptsRes.ok, true);
  const titles = Object.values(promptsRes.prompts?.prompts ?? {}).map((p) => p.title);
  assert.equal(titles.includes('Draft Title'), true);

  // Dispose removes host, observers, and storage listeners cleanly
  picker.dispose();
  store.dispose();
  assert.equal(dom.document.getElementById('gp-prompt-picker-root'), null);
  assert.equal(FakeMutationObserver.instances.size, 0);
  assert.equal(FakeResizeObserver.instances.size, 0);
  assert.equal(local.listeners.size, 0);
});

function createNativeChatRow(
  parent: FixtureElement,
  id: string,
  title: string,
  before?: FixtureElement | null
): { id: string; row: FixtureElement; link: FixtureElement } {
  const row = addElement(parent, 'div', { 'data-test-id': 'conversation' });
  row.setBoundingClientRect({ left: 0, top: 100, width: 240, height: 36 });
  const link = addElement(row, 'a', { href: `/app/${id}` });
  addElement(link, 'span', { class: 'title-text' }, title);
  if (before) {
    parent.insertBefore(row, before);
  }
  return { id, row, link };
}

async function setupSyncedRuntime(options: {
  url?: string;
  reducedMotion?: boolean;
  projectId: string;
  projectName: string;
  nativeChats: { id: string; title: string }[];
  assignedChatIds: string[];
  extraAssignedChats?: { id: string; title: string }[];
  initialClock?: number;
}) {
  const url = options.url ?? `${DEFAULT_GEMINI_ORIGIN}/app`;
  const dom = createDomFixture({ lang: 'en', url, reducedMotion: options.reducedMotion ?? true });
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  activeCleanups.push(() => service.dispose());

  let clock = options.initialClock ?? 1_000;
  const originPrefix = new URL(url).pathname.match(/^\/u\/\d+/)?.[0] ?? '';

  await service.handleMessage({
    type: 'upsertProject',
    project: makeProject(options.projectId, options.projectName, 1),
    editing: false
  });

  const refs = [
    ...options.nativeChats.map((c) => ({
      conversationId: c.id,
      title: c.title,
      lastUrl: `${DEFAULT_GEMINI_ORIGIN}${originPrefix}/app/${c.id}`
    })),
    ...(options.extraAssignedChats ?? []).map((c) => ({
      conversationId: c.id,
      title: c.title,
      lastUrl: `${DEFAULT_GEMINI_ORIGIN}${originPrefix}/app/${c.id}`
    }))
  ];
  if (refs.length > 0) {
    await service.handleMessage({ type: 'upsertChatRefs', chats: refs });
  }
  for (const chatId of options.assignedChatIds) {
    await service.handleMessage({ type: 'moveChat', conversationId: chatId, projectId: options.projectId });
  }

  const surface = buildGeminiSurface(dom, options.nativeChats);
  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged,
    now: () => clock
  });
  activeCleanups.push(() => runtime.dispose());

  await runtime.start();
  await flushTicks();
  runtime.rescanNow();

  return {
    dom,
    local,
    service,
    surface,
    runtime,
    getClock: () => clock,
    advanceClock: (ms: number) => { clock += ms; },
    async getPersistedProjectId(chatId: string): Promise<string | null> {
      const res = await service.handleMessage({ type: 'getState' });
      assert.equal(res.ok, true);
      return res.state?.chatIndex[chatId]?.projectId ?? null;
    }
  };
}

test('ContentRuntime detects sandwiched cross-device deletion with two-phase confirm, silent row exit, count update, and unread clear', async () => {
  const ctx = await setupSyncedRuntime({
    url: `${DEFAULT_GEMINI_ORIGIN}/app`,
    reducedMotion: false,
    projectId: 'p-sync',
    projectName: 'Sync Lab',
    nativeChats: [
      { id: 'chat-1', title: 'Chat One' },
      { id: 'chat-2', title: 'Chat Two' },
      { id: 'chat-3', title: 'Chat Three' }
    ],
    assignedChatIds: ['chat-1', 'chat-2', 'chat-3']
  });

  const panelShadow = ctx.dom.document.getElementById('gemini-projects-host')!.shadowRoot!;
  const overlayShadow = ctx.dom.document.getElementById('gemini-projects-overlay')!.shadowRoot!;

  // Expand project so all three chat rows render
  panelShadow.querySelector('.gp-project[data-gp-project-id="p-sync"] [data-gp-action="toggle-project"]')!.click();

  // Trigger real unread latch on chat-2 via streaming badge appearing then clearing
  const chat2Native = ctx.surface.rows[1];
  const badge = addElement(chat2Native.link, 'remy-goal-status-badge');
  const spinner = addElement(badge, 'span', { class: 'badge-icon in-progress' });
  ctx.runtime.rescanNow();
  assert.equal(ctx.runtime.getStateSnapshot().unreadConversationIds.has('chat-2'), false);

  spinner.remove();
  ctx.runtime.rescanNow();
  assert.equal(ctx.runtime.getStateSnapshot().unreadConversationIds.has('chat-2'), true);

  const projectEl = panelShadow.querySelector('.gp-project[data-gp-project-id="p-sync"]')!;
  const projectRowEl = projectEl.querySelector('.gp-project-row')!;
  const chat1Row = panelShadow.querySelector('.gp-chat-row[data-gp-chat-id="chat-1"]')!;
  const chat2Row = panelShadow.querySelector('.gp-chat-row[data-gp-chat-id="chat-2"]')!;
  const chat3Row = panelShadow.querySelector('.gp-chat-row[data-gp-chat-id="chat-3"]')!;
  assert.equal(projectRowEl.classList.contains('has-unread'), true);
  assert.equal(projectEl.querySelector('.gp-project-count')!.textContent, '3');

  // Phase 1: remove chat-2 from native sidebar -> enters pending confirmation window without unassigning or toasting
  chat2Native.row.remove();
  ctx.runtime.rescanNow();
  await flushTicks();

  assert.equal(ctx.runtime.getStateSnapshot().chatIndex.get('chat-2')?.projectId, 'p-sync');
  assert.equal(await ctx.getPersistedProjectId('chat-2'), 'p-sync');
  assert.notEqual(overlayShadow.querySelector('.gp-toast')?.dataset.gpMotionState, 'open');

  // Phase 2: advance clock by confirmation window and rescan -> silently unassigns through background service
  ctx.advanceClock(SILENT_DELETE_CONFIRM_MS);
  ctx.runtime.rescanNow();
  await flushTicks();

  assert.equal(await ctx.getPersistedProjectId('chat-2'), null);
  assert.equal(ctx.runtime.getStateSnapshot().chatIndex.get('chat-2')?.projectId, null);
  assert.notEqual(overlayShadow.querySelector('.gp-toast')?.dataset.gpMotionState, 'open');
  assert.equal(ctx.runtime.getStateSnapshot().unreadConversationIds.has('chat-2'), false);
  assert.equal(projectRowEl.classList.contains('has-unread'), false);
  assert.equal(projectEl.querySelector('.gp-project-count')!.textContent, '2');

  // Sibling and container DOM nodes are reused in place
  assert.equal(panelShadow.querySelector('.gp-project[data-gp-project-id="p-sync"]'), projectEl);
  assert.equal(panelShadow.querySelector('.gp-chat-row[data-gp-chat-id="chat-1"]'), chat1Row);
  assert.equal(panelShadow.querySelector('.gp-chat-row[data-gp-chat-id="chat-3"]'), chat3Row);

  // Exiting row animates out silently and detaches on height transitionend
  assert.equal(chat2Row.getAttribute('data-gp-chat-exiting'), 'true');
  assert.equal(chat2Row.classList.contains('gp-chat-exiting'), true);
  chat2Row.dispatchEvent(Object.assign(new FixtureEvent('transitionend'), { propertyName: 'height' }));
  assert.equal(panelShadow.querySelector('.gp-chat-row[data-gp-chat-id="chat-2"]'), null);
});

test('ContentRuntime silently unassigns real top-of-list deletion when scrollTop is 0 and no older tail extends', async () => {
  const ctx = await setupSyncedRuntime({
    projectId: 'p-top',
    projectName: 'Top List',
    nativeChats: [
      { id: 'chat-top', title: 'Newest Chat' },
      { id: 'chat-mid', title: 'Middle Chat' },
      { id: 'chat-old', title: 'Older Chat' }
    ],
    assignedChatIds: ['chat-top']
  });

  const overlayShadow = ctx.dom.document.getElementById('gemini-projects-overlay')!.shadowRoot!;
  assert.equal(ctx.surface.list.scrollTop, 0);

  ctx.surface.rows[0].row.remove();
  ctx.runtime.rescanNow();
  await flushTicks();
  assert.equal(await ctx.getPersistedProjectId('chat-top'), 'p-top');

  ctx.advanceClock(SILENT_DELETE_CONFIRM_MS);
  ctx.runtime.rescanNow();
  await flushTicks();

  assert.equal(await ctx.getPersistedProjectId('chat-top'), null);
  assert.equal(ctx.runtime.getStateSnapshot().chatIndex.get('chat-top')?.projectId, null);
  assert.notEqual(overlayShadow.querySelector('.gp-toast')?.dataset.gpMotionState, 'open');
});

test('ContentRuntime silent delete never unassigns unloaded older chats or bottom-most chat without older anchor', async () => {
  // Unloaded older chat outside pagination window stays intact when another chat is deleted
  const ctxUnloaded = await setupSyncedRuntime({
    projectId: 'p-page',
    projectName: 'Pagination',
    nativeChats: [
      { id: 'chat-1', title: 'Loaded One' },
      { id: 'chat-2', title: 'Loaded Two' },
      { id: 'chat-3', title: 'Loaded Three' }
    ],
    extraAssignedChats: [{ id: 'chat-unloaded', title: 'Old Archived Chat' }],
    assignedChatIds: ['chat-2', 'chat-unloaded']
  });

  ctxUnloaded.surface.rows[1].row.remove();
  ctxUnloaded.runtime.rescanNow();
  ctxUnloaded.advanceClock(SILENT_DELETE_CONFIRM_MS + 100);
  ctxUnloaded.runtime.rescanNow();
  await flushTicks();

  assert.equal(await ctxUnloaded.getPersistedProjectId('chat-2'), null);
  assert.equal(await ctxUnloaded.getPersistedProjectId('chat-unloaded'), 'p-page');

  // Bottom-most chat disappearing has no older anchor and must never be unassigned
  const ctxBottom = await setupSyncedRuntime({
    projectId: 'p-bottom',
    projectName: 'Bottom Anchor',
    nativeChats: [
      { id: 'chat-a', title: 'Chat A' },
      { id: 'chat-b', title: 'Chat B' }
    ],
    assignedChatIds: ['chat-b']
  });

  ctxBottom.surface.rows[1].row.remove();
  ctxBottom.runtime.rescanNow();
  ctxBottom.advanceClock(SILENT_DELETE_CONFIRM_MS + 200);
  ctxBottom.runtime.rescanNow();
  ctxBottom.advanceClock(SILENT_DELETE_CONFIRM_MS + 200);
  ctxBottom.runtime.rescanNow();
  await flushTicks();

  assert.equal(await ctxBottom.getPersistedProjectId('chat-b'), 'p-bottom');
});

test('ContentRuntime silent delete ignores virtual scroll top cropping (new older tail or scrollTop > 2)', async () => {
  // Case A: top item cropped while a new older item appears at the tail
  const ctxTail = await setupSyncedRuntime({
    projectId: 'p-scroll-a',
    projectName: 'Virtual Tail',
    nativeChats: [
      { id: 'chat-1', title: 'Chat 1' },
      { id: 'chat-2', title: 'Chat 2' },
      { id: 'chat-3', title: 'Chat 3' }
    ],
    assignedChatIds: ['chat-1']
  });

  ctxTail.surface.rows[0].row.remove();
  createNativeChatRow(ctxTail.surface.list, 'chat-4', 'Chat 4');
  ctxTail.runtime.rescanNow();
  ctxTail.advanceClock(SILENT_DELETE_CONFIRM_MS + 100);
  ctxTail.runtime.rescanNow();
  ctxTail.advanceClock(SILENT_DELETE_CONFIRM_MS + 100);
  ctxTail.runtime.rescanNow();
  await flushTicks();

  assert.equal(await ctxTail.getPersistedProjectId('chat-1'), 'p-scroll-a');

  // Case B: list scrolled past top threshold (scrollTop = 120) when top item is cropped
  const ctxScrolled = await setupSyncedRuntime({
    projectId: 'p-scroll-b',
    projectName: 'Scrolled List',
    nativeChats: [
      { id: 'chat-1', title: 'Chat 1' },
      { id: 'chat-2', title: 'Chat 2' },
      { id: 'chat-3', title: 'Chat 3' }
    ],
    assignedChatIds: ['chat-1']
  });

  ctxScrolled.surface.list.scrollTop = 120;
  ctxScrolled.surface.rows[0].row.remove();
  ctxScrolled.runtime.rescanNow();
  ctxScrolled.advanceClock(SILENT_DELETE_CONFIRM_MS + 100);
  ctxScrolled.runtime.rescanNow();
  ctxScrolled.advanceClock(SILENT_DELETE_CONFIRM_MS + 100);
  ctxScrolled.runtime.rescanNow();
  await flushTicks();

  assert.equal(await ctxScrolled.getPersistedProjectId('chat-1'), 'p-scroll-b');
});

test('ContentRuntime cancels pending silent delete on single-frame transient reorder back to top', async () => {
  const ctx = await setupSyncedRuntime({
    projectId: 'p-reorder',
    projectName: 'Reorder Guard',
    nativeChats: [
      { id: 'chat-1', title: 'Chat 1' },
      { id: 'chat-2', title: 'Chat 2' },
      { id: 'chat-3', title: 'Chat 3' }
    ],
    assignedChatIds: ['chat-2']
  });

  ctx.surface.rows[1].row.remove();
  ctx.runtime.rescanNow();
  assert.equal(await ctx.getPersistedProjectId('chat-2'), 'p-reorder');

  // Reinsert chat-2 at the top before SILENT_DELETE_CONFIRM_MS elapses
  ctx.advanceClock(100);
  createNativeChatRow(ctx.surface.list, 'chat-2', 'Chat 2', ctx.surface.rows[0].row);
  ctx.runtime.rescanNow();

  ctx.advanceClock(SILENT_DELETE_CONFIRM_MS + 200);
  ctx.runtime.rescanNow();
  await flushTicks();

  assert.equal(await ctx.getPersistedProjectId('chat-2'), 'p-reorder');
});

test('ContentRuntime resets pending silent delete candidates across list clear, account switch, sidebar collapse, /spark, and container swap', async () => {
  const runResetScenario = async (
    label: string,
    triggerResetAndRestore: (ctx: Awaited<ReturnType<typeof setupSyncedRuntime>>) => void,
    options?: { initialUrl?: string }
  ) => {
    const ctx = await setupSyncedRuntime({
      url: options?.initialUrl ?? `${DEFAULT_GEMINI_ORIGIN}/app`,
      projectId: 'p-reset',
      projectName: `Reset ${label}`,
      nativeChats: [
        { id: 'chat-1', title: 'Chat 1' },
        { id: 'chat-2', title: 'Chat 2' },
        { id: 'chat-3', title: 'Chat 3' }
      ],
      assignedChatIds: ['chat-2']
    });

    // Put chat-2 into the pending silent-delete confirmation window
    ctx.surface.rows[1].row.remove();
    ctx.runtime.rescanNow();
    assert.equal(await ctx.getPersistedProjectId('chat-2'), 'p-reset', `${label}: initial pending`);

    triggerResetAndRestore(ctx);
    await flushTicks();

    assert.equal(await ctx.getPersistedProjectId('chat-2'), 'p-reset', `${label}: must not unassign after reset`);
  };

  // 1. Native list temporarily emptied
  await runResetScenario('empty-list', (ctx) => {
    const remaining = [ctx.surface.rows[0].row, ctx.surface.rows[2].row];
    for (const row of remaining) row.remove();
    ctx.runtime.rescanNow();

    ctx.advanceClock(SILENT_DELETE_CONFIRM_MS + 100);
    for (const row of remaining) ctx.surface.list.appendChild(row);
    ctx.runtime.rescanNow();
  });

  // 2. Google account slot switch (/u/0 -> /u/1)
  await runResetScenario(
    'account-slot',
    (ctx) => {
      ctx.dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/1/app`;
      ctx.runtime.rescanNow();

      ctx.advanceClock(SILENT_DELETE_CONFIRM_MS + 100);
      ctx.runtime.rescanNow();
    },
    { initialUrl: `${DEFAULT_GEMINI_ORIGIN}/u/0/app` }
  );

  // 3. Sidebar collapsed then expanded without chat-2
  await runResetScenario('sidebar-collapse', (ctx) => {
    ctx.surface.sidebar.setBoundingClientRect({ left: 0, top: 0, width: 0, height: 860 });
    ctx.runtime.rescanNow();

    ctx.advanceClock(SILENT_DELETE_CONFIRM_MS + 100);
    ctx.surface.sidebar.setBoundingClientRect({ left: 0, top: 0, width: 280, height: 860 });
    ctx.runtime.rescanNow();
  });

  // 4. Switch to /spark surface then back to /app without chat-2
  await runResetScenario('spark-surface', (ctx) => {
    ctx.dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/spark`;
    ctx.runtime.rescanNow();

    ctx.advanceClock(SILENT_DELETE_CONFIRM_MS + 100);
    ctx.dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/app`;
    ctx.runtime.rescanNow();
  });

  // 5. Replace chatsList container node without chat-2
  await runResetScenario('container-swap', (ctx) => {
    ctx.surface.list.remove();
    const replacement = addElement(ctx.surface.section, 'nav', { 'aria-label': 'Recent chats' });
    replacement.setBoundingClientRect({ left: 0, top: 80, width: 260, height: 700 });
    createNativeChatRow(replacement, 'chat-1', 'Chat 1');
    createNativeChatRow(replacement, 'chat-3', 'Chat 3');

    ctx.advanceClock(SILENT_DELETE_CONFIRM_MS + 100);
    ctx.runtime.rescanNow();
  });
});

const EXPANDED_PROJECTS_SESSION_KEY = 'gp_expanded_projects_v1';

function attachSessionStorage(
  win: ReturnType<typeof createDomFixture>['window'],
  seed?: Record<string, string>
): Storage {
  const store = new Map<string, string>(Object.entries(seed ?? {}));
  const storage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(String(key)) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(String(key));
    },
    setItem(key: string, value: string) {
      store.set(String(key), String(value));
    }
  };
  Object.defineProperty(win, 'sessionStorage', {
    configurable: true,
    writable: true,
    value: storage
  });
  return storage;
}

function buildBardVeJslog(conversationId: string): string {
  const payload = Buffer.from(JSON.stringify([[null, `c_${conversationId}`, null]]), 'utf8').toString('base64');
  return `235967;track:impression;BardVeMetadataKey:${payload}`;
}

function appendNativeAlertRegion(
  body: FixtureElement,
  text: string,
  options: { jslog?: string; dataType?: string } = {}
): FixtureElement {
  const aside = addElement(body, 'aside', { role: 'region' });
  const attrs: Record<string, string> = {
    role: 'alert',
    'aria-live': 'assertive'
  };
  if (options.dataType) attrs['data-type'] = options.dataType;
  if (options.jslog) attrs.jslog = options.jslog;
  addElement(aside, 'div', attrs, text);
  return aside;
}

test('ContentRuntime persists pending open-chat across hard reload via sessionStorage, binds BardVeMetadataKey alert, and silently fades out after 60ms frame', async () => {
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  activeCleanups.push(() => service.dispose());

  let clock = 1_000;
  await service.handleMessage({ type: 'upsertProject', project: makeProject('p-cross', 'Cross Device', 1), editing: false });
  await service.handleMessage({
    type: 'upsertChatRefs',
    chats: [
      { conversationId: 'chat-keep-1', title: 'Keep One', lastUrl: `${DEFAULT_GEMINI_ORIGIN}/app/chat-keep-1` },
      { conversationId: 'chat-deleted-mobile', title: 'Mobile Deleted', lastUrl: `${DEFAULT_GEMINI_ORIGIN}/app/chat-deleted-mobile` },
      { conversationId: 'chat-keep-2', title: 'Keep Two', lastUrl: `${DEFAULT_GEMINI_ORIGIN}/app/chat-keep-2` }
    ]
  });
  await service.handleMessage({ type: 'moveChat', conversationId: 'chat-keep-1', projectId: 'p-cross' });
  await service.handleMessage({ type: 'moveChat', conversationId: 'chat-deleted-mobile', projectId: 'p-cross' });
  await service.handleMessage({ type: 'moveChat', conversationId: 'chat-keep-2', projectId: 'p-cross' });

  // First page session: click cross-device deleted chat not present in native sidebar DOM
  const dom1 = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app`, reducedMotion: false });
  const session1 = attachSessionStorage(dom1.window);
  const assignedUrls: string[] = [];
  const rawAssign = dom1.window.location.assign;
  dom1.window.location.assign = (url: string) => {
    assignedUrls.push(url);
    rawAssign(url);
  };

  buildGeminiSurface(dom1, [
    { id: 'chat-keep-1', title: 'Keep One' },
    { id: 'chat-keep-2', title: 'Keep Two' }
  ]);

  const runtime1 = createContentRuntime({
    doc: dom1.document as unknown as Document,
    win: dom1.window as unknown as Window,
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged,
    now: () => clock
  });
  activeCleanups.push(() => runtime1.dispose());

  await runtime1.start();
  await flushTicks();
  runtime1.rescanNow();

  const panelShadow1 = dom1.document.getElementById('gemini-projects-host')!.shadowRoot!;
  panelShadow1.querySelector('.gp-project[data-gp-project-id="p-cross"] [data-gp-action="toggle-project"]')!.click();
  const targetRow1 = panelShadow1.querySelector('.gp-chat-row[data-gp-chat-id="chat-deleted-mobile"]')!;
  targetRow1.click();

  assert.deepEqual(assignedUrls, [`${DEFAULT_GEMINI_ORIGIN}/app/chat-deleted-mobile`]);
  const rawPending = session1.getItem(PENDING_OPEN_CHAT_SESSION_KEY);
  assert.ok(rawPending);
  const parsedPending = JSON.parse(rawPending) as Record<string, unknown>;
  assert.deepEqual(Object.keys(parsedPending).sort(), ['conversationId', 'projectId', 'startedAt', 'userSlot']);
  assert.deepEqual(parsedPending, {
    conversationId: 'chat-deleted-mobile',
    projectId: 'p-cross',
    userSlot: null,
    startedAt: clock
  });
  // Expanded projects are persisted in background session state (never page-accessible window.sessionStorage)
  assert.equal(session1.getItem(EXPANDED_PROJECTS_SESSION_KEY), null);
  const expandedBeforeReload = await service.handleMessage({ type: 'getExpandedProjects', detectedEmail: DEFAULT_TEST_EMAIL });
  assert.equal(expandedBeforeReload.ok, true);
  assert.deepEqual(expandedBeforeReload.expandedProjectIds, ['p-cross']);

  // Disposing before hard page reload must preserve sessionStorage pending intent
  runtime1.dispose();
  assert.equal(session1.getItem(PENDING_OPEN_CHAT_SESSION_KEY), rawPending);

  // Second page session after hard reload onto /app with Gemini's native BardVeMetadataKey alert
  clock += 500;
  const dom2 = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app`, reducedMotion: false });
  const session2 = attachSessionStorage(dom2.window, {
    [PENDING_OPEN_CHAT_SESSION_KEY]: rawPending
  });
  buildGeminiSurface(dom2, [
    { id: 'chat-keep-1', title: 'Keep One' },
    { id: 'chat-keep-2', title: 'Keep Two' }
  ]);
  appendNativeAlertRegion(dom2.body, 'Не удалось загрузить этот чат.', {
    dataType: 'error',
    jslog: buildBardVeJslog('chat-deleted-mobile')
  });

  const runtime2 = createContentRuntime({
    doc: dom2.document as unknown as Document,
    win: dom2.window as unknown as Window,
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged,
    now: () => clock
  });
  activeCleanups.push(() => runtime2.dispose());

  await runtime2.start();
  runtime2.rescanNow();

  // Frame 0ms: deleted chat initially renders in expanded project before fade delay elapses
  const panelShadow2 = dom2.document.getElementById('gemini-projects-host')!.shadowRoot!;
  const overlayShadow2 = dom2.document.getElementById('gemini-projects-overlay')!.shadowRoot!;
  const projectEl2 = panelShadow2.querySelector('.gp-project[data-gp-project-id="p-cross"]')!;
  const keep1Row = panelShadow2.querySelector('.gp-chat-row[data-gp-chat-id="chat-keep-1"]')!;
  const deletedRow = panelShadow2.querySelector('.gp-chat-row[data-gp-chat-id="chat-deleted-mobile"]')!;
  const keep2Row = panelShadow2.querySelector('.gp-chat-row[data-gp-chat-id="chat-keep-2"]')!;

  assert.equal(projectEl2.querySelector('.gp-project-count')!.textContent, '3');
  assert.equal(deletedRow.hasAttribute('data-gp-chat-exiting'), false);
  assert.equal(deletedRow.classList.contains('gp-chat-exiting'), false);

  await flushTicks(POST_RENDER_FADE_DELAY_MS + 40);

  const stateRes = await service.handleMessage({ type: 'getState' });
  assert.equal(stateRes.ok, true);
  assert.equal(stateRes.state?.chatIndex['chat-deleted-mobile']?.projectId, null);
  assert.equal(runtime2.getStateSnapshot().chatIndex.get('chat-deleted-mobile')?.projectId, null);
  assert.notEqual(overlayShadow2.querySelector('.gp-toast')?.dataset.gpMotionState, 'open');
  assert.equal(projectEl2.querySelector('.gp-project-count')!.textContent, '2');

  // Sibling DOM nodes remain identical while deleted row silently fades out
  assert.equal(panelShadow2.querySelector('.gp-chat-row[data-gp-chat-id="chat-keep-1"]'), keep1Row);
  assert.equal(panelShadow2.querySelector('.gp-chat-row[data-gp-chat-id="chat-keep-2"]'), keep2Row);
  assert.equal(deletedRow.classList.contains('gp-chat-exiting'), true);
  assert.equal(deletedRow.getAttribute('data-gp-chat-exiting'), 'true');
  deletedRow.dispatchEvent(Object.assign(new FixtureEvent('transitionend'), { propertyName: 'height' }));
  assert.equal(panelShadow2.querySelector('.gp-chat-row[data-gp-chat-id="chat-deleted-mobile"]'), null);
  assert.equal(session2.getItem(PENDING_OPEN_CHAT_SESSION_KEY), null);
});

test('ContentRuntime detects SPA deleted-chat alerts in English and Chinese without jslog, clearing unread and fading immediately', async () => {
  const runSpaAlertCase = async (options: {
    projectId: string;
    chatId: string;
    alertText: string;
    withUnread: boolean;
  }) => {
    const ctx = await setupSyncedRuntime({
      url: `${DEFAULT_GEMINI_ORIGIN}/app/chat-other`,
      reducedMotion: false,
      projectId: options.projectId,
      projectName: `SPA ${options.projectId}`,
      nativeChats: [
        { id: 'chat-other', title: 'Other Chat' },
        { id: options.chatId, title: 'Deleted SPA Chat' },
        { id: 'chat-keep', title: 'Keep Chat' }
      ],
      assignedChatIds: ['chat-other', options.chatId, 'chat-keep']
    });
    const session = attachSessionStorage(ctx.dom.window);
    const panelShadow = ctx.dom.document.getElementById('gemini-projects-host')!.shadowRoot!;
    const overlayShadow = ctx.dom.document.getElementById('gemini-projects-overlay')!.shadowRoot!;

    panelShadow.querySelector(`.gp-project[data-gp-project-id="${options.projectId}"] [data-gp-action="toggle-project"]`)!.click();
    ctx.runtime.rescanNow();

    if (options.withUnread) {
      const badge = addElement(ctx.surface.rows[1].link, 'remy-goal-status-badge');
      const spinner = addElement(badge, 'span', { class: 'badge-icon in-progress' });
      ctx.runtime.rescanNow();
      spinner.remove();
      ctx.runtime.rescanNow();
      assert.equal(ctx.runtime.getStateSnapshot().unreadConversationIds.has(options.chatId), true);
    }

    const projectRowEl = panelShadow.querySelector(`.gp-project[data-gp-project-id="${options.projectId}"] .gp-project-row`)!;
    const chatRowEl = panelShadow.querySelector(`.gp-chat-row[data-gp-chat-id="${options.chatId}"]`)!;
    if (options.withUnread) {
      assert.equal(projectRowEl.classList.contains('has-unread'), true);
    }

    // Native link click triggers Gemini SPA route failure redirect back to /app
    ctx.surface.rows[1].link.addEventListener('click', () => {
      ctx.dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/app`;
    });

    chatRowEl.click();
    assert.ok(session.getItem(PENDING_OPEN_CHAT_SESSION_KEY));
    assert.equal(ctx.dom.window.location.href, `${DEFAULT_GEMINI_ORIGIN}/app`);

    // Insert native alert without jslog and deliver mutation to rootObserver
    const alertAside = appendNativeAlertRegion(ctx.dom.body, options.alertText);
    FakeMutationObserver.flush([{ type: 'childList', target: ctx.dom.body, addedNodes: [alertAside] }]);

    // Immediate exit (< POST_RENDER_FADE_DELAY_MS) since row was already rendered on this page
    await flushTicks(30);

    assert.equal(await ctx.getPersistedProjectId(options.chatId), null);
    assert.equal(ctx.runtime.getStateSnapshot().chatIndex.get(options.chatId)?.projectId, null);
    assert.equal(ctx.runtime.getStateSnapshot().unreadConversationIds.has(options.chatId), false);
    assert.equal(projectRowEl.classList.contains('has-unread'), false);
    assert.notEqual(overlayShadow.querySelector('.gp-toast')?.dataset.gpMotionState, 'open');
    assert.equal(chatRowEl.classList.contains('gp-chat-exiting'), true);
    assert.equal(chatRowEl.getAttribute('data-gp-chat-exiting'), 'true');
    chatRowEl.dispatchEvent(Object.assign(new FixtureEvent('transitionend'), { propertyName: 'height' }));
    assert.equal(panelShadow.querySelector(`.gp-chat-row[data-gp-chat-id="${options.chatId}"]`), null);
    assert.equal(session.getItem(PENDING_OPEN_CHAT_SESSION_KEY), null);
    ctx.runtime.dispose();
    ctx.service.dispose();
  };

  await runSpaAlertCase({
    projectId: 'p-spa-en',
    chatId: 'chat-spa-del',
    alertText: "Couldn’t load this chat. It doesn't exist or was deleted.",
    withUnread: true
  });

  await runSpaAlertCase({
    projectId: 'p-spa-zh',
    chatId: 'chat-spa-zh',
    alertText: '无法加载此对话。对话不存在或已被删除。',
    withUnread: false
  });
});

test('ContentRuntime never unassigns on generic network error, mismatched BardVeMetadataKey, expired TTL, slot/spark switch, New chat, or another chat navigation', async () => {
  // 1. Generic network error and mismatched BardVeMetadataKey must not unassign
  const ctxAlerts = await setupSyncedRuntime({
    url: `${DEFAULT_GEMINI_ORIGIN}/app`,
    reducedMotion: false,
    projectId: 'p-guard',
    projectName: 'Guard Rail',
    nativeChats: [{ id: 'chat-other', title: 'Other Chat' }],
    extraAssignedChats: [{ id: 'chat-target', title: 'Target Chat' }],
    assignedChatIds: ['chat-other', 'chat-target']
  });
  const sessionAlerts = attachSessionStorage(ctxAlerts.dom.window);
  const panelShadowAlerts = ctxAlerts.dom.document.getElementById('gemini-projects-host')!.shadowRoot!;
  panelShadowAlerts.querySelector('.gp-project[data-gp-project-id="p-guard"] [data-gp-action="toggle-project"]')!.click();

  panelShadowAlerts.querySelector('.gp-chat-row[data-gp-chat-id="chat-target"]')!.click();
  assert.ok(sessionAlerts.getItem(PENDING_OPEN_CHAT_SESSION_KEY));
  ctxAlerts.dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/app`;

  // 1a. Generic network error alert
  const networkAlert = appendNativeAlertRegion(
    ctxAlerts.dom.body,
    'Something went wrong. Please check your connection.',
    { dataType: 'error' }
  );
  FakeMutationObserver.flush([{ type: 'childList', target: ctxAlerts.dom.body, addedNodes: [networkAlert] }]);
  ctxAlerts.runtime.rescanNow();
  await flushTicks(POST_RENDER_FADE_DELAY_MS + 40);
  assert.equal(await ctxAlerts.getPersistedProjectId('chat-target'), 'p-guard');
  networkAlert.remove();

  // 1b. Mismatched BardVeMetadataKey belonging to another conversation
  const mismatchAlert = appendNativeAlertRegion(
    ctxAlerts.dom.body,
    "Couldn’t load this chat. It doesn't exist or was deleted.",
    { dataType: 'error', jslog: buildBardVeJslog('other-chat') }
  );
  FakeMutationObserver.flush([{ type: 'childList', target: ctxAlerts.dom.body, addedNodes: [mismatchAlert] }]);
  ctxAlerts.runtime.rescanNow();
  await flushTicks(POST_RENDER_FADE_DELAY_MS + 40);
  assert.equal(await ctxAlerts.getPersistedProjectId('chat-target'), 'p-guard');
  mismatchAlert.remove();

  // 2. Expired pending intent (> PENDING_OPEN_CHAT_TTL_MS) clears without unassigning
  ctxAlerts.advanceClock(PENDING_OPEN_CHAT_TTL_MS + 1);
  const targetAlertAfterTtl = appendNativeAlertRegion(
    ctxAlerts.dom.body,
    "Couldn’t load this chat. It doesn't exist or was deleted.",
    { dataType: 'error', jslog: buildBardVeJslog('chat-target') }
  );
  FakeMutationObserver.flush([{ type: 'childList', target: ctxAlerts.dom.body, addedNodes: [targetAlertAfterTtl] }]);
  ctxAlerts.runtime.rescanNow();
  await flushTicks(POST_RENDER_FADE_DELAY_MS + 40);
  assert.equal(sessionAlerts.getItem(PENDING_OPEN_CHAT_SESSION_KEY), null);
  assert.equal(await ctxAlerts.getPersistedProjectId('chat-target'), 'p-guard');

  // 2b. Expired sessionStorage entry on fresh load is discarded immediately
  const domExpired = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app`, reducedMotion: false });
  const sessionExpired = attachSessionStorage(domExpired.window, {
    [PENDING_OPEN_CHAT_SESSION_KEY]: JSON.stringify({
      conversationId: 'chat-target',
      projectId: 'p-guard',
      userSlot: null,
      startedAt: 1_000
    })
  });
  buildGeminiSurface(domExpired, [{ id: 'chat-other', title: 'Other Chat' }]);
  appendNativeAlertRegion(
    domExpired.body,
    "Couldn’t load this chat. It doesn't exist or was deleted.",
    { dataType: 'error', jslog: buildBardVeJslog('chat-target') }
  );
  const runtimeExpired = createContentRuntime({
    doc: domExpired.document as unknown as Document,
    win: domExpired.window as unknown as Window,
    sendMessage: (msg) => ctxAlerts.service.handleMessage(msg),
    storageChanged: ctxAlerts.local.onChanged,
    now: () => 1_000 + PENDING_OPEN_CHAT_TTL_MS + 1
  });
  activeCleanups.push(() => runtimeExpired.dispose());
  await runtimeExpired.start();
  runtimeExpired.rescanNow();
  await flushTicks(POST_RENDER_FADE_DELAY_MS + 40);
  assert.equal(sessionExpired.getItem(PENDING_OPEN_CHAT_SESSION_KEY), null);
  assert.equal(await ctxAlerts.getPersistedProjectId('chat-target'), 'p-guard');
  runtimeExpired.dispose();

  // 3. Navigation/slot/surface transitions clear pending intent before any alert arrives
  const verifyIntentClearedWithoutUnassign = async (
    label: string,
    initialUrl: string,
    returnUrl: string,
    triggerTransition: (ctx: Awaited<ReturnType<typeof setupSyncedRuntime>>) => void
  ) => {
    const ctx = await setupSyncedRuntime({
      url: initialUrl,
      reducedMotion: false,
      projectId: 'p-nav',
      projectName: `Nav ${label}`,
      nativeChats: [{ id: 'chat-other', title: 'Other Chat' }],
      extraAssignedChats: [{ id: 'chat-target', title: 'Target Chat' }],
      assignedChatIds: ['chat-other', 'chat-target']
    });
    const session = attachSessionStorage(ctx.dom.window);
    const panelShadow = ctx.dom.document.getElementById('gemini-projects-host')!.shadowRoot!;
    panelShadow.querySelector('.gp-project[data-gp-project-id="p-nav"] [data-gp-action="toggle-project"]')!.click();

    panelShadow.querySelector('.gp-chat-row[data-gp-chat-id="chat-target"]')!.click();
    assert.ok(session.getItem(PENDING_OPEN_CHAT_SESSION_KEY), `${label}: pending intent written`);

    triggerTransition(ctx);
    ctx.runtime.rescanNow();
    assert.equal(session.getItem(PENDING_OPEN_CHAT_SESSION_KEY), null, `${label}: pending intent cleared`);

    ctx.dom.window.location.href = returnUrl;
    const alertAside = appendNativeAlertRegion(
      ctx.dom.body,
      "Couldn’t load this chat. It doesn't exist or was deleted.",
      { dataType: 'error', jslog: buildBardVeJslog('chat-target') }
    );
    FakeMutationObserver.flush([{ type: 'childList', target: ctx.dom.body, addedNodes: [alertAside] }]);
    ctx.runtime.rescanNow();
    await flushTicks(POST_RENDER_FADE_DELAY_MS + 40);

    assert.equal(await ctx.getPersistedProjectId('chat-target'), 'p-nav', `${label}: must not unassign`);
    ctx.runtime.dispose();
    ctx.service.dispose();
  };

  await verifyIntentClearedWithoutUnassign(
    'account-slot',
    `${DEFAULT_GEMINI_ORIGIN}/u/0/app`,
    `${DEFAULT_GEMINI_ORIGIN}/u/0/app`,
    (ctx) => {
      ctx.dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/1/app`;
    }
  );

  await verifyIntentClearedWithoutUnassign(
    'spark-surface',
    `${DEFAULT_GEMINI_ORIGIN}/app`,
    `${DEFAULT_GEMINI_ORIGIN}/app`,
    (ctx) => {
      ctx.dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/spark`;
    }
  );

  await verifyIntentClearedWithoutUnassign(
    'native-new-chat',
    `${DEFAULT_GEMINI_ORIGIN}/app`,
    `${DEFAULT_GEMINI_ORIGIN}/app`,
    (ctx) => {
      const trustedClick = Object.assign(
        new FixtureMouseEvent('click', { bubbles: true, cancelable: true, composed: true, button: 0 }),
        { isTrusted: true }
      );
      ctx.surface.newChatBtn.dispatchEvent(trustedClick);
      ctx.dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/app`;
    }
  );

  await verifyIntentClearedWithoutUnassign(
    'other-chat',
    `${DEFAULT_GEMINI_ORIGIN}/app`,
    `${DEFAULT_GEMINI_ORIGIN}/app`,
    (ctx) => {
      ctx.dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/app/chat-other`;
    }
  );
});

test('PendingNewChatPill survives Gemini sidebar collapse, recenters, and assigns with Undo toast while sidebar stays closed', async () => {
  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app`, reducedMotion: true });
  dom.window.innerWidth = 1022;
  dom.window.innerHeight = 664;
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  activeCleanups.push(() => service.dispose());

  await service.handleMessage({ type: 'upsertProject', project: makeProject('p-qa', 'QA Notes', 1), editing: false });
  const surface = buildGeminiSurface(dom, []);
  surface.form.setBoundingClientRect({ left: 300, top: 440, width: 680, height: 120 });
  surface.composer.setBoundingClientRect({ left: 310, top: 450, width: 660, height: 100 });

  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged
  });
  activeCleanups.push(() => runtime.dispose());

  await runtime.start();
  await flushTicks();
  runtime.rescanNow();

  const panelShadow = dom.document.getElementById('gemini-projects-host')!.shadowRoot!;
  const overlayShadow = dom.document.getElementById('gemini-projects-overlay')!.shadowRoot!;
  const pill = overlayShadow.querySelector<FixtureElement>('.gp-pending-new-chat')!;
  pill.setBoundingClientRect({ left: 540, top: 398, width: 200, height: 34 });

  // 1. Arm New chat in QA Notes
  panelShadow.querySelector('.gp-project[data-gp-project-id="p-qa"] [data-gp-action="new-chat-in-project"]')!.click();
  assert.equal(pill.hidden, false);
  assert.equal(pill.style.getPropertyValue('left'), '640px');

  // 2. Close Gemini sidebar (collapsed width < 180px) and shift composer center leftwards
  surface.sidebar.setBoundingClientRect({ left: 0, top: 0, width: 64, height: 664 });
  surface.form.setBoundingClientRect({ left: 171, top: 440, width: 680, height: 120 });
  surface.composer.setBoundingClientRect({ left: 181, top: 450, width: 660, height: 100 });
  FakeResizeObserver.flush(surface.sidebar);
  runtime.rescanNow();

  assert.equal(dom.document.getElementById('gemini-projects-host'), null);
  assert.ok(dom.document.getElementById('gemini-projects-overlay'));
  assert.equal(pill.hidden, false);
  assert.equal(pill.style.getPropertyValue('left'), '511px');

  // 3. Reopen sidebar: pill stays visible, does not duplicate, and recenters back to 640px
  surface.sidebar.setBoundingClientRect({ left: 0, top: 0, width: 280, height: 664 });
  surface.form.setBoundingClientRect({ left: 300, top: 440, width: 680, height: 120 });
  surface.composer.setBoundingClientRect({ left: 310, top: 450, width: 660, height: 100 });
  FakeResizeObserver.flush(surface.sidebar);
  runtime.rescanNow();

  assert.equal(overlayShadow.querySelectorAll('.gp-pending-new-chat').length, 1);
  assert.equal(pill.hidden, false);
  assert.equal(pill.style.getPropertyValue('left'), '640px');

  // 4. Close sidebar again and send first message -> assigns chat and displays Undo toast even with sidebar collapsed
  surface.sidebar.setBoundingClientRect({ left: 0, top: 0, width: 0, height: 664 });
  runtime.rescanNow();
  assert.equal(pill.hidden, false);

  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/app/chat-while-collapsed`;
  runtime.rescanNow();
  await flushTicks();

  assert.equal(pill.hidden, true);
  assert.equal(runtime.getStateSnapshot().chatIndex.get('chat-while-collapsed')?.projectId, 'p-qa');
  const toast = overlayShadow.querySelector('.gp-toast')!;
  assert.equal(toast.dataset.gpMotionState, 'open');
  assert.ok(toast.textContent.includes('Added to QA Notes'));
});

test('PromptPicker clears PendingNewChatPill vertically when space allows and pill avoids overlap at 1022x664 with tall draft', async () => {
  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app`, reducedMotion: true });
  dom.window.innerWidth = 1022;
  dom.window.innerHeight = 664;
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  activeCleanups.push(() => service.dispose());

  await service.handleMessage({ type: 'upsertProject', project: makeProject('p-qa', 'QA Notes', 1), editing: false });
  await service.handleMessage({ type: 'savePrompt', prompt: { title: 'Review', content: 'Review {{code}}' } });

  const surface = buildGeminiSurface(dom, []);
  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged
  });
  activeCleanups.push(() => runtime.dispose());

  await runtime.start();
  await flushTicks();
  runtime.rescanNow();

  const panelShadow = dom.document.getElementById('gemini-projects-host')!.shadowRoot!;
  const overlayShadow = dom.document.getElementById('gemini-projects-overlay')!.shadowRoot!;
  const pill = overlayShadow.querySelector<FixtureElement>('.gp-pending-new-chat')!;
  pill.setBoundingClientRect({ left: 540, top: 380, width: 200, height: 34 });

  // 1. Sufficient space above composer: PromptPicker stops above pill top (composerTop - 8 - 34 - 10)
  surface.form.setBoundingClientRect({ left: 300, top: 440, width: 680, height: 180 });
  surface.composer.setBoundingClientRect({ left: 310, top: 450, width: 660, height: 160 });
  panelShadow.querySelector('.gp-project[data-gp-project-id="p-qa"] [data-gp-action="new-chat-in-project"]')!.click();

  const scopeRes = await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: DEFAULT_TEST_EMAIL });
  assert.equal(scopeRes.ok, true);
  assert.ok(scopeRes.scopeKey);
  const store = createPromptStore({
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged,
    accountContext: {
      status: 'resolved',
      email: DEFAULT_TEST_EMAIL,
      scopeKey: scopeRes.scopeKey,
      promptsKey: getScopeKeySet(scopeRes.scopeKey).promptsKey
    }
  });
  activeCleanups.push(() => store.dispose());
  await store.refresh();

  const picker = new PromptPicker(store);
  activeCleanups.push(() => picker.dispose());
  const pickerHost = dom.document.getElementById('gp-prompt-picker-root')!;
  const pickerCard = pickerHost.shadowRoot!.querySelector<FixtureElement>('.picker')!;
  pickerCard.querySelector<FixtureElement>('.header')!.setBoundingClientRect({ left: 0, top: 0, width: 400, height: 42 });

  picker.toggle(surface.composer as unknown as HTMLElement, null);
  await flushTicks();

  const pickerTop1 = parseFloat(pickerHost.style.getPropertyValue('top'));
  const pickerHeight1 = parseFloat(pickerCard.style.getPropertyValue('height'));
  const pillTop1 = 440 - 8 - 34; // 398
  assert.ok(pickerTop1 + pickerHeight1 <= pillTop1 - 10 + 1, `expected picker bottom <= ${pillTop1 - 10}, got ${pickerTop1 + pickerHeight1}`);

  // 2. Tall 7-line centered draft at 1022x664 where clamped PromptPicker spans [12..368] over default pill band [188..222]
  picker.close();
  surface.form.setBoundingClientRect({ left: 300, top: 230, width: 680, height: 220 });
  surface.composer.setBoundingClientRect({ left: 310, top: 240, width: 660, height: 200 });
  pickerCard.setBoundingClientRect({ left: 300, top: 12, width: 400, height: 356 });
  picker.toggle(surface.composer as unknown as HTMLElement, null);
  await flushTicks();

  // Pill shifts to right of Prompt Library (left = 708, center = 808) so project name stays readable
  assert.equal(pill.style.getPropertyValue('left'), '808px');

  // Closing Prompt Library returns pill to centered above composer (left = 540, center = 640)
  picker.close();
  assert.equal(pill.style.getPropertyValue('left'), '640px');
});

test('rootObserver skips streaming mutations inside main during pending deleted-chat check while still catching body-level alerts', async () => {
  const ctx = await setupSyncedRuntime({
    url: `${DEFAULT_GEMINI_ORIGIN}/app/chat-other`,
    reducedMotion: true,
    projectId: 'p-stream',
    projectName: 'Stream Guard',
    nativeChats: [{ id: 'chat-other', title: 'Other' }],
    extraAssignedChats: [{ id: 'chat-deleted', title: 'Deleted Chat' }],
    assignedChatIds: ['chat-other', 'chat-deleted']
  });
  attachSessionStorage(ctx.dom.window);
  const panelShadow = ctx.dom.document.getElementById('gemini-projects-host')!.shadowRoot!;
  panelShadow.querySelector('.gp-project[data-gp-project-id="p-stream"] [data-gp-action="toggle-project"]')!.click();

  // Clicking a project chat arms the 20s pending deleted-chat check
  panelShadow.querySelector('.gp-chat-row[data-gp-chat-id="chat-deleted"]')!.click();
  ctx.dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/app`;

  // Streaming mutation inside <main> must NOT run alert subtree queries on added nodes
  const streamChunk = addElement(ctx.surface.main, 'div', { class: 'markdown-chunk' }, 'Hello world');
  let mainNodeAlertQueries = 0;
  const origQuerySelector = streamChunk.querySelector.bind(streamChunk);
  streamChunk.querySelector = ((selector: string) => {
    mainNodeAlertQueries += 1;
    return origQuerySelector(selector);
  }) as typeof streamChunk.querySelector;

  FakeMutationObserver.flush([{ type: 'childList', target: ctx.surface.main, addedNodes: [streamChunk] }]);
  assert.equal(mainNodeAlertQueries, 0, 'Streaming additions inside <main> must not trigger alert subtree queries');

  // Native alert added directly under <body> still triggers immediate rescan and unassigns the deleted chat
  const alertAside = appendNativeAlertRegion(
    ctx.dom.body,
    "Couldn’t load this chat. It doesn't exist or was deleted."
  );
  FakeMutationObserver.flush([{ type: 'childList', target: ctx.dom.body, addedNodes: [alertAside] }]);
  await flushTicks(20);
  assert.equal(await ctx.getPersistedProjectId('chat-deleted'), null);
});

test('chatsObserver scopes unread status inspection strictly to affected conversation rows', async () => {
  const ctx = await setupSyncedRuntime({
    url: `${DEFAULT_GEMINI_ORIGIN}/app/chat-active`,
    reducedMotion: true,
    projectId: 'p-unread',
    projectName: 'Unread Scope',
    nativeChats: [
      { id: 'chat-active', title: 'Active' },
      { id: 'chat-target', title: 'Target' },
      { id: 'chat-idle-1', title: 'Idle 1' },
      { id: 'chat-idle-2', title: 'Idle 2' },
      { id: 'chat-idle-3', title: 'Idle 3' }
    ],
    assignedChatIds: ['chat-target']
  });

  const targetRow = ctx.surface.rows[1];
  const idleRows = ctx.surface.rows.slice(2);
  let idleRowQueries = 0;
  for (const idle of idleRows) {
    const orig = idle.row.querySelectorAll.bind(idle.row);
    idle.row.querySelectorAll = ((selector: string) => {
      idleRowQueries += 1;
      return orig(selector);
    }) as typeof idle.row.querySelectorAll;
  }

  // Trigger an unread badge mutation exclusively inside chat-target's row
  const badge = addElement(targetRow.link, 'remy-goal-status-badge');
  const dot = addElement(badge, 'span', { class: 'badge-icon unread' });
  FakeMutationObserver.flush([{ type: 'childList', target: targetRow.link, addedNodes: [badge] }]);

  assert.equal(idleRowQueries, 0, 'Unaffected sidebar rows must not be queried during single-row unread mutation');
  assert.ok(dot.isConnected);

  // Scheduled immediate rescan reflects the unread state on chat-target
  await flushTicks(20);
  assert.equal(ctx.runtime.getStateSnapshot().unreadConversationIds.has('chat-target'), true);
});

test('isSparkSurface cleans up injected Projects UI on /u/<n>/spark and /u/<n>/spark/* routes', async () => {
  const ctx = await setupSyncedRuntime({
    url: `${DEFAULT_GEMINI_ORIGIN}/u/1/app/chat-a`,
    reducedMotion: true,
    projectId: 'p-spark',
    projectName: 'Spark Cleanup',
    nativeChats: [{ id: 'chat-a', title: 'Chat A' }],
    assignedChatIds: ['chat-a']
  });
  assert.ok(ctx.dom.document.getElementById('gemini-projects-host'));

  ctx.dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/1/spark`;
  ctx.dom.window.dispatchEvent(new FixtureEvent('popstate'));
  await flushTicks(20);
  assert.equal(ctx.dom.document.getElementById('gemini-projects-host'), null);
  assert.equal(ctx.dom.document.getElementById('gemini-projects-overlay'), null);

  ctx.dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/1/app/chat-a`;
  ctx.dom.window.dispatchEvent(new FixtureEvent('popstate'));
  await flushTicks(20);
  assert.ok(ctx.dom.document.getElementById('gemini-projects-host'));

  ctx.dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/1/spark/explore`;
  ctx.dom.window.dispatchEvent(new FixtureEvent('popstate'));
  await flushTicks(20);
  assert.equal(ctx.dom.document.getElementById('gemini-projects-host'), null);
});

test('rootObserver detects direct inline [role="alert"] inside main during pending deleted-chat check without subtree queries', async () => {
  const ctx = await setupSyncedRuntime({
    url: `${DEFAULT_GEMINI_ORIGIN}/app/chat-other`,
    reducedMotion: true,
    projectId: 'p-inline',
    projectName: 'Inline Alert',
    nativeChats: [{ id: 'chat-other', title: 'Other' }],
    extraAssignedChats: [{ id: 'chat-inline-deleted', title: 'Inline Deleted' }],
    assignedChatIds: ['chat-other', 'chat-inline-deleted']
  });
  attachSessionStorage(ctx.dom.window);
  const panelShadow = ctx.dom.document.getElementById('gemini-projects-host')!.shadowRoot!;
  panelShadow.querySelector('.gp-project[data-gp-project-id="p-inline"] [data-gp-action="toggle-project"]')!.click();
  panelShadow.querySelector('.gp-chat-row[data-gp-chat-id="chat-inline-deleted"]')!.click();
  ctx.dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/app`;

  const inlineAlert = addElement(
    ctx.surface.main,
    'div',
    { role: 'alert' },
    'Cuộc trò chuyện này không tồn tại hoặc đã bị xóa.'
  );
  let subtreeQueries = 0;
  const origQuerySelector = inlineAlert.querySelector.bind(inlineAlert);
  inlineAlert.querySelector = ((selector: string) => {
    subtreeQueries += 1;
    return origQuerySelector(selector);
  }) as typeof inlineAlert.querySelector;

  FakeMutationObserver.flush([{ type: 'childList', target: ctx.surface.main, addedNodes: [inlineAlert] }]);
  assert.equal(subtreeQueries, 0, 'Inline alert check inside main must stay O(1) without subtree querySelector');
  await flushTicks(20);
  assert.equal(await ctx.getPersistedProjectId('chat-inline-deleted'), null);
});

test('nativeChatSync strips localized trailing Pinned labels from synced chat metadata', async () => {
  const ctx = await setupSyncedRuntime({
    url: `${DEFAULT_GEMINI_ORIGIN}/app/chat-pin-de`,
    reducedMotion: true,
    projectId: 'p-pin',
    projectName: 'Pin Titles',
    nativeChats: [
      { id: 'chat-pin-de', title: 'Quartalsplan Angeheftet' },
      { id: 'chat-pin-vi', title: 'Kế hoạch Đã ghim' },
      { id: 'chat-pin-ko', title: '회의록 고정' }
    ],
    assignedChatIds: []
  });
  await flushTicks(20);
  const res = await ctx.service.handleMessage({ type: 'getState' });
  assert.equal(res.ok, true);
  assert.equal(res.state?.chatIndex['chat-pin-de']?.title, 'Quartalsplan');
  assert.equal(res.state?.chatIndex['chat-pin-vi']?.title, 'Kế hoạch');
  assert.equal(res.state?.chatIndex['chat-pin-ko']?.title, '회의록');
});
