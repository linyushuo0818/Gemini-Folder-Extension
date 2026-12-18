import {
  BackgroundRequest,
  BackgroundResponse,
  ChatRef,
  DEFAULT_PROJECT_ICON_STYLE,
  NativeChatMetadata,
  Project,
  StoredState
} from '../shared/types';
import {
  createEmptyState,
  isProjectIconStyle,
  isSafeId,
  normalizeChatUrl,
  normalizeProjectsState,
  sanitizeSectionTitle,
  STORAGE_KEY
} from '../shared/storage';
import {
  createSeedData,
  normalizePromptsData,
  PROMPTS_KEY,
  PromptsData,
  sanitizePromptCategory,
  sanitizePromptShortcut,
  sanitizePromptTags
} from '../shared/prompts';
import {
  applyReviewPromptAction,
  isReviewPromptEligible,
  markReviewPromptShown,
  normalizeReviewPromptState,
  REVIEW_PROMPT_STORAGE_KEY
} from '../shared/reviewPrompt';
import { validateBackup } from '../shared/backup';
import { mergeFoldDelta, RESPONSE_FOLDS_KEY } from '../shared/responseFolding';
import { SYNC_LOCAL_META_KEY } from '../shared/sync';
import { CloudSyncManager, StorageAreaLike } from './cloudSync';
import type { GoogleDriveSyncClient } from './googleDriveSync';

export interface BackgroundServiceDeps {
  local: StorageAreaLike;
  drive?: GoogleDriveSyncClient | null;
  now?: () => number;
  randomUUID?: () => string;
  debounceMs?: number;
  staleIntervalMs?: number;
}

export interface BackgroundService {
  handleMessage: (message: BackgroundRequest) => Promise<BackgroundResponse>;
  initialize: () => Promise<void>;
  flushSync: () => Promise<void>;
  dispose: () => void;
}

export function createBackgroundService(deps: BackgroundServiceDeps): BackgroundService {
  const clockNow = deps.now ?? (() => Date.now());
  const generateId = deps.randomUUID ?? (() => crypto.randomUUID());

  let cachedState: StoredState | null = null;
  let cachedPrompts: PromptsData | null = null;
  let mutationTail: Promise<void> = Promise.resolve();
  let restoreBarrier: Promise<void> | null = null;

  // 串行化写入，避免多标签页或高频同步消息并发覆盖状态。
  function runSerialized<T>(task: () => Promise<T>): Promise<T> {
    const next = mutationTail.then(task, task);
    mutationTail = next.then(() => undefined, () => undefined);
    return next;
  }

  async function readReviewPromptStateRaw(now: number) {
    const raw = (await deps.local.get(REVIEW_PROMPT_STORAGE_KEY))[REVIEW_PROMPT_STORAGE_KEY];
    return { exists: raw !== undefined, state: normalizeReviewPromptState(raw, now) };
  }

  async function incrementReviewCoreAction() {
    try {
      const { state } = await readReviewPromptStateRaw(clockNow());
      if (state.dismissedPermanently || state.outcome !== null) return;
      await deps.local.set({
        [REVIEW_PROMPT_STORAGE_KEY]: { ...state, coreActionsCount: state.coreActionsCount + 1 }
      });
    } catch {
      // 评价提示存储不可用时，核心操作仍然成功。
    }
  }

  async function readRawLocalSnapshot() {
    const raw = await deps.local.get([STORAGE_KEY, PROMPTS_KEY]);
    const hasLocalProjects = raw[STORAGE_KEY] !== undefined;
    const hasLocalPrompts = raw[PROMPTS_KEY] !== undefined;

    let state: StoredState;
    if (cachedState) {
      state = cachedState;
    } else if (!hasLocalProjects) {
      state = createEmptyState();
    } else {
      const normalized = normalizeProjectsState(raw[STORAGE_KEY]);
      if (!normalized) throw new Error('Could not read projects data.');
      state = normalized;
      cachedState = state;
    }

    let prompts: PromptsData;
    if (cachedPrompts) {
      prompts = cachedPrompts;
    } else if (!hasLocalPrompts) {
      prompts = { prompts: {}, version: 1 };
    } else {
      const normalized = normalizePromptsData(raw[PROMPTS_KEY]);
      if (!normalized) throw new Error('Could not read prompts. Please try again.');
      prompts = normalized;
      cachedPrompts = prompts;
    }

    return { hasLocalProjects, hasLocalPrompts, state, prompts };
  }

  async function applyPulledData(next: { state?: StoredState; prompts?: PromptsData }): Promise<void> {
    const patch: Record<string, unknown> = {};
    if (next.state) patch[STORAGE_KEY] = next.state;
    if (next.prompts) patch[PROMPTS_KEY] = next.prompts;
    if (Object.keys(patch).length === 0) return;
    await deps.local.set(patch);
    if (next.state) cachedState = next.state;
    if (next.prompts) cachedPrompts = next.prompts;
  }

  const cloudSync = new CloudSyncManager({
    local: deps.local,
    drive: deps.drive ?? null,
    hooks: {
      readRawLocalSnapshot,
      applyPulledData,
      runSerialized
    },
    now: clockNow,
    randomUUID: generateId,
    debounceMs: deps.debounceMs,
    staleIntervalMs: deps.staleIntervalMs
  });

  async function loadLocalState(): Promise<StoredState> {
    if (cachedState) return cachedState;
    const raw = (await deps.local.get(STORAGE_KEY))[STORAGE_KEY];
    if (raw === undefined) {
      cachedState = createEmptyState();
      return cachedState;
    }
    const normalized = normalizeProjectsState(raw);
    if (!normalized) throw new Error('Could not read projects data.');
    cachedState = normalized;
    return cachedState;
  }

  async function loadLocalPromptsRaw(): Promise<PromptsData | null> {
    if (cachedPrompts) return cachedPrompts;
    const raw = (await deps.local.get(PROMPTS_KEY))[PROMPTS_KEY];
    if (raw === undefined) return null;
    const normalized = normalizePromptsData(raw);
    if (!normalized) throw new Error('Could not read prompts. Please try again.');
    cachedPrompts = normalized;
    return cachedPrompts;
  }

  async function getState(): Promise<StoredState> {
    return loadLocalState();
  }

  async function getPrompts(): Promise<PromptsData> {
    const existing = await loadLocalPromptsRaw();
    if (existing) return existing;

    // 仅在本地与远端均未初始化时生成默认提示词，并立即调度后台同步，避免多端重复生成。
    const seeded = createSeedData();
    await deps.local.set({ [PROMPTS_KEY]: seeded });
    cachedPrompts = seeded;
    cloudSync.scheduleImmediatePush();
    return seeded;
  }

  async function commitState(nextState: StoredState): Promise<StoredState> {
    await deps.local.set({ [STORAGE_KEY]: nextState });
    cachedState = nextState;
    return nextState;
  }

  function sanitizePinnedPromptIds(ids: unknown): string[] | undefined {
    if (!Array.isArray(ids)) return undefined;
    const cleaned = Array.from(new Set(ids.filter((id): id is string => isSafeId(id))));
    return cleaned.length > 0 ? cleaned : undefined;
  }

  function buildUpsertProjectState(state: StoredState, project: Project, updatedAt: number): StoredState {
    const exists = state.projects.some((item) => item.id === project.id);
    const pinnedPromptIds = sanitizePinnedPromptIds(project.pinnedPromptIds);
    const projects = exists
      ? state.projects.map((item) => {
          if (item.id !== project.id) return item;
          const next: Project = {
            ...item,
            name: project.name,
            icon: project.icon,
            iconStyle: project.iconStyle ?? item.iconStyle,
            color: project.color,
            useIconPalette: project.useIconPalette,
            updatedAt
          };
          if (pinnedPromptIds) next.pinnedPromptIds = pinnedPromptIds;
          else delete next.pinnedPromptIds;
          return next;
        })
      : [
          ...state.projects,
          {
            ...project,
            iconStyle: project.iconStyle ?? DEFAULT_PROJECT_ICON_STYLE,
            ...(pinnedPromptIds ? { pinnedPromptIds } : {}),
            updatedAt
          }
        ];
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
      updatedAt: existing ? (existing.projectId && metadataChanged ? Math.max(now, existing.updatedAt + 1) : existing.updatedAt) : now,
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
    const nextSectionTitle = prefs.sectionTitle !== undefined
      ? sanitizeSectionTitle(prefs.sectionTitle)
      : state.uiPrefs.sectionTitle;
    return {
      ...state,
      uiPrefs: {
        projectsCollapsed: prefs.projectsCollapsed ?? state.uiPrefs.projectsCollapsed,
        iconMotionEnabled: prefs.iconMotionEnabled ?? state.uiPrefs.iconMotionEnabled ?? true,
        ...(nextSectionTitle ? { sectionTitle: nextSectionTitle } : {})
      }
    };
  }

  async function handleMessage(message: BackgroundRequest): Promise<BackgroundResponse> {
    // 同步控制与恢复类请求走独立网络队列，不阻塞本地读写队列；仅在读写本地数据时短暂获取 runSerialized。
    switch (message.type) {
      case 'getSyncStatus': {
        await cloudSync.ensureInitialized();
        return { ok: true, syncStatus: await runSerialized(() => cloudSync.getStatus()) };
      }
      case 'syncNow': {
        const result = await cloudSync.syncNow();
        return result.ok
          ? { ok: true, syncStatus: result.status }
          : { ok: false, error: result.error ?? 'Sync failed.', syncStatus: result.status };
      }
      case 'connectGoogleDrive': {
        const result = await cloudSync.connectGoogleDrive();
        return result.ok
          ? { ok: true, syncStatus: result.status }
          : { ok: false, error: result.error ?? 'Could not connect Google Drive.', syncStatus: result.status };
      }
      case 'disconnectGoogleDrive': {
        const result = await cloudSync.disconnectGoogleDrive();
        return result.ok
          ? { ok: true, syncStatus: result.status }
          : { ok: false, error: result.error ?? 'Could not disconnect Google Drive.', syncStatus: result.status };
      }
      case 'syncIfStale': {
        await cloudSync.ensureInitialized();
        const result = await cloudSync.syncIfStale(Boolean(message.bypassBackoff));
        return result.ok
          ? { ok: true, syncStatus: result.status }
          : { ok: false, error: result.error ?? 'Sync failed.', syncStatus: result.status };
      }
      case 'restoreBackup': {
        await cloudSync.ensureInitialized();
        const { projects, prompts } = validateBackup(message.data);
        let releaseRestore!: () => void;
        const barrier = new Promise<void>((resolve) => {
          releaseRestore = resolve;
        });
        const prevBarrier = restoreBarrier;
        const nextBarrier = prevBarrier ? prevBarrier.then(() => barrier) : barrier;
        restoreBarrier = nextBarrier;
        const clearBarrier = () => {
          releaseRestore();
          if (restoreBarrier === nextBarrier) {
            restoreBarrier = null;
          }
        };

        return cloudSync.runExclusiveSync(async () => {
          try {
            const remoteSnapshot = await cloudSync.fetchRemoteSnapshotForRestore();
            await runSerialized(async () => {
              const prevState = await loadLocalState();
              const prevPrompts = await loadLocalPromptsRaw();
              const prepared = await cloudSync.prepareBackupRestore(
                prevState,
                prevPrompts,
                projects,
                prompts,
                remoteSnapshot
              );
              await deps.local.set({
                ...(prepared.projects && { [STORAGE_KEY]: prepared.projects }),
                ...(prepared.prompts && { [PROMPTS_KEY]: prepared.prompts }),
                [SYNC_LOCAL_META_KEY]: prepared.nextMeta
              });
              if (prepared.projects) cachedState = prepared.projects;
              if (prepared.prompts) cachedPrompts = prepared.prompts;
              cloudSync.commitPreparedMeta(prepared.nextMeta);
            });
          } finally {
            // 本地恢复提交或失败后立刻释放屏障，避免等待远端上传期间阻塞后续本地操作。
            clearBarrier();
          }
          const syncResult = await cloudSync.pushCurrentStateInsideSync();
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
      case 'claimReviewPrompt':
      case 'updateReviewPrompt':
        break;
      default: {
        // 正在执行备份恢复时，后续本地读写排在本地恢复提交之后，避免新写入被恢复静默覆盖并墓碑化。
        while (restoreBarrier) {
          await restoreBarrier;
        }
        // 已初始化后的纯本地只读请求直接返回；未初始化时先完成轻量初始化。
        if (!cloudSync.isInitialized()) {
          await cloudSync.ensureInitialized();
        }
        if (message.type === 'getState') {
          return { ok: true, state: await runSerialized(() => loadLocalState()) };
        }
        if (
          message.type === 'getPrompts' ||
          message.type === 'savePrompt' ||
          message.type === 'importPrompts' ||
          message.type === 'deletePrompt' ||
          message.type === 'trackPromptUsage'
        ) {
          const existing = await runSerialized(() => loadLocalPromptsRaw());
          if (message.type === 'getPrompts' && existing) {
            return { ok: true, prompts: existing };
          }
          // 新设备尚无本地提示词且正在首次连接 Drive 时，先等待远端提示词拉取完成再决定是否生成默认项。
          if (!existing && cloudSync.isConnecting()) {
            await cloudSync.waitForInitialConnect();
            if (message.type === 'getPrompts') {
              const pulled = await runSerialized(() => loadLocalPromptsRaw());
              if (pulled) return { ok: true, prompts: pulled };
            }
          }
        }
        break;
      }
    }

    return runSerialized<BackgroundResponse>(async () => {
      switch (message.type) {
        case 'claimReviewPrompt': {
          try {
            const now = clockNow();
            const { exists, state } = await readReviewPromptStateRaw(now);
            if (!exists) await deps.local.set({ [REVIEW_PROMPT_STORAGE_KEY]: state });
            const snapshot = await readRawLocalSnapshot();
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
              assignedChatCount: Object.values(snapshot.state.chatIndex).filter(chat => chat.projectId).length,
              promptUsageCount: Object.values(snapshot.prompts.prompts)
                .reduce((total, prompt) => total + (prompt.usageCount > 0 ? prompt.usageCount : 0), 0)
            };
            if (!isReviewPromptEligible(state, signals, now)) return { ok: true, shouldShowReviewPrompt: false };
            await deps.local.set({ [REVIEW_PROMPT_STORAGE_KEY]: markReviewPromptShown(state, now) });
            return { ok: true, shouldShowReviewPrompt: true };
          } catch {
            return { ok: false, error: 'Review prompt storage unavailable.' };
          }
        }
        case 'updateReviewPrompt': {
          try {
            const now = clockNow();
            const { state } = await readReviewPromptStateRaw(now);
            const next = applyReviewPromptAction(state, message.action, Boolean(message.permanent), now);
            await deps.local.set({ [REVIEW_PROMPT_STORAGE_KEY]: next });
            return { ok: true };
          } catch {
            return { ok: false, error: 'Review prompt storage unavailable.' };
          }
        }
        case 'mergeResponseFolds': {
          try {
            const raw = (await deps.local.get(RESPONSE_FOLDS_KEY))[RESPONSE_FOLDS_KEY];
            const persistedKeys = raw && typeof raw === 'object'
              ? Object.keys(raw as Record<string, unknown>).filter(Boolean)
              : [];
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
            await deps.local.set({ [RESPONSE_FOLDS_KEY]: payload });
            return { ok: true, foldedKeys: mergedKeys };
          } catch {
            return { ok: false, error: 'Could not save response fold state.' };
          }
        }
        case 'getPrompts':
          return { ok: true, prompts: await getPrompts() };
        case 'importPrompts': {
          const current = await getPrompts();
          const prompts = { ...current.prompts };
          const existingKeys = new Set(
            Object.values(prompts).map((p) => `${p.title.trim().toLowerCase()} ${p.content.trim()}`)
          );
          let importedCount = 0;
          const baseNow = clockNow();
          for (const item of message.prompts || []) {
            const title = (item.title || '').trim();
            const content = (item.content || '').trim();
            if (!title || !content) continue;
            const dedupeKey = `${title.toLowerCase()} ${content}`;
            if (existingKeys.has(dedupeKey)) continue;
            existingKeys.add(dedupeKey);
            const id = generateId();
            const updatedAt = await cloudSync.recordPromptAlive(id, baseNow + importedCount);
            const category = sanitizePromptCategory(item.category);
            const tags = sanitizePromptTags(item.tags);
            const shortcut = sanitizePromptShortcut(item.shortcut);
            prompts[id] = {
              id,
              title,
              content,
              ...(category ? { category } : {}),
              ...(tags ? { tags } : {}),
              ...(item.isFavorite ? { isFavorite: true } : {}),
              ...(shortcut ? { shortcut } : {}),
              createdAt: updatedAt,
              updatedAt,
              usageCount: 0,
              lastUsedAt: 0
            };
            importedCount += 1;
          }
          if (importedCount > 0) {
            const next = { ...current, prompts };
            await deps.local.set({ [PROMPTS_KEY]: next });
            cachedPrompts = next;
            cloudSync.scheduleImmediatePush();
          }
          return { ok: true, importedCount };
        }
        case 'savePrompt':
        case 'deletePrompt':
        case 'trackPromptUsage': {
          const current = await getPrompts();
          const prompts = { ...current.prompts };
          const id = message.type === 'savePrompt'
            ? message.prompt.id ?? generateId()
            : message.id;
          if (!isSafeId(id)) return { ok: false, error: 'Invalid prompt ID.' };
          const existing = prompts[id];
          const now = clockNow();
          if (message.type === 'savePrompt') {
            const { title, content } = message.prompt;
            if (!title.trim() || !content.trim()) return { ok: false, error: 'Name and content are required.' };
            if (message.prompt.id && !existing) return { ok: false, error: 'This prompt was removed in another tab.' };
            const baseNow = existing ? Math.max(now, existing.updatedAt + 1) : now;
            const updatedAt = await cloudSync.recordPromptAlive(id, baseNow);
            const category = message.prompt.category !== undefined
              ? sanitizePromptCategory(message.prompt.category)
              : existing?.category;
            const tags = message.prompt.tags !== undefined
              ? sanitizePromptTags(message.prompt.tags)
              : existing?.tags;
            const shortcut = message.prompt.shortcut !== undefined
              ? sanitizePromptShortcut(message.prompt.shortcut)
              : existing?.shortcut;
            const isFavorite = message.prompt.isFavorite !== undefined
              ? (message.prompt.isFavorite ? true : undefined)
              : existing?.isFavorite;
            prompts[id] = {
              id,
              title,
              content,
              ...(category ? { category } : {}),
              ...(tags ? { tags } : {}),
              ...(isFavorite ? { isFavorite } : {}),
              ...(shortcut ? { shortcut } : {}),
              updatedAt,
              createdAt: existing?.createdAt ?? updatedAt,
              usageCount: existing?.usageCount ?? 0,
              lastUsedAt: existing?.lastUsedAt ?? 0
            };
          } else {
            if (!existing) return { ok: true };
            if (message.type === 'deletePrompt') {
              delete prompts[id];
              await cloudSync.recordPromptDeleted(id, existing.updatedAt);
            } else {
              prompts[id] = { ...existing, usageCount: existing.usageCount + 1, lastUsedAt: now };
            }
          }
          const next = { ...current, prompts };
          await deps.local.set({ [PROMPTS_KEY]: next });
          cachedPrompts = next;
          if (message.type === 'trackPromptUsage') {
            await incrementReviewCoreAction();
          } else {
            cloudSync.scheduleImmediatePush();
          }
          return { ok: true };
        }
      }

      const state = await getState();
      switch (message.type) {
        case 'upsertProject': {
          if (message.project.iconStyle !== undefined && !isProjectIconStyle(message.project.iconStyle)) {
            return { ok: false, error: 'Invalid project icon style.' };
          }
          const existingProject = state.projects.find((item) => item.id === message.project.id);
          if (message.editing && !existingProject) {
            return { ok: false, error: 'Project not found' };
          }
          const baseNow = existingProject ? Math.max(clockNow(), existingProject.updatedAt + 1) : clockNow();
          const updatedAt = await cloudSync.recordProjectAlive(message.project.id, baseNow);
          const nextState = await commitState(buildUpsertProjectState(state, message.project, updatedAt));
          if (!message.editing) await incrementReviewCoreAction();
          cloudSync.scheduleImmediatePush();
          return { ok: true, state: nextState };
        }
        case 'setProjectPinned': {
          const project = state.projects.find((item) => item.id === message.projectId);
          if (!project) return { ok: false, error: 'Project not found' };
          const updatedAt = Math.max(clockNow(), project.updatedAt + 1);
          const nextState = await commitState({
            ...state,
            projects: state.projects.map((item) =>
              item.id === project.id
                ? { ...item, isPinned: message.isPinned, updatedAt }
                : item
            )
          });
          cloudSync.scheduleImmediatePush();
          return { ok: true, state: nextState };
        }
        case 'reorderProjects': {
          const orderMap = new Map<string, number>();
          if (Array.isArray(message.orderedIds)) {
            message.orderedIds.forEach((id) => {
              if (isSafeId(id) && !orderMap.has(id)) orderMap.set(id, orderMap.size);
            });
          }
          let nextSort = orderMap.size;
          const now = clockNow();
          let changed = false;
          const nextProjects = state.projects.map((item) => {
            const targetIndex = orderMap.get(item.id) ?? nextSort++;
            if (targetIndex === item.sortIndex) return item;
            changed = true;
            return {
              ...item,
              sortIndex: targetIndex,
              updatedAt: Math.max(now, item.updatedAt + 1)
            };
          });
          if (!changed) return { ok: true, state };
          const nextState = await commitState({ ...state, projects: nextProjects });
          cloudSync.scheduleImmediatePush();
          return { ok: true, state: nextState };
        }
        case 'deleteProject': {
          const target = state.projects.find((item) => item.id === message.projectId);
          const nextState = await commitState(buildDeleteProjectState(state, message.projectId));
          if (target) {
            await cloudSync.recordProjectDeleted(message.projectId, target.updatedAt);
            cloudSync.scheduleImmediatePush();
          }
          return { ok: true, state: nextState };
        }
        case 'moveChat': {
          const { conversationId, projectId, metadata, expectedCurrentProjectId } = message;
          if (!isSafeId(conversationId) ||
              (projectId !== null && !state.projects.some((item) => item.id === projectId))) {
            return { ok: false, error: 'Chat or destination project is unavailable.' };
          }
          const now = clockNow();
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
              await cloudSync.recordChatUnassigned(conversationId, updatedAt);
            }
          } else {
            const baseNow = existing ? Math.max(now, existing.updatedAt + 1) : now;
            updatedAt = await cloudSync.recordChatAssigned(conversationId, baseNow);
          }

          const nextState = await commitState({
            ...state,
            chatIndex: {
              ...state.chatIndex,
              [conversationId]: { ...chat, projectId, updatedAt }
            }
          });
          if (projectId !== null) await incrementReviewCoreAction();
          cloudSync.scheduleImmediatePush();
          return { ok: true, state: nextState };
        }
        case 'batchMoveChats': {
          const { conversationIds, projectId } = message;
          if (projectId !== null && !state.projects.some((item) => item.id === projectId)) {
            return { ok: false, error: 'Destination project is unavailable.' };
          }
          const uniqueIds = Array.isArray(conversationIds)
            ? Array.from(new Set(conversationIds.filter((id): id is string => isSafeId(id))))
            : [];
          if (uniqueIds.length === 0) return { ok: true, state };
          const now = clockNow();
          const nextChatIndex: Record<string, ChatRef> = { ...state.chatIndex };
          let changed = false;
          for (const conversationId of uniqueIds) {
            const existing = nextChatIndex[conversationId];
            if (!existing) continue;
            if ((existing.projectId ?? null) === projectId) continue;
            let updatedAt = now;
            if (projectId === null) {
              if (existing.projectId) {
                updatedAt = Math.max(now, existing.updatedAt);
                await cloudSync.recordChatUnassigned(conversationId, updatedAt);
              }
            } else {
              const baseNow = Math.max(now, existing.updatedAt + 1);
              updatedAt = await cloudSync.recordChatAssigned(conversationId, baseNow);
            }
            nextChatIndex[conversationId] = { ...existing, projectId, updatedAt };
            changed = true;
          }
          if (!changed) return { ok: true, state };
          const nextState = await commitState({ ...state, chatIndex: nextChatIndex });
          if (projectId !== null) await incrementReviewCoreAction();
          cloudSync.scheduleImmediatePush();
          return { ok: true, state: nextState };
        }
        case 'upsertChatRefs': {
          const { nextState, assignedChanged } = buildUpsertChatRefsState(state, message.chats, clockNow());
          const committed = nextState === state ? state : await commitState(nextState);
          if (assignedChanged) {
            cloudSync.scheduleDebouncedPush();
          }
          return { ok: true, state: committed };
        }
        case 'updateUiPrefs': {
          const nextState = await commitState(buildUpdateUiPrefsState(state, message.prefs));
          return { ok: true, state: nextState };
        }
        default:
          return { ok: false, error: 'Unknown message type' };
      }
    });
  }

  return {
    handleMessage,
    initialize: () => cloudSync.ensureInitialized(),
    flushSync: () => cloudSync.flushSync(),
    dispose: () => cloudSync.dispose()
  };
}
