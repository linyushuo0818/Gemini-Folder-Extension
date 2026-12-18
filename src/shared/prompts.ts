import { isRecord, isSafeId } from './storage';

export interface Prompt {
  id: string;
  title: string;
  content: string;
  category?: string;
  tags?: string[];
  isFavorite?: boolean;
  shortcut?: string;
  createdAt: number;
  updatedAt: number;
  usageCount: number;
  lastUsedAt: number;
}

export interface PromptDraftInput {
  id?: string;
  title: string;
  content: string;
  category?: string;
  tags?: string[];
  isFavorite?: boolean;
  shortcut?: string;
}

export type PromptSortMode = 'recent' | 'most-used' | 'favorites' | 'az' | 'newest';

export interface PromptsData {
  prompts: Record<string, Prompt>;
  version: number;
}

export const PROMPTS_KEY = 'gp_prompts_store';
// 使用基线时间戳 1，避免本地离线生成的默认提示词覆盖其他设备的修改或复活已删除条目。
export const SEED_PROMPT_TIMESTAMP = 1;

const SEED_PROMPTS: Array<{
  id: string;
  title: string;
  content: string;
  category: string;
  tags: string[];
  shortcut: string;
}> = [
  {
    id: 'seed-summarize',
    title: 'Summarize',
    content: 'Please summarize the following text into bullet points, capturing the key insights and main arguments:',
    category: 'Writing',
    tags: ['summary', 'bullets'],
    shortcut: 'sum'
  },
  {
    id: 'seed-code-review',
    title: 'Code Review',
    content: 'Review the following code for bugs, performance issues, and best practices. Suggest improvements with code examples:',
    category: 'Coding',
    tags: ['review', 'refactor'],
    shortcut: 'review'
  },
  {
    id: 'seed-bug-fix',
    title: 'Bug Fix',
    content: 'I am encountering a bug. Here is the error message: "{{error}}". Here is the relevant code snippet: "{{code}}". Please analyze the root cause and provide a fix.',
    category: 'Coding',
    tags: ['debug', 'fix'],
    shortcut: 'bug'
  },
  {
    id: 'seed-email-polish',
    title: 'Email Polish',
    content: 'Rewrite the following email to be more professional and concise, while maintaining a friendly tone:',
    category: 'Writing',
    tags: ['email', 'tone'],
    shortcut: 'email'
  }
];

export function sanitizePromptCategory(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, 32);
  return cleaned || undefined;
}

export function sanitizePromptTags(raw: unknown): string[] | undefined {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[,\n]+/)
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const tag = item
      .trim()
      .toLowerCase()
      .replace(/^#+/, '')
      .replace(/\s+/g, '-')
      .replace(/[^a-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af_-]/g, '')
      .slice(0, 24);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= 8) break;
  }
  return out.length > 0 ? out : undefined;
}

export function sanitizePromptShortcut(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^\/+/, '')
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 24);
  return cleaned || undefined;
}

export function extractPromptVariables(content: string): string[] {
  const vars: string[] = [];
  const seen = new Set<string>();
  const regex = /\{\{\s*([^{}\n]+?)\s*\}\}/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    const name = match[1].trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    vars.push(name);
  }
  return vars;
}

export function fillPromptVariables(content: string, values: Record<string, string>): string {
  return content.replace(/\{\{\s*([^{}\n]+?)\s*\}\}/g, (full, rawName: string) => {
    const name = rawName.trim();
    const val = values[name];
    return typeof val === 'string' && val.length > 0 ? val : full;
  });
}

export function sortPrompts(prompts: readonly Prompt[], mode: PromptSortMode = 'recent'): Prompt[] {
  const copy = [...prompts];
  copy.sort((a, b) => {
    if (mode === 'favorites') {
      const favDiff = Number(Boolean(b.isFavorite)) - Number(Boolean(a.isFavorite));
      if (favDiff !== 0) return favDiff;
      if (b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt - a.lastUsedAt;
      return b.updatedAt - a.updatedAt;
    }
    if (mode === 'most-used') {
      if (b.usageCount !== a.usageCount) return b.usageCount - a.usageCount;
      if (b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt - a.lastUsedAt;
      return a.title.localeCompare(b.title);
    }
    if (mode === 'az') {
      return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
    }
    if (mode === 'newest') {
      if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
      return b.updatedAt - a.updatedAt;
    }
    // 'recent' (default): favorites first if equal usage, otherwise most recently used then updated
    if (b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt - a.lastUsedAt;
    const favDiff = Number(Boolean(b.isFavorite)) - Number(Boolean(a.isFavorite));
    if (favDiff !== 0) return favDiff;
    return b.updatedAt - a.updatedAt;
  });
  return copy;
}

export function filterPrompts(
  prompts: readonly Prompt[],
  opts: {
    query?: string;
    category?: string;
    favoritesOnly?: boolean;
    tag?: string;
  }
): Prompt[] {
  const q = (opts.query || '').trim().toLowerCase();
  const cat = (opts.category || '').trim().toLowerCase();
  const tagFilter = (opts.tag || '').trim().toLowerCase();
  return prompts.filter((p) => {
    if (opts.favoritesOnly && !p.isFavorite) return false;
    if (cat && cat !== 'all') {
      const pCat = (p.category || 'uncategorized').toLowerCase();
      if (pCat !== cat) return false;
    }
    if (tagFilter) {
      if (!p.tags?.some((t) => t.toLowerCase() === tagFilter)) return false;
    }
    if (!q) return true;
    const cleanQ = q.startsWith('/') ? q.slice(1) : q;
    return (
      p.title.toLowerCase().includes(q) ||
      p.content.toLowerCase().includes(q) ||
      (p.category?.toLowerCase().includes(q) ?? false) ||
      (p.shortcut?.toLowerCase().includes(cleanQ) ?? false) ||
      (p.tags?.some((t) => t.toLowerCase().includes(cleanQ)) ?? false)
    );
  });
}

export function exportPromptsToJson(prompts: readonly Prompt[]): string {
  const payload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    prompts: prompts.map((p) => ({
      title: p.title,
      content: p.content,
      ...(p.category ? { category: p.category } : {}),
      ...(p.tags?.length ? { tags: p.tags } : {}),
      ...(p.isFavorite ? { isFavorite: true } : {}),
      ...(p.shortcut ? { shortcut: p.shortcut } : {})
    }))
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function parseImportedPromptsJson(jsonText: string): PromptDraftInput[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid JSON file.');
  }
  const rawList: unknown[] = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray((parsed as { prompts?: unknown }).prompts)
      ? (parsed as { prompts: unknown[] }).prompts
      : isRecord(parsed) && isRecord((parsed as { prompts?: unknown }).prompts)
        ? Object.values((parsed as { prompts: Record<string, unknown> }).prompts)
        : [];

  const result: PromptDraftInput[] = [];
  for (const item of rawList) {
    if (!isRecord(item)) continue;
    const rec = item as Record<string, unknown>;
    const title = typeof rec.title === 'string' ? rec.title.trim() : '';
    const content = typeof rec.content === 'string' ? rec.content.trim() : '';
    if (!title || !content) continue;
    result.push({
      title,
      content,
      category: sanitizePromptCategory(rec.category),
      tags: sanitizePromptTags(rec.tags),
      isFavorite: rec.isFavorite === true ? true : undefined,
      shortcut: sanitizePromptShortcut(rec.shortcut)
    });
  }
  return result;
}

export function matchUnmodifiedSeedId(title: string, content: string): string | null {
  for (const seed of SEED_PROMPTS) {
    if (title === seed.title && content === seed.content) return seed.id;
  }
  return null;
}

export function createSeedData(): PromptsData {
  const prompts: Record<string, Prompt> = {};
  for (const seed of SEED_PROMPTS) {
    prompts[seed.id] = {
      id: seed.id,
      title: seed.title,
      content: seed.content,
      category: seed.category,
      tags: [...seed.tags],
      shortcut: seed.shortcut,
      createdAt: SEED_PROMPT_TIMESTAMP,
      updatedAt: SEED_PROMPT_TIMESTAMP,
      usageCount: 0,
      lastUsedAt: 0
    };
  }
  return { prompts, version: 1 };
}

export function sanitizePrompt(
  raw: unknown,
  fallbackId?: string,
  strict = false
): Prompt | null {
  if (!isRecord(raw)) return null;
  const entry = raw as Record<string, unknown>;
  const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : (fallbackId ?? '');
  const title = typeof entry.title === 'string' ? entry.title : '';
  const content = typeof entry.content === 'string' ? entry.content : '';
  if (!isSafeId(id) || (strict && (!title.trim() || !content.trim()))) return null;

  const now = Date.now();
  const category = sanitizePromptCategory(entry.category);
  const tags = sanitizePromptTags(entry.tags);
  const shortcut = sanitizePromptShortcut(entry.shortcut);
  const isFavorite = entry.isFavorite === true ? true : undefined;

  return {
    id,
    title: title || 'Untitled',
    content,
    ...(category ? { category } : {}),
    ...(tags ? { tags } : {}),
    ...(isFavorite ? { isFavorite } : {}),
    ...(shortcut ? { shortcut } : {}),
    createdAt: typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt) ? entry.createdAt : now,
    updatedAt: typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : now,
    usageCount: typeof entry.usageCount === 'number' && Number.isFinite(entry.usageCount) ? entry.usageCount : 0,
    lastUsedAt: typeof entry.lastUsedAt === 'number' && Number.isFinite(entry.lastUsedAt) ? entry.lastUsedAt : 0
  };
}

export function normalizePromptsData(raw: unknown, strict = false): PromptsData | null {
  if (!isRecord(raw)) return null;
  const candidate = raw as { prompts?: unknown; version?: unknown };
  if (!isRecord(candidate.prompts) || (candidate.version !== undefined && candidate.version !== 1)) return null;

  const prompts: Record<string, Prompt> = {};
  for (const [key, item] of Object.entries(candidate.prompts as Record<string, unknown>)) {
    const prompt = sanitizePrompt(item, key, strict);
    if (!prompt || Object.hasOwn(prompts, prompt.id)) {
      if (strict) return null;
      continue;
    }
    prompts[prompt.id] = prompt;
  }

  return {
    prompts,
    version: typeof candidate.version === 'number' && Number.isFinite(candidate.version) ? candidate.version : 1
  };
}
