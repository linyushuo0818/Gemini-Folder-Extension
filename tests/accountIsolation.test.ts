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
import { fetchBackupPayload } from '../src/shared/backup';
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
  content: string;
}

class MockDriveServer {
  files: StoredDriveFile[] = [];
  validTokens = new Set<string>();
  accountEmail = 'alice@example.com';
  failNextRequests: Array<{ status?: number; throwError?: Error }> = [];
  deleteCalls: string[] = [];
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
      content: JSON.stringify(env)
    };
    this.files.push(file);
    return file;
  }

  fetchImpl: typeof fetch = async (input, init = {}) => {
    const fault = this.failNextRequests.shift();
    if (fault?.throwError) throw fault.throwError;
    if (fault?.status) {
      return new Response(JSON.stringify({ error: { code: fault.status } }), { status: fault.status });
    }
    const url = new URL(typeof input === 'string' ? input : input.toString());
    const method = (init.method || 'GET').toUpperCase();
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
        .map((f) => ({ id: f.id, modifiedTime: f.modifiedTime, version: String(f.version) }));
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
        content: body
      };
      this.files.push(file);
      return new Response(JSON.stringify({ id: file.id, modifiedTime: file.modifiedTime, version: String(file.version) }), { status: 200 });
    }

    if (method === 'PATCH' && url.pathname.startsWith('/upload/drive/v3/files/')) {
      const id = decodeURIComponent(url.pathname.slice('/upload/drive/v3/files/'.length));
      const file = this.files.find((f) => f.id === id);
      if (!file) return new Response('{}', { status: 404 });
      file.content = String(init.body || '');
      file.version += 1;
      file.modifiedTime = `2026-12-03T00:00:0${file.version}.000Z`;
      return new Response(JSON.stringify({ id: file.id, modifiedTime: file.modifiedTime, version: String(file.version) }), { status: 200 });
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
