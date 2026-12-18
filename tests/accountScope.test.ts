import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCOUNT_ISOLATION_ENABLED_KEY,
  copyScopeDataIfEmpty,
  DEFAULT_ACCOUNT_ID,
  LEGACY_MIGRATION_MARKER_KEY,
  promoteFallbackAccountIfNeeded,
  RESPONSE_FOLDING_ENABLED_BASE_KEY,
  SHARED_ACCOUNT_SCOPE_ID,
  extractAccountFallbackFromUrl,
  extractEmailFromText,
  getAccountIsolationEnabled,
  getActiveGeminiAccountId,
  getEffectiveScopeId,
  getPromptsSharedAcrossAccounts,
  isEmailAccountId,
  migrateLegacyStorageIfNeeded,
  normalizeAccountId,
  resolveEffectiveAccountScope,
  resolveEffectivePromptsScope,
  scopedStorageKey,
  setAccountIsolationEnabled,
  setPromptsSharedAcrossAccounts,
  waitForActiveGeminiAccountId
} from '../src/shared/accountScope';
import { STORAGE_KEY } from '../src/shared/storage';
import { PROMPTS_KEY } from '../src/shared/prompts';
import { RESPONSE_FOLDS_KEY } from '../src/shared/responseFolding';
import { DRIVE_AUTH_STORAGE_KEY, DRIVE_SYNC_FILENAME, SYNC_LOCAL_META_KEY, SyncLocalMeta } from '../src/shared/sync';
import { createBackgroundService } from '../src/background/service';
import { StorageAreaLike } from '../src/background/cloudSync';
import { DriveAuthToken, GoogleDriveSyncClient, IdentityAuthLike } from '../src/background/googleDriveSync';
import { Project } from '../src/shared/types';

const GEMINI_ORIGIN = 'https://gemini.google.com';

function geminiUrl(path: string): string {
  return `${GEMINI_ORIGIN}${path}`;
}

function clone<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

class MockLocalStorage implements StorageAreaLike {
  public data: Record<string, unknown> = {};

  async get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>> {
    if (keys === undefined || keys === null) return clone(this.data);
    if (typeof keys === 'string') {
      return Object.hasOwn(this.data, keys) ? { [keys]: clone(this.data[keys]) } : {};
    }
    if (Array.isArray(keys)) {
      const out: Record<string, unknown> = {};
      for (const k of keys) {
        if (Object.hasOwn(this.data, k)) out[k] = clone(this.data[k]);
      }
      return out;
    }
    const out: Record<string, unknown> = {};
    for (const [k, def] of Object.entries(keys)) {
      out[k] = Object.hasOwn(this.data, k) ? clone(this.data[k]) : clone(def);
    }
    return out;
  }

  async set(items: Record<string, unknown>): Promise<void> {
    for (const [k, v] of Object.entries(items)) {
      this.data[k] = clone(v);
    }
  }

  async remove(keys: string | string[]): Promise<void> {
    for (const k of Array.isArray(keys) ? keys : [keys]) {
      delete this.data[k];
    }
  }
}

function makeMockDoc(ariaLabels: string[]) {
  return {
    querySelectorAll(selector: string) {
      if (!selector.includes('aria-label')) return [];
      return ariaLabels.map((label) => ({
        getAttribute(name: string) {
          return name === 'aria-label' ? label : null;
        }
      }));
    }
  } as unknown as Document;
}

function makeProject(id: string, name: string, now: number): Project {
  return {
    id,
    name,
    icon: 'default',
    iconStyle: 'duotone',
    createdAt: now,
    updatedAt: now,
    sortIndex: 0
  };
}

class MultiAccountMockDrive {
  public accountByToken = new Map<string, string>();
  public filesByAccount = new Map<string, Array<{ id: string; content: string; modifiedTime: string; version: string }>>();
  public nextAuthAccount = 'alice@example.com';
  private tokenSeq = 0;
  private fileSeq = 0;

  public createIdentity(): IdentityAuthLike {
    const redirectBase = geminiUrl('/oauth-callback');
    return {
      getRedirectURL: () => redirectBase,
      launchWebAuthFlow: async ({ url, interactive }) => {
        const parsed = new URL(url);
        const state = parsed.searchParams.get('state') || '';
        const loginHint = parsed.searchParams.get('login_hint');
        const email = interactive ? this.nextAuthAccount : (loginHint || this.nextAuthAccount);
        this.tokenSeq += 1;
        const token = `tok_${this.tokenSeq}_${email}`;
        this.accountByToken.set(token, email);
        return `${redirectBase}#access_token=${encodeURIComponent(token)}&expires_in=3600&state=${encodeURIComponent(state)}`;
      }
    };
  }

  public fetchImpl: typeof fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const auth = new Headers(init.headers).get('Authorization') || '';
    const token = auth.replace(/^Bearer\s+/i, '').trim();
    const account = this.accountByToken.get(token);
    if (!account) {
      return new Response(JSON.stringify({ error: { code: 401 } }), { status: 401 });
    }

    if (url.includes('/drive/v3/about')) {
      return new Response(JSON.stringify({ user: { emailAddress: account } }), { status: 200 });
    }

    const files = this.filesByAccount.get(account) ?? [];
    this.filesByAccount.set(account, files);
    const method = (init.method || 'GET').toUpperCase();

    if (method === 'GET' && url.includes('spaces=appDataFolder')) {
      return new Response(
        JSON.stringify({
          files: files.map((f) => ({ id: f.id, modifiedTime: f.modifiedTime, version: f.version }))
        }),
        { status: 200 }
      );
    }

    if (method === 'GET' && url.includes('alt=media')) {
      const id = decodeURIComponent(url.split('/files/')[1].split('?')[0]);
      const found = files.find((f) => f.id === id);
      if (!found) return new Response('Not Found', { status: 404 });
      return new Response(found.content, { status: 200 });
    }

    if (method === 'POST' && url.includes('uploadType=multipart')) {
      const body = String(init.body || '');
      const parts = body.split('\r\n\r\n');
      const jsonBody = parts[2]?.split('\r\n--')[0] ?? '{}';
      this.fileSeq += 1;
      const created = {
        id: `file_${account}_${this.fileSeq}`,
        content: jsonBody,
        modifiedTime: '2026-12-17T00:00:01.000Z',
        version: '1'
      };
      files.push(created);
      return new Response(JSON.stringify(created), { status: 200 });
    }

    if (method === 'PATCH' && url.includes('uploadType=media')) {
      const id = decodeURIComponent(url.split('/files/')[1].split('?')[0]);
      const found = files.find((f) => f.id === id);
      if (!found) return new Response('Not Found', { status: 404 });
      found.content = String(init.body || '');
      found.version = String(Number(found.version) + 1);
      return new Response(JSON.stringify(found), { status: 200 });
    }

    return new Response('Unhandled', { status: 500 });
  };
}

test('accountScope: normalization, DOM email extraction, URL fallback, and scopedStorageKey', () => {
  assert.equal(normalizeAccountId('Alice@Example.COM '), 'alice@example.com');
  assert.equal(normalizeAccountId('u_2'), 'u_2');
  assert.equal(normalizeAccountId(''), DEFAULT_ACCOUNT_ID);
  assert.equal(normalizeAccountId('invalid space'), DEFAULT_ACCOUNT_ID);

  assert.equal(isEmailAccountId('alice@example.com'), true);
  assert.equal(isEmailAccountId('u_0'), false);
  assert.equal(isEmailAccountId('default'), false);

  assert.equal(extractEmailFromText('Google Account: Alice (Alice.Dev@gmail.com)'), 'alice.dev@gmail.com');
  assert.equal(extractEmailFromText('No email here'), null);

  assert.equal(extractAccountFallbackFromUrl(geminiUrl('/u/1/app/abc123')), 'u_1');
  assert.equal(extractAccountFallbackFromUrl(geminiUrl('/u/0/')), 'u_0');
  assert.equal(extractAccountFallbackFromUrl(geminiUrl('/app/abc123')), 'default');

  assert.equal(
    scopedStorageKey(STORAGE_KEY, 'Alice@Example.com'),
    `${STORAGE_KEY}::alice@example.com`
  );
  assert.equal(
    scopedStorageKey(DRIVE_AUTH_STORAGE_KEY, 'u_1'),
    `${DRIVE_AUTH_STORAGE_KEY}::u_1`
  );

  const domDoc = makeMockDoc(['Google Account: Alice (alice@example.com)']);
  assert.equal(
    getActiveGeminiAccountId(domDoc, geminiUrl('/u/1/app')),
    'alice@example.com'
  );

  const emptyDoc = makeMockDoc([]);
  assert.equal(
    getActiveGeminiAccountId(emptyDoc, geminiUrl('/u/1/app')),
    'u_1'
  );
  assert.equal(
    getActiveGeminiAccountId(emptyDoc, geminiUrl('/app')),
    'default'
  );
});

test('accountScope: waitForActiveGeminiAccountId resolves early when DOM email appears and falls back on timeout', async () => {
  let labels: string[] = [];
  const dynamicDoc = {
    querySelectorAll(selector: string) {
      if (!selector.includes('aria-label')) return [];
      return labels.map((label) => ({
        getAttribute(name: string) {
          return name === 'aria-label' ? label : null;
        }
      }));
    }
  } as unknown as Document;

  setTimeout(() => {
    labels = ['Google Account: Bob (bob@example.com)'];
  }, 60);

  const resolved = await waitForActiveGeminiAccountId(500, {
    pollIntervalMs: 25,
    doc: dynamicDoc,
    url: geminiUrl('/u/1/app')
  });
  assert.equal(resolved, 'bob@example.com');

  const emptyDoc = makeMockDoc([]);
  const fallback = await waitForActiveGeminiAccountId(80, {
    pollIntervalMs: 25,
    doc: emptyDoc,
    url: geminiUrl('/u/2/app')
  });
  assert.equal(fallback, 'u_2');
});

test('accountScope: one-time legacy migration moves unscoped keys to first account without duplicating to second account', async () => {
  const storage = new MockLocalStorage();
  storage.data[STORAGE_KEY] = {
    schemaVersion: 1,
    projects: [makeProject('p1', 'Legacy Work', 1000)],
    chatIndex: {},
    uiPrefs: { projectsCollapsed: false, iconMotionEnabled: true }
  };
  storage.data[PROMPTS_KEY] = { version: 1, prompts: {} };
  storage.data[DRIVE_AUTH_STORAGE_KEY] = {
    accessToken: 'legacy_tok',
    expiresAt: 9_999_999,
    loginHint: 'alice@example.com'
  };
  storage.data[RESPONSE_FOLDING_ENABLED_BASE_KEY] = false;
  storage.data[RESPONSE_FOLDS_KEY] = { 'chat1::0': 1 };

  const migratedA = await migrateLegacyStorageIfNeeded('alice@example.com', storage);
  assert.equal(migratedA, true);

  assert.ok(storage.data[LEGACY_MIGRATION_MARKER_KEY]);
  assert.equal(storage.data[STORAGE_KEY], undefined, 'Legacy projects key must be removed');
  assert.equal(storage.data[PROMPTS_KEY], undefined, 'Legacy prompts key must be removed');
  assert.equal(storage.data[DRIVE_AUTH_STORAGE_KEY], undefined, 'Legacy Drive auth key must be removed');
  assert.equal(storage.data[RESPONSE_FOLDING_ENABLED_BASE_KEY], false, 'Global UI preference stays unscoped');
  assert.equal(storage.data[RESPONSE_FOLDS_KEY], undefined);

  assert.ok(storage.data[scopedStorageKey(STORAGE_KEY, 'alice@example.com')]);
  assert.ok(storage.data[scopedStorageKey(PROMPTS_KEY, 'alice@example.com')]);
  assert.ok(storage.data[scopedStorageKey(DRIVE_AUTH_STORAGE_KEY, 'alice@example.com')]);
  assert.deepEqual(storage.data[scopedStorageKey(RESPONSE_FOLDS_KEY, 'alice@example.com')], { 'chat1::0': 1 });

  // Secondary account must NOT inherit legacy data.
  const migratedB = await migrateLegacyStorageIfNeeded('bob@example.com', storage);
  assert.equal(migratedB, false);
  assert.equal(storage.data[scopedStorageKey(STORAGE_KEY, 'bob@example.com')], undefined);
  assert.equal(storage.data[scopedStorageKey(DRIVE_AUTH_STORAGE_KEY, 'bob@example.com')], undefined);
});

test('multi-account isolation: projects, prompts, response folds, Drive OAuth, and mismatch guardrail', async () => {
  const local = new MockLocalStorage();
  const driveServer = new MultiAccountMockDrive();
  let now = 1_700_000_000_000;
  const clock = () => {
    now += 1000;
    return now;
  };

  const driveClient = new GoogleDriveSyncClient({
    local,
    identity: driveServer.createIdentity(),
    fetchImpl: driveServer.fetchImpl,
    now: clock,
    retryDelayMs: 0
  });

  const service = createBackgroundService({
    local,
    drive: driveClient,
    now: clock,
    debounceMs: 5
  });

  try {
    const accountA = 'alice@example.com';
    const accountB = 'bob@example.com';

    // 1. Account A and Account B maintain separate projects, chats, prompts, and response folds
    await service.handleMessage({
      type: 'upsertProject',
      accountId: accountA,
      project: makeProject('proj-a', 'Alice Project', now),
      editing: false
    });
    await service.handleMessage({
      type: 'moveChat',
      accountId: accountA,
      conversationId: 'chat_a_1',
      projectId: 'proj-a',
      metadata: {
        conversationId: 'chat_a_1',
        title: 'Alice Chat',
        lastUrl: geminiUrl('/u/0/app/chat_a_1')
      }
    });
    const savePromptA = await service.handleMessage({
      type: 'savePrompt',
      accountId: accountA,
      prompt: { title: 'Alice Prompt', content: 'Hello from Alice' }
    });
    assert.equal(savePromptA.ok, true);
    await service.handleMessage({
      type: 'mergeResponseFolds',
      accountId: accountA,
      adds: ['chat_a_1::0'],
      deletes: [],
      maxRemembered: 100
    });

    await service.handleMessage({
      type: 'upsertProject',
      accountId: accountB,
      project: makeProject('proj-b', 'Bob Project', now),
      editing: false
    });
    const savePromptB = await service.handleMessage({
      type: 'savePrompt',
      accountId: accountB,
      prompt: { title: 'Bob Prompt', content: 'Hello from Bob' }
    });
    assert.equal(savePromptB.ok, true);

    const stateA = await service.handleMessage({ type: 'getState', accountId: accountA });
    const stateB = await service.handleMessage({ type: 'getState', accountId: accountB });
    assert.equal(stateA.ok, true);
    assert.equal(stateB.ok, true);
    if (stateA.ok && stateB.ok) {
      assert.deepEqual(stateA.state?.projects.map((p) => p.id), ['proj-a']);
      assert.deepEqual(Object.keys(stateA.state?.chatIndex ?? {}), ['chat_a_1']);
      assert.deepEqual(stateB.state?.projects.map((p) => p.id), ['proj-b']);
      assert.deepEqual(Object.keys(stateB.state?.chatIndex ?? {}), []);
    }

    const promptsA = await service.handleMessage({ type: 'getPrompts', accountId: accountA });
    const promptsB = await service.handleMessage({ type: 'getPrompts', accountId: accountB });
    const promptTitlesA = promptsA.ok ? Object.values(promptsA.prompts?.prompts ?? {}).map((p) => p.title) : [];
    const promptTitlesB = promptsB.ok ? Object.values(promptsB.prompts?.prompts ?? {}).map((p) => p.title) : [];
    assert.equal(promptTitlesA.includes('Alice Prompt'), true);
    assert.equal(promptTitlesA.includes('Bob Prompt'), false);
    assert.equal(promptTitlesB.includes('Bob Prompt'), true);
    assert.equal(promptTitlesB.includes('Alice Prompt'), false);

    assert.deepEqual(local.data[scopedStorageKey(RESPONSE_FOLDS_KEY, accountA)], { 'chat_a_1::0': 1 });
    assert.equal(local.data[scopedStorageKey(RESPONSE_FOLDS_KEY, accountB)], undefined);

    // 2. Account Mismatch Guardrail: connecting Account A tab while signed into Account B in OAuth must fail
    driveServer.nextAuthAccount = accountB;
    const mismatchRes = await service.handleMessage({ type: 'connectGoogleDrive', accountId: accountA });
    assert.equal(mismatchRes.ok, false);
    if (!mismatchRes.ok) {
      assert.match(mismatchRes.error, /account mismatch/i);
    }
    assert.equal(local.data[scopedStorageKey(DRIVE_AUTH_STORAGE_KEY, accountA)], undefined);
    assert.equal((local.data[scopedStorageKey(SYNC_LOCAL_META_KEY, accountA)] as SyncLocalMeta).enabled, false);
    assert.equal(driveServer.filesByAccount.get(accountB)?.length ?? 0, 0, 'Account A data must never upload to Account B Drive');

    // 3. Matching OAuth connects Account A and Account B independently to their own Drive appDataFolders
    driveServer.nextAuthAccount = accountA;
    const connectA = await service.handleMessage({ type: 'connectGoogleDrive', accountId: accountA });
    assert.equal(connectA.ok, true);

    driveServer.nextAuthAccount = accountB;
    const connectB = await service.handleMessage({ type: 'connectGoogleDrive', accountId: accountB });
    assert.equal(connectB.ok, true);

    const tokenA = local.data[scopedStorageKey(DRIVE_AUTH_STORAGE_KEY, accountA)] as DriveAuthToken;
    const tokenB = local.data[scopedStorageKey(DRIVE_AUTH_STORAGE_KEY, accountB)] as DriveAuthToken;
    assert.equal(tokenA.loginHint, accountA);
    assert.equal(tokenB.loginHint, accountB);
    assert.notEqual(tokenA.accessToken, tokenB.accessToken);

    const filesA = driveServer.filesByAccount.get(accountA) ?? [];
    const filesB = driveServer.filesByAccount.get(accountB) ?? [];
    assert.equal(filesA.length, 1);
    assert.equal(filesB.length, 1);
    assert.equal(filesA[0].content.includes('Alice Project'), true);
    assert.equal(filesA[0].content.includes('Bob Project'), false);
    assert.equal(filesB[0].content.includes('Bob Project'), true);
    assert.equal(filesB[0].content.includes('Alice Project'), false);

    // Confirm DRIVE_SYNC_FILENAME is unchanged
    assert.equal(DRIVE_SYNC_FILENAME, 'gemini-projects-sync-v1.json');
  } finally {
    service.dispose();
  }
});

test('accountScope: isolation toggle defaults to true, switches to shared mode without data loss, skips legacy migration when off, and relaxes Drive mismatch block', async () => {
  const local = new MockLocalStorage();
  const driveServer = new MultiAccountMockDrive();
  let now = 1_700_100_000_000;
  const clock = () => {
    now += 1000;
    return now;
  };

  // Defaults to true
  assert.equal(await getAccountIsolationEnabled(local), true);
  assert.equal(resolveEffectiveAccountScope('alice@example.com', true), 'alice@example.com');
  assert.equal(resolveEffectiveAccountScope('alice@example.com', false), SHARED_ACCOUNT_SCOPE_ID);
  assert.equal(await getEffectiveScopeId('alice@example.com', local), 'alice@example.com');

  // When isolation is false, legacy migration must not run or overwrite data
  await setAccountIsolationEnabled(false, local);
  assert.equal(local.data[ACCOUNT_ISOLATION_ENABLED_KEY], false);
  assert.equal(await getAccountIsolationEnabled(local), false);
  assert.equal(await getEffectiveScopeId('alice@example.com', local), SHARED_ACCOUNT_SCOPE_ID);

  local.data[STORAGE_KEY] = {
    schemaVersion: 1,
    projects: [makeProject('legacy-1', 'Legacy Unmigrated', now)],
    chatIndex: {},
    uiPrefs: { projectsCollapsed: false, iconMotionEnabled: true }
  };
  assert.equal(await migrateLegacyStorageIfNeeded('alice@example.com', local), false);
  assert.ok(local.data[STORAGE_KEY], 'Legacy key remains untouched while isolation is off');
  delete local.data[STORAGE_KEY];

  // Reset to isolated mode (true) and verify toggling On -> Off -> On preserves both buckets
  await setAccountIsolationEnabled(true, local);

  const driveClient = new GoogleDriveSyncClient({
    local,
    identity: driveServer.createIdentity(),
    fetchImpl: driveServer.fetchImpl,
    now: clock,
    retryDelayMs: 0
  });
  const service = createBackgroundService({
    local,
    drive: driveClient,
    now: clock,
    debounceMs: 5
  });

  try {
    const accountA = 'alice@example.com';
    const accountB = 'bob@example.com';

    // Isolated mode: save separate folders for Alice and Bob
    await service.handleMessage({
      type: 'upsertProject',
      accountId: accountA,
      project: makeProject('iso-a', 'Alice Isolated', now),
      editing: false
    });
    await service.handleMessage({
      type: 'upsertProject',
      accountId: accountB,
      project: makeProject('iso-b', 'Bob Isolated', now),
      editing: false
    });

    // Switch to Shared Mode (Off): both accounts share the shared bucket without deleting isolated data
    await setAccountIsolationEnabled(false, local);

    await service.handleMessage({
      type: 'upsertProject',
      accountId: accountA,
      project: makeProject('shared-1', 'Shared Folder', now),
      editing: false
    });

    const sharedFromA = await service.handleMessage({ type: 'getState', accountId: accountA });
    const sharedFromB = await service.handleMessage({ type: 'getState', accountId: accountB });
    assert.equal(sharedFromA.ok && sharedFromB.ok, true);
    if (sharedFromA.ok && sharedFromB.ok) {
      assert.deepEqual(sharedFromA.state?.projects.map((p) => p.id), ['shared-1']);
      assert.deepEqual(sharedFromB.state?.projects.map((p) => p.id), ['shared-1']);
    }

    // In Shared Mode, connecting Google Drive as Bob while on Alice's tab is allowed (mismatch guardrail relaxed)
    driveServer.nextAuthAccount = accountB;
    const sharedConnect = await service.handleMessage({ type: 'connectGoogleDrive', accountId: accountA });
    assert.equal(sharedConnect.ok, true);
    assert.ok(local.data[scopedStorageKey(DRIVE_AUTH_STORAGE_KEY, SHARED_ACCOUNT_SCOPE_ID)]);

    // Verify gp_account_isolation_enabled_v1 is NOT included in Drive sync payload
    const sharedDriveFiles = driveServer.filesByAccount.get(accountB) ?? [];
    assert.equal(sharedDriveFiles.length, 1);
    assert.equal(sharedDriveFiles[0].content.includes(ACCOUNT_ISOLATION_ENABLED_KEY), false);

    // Switch back to Isolated Mode (On): Alice and Bob still have their original isolated folders intact
    await setAccountIsolationEnabled(true, local);

    const restoredA = await service.handleMessage({ type: 'getState', accountId: accountA });
    const restoredB = await service.handleMessage({ type: 'getState', accountId: accountB });
    assert.equal(restoredA.ok && restoredB.ok, true);
    if (restoredA.ok && restoredB.ok) {
      assert.deepEqual(restoredA.state?.projects.map((p) => p.id), ['iso-a']);
      assert.deepEqual(restoredB.state?.projects.map((p) => p.id), ['iso-b']);
    }

    // Shared bucket data is still preserved in storage
    assert.ok(local.data[scopedStorageKey(STORAGE_KEY, SHARED_ACCOUNT_SCOPE_ID)]);
  } finally {
    service.dispose();
  }
});

test('accountScope Model B: shared prompts toggle, fallback u_0 promotion, assisted copy, and ownerAccount tracking', async () => {
  const local = new MockLocalStorage();
  let now = 1_700_200_000_000;
  const clock = () => {
    now += 1000;
    return now;
  };

  // 1. Shared prompts toggle defaults to false and shares prompts across isolated accounts when enabled
  assert.equal(await getPromptsSharedAcrossAccounts(local), false);
  assert.equal(resolveEffectivePromptsScope('alice@example.com', true, false), 'alice@example.com');
  assert.equal(resolveEffectivePromptsScope('alice@example.com', true, true), SHARED_ACCOUNT_SCOPE_ID);

  const service = createBackgroundService({ local, now: clock, debounceMs: 5 });
  try {
    const accountA = 'alice@example.com';
    const accountB = 'bob@example.com';

    await setPromptsSharedAcrossAccounts(true, local);
    assert.equal(await getPromptsSharedAcrossAccounts(local), true);

    await service.handleMessage({
      type: 'savePrompt',
      accountId: accountA,
      prompt: { title: 'Shared Prompt', content: 'Reusable template' }
    });
    const promptsFromB = await service.handleMessage({ type: 'getPrompts', accountId: accountB });
    const titlesB = promptsFromB.ok ? Object.values(promptsFromB.prompts?.prompts ?? {}).map((p) => p.title) : [];
    assert.equal(titlesB.includes('Shared Prompt'), true);

    // Folders remain isolated even while prompts are shared
    await service.handleMessage({
      type: 'upsertProject',
      accountId: accountA,
      project: makeProject('p-a', 'Alice Only', now),
      editing: false
    });
    const stateB = await service.handleMessage({ type: 'getState', accountId: accountB });
    assert.equal(stateB.ok && stateB.state?.projects.length === 0, true);

    // 2. ownerAccount is recorded on moved chats in Shared Mode
    await setAccountIsolationEnabled(false, local);
    await service.handleMessage({
      type: 'upsertProject',
      accountId: accountA,
      project: makeProject('p-shared', 'Shared Folder', now),
      editing: false
    });
    const moved = await service.handleMessage({
      type: 'moveChat',
      accountId: accountA,
      conversationId: 'chat_owner_test',
      projectId: 'p-shared',
      metadata: { conversationId: 'chat_owner_test', title: 'Owned by Alice', lastUrl: geminiUrl('/u/0/app/chat_owner_test') }
    });
    assert.equal(moved.ok && moved.state?.chatIndex['chat_owner_test']?.ownerAccount, accountA);

    // 3. Assisted copy copies isolated data into empty shared bucket without deleting source
    const copyStorage = new MockLocalStorage();
    copyStorage.data[scopedStorageKey(STORAGE_KEY, accountA)] = {
      schemaVersion: 1,
      projects: [makeProject('copy-1', 'Copied Folder', now)],
      chatIndex: {},
      uiPrefs: { projectsCollapsed: false, iconMotionEnabled: true }
    };
    assert.equal(await copyScopeDataIfEmpty(accountA, SHARED_ACCOUNT_SCOPE_ID, { includeProjects: true, includePrompts: true }, copyStorage), true);
    assert.ok(copyStorage.data[scopedStorageKey(STORAGE_KEY, SHARED_ACCOUNT_SCOPE_ID)]);
    assert.ok(copyStorage.data[scopedStorageKey(STORAGE_KEY, accountA)]);

    // 4. Fallback promotion moves orphaned u_0 projects into newly detected email account
    const fallbackStorage = new MockLocalStorage();
    fallbackStorage.data[scopedStorageKey(STORAGE_KEY, 'u_0')] = {
      schemaVersion: 1,
      projects: [makeProject('fb-1', 'Created While Loading', now)],
      chatIndex: {},
      uiPrefs: { projectsCollapsed: false, iconMotionEnabled: true }
    };
    assert.equal(await promoteFallbackAccountIfNeeded('u_0', accountA, fallbackStorage), true);
    assert.ok(fallbackStorage.data[scopedStorageKey(STORAGE_KEY, accountA)]);
    assert.equal(fallbackStorage.data[scopedStorageKey(STORAGE_KEY, 'u_0')], undefined);
  } finally {
    service.dispose();
  }
});

test('accountScope: shared prompts sync to active account Google Drive and restore on a second Chrome profile', async () => {
  const driveServer = new MultiAccountMockDrive();
  let now = 1_700_300_000_000;
  const clock = () => {
    now += 1000;
    return now;
  };
  const accountA = 'alice@example.com';
  driveServer.nextAuthAccount = accountA;

  // Profile 1: Isolated mode ON + Share prompts across accounts ON
  const localProfile1 = new MockLocalStorage();
  await setPromptsSharedAcrossAccounts(true, localProfile1);
  const service1 = createBackgroundService({
    local: localProfile1,
    drive: new GoogleDriveSyncClient({
      local: localProfile1,
      identity: driveServer.createIdentity(),
      fetchImpl: driveServer.fetchImpl,
      now: clock,
      retryDelayMs: 0
    }),
    now: clock,
    debounceMs: 5
  });

  // Profile 2: Fresh Chrome profile with same settings
  const localProfile2 = new MockLocalStorage();
  await setPromptsSharedAcrossAccounts(true, localProfile2);
  const service2 = createBackgroundService({
    local: localProfile2,
    drive: new GoogleDriveSyncClient({
      local: localProfile2,
      identity: driveServer.createIdentity(),
      fetchImpl: driveServer.fetchImpl,
      now: clock,
      retryDelayMs: 0
    }),
    now: clock,
    debounceMs: 5
  });

  try {
    const connect1 = await service1.handleMessage({ type: 'connectGoogleDrive', accountId: accountA });
    assert.equal(connect1.ok, true);

    await service1.handleMessage({
      type: 'upsertProject',
      accountId: accountA,
      project: makeProject('proj-sync-1', 'Cross-Profile Folder', now),
      editing: false
    });
    await service1.handleMessage({
      type: 'savePrompt',
      accountId: accountA,
      prompt: { title: 'Cross-Profile Shared Prompt', content: 'Always synced to Drive' }
    });
    await service1.flushSync();

    const remoteFiles = driveServer.filesByAccount.get(accountA) ?? [];
    assert.equal(remoteFiles.length, 1);
    assert.equal(remoteFiles[0].content.includes('Cross-Profile Folder'), true);
    assert.equal(remoteFiles[0].content.includes('Cross-Profile Shared Prompt'), true);

    // Connect Profile 2 to the same Google Drive and verify both folder and shared prompt arrive
    const connect2 = await service2.handleMessage({ type: 'connectGoogleDrive', accountId: accountA });
    assert.equal(connect2.ok, true);

    const state2 = await service2.handleMessage({ type: 'getState', accountId: accountA });
    assert.equal(state2.ok && state2.state?.projects.some((p) => p.name === 'Cross-Profile Folder'), true);

    const prompts2 = await service2.handleMessage({ type: 'getPrompts', accountId: accountA });
    const titles2 = prompts2.ok ? Object.values(prompts2.prompts?.prompts ?? {}).map((p) => p.title) : [];
    assert.equal(titles2.includes('Cross-Profile Shared Prompt'), true);
  } finally {
    service1.dispose();
    service2.dispose();
  }
});
