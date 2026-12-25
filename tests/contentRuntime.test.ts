import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundService } from '../src/background/service';
import type { StorageAreaLike } from '../src/background/cloudSync';
import { createContentRuntime } from '../src/content/runtime/contentRuntime';
import { SILENT_DELETE_CONFIRM_MS } from '../src/content/runtime/nativeChatSync';
import { PromptPicker } from '../src/content/prompts/picker';
import { createPromptStore, type StorageChangedEventLike } from '../src/content/prompts/store';
import { STORAGE_KEY } from '../src/shared/storage';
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

function flushTicks(ms = 25): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildGeminiSurface(dom: ReturnType<typeof createDomFixture>, chats: { id: string; title: string }[]) {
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

  return { sidebar, newChatBtn, section, list, rows, main, form, composer };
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
  const latestRes = await service.handleMessage({ type: 'getState' });
  assert.equal(latestRes.ok, true);
  assert.ok(latestRes.state);
  local.emitChange(STORAGE_KEY, latestRes.state as StoredState);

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
  const store = createPromptStore({
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged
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
  shadow.getElementById('btn-primary-action')!.click();
  assert.equal(picker.isEditing(), true);

  const titleInput = shadow.getElementById('prompt-title') as FixtureInputElement;
  const contentInput = shadow.getElementById('prompt-content') as FixtureTextAreaElement;
  const statusEl = shadow.getElementById('form-status')!;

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
