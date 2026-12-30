import { BackgroundRequest, BackgroundResponse, StoredState } from '../shared/types';
import { createEmptyState, normalizeProjectsState, STORAGE_KEY } from '../shared/storage';
import { createSeedData, normalizePromptsData, PROMPTS_KEY, PromptsData } from '../shared/prompts';
import { CloudSyncManager, StorageAreaLike } from './cloudSync';
import type { GoogleDriveSyncClient } from './googleDriveSync';
import type { BackgroundHandlerContext } from './handlers/context';
import { handleBackupRequest } from './handlers/backupHandler';
import { handlePrefsAndFoldsRequest, incrementReviewPromptCoreAction } from './handlers/prefsAndFoldsHandler';
import { handleProjectsRequest } from './handlers/projectsHandler';
import { handlePromptsRequest } from './handlers/promptsHandler';

export interface BackgroundServiceDeps {
  local: StorageAreaLike;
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

export function createBackgroundService(deps: BackgroundServiceDeps): BackgroundService {
  const clockNow = deps.now ?? (() => Date.now());
  const generateId = deps.randomUUID ?? (() => crypto.randomUUID());

  let cachedState: StoredState | null = null;
  let cachedPrompts: PromptsData | null = null;
  let mutationTail: Promise<void> = Promise.resolve();
  let restoreBarrier: Promise<void> | null = null;

  // 单一串行化持久化队列，所有领域处理器共享同一实例以避免跨队列死锁或并发覆盖。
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
    const raw = await deps.local.get([STORAGE_KEY, PROMPTS_KEY]);
    const hasLocalProjects = raw[STORAGE_KEY] !== undefined;
    const hasLocalPrompts = raw[PROMPTS_KEY] !== undefined;

    let state: StoredState;
    if (cachedState) {
      state = cachedState;
    } else if (!hasLocalProjects) {
      state = createEmptyState();
    } else {
      const normalized = normalizeProjectsState(raw[STORAGE_KEY]);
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
      const normalized = normalizePromptsData(raw[PROMPTS_KEY]);
      if (!normalized) throw new Error('Could not read prompts. Please try again.');
      prompts = normalized;
      cachedPrompts = prompts;
    }

    return { hasLocalProjects, hasLocalPrompts, state, prompts };
  }

  async function applyPulledData(next: { state?: StoredState; prompts?: PromptsData }): Promise<void> {
    const patch: Record<string, unknown> = {};
    if (next.state) patch[STORAGE_KEY] = next.state;
    if (next.prompts) patch[PROMPTS_KEY] = next.prompts;
    if (Object.keys(patch).length === 0) return;
    await deps.local.set(patch);
    if (next.state) cachedState = next.state;
    if (next.prompts) cachedPrompts = next.prompts;
  }

  const cloudSync = new CloudSyncManager({
    local: deps.local,
    drive: deps.drive ?? null,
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
    const raw = (await deps.local.get(STORAGE_KEY))[STORAGE_KEY];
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
    const raw = (await deps.local.get(PROMPTS_KEY))[PROMPTS_KEY];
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
    await deps.local.set({ [PROMPTS_KEY]: seeded });
    cachedPrompts = seeded;
    cloudSync.scheduleImmediatePush();
    return seeded;
  }

  async function commitState(nextState: StoredState): Promise<StoredState> {
    await deps.local.set({ [STORAGE_KEY]: nextState });
    cachedState = nextState;
    return nextState;
  }

  const ctx: BackgroundHandlerContext = {
    local: deps.local,
    cloudSync,
    clockNow,
    generateId,
    runSerialized,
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
    incrementReviewCoreAction: () => incrementReviewPromptCoreAction(deps.local, clockNow())
  };

  async function handleMessage(message: BackgroundRequest): Promise<BackgroundResponse> {
    switch (message.type) {
      case 'getSyncStatus': {
        await cloudSync.ensureInitialized();
        return { ok: true, syncStatus: await runSerialized(() => cloudSync.getStatus()) };
      }
      case 'syncNow': {
        const result = await cloudSync.syncNow();
        return result.ok
          ? { ok: true, syncStatus: result.status }
          : { ok: false, error: result.error ?? 'Sync failed.', syncStatus: result.status };
      }
      case 'connectGoogleDrive': {
        const result = await cloudSync.connectGoogleDrive();
        return result.ok
          ? { ok: true, syncStatus: result.status }
          : { ok: false, error: result.error ?? 'Could not connect Google Drive.', syncStatus: result.status };
      }
      case 'disconnectGoogleDrive': {
        const result = await cloudSync.disconnectGoogleDrive();
        return result.ok
          ? { ok: true, syncStatus: result.status }
          : { ok: false, error: result.error ?? 'Could not disconnect Google Drive.', syncStatus: result.status };
      }
      case 'syncIfStale': {
        await cloudSync.ensureInitialized();
        const result = await cloudSync.syncIfStale(Boolean(message.bypassBackoff));
        return result.ok
          ? { ok: true, syncStatus: result.status }
          : { ok: false, error: result.error ?? 'Sync failed.', syncStatus: result.status };
      }
      case 'exportBackupSnapshot':
      case 'restoreBackup':
        return handleBackupRequest(ctx, message);
      case 'claimReviewPrompt':
      case 'updateReviewPrompt':
      case 'getResponseFoldingState':
      case 'setResponseFoldingEnabled':
      case 'mergeResponseFolds':
        return handlePrefsAndFoldsRequest(ctx, message);
      case 'getPrompts':
      case 'savePrompt':
      case 'deletePrompt':
      case 'trackPromptUsage':
        return handlePromptsRequest(ctx, message);
      case 'getState':
      case 'upsertProject':
      case 'setProjectPinned':
      case 'reorderProjects':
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

  return {
    handleMessage,
    initialize: () => cloudSync.ensureInitialized(),
    flushSync: () => cloudSync.flushSync(),
    dispose: () => cloudSync.dispose()
  };
}
