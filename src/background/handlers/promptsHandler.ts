import { isSafeId } from '../../shared/storage';
import type { BackgroundRequest, BackgroundResponse } from '../../shared/types';
import type { BackgroundHandlerContext } from './context';

export type PromptsBackgroundRequest = Extract<
  BackgroundRequest,
  { type: 'getPrompts' | 'savePrompt' | 'deletePrompt' | 'trackPromptUsage' }
>;

export async function handlePromptsRequest(
  ctx: BackgroundHandlerContext,
  message: PromptsBackgroundRequest
): Promise<BackgroundResponse> {
  await ctx.waitRestoreBarrier();
  if (!ctx.cloudSync.isInitialized()) {
    await ctx.cloudSync.ensureInitialized();
  }

  const existing = await ctx.runSerialized(() => ctx.loadLocalPromptsRaw());
  if (message.type === 'getPrompts' && existing) {
    return { ok: true, prompts: existing };
  }
  // 新设备尚无本地提示词且正在首次连接 Drive 时，先等待远端提示词拉取完成再决定是否生成默认项。
  if (!existing && ctx.cloudSync.isConnecting()) {
    await ctx.cloudSync.waitForInitialConnect();
    if (message.type === 'getPrompts') {
      const pulled = await ctx.runSerialized(() => ctx.loadLocalPromptsRaw());
      if (pulled) return { ok: true, prompts: pulled };
    }
  }

  let shouldCountReviewAction = false;
  const response = await ctx.runSerialized<BackgroundResponse>(async () => {
    if (message.type === 'getPrompts') {
      return { ok: true, prompts: await ctx.getPrompts() };
    }

    const current = await ctx.getPrompts();
    const prompts = { ...current.prompts };
    const id = message.type === 'savePrompt'
      ? message.prompt.id ?? ctx.generateId()
      : message.id;
    if (!isSafeId(id)) return { ok: false, error: 'Invalid prompt ID.' };
    const existingPrompt = prompts[id];
    const now = ctx.clockNow();

    if (message.type === 'savePrompt') {
      const { title, content } = message.prompt;
      if (!title.trim() || !content.trim()) return { ok: false, error: 'Name and content are required.' };
      if (message.prompt.id && !existingPrompt) return { ok: false, error: 'This prompt was removed in another tab.' };
      const baseNow = existingPrompt ? Math.max(now, existingPrompt.updatedAt + 1) : now;
      const updatedAt = await ctx.cloudSync.recordPromptAlive(id, baseNow);
      prompts[id] = {
        id,
        title,
        content,
        updatedAt,
        createdAt: existingPrompt?.createdAt ?? updatedAt,
        usageCount: existingPrompt?.usageCount ?? 0,
        lastUsedAt: existingPrompt?.lastUsedAt ?? 0
      };
    } else {
      if (!existingPrompt) return { ok: true };
      if (message.type === 'deletePrompt') {
        delete prompts[id];
        await ctx.cloudSync.recordPromptDeleted(id, existingPrompt.updatedAt);
      } else {
        prompts[id] = { ...existingPrompt, usageCount: existingPrompt.usageCount + 1, lastUsedAt: now };
      }
    }

    const next = { ...current, prompts };
    await ctx.local.set({ [ctx.keys.promptsKey]: next });
    ctx.setCachedPrompts(next);
    if (message.type === 'trackPromptUsage') {
      shouldCountReviewAction = true;
    } else {
      ctx.cloudSync.scheduleImmediatePush();
    }
    return { ok: true };
  });
  if (shouldCountReviewAction) await ctx.incrementReviewCoreAction();
  return response;
}
