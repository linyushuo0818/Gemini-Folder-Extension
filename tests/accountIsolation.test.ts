import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundService } from '../src/background/service';
import type { StorageAreaLike } from '../src/background/cloudSync';
import { GoogleDriveSyncClient, type IdentityAuthLike } from '../src/background/googleDriveSync';
import { createContentRuntime } from '../src/content/runtime/contentRuntime';
import {
  disposeGeminiResponseFolding,
  initGeminiResponseFolding,
  setResponseFoldingAccountContext
} from '../src/content/gemini/responseFolding';
import { PromptPicker } from '../src/content/prompts/picker';
import { createPromptStore, type StorageChangedEventLike } from '../src/content/prompts/store';
import {
  getScopeKeySet,
  isValidAccountScopeId,
  LEGACY_MIGRATION_STATE_KEY
} from '../src/shared/accountScope';
import { exportAllData, fetchBackupPayload, importData, triggerImport } from '../src/shared/backup';
import { PROMPTS_KEY } from '../src/shared/prompts';
import { RESPONSE_FOLDS_KEY } from '../src/shared/responseFolding';
import { CURRENT_SCHEMA_VERSION, STORAGE_KEY } from '../src/shared/storage';
import {
  computeSnapshotHash,
  createEmptyTombstones,
  DRIVE_ACCOUNT_SYNC_FILENAME,
  DRIVE_AUTH_STORAGE_KEY,
  DRIVE_SYNC_FILENAME,
  type DriveSyncEnvelopeV1,
  SYNC_LOCAL_META_KEY,
  type SyncSnapshot
} from '../src/shared/sync';
import type { BackgroundRequest, BackgroundResponse, Project, StoredState } from '../src/shared/types';
import {
  addElement,
  createDomFixture,
  DEFAULT_GEMINI_ORIGIN,
  FakeMutationObserver,
  FixtureButtonElement,
  FixtureElement,
  FixtureEvent,
  restoreDomGlobals
} from './helpers/domFixture';

function cloneJson<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

class InMemoryStorageArea implements StorageAreaLike {
  readonly data: Record<string, unknown> = {};
  readonly listeners = new Set<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void>();
  failNextSetMatcher: ((items: Record<string, unknown>) => Error | null) | null = null;
  onBeforeGet: ((keys?: string | string[] | Record<string, unknown> | null) => Promise<void> | void) | null = null;

  readonly onChanged: StorageChangedEventLike = {
    addListener: (cb) => {
      this.listeners.add(cb);
    },
    removeListener: (cb) => {
      this.listeners.delete(cb);
    }
  };

  async get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>> {
    if (this.onBeforeGet) {
      await this.onBeforeGet(keys);
    }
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
    if (this.failNextSetMatcher) {
      const err = this.failNextSetMatcher(items);
      if (err) {
        this.failNextSetMatcher = null;
        throw err;
      }
    }
    const changes: Record<string, chrome.storage.StorageChange> = {};
    for (const [k, v] of Object.entries(items)) {
      const oldValue = cloneJson(this.data[k]);
      this.data[k] = cloneJson(v);
      changes[k] = { oldValue, newValue: cloneJson(v) };
    }
    for (const cb of [...this.listeners]) {
      cb(changes, 'local');
    }
  }

  async remove(keys: string | string[]): Promise<void> {
    const list = Array.isArray(keys) ? keys : [keys];
    const changes: Record<string, chrome.storage.StorageChange> = {};
    for (const k of list) {
      const oldValue = cloneJson(this.data[k]);
      delete this.data[k];
      changes[k] = { oldValue, newValue: undefined };
    }
    for (const cb of [...this.listeners]) {
      cb(changes, 'local');
    }
  }
}

interface StoredDriveFile {
  id: string;
  name: string;
  parents: string[];
  createdTime: number;
  modifiedTime: string;
  version: number;
  headRevisionId: string;
  content: string;
}

class MockDriveServer {
  files: StoredDriveFile[] = [];
  validTokens = new Set<string>();
  accountEmail = 'alice@example.com';
  failNextRequests: Array<{ status?: number; throwError?: Error }> = [];
  deleteCalls: string[] = [];
  patchCalls: string[] = [];
  onBeforeRequest: ((info: { method: string; pathname: string; searchParams: URLSearchParams; server: MockDriveServer }) => Promise<void> | void) | null = null;
  private fileSeq = 0;

  seedEnvelope(name: string, snapshot: SyncSnapshot, rev = 1, updatedAt = 1000, createdTime = 1000): StoredDriveFile {
    const env: DriveSyncEnvelopeV1 = {
      v: 1,
      clientId: 'seed-client',
      rev,
      updatedAt,
      hash: computeSnapshotHash(snapshot),
      snapshot
    };
    this.fileSeq += 1;
    const file: StoredDriveFile = {
      id: `drive_file_${this.fileSeq}`,
      name,
      parents: ['appDataFolder'],
      createdTime,
      modifiedTime: `2026-12-01T00:00:0${this.fileSeq}.000Z`,
      version: 1,
      headRevisionId: `rev_${this.fileSeq}_1`,
      content: JSON.stringify(env)
    };
    this.files.push(file);
    return file;
  }

  mutateEnvelope(fileId: string, snapshot: SyncSnapshot, rev: number, updatedAt: number): void {
    const file = this.files.find((f) => f.id === fileId);
    assert.ok(file, `Expected file ${fileId} to exist`);
    const env: DriveSyncEnvelopeV1 = {
      v: 1,
      clientId: 'other-device',
      rev,
      updatedAt,
      hash: computeSnapshotHash(snapshot),
      snapshot
    };
    file.content = JSON.stringify(env);
    file.version += 1;
    file.headRevisionId = `rev_${file.id}_${file.version}`;
    file.modifiedTime = `2026-12-09T00:00:${String(file.version).padStart(2, '0')}.000Z`;
  }

  fetchImpl: typeof fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const method = (init.method || 'GET').toUpperCase();
    if (this.onBeforeRequest) {
      await this.onBeforeRequest({ method, pathname: url.pathname, searchParams: url.searchParams, server: this });
    }
    const fault = this.failNextRequests.shift();
    if (fault?.throwError) throw fault.throwError;
    if (fault?.status) {
      return new Response(JSON.stringify({ error: { code: fault.status } }), { status: fault.status });
    }
    const auth = new Headers(init.headers).get('Authorization') || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    if (!token || !this.validTokens.has(token)) {
      return new Response(JSON.stringify({ error: { code: 401 } }), { status: 401 });
    }

    if (method === 'GET' && url.pathname === '/drive/v3/about') {
      return new Response(JSON.stringify({ user: { emailAddress: this.accountEmail } }), { status: 200 });
    }

    if (method === 'GET' && url.pathname === '/drive/v3/files') {
      const q = url.searchParams.get('q') || '';
      const nameMatch = /name='([^']+)'/.exec(q);
      const targetName = nameMatch ? nameMatch[1] : DRIVE_ACCOUNT_SYNC_FILENAME;
      const matching = [...this.files]
        .filter((f) => f.name === targetName)
        .sort((a, b) => a.createdTime - b.createdTime)
        .map((f) => ({ id: f.id, modifiedTime: f.modifiedTime, version: String(f.version), headRevisionId: f.headRevisionId }));
      return new Response(JSON.stringify({ files: matching }), { status: 200 });
    }

    if (method === 'GET' && url.pathname.startsWith('/drive/v3/files/') && url.searchParams.get('alt') === 'media') {
      const id = decodeURIComponent(url.pathname.slice('/drive/v3/files/'.length));
      const file = this.files.find((f) => f.id === id);
      if (!file) return new Response('{}', { status: 404 });
      return new Response(file.content, { status: 200 });
    }

    if (method === 'POST' && url.pathname === '/upload/drive/v3/files') {
      const ct = new Headers(init.headers).get('Content-Type') || '';
      const boundary = /boundary=([^;]+)/.exec(ct)![1];
      const parts = String(init.body || '').split(`--${boundary}`).filter((p) => p.includes('\r\n\r\n'));
      const meta = JSON.parse(parts[0].split('\r\n\r\n')[1].trim()) as { name: string; parents: string[] };
      const body = parts[1].split('\r\n\r\n')[1].replace(/\r\n$/, '');
      this.fileSeq += 1;
      const file: StoredDriveFile = {
        id: `drive_file_${this.fileSeq}`,
        name: meta.name,
        parents: meta.parents,
        createdTime: Date.now() + this.fileSeq,
        modifiedTime: `2026-12-02T00:00:0${this.fileSeq}.000Z`,
        version: 1,
        headRevisionId: `rev_${this.fileSeq}_1`,
        content: body
      };
      this.files.push(file);
      return new Response(JSON.stringify({ id: file.id, modifiedTime: file.modifiedTime, version: String(file.version), headRevisionId: file.headRevisionId }), { status: 200 });
    }

    if (method === 'PATCH' && url.pathname.startsWith('/upload/drive/v3/files/')) {
      const id = decodeURIComponent(url.pathname.slice('/upload/drive/v3/files/'.length));
      this.patchCalls.push(id);
      const file = this.files.find((f) => f.id === id);
      if (!file) return new Response('{}', { status: 404 });
      file.content = String(init.body || '');
      file.version += 1;
      file.headRevisionId = `rev_${file.id}_${file.version}`;
      file.modifiedTime = `2026-12-03T00:00:${String(file.version).padStart(2, '0')}.000Z`;
      return new Response(JSON.stringify({ id: file.id, modifiedTime: file.modifiedTime, version: String(file.version), headRevisionId: file.headRevisionId }), { status: 200 });
    }

    if (method === 'DELETE' && url.pathname.startsWith('/drive/v3/files/')) {
      const id = decodeURIComponent(url.pathname.slice('/drive/v3/files/'.length));
      this.deleteCalls.push(id);
      this.files = this.files.filter((f) => f.id !== id);
      return new Response(null, { status: 204 });
    }

    return new Response('Not found', { status: 404 });
  };
}

function createIdentity(server: MockDriveServer): IdentityAuthLike {
  let seq = 0;
  return {
    getRedirectURL: () => 'https://testext.chromiumapp.org/',
    launchWebAuthFlow: async ({ url }) => {
      const parsed = new URL(url);
      const state = parsed.searchParams.get('state')!;
      const redirectUri = parsed.searchParams.get('redirect_uri')!;
      seq += 1;
      const token = `tok_${seq}`;
      server.validTokens.add(token);
      return `${redirectUri}#access_token=${token}&token_type=Bearer&expires_in=3600&state=${encodeURIComponent(state)}`;
    }
  };
}

function makeProject(id: string, name: string, ts = 1000, sortIndex = 0): Project {
  return {
    id,
    name,
    icon: 'coding',
    iconStyle: 'duotone',
    isPinned: false,
    createdAt: ts,
    updatedAt: ts,
    sortIndex
  };
}

function flushTicks(ms = 30): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildAccountGeminiSurface(
  dom: ReturnType<typeof createDomFixture>,
  chats: Array<{ id: string; title: string; hrefPrefix?: string }>,
  email: string | null
) {
  const accountBar = addElement(dom.body, 'div', { id: 'gb' });
  const accountAnchor = email
    ? addElement(accountBar, 'a', {
        href: 'https://accounts.google.com/SignOutOptions?hl=en',
        'aria-label': `Google Account: User (${email})`
      })
    : null;

  const sideNav = addElement(dom.body, 'div', { 'data-test-id': 'side-nav' });
  const sidebar = addElement(sideNav, 'nav', { 'aria-label': 'Navigation' });
  sidebar.setBoundingClientRect({ left: 0, top: 0, width: 280, height: 860 });

  const newChatBtn = addElement(sidebar, 'a', { 'data-test-id': 'new-chat-button', href: '/app' }, 'New chat');
  newChatBtn.setBoundingClientRect({ left: 12, top: 16, width: 220, height: 36 });

  const section = addElement(sidebar, 'section');
  addElement(section, 'h2', {}, 'All');
  const list = addElement(section, 'nav', { 'aria-label': 'Recent chats' });
  list.setBoundingClientRect({ left: 0, top: 80, width: 260, height: 700 });

  const rows = chats.map(({ id, title, hrefPrefix = '/app/' }) => {
    const row = addElement(list, 'div', { 'data-test-id': 'conversation' });
    row.setBoundingClientRect({ left: 0, top: 100, width: 240, height: 36 });
    const link = addElement(row, 'a', { href: `${hrefPrefix}${id}` });
    addElement(link, 'span', { class: 'title-text' }, title);
    const kebab = addElement(row, 'button', { 'data-test-id': 'actions-menu-button', 'aria-label': 'More options' }, '⋮');
    kebab.setBoundingClientRect({ left: 210, top: 104, width: 24, height: 24 });
    return { id, row, link, kebab };
  });

  const main = addElement(dom.body, 'main');
  const form = addElement(main, 'form');
  form.setBoundingClientRect({ left: 320, top: 760, width: 680, height: 80 });
  const composer = addElement(form, 'div', { role: 'textbox', contenteditable: 'true' });
  composer.setBoundingClientRect({ left: 330, top: 770, width: 660, height: 60 });

  return { accountBar, accountAnchor, sidebar, list, rows, main, form, composer };
}

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  restoreDomGlobals();
});

test('1. Automatic per-account isolation keeps HMAC-scoped data private, fails closed without email, and renders zero extra subtitle/switches', async () => {
  const local = new InMemoryStorageArea();
  const session = new InMemoryStorageArea();
  const service = createBackgroundService({ local, session });
  cleanups.push(() => service.dispose());

  // Missing detectedEmail fails closed on scoped mutations and reads
  const unconfirmed = await service.handleMessage({ type: 'getState' });
  assert.equal(unconfirmed.ok, false);

  const scopeA = await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'alice@example.com' });
  const scopeB = await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'bob@example.com' });
  assert.equal(scopeA.ok, true);
  assert.equal(scopeB.ok, true);
  assert.ok(scopeA.scopeKey && isValidAccountScopeId(scopeA.scopeKey));
  assert.ok(scopeB.scopeKey && isValidAccountScopeId(scopeB.scopeKey));
  assert.notEqual(scopeA.scopeKey, scopeB.scopeKey);

  await service.handleMessage({
    type: 'upsertProject',
    detectedEmail: 'alice@example.com',
    project: makeProject('p-alice', 'Alice Work', 100),
    editing: false
  });
  await service.handleMessage({
    type: 'upsertProject',
    detectedEmail: 'bob@example.com',
    project: makeProject('p-bob', 'Bob Personal', 200),
    editing: false
  });

  // Storage keys must never contain plaintext emails
  for (const key of Object.keys(local.data)) {
    assert.equal(key.includes('alice@example.com'), false, `Key leaked email: ${key}`);
    assert.equal(key.includes('bob@example.com'), false, `Key leaked email: ${key}`);
  }

  // Exported backup contains only Alice's projects and zero plaintext email
  const backup = await fetchBackupPayload({
    detectedEmail: 'alice@example.com',
    sendMessage: (msg) => service.handleMessage(msg)
  });
  const backupJson = JSON.stringify(backup);
  assert.equal(backupJson.includes('Alice Work'), true);
  assert.equal(backupJson.includes('Bob Personal'), false);
  assert.equal(backupJson.includes('alice@example.com'), false);

  // Normal confirmed UI renders cleanly with zero subtitle or mode-switch clutter
  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app`, reducedMotion: true });
  buildAccountGeminiSurface(dom, [{ id: 'chat-a1', title: 'Alice Chat' }], 'alice@example.com');
  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged
  });
  cleanups.push(() => runtime.dispose());
  await runtime.start();
  await flushTicks();
  runtime.rescanNow();

  const panelShadow = dom.document.getElementById('gemini-projects-host')!.shadowRoot!;
  const overlayShadow = dom.document.getElementById('gemini-projects-overlay')!.shadowRoot!;
  assert.equal(panelShadow.querySelector('[data-gp-account-status]'), null);
  assert.equal(panelShadow.textContent.includes('alice@example.com'), false, 'Normal panel must not show account subtitle');

  // Open section menu and verify zero mode/shared switches exist
  panelShadow.querySelector<FixtureButtonElement>('[data-gp-action="section-menu"]')!.click();
  const menuText = overlayShadow.querySelector('.gp-section-menu')!.textContent;
  assert.equal(menuText.includes('Separate accounts'), false);
  assert.equal(menuText.includes('Shared'), false);
  assert.equal(menuText.includes('Import'), false);
});

test('2. Legacy unbucketed local data is claimed once atomically by the first confirmed account and never copied to a second account', async () => {
  const local = new InMemoryStorageArea();
  const legacyState: StoredState = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    projects: [makeProject('p-legacy', 'Legacy Folder', 500)],
    chatIndex: {
      'c-legacy': {
        conversationId: 'c-legacy',
        title: 'Old Chat',
        projectId: 'p-legacy',
        updatedAt: 500,
        lastUrl: `${DEFAULT_GEMINI_ORIGIN}/app/c-legacy`
      }
    },
    uiPrefs: { projectsCollapsed: false, iconMotionEnabled: true }
  };
  local.data[STORAGE_KEY] = legacyState;
  local.data[PROMPTS_KEY] = {
    version: 1,
    prompts: {
      'pr-legacy': { id: 'pr-legacy', title: 'Old Prompt', content: 'Hello', createdAt: 500, updatedAt: 500, usageCount: 2, lastUsedAt: 600 }
    }
  };
  local.data[RESPONSE_FOLDS_KEY] = { 'c-legacy::id:resp-1': 1 };
  local.data[SYNC_LOCAL_META_KEY] = { enabled: true, clientId: 'old-client', lastSyncedRev: 3, lastSyncedHash: 'abcd', lastSyncedAt: 500, tombstones: createEmptyTombstones(), status: { enabled: true, available: true, state: 'synced', lastSyncedAt: 500 } };
  local.data[DRIVE_AUTH_STORAGE_KEY] = { accessToken: 'stale-legacy-token', expiresAt: 9_999_999_999_999, loginHint: 'other@example.com' };

  const service = createBackgroundService({ local });
  cleanups.push(() => service.dispose());

  // Concurrent initial requests from Alice and Bob: only the first winner claims legacy data once
  const [resA, resB] = await Promise.all([
    service.handleMessage({ type: 'getState', detectedEmail: 'alice@example.com' }),
    service.handleMessage({ type: 'getState', detectedEmail: 'bob@example.com' })
  ]);
  assert.equal(resA.ok, true);
  assert.equal(resB.ok, true);

  const migrationMarker = local.data[LEGACY_MIGRATION_STATE_KEY] as { status: string; claimedByScopeId: string };
  assert.equal(migrationMarker.status, 'claimed');

  const aliceScope = (await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'alice@example.com' })).scopeKey!;
  const bobScope = (await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'bob@example.com' })).scopeKey!;

  // Exactly one account claimed legacy projects, prompts, and folds
  const winnerEmail = migrationMarker.claimedByScopeId === aliceScope ? 'alice@example.com' : 'bob@example.com';
  const loserEmail = winnerEmail === 'alice@example.com' ? 'bob@example.com' : 'alice@example.com';

  const winnerState = (await service.handleMessage({ type: 'getState', detectedEmail: winnerEmail })).state!;
  const loserState = (await service.handleMessage({ type: 'getState', detectedEmail: loserEmail })).state!;
  assert.deepEqual(winnerState.projects.map((p) => p.id), ['p-legacy']);
  assert.deepEqual(loserState.projects, []);

  const winnerPrompts = (await service.handleMessage({ type: 'getPrompts', detectedEmail: winnerEmail })).prompts!;
  assert.ok(winnerPrompts.prompts['pr-legacy']);
  const loserPrompts = (await service.handleMessage({ type: 'getPrompts', detectedEmail: loserEmail })).prompts!;
  assert.equal(loserPrompts.prompts['pr-legacy'], undefined);

  const winnerFolds = await service.handleMessage({ type: 'getResponseFoldingState', detectedEmail: winnerEmail });
  assert.equal(winnerFolds.ok, true);
  if (winnerFolds.ok) assert.deepEqual(winnerFolds.foldedKeys, ['c-legacy::id:resp-1']);
  const loserFolds = await service.handleMessage({ type: 'getResponseFoldingState', detectedEmail: loserEmail });
  assert.equal(loserFolds.ok, true);
  if (loserFolds.ok) assert.deepEqual(loserFolds.foldedKeys, []);

  // Legacy Drive meta/auth must NOT auto-enable Drive sync for the claimed account
  const winnerSync = (await service.handleMessage({ type: 'getSyncStatus', detectedEmail: winnerEmail })).syncStatus!;
  assert.equal(winnerSync.enabled, false);
  const winnerKeys = getScopeKeySet(migrationMarker.claimedByScopeId);
  assert.equal(local.data[winnerKeys.driveAuthKey], undefined);
  assert.notEqual(aliceScope, bobScope);
});

test('3. P1-1: Lagging native chat list after URL/avatar switch blocks cross-account upsertChatRefs, drag, and native menu until list settles', async () => {
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  cleanups.push(() => service.dispose());

  await service.handleMessage({
    type: 'upsertProject',
    detectedEmail: 'bob@example.com',
    project: makeProject('p-bob', 'Bob Folder', 100),
    editing: false
  });

  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/u/0/app`, reducedMotion: true });
  const surface = buildAccountGeminiSurface(
    dom,
    [{ id: 'chat-alice-1', title: 'Alice Secret', hrefPrefix: '/u/0/app/' }],
    'alice@example.com'
  );

  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged,
    accountDetectTimeoutMs: 250,
    accountDetectPollMs: 20
  });
  cleanups.push(() => runtime.dispose());

  await runtime.start();
  await flushTicks(40);
  runtime.rescanNow();

  // Verify Alice confirmed and synced chat-alice-1
  assert.equal(runtime.getAccountState().status, 'resolved');
  const aliceState = (await service.handleMessage({ type: 'getState', detectedEmail: 'alice@example.com' })).state!;
  assert.ok(aliceState.chatIndex['chat-alice-1']);

  // Switch URL to /u/1 and update avatar to bob@example.com, while chat list STILL contains Alice's /u/0/app/chat-alice-1!
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/1/app`;
  surface.accountAnchor!.setAttribute('aria-label', 'Google Account: Bob (bob@example.com)');
  runtime.rescanNow();
  await flushTicks(60);
  runtime.rescanNow();

  // Bob is confirmed, but chat list is still stale (contains Alice's /u/0 chat)
  const accState = runtime.getAccountState();
  assert.equal(accState.status, 'resolved');
  if (accState.status === 'resolved') assert.equal(accState.email, 'bob@example.com');

  // 1) upsertChatRefs must NOT write Alice's chat into Bob's chatIndex
  const bobStateBeforeSettle = (await service.handleMessage({ type: 'getState', detectedEmail: 'bob@example.com' })).state!;
  assert.equal(bobStateBeforeSettle.chatIndex['chat-alice-1'], undefined, 'Stale Account A chat must never be written to Account B');

  // 2) Dragging Alice's stale chat row must be blocked
  const dragEvent = new FixtureEvent('dragstart', { bubbles: true, cancelable: true }) as FixtureEvent & {
    dataTransfer: { setData: (k: string, v: string) => void; effectAllowed: string };
  };
  let dragData: string | null = null;
  dragEvent.dataTransfer = { setData: (_k, v) => { dragData = v; }, effectAllowed: '' };
  surface.rows[0].link.dispatchEvent(dragEvent);
  assert.equal(dragData, null, 'Drag from stale previous-account chat list must be blocked');

  // 3) Opening native menu on Alice's stale chat row must NOT inject Move to Project
  const fakeMenu = addElement(dom.body, 'div', { role: 'menu' });
  fakeMenu.setBoundingClientRect({ left: 200, top: 100, width: 180, height: 160 });
  addElement(fakeMenu, 'button', { role: 'menuitem', 'data-test-id': 'share-button' }, 'Share');
  addElement(fakeMenu, 'button', { role: 'menuitem', 'data-test-id': 'pin-button' }, 'Pin');
  addElement(fakeMenu, 'button', { role: 'menuitem', 'data-test-id': 'rename-button' }, 'Rename');
  addElement(fakeMenu, 'button', { role: 'menuitem', 'data-test-id': 'delete-button' }, 'Delete');
  surface.rows[0].kebab.dispatchEvent(new FixtureEvent('pointerdown', { bubbles: true }));
  surface.rows[0].kebab.click();
  await flushTicks(30);
  assert.equal(fakeMenu.querySelector('[data-gp-item]'), null, 'Native menu enhancer must not inject on stale chat row');
  fakeMenu.remove();

  // Now Gemini replaces the chat list with Bob's /u/1 chat
  surface.list.replaceChildren();
  const bobRow = addElement(surface.list, 'div', { 'data-test-id': 'conversation' });
  bobRow.setBoundingClientRect({ left: 0, top: 100, width: 240, height: 36 });
  const bobLink = addElement(bobRow, 'a', { href: '/u/1/app/chat-bob-1' });
  addElement(bobLink, 'span', { class: 'title-text' }, 'Bob Chat');

  runtime.rescanNow();
  await flushTicks(40);

  const bobStateAfterSettle = (await service.handleMessage({ type: 'getState', detectedEmail: 'bob@example.com' })).state!;
  assert.equal(bobStateAfterSettle.chatIndex['chat-alice-1'], undefined);
  assert.equal(bobStateAfterSettle.chatIndex['chat-bob-1']?.title, 'Bob Chat');
});

test('4. P1-1 & P1-2: Avatar-first switch does not cross-write, and A -> B -> A back-navigation recovers immediately without permanent exclusion', async () => {
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  cleanups.push(() => service.dispose());

  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/u/0/app`, reducedMotion: true });
  const surface = buildAccountGeminiSurface(
    dom,
    [{ id: 'chat-a1', title: 'Alice Chat', hrefPrefix: '/u/0/app/' }],
    'alice@example.com'
  );

  let reloadCount = 0;
  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged,
    accountDetectTimeoutMs: 120,
    accountDetectPollMs: 20,
    onReloadPage: () => { reloadCount += 1; }
  });
  cleanups.push(() => runtime.dispose());

  await runtime.start();
  await flushTicks(40);
  runtime.rescanNow();
  assert.equal(runtime.getAccountState().status, 'resolved');

  // A (/u/0) -> B (/u/1) where B's avatar has NOT updated yet (still alice@example.com)
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/1/app`;
  runtime.rescanNow();
  await flushTicks(30);
  // While on /u/1, alice@example.com is temporarily excluded so we stay resolving
  assert.equal(runtime.getAccountState().status, 'resolving');

  // Immediately navigate back B (/u/1) -> A (/u/0) before B ever confirms!
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/0/app`;
  runtime.rescanNow();
  await flushTicks(60);

  // Alice MUST recover immediately (not permanently excluded!)
  const recovered = runtime.getAccountState();
  assert.equal(recovered.status, 'resolved');
  if (recovered.status === 'resolved') assert.equal(recovered.email, 'alice@example.com');

  // Avatar updates to bob@example.com FIRST while URL is still /u/0 and chat list still has Alice's chat
  surface.accountAnchor!.setAttribute('aria-label', 'Google Account: Bob (bob@example.com)');
  await flushTicks(60);
  runtime.rescanNow();
  await flushTicks(40);
  // Alice's chat-a1 must NOT leak into Bob!
  const bobAfterAvatarFirst = (await service.handleMessage({ type: 'getState', detectedEmail: 'bob@example.com' })).state!;
  assert.equal(bobAfterAvatarFirst.chatIndex['chat-a1'], undefined);

  // Now URL catches up to /u/1 — Bob must NOT be excluded as old slot's email!
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/1/app`;
  runtime.rescanNow();
  await flushTicks(60);
  const afterUrlCatchup = runtime.getAccountState();
  assert.equal(afterUrlCatchup.status, 'resolved');
  if (afterUrlCatchup.status === 'resolved') assert.equal(afterUrlCatchup.email, 'bob@example.com');

  // Repeated detection failures show Try again and then Reload Gemini; Retry recovers cleanly
  surface.accountAnchor!.remove();
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/2/app`;
  runtime.rescanNow();
  await flushTicks(180);
  const fail1 = runtime.getAccountState();
  assert.equal(fail1.status, 'unavailable');
  if (fail1.status === 'unavailable') assert.equal(fail1.canReload, false);

  const panelShadow = dom.document.getElementById('gemini-projects-host')!.shadowRoot!;
  panelShadow.querySelector<FixtureButtonElement>('[data-gp-action="retry-account"]')!.click();
  await flushTicks(180);
  const fail2 = runtime.getAccountState();
  assert.equal(fail2.status, 'unavailable');
  if (fail2.status === 'unavailable') assert.equal(fail2.canReload, true);

  const reloadBtn = panelShadow.querySelector<FixtureButtonElement>('[data-gp-action="reload-page"]');
  assert.ok(reloadBtn);
  reloadBtn.click();
  assert.equal(reloadCount, 1);

  // Restore account anchor and click Try again -> recovers immediately
  addElement(surface.accountBar, 'a', {
    href: 'https://accounts.google.com/SignOutOptions?hl=en',
    'aria-label': 'Google Account: Carol (carol@example.com)'
  });
  panelShadow.querySelector<FixtureButtonElement>('[data-gp-action="retry-account"]')!.click();
  await flushTicks(60);
  const recoveredCarol = runtime.getAccountState();
  assert.equal(recoveredCarol.status, 'resolved');
  if (recoveredCarol.status === 'resolved') assert.equal(recoveredCarol.email, 'carol@example.com');
});

test('5. P1-3 & P1-4: Fail-closed Drive auth, legacy Drive additive merge preserves target remote & tombstones, heals duplicates, and retries on failure', async () => {
  const local = new InMemoryStorageArea();
  const server = new MockDriveServer();
  let clock = 5_000;

  // Seed legacy gemini-projects-sync-v1.json in Alice's Drive
  server.accountEmail = 'alice@example.com';
  server.seedEnvelope(
    DRIVE_SYNC_FILENAME,
    {
      projects: [
        { id: 'p-existing', name: 'Legacy Stale Name', icon: 'default', iconStyle: 'duotone', createdAt: 100, updatedAt: 200, sortIndex: 0 },
        { id: 'p-deleted', name: 'Deleted In Target', icon: 'default', iconStyle: 'duotone', createdAt: 100, updatedAt: 300, sortIndex: 1 },
        { id: 'p-legacy-only', name: 'Legacy Copied', icon: 'coding', iconStyle: 'duotone', createdAt: 100, updatedAt: 250, sortIndex: 2 }
      ],
      chats: [
        { id: 'c-deleted', projectId: 'p-legacy-only', title: 'Deleted Chat', updatedAt: 250 },
        { id: 'c-legacy-ok', projectId: 'p-legacy-only', title: 'Legacy Chat', updatedAt: 250, lastUrl: `${DEFAULT_GEMINI_ORIGIN}/app/c-legacy-ok` }
      ],
      prompts: [
        { id: 'pr-deleted', title: 'Deleted Prompt', content: 'Bye', createdAt: 100, updatedAt: 250 },
        { id: 'pr-legacy-ok', title: 'Legacy Prompt', content: 'Keep me', createdAt: 100, updatedAt: 250 }
      ],
      tombstones: createEmptyTombstones()
    },
    1,
    300
  );

  const drive = new GoogleDriveSyncClient({
    local,
    identity: createIdentity(server),
    fetchImpl: server.fetchImpl,
    now: () => clock,
    retryDelayMs: 0
  });
  const service = createBackgroundService({ local, drive, now: () => clock });
  cleanups.push(() => service.dispose());

  // Fail-closed: Bob's Gemini page cannot connect to Alice's Drive account
  const mismatchRes = await service.handleMessage({ type: 'connectGoogleDrive', detectedEmail: 'bob@example.com' });
  assert.equal(mismatchRes.ok, false);
  if (!mismatchRes.ok) {
    assert.ok(mismatchRes.error.includes('bob@example.com'));
  }

  // First connect for Alice detects legacy Drive file without persisting enabled=true
  const initRes = await service.handleMessage({ type: 'connectGoogleDrive', detectedEmail: 'alice@example.com' });
  assert.equal(initRes.ok, true);
  assert.equal(initRes.needsLegacyDriveChoice, true);
  assert.ok(initRes.connectAttemptId);
  assert.equal(initRes.syncStatus?.enabled, false);
  const attemptId = initRes.connectAttemptId!;

  // Simulate another device concurrently creating TWO duplicate account files in Alice's Drive
  // with newer p-existing and tombstones for p-deleted / c-deleted / pr-deleted!
  server.seedEnvelope(
    DRIVE_ACCOUNT_SYNC_FILENAME,
    {
      projects: [{ id: 'p-existing', name: 'Target Remote Name', icon: 'research', iconStyle: 'duotone', createdAt: 100, updatedAt: 400, sortIndex: 0 }],
      chats: [],
      prompts: [],
      tombstones: { projects: { 'p-deleted': 450 }, chats: { 'c-deleted': 450 }, prompts: { 'pr-deleted': 450 } }
    },
    2,
    450,
    1000
  );
  server.seedEnvelope(
    DRIVE_ACCOUNT_SYNC_FILENAME,
    {
      projects: [{ id: 'p-concurrent-dup', name: 'From Dup File', icon: 'writing', iconStyle: 'duotone', createdAt: 100, updatedAt: 460, sortIndex: 3 }],
      chats: [],
      prompts: [],
      tombstones: createEmptyTombstones()
    },
    3,
    460,
    2000
  );

  // P1-4: Inject failure during legacy copy (2 faults to exhaust 1x transient retry) -> enabled MUST stay false and attempt MUST remain retryable!
  server.failNextRequests.push(
    { throwError: new Error('Temporary network outage') },
    { throwError: new Error('Temporary network outage') }
  );
  const failedCopy = await service.handleMessage({
    type: 'connectGoogleDrive',
    detectedEmail: 'alice@example.com',
    legacyDriveAction: 'copy',
    connectAttemptId: attemptId
  });
  assert.equal(failedCopy.ok, false);
  assert.equal(failedCopy.syncStatus?.enabled, false, 'Failed legacy copy must NOT persist enabled=true');
  assert.equal(failedCopy.needsLegacyDriveChoice, true, 'Failed legacy copy must preserve retryable choice');
  assert.equal(failedCopy.connectAttemptId, attemptId);

  // Retry with the same attemptId succeeds!
  clock = 9_000;
  const retryCopy = await service.handleMessage({
    type: 'connectGoogleDrive',
    detectedEmail: 'alice@example.com',
    legacyDriveAction: 'copy',
    connectAttemptId: attemptId
  });
  assert.equal(retryCopy.ok, true);
  assert.equal(retryCopy.syncStatus?.enabled, true);
  assert.equal(retryCopy.syncStatus?.state, 'synced');

  // Verify P1-3 invariants on merged local & remote state:
  const finalState = (await service.handleMessage({ type: 'getState', detectedEmail: 'alice@example.com' })).state!;
  const byId = new Map(finalState.projects.map((p) => [p.id, p]));
  assert.equal(byId.get('p-existing')?.name, 'Target Remote Name', 'Must NOT overwrite existing target remote entry');
  assert.equal(byId.get('p-existing')?.updatedAt, 400);
  assert.equal(byId.get('p-deleted'), undefined, 'Must NOT resurrect tombstoned project');
  assert.equal(byId.get('p-concurrent-dup')?.name, 'From Dup File', 'Must merge concurrent target remote file');
  assert.equal(byId.get('p-legacy-only')?.name, 'Legacy Copied');
  assert.equal(byId.get('p-legacy-only')?.updatedAt, 250, 'Copied legacy entry must preserve original timestamp, not stamp now');

  assert.equal(finalState.chatIndex['c-deleted'], undefined, 'Must NOT resurrect tombstoned chat');
  assert.equal(finalState.chatIndex['c-legacy-ok']?.projectId, 'p-legacy-only');
  assert.equal(finalState.chatIndex['c-legacy-ok']?.updatedAt, 250);

  const finalPrompts = (await service.handleMessage({ type: 'getPrompts', detectedEmail: 'alice@example.com' })).prompts!;
  assert.equal(finalPrompts.prompts['pr-deleted'], undefined, 'Must NOT resurrect tombstoned prompt');
  assert.equal(finalPrompts.prompts['pr-legacy-ok']?.updatedAt, 250);

  // Duplicate account file must have been cleaned up safely
  const remainingAccountFiles = server.files.filter((f) => f.name === DRIVE_ACCOUNT_SYNC_FILENAME);
  assert.equal(remainingAccountFiles.length, 1);
  assert.equal(server.deleteCalls.length, 1);
});

test('6. P1-5: In-flight Drive connect attemptId prevents stale cancel/confirm from clobbering newer attempt or cross-account modal', async () => {
  const local = new InMemoryStorageArea();
  const server = new MockDriveServer();
  server.accountEmail = 'alice@example.com';
  server.seedEnvelope(
    DRIVE_SYNC_FILENAME,
    {
      projects: [{ id: 'p-old', name: 'Old', icon: 'default', iconStyle: 'duotone', createdAt: 100, updatedAt: 100, sortIndex: 0 }],
      chats: [],
      prompts: [],
      tombstones: createEmptyTombstones()
    },
    1,
    100
  );

  const drive = new GoogleDriveSyncClient({
    local,
    identity: createIdentity(server),
    fetchImpl: server.fetchImpl,
    retryDelayMs: 0
  });
  const service = createBackgroundService({ local, drive });
  cleanups.push(() => service.dispose());

  // Tab 1 starts attempt 1
  const attempt1 = await service.handleMessage({ type: 'connectGoogleDrive', detectedEmail: 'alice@example.com' });
  assert.equal(attempt1.ok, true);
  assert.ok(attempt1.connectAttemptId);

  // Tab 2 starts a newer attempt 2 (supersedes attempt 1)
  const attempt2 = await service.handleMessage({ type: 'connectGoogleDrive', detectedEmail: 'alice@example.com' });
  assert.equal(attempt2.ok, true);
  assert.ok(attempt2.connectAttemptId);
  assert.notEqual(attempt1.connectAttemptId, attempt2.connectAttemptId);

  // Tab 1 cancels stale attempt 1 -> MUST NOT wipe attempt 2's token!
  const staleCancel = await service.handleMessage({
    type: 'connectGoogleDrive',
    detectedEmail: 'alice@example.com',
    legacyDriveAction: 'cancel',
    connectAttemptId: attempt1.connectAttemptId
  });
  assert.equal(staleCancel.ok, true);
  assert.equal(staleCancel.staleAttempt, true);

  // Tab 1 trying to confirm stale attempt 1 -> MUST fail closed!
  const staleConfirm = await service.handleMessage({
    type: 'connectGoogleDrive',
    detectedEmail: 'alice@example.com',
    legacyDriveAction: 'copy',
    connectAttemptId: attempt1.connectAttemptId
  });
  assert.equal(staleConfirm.ok, false);
  assert.equal(staleConfirm.staleAttempt, true);

  // Tab 2 confirming attempt 2 with 'skip' succeeds cleanly
  const validConfirm = await service.handleMessage({
    type: 'connectGoogleDrive',
    detectedEmail: 'alice@example.com',
    legacyDriveAction: 'skip',
    connectAttemptId: attempt2.connectAttemptId
  });
  assert.equal(validConfirm.ok, true);
  assert.equal(validConfirm.syncStatus?.enabled, true);

  // Verify Shadow DOM legacy Drive modal uses exact requested labels (no "Start empty") and cancels on account switch
  const localUi = new InMemoryStorageArea();
  const serverUi = new MockDriveServer();
  serverUi.accountEmail = 'alice@example.com';
  serverUi.seedEnvelope(DRIVE_SYNC_FILENAME, { projects: [], chats: [], prompts: [], tombstones: createEmptyTombstones() });
  const driveUi = new GoogleDriveSyncClient({
    local: localUi,
    identity: createIdentity(serverUi),
    fetchImpl: serverUi.fetchImpl,
    retryDelayMs: 0
  });
  const serviceUi = createBackgroundService({ local: localUi, drive: driveUi });
  cleanups.push(() => serviceUi.dispose());

  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/u/0/app`, reducedMotion: true });
  const surface = buildAccountGeminiSurface(dom, [], 'alice@example.com');
  const observedCancels: Array<{ email?: string; attemptId?: string }> = [];
  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    sendMessage: (msg) => {
      if (msg.type === 'connectGoogleDrive' && msg.legacyDriveAction === 'cancel') {
        observedCancels.push({ email: msg.detectedEmail, attemptId: msg.connectAttemptId });
      }
      return serviceUi.handleMessage(msg);
    },
    storageChanged: localUi.onChanged,
    accountDetectTimeoutMs: 200,
    accountDetectPollMs: 20
  });
  cleanups.push(() => runtime.dispose());
  await runtime.start();
  await flushTicks(40);
  runtime.rescanNow();

  const panelShadow = dom.document.getElementById('gemini-projects-host')!.shadowRoot!;
  const overlayShadow = dom.document.getElementById('gemini-projects-overlay')!.shadowRoot!;
  panelShadow.querySelector<FixtureButtonElement>('[data-gp-action="section-menu"]')!.click();
  overlayShadow.querySelector<FixtureButtonElement>('[data-gp-section-action="connect-drive"]')!.click();
  await flushTicks(60);

  const modal = overlayShadow.querySelector('.gp-legacy-drive-modal')!;
  assert.ok(modal.textContent.includes('alice@example.com'));
  assert.ok(modal.textContent.includes('Connect without copying'));
  assert.ok(modal.textContent.includes('Copy previous data and connect'));
  assert.ok(modal.textContent.includes('Cancel'));
  assert.equal(modal.textContent.includes('Start empty'), false);

  // Switch account while legacy modal is open -> closes modal and sends attemptId-bound cancel for Alice
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/1/app`;
  surface.accountAnchor!.setAttribute('aria-label', 'Google Account: Bob (bob@example.com)');
  runtime.rescanNow();
  await flushTicks(60);
  assert.equal(observedCancels.length, 1);
  assert.equal(observedCancels[0].email, 'alice@example.com');
  assert.ok(observedCancels[0].attemptId);
});

test('7. P2-1: Superseding slow/timed-out scope resolution recovers cleanly and keeps expanded projects per-account without window.sessionStorage', async () => {
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local, session: null }); // Firefox MV3 fallback (no storage.session)
  cleanups.push(() => service.dispose());

  await service.handleMessage({
    type: 'upsertProject',
    detectedEmail: 'bob@example.com',
    project: makeProject('p-bob-1', 'Bob Project', 100),
    editing: false
  });

  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/u/0/app`, reducedMotion: true });
  const surface = buildAccountGeminiSurface(dom, [], 'alice@example.com');

  let releaseSlowAlice: (() => void) | null = null;
  const sendMessage = async (msg: BackgroundRequest): Promise<BackgroundResponse> => {
    if (msg.type === 'resolveAccountScope' && msg.detectedEmail === 'alice@example.com' && !releaseSlowAlice) {
      await new Promise<void>((resolve) => {
        releaseSlowAlice = resolve;
      });
    }
    return service.handleMessage(msg);
  };

  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    sendMessage,
    storageChanged: local.onChanged,
    accountDetectTimeoutMs: 200,
    accountDetectPollMs: 20,
    requestTimeoutMs: 80
  });
  cleanups.push(() => runtime.dispose());

  // Start will time out on hung Alice resolveAccountScope -> transitions to unavailable (NOT wedged!)
  await runtime.start();
  assert.equal(runtime.getAccountState().status, 'unavailable');

  // Switch to Bob -> immediately supersedes hung Alice resolution and loads Bob!
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/1/app`;
  surface.accountAnchor!.setAttribute('aria-label', 'Google Account: Bob (bob@example.com)');
  runtime.rescanNow();
  await flushTicks(60);

  const bobState = runtime.getAccountState();
  assert.equal(bobState.status, 'resolved');
  if (bobState.status === 'resolved') assert.equal(bobState.email, 'bob@example.com');
  assert.deepEqual(runtime.getStateSnapshot().projects.map((p) => p.id), ['p-bob-1']);

  // Late resolution of Alice's old request is discarded and does NOT overwrite Bob
  releaseSlowAlice?.();
  await flushTicks(40);
  const afterLateAlice = runtime.getAccountState();
  assert.equal(afterLateAlice.status, 'resolved');
  if (afterLateAlice.status === 'resolved') assert.equal(afterLateAlice.email, 'bob@example.com');
});

test('8. P2-2: Response Folding preserves pre-confirmation fold deltas, flushes across scope switches, and discards stale scope loads', async () => {
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  cleanups.push(() => service.dispose());

  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app/conv-fold`, reducedMotion: true });
  const main = addElement(dom.body, 'main');
  const respRoot = addElement(main, 'model-response', { 'data-response-id': 'resp-preconfirm' });
  const markdown = addElement(respRoot, 'div', { class: 'markdown' }, 'B'.repeat(240));
  respRoot.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 720 });
  markdown.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 720 });
  Object.defineProperty(markdown, 'scrollHeight', { configurable: true, get: () => 720 });

  initGeminiResponseFolding({
    minTextLength: 40,
    sendMessage: (msg) => service.handleMessage(msg),
    accountContext: { status: 'resolving' }
  });
  cleanups.push(() => disposeGeminiResponseFolding());
  await flushTicks(40);

  // User clicks collapse BEFORE account finishes confirming!
  const foldBtn = respRoot.querySelector('.gp-rf-button') as FixtureElement;
  assert.ok(foldBtn);
  foldBtn.click();
  assert.equal(markdown.classList.contains('gp-rf-collapsed'), true);

  // Now Alice confirms -> buffered pre-confirm delta MUST flush and persist to Alice's scope!
  const aliceScope = (await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'alice@example.com' })).scopeKey!;
  setResponseFoldingAccountContext({
    status: 'resolved',
    email: 'alice@example.com',
    scopeKey: aliceScope,
    responseFoldsKey: getScopeKeySet(aliceScope).responseFoldsKey
  });
  await flushTicks(60);

  const aliceFolds = await service.handleMessage({ type: 'getResponseFoldingState', detectedEmail: 'alice@example.com' });
  assert.equal(aliceFolds.ok, true);
  if (aliceFolds.ok) {
    assert.deepEqual(aliceFolds.foldedKeys, ['conv-fold::id:resp-preconfirm']);
  }

  // Toggle again on Alice and immediately switch to Bob before 180ms debounce fires -> Alice's delta MUST still flush to Alice!
  foldBtn.click(); // unfold on Alice
  const bobScope = (await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'bob@example.com' })).scopeKey!;
  setResponseFoldingAccountContext({
    status: 'resolved',
    email: 'bob@example.com',
    scopeKey: bobScope,
    responseFoldsKey: getScopeKeySet(bobScope).responseFoldsKey
  });
  await flushTicks(60);

  const aliceAfterSwitch = await service.handleMessage({ type: 'getResponseFoldingState', detectedEmail: 'alice@example.com' });
  assert.equal(aliceAfterSwitch.ok, true);
  if (aliceAfterSwitch.ok) {
    assert.deepEqual(aliceAfterSwitch.foldedKeys, [], 'Pending unfold on Alice must flush before switching to Bob');
  }
  const bobAfterSwitch = await service.handleMessage({ type: 'getResponseFoldingState', detectedEmail: 'bob@example.com' });
  assert.equal(bobAfterSwitch.ok, true);
  if (bobAfterSwitch.ok) {
    assert.deepEqual(bobAfterSwitch.foldedKeys, []);
  }
});

test('9. P2-3: Prompt Library gates unconfirmed accounts without misleading empty state and discards stale refresh responses across switches', async () => {
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  cleanups.push(() => service.dispose());

  await service.handleMessage({
    type: 'savePrompt',
    detectedEmail: 'alice@example.com',
    prompt: { title: 'Alice Prompt', content: 'Alice body' }
  });
  await service.handleMessage({
    type: 'savePrompt',
    detectedEmail: 'bob@example.com',
    prompt: { title: 'Bob Prompt', content: 'Bob body' }
  });

  const aliceScope = (await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'alice@example.com' })).scopeKey!;
  const bobScope = (await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'bob@example.com' })).scopeKey!;

  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app`, reducedMotion: true });
  const surface = buildAccountGeminiSurface(dom, [], 'alice@example.com');

  let releaseSlowAlicePrompts: (() => void) | null = null;
  let retryCalls = 0;
  const store = createPromptStore({
    sendMessage: async (msg) => {
      if (msg.type === 'getPrompts' && msg.detectedEmail === 'alice@example.com' && !releaseSlowAlicePrompts) {
        await new Promise<void>((resolve) => {
          releaseSlowAlicePrompts = resolve;
        });
      }
      return service.handleMessage(msg);
    },
    storageChanged: local.onChanged,
    accountContext: { status: 'resolving' },
    onRetryAccount: () => { retryCalls += 1; }
  });
  const picker = new PromptPicker(store);
  cleanups.push(() => {
    picker.dispose();
    store.dispose();
  });

  // 1) While resolving, picker does NOT show "Your library is empty" and disables New Prompt
  picker.toggle(surface.composer as unknown as HTMLElement, null);
  await flushTicks(20);
  const shadow = dom.document.getElementById('gp-prompt-picker-root')!.shadowRoot!;
  const listTextResolving = shadow.getElementById('list-container')!.textContent;
  assert.ok(listTextResolving.includes('Confirming your Google account'));
  assert.equal(listTextResolving.includes('empty'), false);
  assert.equal((shadow.getElementById('btn-primary-action') as FixtureButtonElement).disabled, true);

  // 2) While unavailable, picker shows Try again (and Reload Gemini when canReload)
  store.setAccountContext({ status: 'unavailable', canReload: true });
  const listEl = shadow.getElementById('list-container')!;
  assert.ok(listEl.textContent.includes("Couldn't confirm your Google account"));
  listEl.querySelector<FixtureButtonElement>('[data-gp-prompt-action="retry-account"]')!.click();
  assert.equal(retryCalls, 1);
  assert.ok(listEl.querySelector('[data-gp-prompt-action="reload-page"]'));

  // 3) Switch to Alice (triggers slow refresh), then switch to Bob BEFORE Alice's refresh returns
  store.setAccountContext({
    status: 'resolved',
    email: 'alice@example.com',
    scopeKey: aliceScope,
    promptsKey: getScopeKeySet(aliceScope).promptsKey
  });
  await flushTicks(15);

  store.setAccountContext({
    status: 'resolved',
    email: 'bob@example.com',
    scopeKey: bobScope,
    promptsKey: getScopeKeySet(bobScope).promptsKey
  });
  await flushTicks(40);

  // Bob's prompts are loaded; now release Alice's stale in-flight getPrompts response
  releaseSlowAlicePrompts?.();
  await flushTicks(40);

  const visibleTitles = store.getAll().map((p) => p.title);
  assert.equal(visibleTitles.includes('Bob Prompt'), true);
  assert.equal(visibleTitles.includes('Alice Prompt'), false, 'Stale Account A prompt refresh must be discarded');
});

test('10. P1-1 regression: Try again and unavailable DOM mutation recheck keep cross-slot exclusion so Account B chats never write to Account A', async () => {
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  cleanups.push(() => service.dispose());

  await service.handleMessage({
    type: 'upsertProject',
    detectedEmail: 'alice@example.com',
    project: makeProject('p-alice', 'Alice Folder', 100),
    editing: false
  });
  await service.handleMessage({
    type: 'moveChat',
    detectedEmail: 'alice@example.com',
    conversationId: 'chat-a1',
    projectId: 'p-alice',
    metadata: { conversationId: 'chat-a1', title: 'Alice Chat 1', lastUrl: `${DEFAULT_GEMINI_ORIGIN}/u/0/app/chat-a1` }
  });

  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/u/0/app`, reducedMotion: true });
  const surface = buildAccountGeminiSurface(
    dom,
    [{ id: 'chat-a1', title: 'Alice Chat 1', hrefPrefix: '/u/0/app/' }],
    'alice@example.com'
  );

  const upsertLog: Array<{ email?: string; ids: string[] }> = [];
  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    sendMessage: (msg) => {
      if (msg.type === 'upsertChatRefs') {
        upsertLog.push({ email: msg.detectedEmail, ids: msg.chats.map((c) => c.conversationId) });
      }
      return service.handleMessage(msg);
    },
    storageChanged: local.onChanged,
    accountDetectTimeoutMs: 90,
    accountDetectPollMs: 15
  });
  cleanups.push(() => runtime.dispose());
  await runtime.start();
  await flushTicks(40);
  assert.equal(runtime.getAccountState().status, 'resolved');

  // Switch URL and native chat list to Bob (/u/1), while avatar STILL lags as Alice!
  upsertLog.length = 0;
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/1/app`;
  surface.list.innerHTML = '';
  const bobRow = addElement(surface.list, 'div', { 'data-test-id': 'conversation' });
  addElement(bobRow, 'a', { href: '/u/1/app/chat-b1' }, 'Bob Chat 1');
  runtime.rescanNow();

  // Wait for detection timeout -> enters unavailable state
  await flushTicks(160);
  assert.equal(runtime.getAccountState().status, 'unavailable');

  // Click "Try again" while avatar is STILL Alice -> MUST keep excluding Alice and stay unavailable!
  const panelShadow = dom.document.getElementById('gemini-projects-host')!.shadowRoot!;
  const retryBtn = panelShadow.querySelector<FixtureButtonElement>('[data-gp-action="retry-account"]');
  assert.ok(retryBtn);
  retryBtn.click();
  await flushTicks(160);
  assert.equal(runtime.getAccountState().status, 'unavailable');

  // Trigger DOM mutation on avatar while STILL Alice -> MUST NOT re-confirm Alice!
  surface.accountAnchor!.setAttribute('aria-label', 'Google Account: Alice Updated (alice@example.com)');
  FakeMutationObserver.flush([
    { type: 'attributes', target: surface.accountAnchor!, attributeName: 'aria-label' }
  ]);
  await flushTicks(60);
  assert.equal(runtime.getAccountState().status, 'unavailable');
  assert.equal(
    upsertLog.some((u) => u.email === 'alice@example.com' && u.ids.includes('chat-b1')),
    false,
    'Bob chat must NEVER be written to Alice after Try again or DOM mutation'
  );

  // Once avatar finally updates to Bob, Bob confirms cleanly and lifts exclusion
  surface.accountAnchor!.setAttribute('aria-label', 'Google Account: Bob (bob@example.com)');
  FakeMutationObserver.flush([
    { type: 'attributes', target: surface.accountAnchor!, attributeName: 'aria-label' }
  ]);
  await flushTicks(80);
  const bobState = runtime.getAccountState();
  assert.equal(bobState.status, 'resolved');
  if (bobState.status === 'resolved') assert.equal(bobState.email, 'bob@example.com');
});

test('11. P1-2 regression: A -> B -> A lifts native list barrier for A, and /app <-> /u/0/app preserves pending new-chat and deleted-chat intents', async () => {
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  cleanups.push(() => service.dispose());

  await service.handleMessage({
    type: 'upsertProject',
    detectedEmail: 'alice@example.com',
    project: makeProject('p-alice', 'Alice Project', 100),
    editing: false
  });
  await service.handleMessage({
    type: 'moveChat',
    detectedEmail: 'alice@example.com',
    conversationId: 'chat-a1',
    projectId: 'p-alice',
    metadata: { conversationId: 'chat-a1', title: 'Old Title', lastUrl: `${DEFAULT_GEMINI_ORIGIN}/app/chat-a1` }
  });

  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app`, reducedMotion: true });
  const surface = buildAccountGeminiSurface(
    dom,
    [{ id: 'chat-a1', title: 'Old Title', hrefPrefix: '/app/' }],
    'alice@example.com'
  );

  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged,
    accountDetectTimeoutMs: 120,
    accountDetectPollMs: 15
  });
  cleanups.push(() => runtime.dispose());
  await runtime.start();
  await flushTicks(40);
  assert.equal(runtime.getAccountState().status, 'resolved');

  // Part A: Navigate A (/app) -> B (/u/1/app, unconfirmed) -> back to A (/app)
  // Native chat list still shows chat-a1. Returning to A MUST lift stale barrier immediately!
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/1/app`;
  runtime.rescanNow();
  await flushTicks(30);

  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/app`;
  const aliceLink = surface.list.querySelector('a')!;
  aliceLink.textContent = 'Renamed After Return';
  runtime.rescanNow();
  await flushTicks(80);

  const aliceAfterReturn = (await service.handleMessage({ type: 'getState', detectedEmail: 'alice@example.com' })).state!;
  assert.equal(
    aliceAfterReturn.chatIndex['chat-a1']?.title,
    'Renamed After Return',
    'Returning A -> B -> A must lift native chat list barrier so Account A syncs normally'
  );

  // Part B: Equivalent /app <-> /u/0/app transition preserves pending new-chat assignment
  const panelShadow = dom.document.getElementById('gemini-projects-host')!.shadowRoot!;
  const newChatBtn = panelShadow.querySelector<FixtureButtonElement>('[data-gp-action="new-chat-in-project"]');
  assert.ok(newChatBtn);
  newChatBtn.click();
  await flushTicks(20);

  // Gemini redirects from /app to /u/0/app/chat-new-0 (same canonical slot '0')
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/0/app/chat-new-0`;
  const newRow = addElement(surface.list, 'div', { 'data-test-id': 'conversation' });
  addElement(newRow, 'a', { href: '/u/0/app/chat-new-0' }, 'Canonical Slot Chat');
  runtime.rescanNow();
  await flushTicks(80);

  const afterNewChat = (await service.handleMessage({ type: 'getState', detectedEmail: 'alice@example.com' })).state!;
  assert.equal(
    afterNewChat.chatIndex['chat-new-0']?.projectId,
    'p-alice',
    'Equivalent /app -> /u/0/app navigation must preserve pending new-chat target'
  );

  // Part C: Equivalent /app <-> /u/0/app transition preserves deletedChatOpenTracker pending state
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/app`;
  runtime.rescanNow();
  await flushTicks(20);
  // Click chat-a1 row inside project list to arm deletedChatOpenTracker on /app
  let projectChatRow = panelShadow.querySelector<FixtureElement>('.gp-chat-row[data-gp-chat-id="chat-a1"]');
  if (!projectChatRow) {
    panelShadow.querySelector<FixtureButtonElement>('[data-gp-action="toggle-project"]')?.click();
    await flushTicks(20);
    projectChatRow = panelShadow.querySelector<FixtureElement>('.gp-chat-row[data-gp-chat-id="chat-a1"]');
  }
  assert.ok(projectChatRow);
  projectChatRow.click();
  await flushTicks(10);

  // Navigate to /u/0/app/chat-a1 (same slot '0') and show deleted-chat alert -> MUST unassign chat-a1!
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/0/app/chat-a1`;
  dom.window.dispatchEvent(new FixtureEvent('popstate'));
  await flushTicks(20);
  const alertEl = addElement(dom.body, 'div', { role: 'alert' }, "Couldn't load this chat. It doesn't exist or was deleted.");
  FakeMutationObserver.flush([
    { type: 'childList', target: dom.body, addedNodes: [alertEl] }
  ]);
  await flushTicks(120);

  const afterDeletedAlert = (await service.handleMessage({ type: 'getState', detectedEmail: 'alice@example.com' })).state!;
  assert.equal(
    afterDeletedAlert.chatIndex['chat-a1']?.projectId ?? null,
    null,
    'Equivalent /app -> /u/0/app navigation must preserve deletedChatOpenTracker pending intent'
  );
});

test('12. P1-3 regression: Concurrent primary and duplicate Drive updates during legacy copy trigger re-read merge instead of blind PATCH/DELETE', async () => {
  const local = new InMemoryStorageArea();
  const server = new MockDriveServer();
  server.accountEmail = 'alice@example.com';

  // Seed legacy file first so initial connect triggers legacy choice modal
  server.seedEnvelope(
    DRIVE_SYNC_FILENAME,
    {
      projects: [{ id: 'p-legacy', name: 'Legacy Item', icon: 'default', iconStyle: 'duotone', createdAt: 100, updatedAt: 200, sortIndex: 0 }],
      chats: [],
      prompts: [],
      tombstones: createEmptyTombstones()
    },
    1,
    200,
    500
  );

  const drive = new GoogleDriveSyncClient({
    local,
    identity: createIdentity(server),
    fetchImpl: server.fetchImpl,
    retryDelayMs: 0
  });
  const service = createBackgroundService({ local, drive });
  cleanups.push(() => service.dispose());

  // First connect -> detects legacy file (pending choice)
  const initRes = await service.handleMessage({ type: 'connectGoogleDrive', detectedEmail: 'alice@example.com' });
  assert.equal(initRes.ok, true);
  assert.equal(initRes.needsLegacyDriveChoice, true);
  const attemptId = initRes.connectAttemptId!;

  // Now simulate another device creating primary + duplicate account files before user confirms 'copy'
  const primaryFile = server.seedEnvelope(
    DRIVE_ACCOUNT_SYNC_FILENAME,
    {
      projects: [{ id: 'p-primary-v1', name: 'Primary V1', icon: 'coding', iconStyle: 'duotone', createdAt: 100, updatedAt: 300, sortIndex: 1 }],
      chats: [],
      prompts: [],
      tombstones: createEmptyTombstones()
    },
    1,
    300,
    1000
  );
  const dupFile = server.seedEnvelope(
    DRIVE_ACCOUNT_SYNC_FILENAME,
    {
      projects: [{ id: 'p-dup-v1', name: 'Dup V1', icon: 'writing', iconStyle: 'duotone', createdAt: 100, updatedAt: 310, sortIndex: 2 }],
      chats: [],
      prompts: [],
      tombstones: createEmptyTombstones()
    },
    1,
    310,
    2000
  );

  // Stage 1: Right after the duplicate file is read for the first time, another device updates primaryFile!
  // Stage 2: Right after primaryFile is PATCHed successfully, another device updates dupFile BEFORE DELETE!
  let mutatedPrimaryOnce = false;
  let mutatedDupOnce = false;
  server.onBeforeRequest = ({ method, pathname, searchParams }) => {
    // When primaryFile is about to be re-listed for pre-PATCH verification on attempt 1:
    if (method === 'GET' && pathname === `/drive/v3/files/${dupFile.id}` && searchParams.get('alt') === 'media' && !mutatedPrimaryOnce) {
      mutatedPrimaryOnce = true;
      server.mutateEnvelope(
        primaryFile.id,
        {
          projects: [
            { id: 'p-primary-v1', name: 'Primary V1', icon: 'coding', iconStyle: 'duotone', createdAt: 100, updatedAt: 300, sortIndex: 1 },
            { id: 'p-concurrent-primary', name: 'Concurrent Primary Edit', icon: 'research', iconStyle: 'duotone', createdAt: 100, updatedAt: 500, sortIndex: 3 }
          ],
          chats: [],
          prompts: [],
          tombstones: createEmptyTombstones()
        },
        2,
        500
      );
    }
    // Right after first PATCH completes (when listing to check dupFile before DELETE):
    if (method === 'PATCH' && pathname === `/upload/drive/v3/files/${primaryFile.id}` && !mutatedDupOnce) {
      mutatedDupOnce = true;
      server.mutateEnvelope(
        dupFile.id,
        {
          projects: [
            { id: 'p-dup-v1', name: 'Dup V1', icon: 'writing', iconStyle: 'duotone', createdAt: 100, updatedAt: 310, sortIndex: 2 },
            { id: 'p-concurrent-dup-edit', name: 'Concurrent Dup Edit', icon: 'design', iconStyle: 'duotone', createdAt: 100, updatedAt: 550, sortIndex: 4 }
          ],
          chats: [],
          prompts: [],
          tombstones: createEmptyTombstones()
        },
        2,
        550
      );
    }
  };

  const res = await service.handleMessage({
    type: 'connectGoogleDrive',
    detectedEmail: 'alice@example.com',
    legacyDriveAction: 'copy',
    connectAttemptId: attemptId
  });
  assert.equal(res.ok, true);
  assert.equal(res.syncStatus?.enabled, true);

  const finalState = (await service.handleMessage({ type: 'getState', detectedEmail: 'alice@example.com' })).state!;
  const ids = new Set(finalState.projects.map((p) => p.id));
  assert.equal(ids.has('p-legacy'), true);
  assert.equal(ids.has('p-primary-v1'), true);
  assert.equal(ids.has('p-concurrent-primary'), true, 'Concurrent primary update must be merged, not overwritten');
  assert.equal(ids.has('p-dup-v1'), true);
  assert.equal(ids.has('p-concurrent-dup-edit'), true, 'Concurrent duplicate update must be merged before DELETE');
  assert.equal(server.files.filter((f) => f.name === DRIVE_ACCOUNT_SYNC_FILENAME).length, 1);

  // Exhausting bounded retries on perpetual concurrent conflict must fail closed and stay retryable
  const local2 = new InMemoryStorageArea();
  const server2 = new MockDriveServer();
  server2.accountEmail = 'alice@example.com';
  server2.seedEnvelope(
    DRIVE_SYNC_FILENAME,
    {
      projects: [{ id: 'p-legacy-hot', name: 'Legacy Hot', icon: 'default', iconStyle: 'duotone', createdAt: 100, updatedAt: 150, sortIndex: 0 }],
      chats: [],
      prompts: [],
      tombstones: createEmptyTombstones()
    },
    1,
    150,
    100
  );
  let conflictTick = 10;
  const drive2 = new GoogleDriveSyncClient({
    local: local2,
    identity: createIdentity(server2),
    fetchImpl: server2.fetchImpl,
    retryDelayMs: 0
  });
  const service2 = createBackgroundService({ local: local2, drive: drive2 });
  cleanups.push(() => service2.dispose());

  const init2 = await service2.handleMessage({ type: 'connectGoogleDrive', detectedEmail: 'alice@example.com' });
  assert.equal(init2.ok, true);
  const attempt2 = init2.connectAttemptId!;
  const hotPrimary = server2.seedEnvelope(
    DRIVE_ACCOUNT_SYNC_FILENAME,
    { projects: [], chats: [], prompts: [], tombstones: createEmptyTombstones() },
    1,
    200,
    200
  );
  let sawPrimaryRead = false;
  server2.onBeforeRequest = ({ method, pathname, searchParams }) => {
    if (method === 'GET' && pathname === `/drive/v3/files/${hotPrimary.id}` && searchParams.get('alt') === 'media') {
      sawPrimaryRead = true;
      return;
    }
    if (sawPrimaryRead && method === 'GET' && pathname === '/drive/v3/files') {
      sawPrimaryRead = false;
      conflictTick += 1;
      server2.mutateEnvelope(
        hotPrimary.id,
        {
          projects: [{ id: `p-hot-${conflictTick}`, name: 'Hot', icon: 'default', iconStyle: 'duotone', createdAt: 100, updatedAt: conflictTick * 100, sortIndex: 0 }],
          chats: [],
          prompts: [],
          tombstones: createEmptyTombstones()
        },
        conflictTick,
        conflictTick * 100
      );
    }
  };
  const exhausted = await service2.handleMessage({
    type: 'connectGoogleDrive',
    detectedEmail: 'alice@example.com',
    legacyDriveAction: 'copy',
    connectAttemptId: attempt2
  });
  assert.equal(exhausted.ok, false);
  assert.equal(exhausted.syncStatus?.enabled, false);
  assert.equal(exhausted.needsLegacyDriveChoice, true);
  assert.equal(exhausted.connectAttemptId, attempt2);
});

test('13. P1-4 regression: Account switch cancels in-flight Drive connect (no legacy file) outside sync queue so it never commits enabled=true', async () => {
  const local = new InMemoryStorageArea();
  const server = new MockDriveServer();
  server.accountEmail = 'alice@example.com';

  let releaseOAuth: (() => void) | null = null;
  let oauthStarted!: () => void;
  const oauthStartedPromise = new Promise<void>((resolve) => {
    oauthStarted = resolve;
  });

  const baseIdentity = createIdentity(server);
  const gatedIdentity: IdentityAuthLike = {
    getRedirectURL: () => baseIdentity.getRedirectURL(),
    launchWebAuthFlow: async (details) => {
      oauthStarted();
      await new Promise<void>((resolve) => {
        releaseOAuth = resolve;
      });
      return baseIdentity.launchWebAuthFlow(details);
    }
  };

  const drive = new GoogleDriveSyncClient({
    local,
    identity: gatedIdentity,
    fetchImpl: server.fetchImpl,
    retryDelayMs: 0
  });
  const service = createBackgroundService({ local, drive });
  cleanups.push(() => service.dispose());

  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/u/0/app`, reducedMotion: true });
  const surface = buildAccountGeminiSurface(dom, [], 'alice@example.com');
  const observedCancels: Array<{ email?: string; attemptId?: string }> = [];
  let inFlightConnectPromise: Promise<BackgroundResponse> | null = null;

  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    sendMessage: (msg) => {
      if (msg.type === 'connectGoogleDrive' && msg.legacyDriveAction === 'cancel') {
        observedCancels.push({ email: msg.detectedEmail, attemptId: msg.connectAttemptId });
      }
      const p = service.handleMessage(msg);
      if (msg.type === 'connectGoogleDrive' && !msg.legacyDriveAction) {
        inFlightConnectPromise = p;
      }
      return p;
    },
    storageChanged: local.onChanged,
    accountDetectTimeoutMs: 200,
    accountDetectPollMs: 20
  });
  cleanups.push(() => runtime.dispose());
  await runtime.start();
  await flushTicks(40);
  runtime.rescanNow();

  // Trigger Google Drive connect on Alice (no legacy file exists -> direct connect path with frontend attemptId)
  const panelShadow = dom.document.getElementById('gemini-projects-host')!.shadowRoot!;
  const overlayShadow = dom.document.getElementById('gemini-projects-overlay')!.shadowRoot!;
  panelShadow.querySelector<FixtureButtonElement>('[data-gp-action="section-menu"]')!.click();
  overlayShadow.querySelector<FixtureButtonElement>('[data-gp-section-action="connect-drive"]')!.click();
  await oauthStartedPromise;

  // Switch account to Bob BEFORE OAuth resolves -> sends non-blocking cancel with the exact connectAttemptId!
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/1/app`;
  surface.accountAnchor!.setAttribute('aria-label', 'Google Account: Bob (bob@example.com)');
  runtime.rescanNow();
  await flushTicks(60);

  assert.equal(observedCancels.length, 1);
  assert.equal(observedCancels[0].email, 'alice@example.com');
  assert.ok(observedCancels[0].attemptId);

  // Now release Alice's in-flight OAuth -> backend sees cancelled attemptId and aborts cleanly!
  releaseOAuth?.();
  const connectRes = await inFlightConnectPromise!;
  assert.equal(connectRes.ok, false);
  assert.equal(connectRes.staleAttempt, true);

  // Alice MUST remain disconnected and no Drive account file created
  const aliceSyncStatus = await service.handleMessage({ type: 'getSyncStatus', detectedEmail: 'alice@example.com' });
  assert.equal(aliceSyncStatus.syncStatus?.enabled, false);
  assert.equal(server.files.filter((f) => f.name === DRIVE_ACCOUNT_SYNC_FILENAME).length, 0);
});

test('14. P1-5 regression: Failing to persist SyncLocalMeta keeps in-memory enabled=false and preserves pendingConnectAttempt for retry on both fast and upload paths', async () => {
  // Path A: Identical remote file (fast path, no PATCH needed)
  {
    const local = new InMemoryStorageArea();
    const server = new MockDriveServer();
    server.accountEmail = 'alice@example.com';
    // Seed empty remote account file matching empty local state + legacy file to exercise pendingConnectAttempt
    server.seedEnvelope(
      DRIVE_SYNC_FILENAME,
      { projects: [], chats: [], prompts: [], tombstones: createEmptyTombstones() },
      1,
      100,
      100
    );
    const drive = new GoogleDriveSyncClient({
      local,
      identity: createIdentity(server),
      fetchImpl: server.fetchImpl,
      retryDelayMs: 0
    });
    const service = createBackgroundService({ local, drive });
    cleanups.push(() => service.dispose());

    const init = await service.handleMessage({ type: 'connectGoogleDrive', detectedEmail: 'alice@example.com' });
    assert.equal(init.ok, true);
    const attemptId = init.connectAttemptId!;

    // Seed identical remote account file before confirming 'skip' so it hits the identical-remote fast path
    server.seedEnvelope(
      DRIVE_ACCOUNT_SYNC_FILENAME,
      { projects: [], chats: [], prompts: [], tombstones: createEmptyTombstones() },
      1,
      200,
      200
    );
    const aliceScope = (await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'alice@example.com' })).scopeKey!;
    const syncMetaKey = getScopeKeySet(aliceScope).syncMetaKey;

    local.failNextSetMatcher = (items) =>
      Object.hasOwn(items, syncMetaKey) &&
      Boolean((items[syncMetaKey] as { enabled?: boolean } | undefined)?.enabled)
        ? new Error('QuotaExceededError')
        : null;

    const failed = await service.handleMessage({
      type: 'connectGoogleDrive',
      detectedEmail: 'alice@example.com',
      legacyDriveAction: 'skip',
      connectAttemptId: attemptId
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.syncStatus?.enabled, false, 'Fast path failure must keep enabled=false');
    assert.equal(failed.needsLegacyDriveChoice, true, 'Fast path failure must retain pendingConnectAttempt');
    assert.equal(failed.connectAttemptId, attemptId);

    const statusAfterFail = await service.handleMessage({ type: 'getSyncStatus', detectedEmail: 'alice@example.com' });
    assert.equal(statusAfterFail.syncStatus?.enabled, false, 'In-memory sync status must remain disabled');

    // Retry with same attemptId now succeeds
    const retried = await service.handleMessage({
      type: 'connectGoogleDrive',
      detectedEmail: 'alice@example.com',
      legacyDriveAction: 'skip',
      connectAttemptId: attemptId
    });
    assert.equal(retried.ok, true);
    assert.equal(retried.syncStatus?.enabled, true);
  }

  // Path B: Legacy copy upload path
  {
    const local = new InMemoryStorageArea();
    const server = new MockDriveServer();
    server.accountEmail = 'alice@example.com';
    server.seedEnvelope(
      DRIVE_SYNC_FILENAME,
      {
        projects: [{ id: 'p-copy', name: 'Copied', icon: 'default', iconStyle: 'duotone', createdAt: 100, updatedAt: 200, sortIndex: 0 }],
        chats: [],
        prompts: [],
        tombstones: createEmptyTombstones()
      },
      1,
      200,
      100
    );
    const drive = new GoogleDriveSyncClient({
      local,
      identity: createIdentity(server),
      fetchImpl: server.fetchImpl,
      retryDelayMs: 0
    });
    const service = createBackgroundService({ local, drive });
    cleanups.push(() => service.dispose());

    const init = await service.handleMessage({ type: 'connectGoogleDrive', detectedEmail: 'alice@example.com' });
    assert.equal(init.ok, true);
    const attemptId = init.connectAttemptId!;
    const aliceScope = (await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'alice@example.com' })).scopeKey!;
    const syncMetaKey = getScopeKeySet(aliceScope).syncMetaKey;

    local.failNextSetMatcher = (items) =>
      Object.hasOwn(items, syncMetaKey) &&
      Boolean((items[syncMetaKey] as { enabled?: boolean } | undefined)?.enabled)
        ? new Error('QuotaExceededError')
        : null;

    const failed = await service.handleMessage({
      type: 'connectGoogleDrive',
      detectedEmail: 'alice@example.com',
      legacyDriveAction: 'copy',
      connectAttemptId: attemptId
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.syncStatus?.enabled, false, 'Upload path failure must keep enabled=false');
    assert.equal(failed.needsLegacyDriveChoice, true, 'Upload path failure must retain pendingConnectAttempt');
    assert.equal(failed.connectAttemptId, attemptId);

    const statusAfterFail = await service.handleMessage({ type: 'getSyncStatus', detectedEmail: 'alice@example.com' });
    assert.equal(statusAfterFail.syncStatus?.enabled, false);

    // Retry succeeds cleanly
    const retried = await service.handleMessage({
      type: 'connectGoogleDrive',
      detectedEmail: 'alice@example.com',
      legacyDriveAction: 'copy',
      connectAttemptId: attemptId
    });
    assert.equal(retried.ok, true);
    assert.equal(retried.syncStatus?.enabled, true);
  }
});

test('15. P1-6 regression: One-time local claim migrates legacy SYNC_LOCAL_META_KEY tombstones (keeping Drive disabled) so legacy Drive copy does not resurrect deleted items', async () => {
  const local = new InMemoryStorageArea();
  const nowTs = Date.now();
  const oldTs = nowTs - 10_000;
  const delTs = nowTs - 2_000;

  // Pre-upgrade local state: p-kept exists; p-deleted, c-deleted, pr-deleted were deleted offline before upgrade!
  await local.set({
    [STORAGE_KEY]: {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      projects: [makeProject('p-kept', 'Kept Project', oldTs)],
      chatIndex: {},
      uiPrefs: { projectsCollapsed: false }
    },
    [SYNC_LOCAL_META_KEY]: {
      schemaVersion: 1,
      enabled: true,
      clientId: 'legacy-client',
      driveFileId: 'legacy-file-id',
      lastSyncedRev: 4,
      lastSyncedAt: oldTs,
      tombstones: {
        projects: { 'p-deleted-offline': delTs },
        chats: { 'c-deleted-offline': delTs },
        prompts: { 'pr-deleted-offline': delTs }
      }
    },
    [DRIVE_AUTH_STORAGE_KEY]: {
      accessToken: 'legacy-token-must-not-migrate',
      expiresAt: nowTs + 3600_000,
      email: 'alice@example.com'
    }
  });

  const server = new MockDriveServer();
  server.accountEmail = 'alice@example.com';
  // Legacy Drive file still contains the offline-deleted items from before upgrade
  server.seedEnvelope(
    DRIVE_SYNC_FILENAME,
    {
      projects: [
        { id: 'p-kept', name: 'Kept Project', icon: 'coding', iconStyle: 'duotone', createdAt: oldTs, updatedAt: oldTs, sortIndex: 0 },
        { id: 'p-deleted-offline', name: 'Deleted Offline Project', icon: 'default', iconStyle: 'duotone', createdAt: oldTs, updatedAt: oldTs, sortIndex: 1 },
        { id: 'p-remote-only', name: 'Remote Only', icon: 'research', iconStyle: 'duotone', createdAt: oldTs, updatedAt: oldTs, sortIndex: 2 }
      ],
      chats: [
        { conversationId: 'c-deleted-offline', projectId: 'p-kept', title: 'Deleted Chat', url: `${DEFAULT_GEMINI_ORIGIN}/app/c-deleted-offline`, updatedAt: oldTs }
      ],
      prompts: [
        { id: 'pr-deleted-offline', title: 'Deleted Prompt', content: 'old', createdAt: oldTs, updatedAt: oldTs }
      ],
      tombstones: createEmptyTombstones()
    },
    4,
    oldTs,
    oldTs
  );

  const drive = new GoogleDriveSyncClient({
    local,
    identity: createIdentity(server),
    fetchImpl: server.fetchImpl,
    retryDelayMs: 0
  });
  const service = createBackgroundService({ local, drive });
  cleanups.push(() => service.dispose());

  // First confirmed account claims local data + tombstones, keeps Drive disabled, and does NOT migrate legacy auth token
  const scopeRes = await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'alice@example.com' });
  assert.equal(scopeRes.ok, true);
  const aliceKeys = getScopeKeySet(scopeRes.scopeKey!);
  const aliceSyncMeta = local.data[aliceKeys.syncMetaKey] as {
    enabled?: boolean;
    tombstones?: { projects: Record<string, number>; chats: Record<string, number>; prompts: Record<string, number> };
  };
  assert.equal(aliceSyncMeta.enabled, false, 'Migrated sync meta must stay disabled until user connects');
  assert.equal(aliceSyncMeta.tombstones?.projects['p-deleted-offline'], delTs);
  assert.equal(aliceSyncMeta.tombstones?.chats['c-deleted-offline'], delTs);
  assert.equal(aliceSyncMeta.tombstones?.prompts['pr-deleted-offline'], delTs);
  assert.equal(local.data[aliceKeys.driveAuthKey], undefined, 'Legacy OAuth credentials must NOT be migrated');

  // Now connect Drive and choose 'Copy previous data and connect'
  const init = await service.handleMessage({ type: 'connectGoogleDrive', detectedEmail: 'alice@example.com' });
  assert.equal(init.ok, true);
  assert.equal(init.needsLegacyDriveChoice, true);

  const copied = await service.handleMessage({
    type: 'connectGoogleDrive',
    detectedEmail: 'alice@example.com',
    legacyDriveAction: 'copy',
    connectAttemptId: init.connectAttemptId
  });
  assert.equal(copied.ok, true);
  assert.equal(copied.syncStatus?.enabled, true);

  // Verify offline-deleted project, chat, and prompt were NOT resurrected, while remote-only item was copied!
  const finalState = (await service.handleMessage({ type: 'getState', detectedEmail: 'alice@example.com' })).state!;
  const projectIds = new Set(finalState.projects.map((p) => p.id));
  assert.equal(projectIds.has('p-kept'), true);
  assert.equal(projectIds.has('p-remote-only'), true);
  assert.equal(projectIds.has('p-deleted-offline'), false, 'Offline-deleted project must NOT be resurrected');
  assert.equal(finalState.chatIndex['c-deleted-offline'], undefined, 'Offline-deleted chat must NOT be resurrected');

  const finalPrompts = (await service.handleMessage({ type: 'getPrompts', detectedEmail: 'alice@example.com' })).prompts!;
  assert.equal(finalPrompts.prompts['pr-deleted-offline'], undefined, 'Offline-deleted prompt must NOT be resurrected');
});

test('16. P2-1 regression: Response Folding restores pending deltas on rejected sendMessage and isolates per-scope persist tails so hung A never blocks B', async () => {
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  cleanups.push(() => service.dispose());

  const aliceScope = (await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'alice@example.com' })).scopeKey!;
  const bobScope = (await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'bob@example.com' })).scopeKey!;
  await service.handleMessage({
    type: 'mergeResponseFolds',
    detectedEmail: 'bob@example.com',
    adds: ['conv-fold-p2::id:resp-p2-1'],
    deletes: [],
    maxRemembered: 100
  });

  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app/conv-fold-p2`, reducedMotion: true });
  const main = addElement(dom.body, 'main');
  const respRoot = addElement(main, 'model-response', { 'data-response-id': 'resp-p2-1' });
  const markdown = addElement(respRoot, 'div', { class: 'markdown' }, 'C'.repeat(240));
  respRoot.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 720 });
  markdown.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 720 });
  Object.defineProperty(markdown, 'scrollHeight', { configurable: true, get: () => 720 });

  let rejectFirstMerge = true;
  let hangSecondMerge = false;
  let releaseHungAliceMerge: (() => void) | null = null;

  initGeminiResponseFolding({
    minTextLength: 40,
    sendMessage: async (msg) => {
      if (msg.type === 'mergeResponseFolds' && msg.detectedEmail === 'alice@example.com') {
        if (rejectFirstMerge) {
          rejectFirstMerge = false;
          throw new Error('Transient channel disconnect');
        }
        if (hangSecondMerge) {
          hangSecondMerge = false;
          await new Promise<void>((resolve) => {
            releaseHungAliceMerge = resolve;
          });
        }
      }
      return service.handleMessage(msg);
    },
    accountContext: {
      status: 'resolved',
      email: 'alice@example.com',
      scopeKey: aliceScope,
      responseFoldsKey: getScopeKeySet(aliceScope).responseFoldsKey
    }
  });
  cleanups.push(() => disposeGeminiResponseFolding());
  await flushTicks(40);

  // Part A: Fold on Alice -> first mergeResponseFolds REJECTS -> pending delta must be restored and persisted on next flush!
  const foldBtn = respRoot.querySelector('.gp-rf-button') as FixtureElement;
  assert.ok(foldBtn);
  foldBtn.click(); // collapse (debounced 180ms -> rejects)
  await flushTicks(240);

  const afterReject = await service.handleMessage({ type: 'getResponseFoldingState', detectedEmail: 'alice@example.com' });
  assert.equal(afterReject.ok, true);
  if (afterReject.ok) assert.deepEqual(afterReject.foldedKeys, []);

  // Trigger a second fold flush (e.g. toggling a second response or re-flushing on switch)
  const respRoot2 = addElement(main, 'model-response', { 'data-response-id': 'resp-p2-2' });
  const markdown2 = addElement(respRoot2, 'div', { class: 'markdown' }, 'D'.repeat(240));
  respRoot2.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 720 });
  markdown2.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 720 });
  Object.defineProperty(markdown2, 'scrollHeight', { configurable: true, get: () => 720 });
  FakeMutationObserver.flush([{ type: 'childList', target: main, addedNodes: [respRoot2] }]);
  await flushTicks(260);
  const foldBtn2 = respRoot2.querySelector('.gp-rf-button') as FixtureElement;
  assert.ok(foldBtn2);
  foldBtn2.click();
  await flushTicks(240);

  const afterRetry = await service.handleMessage({ type: 'getResponseFoldingState', detectedEmail: 'alice@example.com' });
  assert.equal(afterRetry.ok, true);
  if (afterRetry.ok) {
    assert.ok(
      afterRetry.foldedKeys?.includes('conv-fold-p2::id:resp-p2-1'),
      'Delta from rejected mergeResponseFolds must be restored and persisted on retry'
    );
    assert.ok(afterRetry.foldedKeys?.includes('conv-fold-p2::id:resp-p2-2'));
  }

  // Part B: Start a HUNG mergeResponseFolds on Alice, then immediately switch to Bob -> Bob must load immediately without waiting for Alice!
  hangSecondMerge = true;
  foldBtn.click(); // unfold resp-p2-1 on Alice (flushed on switch, hangs in background)
  setResponseFoldingAccountContext({
    status: 'resolved',
    email: 'bob@example.com',
    scopeKey: bobScope,
    responseFoldsKey: getScopeKeySet(bobScope).responseFoldsKey
  });
  await flushTicks(80);

  // Bob had resp-p2-1 folded -> must already be collapsed even though Alice's mergeResponseFolds is STILL hung!
  assert.equal(
    markdown.classList.contains('gp-rf-collapsed'),
    true,
    'Hung Account A persistTail must NOT block Account B fold state loading'
  );
  releaseHungAliceMerge?.();
  await flushTicks(20);
});

test('17. P2-2 regression: Prompt Library A -> B -> A discards late rejection from first Account A refresh', async () => {
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  cleanups.push(() => service.dispose());

  await service.handleMessage({
    type: 'savePrompt',
    detectedEmail: 'alice@example.com',
    prompt: { title: 'Alice Good Prompt', content: 'Body A' }
  });
  await service.handleMessage({
    type: 'savePrompt',
    detectedEmail: 'bob@example.com',
    prompt: { title: 'Bob Prompt', content: 'Body B' }
  });

  const aliceScope = (await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'alice@example.com' })).scopeKey!;
  const bobScope = (await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'bob@example.com' })).scopeKey!;

  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app`, reducedMotion: true });
  const surface = buildAccountGeminiSurface(dom, [], 'alice@example.com');

  let aliceGetCount = 0;
  let rejectFirstAlice!: (err: Error) => void;
  const store = createPromptStore({
    sendMessage: async (msg) => {
      if (msg.type === 'getPrompts' && msg.detectedEmail === 'alice@example.com') {
        aliceGetCount += 1;
        if (aliceGetCount === 1) {
          return await new Promise<BackgroundResponse>((_resolve, reject) => {
            rejectFirstAlice = reject;
          });
        }
      }
      return service.handleMessage(msg);
    },
    storageChanged: local.onChanged,
    accountContext: {
      status: 'resolved',
      email: 'alice@example.com',
      scopeKey: aliceScope,
      promptsKey: getScopeKeySet(aliceScope).promptsKey
    }
  });
  const picker = new PromptPicker(store);
  cleanups.push(() => {
    picker.dispose();
    store.dispose();
  });

  // Open on A1 (starts request #1 which will later reject)
  picker.toggle(surface.composer as unknown as HTMLElement, null);
  await flushTicks(15);

  // Switch to B, then back to A (A2 loads successfully)
  store.setAccountContext({
    status: 'resolved',
    email: 'bob@example.com',
    scopeKey: bobScope,
    promptsKey: getScopeKeySet(bobScope).promptsKey
  });
  await flushTicks(20);

  store.setAccountContext({
    status: 'resolved',
    email: 'alice@example.com',
    scopeKey: aliceScope,
    promptsKey: getScopeKeySet(aliceScope).promptsKey
  });
  await flushTicks(40);

  const shadow = dom.document.getElementById('gp-prompt-picker-root')!.shadowRoot!;
  assert.ok(shadow.getElementById('list-container')!.textContent.includes('Alice Good Prompt'));

  // Now reject A1's stale request -> MUST be discarded and NOT turn A2 into an error state!
  rejectFirstAlice(new Error('Stale A1 failure'));
  await flushTicks(30);

  const listText = shadow.getElementById('list-container')!.textContent;
  assert.ok(listText.includes('Alice Good Prompt'), 'Late failure from A1 must not wipe A2 list');
  assert.equal(listText.includes("Couldn't load"), false, 'Late failure from A1 must not show load error on A2');
});

test('18. P2-3 regression: Backup export and restore cancel cleanly when account generation changes mid-flight', async () => {
  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app`, reducedMotion: true });

  // Part A: Export cancelled when account changes while awaiting exportBackupSnapshot
  let validExport = true;
  let releaseExport!: (res: BackgroundResponse) => void;
  const origCreateObjectUrl = URL.createObjectURL;
  let objectUrlCalls = 0;
  URL.createObjectURL = () => {
    objectUrlCalls += 1;
    return 'blob:should-not-download';
  };
  try {
    const exportPromise = exportAllData({
      detectedEmail: 'alice@example.com',
      isStillValid: () => validExport,
      sendMessage: () => new Promise<BackgroundResponse>((resolve) => {
        releaseExport = resolve;
      })
    });
    // Account switches before snapshot arrives
    validExport = false;
    releaseExport({
      ok: true,
      backupSnapshot: {
        projects: { schemaVersion: CURRENT_SCHEMA_VERSION, projects: [], chatIndex: {}, uiPrefs: { projectsCollapsed: false } },
        prompts: null
      }
    });
    await assert.rejects(exportPromise, /Google account changed/i);
    assert.equal(objectUrlCalls, 0, 'Stale export must not trigger download');
  } finally {
    URL.createObjectURL = origCreateObjectUrl;
  }

  // Part B: Restore cancelled when account changes while reading file before sending restoreBackup
  let validRestore = true;
  let restoreSendCount = 0;
  let releaseFileRead!: (text: string) => void;
  const fakeFile = {
    text: () => new Promise<string>((resolve) => {
      releaseFileRead = resolve;
    })
  } as unknown as File;

  const restorePromise = importData(fakeFile, {
    detectedEmail: 'alice@example.com',
    isStillValid: () => validRestore,
    sendMessage: async () => {
      restoreSendCount += 1;
      return { ok: true };
    }
  });
  validRestore = false;
  releaseFileRead(JSON.stringify({
    version: 1,
    exportedAt: new Date().toISOString(),
    projects: { schemaVersion: CURRENT_SCHEMA_VERSION, projects: [], chatIndex: {}, uiPrefs: { projectsCollapsed: false } },
    prompts: null
  }));
  const restoreResult = await restorePromise;
  assert.equal(restoreResult.success, false);
  assert.match(restoreResult.message, /Google account changed/i);
  assert.equal(restoreSendCount, 0, 'Stale restore must not send restoreBackup');
  void dom;
});

test('19. P2-4 regression: Firefox MV3 without Navigation API or storage.session switches accounts via real popstate and MutationObserver without manual rescanNow()', async () => {
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local, session: null });
  cleanups.push(() => service.dispose());

  await service.handleMessage({
    type: 'upsertProject',
    detectedEmail: 'alice@example.com',
    project: makeProject('p-ff-alice', 'Firefox Alice', 100),
    editing: false
  });
  await service.handleMessage({
    type: 'upsertProject',
    detectedEmail: 'bob@example.com',
    project: makeProject('p-ff-bob', 'Firefox Bob', 200),
    editing: false
  });

  const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/u/0/app`, reducedMotion: true });
  // Explicitly ensure Navigation API is absent (Firefox MV3)
  Object.defineProperty(dom.window, 'navigation', { configurable: true, writable: true, value: undefined });
  const surface = buildAccountGeminiSurface(
    dom,
    [{ id: 'chat-ff-a1', title: 'Alice FF Chat', hrefPrefix: '/u/0/app/' }],
    'alice@example.com'
  );

  const runtime = createContentRuntime({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged,
    accountDetectTimeoutMs: 250,
    accountDetectPollMs: 15
  });
  cleanups.push(() => runtime.dispose());
  await runtime.start();
  await flushTicks(40);

  // Initial state is Alice (NO rescanNow called)
  const initialAcc = runtime.getAccountState();
  assert.equal(initialAcc.status, 'resolved');
  if (initialAcc.status === 'resolved') assert.equal(initialAcc.email, 'alice@example.com');
  assert.deepEqual(runtime.getStateSnapshot().projects.map((p) => p.id), ['p-ff-alice']);

  // Simulate real Firefox SPA switch to Bob: URL changes + popstate fires, followed by avatar + chat list DOM mutations
  dom.window.location.href = `${DEFAULT_GEMINI_ORIGIN}/u/1/app`;
  dom.window.dispatchEvent(new FixtureEvent('popstate'));
  await flushTicks(30);

  surface.accountAnchor!.setAttribute('aria-label', 'Google Account: Bob (bob@example.com)');
  surface.list.innerHTML = '';
  const bobRow = addElement(surface.list, 'div', { 'data-test-id': 'conversation' });
  addElement(bobRow, 'a', { href: '/u/1/app/chat-ff-b1' }, 'Bob FF Chat');
  FakeMutationObserver.flush([
    { type: 'attributes', target: surface.accountAnchor!, attributeName: 'aria-label' },
    { type: 'childList', target: surface.list, addedNodes: [bobRow] }
  ]);
  await flushTicks(80);

  // Must automatically resolve Bob and load Bob's projects purely from real events (zero rescanNow calls)
  const bobAcc = runtime.getAccountState();
  assert.equal(bobAcc.status, 'resolved');
  if (bobAcc.status === 'resolved') assert.equal(bobAcc.email, 'bob@example.com');
  assert.deepEqual(runtime.getStateSnapshot().projects.map((p) => p.id), ['p-ff-bob']);
});

test('20. Round-3 regressions: PATCH 503 re-reads concurrent update, cancel during snapshot read & reconnect aborts commit, direct-connect meta failure retains retry, fold rollback skips superseded ops, and late restore UI is discarded', async () => {
  // (1) P1-3: PATCH 503 must NOT blind-retry stale body in transport layer; conflict loop must re-read concurrent write and merge!
  {
    const local = new InMemoryStorageArea();
    const server = new MockDriveServer();
    server.accountEmail = 'alice@example.com';
    server.seedEnvelope(
      DRIVE_SYNC_FILENAME,
      {
        projects: [{ id: 'p-legacy-503', name: 'Legacy 503', icon: 'default', iconStyle: 'duotone', createdAt: 100, updatedAt: 200, sortIndex: 0 }],
        chats: [],
        prompts: [],
        tombstones: createEmptyTombstones()
      },
      1,
      200,
      100
    );
    const drive = new GoogleDriveSyncClient({
      local,
      identity: createIdentity(server),
      fetchImpl: server.fetchImpl,
      retryDelayMs: 0
    });
    const service = createBackgroundService({ local, drive });
    cleanups.push(() => service.dispose());

    const init = await service.handleMessage({ type: 'connectGoogleDrive', detectedEmail: 'alice@example.com' });
    assert.equal(init.ok, true);
    const attemptId = init.connectAttemptId!;

    const primary = server.seedEnvelope(
      DRIVE_ACCOUNT_SYNC_FILENAME,
      {
        projects: [{ id: 'p-remote-before-503', name: 'Remote V1', icon: 'coding', iconStyle: 'duotone', createdAt: 100, updatedAt: 250, sortIndex: 1 }],
        chats: [],
        prompts: [],
        tombstones: createEmptyTombstones()
      },
      1,
      250,
      200
    );

    let injected503 = false;
    server.onBeforeRequest = ({ method, pathname }) => {
      if (method === 'PATCH' && pathname === `/upload/drive/v3/files/${primary.id}` && !injected503) {
        injected503 = true;
        // Simulate HTTP 503 on PATCH while another device commits p-written-during-503!
        server.mutateEnvelope(
          primary.id,
          {
            projects: [
              { id: 'p-remote-before-503', name: 'Remote V1', icon: 'coding', iconStyle: 'duotone', createdAt: 100, updatedAt: 250, sortIndex: 1 },
              { id: 'p-written-during-503', name: 'Concurrent 503 Edit', icon: 'research', iconStyle: 'duotone', createdAt: 100, updatedAt: 400, sortIndex: 2 }
            ],
            chats: [],
            prompts: [],
            tombstones: createEmptyTombstones()
          },
          2,
          400
        );
        server.failNextRequests.push({ status: 503 });
      }
    };

    const res = await service.handleMessage({
      type: 'connectGoogleDrive',
      detectedEmail: 'alice@example.com',
      legacyDriveAction: 'copy',
      connectAttemptId: attemptId
    });
    assert.equal(res.ok, true);
    assert.equal(res.syncStatus?.enabled, true);

    const finalState = (await service.handleMessage({ type: 'getState', detectedEmail: 'alice@example.com' })).state!;
    const ids = new Set(finalState.projects.map((p) => p.id));
    assert.equal(ids.has('p-legacy-503'), true);
    assert.equal(ids.has('p-written-during-503'), true, '503 on PATCH must re-read and merge concurrent update instead of blind retry');
  }

  // (2) P1-4: Cancel arriving during readRawLocalSnapshot window before persistMeta({ enabled: true }) aborts commit;
  //           and reconnect path propagates attemptId so mid-reconcile cancel aborts without uploading.
  {
    const local = new InMemoryStorageArea();
    const server = new MockDriveServer();
    server.accountEmail = 'alice@example.com';
    const drive = new GoogleDriveSyncClient({
      local,
      identity: createIdentity(server),
      fetchImpl: server.fetchImpl,
      retryDelayMs: 0
    });
    const service = createBackgroundService({ local, drive });
    cleanups.push(() => service.dispose());

    const aliceScope = (await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'alice@example.com' })).scopeKey!;
    const aliceKeys = getScopeKeySet(aliceScope);
    const attemptId = 'attempt-snapshot-window';

    let uploadedToDrive = false;
    server.onBeforeRequest = ({ method, pathname }) => {
      if (method === 'POST' && pathname === '/upload/drive/v3/files') {
        uploadedToDrive = true;
      }
    };

    let pausedInCommitSnapshot = false;
    let releaseSnapshotRead!: () => void;
    let reachedSnapshotRead!: () => void;
    const reachedSnapshotPromise = new Promise<void>((resolve) => {
      reachedSnapshotRead = resolve;
    });
    local.onBeforeGet = async (keys) => {
      if (uploadedToDrive && !pausedInCommitSnapshot && Array.isArray(keys) && keys.includes(aliceKeys.projectsKey)) {
        pausedInCommitSnapshot = true;
        reachedSnapshotRead();
        await new Promise<void>((resolve) => {
          releaseSnapshotRead = resolve;
        });
      }
    };

    const connectPromise = service.handleMessage({
      type: 'connectGoogleDrive',
      detectedEmail: 'alice@example.com',
      connectAttemptId: attemptId
    });
    await reachedSnapshotPromise;

    // Cancel arrives right inside the readRawLocalSnapshot window before persistMeta({ enabled: true })!
    const cancelPromise = service.handleMessage({
      type: 'connectGoogleDrive',
      detectedEmail: 'alice@example.com',
      legacyDriveAction: 'cancel',
      connectAttemptId: attemptId
    });
    releaseSnapshotRead();

    const [connectRes, cancelRes] = await Promise.all([connectPromise, cancelPromise]);
    assert.equal(cancelRes.ok, true);
    assert.equal(connectRes.ok, false);
    assert.equal(connectRes.staleAttempt, true);
    const statusAfterCancel = await service.handleMessage({ type: 'getSyncStatus', detectedEmail: 'alice@example.com' });
    assert.equal(statusAfterCancel.syncStatus?.enabled, false, 'Cancel during readRawLocalSnapshot must block enabled=true commit');

    // Now connect normally, then test reconnect cancel with attemptId
    local.onBeforeGet = null;
    server.onBeforeRequest = null;
    const enabledRes = await service.handleMessage({
      type: 'connectGoogleDrive',
      detectedEmail: 'alice@example.com',
      connectAttemptId: 'attempt-enable-ok'
    });
    assert.equal(enabledRes.ok, true);
    assert.equal(enabledRes.syncStatus?.enabled, true);

    const reconnectAttemptId = 'attempt-reconnect-cancel';
    let releaseReconnectList!: () => void;
    let reachedReconnectList!: () => void;
    const reconnectListReached = new Promise<void>((resolve) => {
      reachedReconnectList = resolve;
    });
    let pausedListOnce = false;
    server.onBeforeRequest = async ({ method, pathname }) => {
      if (method === 'GET' && pathname === '/drive/v3/files' && !pausedListOnce) {
        pausedListOnce = true;
        reachedReconnectList();
        await new Promise<void>((resolve) => {
          releaseReconnectList = resolve;
        });
      }
    };

    const reconnectPromise = service.handleMessage({
      type: 'connectGoogleDrive',
      detectedEmail: 'alice@example.com',
      connectAttemptId: reconnectAttemptId
    });
    await reconnectListReached;

    const cancelReconnect = service.handleMessage({
      type: 'connectGoogleDrive',
      detectedEmail: 'alice@example.com',
      legacyDriveAction: 'cancel',
      connectAttemptId: reconnectAttemptId
    });
    releaseReconnectList();

    const [reconnectRes] = await Promise.all([reconnectPromise, cancelReconnect]);
    assert.equal(reconnectRes.ok, false);
    assert.equal(reconnectRes.staleAttempt, true, 'Cancelled reconnect attempt must abort with staleAttempt');
  }

  // (3) P1-5: Direct connect path (no legacy Drive file) retains pendingConnectAttempt on persistMeta failure
  {
    const local = new InMemoryStorageArea();
    const server = new MockDriveServer();
    server.accountEmail = 'alice@example.com';
    const drive = new GoogleDriveSyncClient({
      local,
      identity: createIdentity(server),
      fetchImpl: server.fetchImpl,
      retryDelayMs: 0
    });
    const service = createBackgroundService({ local, drive });
    cleanups.push(() => service.dispose());

    const aliceScope = (await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'alice@example.com' })).scopeKey!;
    const syncMetaKey = getScopeKeySet(aliceScope).syncMetaKey;
    const directAttemptId = 'attempt-direct-meta-fail';

    local.failNextSetMatcher = (items) =>
      Object.hasOwn(items, syncMetaKey) &&
      Boolean((items[syncMetaKey] as { enabled?: boolean } | undefined)?.enabled)
        ? new Error('QuotaExceededError')
        : null;

    const failedDirect = await service.handleMessage({
      type: 'connectGoogleDrive',
      detectedEmail: 'alice@example.com',
      connectAttemptId: directAttemptId
    });
    assert.equal(failedDirect.ok, false);
    assert.equal(failedDirect.syncStatus?.enabled, false);
    assert.equal(failedDirect.connectAttemptId, directAttemptId, 'Direct connect persistMeta failure must retain pendingConnectAttempt');

    // Retrying with the preserved attemptId (via skip or direct reconnect) succeeds cleanly
    const retriedDirect = await service.handleMessage({
      type: 'connectGoogleDrive',
      detectedEmail: 'alice@example.com',
      legacyDriveAction: 'skip',
      connectAttemptId: directAttemptId
    });
    assert.equal(retriedDirect.ok, true);
    assert.equal(retriedDirect.syncStatus?.enabled, true);
  }

  // (4) P2-1: Failed old fold batch must NOT restore an add after user subsequently unfolded (even if Batch 2 already drained pendingDeletes)
  {
    const local = new InMemoryStorageArea();
    const service = createBackgroundService({ local });
    cleanups.push(() => service.dispose());

    const aliceScope = (await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'alice@example.com' })).scopeKey!;
    const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app/conv-fold-order`, reducedMotion: true });
    const main = addElement(dom.body, 'main');
    const respRoot = addElement(main, 'model-response', { 'data-response-id': 'resp-order-1' });
    const markdown = addElement(respRoot, 'div', { class: 'markdown' }, 'E'.repeat(240));
    respRoot.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 720 });
    markdown.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 720 });
    Object.defineProperty(markdown, 'scrollHeight', { configurable: true, get: () => 720 });

    let mergeCall = 0;
    let rejectBatch1!: (err: Error) => void;
    let batch1Started!: () => void;
    const batch1StartedPromise = new Promise<void>((resolve) => {
      batch1Started = resolve;
    });

    initGeminiResponseFolding({
      minTextLength: 40,
      sendMessage: async (msg) => {
        if (msg.type === 'mergeResponseFolds') {
          mergeCall += 1;
          if (mergeCall === 1) {
            batch1Started();
            return await new Promise<BackgroundResponse>((_resolve, reject) => {
              rejectBatch1 = reject;
            });
          }
        }
        return service.handleMessage(msg);
      },
      accountContext: {
        status: 'resolved',
        email: 'alice@example.com',
        scopeKey: aliceScope,
        responseFoldsKey: getScopeKeySet(aliceScope).responseFoldsKey
      }
    });
    cleanups.push(() => disposeGeminiResponseFolding());
    await flushTicks(40);

    const foldBtn = respRoot.querySelector('.gp-rf-button') as FixtureElement;
    assert.ok(foldBtn);

    // Fold -> wait for Batch 1 to start in flight
    foldBtn.click();
    await batch1StartedPromise;

    // While Batch 1 (add) is still in flight, user unfolds -> wait >180ms so Batch 2 drains pendingDeletes onto persistTail!
    foldBtn.click();
    await flushTicks(220);

    // Now reject old Batch 1 -> Batch 1 MUST NOT re-add resp-order-1 over the newer unfold!
    rejectBatch1(new Error('Old batch 1 failed'));
    await flushTicks(80);

    assert.equal(markdown.classList.contains('gp-rf-collapsed'), false);
    const finalFolds = await service.handleMessage({ type: 'getResponseFoldingState', detectedEmail: 'alice@example.com' });
    assert.equal(finalFolds.ok, true);
    if (finalFolds.ok) {
      assert.deepEqual(finalFolds.foldedKeys, [], 'Failed older fold batch must not resurrect fold after newer unfold');
    }
    disposeGeminiResponseFolding();
  }

  // (5) P2-3: Late restoreBackup response (success or failure) after account switch discards UI onComplete callback
  {
    const dom = createDomFixture({ lang: 'en', url: `${DEFAULT_GEMINI_ORIGIN}/app`, reducedMotion: true });
    for (const outcome of ['success', 'error'] as const) {
      let valid = true;
      let onCompleteCalls = 0;
      let releaseRestore!: (res: BackgroundResponse) => void;

      let createdInput: FixtureElement | null = null;
      const origCreateElement = dom.document.createElement.bind(dom.document);
      dom.document.createElement = ((tag: string) => {
        const el = origCreateElement(tag);
        if (tag === 'input') createdInput = el;
        return el;
      }) as typeof dom.document.createElement;

      try {
        triggerImport(
          () => {
            onCompleteCalls += 1;
          },
          {
            detectedEmail: 'alice@example.com',
            isStillValid: () => valid,
            sendMessage: () => new Promise<BackgroundResponse>((resolve) => {
              releaseRestore = resolve;
            })
          }
        );

        assert.ok(createdInput);
        const inputEl = createdInput as unknown as {
          files: unknown[];
          onchange: (() => Promise<void>) | null;
        };
        inputEl.files = [
          {
            text: async () =>
              JSON.stringify({
                version: 1,
                exportedAt: new Date().toISOString(),
                projects: { schemaVersion: CURRENT_SCHEMA_VERSION, projects: [], chatIndex: {}, uiPrefs: { projectsCollapsed: false } },
                prompts: null
              })
          }
        ];
        const onchangePromise = inputEl.onchange!();
        await flushTicks(10);

        // Account switches while restoreBackup is in flight!
        valid = false;
        releaseRestore(outcome === 'success' ? { ok: true } : { ok: false, error: 'Restore failed' });
        await onchangePromise;

        assert.equal(onCompleteCalls, 0, `Late restoreBackup ${outcome} after account switch must discard UI callback`);
      } finally {
        dom.document.createElement = origCreateElement;
      }
    }
  }
});
