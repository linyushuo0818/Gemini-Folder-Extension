import { PROMPTS_KEY } from './prompts';
import { RESPONSE_FOLDS_KEY } from './responseFolding';
import { STORAGE_KEY } from './storage';
import {
  DRIVE_ACCOUNT_SYNC_FILENAME,
  DRIVE_AUTH_STORAGE_KEY,
  SYNC_LOCAL_META_KEY
} from './sync';

export const SCOPE_KEY_SALT_STORAGE_KEY = 'gp_account_scope_salt_v1';
export const LEGACY_MIGRATION_STATE_KEY = 'gp_legacy_migration_v1';
export const EXPANDED_PROJECTS_SESSION_KEY = 'gp_expanded_projects_v1';

export type PageIdentity =
  | { status: 'resolving' }
  | { status: 'unavailable' }
  | { status: 'resolved'; email: string };

export interface ScopeKeySet {
  scopeId: string;
  projectsKey: string;
  promptsKey: string;
  syncMetaKey: string;
  driveAuthKey: string;
  responseFoldsKey: string;
  driveFileName: string;
}

export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().toLowerCase();
  return email.length <= 254 && /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)
    ? email
    : null;
}

export function extractEmailFromText(text: string | null | undefined): string | null {
  if (!text) return null;
  for (const [candidate] of text.matchAll(/(?<![a-z0-9._%+@-])[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}(?![a-z0-9_+%@-])/gi)) {
    const email = normalizeEmail(candidate);
    if (email) return email;
  }
  return null;
}

// URL 中的槽位序号仅用于感知切号与过滤旧聊天列表，不能直接当作账号标识。
export function extractUrlUserIndex(urlOrPath: string): string | null {
  try {
    const path = urlOrPath.startsWith('/')
      ? urlOrPath.split(/[?#]/, 1)[0]
      : new URL(urlOrPath).pathname;
    return /^\/u\/(\d+)(?:\/|$)/.exec(path)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function getGeminiAccountRouteIndex(urlOrPath: string): string {
  // Gemini 无前缀路由与 /u/0 对应同一个默认槽位。
  return extractUrlUserIndex(urlOrPath) ?? '0';
}

export function isValidAccountScopeId(raw: unknown): raw is string {
  return typeof raw === 'string' && /^acct_[0-9a-f]{32}$/.test(raw);
}

export function getScopeKeySet(scopeId: string): ScopeKeySet {
  if (!isValidAccountScopeId(scopeId)) {
    throw new Error('Invalid account scope ID.');
  }
  const suffix = `::${scopeId}`;
  return {
    scopeId,
    projectsKey: STORAGE_KEY + suffix,
    promptsKey: PROMPTS_KEY + suffix,
    syncMetaKey: SYNC_LOCAL_META_KEY + suffix,
    driveAuthKey: DRIVE_AUTH_STORAGE_KEY + suffix,
    responseFoldsKey: RESPONSE_FOLDS_KEY + suffix,
    // 每个 Google 账号拥有独立的 Drive appDataFolder 且启用 fail-closed 账号校验，
    // 使用固定的账号隔离文件名以保证同一账号跨设备/跨浏览器同步。
    driveFileName: DRIVE_ACCOUNT_SYNC_FILENAME
  };
}

// 使用设备本地随机密钥派生作用域键，避免在本地存储键名中暴露明文邮箱。
export async function deriveAccountScopeId(email: string, saltHex: string): Promise<string> {
  const normalized = normalizeEmail(email);
  if (!normalized) throw new Error('Invalid account email.');
  if (typeof saltHex !== 'string' || !/^(?:[0-9a-f]{2}){16,}$/i.test(saltHex)) {
    throw new Error('Invalid account scope salt.');
  }
  const salt = new Uint8Array(saltHex.length / 2);
  for (let index = 0; index < salt.length; index++) {
    salt[index] = Number.parseInt(saltHex.slice(index * 2, index * 2 + 2), 16);
  }
  const { subtle } = globalThis.crypto;
  const key = await subtle.importKey('raw', salt, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const digest = await subtle.sign('HMAC', key, new TextEncoder().encode(normalized));
  const hex = Array.from(new Uint8Array(digest, 0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `acct_${hex}`;
}

const ACCOUNT_ANCHOR_SELECTORS = [
  'a[href*="accounts.google.com/SignOutOptions"][aria-label]',
  '#gb a[href*="accounts.google.com"][aria-label]',
  '[data-ogsr-up] a[href*="accounts.google.com"][aria-label]',
  '[data-test-id="side-nav"] a[href*="accounts.google.com"][aria-label]'
];

const EXCLUDED_ACCOUNT_ANCESTORS =
  '#gemini-projects-host, #gemini-projects-overlay, #gp-prompt-picker-root, [data-test-id="conversation"], [data-message-author-role]';

export function extractGeminiAccountEmailFromDom(doc: Document | null | undefined = globalThis.document): string | null {
  if (!doc) return null;
  for (const selector of ACCOUNT_ANCHOR_SELECTORS) {
    for (const anchor of doc.querySelectorAll(selector)) {
      if (anchor.closest(EXCLUDED_ACCOUNT_ANCESTORS)) continue;
      const href = anchor.getAttribute('href');
      if (!href) continue;
      try {
        if (new URL(href, 'https://gemini.google.com').hostname !== 'accounts.google.com') continue;
      } catch {
        continue;
      }
      const email =
        extractEmailFromText(anchor.getAttribute('aria-label')) ??
        extractEmailFromText(anchor.getAttribute('title'));
      if (email) return email;
    }
  }
  return null;
}

export interface WaitForAccountEmailOptions {
  doc?: Document | null;
  pollIntervalMs?: number;
  ignoredEmail?: string | null;
  signal?: AbortSignal;
}

export function waitForGeminiAccountEmail(
  timeoutMs = 2000,
  { doc = globalThis.document, pollIntervalMs = 100, ignoredEmail = null, signal }: WaitForAccountEmailOptions = {}
): Promise<string | null> {
  if (signal?.aborted) return Promise.resolve(null);

  function readCurrentEmail(): string | null {
    const email = extractGeminiAccountEmailFromDom(doc);
    return email && email !== ignoredEmail ? email : null;
  }

  const email = readCurrentEmail();
  if (email || !doc || timeoutMs <= 0) return Promise.resolve(email);

  return new Promise((resolve) => {
    let settled = false;
    const Observer = doc.defaultView?.MutationObserver ?? globalThis.MutationObserver;
    const observer = Observer ? new Observer(check) : null;
    const target = doc.body ?? doc.documentElement;
    if (target) {
      observer?.observe(target, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-label', 'title', 'href']
      });
    }
    const interval = setInterval(check, Math.max(25, pollIntervalMs));
    const timeout = setTimeout(() => finish(readCurrentEmail()), timeoutMs);
    const onAbort = () => finish(null);
    signal?.addEventListener('abort', onAbort, { once: true });

    function check() {
      const detected = readCurrentEmail();
      if (detected) finish(detected);
    }

    function finish(detected: string | null) {
      if (settled) return;
      settled = true;
      observer?.disconnect();
      clearInterval(interval);
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
      resolve(detected);
    }
  });
}
