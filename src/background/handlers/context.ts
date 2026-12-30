import type { ScopeKeySet } from '../../shared/accountScope';
import type { PromptsData } from '../../shared/prompts';
import type { StoredState } from '../../shared/types';
import type { CloudSyncManager, LocalDataSnapshot, StorageAreaLike } from '../cloudSync';

export interface BackgroundHandlerContext {
  readonly local: StorageAreaLike;
  readonly keys: ScopeKeySet;
  readonly cloudSync: CloudSyncManager;
  readonly clockNow: () => number;
  readonly generateId: () => string;
  runSerialized: <T>(task: () => Promise<T>) => Promise<T>;
  runReviewSerialized: <T>(task: () => Promise<T>) => Promise<T>;
  waitRestoreBarrier: () => Promise<void>;
  beginRestoreBarrier: () => () => void;
  getCachedState: () => StoredState | null;
  setCachedState: (next: StoredState | null) => void;
  getCachedPrompts: () => PromptsData | null;
  setCachedPrompts: (next: PromptsData | null) => void;
  loadLocalState: () => Promise<StoredState>;
  loadLocalPromptsRaw: () => Promise<PromptsData | null>;
  getPrompts: () => Promise<PromptsData>;
  commitState: (nextState: StoredState) => Promise<StoredState>;
  readRawLocalSnapshot: () => Promise<LocalDataSnapshot>;
  incrementReviewCoreAction: () => Promise<void>;
}
