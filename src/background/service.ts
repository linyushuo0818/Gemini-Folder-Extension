import {
  deriveAccountScopeId,
  EXPANDED_PROJECTS_SESSION_KEY,
  getScopeKeySet,
  LEGACY_MIGRATION_STATE_KEY,
  normalizeEmail,
  SCOPE_KEY_SALT_STORAGE_KEY,
  type ScopeKeySet
} from '../shared/accountScope';
import { createSeedData, normalizePromptsData, PROMPTS_KEY, PromptsData } from '../shared/prompts';
import { RESPONSE_FOLDS_KEY } from '../shared/responseFolding';
import { createEmptyState, isRecord, isSafeId, normalizeProjectsState, STORAGE_KEY } from '../shared/storage';
import {
  createDefaultLocalMeta,
  DRIVE_TOMBSTONES_BYTE_LIMIT,
  hasAnyTombstones,
  pruneAndBoundTombstones,
  sanitizeTombstones,
  SYNC_LOCAL_META_KEY
} from '../shared/sync';
import { BackgroundRequest, BackgroundResponse, StoredState } from '../shared/types';
import { CloudSyncManager, StorageAreaLike } from './cloudSync';
import type { GoogleDriveSyncClient } from './googleDriveSync';
import { handleBackupRequest } from './handlers/backupHandler';
import type { BackgroundHandlerContext } from './handlers/context';
import {
  handleGlobalResponseFoldingEnabled,
  handleGlobalReviewPromptUpdate,
  handlePrefsAndFoldsRequest,
  handleUnscopedResponseFoldingRead,
  incrementReviewPromptCoreAction
} from './handlers/prefsAndFoldsHandler';
import { handleProjectsRequest } from './handlers/projectsHandler';
import { handlePromptsRequest } from './handlers/promptsHandler';

export interface BackgroundServiceDeps {
  local: StorageAreaLike;
  session?: StorageAreaLike | null;
  drive?: GoogleDriveSyncClient | null;
  now?: () => number;
  randomUUID?: () => string;
  debounceMs?: number;
  staleIntervalMs?: number;
}

export interface BackgroundService {
  handleMessage: (message: BackgroundRequest) => Promise<BackgroundResponse>;
  initialize: () => Promise<void>;
  flushSync: () => Promise<void>;
  dispose: () => void;
}

interface ScopeRuntime {
  keys: ScopeKeySet;
  ctx: BackgroundHandlerContext;
  invalidateCache: () => void;
}

const ACCOUNT_UNCONFIRMED_ERROR = 'Google account could not be confirmed.';

function createScopeRuntime(
  deps: BackgroundServiceDeps,
  keys: ScopeKeySet,
  expectedEmail: string,
  clockNow: () => number,
  generateId: () => string,
  runReviewSerialized: <T>(task: () => Promise<T>) => Promise<T>,
  incrementReviewCoreAction: () => Promise<void>
): ScopeRuntime {
  let cachedState: StoredState | null = null;
  let cachedPrompts: PromptsData | null = null;
  let mutationTail: Promise<void> = Promise.resolve();
  let restoreBarrier: Promise<void> | null = null;

  // 单作用域串行化持久化队列，所有领域处理器共享同一实例以避免并发覆盖。
  function runSerialized<T>(task: () => Promise<T>): Promise<T> {
    const next = mutationTail.then(task, task);
    mutationTail = next.then(() => undefined, () => undefined);
    return next;
  }

  async function waitRestoreBarrier(): Promise<void> {
    while (restoreBarrier) {
      await restoreBarrier;
    }
  }

  function beginRestoreBarrier(): () => void {
    let releaseRestore!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseRestore = resolve;
    });
    const prevBarrier = restoreBarrier;
    const nextBarrier = prevBarrier ? prevBarrier.then(() => barrier) : barrier;
    restoreBarrier = nextBarrier;
    return () => {
      releaseRestore();
      if (restoreBarrier === nextBarrier) {
        restoreBarrier = null;
      }
    };
  }

  async function readRawLocalSnapshot() {
    const raw = await deps.local.get([keys.projectsKey, keys.promptsKey]);
    const hasLocalProjects = raw[keys.projectsKey] !== undefined;
    const hasLocalPrompts = raw[keys.promptsKey] !== undefined;

    let state: StoredState;
    if (cachedState) {
      state = cachedState;
    } else if (!hasLocalProjects) {
      state = createEmptyState();
    } else {
      const normalized = normalizeProjectsState(raw[keys.projectsKey]);
      if (!normalized) throw new Error('Could not read projects data.');
      state = normalized;
      cachedState = state;
    }

    let prompts: PromptsData;
    if (cachedPrompts) {
      prompts = cachedPrompts;
    } else if (!hasLocalPrompts) {
      prompts = { prompts: {}, version: 1 };
    } else {
      const normalized = normalizePromptsData(raw[keys.promptsKey]);
      if (!normalized) throw new Error('Could not read prompts. Please try again.');
      prompts = normalized;
      cachedPrompts = prompts;
    }

    return { hasLocalProjects, hasLocalPrompts, state, prompts };
  }

  async function applyPulledData(next: { state?: StoredState; prompts?: PromptsData }): Promise<void> {
    const patch: Record<string, unknown> = {};
    if (next.state) patch[keys.projectsKey] = next.state;
    if (next.prompts) patch[keys.promptsKey] = next.prompts;
    if (Object.keys(patch).length === 0) return;
    await deps.local.set(patch);
    if (next.state) cachedState = next.state;
    if (next.prompts) cachedPrompts = next.prompts;
  }

  const cloudSync = new CloudSyncManager({
    local: deps.local,
    drive: deps.drive ?? null,
    syncMetaKey: keys.syncMetaKey,
    driveAuthKey: keys.driveAuthKey,
    driveFileName: keys.driveFileName,
    expectedAccountEmail: expectedEmail,
    hooks: {
      readRawLocalSnapshot,
      applyPulledData,
      runSerialized
    },
    now: clockNow,
    randomUUID: generateId,
    debounceMs: deps.debounceMs,
    staleIntervalMs: deps.staleIntervalMs
  });

  async function loadLocalState(): Promise<StoredState> {
    if (cachedState) return cachedState;
    const raw = (await deps.local.get(keys.projectsKey))[keys.projectsKey];
    if (raw === undefined) {
      cachedState = createEmptyState();
      return cachedState;
    }
    const normalized = normalizeProjectsState(raw);
    if (!normalized) throw new Error('Could not read projects data.');
    cachedState = normalized;
    return cachedState;
  }

  async function loadLocalPromptsRaw(): Promise<PromptsData | null> {
    if (cachedPrompts) return cachedPrompts;
    const raw = (await deps.local.get(keys.promptsKey))[keys.promptsKey];
    if (raw === undefined) return null;
    const normalized = normalizePromptsData(raw);
    if (!normalized) throw new Error('Could not read prompts. Please try again.');
    cachedPrompts = normalized;
    return cachedPrompts;
  }

  async function getPrompts(): Promise<PromptsData> {
    const existing = await loadLocalPromptsRaw();
    if (existing) return existing;

    // 仅在本地与远端均未初始化时生成默认提示词，并立即调度后台同步，避免多端重复生成。
    const seeded = createSeedData();
    await deps.local.set({ [keys.promptsKey]: seeded });
    cachedPrompts = seeded;
    cloudSync.scheduleImmediatePush();
    return seeded;
  }

  async function commitState(nextState: StoredState): Promise<StoredState> {
    await deps.local.set({ [keys.projectsKey]: nextState });
    cachedState = nextState;
    return nextState;
  }

  const ctx: BackgroundHandlerContext = {
    local: deps.local,
    keys,
    cloudSync,
    clockNow,
    generateId,
    runSerialized,
    runReviewSerialized,
    waitRestoreBarrier,
    beginRestoreBarrier,
    getCachedState: () => cachedState,
    setCachedState: (next) => { cachedState = next; },
    getCachedPrompts: () => cachedPrompts,
    setCachedPrompts: (next) => { cachedPrompts = next; },
    loadLocalState,
    loadLocalPromptsRaw,
    getPrompts,
    commitState,
    readRawLocalSnapshot,
    incrementReviewCoreAction
  };

  return {
    keys,
    ctx,
    invalidateCache: () => {
      cachedState = null;
      cachedPrompts = null;
    }
  };
}

export function createBackgroundService(deps: BackgroundServiceDeps): BackgroundService {
  const clockNow = deps.now ?? (() => Date.now());
  const generateId = deps.randomUUID ?? (() => crypto.randomUUID());

  const runtimes = new Map<string, ScopeRuntime>();
  const scopeIdByEmail = new Map<string, string>();
  const expandedProjectsMemory = new Map<string, string[]>();
  let reviewTail: Promise<void> = Promise.resolve();
  let expandedTail: Promise<void> = Promise.resolve();
  let saltPromise: Promise<string> | null = null;
  let legacyMigrationDone = false;
  let legacyMigrationInFlight: Promise<void> | null = null;

  function runReviewSerialized<T>(task: () => Promise<T>): Promise<T> {
    const next = reviewTail.then(task, task);
    reviewTail = next.then(() => undefined, () => undefined);
    return next;
  }

  function runExpandedSerialized<T>(task: () => Promise<T>): Promise<T> {
    const next = expandedTail.then(task, task);
    expandedTail = next.then(() => undefined, () => undefined);
    return next;
  }

  async function incrementReviewCoreAction(): Promise<void> {
    await runReviewSerialized(() => incrementReviewPromptCoreAction(deps.local, clockNow()));
  }

  function getOrCreateScopeSalt(): Promise<string> {
    if (!saltPromise) {
      saltPromise = (async () => {
        const stored = (await deps.local.get(SCOPE_KEY_SALT_STORAGE_KEY))[SCOPE_KEY_SALT_STORAGE_KEY];
        if (stored !== undefined) {
          if (typeof stored !== 'string' || !/^(?:[0-9a-f]{2}){16,}$/i.test(stored)) {
            throw new Error('Invalid account scope salt.');
          }
          return stored;
        }
        const bytes = globalThis.crypto.getRandomValues(new Uint8Array(32));
        const salt = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
        await deps.local.set({ [SCOPE_KEY_SALT_STORAGE_KEY]: salt });
        return salt;
      })().catch((error: unknown) => {
        saltPromise = null;
        throw error;
      });
    }
    return saltPromise;
  }

  // 老用户一次性无痛升级：在进入任何作用域队列前，单写者串行认领未分桶的旧本地数据到首个确认账号。
  async function ensureLegacyLocalDataMigrated(targetKeys: ScopeKeySet): Promise<void> {
    if (legacyMigrationDone) return;
    if (legacyMigrationInFlight) {
      await legacyMigrationInFlight;
      return;
    }

    const migration = (async () => {
      const raw = await deps.local.get([
        LEGACY_MIGRATION_STATE_KEY,
        STORAGE_KEY,
        PROMPTS_KEY,
        RESPONSE_FOLDS_KEY,
        SYNC_LOCAL_META_KEY,
        targetKeys.projectsKey,
        targetKeys.promptsKey,
        targetKeys.responseFoldsKey,
        targetKeys.syncMetaKey
      ]);

      if (raw[LEGACY_MIGRATION_STATE_KEY] !== undefined) {
        legacyMigrationDone = true;
        return;
      }

      const legacyProjects = raw[STORAGE_KEY] !== undefined ? normalizeProjectsState(raw[STORAGE_KEY]) : null;
      const legacyPrompts = raw[PROMPTS_KEY] !== undefined ? normalizePromptsData(raw[PROMPTS_KEY]) : null;
      const legacyFolds = isRecord(raw[RESPONSE_FOLDS_KEY]) ? raw[RESPONSE_FOLDS_KEY] : null;
      const legacySyncMetaRaw = raw[SYNC_LOCAL_META_KEY];
      const legacyTombstones = isRecord(legacySyncMetaRaw)
        ? pruneAndBoundTombstones(sanitizeTombstones(legacySyncMetaRaw.tombstones), clockNow(), DRIVE_TOMBSTONES_BYTE_LIMIT)
        : null;
      const hasLegacyTombstones = Boolean(legacyTombstones && hasAnyTombstones(legacyTombstones));

      const hasLegacyData = Boolean(
        legacyProjects ||
        legacyPrompts ||
        (legacyFolds && Object.keys(legacyFolds).length > 0) ||
        hasLegacyTombstones
      );

      if (!hasLegacyData) {
        await deps.local.set({
          [LEGACY_MIGRATION_STATE_KEY]: {
            status: 'empty',
            migratedAt: clockNow()
          }
        });
        legacyMigrationDone = true;
        return;
      }

      const patch: Record<string, unknown> = {
        [LEGACY_MIGRATION_STATE_KEY]: {
          status: 'claimed',
          claimedByScopeId: targetKeys.scopeId,
          migratedAt: clockNow()
        }
      };

      if (legacyProjects && raw[targetKeys.projectsKey] === undefined) {
        patch[targetKeys.projectsKey] = legacyProjects;
      }
      if (legacyPrompts && raw[targetKeys.promptsKey] === undefined) {
        patch[targetKeys.promptsKey] = legacyPrompts;
      }
      if (legacyFolds && raw[targetKeys.responseFoldsKey] === undefined) {
        patch[targetKeys.responseFoldsKey] = legacyFolds;
      }
      // 迁入升级前未同步的本地删除 tombstone，同时保持 Drive 未连接且不迁移旧 OAuth 凭证，
      // 防止后续复制旧 Drive 数据时复活已离线删除的项目、聊天或提示词。
      if (hasLegacyTombstones && legacyTombstones && raw[targetKeys.syncMetaKey] === undefined) {
        const driveAvailable = Boolean(deps.drive && deps.drive.available);
        const migratedMeta = createDefaultLocalMeta(generateId(), driveAvailable, false);
        migratedMeta.tombstones = legacyTombstones;
        patch[targetKeys.syncMetaKey] = migratedMeta;
      }

      await deps.local.set(patch);
      runtimes.get(targetKeys.scopeId)?.invalidateCache();
      legacyMigrationDone = true;
    })();

    legacyMigrationInFlight = migration;
    try {
      await migration;
    } finally {
      if (legacyMigrationInFlight === migration) {
        legacyMigrationInFlight = null;
      }
    }
  }

  function getScopeRuntime(keys: ScopeKeySet, expectedEmail: string): ScopeRuntime {
    let rt = runtimes.get(keys.scopeId);
    if (!rt) {
      rt = createScopeRuntime(
        deps,
        keys,
        expectedEmail,
        clockNow,
        generateId,
        runReviewSerialized,
        incrementReviewCoreAction
      );
      runtimes.set(keys.scopeId, rt);
    }
    return rt;
  }

  async function resolveAccountRuntime(detectedEmail: unknown): Promise<{
    email: string;
    scopeId: string;
    rt: ScopeRuntime;
  } | null> {
    const email = normalizeEmail(detectedEmail);
    if (!email) return null;
    let scopeId = scopeIdByEmail.get(email);
    if (!scopeId) {
      scopeId = await deriveAccountScopeId(email, await getOrCreateScopeSalt());
      scopeIdByEmail.set(email, scopeId);
    }
    const keys = getScopeKeySet(scopeId);
    await ensureLegacyLocalDataMigrated(keys);
    return { email, scopeId, rt: getScopeRuntime(keys, email) };
  }

  function sanitizeExpandedIds(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const entry of raw) {
      if (isSafeId(entry) && !seen.has(entry)) {
        seen.add(entry);
        out.push(entry);
      }
    }
    return out;
  }

  async function readExpandedProjects(scopeId: string): Promise<string[]> {
    return runExpandedSerialized(async () => {
      if (deps.session) {
        try {
          const stored = (await deps.session.get(EXPANDED_PROJECTS_SESSION_KEY))[EXPANDED_PROJECTS_SESSION_KEY];
          if (isRecord(stored) && Object.hasOwn(stored, scopeId)) {
            const ids = sanitizeExpandedIds(stored[scopeId]);
            expandedProjectsMemory.set(scopeId, ids);
            return ids;
          }
        } catch {
          // storage.session 不可用时安全回退至纯内存态。
        }
      }
      return [...(expandedProjectsMemory.get(scopeId) ?? [])];
    });
  }

  async function writeExpandedProjects(scopeId: string, projectIds: unknown): Promise<string[]> {
    const sanitized = sanitizeExpandedIds(projectIds);
    return runExpandedSerialized(async () => {
      expandedProjectsMemory.set(scopeId, sanitized);
      if (deps.session) {
        try {
          const raw = (await deps.session.get(EXPANDED_PROJECTS_SESSION_KEY))[EXPANDED_PROJECTS_SESSION_KEY];
          const nextMap: Record<string, string[]> = isRecord(raw) ? { ...(raw as Record<string, string[]>) } : {};
          nextMap[scopeId] = sanitized;
          await deps.session.set({ [EXPANDED_PROJECTS_SESSION_KEY]: nextMap });
        } catch {
          // storage.session 写入失败时保留内存态。
        }
      }
      return [...sanitized];
    });
  }

  async function handleMessage(message: BackgroundRequest): Promise<BackgroundResponse> {
    if (message.type === 'updateReviewPrompt') {
      return handleGlobalReviewPromptUpdate(deps.local, runReviewSerialized, clockNow, message);
    }
    if (message.type === 'setResponseFoldingEnabled') {
      return handleGlobalResponseFoldingEnabled(deps.local, message.enabled);
    }
    if (message.type === 'getResponseFoldingState' && !normalizeEmail(message.detectedEmail)) {
      return handleUnscopedResponseFoldingRead(deps.local);
    }

    const resolved = await resolveAccountRuntime(message.detectedEmail);
    if (!resolved) {
      return { ok: false, error: ACCOUNT_UNCONFIRMED_ERROR };
    }

    const { scopeId, rt } = resolved;
    const { ctx } = rt;

    switch (message.type) {
      case 'resolveAccountScope': {
        const expandedProjectIds = await readExpandedProjects(scopeId);
        return { ok: true, scopeKey: scopeId, expandedProjectIds };
      }
      case 'getExpandedProjects': {
        const expandedProjectIds = await readExpandedProjects(scopeId);
        return { ok: true, scopeKey: scopeId, expandedProjectIds };
      }
      case 'setExpandedProjects': {
        const expandedProjectIds = await writeExpandedProjects(scopeId, message.projectIds);
        return { ok: true, scopeKey: scopeId, expandedProjectIds };
      }
      case 'getSyncStatus': {
        await ctx.cloudSync.ensureInitialized();
        return { ok: true, syncStatus: await ctx.runSerialized(() => ctx.cloudSync.getStatus()) };
      }
      case 'syncNow': {
        const result = await ctx.cloudSync.syncNow();
        return result.ok
          ? { ok: true, syncStatus: result.status }
          : { ok: false, error: result.error ?? 'Sync failed.', syncStatus: result.status };
      }
      case 'connectGoogleDrive': {
        const result = await ctx.cloudSync.connectGoogleDrive({
          legacyDriveAction: message.legacyDriveAction,
          connectAttemptId: message.connectAttemptId
        });
        if (result.ok) {
          return {
            ok: true,
            syncStatus: result.status,
            ...(result.needsLegacyDriveChoice ? { needsLegacyDriveChoice: true } : {}),
            ...(result.connectAttemptId ? { connectAttemptId: result.connectAttemptId } : {}),
            ...(result.accountEmail ? { accountEmail: result.accountEmail } : {}),
            ...(result.staleAttempt ? { staleAttempt: true } : {})
          };
        }
        return {
          ok: false,
          error: result.error ?? 'Could not connect Google Drive.',
          syncStatus: result.status,
          ...(result.needsLegacyDriveChoice ? { needsLegacyDriveChoice: true } : {}),
          ...(result.connectAttemptId ? { connectAttemptId: result.connectAttemptId } : {}),
          ...(result.accountEmail ? { accountEmail: result.accountEmail } : {}),
          ...(result.staleAttempt ? { staleAttempt: true } : {})
        };
      }
      case 'disconnectGoogleDrive': {
        const result = await ctx.cloudSync.disconnectGoogleDrive();
        return result.ok
          ? { ok: true, syncStatus: result.status }
          : { ok: false, error: result.error ?? 'Could not disconnect Google Drive.', syncStatus: result.status };
      }
      case 'syncIfStale': {
        await ctx.cloudSync.ensureInitialized();
        const result = await ctx.cloudSync.syncIfStale(Boolean(message.bypassBackoff));
        return result.ok
          ? { ok: true, syncStatus: result.status }
          : { ok: false, error: result.error ?? 'Sync failed.', syncStatus: result.status };
      }
      case 'exportBackupSnapshot':
      case 'restoreBackup':
        return handleBackupRequest(ctx, message);
      case 'claimReviewPrompt':
      case 'getResponseFoldingState':
      case 'mergeResponseFolds':
        return handlePrefsAndFoldsRequest(ctx, message);
      case 'getPrompts':
      case 'savePrompt':
      case 'setPromptPinned':
      case 'reorderPrompts':
      case 'deletePrompt':
      case 'trackPromptUsage':
        return handlePromptsRequest(ctx, message);
      case 'getState':
      case 'upsertProject':
      case 'setProjectPinned':
      case 'reorderProject':
      case 'deleteProject':
      case 'moveChat':
      case 'upsertChatRefs':
      case 'updateUiPrefs':
        return handleProjectsRequest(ctx, message);
      default: {
        const _exhaustive: never = message;
        void _exhaustive;
        return { ok: false, error: 'Unknown message type' };
      }
    }
  }

  async function initialize(): Promise<void> {
    await getOrCreateScopeSalt();
    await Promise.all(Array.from(runtimes.values(), (rt) => rt.ctx.cloudSync.ensureInitialized()));
  }

  async function flushSync(): Promise<void> {
    await Promise.all(Array.from(runtimes.values(), (rt) => rt.ctx.cloudSync.flushSync()));
  }

  function dispose(): void {
    for (const rt of runtimes.values()) {
      rt.ctx.cloudSync.dispose();
    }
    runtimes.clear();
    scopeIdByEmail.clear();
    expandedProjectsMemory.clear();
  }

  return {
    handleMessage,
    initialize,
    flushSync,
    dispose
  };
}
