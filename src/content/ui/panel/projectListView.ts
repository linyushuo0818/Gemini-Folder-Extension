import { t } from '../../../shared/i18n';
import type { CloudSyncStatus } from '../../../shared/sync';
import type { AccountUiState, ChatRef, Project, RuntimeState } from '../../../shared/types';
import { renderIconSvg } from '../icons';
import { MOTION_EASE, prefersReducedMotion, shouldAnimateMotion } from '../motion';
import { renderProjectPin, sortedProjects } from '../projectList';
import { renderUiIcon } from '../uiIcons';
import { CHAT_EXIT_ANIMATION_MS, PROJECT_COLLAPSE_ANIMATION_MS } from './panelStyles';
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
    const headerKey = JSON.stringify([project.name, project.icon, project.iconStyle, project.color, pinned]);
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

type RenderedProject = Pick<ProjectRow, 'pinned' | 'count' | 'hasUnread' | 'headerKey' | 'chatKey' | 'unreadKey' | 'activeIndex'> & { element: HTMLElement };

function snapshotProject({ pinned, count, hasUnread, headerKey, chatKey, unreadKey, activeIndex }: ProjectRow, element: HTMLElement): RenderedProject {
  return { pinned, count, hasUnread, headerKey, chatKey, unreadKey, activeIndex, element };
}

function updateActiveChat(element: HTMLElement, row: ProjectRow) {
  const activeChatId = row.activeIndex >= 0 ? row.chats?.[row.activeIndex]?.conversationId : undefined;
  const items = Array.from(element.querySelectorAll<HTMLElement>('.gp-chat-row'))
    .filter((item) => !item.hasAttribute('data-gp-chat-exiting'));
  for (const item of items) {
    const chatId = item.getAttribute('data-gp-chat-id');
    item.classList.toggle('active', Boolean(activeChatId && chatId === activeChatId));
  }
}

function syncChatRowUnread(item: HTMLElement, chatTitle: string, isUnread: boolean) {
  item.classList.toggle('unread', isUnread);
  if (isUnread) item.setAttribute('data-gp-unread', 'true');
  else item.removeAttribute('data-gp-unread');

  const link = item.querySelector<HTMLAnchorElement>('.gp-chat-link');
  if (link) {
    if (isUnread) {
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

export function updateProjectChatUnreads(element: HTMLElement, row: ProjectRow) {
  if (!row.chats) return;
  const chatMap = new Map(
    row.chats.map((chat, index) => [chat.conversationId, { chat, isUnread: index !== row.activeIndex && chat.unread }])
  );
  const items = Array.from(element.querySelectorAll<HTMLElement>('.gp-chat-row'))
    .filter((item) => !item.hasAttribute('data-gp-chat-exiting'));
  for (const item of items) {
    const id = item.getAttribute('data-gp-chat-id');
    if (!id) continue;
    const entry = chatMap.get(id);
    if (!entry) continue;
    syncChatRowUnread(item, entry.chat.title || 'Untitled chat', entry.isUnread);
  }
}

type ExpandedChat = NonNullable<ProjectRow['chats']>[number];

function renderSingleChatRow(projectId: string, chat: ExpandedChat, isActive: boolean): string {
  const isUnread = !isActive && chat.unread;
  const chatTitle = chat.title || t('untitledChat', 'Untitled chat');
  return `
      <div class="gp-chat-row ${isActive ? 'active' : ''}${isUnread ? ' unread' : ''}"${isUnread ? ' data-gp-unread="true"' : ''} draggable="true" data-gp-chat-id="${escapeAttr(chat.conversationId)}" data-gp-project-id="${escapeAttr(projectId)}">
        <a class="gp-chat-link" draggable="false" href="${escapeHtml(chat.lastUrl || `/app/${chat.conversationId}`)}"${isUnread ? ` aria-label="${escapeAttr(`${chatTitle} (Unread)`)}"` : ''}>
          <span class="gp-chat-color" aria-hidden="true"></span>
          <span class="gp-chat-title">${escapeHtml(chatTitle)}</span>
        </a>
        <span class="gp-chat-trailing">
          ${isUnread ? '<span class="gp-chat-unread" aria-hidden="true"></span>' : ''}
          <button class="gp-chat-kebab" draggable="false" data-gp-action="chat-menu" aria-label="${escapeAttr(t('chatMenuAria', 'Chat menu'))}">${renderUiIcon('moreVertical', 18)}</button>
        </span>
      </div>
    `;
}

function createChatRowElement(projectId: string, chat: ExpandedChat, isActive: boolean): HTMLElement {
  const template = document.createElement('template');
  template.innerHTML = renderSingleChatRow(projectId, chat, isActive).trim();
  return template.content.firstElementChild as HTMLElement;
}

function syncChatRowElement(item: HTMLElement, projectId: string, chat: ExpandedChat, isActive: boolean) {
  const chatTitle = chat.title || 'Untitled chat';
  const nextHref = chat.lastUrl || `/app/${chat.conversationId}`;
  const isUnread = !isActive && chat.unread;

  item.setAttribute('data-gp-chat-id', chat.conversationId);
  item.setAttribute('data-gp-project-id', projectId);
  item.classList.toggle('active', isActive);

  const link = item.querySelector<HTMLAnchorElement>('.gp-chat-link');
  if (link && link.getAttribute('href') !== nextHref) {
    link.setAttribute('href', nextHref);
  }
  const titleEl = item.querySelector<HTMLElement>('.gp-chat-title');
  if (titleEl && titleEl.textContent !== chatTitle) {
    titleEl.textContent = chatTitle;
  }
  syncChatRowUnread(item, chatTitle, isUnread);
}

function renderChatRows({ project, chats, activeIndex }: ProjectRow): string {
  if (!chats) return '';
  if (!chats.length) return `<div class="gp-chat-empty">${escapeHtml(t('noChatsYet', 'No chats yet'))}</div>`;
  return chats.map((chat, index) => renderSingleChatRow(project.id, chat, index === activeIndex)).join('');
}

function updateProjectCount(element: HTMLElement, row: ProjectRow) {
  const trailing = element.querySelector<HTMLElement>('.gp-row-trailing');
  if (!trailing) return;
  const existing = trailing.querySelector<HTMLElement>('.gp-project-count');
  if (row.count > 0) {
    if (existing) {
      existing.textContent = String(row.count);
    } else {
      const badge = document.createElement('span');
      badge.className = 'gp-project-count';
      badge.setAttribute('aria-hidden', 'true');
      badge.textContent = String(row.count);
      trailing.insertBefore(badge, trailing.firstChild);
    }
  } else {
    existing?.remove();
  }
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

function renderProjectRow(row: ProjectRow): string {
  const { project, count, hasUnread } = row;
  const isExpanded = row.chats !== null;
  const projectAriaLabel = hasUnread ? `${project.name} (Unread)` : project.name;
  return `
    <div class="gp-project" data-gp-project-id="${escapeAttr(project.id)}">
      <div class="gp-row gp-project-row ${isExpanded ? 'active' : ''}${hasUnread ? ' has-unread' : ''}"${hasUnread ? ' data-gp-unread="true"' : ''} draggable="true" data-gp-action="toggle-project" role="button" tabindex="0" aria-label="${escapeAttr(projectAriaLabel)}" aria-expanded="${isExpanded}">
        <span class="gp-icon">${renderIconSvg(project.icon, project.iconStyle, project.color)}</span>
        <span class="gp-label">${escapeHtml(project.name)}</span>
        ${renderProjectPin(project)}
        <span class="gp-row-trailing">
          ${count > 0 ? `<span class="gp-project-count" aria-hidden="true">${count}</span>` : ''}
          <button class="gp-row-action gp-new-chat" type="button" draggable="false" data-gp-action="new-chat-in-project" aria-label="${escapeAttr(t('newChatInProject', 'New chat in project'))}">${renderUiIcon('squarePen', 16)}</button>
          <button class="gp-kebab" draggable="false" data-gp-action="project-menu" aria-label="${escapeAttr(t('projectMenuAria', 'Project menu'))}">${renderUiIcon('moreVertical', 20)}</button>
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

function renderAccountStatusMarkup(accountState: Exclude<AccountUiState, { status: 'resolved' }>): string {
  if (accountState.status === 'resolving') {
    return `
      <div class="gp-account-status" role="status" aria-live="polite" data-gp-account-status="resolving">
        <div class="gp-account-status-text">${escapeHtml(t('accountConfirming', 'Confirming your Google account...'))}</div>
      </div>
    `;
  }
  return `
    <div class="gp-account-status" role="status" aria-live="polite" data-gp-account-status="unavailable">
      <div class="gp-account-status-text">${escapeHtml(t('accountUnavailable', "Couldn't confirm your Google account."))}</div>
      <div class="gp-account-status-actions">
        <button type="button" class="gp-account-status-btn" data-gp-action="retry-account">${escapeHtml(t('actionTryAgain', 'Try again'))}</button>
        ${accountState.canReload ? `<button type="button" class="gp-account-status-btn" data-gp-action="reload-page">${escapeHtml(t('actionReloadGemini', 'Reload Gemini'))}</button>` : ''}
      </div>
    </div>
  `;
}

export function buildPanelMarkup(
  state: RuntimeState,
  syncStatus: CloudSyncStatus,
  rows = prepareProjectRows(state),
  accountState?: AccountUiState
): string {
  const isUnconfirmed = Boolean(accountState && accountState.status !== 'resolved');
  const collapsed = state.uiPrefs.projectsCollapsed;
  const hasProjects = !isUnconfirmed && state.projects.length > 0;
  const anyUnread = !isUnconfirmed && rows.some((row) => row.hasUnread);
  const chevronSvg = renderUiIcon('chevronDown', 13);
  const warningTitle = isUnconfirmed ? null : getSyncWarningTitle(syncStatus);

  return `
    <div class="gp-panel">
      <!-- Header with Chevron and Section Options -->
      <div class="gp-header">
        <div class="gp-title ${collapsed ? 'collapsed' : ''}${anyUnread ? ' has-unread' : ''}"${anyUnread ? ' data-gp-unread="true"' : ''}${collapsed && anyUnread ? ` aria-label="${escapeAttr(t('projectsUnreadAria', 'Projects (Unread)'))}"` : ''} data-gp-action="toggle-section" tabindex="0" role="button" aria-expanded="${String(!collapsed)}">
          <span>${escapeHtml(t('projectsHeading', 'Projects'))}</span>
          <span class="gp-chevron">${chevronSvg}</span>
          <span class="gp-section-unread" aria-hidden="true"></span>
        </div>
        ${hasProjects ? `
          <button class="gp-header-menu gp-create" type="button" data-gp-action="new-project" aria-label="${escapeAttr(t('newProject', 'New Project'))}">
            ${renderUiIcon('plus', 18)}
          </button>
        ` : ''}
        ${isUnconfirmed ? '' : `
          <button class="gp-header-menu${warningTitle ? ' has-alert' : ''}" type="button" data-gp-action="section-menu" aria-label="${escapeAttr(t('projectsOptionsAria', 'Projects options'))}" aria-haspopup="menu" aria-expanded="false"${warningTitle ? ` title="${escapeAttr(warningTitle)}"` : ''}>
            ${renderUiIcon('moreVertical', 18)}
            <span class="gp-sync-dot${warningTitle ? ' visible' : ''}" aria-hidden="true"></span>
          </button>
        `}
      </div>

      <!-- Collapsible Container -->
      <div class="gp-list-container ${collapsed ? 'collapsed' : ''}" data-gp-list-container>
        <div class="gp-list-content">
          ${accountState && accountState.status !== 'resolved'
            ? renderAccountStatusMarkup(accountState)
            : `${hasProjects ? '' : `
                <div class="gp-row gp-new" data-gp-action="new-project" role="button" tabindex="0">
                  <span class="gp-icon">${renderUiIcon('plus', 20)}</span>
                  <span class="gp-label">${escapeHtml(t('newProject', 'New Project'))}</span>
                </div>
              `}${rows.map(renderProjectRow).join('')}`}
        </div>
      </div>
    </div>
  `;
}

export interface ProjectListViewOptions {
  shadow: ShadowRoot;
  panelRoot: HTMLElement;
  onBeforeRestoreFocus?: () => void;
  onProjectElementInvalidated?: (projectIds: ReadonlySet<string>) => void;
}

export function createProjectListView(options: ProjectListViewOptions) {
  const { shadow, panelRoot } = options;
  let list: HTMLElement | null = null;
  let collapsed: boolean | undefined;
  let renderedAccountKey: string | null = null;
  const rendered = new Map<string, RenderedProject>();
  const exitingRows = new Map<HTMLElement, { projectId: string; chatId: string; cancel: () => void }>();
  const collapseTimers = new Map<string, number>();

  function cancelProjectCollapseTimer(projectId: string) {
    const timer = collapseTimers.get(projectId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      collapseTimers.delete(projectId);
    }
  }

  function cancelProjectExitingRows(projectId: string, removeNodes: boolean) {
    for (const [rowEl, entry] of [...exitingRows.entries()]) {
      if (entry.projectId !== projectId) continue;
      entry.cancel();
      exitingRows.delete(rowEl);
      if (removeNodes) rowEl.remove();
    }
  }

  function restoreExitingRow(rowEl: HTMLElement) {
    const entry = exitingRows.get(rowEl);
    if (entry) {
      entry.cancel();
      exitingRows.delete(rowEl);
    }
    rowEl.classList.remove('gp-chat-exiting');
    rowEl.removeAttribute('data-gp-chat-exiting');
    rowEl.removeAttribute('aria-hidden');
    rowEl.inert = false;
    rowEl.setAttribute('draggable', 'true');
  }

  function startChatRowExit(
    chatsContainer: HTMLElement,
    contentContainer: HTMLElement,
    projectId: string,
    rowEl: HTMLElement,
    animateExit: boolean
  ) {
    if (!animateExit) {
      rowEl.remove();
      return;
    }
    if (exitingRows.has(rowEl)) return;

    const chatId = rowEl.getAttribute('data-gp-chat-id') ?? '';
    rowEl.setAttribute('data-gp-chat-exiting', 'true');
    rowEl.setAttribute('aria-hidden', 'true');
    rowEl.inert = true;
    rowEl.setAttribute('draggable', 'false');
    rowEl.classList.remove('active', 'unread', 'gp-force-hover', 'gp-dragging');
    rowEl.removeAttribute('data-gp-unread');

    // 先提交静态样式再添加离场类，确保 height/opacity 过渡从当前帧触发。
    void rowEl.offsetHeight;
    rowEl.classList.add('gp-chat-exiting');

    let finished = false;
    let timer: number | undefined;
    const onTransitionEnd = (event: Event) => {
      if (event.target !== rowEl) return;
      if ((event as TransitionEvent).propertyName !== 'height') return;
      finish();
    };
    const cleanup = () => {
      rowEl.removeEventListener('transitionend', onTransitionEnd);
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
    };
    const finish = () => {
      if (finished) return;
      finished = true;
      cleanup();
      exitingRows.delete(rowEl);
      rowEl.remove();
      if (
        chatsContainer.isConnected &&
        !contentContainer.inert &&
        chatsContainer.querySelectorAll('.gp-chat-row').length === 0 &&
        !chatsContainer.querySelector('.gp-chat-empty')
      ) {
        const empty = document.createElement('div');
        empty.className = 'gp-chat-empty';
        empty.textContent = t('noChatsYet', 'No chats yet');
        chatsContainer.appendChild(empty);
      }
    };

    rowEl.addEventListener('transitionend', onTransitionEnd);
    timer = window.setTimeout(finish, CHAT_EXIT_ANIMATION_MS + 40);
    exitingRows.set(rowEl, {
      projectId,
      chatId,
      cancel: () => {
        if (finished) return;
        finished = true;
        cleanup();
      }
    });
  }

  function reconcileExpandedProjectChats(element: HTMLElement, row: ProjectRow, animateExit: boolean) {
    const chats = row.chats;
    if (!chats) return;
    const contentContainer = element.querySelector<HTMLElement>('.gp-project-collapse')!;
    const chatsContainer = contentContainer.querySelector<HTMLElement>('.gp-project-chats')!;

    const activeById = new Map<string, HTMLElement>();
    const exitingById = new Map<string, HTMLElement>();
    for (const rowEl of Array.from(chatsContainer.querySelectorAll<HTMLElement>('.gp-chat-row'))) {
      const chatId = rowEl.getAttribute('data-gp-chat-id');
      if (!chatId) continue;
      if (rowEl.hasAttribute('data-gp-chat-exiting')) {
        if (!exitingById.has(chatId)) exitingById.set(chatId, rowEl);
      } else if (!activeById.has(chatId)) {
        activeById.set(chatId, rowEl);
      }
    }

    const nextIds = new Set(chats.map((chat) => chat.conversationId));
    if (chats.length > 0) {
      chatsContainer.querySelector('.gp-chat-empty')?.remove();
    }

    for (const [chatId, rowEl] of activeById) {
      if (!nextIds.has(chatId)) {
        startChatRowExit(chatsContainer, contentContainer, row.project.id, rowEl, animateExit);
      }
    }

    if (chats.length === 0) {
      const hasRemainingRows = chatsContainer.querySelectorAll('.gp-chat-row').length > 0;
      const existingEmpty = chatsContainer.querySelector('.gp-chat-empty');
      if (!hasRemainingRows) {
        if (!existingEmpty) {
          const empty = document.createElement('div');
          empty.className = 'gp-chat-empty';
          empty.textContent = t('noChatsYet', 'No chats yet');
          chatsContainer.appendChild(empty);
        }
      } else {
        existingEmpty?.remove();
      }
      return;
    }

    const skipExiting = (node: Element | null): Element | null => {
      let cur = node;
      while (cur && cur.hasAttribute('data-gp-chat-exiting')) {
        cur = cur.nextElementSibling;
      }
      return cur;
    };

    let cursor = skipExiting(chatsContainer.firstElementChild);
    for (let index = 0; index < chats.length; index += 1) {
      const chat = chats[index];
      const isActive = index === row.activeIndex;
      let rowEl = activeById.get(chat.conversationId);
      if (!rowEl) {
        const exitingEl = exitingById.get(chat.conversationId);
        if (exitingEl) {
          restoreExitingRow(exitingEl);
          rowEl = exitingEl;
        } else {
          rowEl = createChatRowElement(row.project.id, chat, isActive);
        }
      }
      syncChatRowElement(rowEl, row.project.id, chat, isActive);
      if (rowEl !== cursor) {
        chatsContainer.insertBefore(rowEl, cursor);
      }
      cursor = skipExiting(rowEl.nextElementSibling);
    }
  }

  function updateProjectChats(
    element: HTMLElement,
    row: ProjectRow,
    wasExpanded: boolean,
    animateCollapse: boolean,
    animateChatExit: boolean
  ) {
    const expanded = row.chats !== null;
    const toggle = element.querySelector<HTMLElement>('.gp-project-row')!;
    const content = element.querySelector<HTMLElement>('.gp-project-collapse')!;
    const chats = content.querySelector<HTMLElement>('.gp-project-chats')!;

    toggle.classList.toggle('active', expanded);
    toggle.setAttribute('aria-expanded', String(expanded));
    content.toggleAttribute('data-gp-motion-instant', !animateCollapse);
    content.classList.toggle('collapsed', !expanded);
    content.inert = !expanded;

    if (expanded) {
      if (wasExpanded) {
        reconcileExpandedProjectChats(element, row, animateChatExit);
      } else {
        cancelProjectCollapseTimer(row.project.id);
        cancelProjectExitingRows(row.project.id, true);
        chats.innerHTML = renderChatRows(row);
      }
      return;
    }

    // 折叠过渡结束前保留内容高度，快速重新展开时保留新节点。
    cancelProjectCollapseTimer(row.project.id);
    if (animateCollapse) {
      cancelProjectExitingRows(row.project.id, false);
      const first = chats.firstElementChild;
      const timer = window.setTimeout(() => {
        collapseTimers.delete(row.project.id);
        if (content.inert && chats.firstElementChild === first) chats.replaceChildren();
      }, PROJECT_COLLAPSE_ANIMATION_MS);
      collapseTimers.set(row.project.id, timer);
    } else {
      cancelProjectExitingRows(row.project.id, true);
      chats.replaceChildren();
    }
  }

  function dispose() {
    for (const [rowEl, entry] of [...exitingRows.entries()]) {
      entry.cancel();
      exitingRows.delete(rowEl);
    }
    for (const timer of collapseTimers.values()) {
      window.clearTimeout(timer);
    }
    collapseTimers.clear();
  }

  function capturePanelFocus(): (() => HTMLElement | null) | null {
    const active = shadow.activeElement as HTMLElement | null;
    if (!active || !panelRoot.contains(active)) return null;
    const action = active.dataset.gpAction;
    const chatId = active.closest<HTMLElement>('[data-gp-chat-id]')?.dataset.gpChatId;
    const projectId = active.closest<HTMLElement>('[data-gp-project-id]')?.dataset.gpProjectId;
    if (chatId) {
      return () => {
        const rows = Array.from(panelRoot.querySelectorAll<HTMLElement>(`[data-gp-chat-id="${CSS.escape(chatId)}"]`))
          .filter((el) => !el.hasAttribute('data-gp-chat-exiting'));
        const row = rows[0];
        if (!row) return null;
        return action
          ? row.querySelector<HTMLElement>(`[data-gp-action="${CSS.escape(action)}"]`)
          : row.querySelector<HTMLElement>('.gp-chat-link');
      };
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

  function render(state: RuntimeState, syncStatus: CloudSyncStatus, accountState?: AccountUiState) {
    const accountKey = !accountState || accountState.status === 'resolved'
      ? 'resolved'
      : accountState.status === 'resolving'
        ? 'resolving'
        : `unavailable:${accountState.canReload ? '1' : '0'}`;

    if (accountState && accountState.status !== 'resolved') {
      const restoreFocus = capturePanelFocus();
      if (!list || renderedAccountKey !== accountKey) {
        const invalidated = new Set(rendered.keys());
        dispose();
        panelRoot.innerHTML = buildPanelMarkup(state, syncStatus, [], accountState);
        list = panelRoot.querySelector<HTMLElement>('.gp-list-content')!;
        rendered.clear();
        renderedAccountKey = accountKey;
        collapsed = undefined;
        if (invalidated.size > 0) {
          options.onProjectElementInvalidated?.(invalidated);
        }
      }
      if (collapsed !== state.uiPrefs.projectsCollapsed) {
        collapsed = state.uiPrefs.projectsCollapsed;
        setPanelCollapsed(collapsed);
      }
      options.onBeforeRestoreFocus?.();
      const focusTarget = restoreFocus?.();
      if (focusTarget && focusTarget !== shadow.activeElement && !focusTarget.closest('[inert]')) {
        focusTarget.focus({ preventScroll: true });
      }
      return;
    }

    const rows = prepareProjectRows(state);
    const restoreFocus = capturePanelFocus();
    const animate = shouldAnimateMotion();
    const animateChatExit = !prefersReducedMotion();
    const previousTops = new Map<string, number>();
    if (animate && rows.some(row => {
      const previous = rendered.get(row.project.id);
      return previous && previous.pinned !== row.pinned;
    })) {
      for (const [id, { element }] of rendered) {
        previousTops.set(id, element.getBoundingClientRect().top);
      }
    }

    const invalidatedProjectIds = new Set<string>();

    // 仅在账号状态切换、空列表与非空列表切换时需要重建顶层结构。
    if (!list || renderedAccountKey !== 'resolved' || (rendered.size === 0) !== (rows.length === 0)) {
      for (const id of rendered.keys()) invalidatedProjectIds.add(id);
      dispose();
      panelRoot.innerHTML = buildPanelMarkup(state, syncStatus, rows, accountState);
      list = panelRoot.querySelector<HTMLElement>('.gp-list-content')!;
      rendered.clear();
      renderedAccountKey = 'resolved';
      const elements = list.children;
      rows.forEach((row, index) => {
        rendered.set(row.project.id, snapshotProject(row, elements[index] as HTMLElement));
      });
      collapsed = undefined;
    } else {
      const ids = new Set(rows.map(row => row.project.id));
      for (const [id, { element }] of rendered) {
        if (ids.has(id)) continue;
        invalidatedProjectIds.add(id);
        cancelProjectCollapseTimer(id);
        cancelProjectExitingRows(id, false);
        element.remove();
        rendered.delete(id);
      }
      let cursor = list.firstElementChild;
      for (const row of rows) {
        const previous = rendered.get(row.project.id);
        let element: HTMLElement;
        if (!previous || previous.headerKey !== row.headerKey) {
          if (previous) {
            invalidatedProjectIds.add(row.project.id);
            cancelProjectCollapseTimer(row.project.id);
            cancelProjectExitingRows(row.project.id, false);
          }
          const template = document.createElement('template');
          template.innerHTML = renderProjectRow(row);
          element = template.content.firstElementChild as HTMLElement;
          if (previous) {
            previous.element.replaceWith(element);
            if (cursor === previous.element) cursor = element;
          }
        } else {
          element = previous.element;
          if (previous.count !== row.count) {
            updateProjectCount(element, row);
          }
          if (previous.hasUnread !== row.hasUnread) {
            updateProjectUnread(element, row);
          }
          if (previous.chatKey !== row.chatKey) {
            updateProjectChats(element, row, previous.chatKey !== null, animate, animateChatExit);
          } else {
            if (previous.activeIndex !== row.activeIndex) {
              updateActiveChat(element, row);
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
    if (invalidatedProjectIds.size > 0) {
      options.onProjectElementInvalidated?.(invalidatedProjectIds);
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

  return { render, dispose };
}
