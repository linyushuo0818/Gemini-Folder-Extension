import {
  findChatRowElement,
  findChatsSection,
  getConversationId,
  getConversationIdFromChatRow
} from '../dom/anchors';
import {
  clearActiveDraggedChat,
  clearActiveDraggedProject,
  getActiveDraggedChat,
  getActiveDraggedProject,
  setActiveDraggedChat
} from '../dom/dragState';
import type { ToastAction } from '../ui/projectsPanel';

export const DRAG_SOURCE_ATTR = 'data-gp-drag-source';
export const DROP_UNASSIGN_ATTR = 'data-gp-drop-unassign';

export interface DragCoordinatorDeps {
  doc: Document;
  win: Window;
  signal: AbortSignal;
  getSidebarRoot: () => HTMLElement | null;
  getChatsList: () => HTMLElement | null;
  clearPanelDragFeedback: () => void;
  showToast: (message: string, action?: ToastAction) => void;
  onUnassignChat: (conversationId: string, previousProjectId: string) => void;
  canDragNativeChat?: (conversationId: string, link: HTMLAnchorElement | null) => boolean;
  canUnassignChat?: () => boolean;
}

export interface DragCoordinator {
  clearDragFeedback(): void;
  dispose(): void;
}

export function createDragCoordinator(deps: DragCoordinatorDeps): DragCoordinator {
  const { doc, win, signal } = deps;
  let unassignZone: HTMLElement | null = null;
  let nativeDragSource: HTMLElement | null = null;

  function clearUnassignHighlight() {
    unassignZone?.removeAttribute(DROP_UNASSIGN_ATTR);
    unassignZone = null;
  }

  function clearDragFeedback() {
    clearUnassignHighlight();
    nativeDragSource?.removeAttribute(DRAG_SOURCE_ATTR);
    nativeDragSource = null;
    deps.clearPanelDragFeedback();
    clearActiveDraggedChat();
    clearActiveDraggedProject();
  }

  function findUnassignZone(target: EventTarget | null): HTMLElement | null {
    const sidebarRoot = deps.getSidebarRoot();
    const chatsList = deps.getChatsList();
    if (!(target instanceof Element) || !sidebarRoot?.contains(target) || target.closest('#gemini-projects-host')) {
      return null;
    }
    if (chatsList?.contains(target)) return chatsList;
    const all = target.closest<HTMLElement>('.chat-history');
    if (all && sidebarRoot.contains(all)) return all;
    // 新版 All 分区折起或未加载对话链接时 chatsList 可能为空，直接复用 All 分区锚点判定放置区域。
    const chatsAnchor = findChatsSection(sidebarRoot);
    if (chatsAnchor) {
      const anchorSection = chatsAnchor.closest<HTMLElement>('section');
      const zone = anchorSection && sidebarRoot.contains(anchorSection) ? anchorSection : chatsAnchor;
      if (zone.contains(target)) return zone;
    }
    return null;
  }

  doc.addEventListener('dragstart', (event) => {
    const chatsList = deps.getChatsList();
    if (!chatsList) return;
    const target = event.target as HTMLElement | null;
    if (!target || target.closest('#gemini-projects-host')) return;
    if (!chatsList.contains(target)) return;

    const link = target.closest<HTMLAnchorElement>('a[href]') || target.querySelector<HTMLAnchorElement>('a[href]');
    const row = findChatRowElement(link || target, chatsList);
    const conversationId = (link?.href ? getConversationId(link.href) : null) || getConversationIdFromChatRow(row);
    if (!conversationId) return;
    if (deps.canDragNativeChat && !deps.canDragNativeChat(conversationId, link)) return;

    clearDragFeedback();
    setActiveDraggedChat({ conversationId, sourceProjectId: null });
    nativeDragSource = row ?? link;
    nativeDragSource?.setAttribute(DRAG_SOURCE_ATTR, 'true');
    if (event.dataTransfer) {
      event.dataTransfer.setData('application/x-gemini-chat-id', conversationId);
      event.dataTransfer.effectAllowed = 'move';
    }
  }, { signal });

  doc.addEventListener('dragover', (event) => {
    const allowed = !deps.canUnassignChat || deps.canUnassignChat();
    const zone = allowed && getActiveDraggedChat()?.sourceProjectId ? findUnassignZone(event.target) : null;
    if (zone !== unassignZone) {
      clearUnassignHighlight();
      unassignZone = zone;
      zone?.setAttribute(DROP_UNASSIGN_ATTR, 'true');
    }
    if (zone) {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    }
  }, { signal });

  doc.addEventListener('dragleave', (event) => {
    if (findUnassignZone(event.relatedTarget) !== unassignZone) clearUnassignHighlight();
  }, { signal });

  doc.addEventListener('drop', (event) => {
    const dragged = getActiveDraggedChat();
    const zone = findUnassignZone(event.target);
    clearDragFeedback();
    if (!dragged?.sourceProjectId || !zone) return;
    if (deps.canUnassignChat && !deps.canUnassignChat()) return;

    event.preventDefault();
    deps.onUnassignChat(dragged.conversationId, dragged.sourceProjectId);
  }, { signal });

  doc.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && (getActiveDraggedChat() || getActiveDraggedProject())) clearDragFeedback();
  }, { capture: true, signal });
  doc.addEventListener('dragend', clearDragFeedback, { signal });
  win.addEventListener('blur', clearDragFeedback, { signal });

  return {
    clearDragFeedback,
    dispose: clearDragFeedback
  };
}
