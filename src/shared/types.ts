import type { Prompt, PromptsData } from './prompts';
import type { CloudSyncStatus } from './sync';

export const PROJECT_ICONS = [
  'investing',
  'homework',
  'writing',
  'travel',
  'health',
  'coding',
  'research',
  'default',
  'phone',
  'pen',
  'terminal',
  'music',
  'popcorn',
  'palette',
  'flower',
  'lotus',
  'briefcase',
  'chart',
  'apple',
  'dumbbell',
  'notebook',
  'scale',
  'globe',
  'airplane',
  'world',
  'paw',
  'people',
  'beaker',
  'clover',
  'heart'
] as const;

export type ProjectIcon = typeof PROJECT_ICONS[number];

export interface Project {
  id: string;
  name: string;
  icon: ProjectIcon;
  iconStyle: ProjectIconStyle;
  color?: string;
  useIconPalette?: true;
  isPinned?: boolean;
  createdAt: number;
  updatedAt: number;
  sortIndex: number;
  sortUpdatedAt?: number;
  pinnedSortIndex?: number;
  pinnedSortUpdatedAt?: number;
}

export type ProjectReorderPosition = 'before' | 'after';

export interface ProjectReorderIntent {
  projectId: string;
  targetProjectId: string;
  position: ProjectReorderPosition;
  pinnedGroup: boolean;
}

export interface ChatRef {
  conversationId: string;
  title: string;
  isPinned?: boolean;
  projectId?: string | null;
  updatedAt: number;
  lastUrl?: string;
}

export type NativeChatMetadata = Pick<ChatRef, 'conversationId' | 'title' | 'lastUrl'>;

export const PROJECT_ICON_STYLES = ['outline', 'solid', 'duotone'] as const;
export type ProjectIconStyle = typeof PROJECT_ICON_STYLES[number];
export const DEFAULT_PROJECT_ICON_STYLE: ProjectIconStyle = 'duotone';

export interface UiPrefs {
  projectsCollapsed: boolean;
  iconMotionEnabled?: boolean;
}

export interface StoredState {
  schemaVersion: number;
  projects: Project[];
  chatIndex: Record<string, ChatRef>;
  uiPrefs: UiPrefs;
}

export interface RuntimeState {
  projects: Project[];
  chatIndex: Map<string, ChatRef>;
  expandedProjectIds: Set<string>;
  nativeConversationIds: Set<string>;
  unreadConversationIds: Set<string>;
  activeConversationId: string | null;
  uiPrefs: UiPrefs;
}

export type BackgroundRequest =
  | { type: 'claimReviewPrompt' }
  | { type: 'updateReviewPrompt'; action: 'rated' | 'feedback' | 'dismiss'; permanent?: boolean }
  | { type: 'getState' }
  | { type: 'upsertProject'; project: Project; editing: boolean }
  | { type: 'setProjectPinned'; projectId: string; isPinned: boolean }
  | {
      type: 'reorderProject';
      projectId: string;
      targetProjectId: string;
      position: ProjectReorderPosition;
      pinnedGroup: boolean;
    }
  | { type: 'deleteProject'; projectId: string }
  | {
      type: 'moveChat';
      conversationId: string;
      projectId: string | null;
      metadata?: NativeChatMetadata;
      expectedCurrentProjectId?: string | null;
    }
  | { type: 'upsertChatRefs'; chats: NativeChatMetadata[] }
  | { type: 'updateUiPrefs'; prefs: Partial<UiPrefs> }
  | { type: 'getPrompts' }
  | { type: 'savePrompt'; prompt: Pick<Prompt, 'title' | 'content'> & { id?: string } }
  | { type: 'deletePrompt' | 'trackPromptUsage'; id: string }
  | { type: 'exportBackupSnapshot' }
  | { type: 'restoreBackup'; data: unknown }
  | { type: 'getSyncStatus' }
  | { type: 'syncNow' }
  | { type: 'connectGoogleDrive' }
  | { type: 'disconnectGoogleDrive' }
  | { type: 'getResponseFoldingState' }
  | { type: 'setResponseFoldingEnabled'; enabled: boolean }
  | { type: 'mergeResponseFolds'; adds: string[]; deletes: string[]; maxRemembered: number }
  | { type: 'syncIfStale'; bypassBackoff?: boolean };

export type BackgroundResponse =
  | {
      ok: true;
      shouldShowReviewPrompt?: boolean;
      state?: StoredState;
      prompts?: PromptsData;
      backupSnapshot?: { projects: unknown; prompts: unknown };
      syncStatus?: CloudSyncStatus;
      warning?: string;
      conflict?: boolean;
      responseFoldingEnabled?: boolean;
      foldedKeys?: string[];
    }
  | { ok: false; error: string; syncStatus?: CloudSyncStatus };
