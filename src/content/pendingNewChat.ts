import { isSafeId } from '../shared/storage';

export interface PendingNewChatTarget {
  projectId: string;
  scopeKey: string;
  contextVersion: number;
  baselineConversationIds: ReadonlySet<string>;
}

export interface PendingNewChatStorageRecord {
  projectId: string;
  userSlot: string | null;
  expiresAt: number;
}

export interface PendingNewChatStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const PENDING_NEW_CHAT_STORAGE_KEY = 'gp_pending_new_chat_v1';
export const PENDING_NEW_CHAT_TTL_MS = 30_000;

export type PendingNewChatDecision =
  | { kind: 'keep' }
  | { kind: 'disarm' }
  | { kind: 'assign'; projectId: string; conversationId: string };

const USER_SLOT_PATTERN = /^\/u\/(\d+)(?:\/|$)/;
const STRICT_USER_SLOT_VALUE_PATTERN = /^\/u\/\d+$/;

function getDefaultSessionStorage(): PendingNewChatStorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage ?? null : null;
  } catch {
    return null;
  }
}

export function extractAppConversationId(href: string, origin = 'https://gemini.google.com'): string | null {
  try {
    const trimmed = href.trim();
    if (!trimmed || trimmed.startsWith('#')) return null;
    const url = new URL(trimmed, origin);
    if (url.origin !== origin || url.username || url.password) return null;
    return /^\/(?:u\/\d+\/)?app\/([a-z0-9_-]+)\/?$/i.exec(url.pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function extractUserSlot(href: string, origin = 'https://gemini.google.com'): string | null {
  try {
    const trimmed = href.trim();
    if (!trimmed || trimmed.startsWith('#')) return null;
    const url = new URL(trimmed, origin);
    if (url.origin !== origin || url.username || url.password) return null;
    const slot = USER_SLOT_PATTERN.exec(url.pathname)?.[1];
    return slot ? `/u/${slot}` : null;
  } catch {
    return null;
  }
}

export function isBlankNewChatUrl(href: string, origin = 'https://gemini.google.com'): boolean {
  try {
    const trimmed = href.trim();
    if (!trimmed || trimmed.startsWith('#')) return false;
    const url = new URL(trimmed, origin);
    if (url.origin !== origin || url.username || url.password) return false;
    return /^\/(?:u\/\d+\/)?app\/?$/.test(url.pathname) &&
      url.hash.length <= 1 &&
      !['conversationId', 'conversation_id', 'id', 'cid'].some((key) => url.searchParams.getAll(key).some(Boolean));
  } catch {
    return false;
  }
}

export function clearPendingNewChatStorage(storage?: PendingNewChatStorageLike | null): void {
  const targetStorage = storage !== undefined ? storage : getDefaultSessionStorage();
  if (!targetStorage) return;
  try {
    targetStorage.removeItem(PENDING_NEW_CHAT_STORAGE_KEY);
  } catch {
    // 隐私模式或禁用 storage 时静默降级。
  }
}

export function savePendingNewChatStorage(input: {
  projectId: string;
  userSlot: string | null;
  now?: number;
  ttlMs?: number;
  storage?: PendingNewChatStorageLike | null;
}): boolean {
  if (!isSafeId(input.projectId)) return false;
  if (input.userSlot !== null && !STRICT_USER_SLOT_VALUE_PATTERN.test(input.userSlot)) return false;
  const targetStorage = input.storage !== undefined ? input.storage : getDefaultSessionStorage();
  if (!targetStorage) return false;

  const now = input.now ?? Date.now();
  if (!Number.isFinite(now)) return false;
  const requestedTtl = input.ttlMs ?? PENDING_NEW_CHAT_TTL_MS;
  if (!Number.isFinite(requestedTtl) || requestedTtl <= 0 || requestedTtl > PENDING_NEW_CHAT_TTL_MS) {
    return false;
  }

  const record: PendingNewChatStorageRecord = {
    projectId: input.projectId,
    userSlot: input.userSlot,
    expiresAt: now + requestedTtl
  };
  try {
    targetStorage.setItem(PENDING_NEW_CHAT_STORAGE_KEY, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

export function consumePendingNewChatStorage(input: {
  expectedUserSlot: string | null;
  now?: number;
  storage?: PendingNewChatStorageLike | null;
}): PendingNewChatStorageRecord | null {
  const targetStorage = input.storage !== undefined ? input.storage : getDefaultSessionStorage();
  if (!targetStorage) return null;

  let raw: string | null = null;
  try {
    raw = targetStorage.getItem(PENDING_NEW_CHAT_STORAGE_KEY);
  } catch {
    return null;
  } finally {
    try {
      targetStorage.removeItem(PENDING_NEW_CHAT_STORAGE_KEY);
    } catch {
      // 忽略清理异常。
    }
  }

  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

  const candidate = parsed as Partial<PendingNewChatStorageRecord>;
  if (!isSafeId(candidate.projectId)) return null;
  if (
    candidate.userSlot !== null &&
    (typeof candidate.userSlot !== 'string' || !STRICT_USER_SLOT_VALUE_PATTERN.test(candidate.userSlot))
  ) {
    return null;
  }
  if (candidate.userSlot !== input.expectedUserSlot) return null;

  const now = input.now ?? Date.now();
  if (
    !Number.isFinite(now) ||
    typeof candidate.expiresAt !== 'number' ||
    !Number.isFinite(candidate.expiresAt) ||
    !(now < candidate.expiresAt && candidate.expiresAt <= now + PENDING_NEW_CHAT_TTL_MS)
  ) {
    return null;
  }

  return {
    projectId: candidate.projectId,
    userSlot: candidate.userSlot,
    expiresAt: candidate.expiresAt
  };
}

export function evaluatePendingNewChatTransition(input: {
  target: PendingNewChatTarget | null;
  previousWasBlankNewChat: boolean;
  nextIsBlankNewChat: boolean;
  nextConversationId: string | null;
  currentScopeKey: string | null;
  currentContextVersion: number;
  projectExists: boolean;
  knownConversationIds: ReadonlySet<string>;
  triggeredByHistoryClick: boolean;
  triggeredByPopstate: boolean;
}): PendingNewChatDecision {
  const { target, nextConversationId } = input;
  if (!target) return { kind: 'keep' };
  if (
    input.triggeredByPopstate ||
    target.contextVersion !== input.currentContextVersion ||
    target.scopeKey !== input.currentScopeKey ||
    !input.projectExists
  ) return { kind: 'disarm' };
  if (input.nextIsBlankNewChat) return { kind: 'keep' };
  if (nextConversationId === null) return { kind: 'disarm' };
  if (
    input.previousWasBlankNewChat &&
    !input.triggeredByHistoryClick &&
    !target.baselineConversationIds.has(nextConversationId) &&
    !input.knownConversationIds.has(nextConversationId)
  ) return { kind: 'assign', projectId: target.projectId, conversationId: nextConversationId };
  return { kind: 'disarm' };
}
