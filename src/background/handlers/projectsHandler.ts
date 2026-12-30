import {
  BackgroundRequest,
  BackgroundResponse,
  ChatRef,
  DEFAULT_PROJECT_ICON_STYLE,
  NativeChatMetadata,
  Project,
  StoredState
} from '../../shared/types';
import { isProjectIconStyle, isSafeId, normalizeChatUrl } from '../../shared/storage';
import type { BackgroundHandlerContext } from './context';

export type ProjectsBackgroundRequest = Extract<
  BackgroundRequest,
  {
    type:
      | 'getState'
      | 'upsertProject'
      | 'setProjectPinned'
      | 'reorderProjects'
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

function reorderProjectGroup(
  currentGroup: Project[],
  requestedIds: string[],
  seen: Set<string>,
  now: number
): { projects: Project[]; changed: boolean } {
  const groupById = new Map(currentGroup.map((project) => [project.id, project]));
  const ordered: Project[] = [];
  for (const id of requestedIds) {
    const project = groupById.get(id);
    if (project) ordered.push(project);
  }
  for (const project of currentGroup) {
    if (!seen.has(project.id)) ordered.push(project);
  }

  const orderUnchanged = ordered.every((project, index) => project.id === currentGroup[index].id);
  const strictlyAscending = ordered.every(
    (project, index) => index === 0 || ordered[index - 1].sortIndex < project.sortIndex
  );
  if (orderUnchanged && strictlyAscending) {
    return { projects: ordered, changed: false };
  }

  let changed = false;
  const projects = ordered.map((project, index) => {
    if (project.sortIndex === index) return project;
    changed = true;
    return {
      ...project,
      sortIndex: index,
      updatedAt: Math.max(now, project.updatedAt + 1)
    };
  });
  return { projects, changed };
}

function buildReorderProjectsState(
  state: StoredState,
  orderedIds: string[],
  now: number
): { nextState: StoredState; changed: boolean } {
  const existingIds = new Set(state.projects.map((project) => project.id));
  const requestedIds: string[] = [];
  const seen = new Set<string>();
  for (const id of orderedIds) {
    if (typeof id !== 'string' || !existingIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    requestedIds.push(id);
  }

  // 保持置顶与普通分组边界，避免重排跨组或丢失未出现在请求列表中的项目。
  const currentPinned = state.projects
    .filter((project) => project.isPinned === true)
    .sort((a, b) => a.sortIndex - b.sortIndex);
  const currentUnpinned = state.projects
    .filter((project) => project.isPinned !== true)
    .sort((a, b) => a.sortIndex - b.sortIndex);

  const pinned = reorderProjectGroup(currentPinned, requestedIds, seen, now);
  const unpinned = reorderProjectGroup(currentUnpinned, requestedIds, seen, now);
  const changed = pinned.changed || unpinned.changed;
  if (!changed) return { nextState: state, changed: false };

  return {
    nextState: {
      ...state,
      projects: [...pinned.projects, ...unpinned.projects]
    },
    changed: true
  };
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

  return ctx.runSerialized<BackgroundResponse>(async () => {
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
        if (!message.editing) await ctx.incrementReviewCoreAction();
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
      case 'reorderProjects': {
        if (!Array.isArray(message.orderedIds)) {
          return { ok: false, error: 'Invalid project order.' };
        }
        const { nextState, changed } = buildReorderProjectsState(state, message.orderedIds, ctx.clockNow());
        if (!changed) return { ok: true, state };
        const committed = await ctx.commitState(nextState);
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
        if (projectId !== null) await ctx.incrementReviewCoreAction();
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
}
