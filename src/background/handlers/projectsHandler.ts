import {
  BackgroundRequest,
  BackgroundResponse,
  ChatRef,
  DEFAULT_PROJECT_ICON_STYLE,
  NativeChatMetadata,
  Project,
  StoredState
} from '../../shared/types';
import { applyRelativeProjectReorder } from '../../shared/projectOrder';
import { isProjectIconStyle, isSafeId, normalizeChatUrl } from '../../shared/storage';
import type { BackgroundHandlerContext } from './context';

export type ProjectsBackgroundRequest = Extract<
  BackgroundRequest,
  {
    type:
      | 'getState'
      | 'upsertProject'
      | 'setProjectPinned'
      | 'reorderProject'
      | 'deleteProject'
      | 'moveChat'
      | 'upsertChatRefs'
      | 'updateUiPrefs';
  }
>;

function buildUpsertProjectState(state: StoredState, project: Project, updatedAt: number): StoredState {
  const exists = state.projects.some((item) => item.id === project.id);
  const projects = exists
    ? state.projects.map((item) =>
        item.id === project.id
          ? {
              ...item,
              name: project.name,
              icon: project.icon,
              iconStyle: project.iconStyle ?? item.iconStyle,
              color: project.color,
              useIconPalette: project.useIconPalette,
              updatedAt
            }
          : item
      )
    : [...state.projects, { ...project, iconStyle: project.iconStyle ?? DEFAULT_PROJECT_ICON_STYLE, updatedAt }];
  return { ...state, projects };
}

function buildDeleteProjectState(state: StoredState, projectId: string): StoredState {
  const projects = state.projects.filter((item) => item.id !== projectId);
  const chatIndex: Record<string, ChatRef> = {};
  for (const [key, chat] of Object.entries(state.chatIndex)) {
    chatIndex[key] = chat.projectId === projectId ? { ...chat, projectId: null } : chat;
  }
  return { ...state, projects, chatIndex };
}

function mergeNativeMetadata(existing: ChatRef | undefined, chat: NativeChatMetadata, now: number): ChatRef {
  // 原生历史扫描只拥有标题和 URL，项目归属由后台维护；已归属聊天标题或链接变更时刷新更新时间以触发防抖同步。
  const nextTitle = chat.title || existing?.title || '';
  const nextUrl = normalizeChatUrl(chat.lastUrl, chat.conversationId) ?? existing?.lastUrl;
  const metadataChanged = existing !== undefined && (existing.title !== nextTitle || existing.lastUrl !== nextUrl);
  return {
    conversationId: chat.conversationId,
    title: nextTitle,
    isPinned: existing?.isPinned ?? false,
    projectId: existing?.projectId ?? null,
    updatedAt: existing
      ? (existing.projectId && metadataChanged ? Math.max(now, existing.updatedAt + 1) : existing.updatedAt)
      : now,
    lastUrl: nextUrl
  };
}

function buildUpsertChatRefsState(
  state: StoredState,
  chats: NativeChatMetadata[],
  now: number
): { nextState: StoredState; assignedChanged: boolean } {
  const chatIndex: Record<string, ChatRef> = { ...state.chatIndex };
  let changed = false;
  let assignedChanged = false;
  for (const chat of chats) {
    if (!isSafeId(chat.conversationId)) continue;
    const existing = chatIndex[chat.conversationId];
    const next = mergeNativeMetadata(existing, chat, now);
    if (existing?.title === next.title && existing.lastUrl === next.lastUrl) continue;
    chatIndex[chat.conversationId] = next;
    changed = true;
    if (next.projectId) assignedChanged = true;
  }
  return { nextState: changed ? { ...state, chatIndex } : state, assignedChanged };
}

function buildUpdateUiPrefsState(state: StoredState, prefs: Partial<StoredState['uiPrefs']>): StoredState {
  return {
    ...state,
    uiPrefs: {
      projectsCollapsed: prefs.projectsCollapsed ?? state.uiPrefs.projectsCollapsed,
      iconMotionEnabled: prefs.iconMotionEnabled ?? state.uiPrefs.iconMotionEnabled ?? true
    }
  };
}

export async function handleProjectsRequest(
  ctx: BackgroundHandlerContext,
  message: ProjectsBackgroundRequest
): Promise<BackgroundResponse> {
  await ctx.waitRestoreBarrier();
  if (!ctx.cloudSync.isInitialized()) {
    await ctx.cloudSync.ensureInitialized();
  }
  if (message.type === 'getState') {
    return { ok: true, state: await ctx.runSerialized(() => ctx.loadLocalState()) };
  }

  let shouldCountReviewAction = false;
  const response = await ctx.runSerialized<BackgroundResponse>(async () => {
    const state = await ctx.loadLocalState();
    switch (message.type) {
      case 'upsertProject': {
        if (message.project.iconStyle !== undefined && !isProjectIconStyle(message.project.iconStyle)) {
          return { ok: false, error: 'Invalid project icon style.' };
        }
        const existingProject = state.projects.find((item) => item.id === message.project.id);
        if (message.editing && !existingProject) {
          return { ok: false, error: 'Project not found' };
        }
        const baseNow = existingProject ? Math.max(ctx.clockNow(), existingProject.updatedAt + 1) : ctx.clockNow();
        const updatedAt = await ctx.cloudSync.recordProjectAlive(message.project.id, baseNow);
        const nextState = await ctx.commitState(buildUpsertProjectState(state, message.project, updatedAt));
        if (!message.editing) shouldCountReviewAction = true;
        ctx.cloudSync.scheduleImmediatePush();
        return { ok: true, state: nextState };
      }
      case 'setProjectPinned': {
        const project = state.projects.find((item) => item.id === message.projectId);
        if (!project) return { ok: false, error: 'Project not found' };
        const updatedAt = Math.max(ctx.clockNow(), project.updatedAt + 1);
        const nextState = await ctx.commitState({
          ...state,
          projects: state.projects.map((item) =>
            item.id === project.id
              ? { ...item, isPinned: message.isPinned, updatedAt }
              : item
          )
        });
        ctx.cloudSync.scheduleImmediatePush();
        return { ok: true, state: nextState };
      }
      case 'reorderProject': {
        if (
          !isSafeId(message.projectId) ||
          !isSafeId(message.targetProjectId) ||
          (message.position !== 'before' && message.position !== 'after') ||
          typeof message.pinnedGroup !== 'boolean'
        ) {
          return { ok: false, error: 'Invalid project order.' };
        }
        const { projects, changed } = applyRelativeProjectReorder(
          state.projects,
          {
            projectId: message.projectId,
            targetProjectId: message.targetProjectId,
            position: message.position,
            pinnedGroup: message.pinnedGroup
          },
          ctx.clockNow()
        );
        if (!changed) return { ok: true, state };
        const committed = await ctx.commitState({ ...state, projects });
        ctx.cloudSync.scheduleImmediatePush();
        return { ok: true, state: committed };
      }
      case 'deleteProject': {
        const target = state.projects.find((item) => item.id === message.projectId);
        const nextState = await ctx.commitState(buildDeleteProjectState(state, message.projectId));
        if (target) {
          await ctx.cloudSync.recordProjectDeleted(message.projectId, target.updatedAt);
          ctx.cloudSync.scheduleImmediatePush();
        }
        return { ok: true, state: nextState };
      }
      case 'moveChat': {
        const { conversationId, projectId, metadata, expectedCurrentProjectId } = message;
        if (!isSafeId(conversationId) ||
            (projectId !== null && !state.projects.some((item) => item.id === projectId))) {
          return { ok: false, error: 'Chat or destination project is unavailable.' };
        }
        const now = ctx.clockNow();
        const existing = state.chatIndex[conversationId];
        // Undo 等条件写入在后台串行队列内原子校验当前归属，防止跨标签页并发移动后被旧 Undo 覆盖。
        if (expectedCurrentProjectId !== undefined) {
          const currentProjectId = existing?.projectId ?? null;
          if (currentProjectId !== expectedCurrentProjectId) {
            return { ok: true, state, conflict: true };
          }
        }
        const chat = mergeNativeMetadata(
          existing,
          metadata ? { ...metadata, conversationId } : { conversationId, title: '' },
          now
        );
        if (!existing && !chat.lastUrl) return { ok: false, error: 'Chat is unavailable.' };

        let updatedAt = now;
        if (projectId === null) {
          if (existing?.projectId) {
            updatedAt = Math.max(now, existing.updatedAt);
            await ctx.cloudSync.recordChatUnassigned(conversationId, updatedAt);
          }
        } else {
          const baseNow = existing ? Math.max(now, existing.updatedAt + 1) : now;
          updatedAt = await ctx.cloudSync.recordChatAssigned(conversationId, baseNow);
        }

        const nextState = await ctx.commitState({
          ...state,
          chatIndex: {
            ...state.chatIndex,
            [conversationId]: { ...chat, projectId, updatedAt }
          }
        });
        if (projectId !== null) shouldCountReviewAction = true;
        ctx.cloudSync.scheduleImmediatePush();
        return { ok: true, state: nextState };
      }
      case 'upsertChatRefs': {
        const { nextState, assignedChanged } = buildUpsertChatRefsState(state, message.chats, ctx.clockNow());
        const committed = nextState === state ? state : await ctx.commitState(nextState);
        if (assignedChanged) {
          ctx.cloudSync.scheduleDebouncedPush();
        }
        return { ok: true, state: committed };
      }
      case 'updateUiPrefs': {
        const nextState = await ctx.commitState(buildUpdateUiPrefsState(state, message.prefs));
        return { ok: true, state: nextState };
      }
    }
  });
  // 释放作用域写队列后再更新全局评价计数，避免与全局 review 队列交叉持锁。
  if (shouldCountReviewAction) await ctx.incrementReviewCoreAction();
  return response;
}
