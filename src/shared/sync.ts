import {
  ChatRef,
  DEFAULT_PROJECT_ICON_STYLE,
  Project,
  ProjectIcon,
  ProjectIconStyle,
  StoredState
} from './types';
import {
  CURRENT_SCHEMA_VERSION,
  isProjectColor,
  isProjectIconStyle,
  isRecord,
  isSafeId,
  normalizeChatUrl,
  sanitizeProject
} from './storage';
import { matchUnmodifiedSeedId, Prompt, PromptsData, sanitizePrompt } from './prompts';

export const SYNC_LOCAL_META_KEY = 'gp_sync_local_meta_v1';
export const DRIVE_AUTH_STORAGE_KEY = 'gp_drive_auth_v1';
export const DRIVE_SYNC_FILENAME = 'gemini-projects-sync-v1.json';
export const DRIVE_ACCOUNT_SYNC_FILENAME = 'gemini-projects-sync-account-v1.json';
export const SYNC_STALE_INTERVAL_MS = 15_000;
export const SYNC_SCHEMA_VERSION = 1;

export const DRIVE_TOMBSTONES_BYTE_LIMIT = 256 * 1024;
export const SYNC_TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SYNC_CHAT_TITLE_MAX_LEN = 200;

export interface SyncProject {
  id: string;
  name: string;
  icon: ProjectIcon;
  iconStyle: ProjectIconStyle;
  color?: string;
  useIconPalette?: true;
  isPinned?: boolean;
  createdAt: number;
  updatedAt: number;
  sortIndex: number;
  sortUpdatedAt?: number;
  pinnedSortIndex?: number;
  pinnedSortUpdatedAt?: number;
}

export interface SyncChat {
  id: string;
  projectId: string;
  title: string;
  lastUrl?: string;
  isPinned?: boolean;
  updatedAt: number;
}

export interface SyncPrompt {
  id: string;
  title: string;
  content: string;
  isPinned?: boolean;
  pinnedUpdatedAt?: number;
  sortIndex?: number;
  sortUpdatedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface SyncTombstones {
  projects: Record<string, number>;
  chats: Record<string, number>;
  prompts: Record<string, number>;
}

export type CloudSyncState =
  | 'disabled'
  | 'syncing'
  | 'synced'
  | 'auth_expired'
  | 'unavailable'
  | 'error';

export interface CloudSyncStatus {
  enabled: boolean;
  available: boolean;
  state: CloudSyncState;
  lastSyncedAt: number | null;
  lastError?: string;
  bytesUsed?: number;
}

export interface SyncLocalMeta {
  enabled: boolean;
  clientId: string;
  driveFileId?: string;
  driveLastModifiedTime?: string;
  driveLastVersion?: string;
  lastSyncedRev: number;
  lastSyncedHash: string;
  lastSyncedAt: number | null;
  tombstones: SyncTombstones;
  status: CloudSyncStatus;
}

export interface SyncSnapshot {
  projects: SyncProject[];
  chats: SyncChat[];
  prompts: SyncPrompt[];
  tombstones: SyncTombstones;
}

export interface DriveSyncEnvelopeV1 {
  v: 1;
  clientId: string;
  rev: number;
  updatedAt: number;
  hash: string;
  snapshot: SyncSnapshot;
}

export type ParsedDriveEnvelope =
  | { kind: 'invalid'; reason: string }
  | { kind: 'valid'; envelope: DriveSyncEnvelopeV1 };

export interface MergeResult {
  state: StoredState;
  prompts: PromptsData;
  tombstones: SyncTombstones;
  stateChanged: boolean;
  promptsChanged: boolean;
}

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

export function createEmptyTombstones(): SyncTombstones {
  return { projects: {}, chats: {}, prompts: {} };
}

export function createDefaultSyncStatus(
  available = true,
  enabled = false
): CloudSyncStatus {
  const state: CloudSyncState = !available ? 'unavailable' : enabled ? 'synced' : 'disabled';
  return {
    enabled,
    available,
    state,
    lastSyncedAt: null
  };
}

export function createDefaultLocalMeta(
  clientId: string,
  available = true,
  enabled = false
): SyncLocalMeta {
  return {
    enabled,
    clientId,
    lastSyncedRev: 0,
    lastSyncedHash: '',
    lastSyncedAt: null,
    tombstones: createEmptyTombstones(),
    status: createDefaultSyncStatus(available, enabled)
  };
}

function capString(value: string, maxCodePoints: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxCodePoints) return trimmed;
  return Array.from(trimmed).slice(0, maxCodePoints).join('');
}

export function projectToSync(project: Project): SyncProject {
  const out: SyncProject = {
    id: project.id,
    name: project.name.trim(),
    icon: project.icon,
    iconStyle: project.iconStyle,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    sortIndex: project.sortIndex
  };
  if (isProjectColor(project.color)) out.color = project.color;
  if (project.useIconPalette === true) out.useIconPalette = true;
  if (project.isPinned === true) out.isPinned = true;
  if (typeof project.sortUpdatedAt === 'number' && Number.isFinite(project.sortUpdatedAt) && project.sortUpdatedAt >= 0) {
    out.sortUpdatedAt = project.sortUpdatedAt;
  }
  if (typeof project.pinnedSortIndex === 'number' && Number.isFinite(project.pinnedSortIndex)) {
    out.pinnedSortIndex = project.pinnedSortIndex;
  }
  if (
    typeof project.pinnedSortUpdatedAt === 'number' &&
    Number.isFinite(project.pinnedSortUpdatedAt) &&
    project.pinnedSortUpdatedAt >= 0
  ) {
    out.pinnedSortUpdatedAt = project.pinnedSortUpdatedAt;
  }
  return out;
}

export function chatToSync(chat: ChatRef): SyncChat | null {
  if (!chat.projectId || !isSafeId(chat.conversationId) || !isSafeId(chat.projectId)) return null;
  const out: SyncChat = {
    id: chat.conversationId,
    projectId: chat.projectId,
    title: capString(chat.title || '', SYNC_CHAT_TITLE_MAX_LEN),
    updatedAt: chat.updatedAt
  };
  const lastUrl = normalizeChatUrl(chat.lastUrl, chat.conversationId);
  if (lastUrl) out.lastUrl = lastUrl;
  if (chat.isPinned === true) out.isPinned = true;
  return out;
}

export function promptToSync(prompt: Prompt): SyncPrompt {
  const out: SyncPrompt = {
    id: prompt.id,
    title: prompt.title,
    content: prompt.content,
    createdAt: prompt.createdAt,
    updatedAt: prompt.updatedAt
  };
  if (prompt.isPinned === true) out.isPinned = true;
  if (typeof prompt.pinnedUpdatedAt === 'number' && Number.isFinite(prompt.pinnedUpdatedAt) && prompt.pinnedUpdatedAt >= 0) {
    out.pinnedUpdatedAt = prompt.pinnedUpdatedAt;
  }
  if (typeof prompt.sortIndex === 'number' && Number.isFinite(prompt.sortIndex)) {
    out.sortIndex = prompt.sortIndex;
  }
  if (typeof prompt.sortUpdatedAt === 'number' && Number.isFinite(prompt.sortUpdatedAt) && prompt.sortUpdatedAt >= 0) {
    out.sortUpdatedAt = prompt.sortUpdatedAt;
  }
  return out;
}

export function sortSyncProjects(projects: SyncProject[]): SyncProject[] {
  return [...projects].sort((a, b) =>
    a.sortIndex - b.sortIndex || a.createdAt - b.createdAt || compareAscii(a.id, b.id)
  );
}

export function sortSyncChats(chats: SyncChat[]): SyncChat[] {
  return [...chats].sort((a, b) => b.updatedAt - a.updatedAt || compareAscii(a.id, b.id));
}

export function sortSyncPrompts(prompts: SyncPrompt[]): SyncPrompt[] {
  return [...prompts].sort((a, b) => b.updatedAt - a.updatedAt || compareAscii(a.id, b.id));
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortTombstoneBucket(bucket: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of Object.keys(bucket).sort(compareAscii)) {
    if (isSafeId(key) && Number.isFinite(bucket[key]) && bucket[key] > 0) {
      out[key] = bucket[key];
    }
  }
  return out;
}

export function pruneAndBoundTombstones(
  tombstones: SyncTombstones,
  now: number,
  byteLimit = DRIVE_TOMBSTONES_BYTE_LIMIT
): SyncTombstones {
  const cutoff = now - SYNC_TOMBSTONE_TTL_MS;
  const entries: Array<{ bucket: keyof SyncTombstones; id: string; deletedAt: number }> = [];

  for (const bucket of ['projects', 'chats', 'prompts'] as const) {
    const source = tombstones[bucket];
    if (!isRecord(source)) continue;
    for (const [id, ts] of Object.entries(source)) {
      if (!isSafeId(id) || typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) continue;
      if (ts < cutoff) continue;
      entries.push({ bucket, id, deletedAt: ts });
    }
  }

  // 快速路径：全部放得下时按字典序输出稳定结构。
  const full = createEmptyTombstones();
  for (const entry of entries) full[entry.bucket][entry.id] = entry.deletedAt;
  const normalizedFull: SyncTombstones = {
    projects: sortTombstoneBucket(full.projects),
    chats: sortTombstoneBucket(full.chats),
    prompts: sortTombstoneBucket(full.prompts)
  };
  if (utf8ByteLength(JSON.stringify(normalizedFull)) <= byteLimit) {
    return normalizedFull;
  }

  // 超出字节上限时保留最新删除记录，丢弃最旧记录。
  entries.sort((a, b) =>
    b.deletedAt - a.deletedAt || compareAscii(a.bucket, b.bucket) || compareAscii(a.id, b.id)
  );

  const bounded = createEmptyTombstones();
  let remaining = byteLimit - utf8ByteLength(JSON.stringify(bounded));
  const populated = new Set<keyof SyncTombstones>();
  for (const { bucket, id, deletedAt } of entries) {
    // isSafeId 只接受无需转义的 ASCII，额外计入双引号、冒号和同一桶内的逗号。
    const bytes = id.length + 3 + String(deletedAt).length + (populated.has(bucket) ? 1 : 0);
    if (bytes > remaining) break;
    bounded[bucket][id] = deletedAt;
    populated.add(bucket);
    remaining -= bytes;
  }

  return {
    projects: sortTombstoneBucket(bounded.projects),
    chats: sortTombstoneBucket(bounded.chats),
    prompts: sortTombstoneBucket(bounded.prompts)
  };
}

export function hasAnyTombstones(tombstones: SyncTombstones): boolean {
  return (
    Object.keys(tombstones.projects).length > 0 ||
    Object.keys(tombstones.chats).length > 0 ||
    Object.keys(tombstones.prompts).length > 0
  );
}

export function extractSyncSnapshot(
  state: StoredState,
  promptsData: PromptsData | null,
  tombstones: SyncTombstones,
  now: number,
  tombstonesByteLimit = DRIVE_TOMBSTONES_BYTE_LIMIT
): SyncSnapshot {
  const projects = sortSyncProjects(state.projects.map(projectToSync));
  const chats: SyncChat[] = [];
  for (const chat of Object.values(state.chatIndex)) {
    const compact = chatToSync(chat);
    if (compact) chats.push(compact);
  }
  const prompts = promptsData
    ? sortSyncPrompts(Object.values(promptsData.prompts).map(promptToSync))
    : [];

  return {
    projects,
    chats: sortSyncChats(chats),
    prompts,
    tombstones: pruneAndBoundTombstones(tombstones, now, tombstonesByteLimit)
  };
}

function fnv1a32(bytes: Uint8Array, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function computeSnapshotHash(snapshot: SyncSnapshot): string {
  const canonical = JSON.stringify([
    sortSyncProjects(snapshot.projects),
    sortSyncChats(snapshot.chats),
    sortSyncPrompts(snapshot.prompts),
    {
      projects: sortTombstoneBucket(snapshot.tombstones.projects),
      chats: sortTombstoneBucket(snapshot.tombstones.chats),
      prompts: sortTombstoneBucket(snapshot.tombstones.prompts)
    }
  ]);
  const bytes = utf8Encoder.encode(canonical);
  return fnv1a32(bytes, 0x811c9dc5) + fnv1a32(bytes, 0x9e3779b1);
}

function sanitizeSyncProject(raw: unknown, fallbackIndex: number): SyncProject | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt)) return null;
  if (raw.iconStyle !== undefined && !isProjectIconStyle(raw.iconStyle)) return null;
  if (raw.color != null && !isProjectColor(raw.color)) return null;
  const project = sanitizeProject(raw, fallbackIndex, DEFAULT_PROJECT_ICON_STYLE, true);
  if (!project) return null;
  return projectToSync(project);
}

function sanitizeSyncChat(raw: unknown): SyncChat | null {
  if (!isRecord(raw)) return null;
  if (!isSafeId(raw.id) || !isSafeId(raw.projectId)) return null;
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt)) return null;
  if (raw.lastUrl !== undefined && raw.lastUrl !== null) {
    if (normalizeChatUrl(raw.lastUrl, raw.id) === undefined) return null;
  }
  const title = typeof raw.title === 'string' ? capString(raw.title, SYNC_CHAT_TITLE_MAX_LEN) : '';
  const lastUrl = normalizeChatUrl(raw.lastUrl, raw.id);
  const out: SyncChat = {
    id: raw.id,
    projectId: raw.projectId,
    title,
    updatedAt: raw.updatedAt
  };
  if (lastUrl) out.lastUrl = lastUrl;
  if (raw.isPinned === true) out.isPinned = true;
  return out;
}

function sanitizeSyncPrompt(raw: unknown): SyncPrompt | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt)) return null;
  if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt)) return null;
  const prompt = sanitizePrompt(raw, undefined, true);
  if (!prompt) return null;
  return promptToSync(prompt);
}

export function sanitizeTombstones(raw: unknown): SyncTombstones {
  const result = createEmptyTombstones();
  if (!isRecord(raw)) return result;

  for (const bucket of ['projects', 'chats', 'prompts'] as const) {
    const source = raw[bucket];
    if (!isRecord(source)) continue;
    for (const [id, value] of Object.entries(source)) {
      if (!isSafeId(id)) continue;
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue;
      result[bucket][id] = value;
    }
  }
  return result;
}

export function parseDriveSyncEnvelope(raw: unknown): ParsedDriveEnvelope {
  if (!isRecord(raw)) return { kind: 'invalid', reason: 'Invalid Google Drive sync payload.' };
  if (raw.v !== SYNC_SCHEMA_VERSION) return { kind: 'invalid', reason: 'Unsupported Google Drive sync version.' };
  if (!isSafeId(raw.clientId)) return { kind: 'invalid', reason: 'Invalid Google Drive sync metadata.' };
  if (typeof raw.rev !== 'number' || !Number.isInteger(raw.rev) || raw.rev < 0) {
    return { kind: 'invalid', reason: 'Invalid Google Drive sync revision.' };
  }
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt) || raw.updatedAt < 0) {
    return { kind: 'invalid', reason: 'Invalid Google Drive sync timestamp.' };
  }
  if (typeof raw.hash !== 'string' || !/^[a-f0-9]{8,64}$/i.test(raw.hash)) {
    return { kind: 'invalid', reason: 'Invalid Google Drive sync checksum.' };
  }
  if (!isRecord(raw.snapshot)) {
    return { kind: 'invalid', reason: 'Invalid Google Drive sync snapshot.' };
  }
  if (!Array.isArray(raw.snapshot.projects) || !Array.isArray(raw.snapshot.chats) || !Array.isArray(raw.snapshot.prompts)) {
    return { kind: 'invalid', reason: 'Invalid Google Drive sync collections.' };
  }

  const projects: SyncProject[] = [];
  const seenProjects = new Set<string>();
  for (const entry of raw.snapshot.projects) {
    const sanitized = sanitizeSyncProject(entry, projects.length);
    if (!sanitized || seenProjects.has(sanitized.id)) continue;
    seenProjects.add(sanitized.id);
    projects.push(sanitized);
  }

  const chats: SyncChat[] = [];
  const seenChats = new Set<string>();
  for (const entry of raw.snapshot.chats) {
    const sanitized = sanitizeSyncChat(entry);
    if (!sanitized || seenChats.has(sanitized.id)) continue;
    seenChats.add(sanitized.id);
    chats.push(sanitized);
  }

  const prompts: SyncPrompt[] = [];
  const seenPrompts = new Set<string>();
  for (const entry of raw.snapshot.prompts) {
    const sanitized = sanitizeSyncPrompt(entry);
    if (!sanitized || seenPrompts.has(sanitized.id)) continue;
    seenPrompts.add(sanitized.id);
    prompts.push(sanitized);
  }

  const tombstones = sanitizeTombstones(raw.snapshot.tombstones);
  const snapshot: SyncSnapshot = { projects, chats, prompts, tombstones };

  return {
    kind: 'valid',
    envelope: {
      v: 1,
      clientId: raw.clientId,
      rev: raw.rev,
      updatedAt: raw.updatedAt,
      hash: computeSnapshotHash(snapshot),
      snapshot
    }
  };
}

function isValidDriveFileId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{4,256}$/.test(value);
}

export function sanitizeLocalMeta(
  raw: unknown,
  fallbackClientId: string,
  available: boolean
): SyncLocalMeta {
  if (!isRecord(raw)) return createDefaultLocalMeta(fallbackClientId, available, false);

  // 兼容迁移旧开发版保存的 provider 字段（google_drive -> enabled: true；browser -> enabled: false）。
  const legacyProvider = typeof raw.provider === 'string' ? raw.provider : null;
  const isLegacyDrive = legacyProvider === 'google_drive';
  const isLegacyBrowser = legacyProvider === 'browser';

  const enabled = isLegacyDrive
    ? true
    : isLegacyBrowser
      ? false
      : typeof raw.enabled === 'boolean'
        ? raw.enabled
        : false;

  const clientId = isSafeId(raw.clientId) ? raw.clientId : fallbackClientId;
  const driveFileId = isValidDriveFileId(raw.driveFileId) ? raw.driveFileId : undefined;
  const driveLastModifiedTime =
    typeof raw.driveLastModifiedTime === 'string' && raw.driveLastModifiedTime.length > 0
      ? raw.driveLastModifiedTime
      : undefined;
  const rawVersion = typeof raw.driveLastVersion === 'string' ? raw.driveLastVersion.trim() : '';
  const driveLastVersion = rawVersion.length > 0 && rawVersion.length <= 64 ? rawVersion : undefined;

  const rawRev = legacyProvider !== null ? raw.driveLastSyncedRev : raw.lastSyncedRev;
  const lastSyncedRev =
    typeof rawRev === 'number' && Number.isInteger(rawRev) && rawRev >= 0 ? rawRev : 0;

  const rawHash = legacyProvider !== null ? raw.driveLastSyncedHash : raw.lastSyncedHash;
  const lastSyncedHash = typeof rawHash === 'string' ? rawHash : '';

  const rawAt = legacyProvider !== null ? raw.driveLastSyncedAt : raw.lastSyncedAt;
  const lastSyncedAt =
    typeof rawAt === 'number' && Number.isFinite(rawAt) ? rawAt : null;

  const tombstones = sanitizeTombstones(raw.tombstones);

  const rawStatus = isRecord(raw.status) ? raw.status : null;
  const validStates: CloudSyncState[] = [
    'disabled', 'syncing', 'synced', 'auth_expired', 'unavailable', 'error'
  ];
  let state: CloudSyncState =
    rawStatus && typeof rawStatus.state === 'string' && validStates.includes(rawStatus.state as CloudSyncState)
      ? (rawStatus.state as CloudSyncState)
      : (enabled ? 'synced' : 'disabled');

  if (!available) {
    state = 'unavailable';
  } else if (!enabled) {
    state = 'disabled';
  } else if (state === 'syncing' || state === 'disabled' || state === 'unavailable') {
    state = 'synced';
  }

  const status: CloudSyncStatus = {
    enabled,
    available,
    state,
    lastSyncedAt
  };
  if (
    (state === 'error' || state === 'auth_expired') &&
    rawStatus &&
    typeof rawStatus.lastError === 'string' &&
    rawStatus.lastError
  ) {
    status.lastError = rawStatus.lastError;
  }
  if (
    enabled &&
    !isLegacyBrowser &&
    rawStatus &&
    typeof rawStatus.bytesUsed === 'number' &&
    Number.isFinite(rawStatus.bytesUsed) &&
    rawStatus.bytesUsed >= 0
  ) {
    status.bytesUsed = rawStatus.bytesUsed;
  }

  return {
    enabled,
    clientId,
    ...(driveFileId ? { driveFileId } : {}),
    ...(driveLastModifiedTime ? { driveLastModifiedTime } : {}),
    ...(driveLastVersion ? { driveLastVersion } : {}),
    lastSyncedRev,
    lastSyncedHash,
    lastSyncedAt,
    tombstones,
    status
  };
}

function canonicalProjectContentKey(p: SyncProject): string {
  return JSON.stringify([
    p.id, p.name, p.icon, p.iconStyle, p.color ?? '',
    p.useIconPalette === true, p.isPinned === true, p.createdAt, p.updatedAt
  ]);
}

function canonicalChatKey(c: SyncChat): string {
  return JSON.stringify([c.id, c.projectId, c.title, c.lastUrl ?? '', c.isPinned === true, c.updatedAt]);
}

function canonicalPromptKey(p: SyncPrompt): string {
  return JSON.stringify([p.id, p.title, p.content, p.createdAt, p.updatedAt]);
}

function syncProjectContentEquals(a: SyncProject, b: SyncProject): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.icon === b.icon &&
    a.iconStyle === b.iconStyle &&
    (a.color ?? undefined) === (b.color ?? undefined) &&
    (a.useIconPalette === true) === (b.useIconPalette === true) &&
    (a.isPinned === true) === (b.isPinned === true) &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt
  );
}

function syncChatEquals(a: SyncChat, b: SyncChat): boolean {
  return (
    a.id === b.id &&
    a.projectId === b.projectId &&
    a.title === b.title &&
    (a.lastUrl ?? undefined) === (b.lastUrl ?? undefined) &&
    (a.isPinned === true) === (b.isPinned === true) &&
    a.updatedAt === b.updatedAt
  );
}

function syncPromptEquals(a: SyncPrompt, b: SyncPrompt): boolean {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.content === b.content &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt
  );
}

function projectEquals(a: Project, b: Project): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.icon === b.icon &&
    a.iconStyle === b.iconStyle &&
    (a.color ?? undefined) === (b.color ?? undefined) &&
    (a.useIconPalette === true) === (b.useIconPalette === true) &&
    (a.isPinned === true) === (b.isPinned === true) &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt &&
    a.sortIndex === b.sortIndex &&
    (a.sortUpdatedAt ?? undefined) === (b.sortUpdatedAt ?? undefined) &&
    (a.pinnedSortIndex ?? undefined) === (b.pinnedSortIndex ?? undefined) &&
    (a.pinnedSortUpdatedAt ?? undefined) === (b.pinnedSortUpdatedAt ?? undefined)
  );
}

function chatRefEquals(a: ChatRef, b: ChatRef): boolean {
  return (
    a.conversationId === b.conversationId &&
    a.title === b.title &&
    (a.isPinned === true) === (b.isPinned === true) &&
    (a.projectId ?? null) === (b.projectId ?? null) &&
    a.updatedAt === b.updatedAt &&
    (a.lastUrl ?? undefined) === (b.lastUrl ?? undefined)
  );
}

function promptEquals(a: Prompt, b: Prompt): boolean {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.content === b.content &&
    (a.isPinned === true) === (b.isPinned === true) &&
    (a.pinnedUpdatedAt ?? undefined) === (b.pinnedUpdatedAt ?? undefined) &&
    (a.sortIndex ?? undefined) === (b.sortIndex ?? undefined) &&
    (a.sortUpdatedAt ?? undefined) === (b.sortUpdatedAt ?? undefined) &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt &&
    a.usageCount === b.usageCount &&
    a.lastUsedAt === b.lastUsedAt
  );
}

function storedStateEquals(a: StoredState, b: StoredState): boolean {
  if (
    a.schemaVersion !== b.schemaVersion ||
    a.uiPrefs.projectsCollapsed !== b.uiPrefs.projectsCollapsed ||
    (a.uiPrefs.iconMotionEnabled !== false) !== (b.uiPrefs.iconMotionEnabled !== false) ||
    a.projects.length !== b.projects.length
  ) {
    return false;
  }
  for (let i = 0; i < a.projects.length; i += 1) {
    if (!projectEquals(a.projects[i], b.projects[i])) return false;
  }
  const aKeys = Object.keys(a.chatIndex);
  const bKeys = Object.keys(b.chatIndex);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.hasOwn(b.chatIndex, key)) return false;
    if (!chatRefEquals(a.chatIndex[key], b.chatIndex[key])) return false;
  }
  return true;
}

function promptsDataEquals(a: PromptsData, b: PromptsData): boolean {
  if (a.version !== b.version) return false;
  const aKeys = Object.keys(a.prompts);
  const bKeys = Object.keys(b.prompts);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.hasOwn(b.prompts, key)) return false;
    if (!promptEquals(a.prompts[key], b.prompts[key])) return false;
  }
  return true;
}

// 确定性且可交换的 LWW 胜出选择；字段相等时直接短路，仅在同时间戳冲突时序列化决胜。
function pickWinner<T extends { updatedAt: number }>(
  a: T | undefined,
  b: T | undefined,
  isEqual: (left: T, right: T) => boolean,
  canonicalize: (item: T) => string
): T | undefined {
  if (!a) return b;
  if (!b) return a;
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
  if (isEqual(a, b)) return a;
  return canonicalize(a) >= canonicalize(b) ? a : b;
}

function syncProjectToLocal(p: SyncProject): Project {
  return {
    id: p.id,
    name: p.name,
    icon: p.icon,
    iconStyle: p.iconStyle,
    color: p.color,
    useIconPalette: p.useIconPalette,
    isPinned: p.isPinned === true,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    sortIndex: p.sortIndex,
    ...(p.sortUpdatedAt !== undefined ? { sortUpdatedAt: p.sortUpdatedAt } : {}),
    ...(p.pinnedSortIndex !== undefined ? { pinnedSortIndex: p.pinnedSortIndex } : {}),
    ...(p.pinnedSortUpdatedAt !== undefined ? { pinnedSortUpdatedAt: p.pinnedSortUpdatedAt } : {})
  };
}

// 至少一侧存在显式 sortUpdatedAt 时按 (sortUpdatedAt ?? -1, sortIndex) 独立决胜；
// 两侧均无 sortUpdatedAt（旧格式快照）时沿用按 (updatedAt, sortIndex) 决胜，整体构成严格全序满足交换律与结合律。
function pickSortOrder(
  a: SyncProject,
  b: SyncProject
): { sortIndex: number; sortUpdatedAt?: number } {
  const aHasSortTs = a.sortUpdatedAt !== undefined;
  const bHasSortTs = b.sortUpdatedAt !== undefined;
  if (!aHasSortTs && !bHasSortTs) {
    if (a.updatedAt !== b.updatedAt) {
      return { sortIndex: a.updatedAt > b.updatedAt ? a.sortIndex : b.sortIndex };
    }
    return { sortIndex: Math.max(a.sortIndex, b.sortIndex) };
  }
  const aTs = a.sortUpdatedAt ?? -1;
  const bTs = b.sortUpdatedAt ?? -1;
  if (aTs !== bTs) {
    const winner = aTs > bTs ? a : b;
    return { sortIndex: winner.sortIndex, sortUpdatedAt: winner.sortUpdatedAt };
  }
  if (a.sortIndex === b.sortIndex) {
    return { sortIndex: a.sortIndex, sortUpdatedAt: a.sortUpdatedAt ?? b.sortUpdatedAt };
  }
  const winner = a.sortIndex > b.sortIndex ? a : b;
  return { sortIndex: winner.sortIndex, sortUpdatedAt: winner.sortUpdatedAt };
}

// 置顶排序按 (pinnedSortUpdatedAt ?? 0, hasExplicitPinnedSortIndex, pinnedSortIndex) 严格全序决胜，
// 旧版客户端剥离未知字段写回时不会清空新客户端已有的显式 pinnedSortIndex。
function pickPinnedSortOrder(
  a: SyncProject,
  b: SyncProject
): { pinnedSortIndex?: number; pinnedSortUpdatedAt?: number } {
  const aTs = a.pinnedSortUpdatedAt ?? 0;
  const bTs = b.pinnedSortUpdatedAt ?? 0;
  if (aTs !== bTs) {
    const winner = aTs > bTs ? a : b;
    return {
      pinnedSortIndex: winner.pinnedSortIndex,
      pinnedSortUpdatedAt: winner.pinnedSortUpdatedAt
    };
  }
  if (a.pinnedSortIndex === b.pinnedSortIndex) {
    return {
      pinnedSortIndex: a.pinnedSortIndex,
      pinnedSortUpdatedAt: a.pinnedSortUpdatedAt ?? b.pinnedSortUpdatedAt
    };
  }
  if (a.pinnedSortIndex === undefined) {
    return { pinnedSortIndex: b.pinnedSortIndex, pinnedSortUpdatedAt: b.pinnedSortUpdatedAt };
  }
  if (b.pinnedSortIndex === undefined) {
    return { pinnedSortIndex: a.pinnedSortIndex, pinnedSortUpdatedAt: a.pinnedSortUpdatedAt };
  }
  const winner = a.pinnedSortIndex > b.pinnedSortIndex ? a : b;
  return {
    pinnedSortIndex: winner.pinnedSortIndex,
    pinnedSortUpdatedAt: winner.pinnedSortUpdatedAt
  };
}

// 项目资料按 updatedAt 合并，普通/置顶排序分别按独立排序时间戳合并，避免重排覆盖资料或复活已删除项目。
function mergeSyncProjects(local: SyncProject | undefined, remote: SyncProject | undefined): SyncProject | undefined {
  if (!local) return remote;
  if (!remote) return local;
  const contentWinner = pickWinner(local, remote, syncProjectContentEquals, canonicalProjectContentKey)!;
  const sortOrder = pickSortOrder(local, remote);
  const pinnedSortOrder = pickPinnedSortOrder(local, remote);
  const merged: SyncProject = {
    id: contentWinner.id,
    name: contentWinner.name,
    icon: contentWinner.icon,
    iconStyle: contentWinner.iconStyle,
    createdAt: contentWinner.createdAt,
    updatedAt: contentWinner.updatedAt,
    sortIndex: sortOrder.sortIndex
  };
  if (contentWinner.color !== undefined) merged.color = contentWinner.color;
  if (contentWinner.useIconPalette === true) merged.useIconPalette = true;
  if (contentWinner.isPinned === true) merged.isPinned = true;
  if (sortOrder.sortUpdatedAt !== undefined) merged.sortUpdatedAt = sortOrder.sortUpdatedAt;
  if (pinnedSortOrder.pinnedSortIndex !== undefined) merged.pinnedSortIndex = pinnedSortOrder.pinnedSortIndex;
  if (pinnedSortOrder.pinnedSortUpdatedAt !== undefined) merged.pinnedSortUpdatedAt = pinnedSortOrder.pinnedSortUpdatedAt;
  return merged;
}

export function mergeSyncData(
  localState: StoredState,
  localPrompts: PromptsData,
  localTombstones: SyncTombstones,
  remote: SyncSnapshot,
  now: number,
  tombstonesByteLimit = DRIVE_TOMBSTONES_BYTE_LIMIT
): MergeResult {
  const mergedTombstones = createEmptyTombstones();

  // 1. 合并 Projects
  const localProjectMap = new Map<string, SyncProject>();
  for (const p of localState.projects) localProjectMap.set(p.id, projectToSync(p));
  const remoteProjectMap = new Map<string, SyncProject>();
  for (const p of remote.projects) remoteProjectMap.set(p.id, p);

  const allProjectIds = new Set<string>([
    ...localProjectMap.keys(),
    ...remoteProjectMap.keys(),
    ...Object.keys(localTombstones.projects),
    ...Object.keys(remote.tombstones.projects)
  ]);

  const mergedProjects: Project[] = [];
  const survivingProjectIds = new Set<string>();

  for (const id of allProjectIds) {
    if (!isSafeId(id)) continue;
    const tombstone = Math.max(
      Object.hasOwn(localTombstones.projects, id) ? localTombstones.projects[id] : 0,
      Object.hasOwn(remote.tombstones.projects, id) ? remote.tombstones.projects[id] : 0
    );
    const localProject = localProjectMap.get(id);
    const remoteProject = remoteProjectMap.get(id);
    // 先用合并后的墓碑淘汰已删除记录，防止被淘汰记录的排序字段污染存活记录或导致三方合并次序发散。
    const liveLocal = localProject && tombstone < localProject.updatedAt ? localProject : undefined;
    const liveRemote = remoteProject && tombstone < remoteProject.updatedAt ? remoteProject : undefined;
    const winner = mergeSyncProjects(liveLocal, liveRemote);

    if (tombstone > 0) {
      mergedTombstones.projects[id] = tombstone;
    }

    if (!winner) {
      continue;
    }

    mergedProjects.push(syncProjectToLocal(winner));
    survivingProjectIds.add(id);
  }

  mergedProjects.sort((a, b) =>
    a.sortIndex - b.sortIndex || a.createdAt - b.createdAt || compareAscii(a.id, b.id)
  );

  // 2. 合并 Chats（未归属聊天仅保留在本地，不参与远端删除）
  const remoteChatMap = new Map<string, SyncChat>();
  for (const c of remote.chats) remoteChatMap.set(c.id, c);

  const allChatIds = new Set<string>([
    ...Object.keys(localState.chatIndex),
    ...remoteChatMap.keys(),
    ...Object.keys(localTombstones.chats),
    ...Object.keys(remote.tombstones.chats)
  ]);

  const mergedChatIndex: Record<string, ChatRef> = {};

  for (const id of allChatIds) {
    if (!isSafeId(id)) continue;
    const localChat = Object.hasOwn(localState.chatIndex, id) ? localState.chatIndex[id] : undefined;
    const localAssigned = localChat ? chatToSync(localChat) : null;
    const remoteChat = remoteChatMap.get(id);
    const tombstone = Math.max(
      Object.hasOwn(localTombstones.chats, id) ? localTombstones.chats[id] : 0,
      Object.hasOwn(remote.tombstones.chats, id) ? remote.tombstones.chats[id] : 0
    );

    if (localAssigned && remoteChat) {
      const winner = pickWinner(localAssigned, remoteChat, syncChatEquals, canonicalChatKey)!;
      if (tombstone >= winner.updatedAt) {
        mergedTombstones.chats[id] = tombstone;
        mergedChatIndex[id] = {
          conversationId: id,
          title: winner.title || localChat?.title || '',
          isPinned: winner.isPinned ?? localChat?.isPinned ?? false,
          projectId: null,
          updatedAt: Math.max(winner.updatedAt, tombstone),
          lastUrl: winner.lastUrl ?? localChat?.lastUrl
        };
      } else {
        mergedChatIndex[id] = {
          conversationId: id,
          title: winner.title || localChat?.title || '',
          isPinned: winner.isPinned ?? localChat?.isPinned ?? false,
          projectId: winner.projectId,
          updatedAt: winner.updatedAt,
          lastUrl: winner.lastUrl ?? localChat?.lastUrl
        };
      }
    } else if (!localAssigned && remoteChat) {
      if (tombstone >= remoteChat.updatedAt) {
        mergedTombstones.chats[id] = tombstone;
        if (localChat) mergedChatIndex[id] = localChat;
      } else {
        mergedChatIndex[id] = {
          conversationId: id,
          title: remoteChat.title || localChat?.title || '',
          isPinned: remoteChat.isPinned ?? localChat?.isPinned ?? false,
          projectId: remoteChat.projectId,
          updatedAt: remoteChat.updatedAt,
          lastUrl: remoteChat.lastUrl ?? localChat?.lastUrl
        };
      }
    } else if (localAssigned && !remoteChat) {
      if (tombstone >= localAssigned.updatedAt) {
        mergedTombstones.chats[id] = tombstone;
        mergedChatIndex[id] = {
          ...localChat!,
          projectId: null,
          updatedAt: Math.max(localAssigned.updatedAt, tombstone)
        };
      } else {
        mergedChatIndex[id] = localChat!;
      }
    } else {
      // 双方均未归属（本地未归属聊天保持原样，墓碑按 TTL 保留）
      if (localChat) mergedChatIndex[id] = localChat;
      if (tombstone > 0) mergedTombstones.chats[id] = tombstone;
    }
  }

  // 引用完整性：目标项目已被删除或缺失的聊天回退为未归属，保留其标题与链接。
  for (const chat of Object.values(mergedChatIndex)) {
    if (chat.projectId && !survivingProjectIds.has(chat.projectId)) {
      mergedChatIndex[chat.conversationId] = { ...chat, projectId: null };
    }
  }

  // 3. 合并 Prompts（usageCount 与 lastUsedAt 严格保持本地）
  const localPromptMap = new Map<string, SyncPrompt>();
  for (const p of Object.values(localPrompts.prompts)) localPromptMap.set(p.id, promptToSync(p));
  const remotePromptMap = new Map<string, SyncPrompt>();
  for (const p of remote.prompts) remotePromptMap.set(p.id, p);

  const allPromptIds = new Set<string>([
    ...localPromptMap.keys(),
    ...remotePromptMap.keys(),
    ...Object.keys(localTombstones.prompts),
    ...Object.keys(remote.tombstones.prompts)
  ]);

  const mergedPromptsMap: Record<string, Prompt> = {};

  for (const id of allPromptIds) {
    if (!isSafeId(id)) continue;
    const tombstone = Math.max(
      Object.hasOwn(localTombstones.prompts, id) ? localTombstones.prompts[id] : 0,
      Object.hasOwn(remote.tombstones.prompts, id) ? remote.tombstones.prompts[id] : 0
    );
    const localFull = Object.hasOwn(localPrompts.prompts, id) ? localPrompts.prompts[id] : undefined;
    const localEntry = localPromptMap.get(id);
    const remoteEntry = remotePromptMap.get(id);
    const winner = pickWinner(localEntry, remoteEntry, syncPromptEquals, canonicalPromptKey);

    if (!winner) {
      if (tombstone > 0) mergedTombstones.prompts[id] = tombstone;
      continue;
    }

    if (tombstone >= winner.updatedAt) {
      mergedTombstones.prompts[id] = tombstone;
    } else {
      // 置顶态与排序元数据独立按各自时间戳做 LWW 合并，避免排序/置顶覆盖另一设备的正文编辑或复活已删除条目。
      const pickMeta = <T>(
        aVal: T | undefined,
        aTs: number,
        bVal: T | undefined,
        bTs: number
      ): { value: T | undefined; ts: number } => {
        if (aTs !== bTs) return aTs > bTs ? { value: aVal, ts: aTs } : { value: bVal, ts: bTs };
        if (aVal === bVal) return { value: aVal, ts: aTs };
        return JSON.stringify(aVal ?? null) >= JSON.stringify(bVal ?? null)
          ? { value: aVal, ts: aTs }
          : { value: bVal, ts: bTs };
      };
      const localPinTs = localEntry?.pinnedUpdatedAt ?? (localEntry?.isPinned ? localEntry.updatedAt : 0);
      const remotePinTs = remoteEntry?.pinnedUpdatedAt ?? (remoteEntry?.isPinned ? remoteEntry.updatedAt : 0);
      const mergedPin = pickMeta(localEntry?.isPinned === true, localPinTs, remoteEntry?.isPinned === true, remotePinTs);

      const localSortTs = localEntry?.sortUpdatedAt ?? (typeof localEntry?.sortIndex === 'number' ? localEntry.updatedAt : 0);
      const remoteSortTs = remoteEntry?.sortUpdatedAt ?? (typeof remoteEntry?.sortIndex === 'number' ? remoteEntry.updatedAt : 0);
      const mergedSort = pickMeta(localEntry?.sortIndex, localSortTs, remoteEntry?.sortIndex, remoteSortTs);

      const mergedPrompt: Prompt = {
        id: winner.id,
        title: winner.title,
        content: winner.content,
        createdAt: winner.createdAt,
        updatedAt: winner.updatedAt,
        usageCount: localFull?.usageCount ?? 0,
        lastUsedAt: localFull?.lastUsedAt ?? 0
      };
      if (mergedPin.value === true) mergedPrompt.isPinned = true;
      if (mergedPin.ts > 0) mergedPrompt.pinnedUpdatedAt = mergedPin.ts;
      if (typeof mergedSort.value === 'number' && Number.isFinite(mergedSort.value)) {
        mergedPrompt.sortIndex = mergedSort.value;
      }
      if (mergedSort.ts > 0) mergedPrompt.sortUpdatedAt = mergedSort.ts;
      mergedPromptsMap[id] = mergedPrompt;
    }
  }

  // 对旧版随机 UUID 产生的未修改默认提示词重复项做确定性去重，并写入墓碑以收敛远端与其它设备。
  const seedGroups = new Map<string, Prompt[]>();
  for (const prompt of Object.values(mergedPromptsMap)) {
    const seedId = matchUnmodifiedSeedId(prompt.title, prompt.content);
    if (!seedId) continue;
    const group = seedGroups.get(seedId);
    if (group) {
      group.push(prompt);
    } else {
      seedGroups.set(seedId, [prompt]);
    }
  }

  for (const [seedId, entries] of seedGroups) {
    if (entries.length <= 1) continue;
    entries.sort((a, b) => a.createdAt - b.createdAt || compareAscii(a.id, b.id));
    const survivor = entries.find((entry) => entry.id === seedId) ?? entries[0];
    survivor.usageCount = Math.max(...entries.map((entry) => entry.usageCount));
    survivor.lastUsedAt = Math.max(...entries.map((entry) => entry.lastUsedAt));
    for (const dup of entries) {
      if (dup.id === survivor.id) continue;
      delete mergedPromptsMap[dup.id];
      mergedTombstones.prompts[dup.id] = Math.max(
        now,
        dup.updatedAt,
        mergedTombstones.prompts[dup.id] ?? 0
      );
    }
  }

  const nextState: StoredState = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    projects: mergedProjects,
    chatIndex: mergedChatIndex,
    uiPrefs: {
      projectsCollapsed: localState.uiPrefs.projectsCollapsed,
      iconMotionEnabled: localState.uiPrefs.iconMotionEnabled !== false
    }
  };

  const nextPrompts: PromptsData = {
    prompts: mergedPromptsMap,
    version: 1
  };

  const prunedTombstones = pruneAndBoundTombstones(mergedTombstones, now, tombstonesByteLimit);

  return {
    state: nextState,
    prompts: nextPrompts,
    tombstones: prunedTombstones,
    stateChanged: !storedStateEquals(nextState, localState),
    promptsChanged: !promptsDataEquals(nextPrompts, localPrompts)
  };
}

// 增量复制旧版 Drive 同步快照到当前账号：保留目标已有条目与删除标记，不覆盖原时间戳也不复活已删数据。
export function mergeLegacySnapshotAdditive(
  targetState: StoredState,
  targetPrompts: PromptsData,
  targetTombstones: SyncTombstones,
  legacy: SyncSnapshot,
  now: number,
  tombstonesByteLimit = DRIVE_TOMBSTONES_BYTE_LIMIT
): MergeResult {
  const projects: Project[] = [...targetState.projects];
  const projectIds = new Set(projects.map((p) => p.id));

  for (const legacyProject of legacy.projects) {
    if (!isSafeId(legacyProject.id)) continue;
    if (projectIds.has(legacyProject.id)) continue;
    if (Object.hasOwn(targetTombstones.projects, legacyProject.id) && targetTombstones.projects[legacyProject.id] > 0) {
      continue;
    }
    projects.push(syncProjectToLocal(legacyProject));
    projectIds.add(legacyProject.id);
  }

  projects.sort((a, b) =>
    a.sortIndex - b.sortIndex || a.createdAt - b.createdAt || compareAscii(a.id, b.id)
  );

  const chatIndex: Record<string, ChatRef> = { ...targetState.chatIndex };
  for (const legacyChat of legacy.chats) {
    if (!isSafeId(legacyChat.id) || !projectIds.has(legacyChat.projectId)) continue;
    if (Object.hasOwn(targetTombstones.chats, legacyChat.id) && targetTombstones.chats[legacyChat.id] > 0) {
      continue;
    }
    const existing = Object.hasOwn(chatIndex, legacyChat.id) ? chatIndex[legacyChat.id] : undefined;
    if (existing?.projectId) continue;
    chatIndex[legacyChat.id] = {
      conversationId: legacyChat.id,
      title: existing?.title || legacyChat.title,
      isPinned: existing?.isPinned ?? (legacyChat.isPinned === true),
      projectId: legacyChat.projectId,
      updatedAt: legacyChat.updatedAt,
      lastUrl: existing?.lastUrl ?? legacyChat.lastUrl
    };
  }

  const promptsMap: Record<string, Prompt> = { ...targetPrompts.prompts };
  const existingSeedIds = new Set<string>();
  for (const existingPrompt of Object.values(promptsMap)) {
    const seedId = matchUnmodifiedSeedId(existingPrompt.title, existingPrompt.content);
    if (seedId) existingSeedIds.add(seedId);
  }

  for (const legacyPrompt of legacy.prompts) {
    if (!isSafeId(legacyPrompt.id)) continue;
    if (Object.hasOwn(promptsMap, legacyPrompt.id)) continue;
    if (Object.hasOwn(targetTombstones.prompts, legacyPrompt.id) && targetTombstones.prompts[legacyPrompt.id] > 0) {
      continue;
    }
    const seedId = matchUnmodifiedSeedId(legacyPrompt.title, legacyPrompt.content);
    if (
      seedId &&
      (existingSeedIds.has(seedId) ||
        (Object.hasOwn(targetTombstones.prompts, seedId) && targetTombstones.prompts[seedId] > 0))
    ) {
      continue;
    }
    const migratedPrompt: Prompt = {
      id: legacyPrompt.id,
      title: legacyPrompt.title,
      content: legacyPrompt.content,
      createdAt: legacyPrompt.createdAt,
      updatedAt: legacyPrompt.updatedAt,
      usageCount: 0,
      lastUsedAt: 0
    };
    if (legacyPrompt.isPinned === true) migratedPrompt.isPinned = true;
    if (typeof legacyPrompt.pinnedUpdatedAt === 'number' && Number.isFinite(legacyPrompt.pinnedUpdatedAt)) {
      migratedPrompt.pinnedUpdatedAt = legacyPrompt.pinnedUpdatedAt;
    }
    if (typeof legacyPrompt.sortIndex === 'number' && Number.isFinite(legacyPrompt.sortIndex)) {
      migratedPrompt.sortIndex = legacyPrompt.sortIndex;
    }
    if (typeof legacyPrompt.sortUpdatedAt === 'number' && Number.isFinite(legacyPrompt.sortUpdatedAt)) {
      migratedPrompt.sortUpdatedAt = legacyPrompt.sortUpdatedAt;
    }
    promptsMap[legacyPrompt.id] = migratedPrompt;
    if (seedId) existingSeedIds.add(seedId);
  }

  const nextState: StoredState = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    projects,
    chatIndex,
    uiPrefs: {
      projectsCollapsed: targetState.uiPrefs.projectsCollapsed,
      iconMotionEnabled: targetState.uiPrefs.iconMotionEnabled !== false
    }
  };
  const nextPrompts: PromptsData = {
    prompts: promptsMap,
    version: 1
  };
  const prunedTombstones = pruneAndBoundTombstones(targetTombstones, now, tombstonesByteLimit);

  return {
    state: nextState,
    prompts: nextPrompts,
    tombstones: prunedTombstones,
    stateChanged: !storedStateEquals(nextState, targetState),
    promptsChanged: !promptsDataEquals(nextPrompts, targetPrompts)
  };
}
