import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundService } from '../src/background/service';
import type { StorageAreaLike } from '../src/background/cloudSync';
import { createContentRuntime } from '../src/content/runtime/contentRuntime';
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
