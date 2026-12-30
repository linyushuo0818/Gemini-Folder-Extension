import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundService as createRawBackgroundService } from '../src/background/service';
import type { StorageAreaLike } from '../src/background/cloudSync';
import { GoogleDriveSyncClient } from '../src/background/googleDriveSync';
import { createContentRuntime } from '../src/content/runtime/contentRuntime';
import type { StorageChangedEventLike } from '../src/content/prompts/store';
import { createProjectsPanel, PROJECT_DRAG_MIME } from '../src/content/ui/projectsPanel';
import { sortedProjects } from '../src/content/ui/projectList';
import { getScopeKeySet } from '../src/shared/accountScope';
import { validateBackup } from '../src/shared/backup';
import {
  computeSnapshotHash,
  createDefaultSyncStatus,
  createEmptyTombstones,
  DRIVE_ACCOUNT_SYNC_FILENAME,
  extractSyncSnapshot,
  mergeSyncData
} from '../src/shared/sync';
import type {
  BackgroundRequest,
  BackgroundResponse,
  ChatRef,
  Project,
  ProjectReorderIntent,
  RuntimeState,
  StoredState
} from '../src/shared/types';
import {
  addElement,
  createDomFixture,
  DEFAULT_GEMINI_ORIGIN,
  FixtureElement,
  FixtureEvent,
  FixtureKeyboardEvent,
  FixtureMouseEvent,
  FixturePointerEvent,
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

const DEFAULT_TEST_EMAIL = 'test@example.com';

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

function buildGeminiSurface(dom: ReturnType<typeof createDomFixture>, chats: { id: string; title: string }[]) {
  const accountBar = addElement(dom.body, 'div', { id: 'gb' });
  addElement(accountBar, 'a', {
    href: 'https://accounts.google.com/SignOutOptions?hl=en',
    'aria-label': `Google Account: Test User (${DEFAULT_TEST_EMAIL})`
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

  return { sidebar, section, list, rows };
}

class InMemoryDriveServer {
  readonly files = new Map<string, { id: string; name?: string; content: string; version: number; modifiedTime: string }>();
  uploadCount = 0;

  createClient(local: StorageAreaLike, now: () => number): GoogleDriveSyncClient {
    return new GoogleDriveSyncClient({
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
          return new Response(JSON.stringify({ user: { emailAddress: DEFAULT_TEST_EMAIL } }), { status: 200 });
        }
        if (url.includes('/drive/v3/files?spaces=appDataFolder') && method === 'GET') {
          const parsed = new URL(url);
          const q = parsed.searchParams.get('q') ?? '';
          const nameMatch = /name='([^']+)'/.exec(q);
          const requestedName = nameMatch?.[1] ?? null;
          const matched = Array.from(this.files.values()).filter((f) => {
            const fileName = f.name ?? DRIVE_ACCOUNT_SYNC_FILENAME;
            return !requestedName || fileName === requestedName;
          });
          return new Response(
            JSON.stringify({
              files: matched.map((f) => ({
                id: f.id,
                name: f.name ?? DRIVE_ACCOUNT_SYNC_FILENAME,
                modifiedTime: f.modifiedTime,
                version: String(f.version),
                headRevisionId: `rev-${f.version}`
              }))
            }),
            { status: 200 }
          );
        }
        if (url.includes('/upload/drive/v3/files?uploadType=multipart') && method === 'POST') {
          this.uploadCount += 1;
          const body = String(init?.body ?? '');
          const metaNameMatch = /"name"\s*:\s*"([^"]+)"/.exec(body);
          const fileName = metaNameMatch?.[1] ?? DRIVE_ACCOUNT_SYNC_FILENAME;
          const parts = body.split('\r\n\r\n');
          const jsonBody = (parts[parts.length - 1] ?? '').split('\r\n--')[0];
          const id = `drive-file-${this.uploadCount}`;
          const entry = {
            id,
            name: fileName,
            content: jsonBody,
            version: 1,
            modifiedTime: new Date(now()).toISOString()
          };
          this.files.set(id, entry);
          return new Response(
            JSON.stringify({
              id,
              name: entry.name,
              modifiedTime: entry.modifiedTime,
              version: String(entry.version),
              headRevisionId: `rev-${entry.version}`
            }),
            { status: 200 }
          );
        }
        const patchMatch = /\/upload\/drive\/v3\/files\/([^?]+)\?uploadType=media/.exec(url);
        if (patchMatch && method === 'PATCH') {
          this.uploadCount += 1;
          const id = decodeURIComponent(patchMatch[1]);
          const existing = this.files.get(id);
          if (!existing) return new Response('', { status: 404 });
          const next = {
            id,
            name: existing.name ?? DRIVE_ACCOUNT_SYNC_FILENAME,
            content: String(init?.body ?? ''),
            version: existing.version + 1,
            modifiedTime: new Date(now()).toISOString()
          };
          this.files.set(id, next);
          return new Response(
            JSON.stringify({
              id,
              name: next.name,
              modifiedTime: next.modifiedTime,
              version: String(next.version),
              headRevisionId: `rev-${next.version}`
            }),
            { status: 200 }
          );
        }
        const readMatch = /\/drive\/v3\/files\/([^?]+)\?alt=media/.exec(url);
        if (readMatch && method === 'GET') {
          const id = decodeURIComponent(readMatch[1]);
          const existing = this.files.get(id);
          if (!existing) return new Response('', { status: 404 });
          return new Response(existing.content, { status: 200 });
        }
        const deleteMatch = /\/drive\/v3\/files\/([^?]+)$/.exec(url);
        if (deleteMatch && method === 'DELETE') {
          const id = decodeURIComponent(deleteMatch[1]);
          this.files.delete(id);
          return new Response(null, { status: 204 });
        }
        return new Response('', { status: 404 });
      }) as typeof fetch
    });
  }
}

const activeCleanups: (() => void)[] = [];

afterEach(() => {
  while (activeCleanups.length > 0) {
    activeCleanups.pop()?.();
  }
  restoreDomGlobals();
});

test('background reorderProject persists sparse single-item sort updates without mutating content updatedAt, handles invalid/no-op/tied cases, and pushes cloud sync', async () => {
  const local = new InMemoryStorageArea();
  const server = new InMemoryDriveServer();
  let clock = 1_700_000_000_000;
  const now = () => {
    clock += 100;
    return clock;
  };
  const service = createBackgroundService({
    local,
    drive: server.createClient(local, now),
    now,
    debounceMs: 10
  });
  activeCleanups.push(() => service.dispose());

  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('p1', 'Pinned One', 100, true) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('p2', 'Pinned Two', 200, true) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u1', 'Work', 100, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u2', 'Study', 200, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u3', 'Travel', 300, false) });

  assert.equal((await service.handleMessage({ type: 'connectGoogleDrive' })).ok, true);
  await service.flushSync();
  const uploadsAfterConnect = server.uploadCount;

  const beforeState = (await service.handleMessage({ type: 'getState' })).state!;
  const contentUpdatedBefore = new Map(beforeState.projects.map((p) => [p.id, p.updatedAt]));

  // Reject invalid protocol payloads
  const badIdRes = await service.handleMessage({
    type: 'reorderProject',
    projectId: '__proto__',
    targetProjectId: 'u1',
    position: 'before',
    pinnedGroup: false
  });
  assert.equal(badIdRes.ok, false);
  const badPosRes = await service.handleMessage({
    type: 'reorderProject',
    projectId: 'u3',
    targetProjectId: 'u1',
    position: 'inside' as unknown as 'before',
    pinnedGroup: false
  });
  assert.equal(badPosRes.ok, false);
  const badGroupRes = await service.handleMessage({
    type: 'reorderProject',
    projectId: 'u3',
    targetProjectId: 'u1',
    position: 'before',
    pinnedGroup: 'false' as unknown as boolean
  });
  assert.equal(badGroupRes.ok, false);

  // Cross-group, stale pinnedGroup, & missing ID requests are no-ops without storage writes or uploads
  const setCountBeforeInvalid = local.setCount;
  const crossGroupRes = await service.handleMessage({
    type: 'reorderProject',
    projectId: 'p2',
    targetProjectId: 'u1',
    position: 'before',
    pinnedGroup: true
  });
  assert.equal(crossGroupRes.ok, true);
  // Stale unpinned intent targeting projects that are now both pinned must be ignored
  const staleGroupRes = await service.handleMessage({
    type: 'reorderProject',
    projectId: 'p2',
    targetProjectId: 'p1',
    position: 'before',
    pinnedGroup: false
  });
  assert.equal(staleGroupRes.ok, true);
  const missingRes = await service.handleMessage({
    type: 'reorderProject',
    projectId: 'missing',
    targetProjectId: 'u1',
    position: 'before',
    pinnedGroup: false
  });
  assert.equal(missingRes.ok, true);
  assert.equal(local.setCount, setCountBeforeInvalid);

  // Move u3 between u1 and u2 (before u2) -> only u3 gets updated sortIndex & sortUpdatedAt; content updatedAt never changes
  const moveRes = await service.handleMessage({
    type: 'reorderProject',
    projectId: 'u3',
    targetProjectId: 'u2',
    position: 'before',
    pinnedGroup: false
  });
  assert.equal(moveRes.ok, true);
  assert.ok(moveRes.ok && moveRes.state);

  const afterMove = new Map(moveRes.state.projects.map((p) => [p.id, p]));
  assert.deepEqual(sortedProjects(moveRes.state.projects).map((p) => p.id), ['p1', 'p2', 'u1', 'u3', 'u2']);
  for (const p of moveRes.state.projects) {
    assert.equal(p.updatedAt, contentUpdatedBefore.get(p.id), `content updatedAt of ${p.id} must never be mutated by reorder`);
  }
  assert.equal(afterMove.get('u1')!.sortIndex, 100);
  assert.equal(afterMove.get('u1')!.sortUpdatedAt, undefined);
  assert.equal(afterMove.get('u2')!.sortIndex, 200);
  assert.equal(afterMove.get('u2')!.sortUpdatedAt, undefined);
  assert.equal(afterMove.get('u3')!.sortIndex, 150);
  assert.ok((afterMove.get('u3')!.sortUpdatedAt ?? 0) > 0);
  assert.equal(afterMove.get('p1')!.pinnedSortIndex, undefined);
  assert.equal(afterMove.get('p2')!.pinnedSortIndex, undefined);

  await service.flushSync();
  assert.equal(server.uploadCount, uploadsAfterConnect + 1);

  // Verify persisted across fresh service restart
  const reloadedService = createBackgroundService({ local });
  activeCleanups.push(() => reloadedService.dispose());
  const reloadedState = (await reloadedService.handleMessage({ type: 'getState' })).state!;
  assert.deepEqual(sortedProjects(reloadedState.projects).map((p) => p.id), ['p1', 'p2', 'u1', 'u3', 'u2']);

  // No-op move (u3 is already right before u2) skips disk write and cloud sync upload
  const setCountBeforeNoop = local.setCount;
  const noopRes = await service.handleMessage({
    type: 'reorderProject',
    projectId: 'u3',
    targetProjectId: 'u2',
    position: 'before',
    pinnedGroup: false
  });
  assert.equal(noopRes.ok, true);
  await service.flushSync();
  assert.equal(local.setCount, setCountBeforeNoop);
  assert.equal(server.uploadCount, uploadsAfterConnect + 1);
  const scopeRes = await service.handleMessage({ type: 'resolveAccountScope' });
  assert.equal(scopeRes.ok, true);
  assert.ok(scopeRes.scopeKey);
  const scopeKeys = getScopeKeySet(scopeRes.scopeKey);
  assert.ok(local.data[scopeKeys.projectsKey]);
  assert.ok(local.data[scopeKeys.syncMetaKey]);
});

test('pinned group reorder uses independent pinnedSortIndex so unpinning restores exact original unpinned position without sortIndex collision', async () => {
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  activeCleanups.push(() => service.dispose());

  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u1', 'One', 100, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u2', 'Two', 200, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u3', 'Three', 300, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u4', 'Four', 400, false) });

  // Pin u2 and u4
  assert.equal((await service.handleMessage({ type: 'setProjectPinned', projectId: 'u2', isPinned: true })).ok, true);
  assert.equal((await service.handleMessage({ type: 'setProjectPinned', projectId: 'u4', isPinned: true })).ok, true);
  let state = (await service.handleMessage({ type: 'getState' })).state!;
  assert.deepEqual(sortedProjects(state.projects).map((p) => p.id), ['u2', 'u4', 'u1', 'u3']);

  // Reorder pinned group: move u4 before u2
  const pinnedMove = await service.handleMessage({
    type: 'reorderProject',
    projectId: 'u4',
    targetProjectId: 'u2',
    position: 'before',
    pinnedGroup: true
  });
  assert.equal(pinnedMove.ok, true);
  state = pinnedMove.state!;
  assert.deepEqual(sortedProjects(state.projects).map((p) => p.id), ['u4', 'u2', 'u1', 'u3']);

  const u4AfterPinnedMove = state.projects.find((p) => p.id === 'u4')!;
  assert.equal(u4AfterPinnedMove.sortIndex, 400, 'pinned reorder must preserve base unpinned sortIndex');
  assert.ok(typeof u4AfterPinnedMove.pinnedSortIndex === 'number' && u4AfterPinnedMove.pinnedSortIndex < 200);
  assert.ok((u4AfterPinnedMove.pinnedSortUpdatedAt ?? 0) > 0);

  // Backup export & strict validateBackup preserve pinnedSortIndex and remain backward-compatible with legacy backups
  const exported = await service.handleMessage({ type: 'exportBackupSnapshot' });
  assert.equal(exported.ok, true);
  const validated = validateBackup({
    version: 1,
    exportedAt: new Date().toISOString(),
    projects: exported.backupSnapshot!.projects,
    prompts: null
  });
  assert.equal(validated.projects!.projects.find((p) => p.id === 'u4')!.pinnedSortIndex, u4AfterPinnedMove.pinnedSortIndex);

  // Legacy backup without pinnedSortIndex / sortUpdatedAt still validates cleanly
  const legacyValidated = validateBackup({
    version: 1,
    exportedAt: new Date().toISOString(),
    projects: {
      schemaVersion: 1,
      projects: [makeProject('legacy1', 'Legacy', 50, true)],
      chatIndex: {},
      uiPrefs: { projectsCollapsed: false }
    },
    prompts: null
  });
  assert.equal(legacyValidated.projects!.projects[0].sortIndex, 50);

  // Unpin u4 -> returns to its exact original position after u3 (sortIndex 400, no collision with u1/u3)
  state = (await service.handleMessage({ type: 'setProjectPinned', projectId: 'u4', isPinned: false })).state!;
  assert.deepEqual(sortedProjects(state.projects).map((p) => p.id), ['u2', 'u1', 'u3', 'u4']);

  // Unpin u2 -> returns to its exact original position between u1 and u3
  state = (await service.handleMessage({ type: 'setProjectPinned', projectId: 'u2', isPinned: false })).state!;
  assert.deepEqual(sortedProjects(state.projects).map((p) => p.id), ['u1', 'u2', 'u3', 'u4']);
  assert.deepEqual(sortedProjects(state.projects).map((p) => p.sortIndex), [100, 200, 300, 400]);
});

test('unpinned fallback rebalance preserves pinned projects relative base position when unpinned later', async () => {
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  activeCleanups.push(() => service.dispose());

  // Timestamp-scale base sortIndex with p1 pinned between u1 and tied u2/u3
  const base = 1_700_000_000_000;
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u1', 'One', base + 100, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('p1', 'Pinned Mid', base + 200, true) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u2', 'Two', base + 300, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u3', 'Three', base + 300, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u4', 'Four', base + 400, false) });

  const beforeP1UpdatedAt = (await service.handleMessage({ type: 'getState' })).state!.projects.find((p) => p.id === 'p1')!.updatedAt;

  // Move u4 between tied u2 and u3 (before u3) -> triggers global base sortIndex rebalance
  const rebalanced = await service.handleMessage({
    type: 'reorderProject',
    projectId: 'u4',
    targetProjectId: 'u3',
    position: 'before',
    pinnedGroup: false
  });
  assert.equal(rebalanced.ok, true);
  assert.deepEqual(sortedProjects(rebalanced.state!.projects).map((p) => p.id), ['p1', 'u1', 'u2', 'u4', 'u3']);

  const p1After = rebalanced.state!.projects.find((p) => p.id === 'p1')!;
  const u1After = rebalanced.state!.projects.find((p) => p.id === 'u1')!;
  const u2After = rebalanced.state!.projects.find((p) => p.id === 'u2')!;
  assert.equal(p1After.updatedAt, beforeP1UpdatedAt, 'base rebalance must not touch pinned project content updatedAt');
  assert.ok(p1After.sortIndex > u1After.sortIndex && p1After.sortIndex < u2After.sortIndex);

  // Unpin p1 -> returns right between u1 and u2, never dropped to the end
  const afterUnpin = await service.handleMessage({ type: 'setProjectPinned', projectId: 'p1', isPinned: false });
  assert.equal(afterUnpin.ok, true);
  assert.deepEqual(sortedProjects(afterUnpin.state!.projects).map((p) => p.id), ['u1', 'p1', 'u2', 'u4', 'u3']);
});

test('unpinned fallback rebalance snapshots fallback pinnedSortIndex so pinned display order does not flip', async () => {
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  activeCleanups.push(() => service.dispose());

  // p has no explicit pinnedSortIndex (falls back to sortIndex=100); q has explicit pinnedSortIndex=200 -> pinned order is [p, q]
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u0', 'Zero', 50, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('p', 'Pinned Fallback', 100, true) });
  await service.handleMessage({
    type: 'upsertProject',
    editing: false,
    project: { ...makeProject('q', 'Pinned Explicit', 150, true), pinnedSortIndex: 200, pinnedSortUpdatedAt: 5000 }
  });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u1', 'Tied One', 300, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u2', 'Tied Two', 300, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u3', 'Tail', 400, false) });

  const initialState = (await service.handleMessage({ type: 'getState' })).state!;
  assert.deepEqual(sortedProjects(initialState.projects).map((item) => item.id), ['p', 'q', 'u0', 'u1', 'u2', 'u3']);
  const pUpdatedBefore = initialState.projects.find((item) => item.id === 'p')!.updatedAt;

  // Trigger unpinned fallback rebalance (u3 before tied u2) -> p.sortIndex jumps to 1024 (> q.pinnedSortIndex=200),
  // but p.pinnedSortIndex is snapshotted at 100 so pinned order stays [p, q]!
  const res = await service.handleMessage({
    type: 'reorderProject',
    projectId: 'u3',
    targetProjectId: 'u2',
    position: 'before',
    pinnedGroup: false
  });
  assert.equal(res.ok, true);
  assert.deepEqual(sortedProjects(res.state!.projects).map((item) => item.id), ['p', 'q', 'u0', 'u1', 'u3', 'u2']);

  const pAfter = res.state!.projects.find((item) => item.id === 'p')!;
  assert.equal(pAfter.pinnedSortIndex, 100);
  assert.equal(pAfter.sortIndex, 1024);
  assert.equal(pAfter.updatedAt, pUpdatedBefore);
});

test('two-device Drive merge preserves remote rename and deletion when another device reorders on a stale snapshot, and converges deterministically', async () => {
  const server = new InMemoryDriveServer();
  let clock = 1_700_000_000_000;
  const now = () => {
    clock += 100;
    return clock;
  };

  const localA = new InMemoryStorageArea();
  const localB = new InMemoryStorageArea();
  const deviceA = createBackgroundService({ local: localA, drive: server.createClient(localA, now), now, debounceMs: 10 });
  const deviceB = createBackgroundService({ local: localB, drive: server.createClient(localB, now), now, debounceMs: 10 });
  activeCleanups.push(() => {
    deviceA.dispose();
    deviceB.dispose();
  });

  // Seed 3 projects with tied sortIndex=0 on Device A to also exercise fallback rebalance on Device B
  await deviceA.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('pA', 'Alpha', 0, false) });
  await deviceA.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('pB', 'Beta', 0, false) });
  await deviceA.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('pC', 'Gamma', 0, false) });
  await deviceA.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('pD', 'Delta', 100, false) });

  assert.equal((await deviceA.handleMessage({ type: 'connectGoogleDrive' })).ok, true);
  await deviceA.flushSync();
  assert.equal((await deviceB.handleMessage({ type: 'connectGoogleDrive' })).ok, true);
  await deviceB.flushSync();

  // Device A renames pA and deletes pB, then pushes to Drive
  const stateABefore = (await deviceA.handleMessage({ type: 'getState' })).state!;
  const pABefore = stateABefore.projects.find((p) => p.id === 'pA')!;
  await deviceA.handleMessage({
    type: 'upsertProject',
    editing: true,
    project: { ...pABefore, name: 'Alpha Renamed on A' }
  });
  await deviceA.handleMessage({ type: 'deleteProject', projectId: 'pB' });
  await deviceA.flushSync();

  // Device B (on stale snapshot, before syncing A's edits!) reorders pC between tied pA & pB (forcing group rebalance touching pA, pB, pC sortUpdatedAt)
  // and moves pD before pA
  clock += 5_000;
  await deviceB.handleMessage({
    type: 'reorderProject',
    projectId: 'pC',
    targetProjectId: 'pB',
    position: 'before',
    pinnedGroup: false
  });
  await deviceB.handleMessage({
    type: 'reorderProject',
    projectId: 'pD',
    targetProjectId: 'pA',
    position: 'before',
    pinnedGroup: false
  });

  // Now Device B syncs with Drive, and Device A pulls the merged result
  assert.equal((await deviceB.handleMessage({ type: 'syncNow' })).ok, true);
  assert.equal((await deviceA.handleMessage({ type: 'syncNow' })).ok, true);

  const finalA = (await deviceA.handleMessage({ type: 'getState' })).state!;
  const finalB = (await deviceB.handleMessage({ type: 'getState' })).state!;

  // 1. Deleted project pB must NOT be resurrected by Device B's later reorder/rebalance
  assert.equal(finalA.projects.some((p) => p.id === 'pB'), false, 'pB must remain deleted on Device A');
  assert.equal(finalB.projects.some((p) => p.id === 'pB'), false, 'pB must remain deleted on Device B');

  // 2. Device A's rename of pA must NOT be overwritten by Device B's stale reorder
  assert.equal(finalA.projects.find((p) => p.id === 'pA')!.name, 'Alpha Renamed on A');
  assert.equal(finalB.projects.find((p) => p.id === 'pA')!.name, 'Alpha Renamed on A');

  // 3. Device B's reorder of pD before pA survives and both devices converge to identical display order
  assert.deepEqual(sortedProjects(finalA.projects).map((p) => p.id), ['pD', 'pA', 'pC']);
  assert.deepEqual(sortedProjects(finalB.projects).map((p) => p.id), ['pD', 'pA', 'pC']);

  // 4. Three-snapshot associativity & commutativity with identical sortUpdatedAt/pinnedSortUpdatedAt and differing updatedAt
  const emptyPrompts = { prompts: {}, version: 1 as const };
  const snapStateA: StoredState = {
    schemaVersion: 1,
    projects: [
      { ...makeProject('x', 'X-A', 100, true), updatedAt: 10, sortUpdatedAt: 5000, pinnedSortIndex: 10, pinnedSortUpdatedAt: 5000 }
    ],
    chatIndex: {},
    uiPrefs: { projectsCollapsed: false }
  };
  const snapStateB: StoredState = {
    schemaVersion: 1,
    projects: [
      { ...makeProject('x', 'X-B', 200, true), updatedAt: 20, sortUpdatedAt: 5000, pinnedSortIndex: 20, pinnedSortUpdatedAt: 5000 }
    ],
    chatIndex: {},
    uiPrefs: { projectsCollapsed: false }
  };
  const snapStateC: StoredState = {
    schemaVersion: 1,
    projects: [
      { ...makeProject('x', 'X-C', 300, true), updatedAt: 30, sortUpdatedAt: 1000, pinnedSortIndex: 30, pinnedSortUpdatedAt: 1000 }
    ],
    chatIndex: {},
    uiPrefs: { projectsCollapsed: false }
  };
  const allThree = [snapStateA, snapStateB, snapStateC];
  const permutations: [number, number, number][] = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]
  ];
  const mergedOutcomes = permutations.map(([i, j, k]) => {
    const first = mergeSyncData(
      allThree[i],
      emptyPrompts,
      createEmptyTombstones(),
      extractSyncSnapshot(allThree[j], emptyPrompts, createEmptyTombstones(), 6000),
      6000
    );
    const second = mergeSyncData(
      first.state,
      emptyPrompts,
      first.tombstones,
      extractSyncSnapshot(allThree[k], emptyPrompts, createEmptyTombstones(), 6000),
      6000
    );
    return second.state.projects;
  });
  for (let i = 1; i < mergedOutcomes.length; i += 1) {
    assert.deepEqual(mergedOutcomes[i], mergedOutcomes[0], `permutation ${i} must match permutation 0`);
  }
  assert.equal(mergedOutcomes[0][0].name, 'X-C');
  assert.equal(mergedOutcomes[0][0].sortIndex, 200);
  assert.equal(mergedOutcomes[0][0].pinnedSortIndex, 20);

  // 5. Legacy snapshots (both missing sortUpdatedAt): newer content updatedAt wins even with smaller sortIndex
  const legacyOld: StoredState = {
    schemaVersion: 1,
    projects: [{ ...makeProject('leg', 'Old Name', 500, false), updatedAt: 1000 }],
    chatIndex: {},
    uiPrefs: { projectsCollapsed: false }
  };
  const legacyRestored: StoredState = {
    schemaVersion: 1,
    projects: [{ ...makeProject('leg', 'Restored Name', 10, false), updatedAt: 2000 }],
    chatIndex: {},
    uiPrefs: { projectsCollapsed: false }
  };
  const legMergeAB = mergeSyncData(
    legacyOld,
    emptyPrompts,
    createEmptyTombstones(),
    extractSyncSnapshot(legacyRestored, emptyPrompts, createEmptyTombstones(), 3000),
    3000
  );
  const legMergeBA = mergeSyncData(
    legacyRestored,
    emptyPrompts,
    createEmptyTombstones(),
    extractSyncSnapshot(legacyOld, emptyPrompts, createEmptyTombstones(), 3000),
    3000
  );
  assert.equal(legMergeAB.state.projects[0].sortIndex, 10);
  assert.equal(legMergeBA.state.projects[0].sortIndex, 10);
  assert.deepEqual(legMergeAB.state.projects, legMergeBA.state.projects);

  // 6. Three-snapshot merge with tombstones: dead record's sort fields cannot contaminate surviving/deleted result across all 6 orderings
  const tombStateA: StoredState = {
    schemaVersion: 1,
    projects: [
      { ...makeProject('dead', 'Dead Stale', 999, false), updatedAt: 1000, sortUpdatedAt: 9000 },
      { ...makeProject('alive', 'Alive A', 100, false), updatedAt: 1000, sortUpdatedAt: 2000 }
    ],
    chatIndex: {},
    uiPrefs: { projectsCollapsed: false }
  };
  const tombStateB: StoredState = {
    schemaVersion: 1,
    projects: [{ ...makeProject('alive', 'Alive B', 200, false), updatedAt: 1500, sortUpdatedAt: 1500 }],
    chatIndex: {},
    uiPrefs: { projectsCollapsed: false }
  };
  const tombstonesB = { projects: { dead: 1500 }, chats: {}, prompts: {} };
  const tombStateC: StoredState = {
    schemaVersion: 1,
    projects: [
      { ...makeProject('dead', 'Dead Older', 50, false), updatedAt: 1200, sortUpdatedAt: 5000 },
      { ...makeProject('alive', 'Alive C', 300, false), updatedAt: 1200, sortUpdatedAt: 2000 }
    ],
    chatIndex: {},
    uiPrefs: { projectsCollapsed: false }
  };
  const tombTriples = [
    { state: tombStateA, tombstones: createEmptyTombstones() },
    { state: tombStateB, tombstones: tombstonesB },
    { state: tombStateC, tombstones: createEmptyTombstones() }
  ];
  const tombOutcomes = permutations.map(([i, j, k]) => {
    const first = mergeSyncData(
      tombTriples[i].state,
      emptyPrompts,
      tombTriples[i].tombstones,
      extractSyncSnapshot(tombTriples[j].state, emptyPrompts, tombTriples[j].tombstones, 9500),
      9500
    );
    const second = mergeSyncData(
      first.state,
      emptyPrompts,
      first.tombstones,
      extractSyncSnapshot(tombTriples[k].state, emptyPrompts, tombTriples[k].tombstones, 9500),
      9500
    );
    return { projects: second.state.projects, tombstones: second.tombstones };
  });
  for (let i = 1; i < tombOutcomes.length; i += 1) {
    assert.deepEqual(tombOutcomes[i], tombOutcomes[0], `tombstone permutation ${i} must match permutation 0`);
  }
  assert.deepEqual(tombOutcomes[0].projects.map((p) => p.id), ['alive']);
  assert.equal(tombOutcomes[0].tombstones.projects['dead'], 1500);

  // Pairwise tombstone filtering: dead local copy with higher sortUpdatedAt must not contaminate recreated remote copy
  const deadLocal: StoredState = {
    schemaVersion: 1,
    projects: [{ ...makeProject('reborn', 'Old', 999, false), updatedAt: 1000, sortUpdatedAt: 9000 }],
    chatIndex: {},
    uiPrefs: { projectsCollapsed: false }
  };
  const rebornRemote: StoredState = {
    schemaVersion: 1,
    projects: [{ ...makeProject('reborn', 'Reborn', 10, false), updatedAt: 2000, sortUpdatedAt: 2000 }],
    chatIndex: {},
    uiPrefs: { projectsCollapsed: false }
  };
  const rebornMerge = mergeSyncData(
    deadLocal,
    emptyPrompts,
    createEmptyTombstones(),
    extractSyncSnapshot(rebornRemote, emptyPrompts, { projects: { reborn: 1500 }, chats: {}, prompts: {} }, 9500),
    9500
  );
  assert.equal(rebornMerge.state.projects[0].name, 'Reborn');
  assert.equal(rebornMerge.state.projects[0].sortIndex, 10);
  assert.equal(rebornMerge.state.projects[0].sortUpdatedAt, 2000);
});

test('restoreBackup raises sort timestamps above unpulled duplicate Drive files and legacy client writeback preserves pinnedSortIndex', async () => {
  const server = new InMemoryDriveServer();
  let clock = 1_700_000_000_000;
  const now = () => {
    clock += 100;
    return clock;
  };

  // Start clean and connect first so local prevState only has low timestamps (<= 5000)
  const emptyPrompts = { prompts: {}, version: 1 as const };
  const dup1State: StoredState = {
    schemaVersion: 1,
    projects: [
      { ...makeProject('p1', 'One', 100, true), updatedAt: 5000, sortUpdatedAt: 1000, pinnedSortIndex: 100, pinnedSortUpdatedAt: 1000 },
      { ...makeProject('p2', 'Two', 200, true), updatedAt: 5000, sortUpdatedAt: 1000, pinnedSortIndex: 200, pinnedSortUpdatedAt: 1000 }
    ],
    chatIndex: {},
    uiPrefs: { projectsCollapsed: false }
  };
  const snap1 = extractSyncSnapshot(dup1State, emptyPrompts, createEmptyTombstones(), now());
  server.files.set('dup-file-1', {
    id: 'dup-file-1',
    version: 1,
    modifiedTime: new Date(now()).toISOString(),
    content: JSON.stringify({ v: 1, clientId: 'c1', rev: 1, updatedAt: 5000, hash: computeSnapshotHash(snap1), snapshot: snap1 })
  });

  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local, drive: server.createClient(local, now), now, debounceMs: 10 });
  activeCleanups.push(() => service.dispose());

  assert.equal((await service.handleMessage({ type: 'connectGoogleDrive' })).ok, true);
  const localBeforeRestore = (await service.handleMessage({ type: 'getState' })).state!;
  assert.ok(localBeforeRestore.projects.every((p) => (p.sortUpdatedAt ?? 0) <= 5000 && (p.pinnedSortUpdatedAt ?? 0) <= 5000));

  // AFTER connect, inject unpulled duplicate Drive file with lower updatedAt (4000) but MUCH higher sortUpdatedAt & pinnedSortUpdatedAt
  const dup2State: StoredState = {
    schemaVersion: 1,
    projects: [
      { ...makeProject('p1', 'One', 900, true), updatedAt: 4000, sortUpdatedAt: 9_999_999_999_000, pinnedSortIndex: 900, pinnedSortUpdatedAt: 9_999_999_999_500 },
      { ...makeProject('p2', 'Two', 200, true), updatedAt: 4000, sortUpdatedAt: 1000, pinnedSortIndex: 200, pinnedSortUpdatedAt: 1000 }
    ],
    chatIndex: {},
    uiPrefs: { projectsCollapsed: false }
  };
  const snap2 = extractSyncSnapshot(dup2State, emptyPrompts, createEmptyTombstones(), now());
  server.files.set('dup-file-2', {
    id: 'dup-file-2',
    version: 1,
    modifiedTime: new Date(now()).toISOString(),
    content: JSON.stringify({ v: 1, clientId: 'c2', rev: 2, updatedAt: 4000, hash: computeSnapshotHash(snap2), snapshot: snap2 })
  });

  const backupOrder: StoredState = {
    schemaVersion: 1,
    projects: [
      makeProject('p1', 'Restored One', 10, true),
      makeProject('p2', 'Restored Two', 20, true)
    ],
    chatIndex: {},
    uiPrefs: { projectsCollapsed: false }
  };
  const restoreRes = await service.handleMessage({
    type: 'restoreBackup',
    data: { version: 1, exportedAt: new Date(now()).toISOString(), projects: backupOrder, prompts: null }
  });
  assert.equal(restoreRes.ok, true);

  // Subsequent syncNow heals dup-file-2 -> restored order [p1, p2] must stay intact (not reverted by dup-file-2's 9_999_999_999_500)
  assert.equal((await service.handleMessage({ type: 'syncNow' })).ok, true);
  const afterRestoreSync = (await service.handleMessage({ type: 'getState' })).state!;
  assert.deepEqual(sortedProjects(afterRestoreSync.projects).map((p) => p.id), ['p1', 'p2']);
  assert.ok(afterRestoreSync.projects.every((p) => (p.pinnedSortUpdatedAt ?? 0) > 9_999_999_999_500));

  // Now reorder pinned group on new client (p2 before p1) and sync to Drive
  assert.equal(
    (
      await service.handleMessage({
        type: 'reorderProject',
        projectId: 'p2',
        targetProjectId: 'p1',
        position: 'before',
        pinnedGroup: true
      })
    ).ok,
    true
  );
  await service.flushSync();
  const stateWithPinnedOrder = (await service.handleMessage({ type: 'getState' })).state!;
  const p2PinnedIndex = stateWithPinnedOrder.projects.find((p) => p.id === 'p2')!.pinnedSortIndex;
  assert.equal(typeof p2PinnedIndex, 'number');
  assert.deepEqual(sortedProjects(stateWithPinnedOrder.projects).map((p) => p.id), ['p2', 'p1']);

  // Simulate legacy client overwriting Drive file: strips pinnedSortIndex / pinnedSortUpdatedAt / sortUpdatedAt while renaming p2
  const primaryId = Array.from(server.files.keys())[0];
  const existingEntry = server.files.get(primaryId)!;
  const legacySnapshot = {
    projects: stateWithPinnedOrder.projects.map((p) => ({
      id: p.id,
      name: p.id === 'p2' ? 'Renamed By Legacy' : p.name,
      icon: p.icon,
      iconStyle: p.iconStyle,
      isPinned: true,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt + 500,
      sortIndex: p.sortIndex
    })),
    chats: [],
    prompts: [],
    tombstones: createEmptyTombstones()
  };
  server.files.set(primaryId, {
    id: primaryId,
    version: existingEntry.version + 1,
    modifiedTime: new Date(now() + 1000).toISOString(),
    content: JSON.stringify({
      v: 1,
      clientId: 'legacy-client',
      rev: 99,
      updatedAt: now() + 1000,
      hash: computeSnapshotHash(legacySnapshot),
      snapshot: legacySnapshot
    })
  });

  // New client syncs: adopts legacy rename while preserving explicit pinnedSortIndex and writing it back to Drive
  assert.equal((await service.handleMessage({ type: 'syncNow' })).ok, true);
  const afterLegacySync = (await service.handleMessage({ type: 'getState' })).state!;
  const p2Final = afterLegacySync.projects.find((p) => p.id === 'p2')!;
  assert.equal(p2Final.name, 'Renamed By Legacy');
  assert.equal(p2Final.pinnedSortIndex, p2PinnedIndex);
  assert.deepEqual(sortedProjects(afterLegacySync.projects).map((p) => p.id), ['p2', 'p1']);

  const driveAfterHeal = JSON.parse(server.files.get(primaryId)!.content);
  const driveP2 = driveAfterHeal.snapshot.projects.find((p: { id: string }) => p.id === 'p2');
  assert.equal(driveP2.pinnedSortIndex, p2PinnedIndex, 'Drive payload should restore stripped pinnedSortIndex');
});

test('projectsPanel folder drag-and-drop handles real-browser button drag suppression, node invalidation, >450ms hover non-expand, Escape/blur cleanup, and chat drag coexistence', async () => {
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  activeCleanups.push(() => service.dispose());

  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('p1', 'Pin A', 100, true) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('p2', 'Pin B', 200, true) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u1', 'Alpha', 100, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u2', 'Beta', 200, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u3', 'Gamma', 300, false) });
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
  const reorderCalls: ProjectReorderIntent[] = [];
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
    onReorderProject: async (intent) => {
      reorderCalls.push(intent);
      const res = await service.handleMessage({ type: 'reorderProject', ...intent });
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
  latestState = toRuntime(initRes.state!);
  panel.render(latestState);

  const panelRoot = panelShadow.getElementById('gp-panel-root')!;
  assignProjectRects(panelRoot);

  // 1. Draggable attributes & real-browser action button drag suppression:
  // pointerdown on .gp-kebab / .gp-new-chat followed by dragstart dispatched directly on ancestor .gp-project-row
  const u3Project = panelRoot.querySelector('.gp-project[data-gp-project-id="u3"]')!;
  const u3Row = u3Project.querySelector('.gp-project-row')!;
  const u3Kebab = u3Row.querySelector('.gp-kebab')!;
  const u3NewChat = u3Row.querySelector('.gp-new-chat')!;
  assert.equal(u3Row.getAttribute('draggable'), 'true');
  assert.equal(u3NewChat.getAttribute('draggable'), 'false');
  assert.equal(u3Kebab.getAttribute('draggable'), 'false');

  u3Kebab.dispatchEvent(new FixturePointerEvent('pointerdown', { bubbles: true, cancelable: true, composed: true }));
  const kebabAncestorDrag = dispatchDrag(u3Row, 'dragstart');
  assert.equal(kebabAncestorDrag.defaultPrevented, true, 'real-browser dragstart on ancestor .gp-project-row from kebab must be cancelled');
  assert.equal(u3Row.classList.contains('gp-dragging'), false);

  u3NewChat.dispatchEvent(new FixtureMouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true }));
  const newChatAncestorDrag = dispatchDrag(u3Row, 'dragstart');
  assert.equal(newChatAncestorDrag.defaultPrevented, true, 'real-browser dragstart on ancestor .gp-project-row from new-chat button must be cancelled');
  assert.equal(u3Row.classList.contains('gp-dragging'), false);

  // After pointerup/normal click on button, normal row drag still works
  u3Kebab.dispatchEvent(new FixturePointerEvent('pointerdown', { bubbles: true, cancelable: true, composed: true }));
  dom.window.dispatchEvent(new FixturePointerEvent('pointerup', { bubbles: true }));

  // 2. Folder drag over collapsed u2 for >460ms must NOT trigger auto-expand (unlike chat drag)
  const u1Project = panelRoot.querySelector('.gp-project[data-gp-project-id="u1"]')!;
  const u1Row = u1Project.querySelector('.gp-project-row')!;
  const u2Project = panelRoot.querySelector('.gp-project[data-gp-project-id="u2"]')!;
  const u2Row = u2Project.querySelector('.gp-project-row')!;
  const folderDt = createFakeDataTransfer();
  dispatchDrag(u3Row, 'dragstart', { dataTransfer: folderDt });
  assert.equal(folderDt.getData(PROJECT_DRAG_MIME), 'u3');
  assert.equal(u3Row.classList.contains('gp-dragging'), true);

  const overU2 = dispatchDrag(u2Row, 'dragover', { clientY: u2Row.getBoundingClientRect().top + 4, dataTransfer: folderDt });
  assert.equal(overU2.defaultPrevented, true);
  assert.equal(u2Project.classList.contains('gp-project-drop-before'), true);
  assert.equal(u2Row.classList.contains('gp-drop-target'), false);
  await flushTicks(480);
  assert.equal(expandedProjectIds.has('u2'), false, 'folder drag hovering >450ms must not auto-expand collapsed folder');

  // 3. Concurrent replacement AND removal of dragged source node during render immediately clear drag state & drop line
  const renamedProjects = latestState.projects.map((p) => (p.id === 'u3' ? { ...p, name: 'Gamma Renamed' } : p));
  latestState = { ...latestState, projects: renamedProjects };
  panel.render(latestState);
  assert.equal(u2Project.classList.contains('gp-project-drop-before'), false);
  const staleDrop = dispatchDrag(u2Row, 'drop', { clientY: u2Row.getBoundingClientRect().top + 4, dataTransfer: folderDt });
  assert.equal(staleDrop.defaultPrevented, false);
  assert.equal(reorderCalls.length, 0);

  // Also test the removal branch: start dragging u3, then remove u3 from state during render
  assignProjectRects(panelRoot);
  const u3RowForRemoval = panelRoot.querySelector('.gp-project[data-gp-project-id="u3"] .gp-project-row')!;
  dispatchDrag(u3RowForRemoval, 'dragstart', { dataTransfer: folderDt });
  dispatchDrag(u2Row, 'dragover', { clientY: u2Row.getBoundingClientRect().top + 4, dataTransfer: folderDt });
  assert.equal(u2Project.classList.contains('gp-project-drop-before'), true);
  const withoutU3 = latestState.projects.filter((p) => p.id !== 'u3');
  panel.render({ ...latestState, projects: withoutU3 });
  assert.equal(u2Project.classList.contains('gp-project-drop-before'), false);
  const removedDrop = dispatchDrag(u2Row, 'drop', { clientY: u2Row.getBoundingClientRect().top + 4, dataTransfer: folderDt });
  assert.equal(removedDrop.defaultPrevented, false);
  assert.equal(reorderCalls.length, 0);
  // Restore u3 for the remaining assertions
  panel.render(latestState);

  // 4. Drag u3 above u1 -> succeeds and persists
  assignProjectRects(panelRoot);
  const u3RowFresh = panelRoot.querySelector('.gp-project[data-gp-project-id="u3"] .gp-project-row')!;
  dispatchDrag(u3RowFresh, 'dragstart', { dataTransfer: folderDt });
  dispatchDrag(u1Row, 'dragover', { clientY: u1Row.getBoundingClientRect().top + 4, dataTransfer: folderDt });
  assert.equal(u1Project.classList.contains('gp-project-drop-before'), true);
  dispatchDrag(u1Row, 'drop', { clientY: u1Row.getBoundingClientRect().top + 4, dataTransfer: folderDt });
  await flushTicks();

  assert.deepEqual(getRenderedProjectIds(panelRoot), ['p1', 'p2', 'u3', 'u1', 'u2']);
  assert.deepEqual(reorderCalls[0], { projectId: 'u3', targetProjectId: 'u1', position: 'before', pinnedGroup: false });

  // 5. Cross-group drag rejected
  assignProjectRects(panelRoot);
  const p2Row = panelRoot.querySelector('.gp-project[data-gp-project-id="p2"] .gp-project-row')!;
  const u3RowAfter = panelRoot.querySelector('.gp-project[data-gp-project-id="u3"] .gp-project-row')!;
  dispatchDrag(p2Row, 'dragstart');
  const crossOver = dispatchDrag(u3RowAfter, 'dragover', { clientY: u3RowAfter.getBoundingClientRect().top + 4 });
  assert.equal(crossOver.defaultPrevented, false);
  const crossDrop = dispatchDrag(u3RowAfter, 'drop', { clientY: u3RowAfter.getBoundingClientRect().top + 4 });
  assert.equal(crossDrop.defaultPrevented, false);
  assert.equal(reorderCalls.length, 1);

  // 6. Existing chat drag auto-expands after >450ms AND drops into target folder without touching folder order
  const chatRow = panelRoot.querySelector('.gp-chat-row[data-gp-chat-id="chat-drag-1"]')!;
  const chatDt = createFakeDataTransfer();
  dispatchDrag(chatRow, 'dragstart', { dataTransfer: chatDt });
  const u2RowNow = panelRoot.querySelector('.gp-project[data-gp-project-id="u2"] .gp-project-row')!;
  const chatOver = dispatchDrag(u2RowNow, 'dragover', { dataTransfer: chatDt });
  assert.equal(chatOver.defaultPrevented, true);
  assert.equal(u2RowNow.classList.contains('gp-drop-target'), true);
  await flushTicks(480);
  assert.equal(expandedProjectIds.has('u2'), true, 'chat drag hovering >450ms must still auto-expand collapsed folder');

  dispatchDrag(u2RowNow, 'drop', { dataTransfer: chatDt });
  await flushTicks();
  assert.equal(reorderCalls.length, 1);
  assert.equal((await service.handleMessage({ type: 'getState' })).state?.chatIndex['chat-drag-1']?.projectId, 'u2');
});

test('ContentRuntime cross-tab concurrent reorders preserve both groups, pending FIFO queue handles partial failures, and Escape/blur clean up drag state', async () => {
  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app`, reducedMotion: true });
  const surface = buildGeminiSurface(dom, [
    { id: 'native-chat-1', title: 'Native Chat' },
    { id: 'assigned-chat-1', title: 'Assigned Chat' }
  ]);

  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  activeCleanups.push(() => service.dispose());

  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('p1', 'Pin 1', 100, true) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('p2', 'Pin 2', 200, true) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u1', 'First', 100, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u2', 'Second', 200, false) });
  await service.handleMessage({ type: 'upsertProject', editing: false, project: makeProject('u3', 'Third', 300, false) });
  await service.handleMessage({
    type: 'upsertChatRefs',
    chats: [
      { conversationId: 'native-chat-1', title: 'Native Chat', lastUrl: `${DEFAULT_GEMINI_ORIGIN}/app/native-chat-1` },
      { conversationId: 'assigned-chat-1', title: 'Assigned Chat', lastUrl: `${DEFAULT_GEMINI_ORIGIN}/app/assigned-chat-1` }
    ]
  });
  await service.handleMessage({ type: 'moveChat', conversationId: 'assigned-chat-1', projectId: 'u1' });

  const heldReorders: Array<{
    request: Extract<BackgroundRequest, { type: 'reorderProject' }>;
    resolve: (res: BackgroundResponse) => void;
  }> = [];
  let holdReorder = false;

  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    storageChanged: local.onChanged,
    sendMessage: (message: BackgroundRequest) => {
      if (message.type === 'reorderProject' && holdReorder) {
        return new Promise<BackgroundResponse>((resolve) => {
          heldReorders.push({ request: message, resolve });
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

  assert.deepEqual(getRenderedProjectIds(panelRoot), ['p1', 'p2', 'u1', 'u2', 'u3']);

  // 1. Escape and window.blur cleanly clear active folder drag feedback
  assignProjectRects(panelRoot);
  const u3Row = panelRoot.querySelector('.gp-project[data-gp-project-id="u3"] .gp-project-row')!;
  const u1Project = panelRoot.querySelector('.gp-project[data-gp-project-id="u1"]')!;
  const u1Row = u1Project.querySelector('.gp-project-row')!;
  dispatchDrag(u3Row, 'dragstart');
  dispatchDrag(u1Row, 'dragover', { clientY: u1Row.getBoundingClientRect().top + 4 });
  assert.equal(u3Row.classList.contains('gp-dragging'), true);
  assert.equal(u1Project.classList.contains('gp-project-drop-before'), true);
  dom.document.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(u3Row.classList.contains('gp-dragging'), false);
  assert.equal(u1Project.classList.contains('gp-project-drop-before'), false);

  dispatchDrag(u3Row, 'dragstart');
  dispatchDrag(u1Row, 'dragover', { clientY: u1Row.getBoundingClientRect().top + 4 });
  dom.window.dispatchEvent(new FixtureEvent('blur'));
  assert.equal(u3Row.classList.contains('gp-dragging'), false);
  assert.equal(u1Project.classList.contains('gp-project-drop-before'), false);

  // 2. Folder drag over native Chats must NOT highlight unassign zone
  dispatchDrag(u1Row, 'dragstart');
  const overNative = dispatchDrag(surface.list, 'dragover');
  assert.equal(overNative.defaultPrevented, false);
  assert.equal(surface.list.getAttribute('data-gp-drop-unassign'), null);
  dispatchDrag(u1Row, 'dragend');

  // 3. Cross-tab concurrency: Tab B (this runtime) starts dragging unpinned u3 before u1 while held in flight.
  // Before Tab B's request reaches background, Tab A reorders pinned p2 before p1 directly in background (emitting storage.onChanged).
  holdReorder = true;
  assignProjectRects(panelRoot);
  dispatchDrag(u3Row, 'dragstart');
  dispatchDrag(u1Row, 'dragover', { clientY: u1Row.getBoundingClientRect().top + 4 });
  dispatchDrag(u1Row, 'drop', { clientY: u1Row.getBoundingClientRect().top + 4 });

  assert.equal(heldReorders.length, 1);
  assert.deepEqual(getRenderedProjectIds(panelRoot), ['p1', 'p2', 'u3', 'u1', 'u2']);

  // Tab A saves pinned reorder -> local.onChanged fires immediately into Tab B
  const tabARes = await service.handleMessage({
    type: 'reorderProject',
    projectId: 'p2',
    targetProjectId: 'p1',
    position: 'before',
    pinnedGroup: true
  });
  assert.equal(tabARes.ok, true);

  // Tab B MUST immediately show Tab A's pinned order [p2, p1] while preserving its own optimistic unpinned order [u3, u1, u2]
  assert.deepEqual(getRenderedProjectIds(panelRoot), ['p2', 'p1', 'u3', 'u1', 'u2']);

  // Now release Tab B's request to the real background service -> BOTH groups preserved in storage!
  const pendingTabB = heldReorders.shift()!;
  const tabBRealRes = await service.handleMessage(pendingTabB.request);
  pendingTabB.resolve(tabBRealRes);
  await flushTicks(30);

  assert.deepEqual(getRenderedProjectIds(panelRoot), ['p2', 'p1', 'u3', 'u1', 'u2']);
  assert.deepEqual(
    sortedProjects((await service.handleMessage({ type: 'getState' })).state!.projects).map((p) => p.id),
    ['p2', 'p1', 'u3', 'u1', 'u2']
  );

  // 4. Two rapid consecutive reorders with partial failure:
  // Move #1 (u2 before u1) succeeds, Move #2 (u1 before u3) fails -> #1 stays committed, #2 rolls back + error Toast!
  assignProjectRects(panelRoot);
  const u2RowForSeq = panelRoot.querySelector('.gp-project[data-gp-project-id="u2"] .gp-project-row')!;
  const u1RowForSeq = panelRoot.querySelector('.gp-project[data-gp-project-id="u1"] .gp-project-row')!;
  dispatchDrag(u2RowForSeq, 'dragstart');
  dispatchDrag(u1RowForSeq, 'dragover', { clientY: u1RowForSeq.getBoundingClientRect().top + 4 });
  dispatchDrag(u1RowForSeq, 'drop', { clientY: u1RowForSeq.getBoundingClientRect().top + 4 });
  // Optimistic after Move #1: [p2, p1, u3, u2, u1]
  assert.deepEqual(getRenderedProjectIds(panelRoot), ['p2', 'p1', 'u3', 'u2', 'u1']);

  assignProjectRects(panelRoot);
  const u1RowSecond = panelRoot.querySelector('.gp-project[data-gp-project-id="u1"] .gp-project-row')!;
  const u3RowSecond = panelRoot.querySelector('.gp-project[data-gp-project-id="u3"] .gp-project-row')!;
  dispatchDrag(u1RowSecond, 'dragstart');
  dispatchDrag(u3RowSecond, 'dragover', { clientY: u3RowSecond.getBoundingClientRect().top + 4 });
  dispatchDrag(u3RowSecond, 'drop', { clientY: u3RowSecond.getBoundingClientRect().top + 4 });
  // Optimistic after Move #1 + #2: [p2, p1, u1, u3, u2]
  assert.deepEqual(getRenderedProjectIds(panelRoot), ['p2', 'p1', 'u1', 'u3', 'u2']);
  assert.equal(heldReorders.length, 2);

  // Move #1 commits cleanly, Move #2 fails
  const move1 = heldReorders.shift()!;
  const move2 = heldReorders.shift()!;
  move1.resolve(await service.handleMessage(move1.request));
  await flushTicks(20);
  // While Move #2 is still pending, optimistic order still shows Move #2 on top of Move #1
  assert.deepEqual(getRenderedProjectIds(panelRoot), ['p2', 'p1', 'u1', 'u3', 'u2']);

  move2.resolve({ ok: false, error: 'Simulated second reorder failure' });
  await flushTicks(30);

  // Only Move #2 rolled back; Move #1 ([u3, u2, u1]) remains intact!
  assert.deepEqual(getRenderedProjectIds(panelRoot), ['p2', 'p1', 'u3', 'u2', 'u1']);
  const toast = overlayLayer.querySelector('.gp-toast')!;
  assert.equal(toast.dataset.gpMotionState, 'open');
  assert.ok(toast.textContent.includes('Could not reorder projects'));

  // 5. Native chat drag into folder + folder chat drag back to native Chats still work end-to-end
  holdReorder = false;
  const nativeRow = surface.rows[0].row;
  const nativeDt = createFakeDataTransfer();
  dispatchDrag(nativeRow, 'dragstart', { dataTransfer: nativeDt });
  const u2RowTarget = panelRoot.querySelector('.gp-project[data-gp-project-id="u2"] .gp-project-row')!;
  dispatchDrag(u2RowTarget, 'dragover', { dataTransfer: nativeDt });
  assert.equal(u2RowTarget.classList.contains('gp-drop-target'), true);
  dispatchDrag(u2RowTarget, 'drop', { dataTransfer: nativeDt });
  await flushTicks(30);
  assert.equal(runtime.getStateSnapshot().chatIndex.get('native-chat-1')?.projectId, 'u2');

  const u1RowExpand = panelRoot.querySelector('.gp-project[data-gp-project-id="u1"] .gp-project-row')!;
  u1RowExpand.click();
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
