import { sortPrompts } from '../../shared/prompts';
import { isSafeId } from '../../shared/storage';
import type { BackgroundRequest, BackgroundResponse } from '../../shared/types';
import type { BackgroundHandlerContext } from './context';

export type PromptsBackgroundRequest = Extract<
  BackgroundRequest,
  { type: 'getPrompts' | 'savePrompt' | 'setPromptPinned' | 'reorderPrompts' | 'deletePrompt' | 'trackPromptUsage' }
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
    const now = ctx.clockNow();

    if (message.type === 'reorderPrompts') {
      const groupPrompts = sortPrompts(
        Object.values(prompts).filter((p) => (p.isPinned === true) === message.pinnedGroup)
      );
      if (groupPrompts.length <= 1) return { ok: true };
      const groupIds = new Set(groupPrompts.map((p) => p.id));
      const seen = new Set<string>();
      const ordered: string[] = [];
      for (const rawId of message.orderedIds) {
        if (typeof rawId !== 'string' || !isSafeId(rawId) || !groupIds.has(rawId) || seen.has(rawId)) continue;
        seen.add(rawId);
        ordered.push(rawId);
      }
      for (const p of groupPrompts) {
        if (!seen.has(p.id)) ordered.push(p.id);
      }
      let changed = false;
      for (let index = 0; index < ordered.length; index += 1) {
        const promptId = ordered[index];
        const target = prompts[promptId];
        if (!target) continue;
        if (target.sortIndex === index) continue;
        // 仅递增独立的 sortUpdatedAt，严禁改动正文 updatedAt 或清除远端删除墓碑。
        const nextSortUpdatedAt = Math.max(now, (target.sortUpdatedAt ?? 0) + 1);
        prompts[promptId] = { ...target, sortIndex: index, sortUpdatedAt: nextSortUpdatedAt };
        changed = true;
      }
      if (!changed) return { ok: true };
      const next = { ...current, prompts };
      await ctx.local.set({ [ctx.keys.promptsKey]: next });
      ctx.setCachedPrompts(next);
      ctx.cloudSync.scheduleImmediatePush();
      return { ok: true };
    }

    const id = message.type === 'savePrompt'
      ? message.prompt.id ?? ctx.generateId()
      : message.id;
    if (!isSafeId(id)) return { ok: false, error: 'Invalid prompt ID.' };
    const existingPrompt = prompts[id];

    if (message.type === 'savePrompt') {
      const { title, content } = message.prompt;
      if (!title.trim() || !content.trim()) return { ok: false, error: 'Name and content are required.' };
      if (message.prompt.id && !existingPrompt) return { ok: false, error: 'This prompt was removed in another tab.' };
      const baseNow = existingPrompt ? Math.max(now, existingPrompt.updatedAt + 1) : now;
      const updatedAt = await ctx.cloudSync.recordPromptAlive(id, baseNow);
      const saved: typeof prompts[string] = {
        id,
        title,
        content,
        updatedAt,
        createdAt: existingPrompt?.createdAt ?? updatedAt,
        usageCount: existingPrompt?.usageCount ?? 0,
        lastUsedAt: existingPrompt?.lastUsedAt ?? 0
      };
      if (existingPrompt?.isPinned === true) saved.isPinned = true;
      if (typeof existingPrompt?.pinnedUpdatedAt === 'number' && Number.isFinite(existingPrompt.pinnedUpdatedAt)) {
        saved.pinnedUpdatedAt = existingPrompt.pinnedUpdatedAt;
      }
      if (typeof existingPrompt?.sortIndex === 'number' && Number.isFinite(existingPrompt.sortIndex)) {
        saved.sortIndex = existingPrompt.sortIndex;
      }
      if (typeof existingPrompt?.sortUpdatedAt === 'number' && Number.isFinite(existingPrompt.sortUpdatedAt)) {
        saved.sortUpdatedAt = existingPrompt.sortUpdatedAt;
      }
      prompts[id] = saved;
    } else if (message.type === 'setPromptPinned') {
      if (!existingPrompt) return { ok: true };
      const nextPinned = message.isPinned === true;
      if ((existingPrompt.isPinned === true) === nextPinned) return { ok: true };
      // 置顶切换仅更新独立时间戳（pinnedUpdatedAt / sortUpdatedAt），保留正文 updatedAt 避免覆盖远端编辑或复活墓碑。
      const nextPinnedUpdatedAt = Math.max(now, (existingPrompt.pinnedUpdatedAt ?? 0) + 1);
      const nextSortUpdatedAt = Math.max(now, (existingPrompt.sortUpdatedAt ?? 0) + 1);
      const updated: typeof prompts[string] = {
        id: existingPrompt.id,
        title: existingPrompt.title,
        content: existingPrompt.content,
        createdAt: existingPrompt.createdAt,
        updatedAt: existingPrompt.updatedAt,
        usageCount: existingPrompt.usageCount,
        lastUsedAt: existingPrompt.lastUsedAt,
        pinnedUpdatedAt: nextPinnedUpdatedAt,
        sortUpdatedAt: nextSortUpdatedAt
      };
      if (nextPinned) updated.isPinned = true;
      prompts[id] = updated;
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
