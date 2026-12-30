import { ChatRef, Project } from '../shared/types';

export interface PendingPinOverlay {
  token: number;
  isPinned: boolean;
}

export interface PendingProjectOrderOverlay {
  token: number;
  orderedIds: string[];
}

export interface PendingChatMoveOverlay {
  token: number;
  projectId: string | null;
  fallbackChat: ChatRef;
}

function applyOptimisticGroupOrder(group: Project[], requestedIds: string[], seen: Set<string>): Project[] {
  const byId = new Map(group.map((project) => [project.id, project]));
  const ordered: Project[] = [];
  for (const id of requestedIds) {
    const project = byId.get(id);
    if (project) ordered.push(project);
  }
  for (const project of group) {
    if (!seen.has(project.id)) ordered.push(project);
  }
  return ordered.map((project, index) =>
    project.sortIndex === index ? project : { ...project, sortIndex: index }
  );
}

// 将已落盘快照与未完成乐观操作分离，避免较早写入的 storage.onChanged 把后续快速操作拉回旧态。
export function projectOptimisticState(
  committedProjects: Project[],
  committedChatIndex: Map<string, ChatRef>,
  pendingPins: Map<string, PendingPinOverlay>,
  pendingMoves: Map<string, PendingChatMoveOverlay>,
  pendingOrder: PendingProjectOrderOverlay | null = null
): { projects: Project[]; chatIndex: Map<string, ChatRef> } {
  const pinnedAdjusted = pendingPins.size === 0
    ? committedProjects
    : committedProjects.map((project) => {
        const pending = pendingPins.get(project.id);
        if (!pending || (project.isPinned === true) === pending.isPinned) return project;
        return { ...project, isPinned: pending.isPinned };
      });

  let projects = pinnedAdjusted;
  if (pendingOrder && pendingOrder.orderedIds.length > 0 && pinnedAdjusted.length > 1) {
    const existingIds = new Set(pinnedAdjusted.map((project) => project.id));
    const requestedIds: string[] = [];
    const seen = new Set<string>();
    for (const id of pendingOrder.orderedIds) {
      if (!existingIds.has(id) || seen.has(id)) continue;
      seen.add(id);
      requestedIds.push(id);
    }
    const pinnedGroup = pinnedAdjusted
      .filter((project) => project.isPinned === true)
      .sort((a, b) => a.sortIndex - b.sortIndex);
    const unpinnedGroup = pinnedAdjusted
      .filter((project) => project.isPinned !== true)
      .sort((a, b) => a.sortIndex - b.sortIndex);
    projects = [
      ...applyOptimisticGroupOrder(pinnedGroup, requestedIds, seen),
      ...applyOptimisticGroupOrder(unpinnedGroup, requestedIds, seen)
    ];
  }

  const chatIndex = new Map<string, ChatRef>(committedChatIndex);
  for (const [conversationId, pending] of pendingMoves.entries()) {
    const base = chatIndex.get(conversationId) ?? pending.fallbackChat;
    chatIndex.set(conversationId, {
      ...base,
      projectId: pending.projectId,
      updatedAt: Math.max(base.updatedAt, pending.fallbackChat.updatedAt)
    });
  }

  return { projects, chatIndex };
}
