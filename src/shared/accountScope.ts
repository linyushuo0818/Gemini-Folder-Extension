import { PROMPTS_KEY } from './prompts';
import { RESPONSE_FOLDS_KEY } from './responseFolding';
import { STORAGE_KEY } from './storage';
import { DRIVE_AUTH_STORAGE_KEY, SYNC_LOCAL_META_KEY } from './sync';
import { storageLocalGet, storageLocalRemove, storageLocalSet } from './webext';

export const DEFAULT_ACCOUNT_ID = 'default';
export const SHARED_ACCOUNT_SCOPE_ID = 'shared';
export const ACCOUNT_ISOLATION_ENABLED_KEY = 'gp_account_isolation_enabled_v1';
export const PROMPTS_SHARED_ACROSS_ACCOUNTS_KEY = 'gp_prompts_shared_across_accounts_v1';
export const ICON_MOTION_ENABLED_KEY = 'gp_feature_icon_motion_enabled';
export const LEGACY_MIGRATION_MARKER_KEY = 'gp_account_migration_v1';
export const RESPONSE_FOLDING_ENABLED_BASE_KEY = 'gp_feature_response_folding_enabled';

export const SCOPED_LEGACY_BASE_KEYS = [
  STORAGE_KEY,
  PROMPTS_KEY,
  SYNC_LOCAL_META_KEY,
  DRIVE_AUTH_STORAGE_KEY,
  RESPONSE_FOLDS_KEY
] as const;

export interface AccountStorageAreaLike {
  get: (keys?: string | string[] | Record<string, unknown> | null) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (keys: string | string[]) => Promise<void>;
}

const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const STRICT_EMAIL_PATTERN = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
const URL_USER_INDEX_PATTERN = /^\/u\/(\d+)(?:\/|$)/i;
const FALLBACK_INDEX_ACCOUNT_PATTERN = /^u_\d+$/;

const ACCOUNT_DOM_SELECTORS = [
  'a[href*="accounts.google.com"][aria-label]',
  'button[aria-label*="@"]',
  'a[aria-label*="@"]',
  '[data-ogsr-up] a[aria-label]',
  '[data-ogsr-up] button[aria-label]',
  'a.gb_B[aria-label]',
  'a.gb_A[aria-label]',
  '[data-email]',
  '[data-identifier*="@"]',
  'meta[name="og:email"]'
];

export function extractEmailFromText(text: string | null | undefined): string | null {
  if (typeof text !== 'string' || !text.includes('@')) return null;
  const match = EMAIL_PATTERN.exec(text);
  if (!match) return null;
  const candidate = match[0].trim().toLowerCase();
  if (candidate.length === 0 || candidate.length > 254 || !STRICT_EMAIL_PATTERN.test(candidate)) {
    return null;
  }
  return candidate;
}

export function normalizeAccountId(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_ACCOUNT_ID;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === DEFAULT_ACCOUNT_ID) return DEFAULT_ACCOUNT_ID;
  if (trimmed === SHARED_ACCOUNT_SCOPE_ID) return SHARED_ACCOUNT_SCOPE_ID;
  if (trimmed.length <= 254 && STRICT_EMAIL_PATTERN.test(trimmed)) {
    return trimmed;
  }
  if (FALLBACK_INDEX_ACCOUNT_PATTERN.test(trimmed)) {
    return trimmed;
  }
  return DEFAULT_ACCOUNT_ID;
}

export function isEmailAccountId(accountId: string): boolean {
  const normalized = normalizeAccountId(accountId);
  return STRICT_EMAIL_PATTERN.test(normalized);
}

export function extractAccountFallbackFromUrl(urlOrPath: string): string {
  if (typeof urlOrPath !== 'string' || !urlOrPath.trim()) return DEFAULT_ACCOUNT_ID;
  let pathname = urlOrPath.trim();
  if (/^https?:\/\//i.test(pathname)) {
    try {
      pathname = new URL(pathname).pathname;
    } catch {
      return DEFAULT_ACCOUNT_ID;
    }
  }
  const match = URL_USER_INDEX_PATTERN.exec(pathname);
  return match ? `u_${match[1]}` : DEFAULT_ACCOUNT_ID;
}

function readEmailFromElement(element: Element): string | null {
  const attrs = ['aria-label', 'title', 'data-email', 'data-identifier', 'content'];
  for (const attr of attrs) {
    const value = element.getAttribute(attr);
    const email = extractEmailFromText(value);
    if (email) return email;
  }
  return null;
}

export function extractEmailFromDom(
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : null,
  win: unknown = typeof window !== 'undefined' ? window : undefined
): string | null {
  if (doc && typeof doc.querySelectorAll === 'function') {
    for (const selector of ACCOUNT_DOM_SELECTORS) {
      let nodes: ArrayLike<Element>;
      try {
        nodes = doc.querySelectorAll(selector);
      } catch {
        continue;
      }
      for (let i = 0; i < nodes.length; i += 1) {
        const email = readEmailFromElement(nodes[i]);
        if (email) return email;
      }
    }
  }

  // Fallback to Google's embedded page metadata (WIZ_global_data.oPEP7c) when available.
  if (win && typeof win === 'object') {
    const wizData = (win as { WIZ_global_data?: Record<string, unknown> }).WIZ_global_data;
    if (wizData && typeof wizData === 'object') {
      const wizEmail = extractEmailFromText(typeof wizData.oPEP7c === 'string' ? wizData.oPEP7c : null);
      if (wizEmail) return wizEmail;
    }
  }

  return null;
}

export function getActiveGeminiAccountId(
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : null,
  url: string = typeof window !== 'undefined' ? window.location.href : '',
  win: unknown = typeof window !== 'undefined' ? window : undefined
): string {
  const email = extractEmailFromDom(doc, win);
  if (email) return normalizeAccountId(email);
  return extractAccountFallbackFromUrl(url);
}

export interface WaitForAccountOptions {
  pollIntervalMs?: number;
  doc?: Document | null;
  url?: string;
  win?: unknown;
}

export function waitForActiveGeminiAccountId(
  timeoutMs = 2000,
  options: WaitForAccountOptions = {}
): Promise<string> {
  const doc = options.doc !== undefined ? options.doc : (typeof document !== 'undefined' ? document : null);
  const url = options.url !== undefined ? options.url : (typeof window !== 'undefined' ? window.location.href : '');
  const win = options.win !== undefined ? options.win : (typeof window !== 'undefined' ? window : undefined);
  const pollIntervalMs = Math.max(25, options.pollIntervalMs ?? 100);

  const immediateEmail = extractEmailFromDom(doc, win);
  if (immediateEmail) {
    return Promise.resolve(normalizeAccountId(immediateEmail));
  }

  const safeTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 0;
  if (safeTimeoutMs === 0) {
    return Promise.resolve(getActiveGeminiAccountId(doc, url, win));
  }

  return new Promise<string>((resolve) => {
    let settled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
    let observer: MutationObserver | null = null;

    const finish = (accountId: string) => {
      if (settled) return;
      settled = true;
      if (pollTimer !== null) clearInterval(pollTimer);
      if (timeoutTimer !== null) clearTimeout(timeoutTimer);
      observer?.disconnect();
      resolve(accountId);
    };

    const check = () => {
      const email = extractEmailFromDom(doc, win);
      if (email) {
        finish(normalizeAccountId(email));
      }
    };

    if (typeof MutationObserver !== 'undefined' && doc) {
      const observeTarget = doc.body ?? doc.documentElement;
      if (observeTarget) {
        try {
          observer = new MutationObserver(check);
          observer.observe(observeTarget, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['aria-label', 'title', 'data-email', 'data-identifier']
          });
        } catch {
          observer = null;
        }
      }
    }

    pollTimer = setInterval(check, pollIntervalMs);
    timeoutTimer = setTimeout(() => {
      finish(getActiveGeminiAccountId(doc, url, win));
    }, safeTimeoutMs);
  });
}

export function scopedStorageKey(baseKey: string, accountId: string): string {
  return `${baseKey}::${normalizeAccountId(accountId)}`;
}

function getDefaultStorageArea(): AccountStorageAreaLike {
  return {
    get: storageLocalGet,
    set: storageLocalSet,
    remove: storageLocalRemove
  };
}

export async function getAccountIsolationEnabled(
  storage?: Pick<AccountStorageAreaLike, 'get'>
): Promise<boolean> {
  const area = storage ?? getDefaultStorageArea();
  try {
    const stored = await area.get(ACCOUNT_ISOLATION_ENABLED_KEY);
    return stored[ACCOUNT_ISOLATION_ENABLED_KEY] !== false;
  } catch {
    return true;
  }
}

export async function setAccountIsolationEnabled(
  enabled: boolean,
  storage?: Pick<AccountStorageAreaLike, 'set'>
): Promise<void> {
  const area = storage ?? getDefaultStorageArea();
  await area.set({ [ACCOUNT_ISOLATION_ENABLED_KEY]: Boolean(enabled) });
}

export async function getPromptsSharedAcrossAccounts(
  storage?: Pick<AccountStorageAreaLike, 'get'>
): Promise<boolean> {
  const area = storage ?? getDefaultStorageArea();
  try {
    const stored = await area.get(PROMPTS_SHARED_ACROSS_ACCOUNTS_KEY);
    return stored[PROMPTS_SHARED_ACROSS_ACCOUNTS_KEY] === true;
  } catch {
    return false;
  }
}

export async function setPromptsSharedAcrossAccounts(
  shared: boolean,
  storage?: Pick<AccountStorageAreaLike, 'set'>
): Promise<void> {
  const area = storage ?? getDefaultStorageArea();
  await area.set({ [PROMPTS_SHARED_ACROSS_ACCOUNTS_KEY]: Boolean(shared) });
}

export function resolveEffectiveAccountScope(
  detectedAccountId: string | undefined,
  isolationEnabled: boolean
): string {
  if (!isolationEnabled) return SHARED_ACCOUNT_SCOPE_ID;
  return normalizeAccountId(detectedAccountId ?? DEFAULT_ACCOUNT_ID);
}

export function resolveEffectivePromptsScope(
  detectedAccountId: string | undefined,
  isolationEnabled: boolean,
  promptsShared: boolean
): string {
  if (!isolationEnabled || promptsShared) return SHARED_ACCOUNT_SCOPE_ID;
  return normalizeAccountId(detectedAccountId ?? DEFAULT_ACCOUNT_ID);
}

export async function getEffectiveScopeId(
  detectedAccountId?: string,
  storage?: Pick<AccountStorageAreaLike, 'get'>
): Promise<string> {
  const isolationEnabled = await getAccountIsolationEnabled(storage);
  const resolvedAccountId = detectedAccountId ?? getActiveGeminiAccountId();
  return resolveEffectiveAccountScope(resolvedAccountId, isolationEnabled);
}

export function isFallbackAccountId(accountId: string): boolean {
  const normalized = normalizeAccountId(accountId);
  return normalized === DEFAULT_ACCOUNT_ID || FALLBACK_INDEX_ACCOUNT_PATTERN.test(normalized);
}

function hasNonEmptyProjects(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const projects = (raw as { projects?: unknown }).projects;
  return Array.isArray(projects) && projects.length > 0;
}

function hasNonEmptyPrompts(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const prompts = (raw as { prompts?: unknown }).prompts;
  return Boolean(prompts && typeof prompts === 'object' && Object.keys(prompts as Record<string, unknown>).length > 0);
}

export async function hasScopeProjectsData(
  scopeId: string,
  storage?: Pick<AccountStorageAreaLike, 'get'>
): Promise<boolean> {
  const area = storage ?? getDefaultStorageArea();
  const key = scopedStorageKey(STORAGE_KEY, scopeId);
  const stored = await area.get(key);
  return hasNonEmptyProjects(stored[key]);
}

export async function copyScopeDataIfEmpty(
  fromScopeId: string,
  toScopeId: string,
  options: { includeProjects?: boolean; includePrompts?: boolean } = { includeProjects: true, includePrompts: true },
  storage?: Pick<AccountStorageAreaLike, 'get' | 'set'>
): Promise<boolean> {
  const fromId = normalizeAccountId(fromScopeId);
  const toId = normalizeAccountId(toScopeId);
  if (fromId === toId) return false;
  const area = storage ?? getDefaultStorageArea();
  const keysToRead: string[] = [];
  if (options.includeProjects) {
    keysToRead.push(scopedStorageKey(STORAGE_KEY, fromId), scopedStorageKey(STORAGE_KEY, toId));
  }
  if (options.includePrompts) {
    keysToRead.push(scopedStorageKey(PROMPTS_KEY, fromId), scopedStorageKey(PROMPTS_KEY, toId));
  }
  if (keysToRead.length === 0) return false;

  const stored = await area.get(keysToRead);
  const patch: Record<string, unknown> = {};
  if (options.includeProjects) {
    const fromKey = scopedStorageKey(STORAGE_KEY, fromId);
    const toKey = scopedStorageKey(STORAGE_KEY, toId);
    if (hasNonEmptyProjects(stored[fromKey]) && !hasNonEmptyProjects(stored[toKey])) {
      patch[toKey] = stored[fromKey];
    }
  }
  if (options.includePrompts) {
    const fromKey = scopedStorageKey(PROMPTS_KEY, fromId);
    const toKey = scopedStorageKey(PROMPTS_KEY, toId);
    if (hasNonEmptyPrompts(stored[fromKey]) && !hasNonEmptyPrompts(stored[toKey])) {
      patch[toKey] = stored[fromKey];
    }
  }
  if (Object.keys(patch).length === 0) return false;
  await area.set(patch);
  return true;
}

// Promotes data accidentally written to a temporary fallback (u_0/default) during slow DOM load
// into the real email account once detected, if the email namespace has no projects yet.
export async function promoteFallbackAccountIfNeeded(
  fromFallbackId: string,
  toEmailId: string,
  storage?: AccountStorageAreaLike
): Promise<boolean> {
  const fromId = normalizeAccountId(fromFallbackId);
  const toId = normalizeAccountId(toEmailId);
  if (!isFallbackAccountId(fromId) || !isEmailAccountId(toId)) return false;
  const area = storage ?? getDefaultStorageArea();
  const keysToRead: string[] = [];
  for (const baseKey of SCOPED_LEGACY_BASE_KEYS) {
    keysToRead.push(scopedStorageKey(baseKey, fromId), scopedStorageKey(baseKey, toId));
  }
  const stored = await area.get(keysToRead);
  const fromProjectsKey = scopedStorageKey(STORAGE_KEY, fromId);
  const toProjectsKey = scopedStorageKey(STORAGE_KEY, toId);
  if (!hasNonEmptyProjects(stored[fromProjectsKey]) || hasNonEmptyProjects(stored[toProjectsKey])) {
    return false;
  }

  const patch: Record<string, unknown> = {};
  const keysToRemove: string[] = [];
  for (const baseKey of SCOPED_LEGACY_BASE_KEYS) {
    const srcKey = scopedStorageKey(baseKey, fromId);
    const dstKey = scopedStorageKey(baseKey, toId);
    if (stored[srcKey] === undefined) continue;
    if (stored[dstKey] === undefined) {
      patch[dstKey] = stored[srcKey];
    }
    keysToRemove.push(srcKey);
  }
  if (Object.keys(patch).length === 0) return false;
  await area.set(patch);
  await area.remove(keysToRemove);
  return true;
}

// One-time migration: moves unscoped legacy keys into the first detected account namespace
// and removes the legacy keys so secondary accounts start clean.
export async function migrateLegacyStorageIfNeeded(
  accountId: string,
  storage?: AccountStorageAreaLike
): Promise<boolean> {
  const area = storage ?? getDefaultStorageArea();
  const normalizedId = normalizeAccountId(accountId);
  if (normalizedId === SHARED_ACCOUNT_SCOPE_ID) {
    return false;
  }
  const isolationEnabled = await getAccountIsolationEnabled(area);
  if (!isolationEnabled) {
    return false;
  }
  const keysToRead: string[] = [LEGACY_MIGRATION_MARKER_KEY];
  for (const baseKey of SCOPED_LEGACY_BASE_KEYS) {
    keysToRead.push(baseKey, scopedStorageKey(baseKey, normalizedId));
  }

  const stored = await area.get(keysToRead);
  if (stored[LEGACY_MIGRATION_MARKER_KEY]) {
    return false;
  }

  const legacyKeysPresent: string[] = [];
  const patch: Record<string, unknown> = {};
  for (const baseKey of SCOPED_LEGACY_BASE_KEYS) {
    if (stored[baseKey] === undefined) continue;
    legacyKeysPresent.push(baseKey);
    const scopedKey = scopedStorageKey(baseKey, normalizedId);
    if (stored[scopedKey] === undefined) {
      patch[scopedKey] = stored[baseKey];
    }
  }

  if (legacyKeysPresent.length === 0) {
    return false;
  }

  patch[LEGACY_MIGRATION_MARKER_KEY] = {
    migratedTo: normalizedId,
    migratedAt: Date.now()
  };

  await area.set(patch);
  await area.remove(legacyKeysPresent);
  return true;
}
