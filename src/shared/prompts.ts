import { isRecord, isSafeId } from './storage';

export interface Prompt {
  id: string;
  title: string;
  content: string;
  isPinned?: boolean;
  pinnedUpdatedAt?: number;
  sortIndex?: number;
  sortUpdatedAt?: number;
  createdAt: number;
  updatedAt: number;
  usageCount: number;
  lastUsedAt: number;
}

export interface PromptsData {
  prompts: Record<string, Prompt>;
  version: number;
}

export const PROMPTS_KEY = 'gp_prompts_store';
// 使用基线时间戳 1，避免本地离线生成的默认提示词覆盖其他设备的修改或复活已删除条目。
export const SEED_PROMPT_TIMESTAMP = 1;

const SEED_PROMPTS: Array<{ id: string; title: string; content: string }> = [
  {
    id: 'seed-summarize',
    title: 'Summarize',
    content: 'Please summarize the following text into bullet points, capturing the key insights and main arguments:'
  },
  {
    id: 'seed-code-review',
    title: 'Code Review',
    content: 'Review the following code for bugs, performance issues, and best practices. Suggest improvements with code examples:'
  },
  {
    id: 'seed-bug-fix',
    title: 'Bug Fix',
    content: 'I am encountering a bug. Here is the error message: "{{error}}". Here is the relevant code snippet: "{{code}}". Please analyze the root cause and provide a fix.'
  },
  {
    id: 'seed-email-polish',
    title: 'Email Polish',
    content: 'Rewrite the following email to be more professional and concise, while maintaining a friendly tone:'
  }
];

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
  const prompt: Prompt = {
    id,
    title: title || 'Untitled',
    content,
    createdAt: typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt) ? entry.createdAt : now,
    updatedAt: typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : now,
    usageCount: typeof entry.usageCount === 'number' && Number.isFinite(entry.usageCount) ? entry.usageCount : 0,
    lastUsedAt: typeof entry.lastUsedAt === 'number' && Number.isFinite(entry.lastUsedAt) ? entry.lastUsedAt : 0
  };
  if (entry.isPinned === true) {
    prompt.isPinned = true;
  }
  if (typeof entry.pinnedUpdatedAt === 'number' && Number.isFinite(entry.pinnedUpdatedAt) && entry.pinnedUpdatedAt >= 0) {
    prompt.pinnedUpdatedAt = entry.pinnedUpdatedAt;
  }
  if (typeof entry.sortIndex === 'number' && Number.isFinite(entry.sortIndex)) {
    prompt.sortIndex = entry.sortIndex;
  }
  if (typeof entry.sortUpdatedAt === 'number' && Number.isFinite(entry.sortUpdatedAt) && entry.sortUpdatedAt >= 0) {
    prompt.sortUpdatedAt = entry.sortUpdatedAt;
  }
  return prompt;
}

const PROMPT_VAR_PATTERN = /\{\{([^{}\r\n]+)\}\}/g;

/** 按首次出现顺序提取提示词中的唯一 {{variable}} 变量名。 */
export function extractPromptVariables(content: string): string[] {
  const seen = new Set<string>();
  const vars: string[] = [];
  PROMPT_VAR_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PROMPT_VAR_PATTERN.exec(content)) !== null) {
    const name = match[1].trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    vars.push(name);
  }
  return vars;
}

/** 将用户填写的变量值替换进提示词正文；留空的变量保留原占位符以免误删。 */
export function fillPromptVariables(content: string, values: Record<string, string>): string {
  return content.replace(PROMPT_VAR_PATTERN, (raw, rawName: string) => {
    const name = rawName.trim();
    if (!name || !Object.hasOwn(values, name)) return raw;
    const replacement = values[name];
    return replacement !== '' ? replacement : raw;
  });
}

/** 置顶优先，同组内有自定义顺序按 sortIndex 升序，否则按最近使用与更新时间降序。 */
export function sortPrompts(prompts: Prompt[]): Prompt[] {
  return [...prompts].sort((a, b) => {
    const aPinned = a.isPinned === true ? 1 : 0;
    const bPinned = b.isPinned === true ? 1 : 0;
    if (aPinned !== bPinned) return bPinned - aPinned;
    const aHasSort = typeof a.sortIndex === 'number' && Number.isFinite(a.sortIndex);
    const bHasSort = typeof b.sortIndex === 'number' && Number.isFinite(b.sortIndex);
    if (aHasSort && bHasSort && a.sortIndex !== b.sortIndex) {
      return a.sortIndex! - b.sortIndex!;
    }
    if (aHasSort !== bHasSort) return aHasSort ? -1 : 1;
    if (b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt - a.lastUsedAt;
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

// 兼容旧版数据结构，平滑忽略已下线的 tags / tagMeta / isFavorite 字段。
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
