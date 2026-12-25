import { validateBackup } from '../../shared/backup';
import { normalizePromptsData, PROMPTS_KEY } from '../../shared/prompts';
import { normalizeProjectsState, STORAGE_KEY } from '../../shared/storage';
import { SYNC_LOCAL_META_KEY } from '../../shared/sync';
import type { BackgroundRequest, BackgroundResponse } from '../../shared/types';
import type { BackgroundHandlerContext } from './context';

export type BackupBackgroundRequest = Extract<
  BackgroundRequest,
  { type: 'exportBackupSnapshot' | 'restoreBackup' }
>;

export async function handleBackupRequest(
  ctx: BackgroundHandlerContext,
  message: BackupBackgroundRequest
): Promise<BackgroundResponse> {
  if (message.type === 'exportBackupSnapshot') {
    await ctx.waitRestoreBarrier();
    if (!ctx.cloudSync.isInitialized()) {
      await ctx.cloudSync.ensureInitialized();
    }
    return ctx.runSerialized<BackgroundResponse>(async () => {
      const raw = await ctx.local.get([STORAGE_KEY, PROMPTS_KEY]);
      const projects = raw[STORAGE_KEY] !== undefined
        ? (ctx.getCachedState() ?? normalizeProjectsState(raw[STORAGE_KEY]) ?? raw[STORAGE_KEY])
        : null;
      const prompts = raw[PROMPTS_KEY] !== undefined
        ? (ctx.getCachedPrompts() ?? normalizePromptsData(raw[PROMPTS_KEY]) ?? raw[PROMPTS_KEY])
        : null;
      return {
        ok: true,
        backupSnapshot: { projects, prompts }
      };
    });
  }

  await ctx.cloudSync.ensureInitialized();
  const { projects, prompts } = validateBackup(message.data);
  await ctx.waitRestoreBarrier();
  const clearBarrier = ctx.beginRestoreBarrier();

  return ctx.cloudSync.runExclusiveSync(async () => {
    try {
      const remoteSnapshot = await ctx.cloudSync.fetchRemoteSnapshotForRestore();
      await ctx.runSerialized(async () => {
        const prevState = await ctx.loadLocalState();
        const prevPrompts = await ctx.loadLocalPromptsRaw();
        const prepared = await ctx.cloudSync.prepareBackupRestore(
          prevState,
          prevPrompts,
          projects,
          prompts,
          remoteSnapshot
        );
        await ctx.local.set({
          ...(prepared.projects && { [STORAGE_KEY]: prepared.projects }),
          ...(prepared.prompts && { [PROMPTS_KEY]: prepared.prompts }),
          [SYNC_LOCAL_META_KEY]: prepared.nextMeta
        });
        if (prepared.projects) ctx.setCachedState(prepared.projects);
        if (prepared.prompts) ctx.setCachedPrompts(prepared.prompts);
        ctx.cloudSync.commitPreparedMeta(prepared.nextMeta);
      });
    } finally {
      // 本地恢复提交或失败后立刻释放屏障，避免等待远端上传期间阻塞后续本地操作。
      clearBarrier();
    }
    const syncResult = await ctx.cloudSync.pushCurrentStateInsideSync();
    if (!syncResult.ok) {
      return {
        ok: true,
        syncStatus: syncResult.status,
        warning: 'Restored locally, but Google Drive sync failed. Click Sync now when back online.'
      };
    }
    return { ok: true, syncStatus: syncResult.status };
  });
}
