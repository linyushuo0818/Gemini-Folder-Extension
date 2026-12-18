// 扩展本地数据的备份与恢复工具。
import {
  getActiveGeminiAccountId,
  normalizeAccountId,
  scopedStorageKey,
  SHARED_ACCOUNT_SCOPE_ID
} from './accountScope';
import { isRecord, normalizeProjectsState, STORAGE_KEY as PROJECTS_KEY } from './storage';
import { normalizePromptsData, PROMPTS_KEY, PromptsData } from './prompts';
import { BackgroundResponse, StoredState } from './types';
import { storageLocalGet, runtimeSendMessage } from './webext';

const BACKUP_VERSION = 1;

export interface BackupData {
  version: number;
  exportedAt: string;
  scopeMode?: 'isolated' | 'shared';
  projects: unknown;
  prompts: unknown;
}

function buildFilename(scopeId: string): string {
  const date = new Date();
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const scopeTag = scopeId === SHARED_ACCOUNT_SCOPE_ID ? 'shared' : 'account';
  return `gemini-projects-backup-${scopeTag}-${yyyy}-${mm}-${dd}.json`;
}

export function validateBackup(raw: unknown): { projects?: StoredState; prompts?: PromptsData } {
  if (!isRecord(raw) || raw.version !== BACKUP_VERSION) throw new Error('Invalid backup file format.');
  const projects = raw.projects == null ? undefined : normalizeProjectsState(raw.projects, true);
  const prompts = raw.prompts == null ? undefined : normalizePromptsData(raw.prompts, true);
  if (projects === null) throw new Error('Backup projects data is invalid or incompatible.');
  if (prompts === null) throw new Error('Backup prompts data is invalid or incompatible.');
  if (!projects && !prompts) throw new Error('No restorable data found in backup file.');
  return { projects, prompts };
}

export async function exportAllData(accountId?: string, promptsAccountId?: string): Promise<void> {
  const resolvedAccountId = normalizeAccountId(accountId ?? getActiveGeminiAccountId());
  const resolvedPromptsAccountId = normalizeAccountId(promptsAccountId ?? resolvedAccountId);
  const projectsKey = scopedStorageKey(PROJECTS_KEY, resolvedAccountId);
  const promptsKey = scopedStorageKey(PROMPTS_KEY, resolvedPromptsAccountId);
  const result = await storageLocalGet<Record<string, unknown>>([projectsKey, promptsKey]);
  const payload: BackupData = {
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    scopeMode: resolvedAccountId === SHARED_ACCOUNT_SCOPE_ID ? 'shared' : 'isolated',
    projects: result[projectsKey] ?? null,
    prompts: result[promptsKey] ?? null
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = buildFilename(resolvedAccountId);
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function importData(
  file: File,
  accountId?: string
): Promise<{ success: boolean; message: string }> {
  try {
    const resolvedAccountId = normalizeAccountId(accountId ?? getActiveGeminiAccountId());
    const data: unknown = JSON.parse(await file.text());
    const response = await runtimeSendMessage<BackgroundResponse>({
      type: 'restoreBackup',
      data,
      accountId: resolvedAccountId
    });
    return response.ok
      ? { success: true, message: response.warning || 'Restore completed.' }
      : { success: false, message: response.error };
  } catch {
    return { success: false, message: 'Could not restore the backup. Please check the file and try again.' };
  }
}

export function triggerImport(
  onComplete?: (result: { success: boolean; message: string }) => void,
  accountId?: string
): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    const result = await importData(file, accountId);
    onComplete?.(result);
  };
  input.click();
}
