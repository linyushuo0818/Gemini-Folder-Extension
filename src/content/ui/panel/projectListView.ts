import type { CloudSyncStatus } from '../../../shared/sync';
import type { ChatRef, Project, RuntimeState } from '../../../shared/types';
import { renderIconSvg } from '../icons';
import { MOTION_EASE, shouldAnimateMotion } from '../motion';
import { renderProjectPin, sortedProjects } from '../projectList';
import { renderUiIcon } from '../uiIcons';
import { PROJECT_COLLAPSE_ANIMATION_MS } from './panelStyles';
import { getSyncWarningTitle } from './sectionMenu';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/`/g, '&#96;');
}

function getProjectAccentColor(project: Project): string {
  const color = project.color || '';
  if (/^#[0-9a-f]{3,8}$/i.test(color) && color.toLowerCase() !== '#1f1f1f') {
    return color;
  }
  return 'var(--gp-fg-muted)';
}

export function prepareProjectRows(state: RuntimeState) {
  const groups = new Map<string, ChatRef[]>();
  for (const chat of state.chatIndex.values()) {
    if (!chat.projectId) continue;
    const group = groups.get(chat.projectId);
    if (group) group.push(chat);
    else groups.set(chat.projectId, [chat]);
  }

  return sortedProjects(state.projects).map(project => {
    const group = groups.get(project.id) ?? [];
    const pinned = project.isPinned === true;
    const count = group.length;
    const hasUnread = group.some(
      (chat) => chat.conversationId !== state.activeConversationId && state.unreadConversationIds.has(chat.conversationId)
    );
    const headerKey = JSON.stringify([project.name, project.icon, project.iconStyle, project.color, pinned, count]);
    const chats = state.expandedProjectIds.has(project.id)
      ? group.sort((a, b) => b.updatedAt - a.updatedAt).map(chat => {
          const unread = chat.conversationId !== state.activeConversationId && state.unreadConversationIds.has(chat.conversationId);
          return { conversationId: chat.conversationId, title: chat.title, lastUrl: chat.lastUrl, unread };
        })
      : null;
    const activeIndex = chats?.findIndex(chat => chat.conversationId === state.activeConversationId) ?? -1;
    const chatKey = chats && JSON.stringify(chats.map(({ conversationId, title, lastUrl }) => [conversationId, title, lastUrl]));
    const unreadKey = chats && JSON.stringify(chats.filter(chat => chat.unread).map(chat => chat.conversationId));
    return { project, pinned, count, hasUnread, headerKey, chats, activeIndex, chatKey, unreadKey };
  });
}

export type ProjectRow = ReturnType<typeof prepareProjectRows>[number];

type RenderedProject = Pick<ProjectRow, 'pinned' | 'hasUnread' | 'headerKey' | 'chatKey' | 'unreadKey' | 'activeIndex'> & { element: HTMLElement };

function snapshotProject({ pinned, hasUnread, headerKey, chatKey, unreadKey, activeIndex }: ProjectRow, element: HTMLElement): RenderedProject {
  return { pinned, hasUnread, headerKey, chatKey, unreadKey, activeIndex, element };
}

function updateActiveChat(element: HTMLElement, row: ProjectRow, previousIndex: number) {
  const items = element.querySelector<HTMLElement>('.gp-project-chats')!.children;
  for (const index of [previousIndex, row.activeIndex]) {
    if (index < 0) continue;
    const item = items[index] as HTMLElement | undefined;
    if (!item) continue;
    item.classList.toggle('active', index === row.activeIndex);
  }
}

export function updateProjectChatUnreads(element: HTMLElement, row: ProjectRow) {
  if (!row.chats) return;
  const chatMap = new Map(
    row.chats.map((chat, index) => [chat.conversationId, { chat, isUnread: index !== row.activeIndex && chat.unread }])
  );
  const items = element.querySelectorAll<HTMLElement>('.gp-chat-row');
  for (const item of Array.from(items)) {
    const id = item.getAttribute('data-gp-chat-id');
    if (!id) continue;
    const entry = chatMap.get(id);
    if (!entry) continue;
    const { isUnread } = entry;
    item.classList.toggle('unread', isUnread);
    if (isUnread) item.setAttribute('data-gp-unread', 'true');
    else item.removeAttribute('data-gp-unread');

    const link = item.querySelector<HTMLAnchorElement>('.gp-chat-link');
    if (link) {
      if (isUnread) {
        const chatTitle = entry.chat.title || 'Untitled chat';
        link.setAttribute('aria-label', `${chatTitle} (Unread)`);
      } else {
        link.removeAttribute('aria-label');
      }
    }

    const trailing = item.querySelector<HTMLElement>('.gp-chat-trailing');
    if (trailing) {
      const existingDot = trailing.querySelector('.gp-chat-unread');
      if (isUnread && !existingDot) {
        const dot = document.createElement('span');
        dot.className = 'gp-chat-unread';
        dot.setAttribute('aria-hidden', 'true');
        trailing.insertBefore(dot, trailing.firstElementChild ?? trailing.firstChild);
      } else if (!isUnread && existingDot) {
        existingDot.remove();
      }
    }
  }
}

function renderChatRows({ project, chats, activeIndex }: ProjectRow): string {
  if (!chats) return '';
  if (!chats.length) return '<div class="gp-chat-empty">No chats yet</div>';
  return chats.map((chat, index) => {
    const isActive = index === activeIndex;
    const isUnread = !isActive && chat.unread;
    const chatTitle = chat.title || 'Untitled chat';
    return `
      <div class="gp-chat-row ${isActive ? 'active' : ''}${isUnread ? ' unread' : ''}"${isUnread ? ' data-gp-unread="true"' : ''} draggable="true" data-gp-chat-id="${escapeAttr(chat.conversationId)}" data-gp-project-id="${escapeAttr(project.id)}">
        <a class="gp-chat-link" draggable="false" href="${escapeHtml(chat.lastUrl || `/app/${chat.conversationId}`)}"${isUnread ? ` aria-label="${escapeAttr(`${chatTitle} (Unread)`)}"` : ''}>
          <span class="gp-chat-color" aria-hidden="true"></span>
          <span class="gp-chat-title">${escapeHtml(chatTitle)}</span>
        </a>
        <span class="gp-chat-trailing">
          ${isUnread ? '<span class="gp-chat-unread" aria-hidden="true"></span>' : ''}
          <button class="gp-chat-kebab" draggable="false" data-gp-action="chat-menu" aria-label="Chat menu">${renderUiIcon('moreVertical', 18)}</button>
        </span>
      </div>
    `;
  }).join('');
}

function updateProjectUnread(element: HTMLElement, row: ProjectRow) {
  const toggle = element.querySelector<HTMLElement>('.gp-project-row');
  if (!toggle) return;
  toggle.classList.toggle('has-unread', row.hasUnread);
  if (row.hasUnread) {
    toggle.setAttribute('data-gp-unread', 'true');
    toggle.setAttribute('aria-label', `${row.project.name} (Unread)`);
  } else {
    toggle.removeAttribute('data-gp-unread');
    toggle.setAttribute('aria-label', row.project.name);
  }
}

function updateProjectChats(element: HTMLElement, row: ProjectRow, animate: boolean) {
  const expanded = row.chats !== null;
  const toggle = element.querySelector<HTMLElement>('.gp-project-row')!;
  const content = element.querySelector<HTMLElement>('.gp-project-collapse')!;
  const chats = content.querySelector<HTMLElement>('.gp-project-chats')!;
  if (expanded) chats.innerHTML = renderChatRows(row);
  toggle.classList.toggle('active', expanded);
  toggle.setAttribute('aria-expanded', String(expanded));
  content.toggleAttribute('data-gp-motion-instant', !animate);
  content.classList.toggle('collapsed', !expanded);
  content.inert = !expanded;
  if (expanded) return;

  // 折叠过渡结束前保留内容高度，快速重新展开时保留新节点。
  if (animate) {
    const first = chats.firstElementChild;
    window.setTimeout(() => {
      if (content.inert && chats.firstElementChild === first) chats.replaceChildren();
    }, PROJECT_COLLAPSE_ANIMATION_MS);
  } else {
    chats.replaceChildren();
  }
}

function renderProjectRow(row: ProjectRow): string {
  const { project, count, hasUnread } = row;
  const isExpanded = row.chats !== null;
  const projectAriaLabel = hasUnread ? `${project.name} (Unread)` : project.name;
  return `
    <div class="gp-project" data-gp-project-id="${escapeAttr(project.id)}">
      <div class="gp-row gp-project-row ${isExpanded ? 'active' : ''}${hasUnread ? ' has-unread' : ''}"${hasUnread ? ' data-gp-unread="true"' : ''} data-gp-action="toggle-project" role="button" tabindex="0" aria-label="${escapeAttr(projectAriaLabel)}" aria-expanded="${isExpanded}">
        <span class="gp-icon">${renderIconSvg(project.icon, project.iconStyle, project.color)}</span>
        <span class="gp-label">${escapeHtml(project.name)}</span>
        ${renderProjectPin(project)}
        <span class="gp-row-trailing">
          ${count > 0 ? `<span class="gp-project-count" aria-hidden="true">${count}</span>` : ''}
          <button class="gp-row-action gp-new-chat" type="button" data-gp-action="new-chat-in-project" aria-label="New chat in project">${renderUiIcon('squarePen', 16)}</button>
          <button class="gp-kebab" data-gp-action="project-menu" aria-label="Project menu">${renderUiIcon('moreVertical', 20)}</button>
        </span>
      </div>
      <div class="gp-project-collapse ${isExpanded ? '' : 'collapsed'}" ${isExpanded ? '' : 'inert'}>
        <div class="gp-project-chats" style="--gp-project-color: ${escapeAttr(getProjectAccentColor(project))};">
          ${renderChatRows(row)}
        </div>
      </div>
    </div>
  `;
}

export function buildPanelMarkup(state: RuntimeState, syncStatus: CloudSyncStatus, rows = prepareProjectRows(state)): string {
  const collapsed = state.uiPrefs.projectsCollapsed;
  const hasProjects = state.projects.length > 0;
  const anyUnread = rows.some((row) => row.hasUnread);
  const chevronSvg = renderUiIcon('chevronDown', 13);
  const warningTitle = getSyncWarningTitle(syncStatus);

  return `
    <div class="gp-panel">
      <!-- Header with Chevron and Section Options -->
      <div class="gp-header">
        <div class="gp-title ${collapsed ? 'collapsed' : ''}${anyUnread ? ' has-unread' : ''}"${anyUnread ? ' data-gp-unread="true"' : ''}${collapsed && anyUnread ? ' aria-label="Projects (Unread)"' : ''} data-gp-action="toggle-section" tabindex="0" role="button" aria-expanded="${String(!collapsed)}">
          <span>Projects</span>
          <span class="gp-chevron">${chevronSvg}</span>
          <span class="gp-section-unread" aria-hidden="true"></span>
        </div>
        ${hasProjects ? `
          <button class="gp-header-menu gp-create" type="button" data-gp-action="new-project" aria-label="New Project">
            ${renderUiIcon('plus', 18)}
          </button>
        ` : ''}
        <button class="gp-header-menu${warningTitle ? ' has-alert' : ''}" type="button" data-gp-action="section-menu" aria-label="Projects options" aria-haspopup="menu" aria-expanded="false"${warningTitle ? ` title="${escapeAttr(warningTitle)}"` : ''}>
          ${renderUiIcon('moreVertical', 18)}
          <span class="gp-sync-dot${warningTitle ? ' visible' : ''}" aria-hidden="true"></span>
        </button>
      </div>

      <!-- Collapsible Container -->
      <div class="gp-list-container ${collapsed ? 'collapsed' : ''}" data-gp-list-container>
        <div class="gp-list-content">
          ${hasProjects ? '' : `
            <div class="gp-row gp-new" data-gp-action="new-project" role="button" tabindex="0">
              <span class="gp-icon">${renderUiIcon('plus', 20)}</span>
              <span class="gp-label">New Project</span>
            </div>
          `}
          ${rows.map(renderProjectRow).join('')}
        </div>
      </div>
    </div>
  `;
}

export interface ProjectListViewOptions {
  shadow: ShadowRoot;
  panelRoot: HTMLElement;
  onBeforeRestoreFocus?: () => void;
}

export function createProjectListView(options: ProjectListViewOptions) {
  const { shadow, panelRoot } = options;
  let list: HTMLElement | null = null;
  let collapsed: boolean | undefined;
  const rendered = new Map<string, RenderedProject>();

  function capturePanelFocus(): (() => HTMLElement | null) | null {
    const active = shadow.activeElement as HTMLElement | null;
    if (!active || !panelRoot.contains(active)) return null;
    const action = active.dataset.gpAction;
    const chatId = active.closest<HTMLElement>('[data-gp-chat-id]')?.dataset.gpChatId;
    const projectId = active.closest<HTMLElement>('[data-gp-project-id]')?.dataset.gpProjectId;
    if (chatId) {
      const selector = action
        ? `[data-gp-chat-id="${CSS.escape(chatId)}"] [data-gp-action="${CSS.escape(action)}"]`
        : `[data-gp-chat-id="${CSS.escape(chatId)}"] .gp-chat-link`;
      return () => panelRoot.querySelector<HTMLElement>(selector);
    }
    if (projectId) {
      const selector = action
        ? `.gp-project[data-gp-project-id="${CSS.escape(projectId)}"] [data-gp-action="${CSS.escape(action)}"]`
        : `.gp-project[data-gp-project-id="${CSS.escape(projectId)}"] [data-gp-action="toggle-project"]`;
      return () => panelRoot.querySelector<HTMLElement>(selector);
    }
    if (action) {
      return () => panelRoot.querySelector<HTMLElement>(`[data-gp-action="${CSS.escape(action)}"]`);
    }
    return null;
  }

  function setPanelCollapsed(nextCollapsed: boolean) {
    const title = panelRoot.querySelector<HTMLElement>('[data-gp-action="toggle-section"]');
    const container = panelRoot.querySelector<HTMLElement>('[data-gp-list-container]');
    title?.classList.toggle('collapsed', nextCollapsed);
    title?.setAttribute('aria-expanded', String(!nextCollapsed));
    if (title) {
      if (nextCollapsed && title.classList.contains('has-unread')) {
        title.setAttribute('aria-label', 'Projects (Unread)');
      } else {
        title.removeAttribute('aria-label');
      }
    }
    container?.toggleAttribute('data-gp-motion-instant', !shouldAnimateMotion());
    title?.toggleAttribute('data-gp-motion-instant', !shouldAnimateMotion());
    container?.classList.toggle('collapsed', nextCollapsed);
    if (container) container.inert = nextCollapsed;
  }

  function render(state: RuntimeState, syncStatus: CloudSyncStatus) {
    const rows = prepareProjectRows(state);
    const restoreFocus = capturePanelFocus();
    const animate = shouldAnimateMotion();
    const previousTops = new Map<string, number>();
    if (animate && rows.some(row => {
      const previous = rendered.get(row.project.id);
      return previous && previous.pinned !== row.pinned;
    })) {
      for (const [id, { element }] of rendered) {
        previousTops.set(id, element.getBoundingClientRect().top);
      }
    }

    // 仅空列表与非空列表切换时需要更换新建入口。
    if (!list || (rendered.size === 0) !== (rows.length === 0)) {
      panelRoot.innerHTML = buildPanelMarkup(state, syncStatus, rows);
      list = panelRoot.querySelector<HTMLElement>('.gp-list-content')!;
      rendered.clear();
      const elements = list.children;
      rows.forEach((row, index) => {
        rendered.set(row.project.id, snapshotProject(row, elements[index] as HTMLElement));
      });
      collapsed = undefined;
    } else {
      const ids = new Set(rows.map(row => row.project.id));
      for (const [id, { element }] of rendered) {
        if (ids.has(id)) continue;
        element.remove();
        rendered.delete(id);
      }
      let cursor = list.firstElementChild;
      for (const row of rows) {
        const previous = rendered.get(row.project.id);
        let element: HTMLElement;
        if (!previous || previous.headerKey !== row.headerKey) {
          const template = document.createElement('template');
          template.innerHTML = renderProjectRow(row);
          element = template.content.firstElementChild as HTMLElement;
          if (previous) {
            previous.element.replaceWith(element);
            if (cursor === previous.element) cursor = element;
          }
        } else {
          element = previous.element;
          if (previous.hasUnread !== row.hasUnread) {
            updateProjectUnread(element, row);
          }
          if (previous.chatKey !== row.chatKey) {
            updateProjectChats(element, row, animate);
          } else {
            if (previous.activeIndex !== row.activeIndex) {
              updateActiveChat(element, row, previous.activeIndex);
            }
            if (previous.unreadKey !== row.unreadKey || previous.activeIndex !== row.activeIndex) {
              updateProjectChatUnreads(element, row);
            }
          }
        }
        if (element !== cursor) list.insertBefore(element, cursor);
        cursor = element.nextElementSibling;
        rendered.set(row.project.id, snapshotProject(row, element));
      }
    }
    const anyUnread = rows.some((row) => row.hasUnread);
    const sectionTitle = panelRoot.querySelector<HTMLElement>('[data-gp-action="toggle-section"]');
    if (collapsed !== state.uiPrefs.projectsCollapsed) {
      collapsed = state.uiPrefs.projectsCollapsed;
      setPanelCollapsed(collapsed);
    }
    if (sectionTitle) {
      sectionTitle.classList.toggle('has-unread', anyUnread);
      if (anyUnread) sectionTitle.setAttribute('data-gp-unread', 'true');
      else sectionTitle.removeAttribute('data-gp-unread');
      if (collapsed && anyUnread) sectionTitle.setAttribute('aria-label', 'Projects (Unread)');
      else sectionTitle.removeAttribute('aria-label');
    }
    options.onBeforeRestoreFocus?.();
    const focusTarget = restoreFocus?.();
    if (focusTarget && focusTarget !== shadow.activeElement && !focusTarget.closest('[inert]')) {
      focusTarget.focus({ preventScroll: true });
    }
    for (const [id, top] of previousTops) {
      const element = rendered.get(id)?.element;
      if (!element) continue;
      const distance = top - element.getBoundingClientRect().top;
      if (Math.abs(distance) > 1) element.animate([
        { transform: `translateY(${distance}px)` }, { transform: 'translateY(0)' }
      ], { duration: 180, easing: MOTION_EASE });
    }
  }

  return { render };
}
