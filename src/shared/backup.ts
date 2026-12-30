// 扩展本地数据的备份与恢复工具。
import { isRecord, normalizeProjectsState } from './storage';
import { normalizePromptsData, PromptsData } from './prompts';
import { BackgroundRequest, BackgroundResponse, StoredState } from './types';
import { runtimeSendMessage } from './webext';

const BACKUP_VERSION = 1;
const BACKUP_ACCOUNT_CHANGED_ERROR = 'Google account changed. Backup cancelled.';
const RESTORE_ACCOUNT_CHANGED_ERROR = 'Google account changed. Restore cancelled.';

export interface BackupData {
  version: number;
  exportedAt: string;
  projects: unknown;
  prompts: unknown;
}

export interface BackupTransportOptions {
  detectedEmail?: string;
  sendMessage?: (message: BackgroundRequest) => Promise<BackgroundResponse>;
  isStillValid?: () => boolean;
}

function buildFilename(): string {
  const date = new Date();
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `gemini-projects-backup-${yyyy}-${mm}-${dd}.json`;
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

export async function fetchBackupPayload(options: BackupTransportOptions = {}): Promise<BackupData> {
  if (options.isStillValid && !options.isStillValid()) {
    throw new Error(BACKUP_ACCOUNT_CHANGED_ERROR);
  }
  const send = options.sendMessage ?? ((message: BackgroundRequest) => runtimeSendMessage<BackgroundResponse>(message));
  const response = await send({
    type: 'exportBackupSnapshot',
    ...(options.detectedEmail ? { detectedEmail: options.detectedEmail } : {})
  });
  if (options.isStillValid && !options.isStillValid()) {
    throw new Error(BACKUP_ACCOUNT_CHANGED_ERROR);
  }
  if (!response?.ok || !response.backupSnapshot) {
    throw new Error(response && !response.ok ? response.error : 'Could not export backup data.');
  }
  return {
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    projects: response.backupSnapshot.projects ?? null,
    prompts: response.backupSnapshot.prompts ?? null
  };
}

export async function exportAllData(options: BackupTransportOptions = {}): Promise<void> {
  const payload = await fetchBackupPayload(options);
  if (options.isStillValid && !options.isStillValid()) {
    throw new Error(BACKUP_ACCOUNT_CHANGED_ERROR);
  }

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = buildFilename();
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function importData(
  file: File,
  options: BackupTransportOptions = {}
): Promise<{ success: boolean; message: string }> {
  if (options.isStillValid && !options.isStillValid()) {
    return { success: false, message: RESTORE_ACCOUNT_CHANGED_ERROR };
  }
  try {
    const rawText = await file.text();
    if (options.isStillValid && !options.isStillValid()) {
      return { success: false, message: RESTORE_ACCOUNT_CHANGED_ERROR };
    }
    const data: unknown = JSON.parse(rawText);
    if (options.isStillValid && !options.isStillValid()) {
      return { success: false, message: RESTORE_ACCOUNT_CHANGED_ERROR };
    }
    const send = options.sendMessage ?? ((message: BackgroundRequest) => runtimeSendMessage<BackgroundResponse>(message));
    const response = await send({
      type: 'restoreBackup',
      data,
      ...(options.detectedEmail ? { detectedEmail: options.detectedEmail } : {})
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
  options: BackupTransportOptions = {}
): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    if (options.isStillValid && !options.isStillValid()) {
      onComplete?.({ success: false, message: RESTORE_ACCOUNT_CHANGED_ERROR });
      return;
    }
    const result = await importData(file, options);
    onComplete?.(result);
  };
  input.click();
}
