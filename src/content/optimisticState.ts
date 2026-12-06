import { ChatRef, Project } from '../shared/types';

export interface PendingPinOverlay {
  token: number;
  isPinned: boolean;
}

export interface PendingChatMoveOverlay {
  token: number;
  projectId: string | null;
  fallbackChat: ChatRef;
}

// 将已落盘快照与未完成乐观操作分离，避免较早写入的 storage.onChanged 把后续快速操作拉回旧态。
export function projectOptimisticState(
  committedProjects: Project[],
  committedChatIndex: Map<string, ChatRef>,
  pendingPins: Map<string, PendingPinOverlay>,
  pendingMoves: Map<string, PendingChatMoveOverlay>
): { projects: Project[]; chatIndex: Map<string, ChatRef> } {
  const projects = pendingPins.size === 0
    ? committedProjects
    : committedProjects.map((project) => {
        const pending = pendingPins.get(project.id);
        if (!pending || (project.isPinned === true) === pending.isPinned) return project;
        return { ...project, isPinned: pending.isPinned };
      });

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
