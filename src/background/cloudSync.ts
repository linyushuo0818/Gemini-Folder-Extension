import { PromptsData } from '../shared/prompts';
import { createEmptyState } from '../shared/storage';
import { LegacyDriveAction, StoredState } from '../shared/types';
import {
  CloudSyncState,
  CloudSyncStatus,
  computeSnapshotHash,
  createDefaultLocalMeta,
  createEmptyTombstones,
  DRIVE_ACCOUNT_SYNC_FILENAME,
  DRIVE_AUTH_STORAGE_KEY,
  DRIVE_SYNC_FILENAME,
  DRIVE_TOMBSTONES_BYTE_LIMIT,
  DriveSyncEnvelopeV1,
  extractSyncSnapshot,
  mergeLegacySnapshotAdditive,
  mergeSyncData,
  parseDriveSyncEnvelope,
  pruneAndBoundTombstones,
  sanitizeLocalMeta,
  SYNC_LOCAL_META_KEY,
  SYNC_STALE_INTERVAL_MS,
  SyncChat,
  SyncLocalMeta,
  SyncProject,
  SyncPrompt,
  SyncSnapshot,
  utf8ByteLength
} from '../shared/sync';
import {
  DRIVE_SESSION_EXPIRED_MESSAGE,
  DriveApiError,
  DriveAuthError,
  DriveFileMeta,
  driveFileMetaMatches,
  GoogleDriveSyncClient
} from './googleDriveSync';

export interface StorageAreaLike {
  get: (keys?: string | string[] | Record<string, unknown> | null) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | string[]) => Promise<void>;
}

export interface LocalDataSnapshot {
  hasLocalProjects: boolean;
  hasLocalPrompts: boolean;
  state: StoredState;
  prompts: PromptsData;
}

export interface CloudSyncStoreHooks {
  readRawLocalSnapshot: () => Promise<LocalDataSnapshot>;
  applyPulledData: (next: { state?: StoredState; prompts?: PromptsData }) => Promise<void>;
  runSerialized: <T>(task: () => Promise<T>) => Promise<T>;
}

export interface CloudSyncOptions {
  local: StorageAreaLike;
  drive?: GoogleDriveSyncClient | null;
  syncMetaKey?: string;
  driveAuthKey?: string;
  driveFileName?: string;
  expectedAccountEmail?: string;
  hooks: CloudSyncStoreHooks;
  now?: () => number;
  randomUUID?: () => string;
  debounceMs?: number;
  staleIntervalMs?: number;
}

export interface ConnectGoogleDriveOptions {
  legacyDriveAction?: LegacyDriveAction;
  connectAttemptId?: string;
}

export interface SyncActionResult {
  ok: boolean;
  error?: string;
  status: CloudSyncStatus;
  needsLegacyDriveChoice?: boolean;
  connectAttemptId?: string;
  accountEmail?: string;
  staleAttempt?: boolean;
}

interface PendingConnectAttempt {
  attemptId: string;
  awaitingLegacyChoice: boolean;
  createdAt: number;
}

const DEFAULT_DEBOUNCE_MS = 1500;
const MAX_CONNECT_CONFLICT_RETRIES = 3;
const MAX_CANCELLED_ATTEMPTS_TRACKED = 200;

function classifyDriveError(error: unknown): { state: 'auth_expired' | 'error'; message: string } {
  if (error instanceof DriveAuthError && error.code === 'auth_expired') {
    return {
      state: 'auth_expired',
      message: DRIVE_SESSION_EXPIRED_MESSAGE
    };
  }
  return {
    state: 'error',
    message: error instanceof Error && error.message ? error.message : 'Google Drive sync failed.'
  };
}

export class CloudSyncManager {
  private readonly local: StorageAreaLike;
  private readonly drive: GoogleDriveSyncClient | null;
  private readonly syncMetaKey: string;
  private readonly hooks: CloudSyncStoreHooks;
  private readonly clockNow: () => number;
  private readonly generateId: () => string;
  private readonly debounceMs: number;
  private readonly staleIntervalMs: number;

  private localMeta: SyncLocalMeta | null = null;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private connectPromise: Promise<void> | null = null;
  private pendingConnectAttempt: PendingConnectAttempt | null = null;
  private activeOAuthAttemptId: string | null = null;
  // 位于串行同步队列之外，确保切号取消请求无需排队等待在途迁移即可立刻阻断后续上传与提交。
  private readonly cancelledConnectAttempts = new Set<string>();
  private syncTail: Promise<void> = Promise.resolve();
  private pushQueued = false;
  private pushScheduled = false;
  private syncGeneration = 0;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastDriveAttemptAt = 0;
  private consecutiveErrorCount = 0;
  private disposed = false;

  constructor(options: CloudSyncOptions) {
    this.local = options.local;
    this.syncMetaKey = options.syncMetaKey ?? SYNC_LOCAL_META_KEY;
    const { drive, driveAuthKey, driveFileName, expectedAccountEmail } = options;
    this.drive = drive && (driveAuthKey !== undefined || driveFileName !== undefined || expectedAccountEmail !== undefined)
      ? drive.forScope({
          authStorageKey: driveAuthKey ?? DRIVE_AUTH_STORAGE_KEY,
          syncFilename: driveFileName ?? DRIVE_SYNC_FILENAME,
          expectedAccountEmail
        })
      : drive ?? null;
    this.hooks = options.hooks;
    this.clockNow = options.now ?? (() => Date.now());
    this.generateId = options.randomUUID ?? (() => crypto.randomUUID());
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.staleIntervalMs = options.staleIntervalMs ?? SYNC_STALE_INTERVAL_MS;
  }

  private get available(): boolean {
    return this.drive !== null && this.drive.available;
  }

  private buildStatus(
    meta: SyncLocalMeta,
    state: CloudSyncState,
    extra: Partial<Pick<CloudSyncStatus, 'lastSyncedAt' | 'lastError' | 'bytesUsed'>> = {}
  ): CloudSyncStatus {
    const status: CloudSyncStatus = {
      enabled: meta.enabled,
      available: this.available,
      state,
      lastSyncedAt: extra.lastSyncedAt !== undefined ? extra.lastSyncedAt : meta.lastSyncedAt
    };
    if (extra.lastError) status.lastError = extra.lastError;
    if (extra.bytesUsed !== undefined) status.bytesUsed = extra.bytesUsed;
    return status;
  }

  private async ensureMetaLoaded(): Promise<SyncLocalMeta> {
    if (this.localMeta) return this.localMeta;
    const raw = (await this.local.get(this.syncMetaKey))[this.syncMetaKey];
    if (raw === undefined) {
      const fresh = createDefaultLocalMeta(this.generateId(), this.available, false);
      await this.local.set({ [this.syncMetaKey]: fresh });
      this.localMeta = fresh;
      return fresh;
    }
    const normalized = sanitizeLocalMeta(raw, this.generateId(), this.available);
    this.localMeta = normalized;
    return normalized;
  }

  private async persistMeta(meta: SyncLocalMeta): Promise<void> {
    // 必须先成功落盘再更新内存缓存，防止写盘失败后内存态提前切为 enabled=true。
    await this.local.set({ [this.syncMetaKey]: meta });
    this.localMeta = meta;
  }

  public isInitialized(): boolean {
    return this.initialized;
  }

  public async getStatus(): Promise<CloudSyncStatus> {
    const meta = await this.ensureMetaLoaded();
    return { ...meta.status };
  }

  private runSync<T>(task: () => Promise<T>): Promise<T> {
    const next = this.syncTail.then(task, task);
    this.syncTail = next.then(() => undefined, () => undefined);
    return next;
  }

  public async flushSync(): Promise<void> {
    while (this.pushScheduled || this.pushQueued) {
      await this.syncTail;
    }
    await this.syncTail;
  }

  public async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const shouldSyncEmptyColdStart = await this.hooks.runSerialized(async () => {
        if (this.initialized) return false;
        const meta = await this.ensureMetaLoaded();
        this.initialized = true;

        if (!this.available) {
          if (meta.status.state !== 'unavailable' || meta.status.available) {
            meta.status = this.buildStatus(meta, 'unavailable');
            await this.persistMeta(meta);
          }
          return false;
        }

        if (!meta.enabled) {
          if (meta.status.state !== 'disabled' || meta.status.enabled || !meta.status.available) {
            meta.status = this.buildStatus(meta, 'disabled');
            await this.persistMeta(meta);
          }
          return false;
        }

        const localData = await this.hooks.readRawLocalSnapshot();
        if (localData.hasLocalProjects || localData.hasLocalPrompts) {
          // 本地已有数据时立即返回，后台异步对账以免 SW 冷启动阻塞首屏读取。
          this.scheduleBackgroundInitReconcile();
          return false;
        }

        return true;
      });

      if (shouldSyncEmptyColdStart) {
        await this.runSync(() => this.reconcileWithDrive('init'));
      }
    })();

    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private scheduleBackgroundInitReconcile(): void {
    void Promise.resolve().then(() =>
      this.runSync(async () => {
        if (this.disposed || !this.available || !this.localMeta?.enabled) return;
        await this.reconcileWithDrive('init');
      })
    );
  }

  public async recordProjectAlive(projectId: string, now: number): Promise<number> {
    const meta = await this.ensureMetaLoaded();
    const prev = meta.tombstones.projects[projectId] ?? 0;
    const timestamp = Math.max(now, prev + 1);
    if (Object.hasOwn(meta.tombstones.projects, projectId)) {
      delete meta.tombstones.projects[projectId];
      await this.persistMeta(meta);
    }
    return timestamp;
  }

  public async recordProjectDeleted(projectId: string, minTimestamp: number): Promise<void> {
    const meta = await this.ensureMetaLoaded();
    const ts = Math.max(this.clockNow(), minTimestamp);
    meta.tombstones.projects[projectId] = ts;
    meta.tombstones = pruneAndBoundTombstones(meta.tombstones, ts, DRIVE_TOMBSTONES_BYTE_LIMIT);
    await this.persistMeta(meta);
  }

  public async recordChatAssigned(conversationId: string, now: number): Promise<number> {
    const meta = await this.ensureMetaLoaded();
    const prev = meta.tombstones.chats[conversationId] ?? 0;
    const timestamp = Math.max(now, prev + 1);
    if (Object.hasOwn(meta.tombstones.chats, conversationId)) {
      delete meta.tombstones.chats[conversationId];
      await this.persistMeta(meta);
    }
    return timestamp;
  }

  public async recordChatUnassigned(conversationId: string, minTimestamp: number): Promise<void> {
    const meta = await this.ensureMetaLoaded();
    const ts = Math.max(this.clockNow(), minTimestamp);
    meta.tombstones.chats[conversationId] = ts;
    meta.tombstones = pruneAndBoundTombstones(meta.tombstones, ts, DRIVE_TOMBSTONES_BYTE_LIMIT);
    await this.persistMeta(meta);
  }

  public async recordPromptAlive(promptId: string, now: number): Promise<number> {
    const meta = await this.ensureMetaLoaded();
    const prev = meta.tombstones.prompts[promptId] ?? 0;
    const timestamp = Math.max(now, prev + 1);
    if (Object.hasOwn(meta.tombstones.prompts, promptId)) {
      delete meta.tombstones.prompts[promptId];
      await this.persistMeta(meta);
    }
    return timestamp;
  }

  public async recordPromptDeleted(promptId: string, minTimestamp: number): Promise<void> {
    const meta = await this.ensureMetaLoaded();
    const ts = Math.max(this.clockNow(), minTimestamp);
    meta.tombstones.prompts[promptId] = ts;
    meta.tombstones = pruneAndBoundTombstones(meta.tombstones, ts, DRIVE_TOMBSTONES_BYTE_LIMIT);
    await this.persistMeta(meta);
  }

  public async fetchRemoteSnapshotForRestore(): Promise<SyncSnapshot | null> {
    const meta = await this.ensureMetaLoaded();
    if (!meta.enabled || !this.available) return null;

    try {
      const files = await this.drive!.listSyncFiles();
      if (files.length === 0) return null;

      const readResults = await Promise.all(files.map((file) => this.drive!.readSyncFile(file.id)));
      const projects = new Map<string, SyncProject>();
      const chats = new Map<string, SyncChat>();
      const prompts = new Map<string, SyncPrompt>();
      const tombstones = createEmptyTombstones();
      let validCount = 0;

      for (const readRes of readResults) {
        if (readRes.kind !== 'found') continue;
        const parsed = parseDriveSyncEnvelope(readRes.content);
        if (parsed.kind !== 'valid') continue;
        validCount += 1;
        const snap = parsed.envelope.snapshot;

        for (const p of snap.projects) {
          const prev = projects.get(p.id);
          if (!prev) {
            projects.set(p.id, p);
          } else {
            // 跨重复副本保留各类时间戳的全局上界，避免恢复备份后被另一副本的更高排序时间戳反超。
            const base = p.updatedAt > prev.updatedAt ? p : prev;
            const maxCreatedAt = Math.max(prev.createdAt, p.createdAt);
            const maxSortUpdatedAt = Math.max(prev.sortUpdatedAt ?? 0, p.sortUpdatedAt ?? 0);
            const maxPinnedSortUpdatedAt = Math.max(prev.pinnedSortUpdatedAt ?? 0, p.pinnedSortUpdatedAt ?? 0);
            projects.set(p.id, {
              ...base,
              createdAt: maxCreatedAt,
              ...(maxSortUpdatedAt > 0 ? { sortUpdatedAt: maxSortUpdatedAt } : {}),
              ...(maxPinnedSortUpdatedAt > 0 ? { pinnedSortUpdatedAt: maxPinnedSortUpdatedAt } : {})
            });
          }
        }
        for (const c of snap.chats) {
          const prev = chats.get(c.id);
          if (!prev || c.updatedAt > prev.updatedAt) chats.set(c.id, c);
        }
        for (const pr of snap.prompts) {
          const prev = prompts.get(pr.id);
          if (!prev || pr.updatedAt > prev.updatedAt) prompts.set(pr.id, pr);
        }
        for (const bucket of ['projects', 'chats', 'prompts'] as const) {
          for (const [id, ts] of Object.entries(snap.tombstones[bucket])) {
            tombstones[bucket][id] = Math.max(tombstones[bucket][id] ?? 0, ts);
          }
        }
      }

      if (validCount === 0) return null;
      return {
        projects: Array.from(projects.values()),
        chats: Array.from(chats.values()),
        prompts: Array.from(prompts.values()),
        tombstones
      };
    } catch {
      return null;
    }
  }

  public async prepareBackupRestore(
    prevState: StoredState,
    prevPrompts: PromptsData | null,
    restoredProjects: StoredState | undefined,
    restoredPrompts: PromptsData | undefined,
    remoteSnapshot?: SyncSnapshot | null
  ): Promise<{ projects?: StoredState; prompts?: PromptsData; nextMeta: SyncLocalMeta; stamp: number }> {
    const meta = await this.ensureMetaLoaded();
    const nextMeta: SyncLocalMeta = {
      ...meta,
      tombstones: {
        projects: { ...meta.tombstones.projects },
        chats: { ...meta.tombstones.chats },
        prompts: { ...meta.tombstones.prompts }
      }
    };

    let maxTs = nextMeta.lastSyncedAt ?? 0;
    for (const ts of Object.values(nextMeta.tombstones.projects)) maxTs = Math.max(maxTs, ts);
    for (const ts of Object.values(nextMeta.tombstones.chats)) maxTs = Math.max(maxTs, ts);
    for (const ts of Object.values(nextMeta.tombstones.prompts)) maxTs = Math.max(maxTs, ts);
    for (const p of prevState.projects) {
      maxTs = Math.max(maxTs, p.updatedAt, p.createdAt, p.sortUpdatedAt ?? 0, p.pinnedSortUpdatedAt ?? 0);
    }
    for (const c of Object.values(prevState.chatIndex)) maxTs = Math.max(maxTs, c.updatedAt);
    if (prevPrompts) {
      for (const p of Object.values(prevPrompts.prompts)) maxTs = Math.max(maxTs, p.updatedAt, p.createdAt);
    }
    if (restoredProjects) {
      for (const p of restoredProjects.projects) {
        maxTs = Math.max(maxTs, p.updatedAt, p.createdAt, p.sortUpdatedAt ?? 0, p.pinnedSortUpdatedAt ?? 0);
      }
      for (const c of Object.values(restoredProjects.chatIndex)) maxTs = Math.max(maxTs, c.updatedAt);
    }
    if (restoredPrompts) {
      for (const p of Object.values(restoredPrompts.prompts)) maxTs = Math.max(maxTs, p.updatedAt, p.createdAt);
    }
    if (remoteSnapshot) {
      for (const p of remoteSnapshot.projects) {
        maxTs = Math.max(maxTs, p.updatedAt, p.createdAt, p.sortUpdatedAt ?? 0, p.pinnedSortUpdatedAt ?? 0);
      }
      for (const c of remoteSnapshot.chats) maxTs = Math.max(maxTs, c.updatedAt);
      for (const p of remoteSnapshot.prompts) maxTs = Math.max(maxTs, p.updatedAt, p.createdAt);
      for (const ts of Object.values(remoteSnapshot.tombstones.projects)) maxTs = Math.max(maxTs, ts);
      for (const ts of Object.values(remoteSnapshot.tombstones.chats)) maxTs = Math.max(maxTs, ts);
      for (const ts of Object.values(remoteSnapshot.tombstones.prompts)) maxTs = Math.max(maxTs, ts);
    }

    const stamp = Math.max(this.clockNow(), maxTs + 1);
    let stampedProjects: StoredState | undefined;
    let stampedPrompts: PromptsData | undefined;

    if (restoredProjects) {
      const nextProjectIds = new Set(restoredProjects.projects.map((p) => p.id));
      for (const prev of prevState.projects) {
        if (!nextProjectIds.has(prev.id)) {
          nextMeta.tombstones.projects[prev.id] = stamp;
        }
      }
      if (remoteSnapshot) {
        for (const remoteProj of remoteSnapshot.projects) {
          if (!nextProjectIds.has(remoteProj.id)) {
            nextMeta.tombstones.projects[remoteProj.id] = stamp;
          }
        }
      }
      for (const id of nextProjectIds) {
        delete nextMeta.tombstones.projects[id];
      }

      const nextAssignedChatIds = new Set<string>();
      const nextChatIndex: StoredState['chatIndex'] = {};
      for (const [id, chat] of Object.entries(restoredProjects.chatIndex)) {
        if (chat.projectId) {
          nextAssignedChatIds.add(id);
          nextChatIndex[id] = { ...chat, updatedAt: stamp };
        } else {
          nextChatIndex[id] = { ...chat };
        }
      }
      for (const [id, prevChat] of Object.entries(prevState.chatIndex)) {
        if (prevChat.projectId && !nextAssignedChatIds.has(id)) {
          nextMeta.tombstones.chats[id] = stamp;
        }
      }
      if (remoteSnapshot) {
        for (const remoteChat of remoteSnapshot.chats) {
          if (!nextAssignedChatIds.has(remoteChat.id)) {
            nextMeta.tombstones.chats[remoteChat.id] = stamp;
          }
        }
      }
      for (const id of nextAssignedChatIds) {
        delete nextMeta.tombstones.chats[id];
      }

      stampedProjects = {
        ...restoredProjects,
        projects: restoredProjects.projects.map((p) => ({
          ...p,
          updatedAt: stamp,
          sortUpdatedAt: stamp,
          pinnedSortUpdatedAt: stamp
        })),
        chatIndex: nextChatIndex
      };
    }

    if (restoredPrompts) {
      const nextPromptIds = new Set(Object.keys(restoredPrompts.prompts));
      if (prevPrompts) {
        for (const prevId of Object.keys(prevPrompts.prompts)) {
          if (!nextPromptIds.has(prevId)) {
            nextMeta.tombstones.prompts[prevId] = stamp;
          }
        }
      }
      if (remoteSnapshot) {
        for (const remotePrompt of remoteSnapshot.prompts) {
          if (!nextPromptIds.has(remotePrompt.id)) {
            nextMeta.tombstones.prompts[remotePrompt.id] = stamp;
          }
        }
      }
      for (const id of nextPromptIds) {
        delete nextMeta.tombstones.prompts[id];
      }

      const nextPrompts: PromptsData['prompts'] = {};
      for (const [id, prompt] of Object.entries(restoredPrompts.prompts)) {
        nextPrompts[id] = { ...prompt, updatedAt: stamp };
      }
      stampedPrompts = { prompts: nextPrompts, version: 1 };
    }

    nextMeta.tombstones = pruneAndBoundTombstones(nextMeta.tombstones, stamp, DRIVE_TOMBSTONES_BYTE_LIMIT);
    // 不在此处提前落盘，由调用方与数据键一起原子写入后再提交内存态。
    return { projects: stampedProjects, prompts: stampedPrompts, nextMeta, stamp };
  }

  public commitPreparedMeta(nextMeta: SyncLocalMeta): void {
    this.syncGeneration += 1;
    this.pushQueued = false;
    this.cancelDebouncedPush();
    this.localMeta = nextMeta;
  }

  public cancelDebouncedPush(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  public isConnecting(): boolean {
    return this.connectPromise !== null;
  }

  public async waitForInitialConnect(): Promise<void> {
    if (this.connectPromise) {
      await this.connectPromise;
    }
  }

  public scheduleImmediatePush(): void {
    if (this.disposed || !this.available) return;
    if (this.localMeta && !this.localMeta.enabled) return;
    this.cancelDebouncedPush();
    this.pushQueued = true;
    if (this.pushScheduled) return;
    this.pushScheduled = true;
    void this.runSync(async () => {
      try {
        while (this.pushQueued && !this.disposed) {
          this.pushQueued = false;
          try {
            await this.pushCurrentStateUnlocked();
          } catch {
            // 存储配额等意外异常不应锁死后续编辑的自动同步调度。
          }
        }
      } finally {
        this.pushScheduled = false;
      }
    });
  }

  public scheduleDebouncedPush(): void {
    if (this.disposed || !this.available) return;
    if (this.localMeta && !this.localMeta.enabled) return;
    this.cancelDebouncedPush();
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.scheduleImmediatePush();
    }, this.debounceMs);
  }

  public pushCurrentState(): Promise<SyncActionResult> {
    this.cancelDebouncedPush();
    return this.runSync(() => this.pushCurrentStateUnlocked());
  }

  public pushCurrentStateInsideSync(): Promise<SyncActionResult> {
    this.cancelDebouncedPush();
    return this.pushCurrentStateUnlocked();
  }

  private async pushCurrentStateUnlocked(): Promise<SyncActionResult> {
    const meta = await this.hooks.runSerialized(() => this.ensureMetaLoaded());

    if (!meta.enabled) {
      return { ok: true, status: { ...meta.status } };
    }
    if (!this.available) {
      return { ok: false, error: 'Google Drive sync is unavailable.', status: { ...meta.status } };
    }
    return this.reconcileWithDrive('push');
  }

  public syncNow(): Promise<SyncActionResult> {
    this.cancelDebouncedPush();
    return this.runSync(async () => {
      const meta = await this.hooks.runSerialized(() => this.ensureMetaLoaded());

      if (!this.available) {
        return { ok: false, error: 'Google Drive sync is unavailable.', status: { ...meta.status } };
      }
      if (!meta.enabled) {
        return { ok: false, error: 'Google Drive sync is not connected.', status: { ...meta.status } };
      }
      return this.reconcileWithDrive('manual');
    });
  }

  public syncIfStale(bypassBackoff = false): Promise<SyncActionResult> {
    return this.runSync(async () => {
      const meta = await this.hooks.runSerialized(() => this.ensureMetaLoaded());
      if (!meta.enabled) {
        return { ok: true, status: { ...meta.status } };
      }
      if (!this.available) {
        return { ok: false, error: 'Google Drive sync is unavailable.', status: { ...meta.status } };
      }
      // 授权过期时等待用户主动重连，不在切回标签页时反复触发静默鉴权。
      if (meta.status.state === 'auth_expired') {
        return { ok: true, status: { ...meta.status } };
      }
      const now = this.clockNow();
      const lastCheck = Math.max(this.lastDriveAttemptAt, meta.lastSyncedAt ?? 0);
      const effectiveIntervalMs = bypassBackoff
        ? 0
        : this.staleIntervalMs * (2 ** this.consecutiveErrorCount);
      const elapsed = now - lastCheck;
      if (!bypassBackoff && lastCheck > 0 && elapsed >= 0 && elapsed < effectiveIntervalMs) {
        return { ok: true, status: { ...meta.status } };
      }
      return this.reconcileWithDrive('stale');
    });
  }

  private markConnectAttemptCancelled(attemptId: string): void {
    this.cancelledConnectAttempts.add(attemptId);
    while (this.cancelledConnectAttempts.size > MAX_CANCELLED_ATTEMPTS_TRACKED) {
      const oldest = this.cancelledConnectAttempts.values().next().value as string | undefined;
      if (!oldest) break;
      this.cancelledConnectAttempts.delete(oldest);
    }
    if (this.pendingConnectAttempt?.attemptId === attemptId) {
      this.pendingConnectAttempt = null;
    }
  }

  private isConnectAttemptCancelled(attemptId: string): boolean {
    return this.disposed || this.cancelledConnectAttempts.has(attemptId);
  }

  private isConnectAttemptActive(attemptId: string): boolean {
    return !this.isConnectAttemptCancelled(attemptId) && this.pendingConnectAttempt?.attemptId === attemptId;
  }

  public connectGoogleDrive(options: ConnectGoogleDriveOptions = {}): Promise<SyncActionResult> {
    const { legacyDriveAction, connectAttemptId } = options;

    if (legacyDriveAction === 'cancel') {
      const safeAttemptId =
        typeof connectAttemptId === 'string' && connectAttemptId.trim().length > 0 && connectAttemptId.length <= 128
          ? connectAttemptId.trim()
          : null;
      if (!safeAttemptId) {
        return this.runSync(async () => {
          const meta = await this.hooks.runSerialized(() => this.ensureMetaLoaded());
          return { ok: true, status: { ...meta.status }, staleAttempt: true };
        });
      }
      // 立即在串行队列外登记取消，使在途 OAuth、远端读取与上传在下一检查点立即中止。
      const matchedActive =
        this.pendingConnectAttempt?.attemptId === safeAttemptId ||
        this.activeOAuthAttemptId === safeAttemptId;
      this.markConnectAttemptCancelled(safeAttemptId);

      return this.runSync(async () => {
        const meta = await this.hooks.runSerialized(() => this.ensureMetaLoaded());
        if (!matchedActive) {
          return { ok: true, status: { ...meta.status }, staleAttempt: true };
        }
        // 仅当无更新的待确认尝试且当前未启用同步时清理待确认令牌。
        if (!meta.enabled && !this.pendingConnectAttempt) {
          await this.drive?.clearToken();
        }
        return { ok: true, status: { ...meta.status } };
      });
    }

    this.cancelDebouncedPush();
    let resolveConnect!: () => void;
    const pendingConnect = new Promise<void>((resolve) => {
      resolveConnect = resolve;
    });
    const prevConnect = this.connectPromise;
    const nextConnect = prevConnect ? prevConnect.then(() => pendingConnect) : pendingConnect;
    this.connectPromise = nextConnect;

    return this.runSync(async () => {
      try {
        const meta = await this.hooks.runSerialized(async () => {
          const loaded = await this.ensureMetaLoaded();
          this.initialized = true;
          return loaded;
        });

        if (!this.available) {
          return {
            ok: false,
            error: 'Google Drive sync is unavailable in this browser.',
            status: { ...meta.status }
          };
        }

        const drive = this.drive!;
        const isAccountDrive = drive.getSyncFilename() === DRIVE_ACCOUNT_SYNC_FILENAME;

        if (legacyDriveAction === 'copy' || legacyDriveAction === 'skip') {
          if (!connectAttemptId || !this.isConnectAttemptActive(connectAttemptId)) {
            return {
              ok: false,
              error: 'This Google Drive connection attempt is no longer active. Please reconnect.',
              status: { ...meta.status },
              staleAttempt: true
            };
          }
          return await this.finalizeInitialConnect(connectAttemptId, legacyDriveAction === 'copy');
        }

        const attemptId =
          typeof connectAttemptId === 'string' && connectAttemptId.trim().length > 0 && connectAttemptId.length <= 128
            ? connectAttemptId.trim()
            : this.generateId();

        if (this.isConnectAttemptCancelled(attemptId)) {
          return {
            ok: false,
            error: 'Google Drive sign-in was cancelled.',
            status: { ...meta.status },
            staleAttempt: true
          };
        }

        this.activeOAuthAttemptId = attemptId;
        try {
          // 先完成用户交互授权与 fail-closed 账号校验，取消或失败时不改动现有连接状态与已有待确认尝试。
          await drive.authenticate(true);
        } catch (error) {
          const message = error instanceof Error && error.message
            ? error.message
            : 'Google Drive sign-in failed.';
          return { ok: false, error: message, status: { ...meta.status } };
        } finally {
          if (this.activeOAuthAttemptId === attemptId) {
            this.activeOAuthAttemptId = null;
          }
        }

        if (this.isConnectAttemptCancelled(attemptId)) {
          if (!meta.enabled && !this.pendingConnectAttempt) {
            await drive.clearToken();
          }
          return {
            ok: false,
            error: 'Google Drive sign-in was cancelled.',
            status: { ...meta.status },
            staleAttempt: true
          };
        }

        // 已启用状态下重新连接（例如 auth_expired 恢复）透传 attemptId 校验并恢复同步。
        if (meta.enabled) {
          this.pendingConnectAttempt = null;
          this.activeOAuthAttemptId = attemptId;
          try {
            const reconnectState = await this.hooks.runSerialized(async () => {
              const latest = await this.ensureMetaLoaded();
              if (this.isConnectAttemptCancelled(attemptId)) {
                return { cancelled: true as const, status: { ...latest.status } };
              }
              const nextMeta: SyncLocalMeta = {
                ...latest,
                status: this.buildStatus(latest, 'syncing', {
                  bytesUsed: latest.status.bytesUsed
                })
              };
              await this.persistMeta(nextMeta);
              this.syncGeneration += 1;
              this.consecutiveErrorCount = 0;
              return { cancelled: false as const, status: { ...nextMeta.status } };
            });
            if (reconnectState.cancelled || this.isConnectAttemptCancelled(attemptId)) {
              return {
                ok: false,
                error: 'Google Drive sign-in was cancelled.',
                status: reconnectState.status,
                staleAttempt: true
              };
            }
            return await this.reconcileWithDrive('connect', attemptId);
          } finally {
            if (this.activeOAuthAttemptId === attemptId) {
              this.activeOAuthAttemptId = null;
            }
          }
        }

        // 新连接尝试取代任何旧的待确认尝试。
        this.pendingConnectAttempt = {
          attemptId,
          awaitingLegacyChoice: false,
          createdAt: this.clockNow()
        };

        let accountFiles: DriveFileMeta[];
        try {
          drive.setAllowNearExpiryToken(true);
          accountFiles = await drive.listSyncFiles();
          if (!this.isConnectAttemptActive(attemptId)) {
            if (!meta.enabled && !this.pendingConnectAttempt) {
              await drive.clearToken();
            }
            return {
              ok: false,
              error: 'Google Drive sign-in was cancelled.',
              status: { ...meta.status },
              staleAttempt: true
            };
          }
          if (isAccountDrive && accountFiles.length === 0) {
            const legacyFiles = await drive.listSyncFilesByName(DRIVE_SYNC_FILENAME);
            if (!this.isConnectAttemptActive(attemptId)) {
              if (!meta.enabled && !this.pendingConnectAttempt) {
                await drive.clearToken();
              }
              return {
                ok: false,
                error: 'Google Drive sign-in was cancelled.',
                status: { ...meta.status },
                staleAttempt: true
              };
            }
            if (legacyFiles.length > 0) {
              this.pendingConnectAttempt = {
                attemptId,
                awaitingLegacyChoice: true,
                createdAt: this.clockNow()
              };
              return {
                ok: true,
                status: { ...meta.status },
                needsLegacyDriveChoice: true,
                connectAttemptId: attemptId,
                accountEmail: drive.getExpectedAccountEmail()
              };
            }
          }
        } catch (error) {
          if (this.pendingConnectAttempt?.attemptId === attemptId) {
            this.pendingConnectAttempt = null;
          }
          const classified = classifyDriveError(error);
          return { ok: false, error: classified.message, status: { ...meta.status } };
        } finally {
          drive.setAllowNearExpiryToken(false);
        }

        return await this.finalizeInitialConnect(attemptId, false, accountFiles);
      } finally {
        this.drive?.setAllowNearExpiryToken(false);
        resolveConnect();
        if (this.connectPromise === nextConnect) {
          this.connectPromise = null;
        }
      }
    });
  }

  private async finalizeInitialConnect(
    attemptId: string,
    shouldCopyLegacy: boolean,
    prefetchedAccountFiles?: DriveFileMeta[]
  ): Promise<SyncActionResult> {
    const drive = this.drive!;
    const preserveLegacyChoice = Boolean(this.pendingConnectAttempt?.awaitingLegacyChoice);

    const staleAttemptResult = async (): Promise<SyncActionResult> => {
      const latestMeta = await this.hooks.runSerialized(() => this.ensureMetaLoaded());
      if (!latestMeta.enabled && !this.pendingConnectAttempt) {
        await drive.clearToken().catch(() => undefined);
      }
      return {
        ok: false,
        error: 'This Google Drive connection attempt is no longer active. Please reconnect.',
        status: { ...latestMeta.status },
        staleAttempt: true
      };
    };

    const failConnect = async (error: unknown): Promise<SyncActionResult> => {
      const classified = classifyDriveError(error);
      const latestMeta = await this.hooks.runSerialized(() => this.ensureMetaLoaded());
      // 仅在 persistMeta 成功落盘、明确取消或被新尝试覆盖时才清除 pendingConnectAttempt，写盘或网络失败保留可重试态。
      return this.finishReconcile({
        ok: false,
        error: classified.message,
        status: { ...latestMeta.status },
        ...(this.isConnectAttemptActive(attemptId)
          ? {
              ...(preserveLegacyChoice ? { needsLegacyDriveChoice: true } : {}),
              connectAttemptId: attemptId,
              accountEmail: drive.getExpectedAccountEmail()
            }
          : {})
      });
    };

    try {
      drive.setAllowNearExpiryToken(true);
      if (!await drive.hasValidCachedToken()) {
        if (!this.isConnectAttemptActive(attemptId)) {
          return await staleAttemptResult();
        }
        this.activeOAuthAttemptId = attemptId;
        try {
          await drive.authenticate(true);
        } finally {
          if (this.activeOAuthAttemptId === attemptId) {
            this.activeOAuthAttemptId = null;
          }
        }
      }
      if (!this.isConnectAttemptActive(attemptId)) {
        return await staleAttemptResult();
      }

      let legacySnapshot: SyncSnapshot | undefined;
      if (shouldCopyLegacy) {
        const legacyFiles = await drive.listSyncFilesByName(DRIVE_SYNC_FILENAME);
        if (!this.isConnectAttemptActive(attemptId)) {
          return await staleAttemptResult();
        }
        legacySnapshot = await this.readLegacyDriveSnapshot(drive, legacyFiles);
      }

      // 有限重试循环：在主文件 PATCH 前与副本 DELETE 前校验远端版本，若期间被其他设备更新则重新拉取合并。
      for (let conflictAttempt = 0; conflictAttempt < MAX_CONNECT_CONFLICT_RETRIES; conflictAttempt += 1) {
        if (!this.isConnectAttemptActive(attemptId)) {
          return await staleAttemptResult();
        }

        const accountFiles =
          conflictAttempt === 0 && prefetchedAccountFiles && !shouldCopyLegacy
            ? prefetchedAccountFiles
            : await drive.listSyncFiles();
        const observedMetaById = new Map<string, DriveFileMeta>(
          accountFiles.map((file) => [file.id, file])
        );

        const validRemoteEnvelopes: DriveSyncEnvelopeV1[] = [];
        let singleRemoteRawBytes: number | undefined;
        if (accountFiles.length > 0) {
          const readResults = await Promise.all(accountFiles.map((file) => drive.readSyncFile(file.id)));
          for (const res of readResults) {
            if (res.kind !== 'found') continue;
            const parsed = parseDriveSyncEnvelope(res.content);
            if (parsed.kind === 'valid') {
              validRemoteEnvelopes.push(parsed.envelope);
              if (accountFiles.length === 1) singleRemoteRawBytes = res.rawBytes;
            }
          }
          const sawCorrupt = readResults.some(
            (res) => res.kind === 'corrupt' || (res.kind === 'found' && parseDriveSyncEnvelope(res.content).kind === 'invalid')
          );
          if (validRemoteEnvelopes.length === 0 && sawCorrupt) {
            throw new Error(
              accountFiles.length === 1
                ? 'Google Drive sync file is corrupted.'
                : 'Google Drive sync files are corrupted.'
            );
          }
        }

        if (!this.isConnectAttemptActive(attemptId)) {
          return await staleAttemptResult();
        }

        const prepared = await this.hooks.runSerialized(async () => {
          const meta = await this.ensureMetaLoaded();
          if (!this.isConnectAttemptActive(attemptId)) {
            return { kind: 'stale' as const, status: { ...meta.status } };
          }
          const localData = await this.hooks.readRawLocalSnapshot();
          if (!this.isConnectAttemptActive(attemptId)) {
            return { kind: 'stale' as const, status: { ...meta.status } };
          }
          const now = this.clockNow();
          const beforeLocalSnapshot = extractSyncSnapshot(
            localData.state,
            localData.hasLocalPrompts ? localData.prompts : null,
            meta.tombstones,
            now,
            DRIVE_TOMBSTONES_BYTE_LIMIT
          );
          const beforeLocalHash = computeSnapshotHash(beforeLocalSnapshot);

          let currentState = localData.state;
          let currentPrompts = localData.prompts;
          let currentTombstones = meta.tombstones;
          let maxRemoteRev = meta.lastSyncedRev;
          let anyStateChanged = false;
          let anyPromptsChanged = false;

          // 1. 先与目标账号已有的远端状态与删除标记合并，避免旧云端数据覆盖已有远端条目或复活墓碑。
          for (const envelope of validRemoteEnvelopes) {
            maxRemoteRev = Math.max(maxRemoteRev, envelope.rev);
            const mergedRemote = mergeSyncData(
              currentState,
              currentPrompts,
              currentTombstones,
              envelope.snapshot,
              now,
              DRIVE_TOMBSTONES_BYTE_LIMIT
            );
            currentState = mergedRemote.state;
            currentPrompts = mergedRemote.prompts;
            currentTombstones = mergedRemote.tombstones;
            if (mergedRemote.stateChanged) anyStateChanged = true;
            if (mergedRemote.promptsChanged) anyPromptsChanged = true;
          }

          // 2. 仅做增量合并旧云端数据，保留原时间戳且不复活已删项目/聊天/提示词。
          if (legacySnapshot) {
            const mergedLegacy = mergeLegacySnapshotAdditive(
              currentState,
              currentPrompts,
              currentTombstones,
              legacySnapshot,
              now,
              DRIVE_TOMBSTONES_BYTE_LIMIT
            );
            currentState = mergedLegacy.state;
            currentPrompts = mergedLegacy.prompts;
            currentTombstones = mergedLegacy.tombstones;
            if (mergedLegacy.stateChanged) anyStateChanged = true;
            if (mergedLegacy.promptsChanged) anyPromptsChanged = true;
          }

          const hasRemoteOrLegacy = validRemoteEnvelopes.length > 0 || Boolean(legacySnapshot);
          const mergedSnapshot = extractSyncSnapshot(
            currentState,
            localData.hasLocalPrompts || hasRemoteOrLegacy ? currentPrompts : null,
            currentTombstones,
            now,
            DRIVE_TOMBSTONES_BYTE_LIMIT
          );
          const mergedHash = computeSnapshotHash(mergedSnapshot);

          // 远端已有单文件且内容完全一致时无需重复上传；必须先成功写盘再更新内存态并清除待确认尝试。
          if (
            accountFiles.length === 1 &&
            validRemoteEnvelopes.length === 1 &&
            mergedHash === validRemoteEnvelopes[0].hash
          ) {
            if (!this.isConnectAttemptActive(attemptId)) {
              return { kind: 'stale' as const, status: { ...meta.status } };
            }
            await this.applyMergedRemoteDataIfNeeded(localData, {
              state: currentState,
              prompts: currentPrompts,
              stateChanged: anyStateChanged,
              promptsChanged: anyPromptsChanged
            });
            if (!this.isConnectAttemptActive(attemptId)) {
              return { kind: 'stale' as const, status: { ...meta.status } };
            }
            const nextMeta: SyncLocalMeta = {
              ...meta,
              enabled: true,
              driveFileId: accountFiles[0].id,
              driveLastModifiedTime: accountFiles[0].modifiedTime,
              driveLastVersion: accountFiles[0].version,
              lastSyncedRev: validRemoteEnvelopes[0].rev,
              lastSyncedHash: validRemoteEnvelopes[0].hash,
              lastSyncedAt: now,
              tombstones: mergedSnapshot.tombstones,
              status: this.buildStatus({ ...meta, enabled: true }, 'synced', {
                lastSyncedAt: now,
                bytesUsed: singleRemoteRawBytes
              })
            };
            await this.persistMeta(nextMeta);
            this.syncGeneration += 1;
            this.consecutiveErrorCount = 0;
            this.pendingConnectAttempt = null;
            return { kind: 'done' as const, status: { ...nextMeta.status } };
          }

          const upload = this.buildEnvelopeUpload(
            meta,
            mergedSnapshot,
            Math.max(meta.lastSyncedRev, maxRemoteRev),
            now,
            mergedHash
          );
          return {
            kind: 'upload' as const,
            upload,
            mergedSnapshot,
            candidateState: currentState,
            candidatePrompts: currentPrompts,
            anyStateChanged,
            anyPromptsChanged,
            hasRemoteOrLegacy,
            beforeLocalHash
          };
        });

        if (prepared.kind === 'stale') {
          return await staleAttemptResult();
        }
        if (prepared.kind === 'done') {
          return this.finishReconcile({ ok: true, status: prepared.status });
        }

        if (!this.isConnectAttemptActive(attemptId)) {
          return await staleAttemptResult();
        }

        // 写入主文件前校验目标账号远端版本未发生并发修改，防止无条件 PATCH 覆盖另一设备更新。
        let finalFile: DriveFileMeta;
        if (accountFiles.length === 0) {
          finalFile = await drive.createSyncFile(prepared.upload.json);
        } else {
          const latestBeforePatch = await drive.listSyncFiles();
          if (!this.isConnectAttemptActive(attemptId)) {
            return await staleAttemptResult();
          }
          const latestPrimary = latestBeforePatch.find((f) => f.id === accountFiles[0].id);
          const hasUnexpectedFile = latestBeforePatch.some((f) => !observedMetaById.has(f.id));
          const anyObservedChanged = accountFiles.some((observed) => {
            const live = latestBeforePatch.find((f) => f.id === observed.id);
            if (!live) return observed.id === accountFiles[0].id;
            return !driveFileMetaMatches(observed, live);
          });

          if (!latestPrimary || hasUnexpectedFile || anyObservedChanged) {
            if (conflictAttempt + 1 < MAX_CONNECT_CONFLICT_RETRIES) {
              continue;
            }
            throw new Error('Google Drive sync file changed concurrently. Please try again.');
          }

          let patched: DriveFileMeta;
          try {
            patched = await this.updateOrCreateDriveFile(accountFiles[0].id, prepared.upload.json);
          } catch (error) {
            const isTransientMutationError =
              error instanceof DriveApiError && (error.status === 429 || error.status >= 500);
            if (isTransientMutationError && conflictAttempt + 1 < MAX_CONNECT_CONFLICT_RETRIES) {
              // 变更请求遇到 503/5xx/429 时不盲重发旧体，回到冲突循环重读最新版本合并后再写。
              continue;
            }
            throw error;
          }
          finalFile = patched;

          // 清理多余副本前逐个复核版本：仅当副本版本仍与已读取版本一致时才删除，避免误删并发更新。
          if (accountFiles.length > 1) {
            const latestBeforeDelete = await drive.listSyncFiles();
            let duplicateUpdatedConcurrently = false;
            for (const duplicate of accountFiles.slice(1)) {
              const liveDup = latestBeforeDelete.find((f) => f.id === duplicate.id);
              if (!liveDup) continue;
              if (!driveFileMetaMatches(duplicate, liveDup)) {
                duplicateUpdatedConcurrently = true;
                continue;
              }
              try {
                await drive.deleteFile(duplicate.id);
              } catch {
                // 多余副本清理失败不影响已写回主文件的合并结果。
              }
            }
            if (duplicateUpdatedConcurrently) {
              if (conflictAttempt + 1 < MAX_CONNECT_CONFLICT_RETRIES) {
                continue;
              }
              throw new Error('Google Drive sync file changed concurrently. Please try again.');
            }
          }
        }

        const commitResult = await this.hooks.runSerialized(async () => {
          const meta = await this.ensureMetaLoaded();
          if (!this.isConnectAttemptActive(attemptId)) {
            return { kind: 'stale' as const, status: { ...meta.status } };
          }

          const latestLocal = await this.hooks.readRawLocalSnapshot();
          if (!this.isConnectAttemptActive(attemptId)) {
            return { kind: 'stale' as const, status: { ...meta.status } };
          }
          const commitNow = this.clockNow();
          const latestLocalHash = computeSnapshotHash(
            extractSyncSnapshot(
              latestLocal.state,
              latestLocal.hasLocalPrompts ? latestLocal.prompts : null,
              meta.tombstones,
              commitNow,
              DRIVE_TOMBSTONES_BYTE_LIMIT
            )
          );

          let finalTombstones = prepared.mergedSnapshot.tombstones;
          let needsFollowupPush = false;

          if (latestLocalHash === prepared.beforeLocalHash) {
            if (prepared.hasRemoteOrLegacy) {
              await this.applyMergedRemoteDataIfNeeded(latestLocal, {
                state: prepared.candidateState,
                prompts: prepared.candidatePrompts,
                stateChanged: prepared.anyStateChanged,
                promptsChanged: prepared.anyPromptsChanged
              });
            }
          } else {
            // 上传期间本地发生了并发编辑：基于最新本地数据重新合并，避免覆盖用户新改动并补推一次。
            const remerged = mergeSyncData(
              latestLocal.state,
              latestLocal.prompts,
              meta.tombstones,
              prepared.mergedSnapshot,
              commitNow,
              DRIVE_TOMBSTONES_BYTE_LIMIT
            );
            await this.applyMergedRemoteDataIfNeeded(latestLocal, remerged);
            finalTombstones = remerged.tombstones;
            needsFollowupPush = true;
          }

          const nextMeta: SyncLocalMeta = {
            ...meta,
            enabled: true,
            driveFileId: finalFile.id,
            driveLastModifiedTime: finalFile.modifiedTime,
            driveLastVersion: finalFile.version,
            lastSyncedRev: prepared.upload.nextRev,
            lastSyncedHash: prepared.upload.hash,
            lastSyncedAt: prepared.upload.now,
            tombstones: finalTombstones,
            status: this.buildStatus({ ...meta, enabled: true }, 'synced', {
              lastSyncedAt: prepared.upload.now,
              bytesUsed: utf8ByteLength(prepared.upload.json)
            })
          };
          if (!this.isConnectAttemptActive(attemptId)) {
            return { kind: 'stale' as const, status: { ...meta.status } };
          }
          // 必须先成功写入 chrome.storage.local，再切内存态与清除待确认尝试，写盘失败时保留可重试态。
          await this.persistMeta(nextMeta);
          this.syncGeneration += 1;
          this.consecutiveErrorCount = 0;
          this.pendingConnectAttempt = null;
          return { kind: 'committed' as const, status: { ...nextMeta.status }, needsFollowupPush };
        });

        if (commitResult.kind === 'stale') {
          return await staleAttemptResult();
        }
        if (commitResult.needsFollowupPush) {
          this.scheduleImmediatePush();
        }
        return this.finishReconcile({ ok: true, status: commitResult.status });
      }

      throw new Error('Google Drive sync file changed concurrently. Please try again.');
    } catch (error) {
      return await failConnect(error);
    } finally {
      drive.setAllowNearExpiryToken(false);
    }
  }

  private async readLegacyDriveSnapshot(drive: GoogleDriveSyncClient, files: DriveFileMeta[]): Promise<SyncSnapshot> {
    if (files.length === 0) {
      throw new Error('No previous Google Drive sync data was found.');
    }
    const readResults = await Promise.all(files.map(({ id }) => drive.readSyncFile(id)));
    const now = this.clockNow();
    let mergedLegacy: ReturnType<typeof mergeSyncData> | undefined;
    for (const result of readResults) {
      if (result.kind !== 'found') continue;
      const parsed = parseDriveSyncEnvelope(result.content);
      if (parsed.kind !== 'valid') continue;
      mergedLegacy = mergeSyncData(
        mergedLegacy?.state ?? createEmptyState(),
        mergedLegacy?.prompts ?? { version: 1, prompts: {} },
        mergedLegacy?.tombstones ?? createEmptyTombstones(),
        parsed.envelope.snapshot,
        now,
        DRIVE_TOMBSTONES_BYTE_LIMIT
      );
    }
    if (!mergedLegacy) {
      throw new Error('Previous Google Drive sync data could not be read.');
    }
    return extractSyncSnapshot(mergedLegacy.state, mergedLegacy.prompts, createEmptyTombstones(), now);
  }

  public disconnectGoogleDrive(): Promise<SyncActionResult> {
    this.cancelDebouncedPush();
    this.pushQueued = false;
    this.pendingConnectAttempt = null;
    this.syncGeneration += 1;
    return this.runSync(async () => {
      this.consecutiveErrorCount = 0;
      await this.drive?.clearToken();
      return this.hooks.runSerialized(async () => {
        const meta = await this.ensureMetaLoaded();
        this.initialized = true;
        meta.enabled = false;
        meta.status = this.buildStatus(meta, this.available ? 'disabled' : 'unavailable');
        await this.persistMeta(meta);
        return { ok: true, status: { ...meta.status } };
      });
    });
  }

  public runExclusiveSync<T>(task: () => Promise<T>): Promise<T> {
    return this.runSync(task);
  }

  private finishReconcile(result: SyncActionResult): SyncActionResult {
    if (result.ok) {
      this.consecutiveErrorCount = 0;
    } else if (result.status.state === 'error') {
      this.consecutiveErrorCount = Math.min(this.consecutiveErrorCount + 1, 3);
    } else {
      this.consecutiveErrorCount = 0;
    }
    return result;
  }

  private isSyncStale(generation: number, connectAttemptId?: string): boolean {
    return (
      this.disposed ||
      generation !== this.syncGeneration ||
      !this.localMeta?.enabled ||
      Boolean(connectAttemptId && this.isConnectAttemptCancelled(connectAttemptId))
    );
  }

  private async buildStaleSyncResult(connectAttemptId?: string): Promise<SyncActionResult> {
    const status = await this.getStatus();
    if (connectAttemptId && this.isConnectAttemptCancelled(connectAttemptId)) {
      return {
        ok: false,
        error: 'Google Drive sign-in was cancelled.',
        status,
        staleAttempt: true
      };
    }
    return { ok: true, status };
  }

  private buildEnvelopeUpload(
    meta: SyncLocalMeta,
    snapshot: SyncSnapshot,
    baseRev: number,
    now: number,
    precomputedHash?: string
  ): { kind: 'upload'; json: string; nextRev: number; hash: string; now: number } {
    const hash = precomputedHash ?? computeSnapshotHash(snapshot);
    const nextRev = baseRev + 1;
    const envelope: DriveSyncEnvelopeV1 = {
      v: 1,
      clientId: meta.clientId,
      rev: nextRev,
      updatedAt: now,
      hash,
      snapshot
    };
    return {
      kind: 'upload',
      json: JSON.stringify(envelope),
      nextRev,
      hash,
      now
    };
  }

  private commitUploadedFileMeta(
    generation: number,
    file: { id: string; modifiedTime?: string; version?: string },
    prepared: { json: string; nextRev: number; hash: string; now: number },
    connectAttemptId?: string
  ): Promise<SyncActionResult> {
    return this.hooks.runSerialized(async () => {
      const meta = await this.ensureMetaLoaded();
      if (this.isSyncStale(generation, connectAttemptId)) {
        if (connectAttemptId && this.isConnectAttemptCancelled(connectAttemptId)) {
          return {
            ok: false,
            error: 'Google Drive sign-in was cancelled.',
            status: { ...meta.status },
            staleAttempt: true
          };
        }
        return { ok: true, status: { ...meta.status } };
      }
      meta.driveFileId = file.id;
      meta.driveLastModifiedTime = file.modifiedTime;
      meta.driveLastVersion = file.version;
      meta.lastSyncedRev = prepared.nextRev;
      meta.lastSyncedHash = prepared.hash;
      meta.lastSyncedAt = prepared.now;
      meta.status = this.buildStatus(meta, 'synced', {
        lastSyncedAt: prepared.now,
        bytesUsed: utf8ByteLength(prepared.json)
      });
      await this.persistMeta(meta);
      return { ok: true, status: { ...meta.status } };
    });
  }

  private async updateOrCreateDriveFile(
    fileId: string,
    json: string
  ): Promise<{ id: string; modifiedTime?: string; version?: string }> {
    const patchRes = await this.drive!.updateSyncFile(fileId, json);
    if (patchRes.notFound) {
      const created = await this.drive!.createSyncFile(json);
      return { id: created.id, modifiedTime: created.modifiedTime, version: created.version };
    }
    return { id: fileId, modifiedTime: patchRes.modifiedTime, version: patchRes.version };
  }

  private async clearCachedDriveFileMeta(generation: number): Promise<void> {
    await this.hooks.runSerialized(async () => {
      const meta = await this.ensureMetaLoaded();
      if (this.isSyncStale(generation)) return;
      meta.driveFileId = undefined;
      meta.driveLastModifiedTime = undefined;
      meta.driveLastVersion = undefined;
    });
  }

  private recordSyncErrorStatus(
    generation: number,
    reason: string,
    state: 'auth_expired' | 'error' = 'error',
    connectAttemptId?: string
  ): Promise<SyncActionResult> {
    return this.hooks.runSerialized(async () => {
      const meta = await this.ensureMetaLoaded();
      if (this.isSyncStale(generation, connectAttemptId)) {
        return {
          ok: false,
          error: connectAttemptId && this.isConnectAttemptCancelled(connectAttemptId)
            ? 'Google Drive sign-in was cancelled.'
            : reason,
          status: { ...meta.status },
          ...(connectAttemptId && this.isConnectAttemptCancelled(connectAttemptId) ? { staleAttempt: true } : {})
        };
      }
      meta.status = this.buildStatus(meta, state, {
        lastError: reason,
        bytesUsed: meta.status.bytesUsed
      });
      await this.persistMeta(meta);
      return { ok: false, error: reason, status: { ...meta.status } };
    });
  }

  private async applyMergedRemoteDataIfNeeded(
    localData: LocalDataSnapshot,
    merged: { state: StoredState; prompts: PromptsData; stateChanged: boolean; promptsChanged: boolean }
  ): Promise<void> {
    const writeState =
      merged.stateChanged ||
      (!localData.hasLocalProjects &&
        (merged.state.projects.length > 0 || Object.keys(merged.state.chatIndex).length > 0));
    // 冷启动连接 Google Drive 时远端已有数据，必须落盘 PROMPTS_KEY 阻止生成重复默认提示词。
    const writePrompts = merged.promptsChanged || !localData.hasLocalPrompts;
    if (writeState || writePrompts) {
      await this.hooks.applyPulledData({
        state: writeState ? merged.state : undefined,
        prompts: writePrompts ? merged.prompts : undefined
      });
    }
  }

  private async reconcileWithDrive(
    mode: 'init' | 'connect' | 'manual' | 'stale' | 'push',
    connectAttemptId?: string
  ): Promise<SyncActionResult> {
    const generation = this.syncGeneration;
    const preflight = await this.hooks.runSerialized(async () => {
      const meta = await this.ensureMetaLoaded();
      if (connectAttemptId && this.isConnectAttemptCancelled(connectAttemptId)) {
        return { active: false as const, cancelled: true as const, status: { ...meta.status } };
      }
      if (!meta.enabled || !this.available || this.disposed) {
        return { active: false as const, cancelled: false as const, status: { ...meta.status } };
      }
      this.lastDriveAttemptAt = this.clockNow();
      if (mode === 'manual') {
        meta.status = this.buildStatus(meta, 'syncing', { bytesUsed: meta.status.bytesUsed });
        await this.persistMeta(meta);
      }
      return {
        active: true as const,
        cancelled: false as const,
        driveFileId: meta.driveFileId
      };
    });

    if (preflight.cancelled) {
      return {
        ok: false,
        error: 'Google Drive sign-in was cancelled.',
        status: preflight.status,
        staleAttempt: true
      };
    }
    if (!preflight.active) {
      return { ok: false, error: 'Google Drive sync is not active.', status: preflight.status };
    }

    try {
      // 写入快速路径：命中已缓存 driveFileId 时直接读取并对账，404 则回退完整列举。
      if (mode === 'push' && preflight.driveFileId) {
        const fastResult = await this.tryFastDrivePush(preflight.driveFileId, generation);
        if (fastResult !== null) return this.finishReconcile(fastResult);
      }

      const files = await this.drive!.listSyncFiles();
      if (this.isSyncStale(generation, connectAttemptId)) {
        return await this.buildStaleSyncResult(connectAttemptId);
      }

      if (files.length === 0) {
        const prepared = await this.hooks.runSerialized(async () => {
          const meta = await this.ensureMetaLoaded();
          if (this.isSyncStale(generation, connectAttemptId)) {
            return { kind: 'aborted' as const, status: { ...meta.status } };
          }
          meta.driveFileId = undefined;
          meta.driveLastModifiedTime = undefined;
          meta.driveLastVersion = undefined;

          const localData = await this.hooks.readRawLocalSnapshot();
          if (this.isSyncStale(generation, connectAttemptId)) {
            return { kind: 'aborted' as const, status: { ...meta.status } };
          }
          const now = this.clockNow();
          if (mode === 'init' && !localData.hasLocalProjects && !localData.hasLocalPrompts) {
            if (meta.status.state !== 'synced') {
              meta.status = this.buildStatus(meta, 'synced');
              await this.persistMeta(meta);
            }
            return { kind: 'done' as const, status: { ...meta.status } };
          }

          const snapshot = extractSyncSnapshot(
            localData.state,
            localData.hasLocalPrompts ? localData.prompts : null,
            meta.tombstones,
            now,
            DRIVE_TOMBSTONES_BYTE_LIMIT
          );
          return this.buildEnvelopeUpload(meta, snapshot, meta.lastSyncedRev, now);
        });

        if (prepared.kind === 'aborted') {
          return await this.buildStaleSyncResult(connectAttemptId);
        }
        if (prepared.kind !== 'upload') {
          return this.finishReconcile({ ok: true, status: prepared.status });
        }
        if (this.isSyncStale(generation, connectAttemptId)) {
          return await this.buildStaleSyncResult(connectAttemptId);
        }

        const created = await this.drive!.createSyncFile(prepared.json);
        return this.finishReconcile(await this.commitUploadedFileMeta(generation, created, prepared, connectAttemptId));
      }

      // 焦点轻量检查：若单文件 modifiedTime 与 version 均未变且本地快照哈希与上次一致，跳过下载。
      if (mode === 'stale' && files.length === 1) {
        const skipped = await this.hooks.runSerialized(async () => {
          const meta = await this.ensureMetaLoaded();
          if (this.isSyncStale(generation)) return { ok: true, status: { ...meta.status } };
          const versionMatches =
            (!files[0].version && !meta.driveLastVersion) ||
            (Boolean(files[0].version) && files[0].version === meta.driveLastVersion);
          if (
            files[0].id === meta.driveFileId &&
            files[0].modifiedTime &&
            files[0].modifiedTime === meta.driveLastModifiedTime &&
            versionMatches &&
            meta.lastSyncedHash
          ) {
            const localData = await this.hooks.readRawLocalSnapshot();
            const now = this.clockNow();
            const localSnapshot = extractSyncSnapshot(
              localData.state,
              localData.hasLocalPrompts ? localData.prompts : null,
              meta.tombstones,
              now,
              DRIVE_TOMBSTONES_BYTE_LIMIT
            );
            if (computeSnapshotHash(localSnapshot) === meta.lastSyncedHash) {
              if (meta.status.state !== 'synced') {
                meta.status = this.buildStatus(meta, 'synced', {
                  lastSyncedAt: meta.lastSyncedAt ?? now,
                  bytesUsed: meta.status.bytesUsed
                });
                await this.persistMeta(meta);
              }
              return { ok: true, status: { ...meta.status } };
            }
          }
          return null;
        });
        if (skipped) {
          return this.finishReconcile(skipped);
        }
      }

      if (files.length === 1) {
        return this.finishReconcile(await this.reconcileSingleDriveFile(files[0], generation, connectAttemptId));
      }

      // 并发冷启动产生多份同名同步文件时，合并全部有效副本到最旧主文件并清理多余副本。
      return this.finishReconcile(await this.healDuplicateDriveFiles(files, generation, connectAttemptId));
    } catch (error) {
      const classified = classifyDriveError(error);
      return this.finishReconcile(
        await this.recordSyncErrorStatus(generation, classified.message, classified.state, connectAttemptId)
      );
    }
  }

  private async tryFastDrivePush(
    fileId: string,
    generation: number
  ): Promise<SyncActionResult | null> {
    const readRes = await this.drive!.readSyncFile(fileId);
    if (this.isSyncStale(generation)) {
      return { ok: true, status: await this.getStatus() };
    }
    if (readRes.kind === 'not_found') {
      await this.clearCachedDriveFileMeta(generation);
      return null;
    }
    if (readRes.kind === 'corrupt') {
      return this.recordSyncErrorStatus(generation, readRes.reason);
    }

    const parsed = parseDriveSyncEnvelope(readRes.content);
    if (parsed.kind === 'invalid') {
      return this.recordSyncErrorStatus(generation, parsed.reason);
    }

    const remoteEnv = parsed.envelope;
    const prepared = await this.hooks.runSerialized(async () => {
      const meta = await this.ensureMetaLoaded();
      if (this.isSyncStale(generation)) return { kind: 'done' as const, result: { ok: true, status: { ...meta.status } } };
      const localData = await this.hooks.readRawLocalSnapshot();
      const now = this.clockNow();

      const isEcho =
        remoteEnv.clientId === meta.clientId &&
        remoteEnv.rev === meta.lastSyncedRev &&
        remoteEnv.hash === meta.lastSyncedHash;

      let stateToPush = localData.state;
      let promptsToPush: PromptsData | null = localData.hasLocalPrompts ? localData.prompts : null;
      let tombstonesToPush = meta.tombstones;

      if (!isEcho && remoteEnv.hash !== meta.lastSyncedHash) {
        const merged = mergeSyncData(
          localData.state,
          localData.prompts,
          meta.tombstones,
          remoteEnv.snapshot,
          now,
          DRIVE_TOMBSTONES_BYTE_LIMIT
        );
        await this.applyMergedRemoteDataIfNeeded(localData, merged);
        meta.tombstones = merged.tombstones;
        await this.persistMeta(meta);
        stateToPush = merged.state;
        promptsToPush = merged.prompts;
        tombstonesToPush = merged.tombstones;
      }

      const snapshot = extractSyncSnapshot(
        stateToPush,
        promptsToPush,
        tombstonesToPush,
        now,
        DRIVE_TOMBSTONES_BYTE_LIMIT
      );
      const hash = computeSnapshotHash(snapshot);

      if (hash === remoteEnv.hash) {
        meta.lastSyncedRev = remoteEnv.rev;
        meta.lastSyncedHash = remoteEnv.hash;
        meta.lastSyncedAt = now;
        meta.tombstones = snapshot.tombstones;
        meta.status = this.buildStatus(meta, 'synced', {
          lastSyncedAt: now,
          bytesUsed: readRes.rawBytes
        });
        await this.persistMeta(meta);
        return { kind: 'done' as const, result: { ok: true, status: { ...meta.status } } };
      }

      return this.buildEnvelopeUpload(meta, snapshot, Math.max(meta.lastSyncedRev, remoteEnv.rev), now, hash);
    });

    if (prepared.kind === 'done') {
      return prepared.result;
    }

    const patchRes = await this.drive!.updateSyncFile(fileId, prepared.json);
    if (patchRes.notFound) {
      await this.clearCachedDriveFileMeta(generation);
      return null;
    }

    return this.commitUploadedFileMeta(
      generation,
      { id: fileId, modifiedTime: patchRes.modifiedTime, version: patchRes.version },
      prepared
    );
  }

  private async reconcileSingleDriveFile(
    primary: DriveFileMeta,
    generation: number,
    connectAttemptId?: string
  ): Promise<SyncActionResult> {
    const readRes = await this.drive!.readSyncFile(primary.id);
    if (this.isSyncStale(generation, connectAttemptId)) {
      return await this.buildStaleSyncResult(connectAttemptId);
    }
    if (readRes.kind === 'not_found') {
      const prepared = await this.hooks.runSerialized(async () => {
        const meta = await this.ensureMetaLoaded();
        if (this.isSyncStale(generation, connectAttemptId)) return { kind: 'done' as const, status: { ...meta.status } };
        const localData = await this.hooks.readRawLocalSnapshot();
        if (this.isSyncStale(generation, connectAttemptId)) return { kind: 'done' as const, status: { ...meta.status } };
        const now = this.clockNow();
        const snapshot = extractSyncSnapshot(
          localData.state,
          localData.hasLocalPrompts ? localData.prompts : null,
          meta.tombstones,
          now,
          DRIVE_TOMBSTONES_BYTE_LIMIT
        );
        return this.buildEnvelopeUpload(meta, snapshot, meta.lastSyncedRev, now);
      });
      if (prepared.kind === 'done') return await this.buildStaleSyncResult(connectAttemptId);
      if (this.isSyncStale(generation, connectAttemptId)) return await this.buildStaleSyncResult(connectAttemptId);
      const created = await this.drive!.createSyncFile(prepared.json);
      return this.commitUploadedFileMeta(generation, created, prepared, connectAttemptId);
    }

    if (readRes.kind === 'corrupt') {
      return this.recordSyncErrorStatus(generation, readRes.reason, 'error', connectAttemptId);
    }

    const parsed = parseDriveSyncEnvelope(readRes.content);
    if (parsed.kind === 'invalid') {
      return this.recordSyncErrorStatus(generation, parsed.reason, 'error', connectAttemptId);
    }

    const remoteEnv = parsed.envelope;
    const prepared = await this.hooks.runSerialized(async () => {
      const meta = await this.ensureMetaLoaded();
      if (this.isSyncStale(generation, connectAttemptId)) return { kind: 'stale' as const };
      const localData = await this.hooks.readRawLocalSnapshot();
      if (this.isSyncStale(generation, connectAttemptId)) return { kind: 'stale' as const };
      const now = this.clockNow();

      const merged = mergeSyncData(
        localData.state,
        localData.prompts,
        meta.tombstones,
        remoteEnv.snapshot,
        now,
        DRIVE_TOMBSTONES_BYTE_LIMIT
      );
      await this.applyMergedRemoteDataIfNeeded(localData, merged);

      const mergedSnapshot = extractSyncSnapshot(
        merged.state,
        merged.prompts,
        merged.tombstones,
        now,
        DRIVE_TOMBSTONES_BYTE_LIMIT
      );
      const hash = computeSnapshotHash(mergedSnapshot);

      if (hash === remoteEnv.hash) {
        if (this.isSyncStale(generation, connectAttemptId)) return { kind: 'stale' as const };
        meta.driveFileId = primary.id;
        meta.driveLastModifiedTime = primary.modifiedTime;
        meta.driveLastVersion = primary.version;
        meta.lastSyncedRev = remoteEnv.rev;
        meta.lastSyncedHash = remoteEnv.hash;
        meta.lastSyncedAt = now;
        meta.tombstones = mergedSnapshot.tombstones;
        meta.status = this.buildStatus(meta, 'synced', {
          lastSyncedAt: now,
          bytesUsed: readRes.rawBytes
        });
        await this.persistMeta(meta);
        return { kind: 'done' as const, result: { ok: true, status: { ...meta.status } } };
      }

      if (this.isSyncStale(generation, connectAttemptId)) return { kind: 'stale' as const };
      meta.tombstones = mergedSnapshot.tombstones;
      await this.persistMeta(meta);

      return this.buildEnvelopeUpload(
        meta,
        mergedSnapshot,
        Math.max(meta.lastSyncedRev, remoteEnv.rev),
        now,
        hash
      );
    });

    if (prepared.kind === 'stale') {
      return await this.buildStaleSyncResult(connectAttemptId);
    }
    if (prepared.kind === 'done') {
      return prepared.result;
    }
    if (this.isSyncStale(generation, connectAttemptId)) {
      return await this.buildStaleSyncResult(connectAttemptId);
    }

    const finalFile = await this.updateOrCreateDriveFile(primary.id, prepared.json);
    return this.commitUploadedFileMeta(generation, finalFile, prepared, connectAttemptId);
  }

  private async healDuplicateDriveFiles(
    files: DriveFileMeta[],
    generation: number,
    connectAttemptId?: string
  ): Promise<SyncActionResult> {
    const primary = files[0];
    const duplicates = files.slice(1);
    const readResults = await Promise.all(files.map((file) => this.drive!.readSyncFile(file.id)));
    if (this.isSyncStale(generation, connectAttemptId)) {
      return await this.buildStaleSyncResult(connectAttemptId);
    }

    const validEnvelopes: DriveSyncEnvelopeV1[] = [];
    for (const readRes of readResults) {
      if (readRes.kind !== 'found') continue;
      const parsed = parseDriveSyncEnvelope(readRes.content);
      if (parsed.kind === 'valid') {
        validEnvelopes.push(parsed.envelope);
      }
    }

    if (validEnvelopes.length === 0) {
      return this.recordSyncErrorStatus(generation, 'Google Drive sync files are corrupted.', 'error', connectAttemptId);
    }

    const prepared = await this.hooks.runSerialized(async () => {
      const meta = await this.ensureMetaLoaded();
      if (this.isSyncStale(generation, connectAttemptId)) return { kind: 'stale' as const };
      const localData = await this.hooks.readRawLocalSnapshot();
      if (this.isSyncStale(generation, connectAttemptId)) return { kind: 'stale' as const };
      const now = this.clockNow();

      let currentState = localData.state;
      let currentPrompts = localData.prompts;
      let currentTombstones = {
        projects: { ...meta.tombstones.projects },
        chats: { ...meta.tombstones.chats },
        prompts: { ...meta.tombstones.prompts }
      };
      // 先汇总所有重复副本的墓碑再逐份合并，避免先合并两份活快照时被待淘汰副本的排序字段污染。
      for (const envelope of validEnvelopes) {
        for (const bucket of ['projects', 'chats', 'prompts'] as const) {
          for (const [id, ts] of Object.entries(envelope.snapshot.tombstones[bucket])) {
            currentTombstones[bucket][id] = Math.max(currentTombstones[bucket][id] ?? 0, ts);
          }
        }
      }
      let maxRemoteRev = meta.lastSyncedRev;
      let anyStateChanged = false;
      let anyPromptsChanged = false;

      for (const envelope of validEnvelopes) {
        maxRemoteRev = Math.max(maxRemoteRev, envelope.rev);
        const merged = mergeSyncData(
          currentState,
          currentPrompts,
          currentTombstones,
          envelope.snapshot,
          now,
          DRIVE_TOMBSTONES_BYTE_LIMIT
        );
        currentState = merged.state;
        currentPrompts = merged.prompts;
        currentTombstones = merged.tombstones;
        if (merged.stateChanged) anyStateChanged = true;
        if (merged.promptsChanged) anyPromptsChanged = true;
      }

      await this.applyMergedRemoteDataIfNeeded(localData, {
        state: currentState,
        prompts: currentPrompts,
        stateChanged: anyStateChanged,
        promptsChanged: anyPromptsChanged
      });

      const mergedSnapshot = extractSyncSnapshot(
        currentState,
        currentPrompts,
        currentTombstones,
        now,
        DRIVE_TOMBSTONES_BYTE_LIMIT
      );
      if (this.isSyncStale(generation, connectAttemptId)) return { kind: 'stale' as const };
      meta.tombstones = mergedSnapshot.tombstones;
      await this.persistMeta(meta);

      return this.buildEnvelopeUpload(
        meta,
        mergedSnapshot,
        Math.max(meta.lastSyncedRev, maxRemoteRev),
        now
      );
    });

    if (prepared.kind === 'stale') {
      return await this.buildStaleSyncResult(connectAttemptId);
    }
    if (this.isSyncStale(generation, connectAttemptId)) {
      return await this.buildStaleSyncResult(connectAttemptId);
    }

    const finalFile = await this.updateOrCreateDriveFile(primary.id, prepared.json);

    for (const duplicate of duplicates) {
      if (this.isSyncStale(generation, connectAttemptId)) {
        return await this.buildStaleSyncResult(connectAttemptId);
      }
      try {
        await this.drive!.deleteFile(duplicate.id);
      } catch {
        // 清理多余副本失败不影响已写回主文件的合并结果。
      }
    }

    return this.commitUploadedFileMeta(generation, finalFile, prepared, connectAttemptId);
  }

  public dispose(): void {
    this.disposed = true;
    this.pushQueued = false;
    this.pendingConnectAttempt = null;
    this.activeOAuthAttemptId = null;
    this.cancelledConnectAttempts.clear();
    this.cancelDebouncedPush();
  }
}
