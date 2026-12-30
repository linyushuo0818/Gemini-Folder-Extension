import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundService } from '../src/background/service';
import type { StorageAreaLike } from '../src/background/cloudSync';
import { GoogleDriveSyncClient } from '../src/background/googleDriveSync';
import { createContentRuntime } from '../src/content/runtime/contentRuntime';
import type { StorageChangedEventLike } from '../src/content/prompts/store';
import { createProjectsPanel, PROJECT_DRAG_MIME } from '../src/content/ui/projectsPanel';
import { sortedProjects } from '../src/content/ui/projectList';
import { createDefaultSyncStatus, SYNC_LOCAL_META_KEY } from '../src/shared/sync';
import { STORAGE_KEY } from '../src/shared/storage';
import type { BackgroundRequest, BackgroundResponse, ChatRef, Project, RuntimeState, StoredState } from '../src/shared/types';
import {
  addElement,
  createDomFixture,
  DEFAULT_GEMINI_ORIGIN,
  FixtureElement,
  FixtureMouseEvent,
  restoreDomGlobals
} from './helpers/domFixture';

function cloneJson<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

class InMemoryStorageArea implements StorageAreaLike {
  readonly data: Record<string, unknown> = {};
  readonly listeners = new Set<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void>();
  setCount = 0;

  readonly onChanged: StorageChangedEventLike = {
    addListener: (cb) => {
      this.listeners.add(cb);
    },
    removeListener: (cb) => {
      this.listeners.delete(cb);
    }
  };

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
    this.setCount += 1;
    const changes: Record<string, chrome.storage.StorageChange> = {};
    for (const [k, v] of Object.entries(items)) {
      const oldValue = Object.hasOwn(this.data, k) ? cloneJson(this.data[k]) : undefined;
      this.data[k] = cloneJson(v);
      changes[k] = { oldValue, newValue: cloneJson(v) };
    }
    for (const cb of [...this.listeners]) {
      cb(changes, 'local');
    }
  }

  async remove(keys: string | string[]): Promise<void> {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const k of list) {
      delete this.data[k];
    }
  }
}

function makeProject(id: string, name: string, sortIndex: number, isPinned = false): Project {
  return {
    id,
    name,
    icon: 'default',
    iconStyle: 'duotone',
    isPinned,
    createdAt: 1000 + sortIndex,
    updatedAt: 1000 + sortIndex,
    sortIndex
  };
}

function createFakeDataTransfer() {
  const store = new Map<string, string>();
  return {
    effectAllowed: 'none',
    dropEffect: 'none',
    setData(format: string, data: string) {
      store.set(format, data);
    },
    getData(format: string) {
      return store.get(format) ?? '';
    }
  };
}

function dispatchDrag(
  target: FixtureElement,
  type: 'dragstart' | 'dragover' | 'dragleave' | 'drop' | 'dragend',
  init: {
    clientY?: number;
    relatedTarget?: unknown;
    dataTransfer?: ReturnType<typeof createFakeDataTransfer>;
  } = {}
): FixtureMouseEvent {
  const event = new FixtureMouseEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientY: init.clientY ?? 0,
    relatedTarget: init.relatedTarget ?? null,
    dataTransfer: init.dataTransfer ?? createFakeDataTransfer()
  });
  target.dispatchEvent(event);
  return event;
}

function flushTicks(ms = 25): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getRenderedProjectIds(panelRoot: FixtureElement): string[] {
  return panelRoot
    .querySelectorAll('.gp-project')
    .map((el) => el.dataset.gpProjectId ?? '');
}

function assignProjectRects(panelRoot: FixtureElement): void {
  const projects = panelRoot.querySelectorAll('.gp-project');
  projects.forEach((projectEl, index) => {
    const top = 100 + index * 40;
    projectEl.setBoundingClientRect({ left: 0, top, width: 240, height: 32 });
    const rowEl = projectEl.querySelector('.gp-project-row');
    rowEl?.setBoundingClientRect({ left: 0, top, width: 240, height: 32 });
  });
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

  return { sidebar, section, list, rows };
}

function createDriveClientWithInMemoryServer(local: StorageAreaLike, now: () => number) {
  const files = new Map<string, { id: string; content: string; version: number; modifiedTime: string }>();
  let uploadCount = 0;

  const client = new GoogleDriveSyncClient({
    local,
    now,
    generateState: () => 'test-oauth-state',
    identity: {
      getRedirectURL: () => 'https://ext.chromiumapp.org/oauth2',
      launchWebAuthFlow: async ({ url }) => {
        const parsed = new URL(url);
        const state = parsed.searchParams.get('state') ?? '';
        return `https://ext.chromiumapp.org/oauth2#access_token=fake-token&expires_in=3600&state=${encodeURIComponent(state)}`;
      }
    },
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url.includes('/drive/v3/about')) {
        return new Response(JSON.stringify({ user: { emailAddress: 'test@example.com' } }), { status: 200 });
      }
      if (url.includes('/drive/v3/files?spaces=appDataFolder') && method === 'GET') {
        return new Response(
          JSON.stringify({
            files: Array.from(files.values()).map((f) => ({
              id: f.id,
              modifiedTime: f.modifiedTime,
              version: String(f.version)
            }))
          }),
          { status: 200 }
        );
      }
      if (url.includes('/upload/drive/v3/files?uploadType=multipart') && method === 'POST') {
        uploadCount += 1;
        const body = String(init?.body ?? '');
        const parts = body.split('\r\n\r\n');
        const jsonBody = (parts[parts.length - 1] ?? '').split('\r\n--')[0];
        const id = `drive-file-${uploadCount}`;
        const entry = {
          id,
          content: jsonBody,
          version: 1,
          modifiedTime: new Date(now()).toISOString()
        };
        files.set(id, entry);
        return new Response(
          JSON.stringify({ id, modifiedTime: entry.modifiedTime, version: String(entry.version) }),
          { status: 200 }
        );
      }
      const patchMatch = /\/upload\/drive\/v3\/files\/([^?]+)\?uploadType=media/.exec(url);
      if (patchMatch && method === 'PATCH') {
        uploadCount += 1;
        const id = decodeURIComponent(patchMatch[1]);
        const existing = files.get(id);
        if (!existing) return new Response('', { status: 404 });
        const next = {
          id,
          content: String(init?.body ?? ''),
          version: existing.version + 1,
          modifiedTime: new Date(now()).toISOString()
        };
        files.set(id, next);
        return new Response(
          JSON.stringify({ id, modifiedTime: next.modifiedTime, version: String(next.version) }),
          { status: 200 }
        );
      }
      const readMatch = /\/drive\/v3\/files\/([^?]+)\?alt=media/.exec(url);
      if (readMatch && method === 'GET') {
        const id = decodeURIComponent(readMatch[1]);
        const existing = files.get(id);
        if (!existing) return new Response('', { status: 404 });
        return new Response(existing.content, { status: 200 });
      }
      return new Response('', { status: 404 });
    }) as typeof fetch
  });

  return { client, getUploadCount: () => uploadCount };
}

const activeCleanups: (() => void)[] = [];

afterEach(() => {
  while (activeCleanups.length > 0) {
    activeCleanups.pop()?.();
  }
  restoreDomGlobals();
});

test('background reorderProjects persists order, preserves pin groups, handles invalid/partial IDs, skips untouched updatedAt, and pushes cloud sync', async () => {
  const local = new InMemoryStorageArea();
  let clock = 1_700_000_000_000;
  const now = () => {
    clock += 100;
    return clock;
  };
  const drive = createDriveClientWithInMemoryServer(local, now);
  const service = createBackgroundService({
    local,
    drive: drive.client,
    now,
    debounceMs: 10
  });
  activeCleanups.push(() => service.dispose());

  // Seed 2 pinned and 3 unpinned projects with canonical 0-based per-group sortIndex
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('p1', 'Pinned One', 0, true) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('p2', 'Pinned Two', 1, true) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u1', 'Work', 0, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u2', 'Study', 1, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u3', 'Travel', 2, false) });

  // Enable cloud sync so we can verify push scheduling on change vs no-op
  const connectRes = await service.handleMessage({ type: 'connectGoogleDrive' });
  assert.equal(connectRes.ok, true);
  await service.flushSync();
  const uploadsAfterConnect = drive.getUploadCount();

  // Reject invalid non-array payload at protocol boundary
  const badRes = await service.handleMessage({
    type: 'reorderProjects',
    orderedIds: 'u1' as unknown as string[]
  });
  assert.equal(badRes.ok, false);

  // Interleaved pinned/unpinned + duplicates + unknown + prototype keys + omitted IDs (p1, u2)
  const reorderRes = await service.handleMessage({
    type: 'reorderProjects',
    orderedIds: ['__proto__', 'constructor', 'nonexistent', 'u3', 'p2', 'u3', 'u1']
  });
  assert.equal(reorderRes.ok, true);
  assert.ok(reorderRes.ok && reorderRes.state);

  const orderedAfterFirst = sortedProjects(reorderRes.state.projects);
  assert.deepEqual(orderedAfterFirst.map((p) => p.id), ['p2', 'p1', 'u3', 'u1', 'u2']);
  assert.deepEqual(orderedAfterFirst.map((p) => p.isPinned === true), [true, true, false, false, false]);
  assert.deepEqual(orderedAfterFirst.map((p) => p.sortIndex), [0, 1, 0, 1, 2]);

  await service.flushSync();
  assert.equal(drive.getUploadCount(), uploadsAfterConnect + 1);

  // Verify persisted across a fresh background service instance
  const reloadedService = createBackgroundService({ local });
  activeCleanups.push(() => reloadedService.dispose());
  const reloadedRes = await reloadedService.handleMessage({ type: 'getState' });
  assert.equal(reloadedRes.ok, true);
  assert.ok(reloadedRes.ok && reloadedRes.state);
  assert.deepEqual(
    sortedProjects(reloadedRes.state.projects).map((p) => p.id),
    ['p2', 'p1', 'u3', 'u1', 'u2']
  );

  // Snapshot updatedAt before reordering only u2 and u1 (leaving p2, p1, u3 at the same sortIndex)
  const updatedBefore = new Map(reorderRes.state.projects.map((p) => [p.id, p.updatedAt]));
  const secondRes = await service.handleMessage({
    type: 'reorderProjects',
    orderedIds: ['p2', 'p1', 'u3', 'u2', 'u1']
  });
  assert.equal(secondRes.ok, true);
  assert.ok(secondRes.ok && secondRes.state);

  const byId = new Map(secondRes.state.projects.map((p) => [p.id, p]));
  assert.equal(byId.get('p2')!.updatedAt, updatedBefore.get('p2'), 'untouched pinned project updatedAt must not change');
  assert.equal(byId.get('p1')!.updatedAt, updatedBefore.get('p1'), 'untouched pinned project updatedAt must not change');
  assert.equal(byId.get('u3')!.updatedAt, updatedBefore.get('u3'), 'unpinned project with unchanged sortIndex must not update updatedAt');
  assert.ok(byId.get('u2')!.updatedAt > updatedBefore.get('u2')!, 'moved project u2 must bump updatedAt');
  assert.ok(byId.get('u1')!.updatedAt > updatedBefore.get('u1')!, 'moved project u1 must bump updatedAt');
  assert.equal(byId.get('u2')!.sortIndex, 1);
  assert.equal(byId.get('u1')!.sortIndex, 2);

  await service.flushSync();
  const uploadsAfterSecond = drive.getUploadCount();
  assert.equal(uploadsAfterSecond, uploadsAfterConnect + 2);

  // No-op reorder must not write storage or trigger another cloud sync push
  const setCountBeforeNoop = local.setCount;
  const noopRes = await service.handleMessage({
    type: 'reorderProjects',
    orderedIds: ['p2', 'p1', 'u3', 'u2', 'u1']
  });
  assert.equal(noopRes.ok, true);
  await service.flushSync();
  assert.equal(local.setCount, setCountBeforeNoop);
  assert.equal(drive.getUploadCount(), uploadsAfterSecond);
  assert.ok(local.data[STORAGE_KEY]);
  assert.ok(local.data[SYNC_LOCAL_META_KEY]);
});

test('projectsPanel folder drag-and-drop reorders within same group, rejects cross-group & inner button drags, and does not interfere with chat drag', async () => {
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  activeCleanups.push(() => service.dispose());

  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('p1', 'Pin A', 0, true) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('p2', 'Pin B', 1, true) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u1', 'Alpha', 0, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u2', 'Beta', 1, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u3', 'Gamma', 2, false) });
  await service.handleMessage({
    type: 'upsertChatRefs',
    chats: [{ conversationId: 'chat-drag-1', title: 'Moveable Chat', lastUrl: `${DEFAULT_GEMINI_ORIGIN}/app/chat-drag-1` }]
  });
  await service.handleMessage({ type: 'moveChat', conversationId: 'chat-drag-1', projectId: 'u1' });

  const panelHost = addElement(dom.body, 'div', { id: 'gemini-projects-host' });
  const overlayHost = addElement(dom.body, 'div', { id: 'gemini-projects-overlay' });
  const panelShadow = panelHost.attachShadow({ mode: 'open' });
  const overlayShadow = overlayHost.attachShadow({ mode: 'open' });

  const expandedProjectIds = new Set<string>(['u1']);
  const reorderCalls: string[][] = [];
  let latestState: RuntimeState | null = null;

  function toRuntime(stored: StoredState): RuntimeState {
    return {
      projects: stored.projects,
      chatIndex: new Map<string, ChatRef>(Object.entries(stored.chatIndex)),
      expandedProjectIds,
      nativeConversationIds: new Set(['chat-drag-1']),
      unreadConversationIds: new Set(),
      activeConversationId: null,
      uiPrefs: stored.uiPrefs
    };
  }

  const panel = createProjectsPanel({
    shadow: panelShadow as unknown as ShadowRoot,
    overlayShadow: overlayShadow as unknown as ShadowRoot,
    getSyncStatus: () => createDefaultSyncStatus(),
    onSyncNow: async () => createDefaultSyncStatus(),
    onConnectGoogleDrive: async () => createDefaultSyncStatus(),
    onDisconnectGoogleDrive: async () => createDefaultSyncStatus(),
    onSaveProject: async () => undefined,
    onToggleProjectPin: async () => undefined,
    onToggleProjectExpand: (projectId) => {
      if (expandedProjectIds.has(projectId)) expandedProjectIds.delete(projectId);
      else expandedProjectIds.add(projectId);
      if (latestState) panel.render(latestState);
    },
    onDeleteProject: () => undefined,
    onReorderProjects: async (orderedIds) => {
      reorderCalls.push(orderedIds);
      const res = await service.handleMessage({ type: 'reorderProjects', orderedIds });
      assert.equal(res.ok, true);
      if (res.ok && res.state) {
        latestState = toRuntime(res.state);
        panel.render(latestState);
      }
    },
    onRemoveChatFromProject: async () => undefined,
    onMoveChatToProject: async (conversationId, projectId) => {
      const res = await service.handleMessage({ type: 'moveChat', conversationId, projectId });
      assert.equal(res.ok, true);
      if (res.ok && res.state) {
        latestState = toRuntime(res.state);
        panel.render(latestState);
      }
    },
    onUndoMoveChat: async () => undefined,
    canRunNativeChatAction: () => true,
    onNativeChatAction: async () => true,
    onToggleCollapse: () => undefined,
    onToggleIconMotion: () => undefined,
    getResponseFoldingEnabled: () => true,
    onToggleResponseFolding: () => undefined
  });
  activeCleanups.push(() => panel.destroy());

  const initRes = await service.handleMessage({ type: 'getState' });
  assert.equal(initRes.ok, true);
  assert.ok(initRes.ok && initRes.state);
  latestState = toRuntime(initRes.state);
  panel.render(latestState);

  const panelRoot = panelShadow.getElementById('gp-panel-root')!;
  assignProjectRects(panelRoot);

  // Verify draggable attributes on folder rows and inner action buttons
  const u3Project = panelRoot.querySelector('.gp-project[data-gp-project-id="u3"]')!;
  const u3Row = u3Project.querySelector('.gp-project-row')!;
  assert.equal(u3Row.getAttribute('draggable'), 'true');
  assert.equal(u3Row.querySelector('.gp-new-chat')!.getAttribute('draggable'), 'false');
  assert.equal(u3Row.querySelector('.gp-kebab')!.getAttribute('draggable'), 'false');

  // Dragging from inner kebab button must be prevented and must not start folder drag
  const kebabStart = dispatchDrag(u3Row.querySelector('.gp-kebab')!, 'dragstart');
  assert.equal(kebabStart.defaultPrevented, true);
  assert.equal(u3Row.classList.contains('gp-dragging'), false);

  // Drag unpinned u3 above unpinned u1 (top half of u1 row)
  const u1Project = panelRoot.querySelector('.gp-project[data-gp-project-id="u1"]')!;
  const u1Row = u1Project.querySelector('.gp-project-row')!;
  const folderDt = createFakeDataTransfer();
  dispatchDrag(u3Row, 'dragstart', { dataTransfer: folderDt });
  assert.equal(folderDt.getData(PROJECT_DRAG_MIME), 'u3');
  assert.equal(folderDt.effectAllowed, 'move');
  assert.equal(u3Row.classList.contains('gp-dragging'), true);

  const overU1 = dispatchDrag(u1Row, 'dragover', { clientY: u1Row.getBoundingClientRect().top + 4, dataTransfer: folderDt });
  assert.equal(overU1.defaultPrevented, true);
  assert.equal(u1Project.classList.contains('gp-project-drop-before'), true);
  assert.equal(u1Row.classList.contains('gp-drop-target'), false, 'folder drag must not trigger chat drop-target highlight');

  // Hovering over collapsed u2 during folder drag must not auto-expand u2
  const u2Project = panelRoot.querySelector('.gp-project[data-gp-project-id="u2"]')!;
  const u2Row = u2Project.querySelector('.gp-project-row')!;
  dispatchDrag(u2Row, 'dragover', { clientY: u2Row.getBoundingClientRect().top + 4, dataTransfer: folderDt });
  assert.equal(expandedProjectIds.has('u2'), false);

  // Move back to top half of u1 and drop
  dispatchDrag(u1Row, 'dragover', { clientY: u1Row.getBoundingClientRect().top + 4, dataTransfer: folderDt });
  const dropOnU1 = dispatchDrag(u1Row, 'drop', { clientY: u1Row.getBoundingClientRect().top + 4, dataTransfer: folderDt });
  assert.equal(dropOnU1.defaultPrevented, true);
  await flushTicks();

  assert.deepEqual(getRenderedProjectIds(panelRoot), ['p1', 'p2', 'u3', 'u1', 'u2']);
  assert.equal(u3Row.classList.contains('gp-dragging'), false);
  assert.equal(u1Project.classList.contains('gp-project-drop-before'), false);
  assert.equal(reorderCalls.length, 1);

  // Recompute rects after reorder and reorder pinned group (p1 after p2)
  assignProjectRects(panelRoot);
  const p1Row = panelRoot.querySelector('.gp-project[data-gp-project-id="p1"] .gp-project-row')!;
  const p2Project = panelRoot.querySelector('.gp-project[data-gp-project-id="p2"]')!;
  const p2Row = p2Project.querySelector('.gp-project-row')!;
  dispatchDrag(p1Row, 'dragstart');
  const overP2After = dispatchDrag(p2Row, 'dragover', { clientY: p2Row.getBoundingClientRect().top + 28 });
  assert.equal(overP2After.defaultPrevented, true);
  assert.equal(p2Project.classList.contains('gp-project-drop-after'), true);
  dispatchDrag(p2Row, 'drop', { clientY: p2Row.getBoundingClientRect().top + 28 });
  await flushTicks();

  assert.deepEqual(getRenderedProjectIds(panelRoot), ['p2', 'p1', 'u3', 'u1', 'u2']);
  assert.equal(reorderCalls.length, 2);

  // Cross-group drag (pinned p2 over unpinned u3) must be rejected
  assignProjectRects(panelRoot);
  const p2RowAfter = panelRoot.querySelector('.gp-project[data-gp-project-id="p2"] .gp-project-row')!;
  const u3ProjectNow = panelRoot.querySelector('.gp-project[data-gp-project-id="u3"]')!;
  const u3RowNow = u3ProjectNow.querySelector('.gp-project-row')!;
  dispatchDrag(p2RowAfter, 'dragstart');
  const crossOver = dispatchDrag(u3RowNow, 'dragover', { clientY: u3RowNow.getBoundingClientRect().top + 4 });
  assert.equal(crossOver.defaultPrevented, false);
  assert.equal(u3ProjectNow.classList.contains('gp-project-drop-before'), false);
  assert.equal(u3ProjectNow.classList.contains('gp-project-drop-after'), false);
  const crossDrop = dispatchDrag(u3RowNow, 'drop', { clientY: u3RowNow.getBoundingClientRect().top + 4 });
  assert.equal(crossDrop.defaultPrevented, false);
  await flushTicks();
  assert.equal(reorderCalls.length, 2);
  assert.deepEqual(getRenderedProjectIds(panelRoot), ['p2', 'p1', 'u3', 'u1', 'u2']);

  // Existing chat drag from expanded u1 into u2 still works without triggering folder reorder
  const chatRow = panelRoot.querySelector('.gp-chat-row[data-gp-chat-id="chat-drag-1"]')!;
  const chatDt = createFakeDataTransfer();
  dispatchDrag(chatRow, 'dragstart', { dataTransfer: chatDt });
  assert.equal(chatDt.getData('application/x-gemini-chat-id'), 'chat-drag-1');
  assert.equal(chatDt.getData(PROJECT_DRAG_MIME), '');

  const u2RowNow = panelRoot.querySelector('.gp-project[data-gp-project-id="u2"] .gp-project-row')!;
  const chatOver = dispatchDrag(u2RowNow, 'dragover', { dataTransfer: chatDt });
  assert.equal(chatOver.defaultPrevented, true);
  assert.equal(u2RowNow.classList.contains('gp-drop-target'), true);
  assert.equal(panelRoot.querySelector('.gp-project[data-gp-project-id="u2"]')!.classList.contains('gp-project-drop-before'), false);

  dispatchDrag(u2RowNow, 'drop', { dataTransfer: chatDt });
  await flushTicks();

  assert.equal(reorderCalls.length, 2);
  const afterChatMove = await service.handleMessage({ type: 'getState' });
  assert.equal(afterChatMove.ok, true);
  assert.equal(afterChatMove.ok && afterChatMove.state?.chatIndex['chat-drag-1']?.projectId, 'u2');
});

test('ContentRuntime optimistically reorders folders, rolls back with error Toast on failure, and keeps native chat drag unassign isolated', async () => {
  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app`, reducedMotion: true });
  const surface = buildGeminiSurface(dom, [
    { id: 'native-chat-1', title: 'Native Chat' },
    { id: 'assigned-chat-1', title: 'Assigned Chat' }
  ]);

  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  activeCleanups.push(() => service.dispose());

  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u1', 'First', 0, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u2', 'Second', 1, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u3', 'Third', 2, false) });
  await service.handleMessage({
    type: 'upsertChatRefs',
    chats: [
      { conversationId: 'native-chat-1', title: 'Native Chat', lastUrl: `${DEFAULT_GEMINI_ORIGIN}/app/native-chat-1` },
      { conversationId: 'assigned-chat-1', title: 'Assigned Chat', lastUrl: `${DEFAULT_GEMINI_ORIGIN}/app/assigned-chat-1` }
    ]
  });
  await service.handleMessage({ type: 'moveChat', conversationId: 'assigned-chat-1', projectId: 'u1' });

  let holdReorderResolve: ((res: BackgroundResponse) => void) | null = null;
  let interceptNextReorder = true;

  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    storageChanged: local.onChanged,
    sendMessage: (message: BackgroundRequest) => {
      if (message.type === 'reorderProjects' && interceptNextReorder) {
        interceptNextReorder = false;
        return new Promise<BackgroundResponse>((resolve) => {
          holdReorderResolve = resolve;
        });
      }
      return service.handleMessage(message);
    }
  });
  activeCleanups.push(() => runtime.dispose());

  await runtime.start();
  await flushTicks(40);

  const panelHost = dom.document.getElementById('gemini-projects-host')!;
  const overlayHost = dom.document.getElementById('gemini-projects-overlay')!;
  const panelRoot = panelHost.shadowRoot!.getElementById('gp-panel-root')!;
  const overlayLayer = overlayHost.shadowRoot!.getElementById('gp-overlay-layer')!;

  assert.deepEqual(getRenderedProjectIds(panelRoot), ['u1', 'u2', 'u3']);

  // 1. Dragging a folder over native Chats must NOT highlight unassign zone
  assignProjectRects(panelRoot);
  const u1Row = panelRoot.querySelector('.gp-project[data-gp-project-id="u1"] .gp-project-row')!;
  dispatchDrag(u1Row, 'dragstart');
  const overNative = dispatchDrag(surface.list, 'dragover');
  assert.equal(overNative.defaultPrevented, false);
  assert.equal(surface.list.getAttribute('data-gp-drop-unassign'), null);
  dispatchDrag(u1Row, 'dragend');

  // 2. Drag u3 before u1: verify optimistic update BEFORE background responds, then fail -> rollback + error Toast
  assignProjectRects(panelRoot);
  const u3Row = panelRoot.querySelector('.gp-project[data-gp-project-id="u3"] .gp-project-row')!;
  dispatchDrag(u3Row, 'dragstart');
  dispatchDrag(u1Row, 'dragover', { clientY: u1Row.getBoundingClientRect().top + 4 });
  dispatchDrag(u1Row, 'drop', { clientY: u1Row.getBoundingClientRect().top + 4 });

  // Optimistically updated immediately before background reply
  assert.deepEqual(getRenderedProjectIds(panelRoot), ['u3', 'u1', 'u2']);
  assert.deepEqual(
    sortedProjects(runtime.getStateSnapshot().projects).map((p) => p.id),
    ['u3', 'u1', 'u2']
  );
  assert.ok(holdReorderResolve, 'reorderProjects message should be in flight');

  // Fail the background request -> rollback DOM & state + show error Toast
  holdReorderResolve!({ ok: false, error: 'Simulated storage failure' });
  await flushTicks(30);

  assert.deepEqual(getRenderedProjectIds(panelRoot), ['u1', 'u2', 'u3']);
  assert.deepEqual(
    sortedProjects(runtime.getStateSnapshot().projects).map((p) => p.id),
    ['u1', 'u2', 'u3']
  );
  const toast = overlayLayer.querySelector('.gp-toast')!;
  assert.equal(toast.dataset.gpMotionState, 'open');
  assert.ok(toast.textContent.includes('Could not reorder projects'));

  // 3. Successful reorder persists end-to-end through real background service
  assignProjectRects(panelRoot);
  const u3RowAgain = panelRoot.querySelector('.gp-project[data-gp-project-id="u3"] .gp-project-row')!;
  const u1RowAgain = panelRoot.querySelector('.gp-project[data-gp-project-id="u1"] .gp-project-row')!;
  dispatchDrag(u3RowAgain, 'dragstart');
  dispatchDrag(u1RowAgain, 'dragover', { clientY: u1RowAgain.getBoundingClientRect().top + 4 });
  dispatchDrag(u1RowAgain, 'drop', { clientY: u1RowAgain.getBoundingClientRect().top + 4 });
  await flushTicks(30);

  assert.deepEqual(getRenderedProjectIds(panelRoot), ['u3', 'u1', 'u2']);
  const stored = await service.handleMessage({ type: 'getState' });
  assert.equal(stored.ok, true);
  assert.deepEqual(
    sortedProjects(stored.ok && stored.state ? stored.state.projects : []).map((p) => p.id),
    ['u3', 'u1', 'u2']
  );

  // 4. Native chat drag into folder + project chat drag back to native Chats still work end-to-end
  const nativeRow = surface.rows[0].row;
  const nativeDt = createFakeDataTransfer();
  dispatchDrag(nativeRow, 'dragstart', { dataTransfer: nativeDt });
  const u2Row = panelRoot.querySelector('.gp-project[data-gp-project-id="u2"] .gp-project-row')!;
  dispatchDrag(u2Row, 'dragover', { dataTransfer: nativeDt });
  assert.equal(u2Row.classList.contains('gp-drop-target'), true);
  dispatchDrag(u2Row, 'drop', { dataTransfer: nativeDt });
  await flushTicks(30);

  assert.equal(runtime.getStateSnapshot().chatIndex.get('native-chat-1')?.projectId, 'u2');

  // Expand u1 and drag assigned-chat-1 back to native Chats list to unassign
  u1RowAgain.click();
  await flushTicks(20);
  const assignedChatRow = panelRoot.querySelector('.gp-chat-row[data-gp-chat-id="assigned-chat-1"]')!;
  dispatchDrag(assignedChatRow, 'dragstart');
  const unassignOver = dispatchDrag(surface.list, 'dragover');
  assert.equal(unassignOver.defaultPrevented, true);
  assert.equal(surface.list.getAttribute('data-gp-drop-unassign'), 'true');
  dispatchDrag(surface.list, 'drop');
  await flushTicks(30);

  assert.equal(runtime.getStateSnapshot().chatIndex.get('assigned-chat-1')?.projectId, null);
});
