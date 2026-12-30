import {
  applyReviewPromptAction,
  isReviewPromptEligible,
  markReviewPromptShown,
  normalizeReviewPromptState,
  REVIEW_PROMPT_STORAGE_KEY
} from '../../shared/reviewPrompt';
import {
  mergeFoldDelta,
  RESPONSE_FOLDING_ENABLED_KEY
} from '../../shared/responseFolding';
import { isRecord } from '../../shared/storage';
import type { BackgroundRequest, BackgroundResponse } from '../../shared/types';
import type { StorageAreaLike } from '../cloudSync';
import type { BackgroundHandlerContext } from './context';

export type PrefsAndFoldsBackgroundRequest = Extract<
  BackgroundRequest,
  {
    type:
      | 'claimReviewPrompt'
      | 'getResponseFoldingState'
      | 'mergeResponseFolds';
  }
>;

async function readReviewPromptStateRaw(local: StorageAreaLike, now: number) {
  const raw = (await local.get(REVIEW_PROMPT_STORAGE_KEY))[REVIEW_PROMPT_STORAGE_KEY];
  return { exists: raw !== undefined, state: normalizeReviewPromptState(raw, now) };
}

export async function incrementReviewPromptCoreAction(
  local: StorageAreaLike,
  now: number
): Promise<void> {
  try {
    const { state } = await readReviewPromptStateRaw(local, now);
    if (state.dismissedPermanently || state.outcome !== null) return;
    await local.set({
      [REVIEW_PROMPT_STORAGE_KEY]: { ...state, coreActionsCount: state.coreActionsCount + 1 }
    });
  } catch {
    // 评价提示存储不可用时，核心操作仍然成功。
  }
}

export async function handleGlobalReviewPromptUpdate(
  local: StorageAreaLike,
  runReviewSerialized: <T>(task: () => Promise<T>) => Promise<T>,
  clockNow: () => number,
  message: Extract<BackgroundRequest, { type: 'updateReviewPrompt' }>
): Promise<BackgroundResponse> {
  try {
    return await runReviewSerialized(async () => {
      const now = clockNow();
      const { state } = await readReviewPromptStateRaw(local, now);
      const next = applyReviewPromptAction(state, message.action, Boolean(message.permanent), now);
      await local.set({ [REVIEW_PROMPT_STORAGE_KEY]: next });
      return { ok: true };
    });
  } catch {
    return { ok: false, error: 'Review prompt storage unavailable.' };
  }
}

export async function handleGlobalResponseFoldingEnabled(
  local: StorageAreaLike,
  enabled: boolean
): Promise<BackgroundResponse> {
  try {
    const normalized = Boolean(enabled);
    await local.set({ [RESPONSE_FOLDING_ENABLED_KEY]: normalized });
    return { ok: true, responseFoldingEnabled: normalized };
  } catch {
    return { ok: false, error: 'Could not save response folding preference.' };
  }
}

export async function handleUnscopedResponseFoldingRead(
  local: StorageAreaLike
): Promise<BackgroundResponse> {
  try {
    const raw = await local.get([RESPONSE_FOLDING_ENABLED_KEY]);
    const responseFoldingEnabled = raw[RESPONSE_FOLDING_ENABLED_KEY] !== false;
    return { ok: true, responseFoldingEnabled, foldedKeys: [] };
  } catch {
    return { ok: false, error: 'Could not read response folding state.' };
  }
}

export async function handlePrefsAndFoldsRequest(
  ctx: BackgroundHandlerContext,
  message: PrefsAndFoldsBackgroundRequest
): Promise<BackgroundResponse> {
  if (message.type === 'claimReviewPrompt') {
    try {
      // 先释放作用域业务队列，再进入全局评价队列，彻底杜绝 AB-BA 跨队列死锁。
      const snapshot = await ctx.runSerialized(() => ctx.readRawLocalSnapshot());
      return await ctx.runReviewSerialized(async () => {
        const now = ctx.clockNow();
        const { exists, state } = await readReviewPromptStateRaw(ctx.local, now);
        if (!exists) await ctx.local.set({ [REVIEW_PROMPT_STORAGE_KEY]: state });
        const projects = snapshot.state.projects;
        let earliestProjectCreatedAt: number | null = null;
        for (const { createdAt } of projects) {
          if (Number.isFinite(createdAt) && createdAt > 0) {
            earliestProjectCreatedAt = Math.min(earliestProjectCreatedAt ?? createdAt, createdAt);
          }
        }
        const signals = {
          projectCount: projects.length,
          earliestProjectCreatedAt,
          assignedChatCount: Object.values(snapshot.state.chatIndex).filter((chat) => chat.projectId).length,
          promptUsageCount: Object.values(snapshot.prompts.prompts)
            .reduce((total, prompt) => total + (prompt.usageCount > 0 ? prompt.usageCount : 0), 0)
        };
        if (!isReviewPromptEligible(state, signals, now)) return { ok: true, shouldShowReviewPrompt: false };
        await ctx.local.set({ [REVIEW_PROMPT_STORAGE_KEY]: markReviewPromptShown(state, now) });
        return { ok: true, shouldShowReviewPrompt: true };
      });
    } catch {
      return { ok: false, error: 'Review prompt storage unavailable.' };
    }
  }

  await ctx.waitRestoreBarrier();
  if (!ctx.cloudSync.isInitialized()) {
    await ctx.cloudSync.ensureInitialized();
  }

  return ctx.runSerialized<BackgroundResponse>(async () => {
    const foldsKey = ctx.keys.responseFoldsKey;
    switch (message.type) {
      case 'getResponseFoldingState': {
        try {
          const raw = await ctx.local.get([RESPONSE_FOLDING_ENABLED_KEY, foldsKey]);
          const responseFoldingEnabled = raw[RESPONSE_FOLDING_ENABLED_KEY] !== false;
          const rawFolds = raw[foldsKey];
          const foldedKeys = isRecord(rawFolds) ? Object.keys(rawFolds).filter(Boolean) : [];
          return { ok: true, responseFoldingEnabled, foldedKeys };
        } catch {
          return { ok: false, error: 'Could not read response folding state.' };
        }
      }
      case 'mergeResponseFolds': {
        try {
          const raw = (await ctx.local.get(foldsKey))[foldsKey];
          const persistedKeys = isRecord(raw) ? Object.keys(raw).filter(Boolean) : [];
          const maxRemembered = Number.isFinite(message.maxRemembered)
            ? Math.max(1, Math.min(5000, Math.floor(message.maxRemembered)))
            : 1200;
          const adds = Array.isArray(message.adds)
            ? message.adds.filter((k): k is string => typeof k === 'string' && k.length > 0)
            : [];
          const deletes = Array.isArray(message.deletes)
            ? message.deletes.filter((k): k is string => typeof k === 'string' && k.length > 0)
            : [];
          const mergedKeys = mergeFoldDelta(persistedKeys, adds, deletes, maxRemembered);
          const payload: Record<string, 1> = {};
          for (const key of mergedKeys) payload[key] = 1;
          await ctx.local.set({ [foldsKey]: payload });
          return { ok: true, foldedKeys: mergedKeys };
        } catch {
          return { ok: false, error: 'Could not save response fold state.' };
        }
      }
    }
  });
}
