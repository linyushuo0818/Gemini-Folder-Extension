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

export type AccountUiState =
  | { status: 'resolving' }
  | { status: 'unavailable'; canReload: boolean }
  | { status: 'resolved'; email: string; scopeKey: string };

export type LegacyDriveAction = 'copy' | 'skip' | 'cancel';

export type BackgroundRequest =
  | { type: 'resolveAccountScope'; detectedEmail?: string }
  | { type: 'getExpandedProjects'; detectedEmail?: string }
  | { type: 'setExpandedProjects'; detectedEmail?: string; projectIds: string[] }
  | { type: 'claimReviewPrompt'; detectedEmail?: string }
  | { type: 'updateReviewPrompt'; action: 'rated' | 'feedback' | 'dismiss'; permanent?: boolean }
  | { type: 'getState'; detectedEmail?: string }
  | { type: 'upsertProject'; detectedEmail?: string; project: Project; editing: boolean }
  | { type: 'setProjectPinned'; detectedEmail?: string; projectId: string; isPinned: boolean }
  | {
      type: 'reorderProject';
      detectedEmail?: string;
      projectId: string;
      targetProjectId: string;
      position: ProjectReorderPosition;
      pinnedGroup: boolean;
    }
  | { type: 'deleteProject'; detectedEmail?: string; projectId: string }
  | {
      type: 'moveChat';
      detectedEmail?: string;
      conversationId: string;
      projectId: string | null;
      metadata?: NativeChatMetadata;
      expectedCurrentProjectId?: string | null;
    }
  | { type: 'upsertChatRefs'; detectedEmail?: string; chats: NativeChatMetadata[] }
  | { type: 'updateUiPrefs'; detectedEmail?: string; prefs: Partial<UiPrefs> }
  | { type: 'getPrompts'; detectedEmail?: string }
  | { type: 'savePrompt'; detectedEmail?: string; prompt: Pick<Prompt, 'title' | 'content'> & { id?: string } }
  | { type: 'setPromptPinned'; detectedEmail?: string; id: string; isPinned: boolean }
  | { type: 'reorderPrompts'; detectedEmail?: string; orderedIds: string[]; pinnedGroup: boolean }
  | { type: 'deletePrompt' | 'trackPromptUsage'; detectedEmail?: string; id: string }
  | { type: 'exportBackupSnapshot'; detectedEmail?: string }
  | { type: 'restoreBackup'; detectedEmail?: string; data: unknown }
  | { type: 'getSyncStatus'; detectedEmail?: string }
  | { type: 'syncNow'; detectedEmail?: string }
  | {
      type: 'connectGoogleDrive';
      detectedEmail?: string;
      legacyDriveAction?: LegacyDriveAction;
      connectAttemptId?: string;
    }
  | { type: 'disconnectGoogleDrive'; detectedEmail?: string }
  | { type: 'getResponseFoldingState'; detectedEmail?: string }
  | { type: 'setResponseFoldingEnabled'; enabled: boolean }
  | {
      type: 'mergeResponseFolds';
      detectedEmail?: string;
      adds: string[];
      deletes: string[];
      maxRemembered: number;
    }
  | { type: 'syncIfStale'; detectedEmail?: string; bypassBackoff?: boolean };

export type BackgroundResponse =
  | {
      ok: true;
      scopeKey?: string;
      expandedProjectIds?: string[];
      shouldShowReviewPrompt?: boolean;
      state?: StoredState;
      prompts?: PromptsData;
      backupSnapshot?: { projects: unknown; prompts: unknown };
      syncStatus?: CloudSyncStatus;
      needsLegacyDriveChoice?: boolean;
      connectAttemptId?: string;
      accountEmail?: string;
      staleAttempt?: boolean;
      warning?: string;
      conflict?: boolean;
      responseFoldingEnabled?: boolean;
      foldedKeys?: string[];
    }
  | {
      ok: false;
      error: string;
      syncStatus?: CloudSyncStatus;
      needsLegacyDriveChoice?: boolean;
      connectAttemptId?: string;
      accountEmail?: string;
      staleAttempt?: boolean;
    };
