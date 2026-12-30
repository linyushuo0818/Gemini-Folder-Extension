import { validateBackup } from '../../shared/backup';
import { normalizePromptsData } from '../../shared/prompts';
import { normalizeProjectsState } from '../../shared/storage';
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
      const { projectsKey, promptsKey } = ctx.keys;
      const raw = await ctx.local.get([projectsKey, promptsKey]);
      const projects = raw[projectsKey] !== undefined
        ? (ctx.getCachedState() ?? normalizeProjectsState(raw[projectsKey]) ?? raw[projectsKey])
        : null;
      const prompts = raw[promptsKey] !== undefined
        ? (ctx.getCachedPrompts() ?? normalizePromptsData(raw[promptsKey]) ?? raw[promptsKey])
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
          ...(prepared.projects && { [ctx.keys.projectsKey]: prepared.projects }),
          ...(prepared.prompts && { [ctx.keys.promptsKey]: prepared.prompts }),
          [ctx.keys.syncMetaKey]: prepared.nextMeta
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
