export interface DraggedChat {
  conversationId: string;
  sourceProjectId: string | null;
}

export interface DraggedProject {
  projectId: string;
  isPinned: boolean;
}

// HTML5 拖拽在 dragover 阶段限制读取 dataTransfer.getData，使用内存态跨 Shadow DOM 校验合法性。
let activeDraggedChat: DraggedChat | null = null;
let activeDraggedProject: DraggedProject | null = null;

export function setActiveDraggedChat(chat: DraggedChat | null): void {
  if (chat) activeDraggedProject = null;
  activeDraggedChat = chat;
}

export function getActiveDraggedChat(): DraggedChat | null {
  return activeDraggedChat;
}

export function clearActiveDraggedChat(): void {
  activeDraggedChat = null;
}

export function setActiveDraggedProject(project: DraggedProject | null): void {
  if (project) activeDraggedChat = null;
  activeDraggedProject = project;
}

export function getActiveDraggedProject(): DraggedProject | null {
  return activeDraggedProject;
}

export function clearActiveDraggedProject(): void {
  activeDraggedProject = null;
}
