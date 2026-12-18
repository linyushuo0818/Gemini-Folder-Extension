import { showSurface, hideSurface, setSurfaceOrigin } from '../ui/motion';
import { createSubmenuIntent, PointerPoint } from '../ui/submenuIntent';
import { isNativeActionProxyActive, suppressClosingNativeMenu } from './nativeChatActions';
import { Project } from '../../shared/types';
import {
  findChatsListContainer,
  findChatsSection,
  findChatRowElement,
  findSidebarRoot,
  getConversationId,
  getConversationIdFromChatRow
} from './anchors';
import { MOVE_PIN_CSS, renderProjectPin, sortedProjects } from '../ui/projectList';
import { renderIconSvg } from '../ui/icons';
import { renderUiIcon } from '../ui/uiIcons';
import { CONTINUOUS_CORNER_SHAPE, MENU_ITEM_RADIUS, PILL_RADIUS } from '../ui/radii';
import { UI_FONT_STACK } from '../ui/typography';
import { resolveGeminiTheme } from '../ui/theme';

const MENU_ITEM_ATTR = 'data-gp-item';
const PIN_ACTION_TOKENS = ['pin', 'unpin', 'fixar', 'desafixar', 'fijar', 'desfijar', 'anpinnen', 'anheften', 'fissa', 'épingler', '置顶', '置頂', '固定', 'ピン', '고정', 'ghim'];
const RENAME_ACTION_TOKENS = ['rename', 'renomear', 'cambiar nombre', 'renombrar', 'umbenennen', 'rinomina', 'renommer', '重命名', '重新命名', '名前を変更', '이름 변경', '이름 바꾸기', 'đổi tên'];
const DELETE_ACTION_TOKENS = ['delete', 'excluir', 'apagar', 'eliminar', 'löschen', 'elimina', 'supprimer', '删除', '刪除', '削除', '삭제', 'xóa'];
const SHARE_ACTION_TOKENS = ['share conversation', 'share', 'compartilhar', 'compartir', 'teilen', 'condividi', 'partager', '分享', '共享', '共有', '공유', 'chia sẻ'];
const MENU_TOKENS = [...SHARE_ACTION_TOKENS, ...PIN_ACTION_TOKENS, ...RENAME_ACTION_TOKENS, ...DELETE_ACTION_TOKENS];

interface ChatMenuEnhancerOptions {
  overlayShadow: ShadowRoot;
  getProjects: () => Project[];
  getChatProjectId: (conversationId: string) => string | null;
  onMoveChat: (conversationId: string, projectId: string | null) => void;
  onCreateProject: (conversationId: string) => void;
  onExportChat?: (conversationId: string, format: 'markdown' | 'pdf') => void;
}

function hasMenuToken(container: HTMLElement, tokens: string[]): boolean {
  const nodes = container.querySelectorAll<HTMLElement>('div, button, [role="menuitem"]');
  for (const node of Array.from(nodes)) {
    const text = (node.textContent || '').toLowerCase();
    if (tokens.some((token) => text.includes(token))) {
      return true;
    }
  }
  return false;
}

function hasRequiredChatActions(container: HTMLElement): boolean {
  return (
    hasMenuToken(container, PIN_ACTION_TOKENS) &&
    hasMenuToken(container, RENAME_ACTION_TOKENS) &&
    hasMenuToken(container, DELETE_ACTION_TOKENS)
  );
}

function summarizeChatMenu(container: HTMLElement): {
  pin: boolean;
  rename: boolean;
  delete: boolean;
  recognizedActionCount: number;
} {
  const pin = hasMenuToken(container, PIN_ACTION_TOKENS);
  const rename = hasMenuToken(container, RENAME_ACTION_TOKENS);
  const deleteAction = hasMenuToken(container, DELETE_ACTION_TOKENS);
  return {
    pin,
    rename,
    delete: deleteAction,
    recognizedActionCount: [pin, rename, deleteAction].filter(Boolean).length
  };
}

function isRowInChatsList(row: HTMLElement | null): boolean {
  if (!row) return false;
  const sidebarRoot = findSidebarRoot();
  if (!sidebarRoot || !sidebarRoot.contains(row)) return false;
  if (row.closest('#gemini-projects-host')) return false;
  if (row.getAttribute('data-test-id') === 'conversation' || row.closest('[data-test-id="conversation"]')) {
    return true;
  }
  const chatsHeader = findChatsSection(sidebarRoot);
  if (!chatsHeader) return false;
  const chatsList = findChatsListContainer(chatsHeader);
  if (!chatsList) return false;
  return chatsList.contains(row);
}

function isElementStillVisible(el: HTMLElement | null): boolean {
  return Boolean(
    el &&
      el.isConnected &&
      el.getClientRects().length > 0 &&
      getComputedStyle(el).visibility !== 'hidden'
  );
}

// Shadow DOM 子菜单位于 CDK 遮罩层之上，且 kebab 按钮在遮罩激活时未必带有 aria-expanded="true" 或支持二次点击关闭，
// 因此依次通过 CDK backdrop 点击、Escape 键盘事件与触发按钮兜底关闭原生菜单。
export function dismissNativeMenu(menu: HTMLElement | null, nativeButton: HTMLElement | null): void {
  if (!menu || !isElementStillVisible(menu)) {
    if (!menu && nativeButton?.isConnected && nativeButton.getAttribute('aria-expanded') === 'true') {
      nativeButton.click();
    }
    return;
  }

  const backdrop = menu
    .closest('.cdk-overlay-container')
    ?.querySelector<HTMLElement>('.cdk-overlay-backdrop-showing, .cdk-overlay-backdrop');
  backdrop?.click();

  if (isElementStillVisible(menu)) {
    const escapeInit: KeyboardEventInit = {
      key: 'Escape',
      code: 'Escape',
      keyCode: 27,
      which: 27,
      bubbles: true,
      cancelable: true
    };
    if (menu.isConnected) {
      menu.dispatchEvent(new KeyboardEvent('keydown', escapeInit));
    }
    // 新版 Base UI 菜单在 document 上监听 Escape，仅派发给 menu 节点无法关闭。
    if (isElementStillVisible(menu)) {
      document.dispatchEvent(new KeyboardEvent('keydown', escapeInit));
    }
  }

  if (
    !backdrop &&
    isElementStillVisible(menu) &&
    nativeButton?.isConnected &&
    nativeButton.getAttribute('aria-expanded') === 'true'
  ) {
    nativeButton.click();
  }
}

export interface RectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

// Base UI 菜单入场带 scale(0.8 -> 1) 动画；若在动画尚未结束时展开二级子菜单，
// 直接用 getBoundingClientRect() 会读到缩小的矩形导致子菜单压在父菜单上或错位。
// 当外层 positioner 已有最终 translate 位移时，按未缩放的 offset 几何还原最终目标锚点。
export function resolveUnscaledAnchorRect(params: {
  itemRect: RectBox;
  itemOffset: { left: number; top: number; width: number; height: number };
  positionerTranslate: { x: number; y: number } | null;
  viewport: { width: number; height: number };
}): RectBox {
  const { itemRect, itemOffset, positionerTranslate, viewport } = params;
  if (
    positionerTranslate &&
    itemOffset.width > 0 &&
    itemOffset.height > 0 &&
    itemRect.width > 0
  ) {
    const scaleX = itemRect.width / itemOffset.width;
    if (scaleX > 0.5 && scaleX < 0.99) {
      const left = positionerTranslate.x + itemOffset.left;
      const top = positionerTranslate.y + itemOffset.top;
      const right = left + itemOffset.width;
      const bottom = top + itemOffset.height;
      if (right > 0 && bottom > 0 && left < viewport.width && top < viewport.height) {
        return {
          left,
          top,
          right,
          bottom,
          width: itemOffset.width,
          height: itemOffset.height
        };
      }
    }
  }
  return itemRect;
}

function parsePositionerTranslate(el: HTMLElement | null): { x: number; y: number } | null {
  if (!el) return null;
  const style = window.getComputedStyle(el);
  if (style.position !== 'absolute' && style.position !== 'fixed') return null;
  const transform = style.transform;
  if (!transform || transform === 'none') return null;
  const match2d = transform.match(/^matrix\(([^)]+)\)$/);
  if (match2d) {
    const parts = match2d[1].split(',').map((v) => Number(v.trim()));
    if (parts.length === 6 && parts.every(Number.isFinite) && Math.abs(parts[0] - 1) < 0.01 && Math.abs(parts[3] - 1) < 0.01) {
      return { x: parts[4], y: parts[5] };
    }
  }
  const match3d = transform.match(/^matrix3d\(([^)]+)\)$/);
  if (match3d) {
    const parts = match3d[1].split(',').map((v) => Number(v.trim()));
    if (parts.length === 16 && parts.every(Number.isFinite) && Math.abs(parts[0] - 1) < 0.01 && Math.abs(parts[5] - 1) < 0.01) {
      return { x: parts[12], y: parts[13] };
    }
  }
  return null;
}

function getOffsetWithinAncestor(el: HTMLElement, ancestor: HTMLElement): { left: number; top: number } {
  let left = 0;
  let top = 0;
  let current: HTMLElement | null = el;
  while (current && current !== ancestor) {
    left += current.offsetLeft;
    top += current.offsetTop;
    current = current.offsetParent instanceof HTMLElement && ancestor.contains(current.offsetParent)
      ? current.offsetParent
      : null;
  }
  return { left, top };
}

function measureSubmenuAnchorRect(item: HTMLElement, nativeMenu: HTMLElement | null): DOMRect {
  const itemRect = item.getBoundingClientRect();
  const positioner = nativeMenu?.parentElement ?? null;
  const positionerTranslate = parsePositionerTranslate(positioner);
  const offset = nativeMenu && positioner ? getOffsetWithinAncestor(item, positioner) : { left: item.offsetLeft, top: item.offsetTop };
  const resolved = resolveUnscaledAnchorRect({
    itemRect: {
      left: itemRect.left,
      top: itemRect.top,
      right: itemRect.right,
      bottom: itemRect.bottom,
      width: itemRect.width,
      height: itemRect.height
    },
    itemOffset: {
      left: offset.left,
      top: offset.top,
      width: item.offsetWidth,
      height: item.offsetHeight
    },
    positionerTranslate,
    viewport: { width: window.innerWidth, height: window.innerHeight }
  });
  return new DOMRect(resolved.left, resolved.top, resolved.width, resolved.height);
}

export function attachChatMenuEnhancer(options: ChatMenuEnhancerOptions): () => void {
  const lifecycle = new AbortController();
  let session: AbortController | null = null;
  let nativeMenu: HTMLElement | null = null;
  let trigger: HTMLElement | null = null;
  let kebab: HTMLElement | null = null;
  let submenu: HTMLElement | null = null;
  let submenuPositionObserver: MutationObserver | null = null;
  let submenuPointerActive = false;
  let closePendingAfterSubmenuPointer = false;
  let submenuPointerReleaseTimer: number | null = null;
  const submenuIntent = createSubmenuIntent({
    getSubmenu: () => submenu,
    getTrigger: () => trigger,
    isFocusInsideSubmenu: () => Boolean(submenu?.contains(options.overlayShadow.activeElement)),
    onClose: () => closeSubmenu(),
    signal: lifecycle.signal
  });

  function clearSubmenuPointerState() {
    submenuPointerActive = false;
    closePendingAfterSubmenuPointer = false;
    if (submenuPointerReleaseTimer !== null) {
      window.clearTimeout(submenuPointerReleaseTimer);
      submenuPointerReleaseTimer = null;
    }
  }

  function scheduleSubmenuPointerRelease() {
    if (!submenuPointerActive) return;
    if (submenuPointerReleaseTimer !== null) {
      window.clearTimeout(submenuPointerReleaseTimer);
    }
    // 延迟至下一宏任务释放按压保护，确保紧随 mouseup/pointerup 的同步 click 先完成 button.onclick。
    submenuPointerReleaseTimer = window.setTimeout(() => {
      submenuPointerReleaseTimer = null;
      const shouldClose = closePendingAfterSubmenuPointer;
      submenuPointerActive = false;
      closePendingAfterSubmenuPointer = false;
      if (shouldClose && submenu) {
        close();
      }
    }, 0);
  }

  function closeSubmenu(restoreFocus = false, immediate = false) {
    submenuIntent.reset();
    submenuPositionObserver?.disconnect();
    submenuPositionObserver = null;
    const closing = submenu;
    submenu = null;
    if (closing) {
      if (immediate) closing.remove();
      else hideSurface(closing, () => closing.remove());
    }
    trigger?.setAttribute('aria-expanded', 'false');
    trigger?.style.setProperty('background', 'transparent', 'important');
    if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
  }

  function retireTrigger(exitingTrigger: HTMLElement | null, exitingMenu: HTMLElement | null, immediateRemove: boolean) {
    if (!exitingTrigger) return;
    if (immediateRemove || !exitingMenu || !exitingMenu.isConnected) {
      exitingTrigger.remove();
      return;
    }
    // 退场中的 Base UI 菜单若被同步删掉注入项会瞬减 36px，触发 Floating UI 在 ending 动画期间从 top 翻回 bottom。
    // 保持节点占位至门户退场卸载，仅禁用交互，避免退场跳边；若菜单未卸载则在 400ms 后兜底清理。
    exitingTrigger.setAttribute('aria-expanded', 'false');
    exitingTrigger.setAttribute('aria-disabled', 'true');
    if (exitingTrigger instanceof HTMLButtonElement) {
      exitingTrigger.disabled = true;
    }
    exitingTrigger.style.setProperty('pointer-events', 'none', 'important');
    window.setTimeout(() => {
      if (exitingTrigger.isConnected && (!exitingMenu.isConnected || !isMenuRootVisible(exitingMenu))) {
        exitingTrigger.remove();
      }
    }, 400);
  }

  function close(restoreFocus = false, optionsClose?: { immediateRemoveTrigger?: boolean }) {
    clearSubmenuPointerState();
    closeSubmenu(false, true);
    session?.abort();
    session = null;
    const prevTrigger = trigger;
    const prevMenu = nativeMenu;
    trigger = null;
    nativeMenu = null;
    retireTrigger(prevTrigger, prevMenu, Boolean(optionsClose?.immediateRemoveTrigger));
    if (restoreFocus && kebab?.isConnected) kebab.focus({ preventScroll: true });
    kebab = null;
  }

  function openSubmenu(item: HTMLElement, conversationId: string, keyboard: boolean) {
    submenuIntent.reset();
    if (submenu) {
      if (keyboard) submenu.querySelector('button')?.focus();
      return;
    }
    ensureSubmenuStyles(options.overlayShadow);
    const menu = document.createElement('div');
    menu.className = 'gp-move-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Move to Project');
    submenu = menu;
    trigger?.setAttribute('aria-expanded', 'true');
    trigger?.style.setProperty('background', resolveGeminiTheme() === 'dark' ? 'rgba(255, 255, 255, 0.08)' : '#f1f3f4', 'important');
    const layer = options.overlayShadow.getElementById('gp-overlay-layer') ?? options.overlayShadow;
    layer.appendChild(menu);

    function addAction(label: string, icon: string, action: () => void, project?: Project) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'gp-move-item';
      button.setAttribute('role', 'menuitem');
      button.innerHTML = icon;
      const text = document.createElement('span');
      text.textContent = label;
      button.appendChild(text);
      if (project) button.insertAdjacentHTML('beforeend', renderProjectPin(project));
      button.onclick = () => {
        const currentNativeMenu = nativeMenu;
        const nativeButton = kebab;
        clearSubmenuPointerState();
        // 先派发 Escape 真正关闭原生菜单（dismissNativeMenu 会检查 visibility），再隐藏退场门户，
        // 避免随后 action() 隐藏原生聊天行时 Base UI 将退场菜单瞬移至左上角 (0, 0)。
        dismissNativeMenu(currentNativeMenu, nativeButton);
        suppressClosingNativeMenu(currentNativeMenu);
        close(false);
        action();
      };
      menu.appendChild(button);
    }

    addAction('New Project', renderIconSvg('default'), () => options.onCreateProject(conversationId));
    const current = options.getChatProjectId(conversationId);
    for (const project of sortedProjects(options.getProjects())) {
      if (project.id === current) continue;
      addAction(project.name, renderIconSvg(project.icon, project.iconStyle, project.color),
        () => options.onMoveChat(conversationId, project.id), project);
    }
    if (current) addAction('Remove from Project', '', () => options.onMoveChat(conversationId, null));

    menu.addEventListener('pointerdown', (event) => {
      submenuPointerActive = true;
      event.stopPropagation();
    });
    menu.addEventListener('mousedown', (event) => {
      submenuPointerActive = true;
      event.stopPropagation();
    });
    menu.onmouseenter = () => submenuIntent.cancelClose();
    menu.onmouseleave = (event) => {
      if (event.relatedTarget instanceof Node && trigger?.contains(event.relatedTarget)) return;
      submenuIntent.scheduleClose({ x: event.clientX, y: event.clientY });
    };
    menu.onkeydown = (event) => {
      if (event.key === 'Escape' || event.key === 'ArrowLeft') {
        event.preventDefault();
        event.stopPropagation();
        closeSubmenu(true);
      } else if (event.key === 'Tab') {
        closeSubmenu(true);
      } else {
        moveMenuFocus(menu, event);
      }
    };

    const positionSubmenu = (updateOrigin: boolean) => {
      if (!item.isConnected || !menu.isConnected) return;
      const anchor = measureSubmenuAnchorRect(item, nativeMenu);
      const left = Math.max(8, Math.min(
        anchor.right + menu.offsetWidth <= window.innerWidth - 8 ? anchor.right : anchor.left - menu.offsetWidth,
        window.innerWidth - menu.offsetWidth - 8
      ));
      const top = Math.max(8, Math.min(anchor.top, window.innerHeight - menu.offsetHeight - 8));
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
      if (updateOrigin) {
        setSurfaceOrigin(menu, anchor, left, top);
      }
    };

    showSurface(menu, 'menu', 'block', () => positionSubmenu(true));

    const positioner = nativeMenu?.parentElement;
    if (positioner && positioner !== document.body) {
      submenuPositionObserver = new MutationObserver(() => {
        if (submenu === menu && nativeMenu && !nativeMenu.hasAttribute('data-closed') && !nativeMenu.hasAttribute('data-ending-style')) {
          positionSubmenu(false);
        }
      });
      submenuPositionObserver.observe(positioner, { attributes: true, attributeFilter: ['style', 'data-side'] });
    }

    if (keyboard) menu.querySelector('button')?.focus();
  }

  function begin(target: Element) {
    if (isNativeActionProxyActive()) return;
    const button = target.closest<HTMLElement>('button, [role="button"], [aria-haspopup]');
    if (!button || !isChatKebabButton(button)) return;
    // 再次点击当前已展开菜单对应的同一按钮（用于收起）时，不拆掉重注，避免收起前闪烁。
    if (kebab === button && nativeMenu && isMenuRootVisible(nativeMenu)) return;
    // 在清理旧会话前记录按下瞬间已可见的原生菜单，避免从会话 A 切到同名或无标签会话 B 时误注进即将退场的 A。
    const preExistingMenus = new Set<HTMLElement>(collectVisibleNativeMenuRoots());
    close();
    const row = findChatRowFromTarget(button);
    const href = row?.querySelector<HTMLAnchorElement>('a[href*="/app/"]')?.href;
    const conversationId = getConversationId(href) ?? getConversationIdFromChatRow(row);
    if (!conversationId) return;

    kebab = button;
    const controller = new AbortController();
    session = controller;
    const { signal } = controller;
    let frame = 0;
    let injected = false;
    let injecting = false;
    let deferredFailedRoot: HTMLElement | null = null;
    // 用绝对时间上限替代固定帧数，避免 120Hz 屏幕下 30 帧仅 ~250ms 导致鼠标按下略久于 click 时漏注。
    const deadline = performance.now() + 1200;

    let mountObserver: MutationObserver | null = null;
    const stopSearching = () => {
      mountObserver?.disconnect();
      mountObserver = null;
      cancelAnimationFrame(frame);
      frame = 0;
    };

    const pruneClosedPreExisting = () => {
      for (const existing of Array.from(preExistingMenus)) {
        if (!existing.isConnected || !isMenuRootVisible(existing)) {
          preExistingMenus.delete(existing);
        }
      }
    };

    const tryInject = (fromMutation: boolean): boolean => {
      if (injected || signal.aborted || injecting) return true;
      if (performance.now() >= deadline) {
        close();
        return true;
      }
      pruneClosedPreExisting();
      const root = findBestMenuRoot(button, preExistingMenus);
      if (!root) return false;
      // 同一候选菜单在微任务校验失败（例如尚未完成布局尺寸）时，避免 mountObserver 因插入/移除自身节点陷入微任务死循环，
      // 改为交由下一帧 requestAnimationFrame 重试。
      if (fromMutation && root === deferredFailedRoot) return false;

      injecting = true;
      let candidateMenu: HTMLElement;
      let candidateTrigger: HTMLElement | null;
      try {
        candidateMenu = findActualMenuRoot(findMenuContainer(root));
        candidateTrigger = injectMoveToProject(candidateMenu, {
          hoverEnter: (item) => submenuIntent.scheduleOpen(() => openSubmenu(item, conversationId, false)),
          open: (item, keyboard) => openSubmenu(item, conversationId, keyboard),
          leave: (origin) => submenuIntent.scheduleClose(origin),
          close,
          onExportMarkdown: options.onExportChat
            ? () => {
                const menuToClose = nativeMenu ?? candidateMenu;
                const btnToClose = kebab;
                close();
                dismissNativeMenu(menuToClose, btnToClose);
                options.onExportChat?.(conversationId, 'markdown');
              }
            : undefined,
          onExportPdf: options.onExportChat
            ? () => {
                const menuToClose = nativeMenu ?? candidateMenu;
                const btnToClose = kebab;
                close();
                dismissNativeMenu(menuToClose, btnToClose);
                options.onExportChat?.(conversationId, 'pdf');
              }
            : undefined
        });
      } finally {
        injecting = false;
      }

      if (!candidateTrigger) {
        deferredFailedRoot = root;
        return false;
      }

      deferredFailedRoot = null;
      injected = true;
      stopSearching();
      nativeMenu = candidateMenu;
      trigger = candidateTrigger;
      const observer = new MutationObserver(() => {
        // Gemini 的菜单容器可在可见时被设为 pointer-events: none。
        if (!trigger?.isConnected || !nativeMenu?.getClientRects().length ||
            getComputedStyle(nativeMenu).visibility === 'hidden' ||
            nativeMenu.hasAttribute('data-closed') ||
            nativeMenu.hasAttribute('data-ending-style')) {
          if (submenuPointerActive && submenu?.isConnected) {
            closePendingAfterSubmenuPointer = true;
            return;
          }
          close();
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      observer.observe(nativeMenu, { attributes: true, attributeFilter: ['class', 'style', 'hidden', 'data-closed', 'data-ending-style'] });
      signal.addEventListener('abort', () => observer.disconnect(), { once: true });
      return true;
    };

    if (tryInject(false)) return;

    // 抢在 Base UI / Floating UI 首次 computePosition 前于菜单挂载的同一微任务同步注入，
    // 防止后注入第 8 项撑高菜单导致弹出后从 bottom 翻转跳边到 top。
    mountObserver = new MutationObserver((mutations) => {
      if (injecting || injected || signal.aborted) return;
      if (performance.now() >= deadline) {
        close();
        return;
      }
      // 忽略仅由扩展自身注入/清理 Move to Project 产生的变更，防止自激微任务循环。
      const hasExternalMutation = mutations.some((mutation) => {
        const nodes = [...Array.from(mutation.addedNodes), ...Array.from(mutation.removedNodes)];
        return nodes.some((node) => !(node instanceof Element && node.hasAttribute(MENU_ITEM_ATTR)));
      });
      if (!hasExternalMutation) return;
      tryInject(true);
    });
    mountObserver.observe(document.body, { childList: true, subtree: true });

    const pollFrame = () => {
      deferredFailedRoot = null;
      if (tryInject(false)) return;
      if (performance.now() < deadline) frame = requestAnimationFrame(pollFrame);
      else close();
    };
    frame = requestAnimationFrame(pollFrame);
    signal.addEventListener('abort', stopSearching, { once: true });
  }

  const guardSubmenuPointerDown = (event: Event): boolean => {
    if (!submenu || !event.composedPath().includes(submenu)) return false;
    submenuPointerActive = true;
    if (submenuPointerReleaseTimer !== null) {
      window.clearTimeout(submenuPointerReleaseTimer);
      submenuPointerReleaseTimer = null;
    }
    // 阻断同在 document capture 阶段监听的 Base UI outside-press，防止按下瞬间卸载原生菜单和子菜单。
    event.stopImmediatePropagation();
    return true;
  };

  document.addEventListener('pointerdown', (event) => {
    if (guardSubmenuPointerDown(event)) return;
    if (event.target instanceof Element) begin(event.target);
  }, { signal: lifecycle.signal, capture: true });
  document.addEventListener('mousedown', (event) => {
    guardSubmenuPointerDown(event);
  }, { signal: lifecycle.signal, capture: true });
  window.addEventListener('pointerup', scheduleSubmenuPointerRelease, { signal: lifecycle.signal, capture: true });
  window.addEventListener('pointercancel', scheduleSubmenuPointerRelease, { signal: lifecycle.signal, capture: true });
  window.addEventListener('blur', scheduleSubmenuPointerRelease, { signal: lifecycle.signal });
  document.addEventListener('click', (event) => {
    const path = event.composedPath();
    if (submenu && path.includes(submenu)) return;
    // Base UI 菜单在 click 阶段挂载而非 pointerdown；鼠标按下超过轮询窗口或首次未命中时在 click 重新触发注入。
    if (!nativeMenu && event.target instanceof Element) begin(event.target);
    if (!path.includes(kebab!) && !path.includes(nativeMenu!) && !path.includes(submenu!)) close();
  }, { signal: lifecycle.signal, capture: true });
  document.addEventListener('keydown', (event) => {
    if (['Enter', ' '].includes(event.key) && !event.repeat && event.target instanceof Element) begin(event.target);
    if (event.key === 'Escape' && !event.composedPath().includes(submenu!) && event.target !== trigger) close();
    if (event.key !== 'ArrowDown' || !trigger || !nativeMenu) return;
    const nativeItems = Array.from(nativeMenu.querySelectorAll('[role="menuitem"], button')).filter((item) => item !== trigger);
    if (nativeItems.at(-1) === event.target) {
      event.preventDefault();
      event.stopPropagation();
      // 短视口可滚动菜单中，扩展项可能位于底部裁切区之外，聚焦前先滚入可见区域。
      trigger.scrollIntoView({ block: 'nearest' });
      trigger.focus({ preventScroll: true });
    }
  }, { signal: lifecycle.signal, capture: true });
  document.addEventListener('scroll', (event) => {
    if (!submenu || !(event.target instanceof Node)) return;
    const scrolledKebabContainer = Boolean(kebab && event.target.contains(kebab));
    const scrolledMenuContainer = Boolean(
      nativeMenu && (event.target === nativeMenu || event.target.contains(nativeMenu) || nativeMenu.contains(event.target))
    );
    if (scrolledKebabContainer || scrolledMenuContainer) closeSubmenu();
  }, { signal: lifecycle.signal, capture: true });
  window.addEventListener('resize', () => {
    if (submenu) closeSubmenu(false, true);
    if (nativeMenu && !isMenuRootVisible(nativeMenu)) close();
  }, { signal: lifecycle.signal });

  return () => {
    close(false, { immediateRemoveTrigger: true });
    lifecycle.abort();
  };
}

export function moveMenuFocus(menu: HTMLElement, event: KeyboardEvent) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button'))
    .filter((item) => item.getClientRects().length > 0 && !item.disabled);
  if (!items.length) return;
  const current = items.indexOf(event.target as HTMLButtonElement);
  let index: number;
  if (event.key === 'Home') {
    index = 0;
  } else if (event.key === 'End') {
    index = items.length - 1;
  } else if (current < 0) {
    index = event.key === 'ArrowUp' ? items.length - 1 : 0;
  } else {
    index = (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  }
  event.preventDefault();
  event.stopPropagation();
  items[index].focus();
}

export function isChatKebabButton(el: HTMLElement): boolean {
  const button = el.closest('button,[role="button"],div,[aria-label]') as HTMLElement | null;
  if (!button) return false;
  const row = findChatRowFromTarget(button);
  if (!isRowInChatsList(row)) {
    return false;
  }
  const conversationId = getConversationIdFromChatRow(row);
  if (!conversationId) {
    return false;
  }
  const labelRaw = button.getAttribute('aria-label') || button.getAttribute('title') || '';
  const label = labelRaw.toLowerCase();
  const hasMenuAttr = button.getAttribute('aria-haspopup') === 'menu' || button.getAttribute('aria-expanded') === 'true';
  const text = (button.textContent || '').trim();
  const hasDots = text === '⋮' || text === '...' || text === '…';
  const labelHit = [
    'more',
    'menu',
    'options',
    'open menu',
    'conversation actions',
    'open menu for conversation actions',
    '更多',
    '菜单',
    '选项',
    '菜單',
    '選單',
    '選項'
  ].some((token) => label.includes(token));
  return hasMenuAttr || hasDots || labelHit;
}

function collectSearchRoots(): (Document | ShadowRoot)[] {
  const roots: (Document | ShadowRoot)[] = [document];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
  let current = walker.currentNode as Element | null;
  while (current) {
    const element = current as HTMLElement;
    if (element.shadowRoot && element.id !== 'gemini-projects-overlay' && element.id !== 'gp-prompt-picker-root') {
      roots.push(element.shadowRoot);
    }
    current = walker.nextNode() as Element | null;
  }
  return roots;
}

function collectVisibleNativeMenuRoots(): HTMLElement[] {
  const roots = collectSearchRoots();
  const candidates: HTMLElement[] = [];
  roots.forEach((root) => {
    candidates.push(...Array.from(root.querySelectorAll<HTMLElement>('[role="menu"], [role="listbox"]')));
  });
  return candidates.filter((menu) => isMenuRootVisible(menu) && isGeminiChatMenu(menu));
}

function findBestMenuRoot(targetEl?: HTMLElement, preExistingMenus?: ReadonlySet<HTMLElement>): HTMLElement | null {
  const controlledId = (targetEl?.getAttribute('aria-controls') || '').trim();
  const targetLabel = (targetEl?.getAttribute('aria-label') || '').trim();
  const visibleCandidates = collectVisibleNativeMenuRoots().filter((menu) => {
    // 排除按下触发器前就已展开的旧会话菜单，除非触发器通过 aria-controls 明确绑定到该节点 ID。
    if (preExistingMenus?.has(menu) && (!controlledId || menu.id !== controlledId)) {
      return false;
    }
    // 若触发按钮与 Base UI 菜单都带 aria-label，严格排除其他会话残留的菜单，防止错注到旧菜单里。
    const menuLabel = (menu.getAttribute('aria-label') || '').trim();
    if (targetLabel && menuLabel && menuLabel !== targetLabel) return false;
    return true;
  });
  if (!visibleCandidates.length) return null;

  if (controlledId) {
    const controlled = visibleCandidates.find((menu) => menu.id === controlledId);
    if (controlled) return controlled;
  }

  if (targetLabel) {
    const exactOwned = visibleCandidates.find((menu) => (menu.getAttribute('aria-label') || '').trim() === targetLabel);
    if (exactOwned) return exactOwned;
  }

  const byHits = visibleCandidates
    .map((menu) => {
      const rect = menu.getBoundingClientRect();
      const area = rect.width * rect.height;
      return { menu, hits: countMenuTokens(menu, MENU_TOKENS), area };
    })
    .sort((a, b) => {
      if (b.hits !== a.hits) return b.hits - a.hits;
      return a.area - b.area;
    });

  if (byHits[0]?.hits >= 2) {
    return byHits[0].menu;
  }

  if (targetEl) {
    const fromPoint = findMenuFromPoint(targetEl);
    if (fromPoint) return fromPoint;
    return pickClosestMenu(visibleCandidates, targetEl);
  }

  return pickTopmostMenu(visibleCandidates);
}

function findMenuFromPoint(targetEl: HTMLElement): HTMLElement | null {
  const rect = targetEl.getBoundingClientRect();
  const x = Math.min(window.innerWidth - 4, Math.max(0, rect.right + 8));
  const y = Math.min(window.innerHeight - 4, Math.max(0, rect.top + 8));
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  if (!el) return null;
  const menu = el.closest<HTMLElement>('[role="menu"], [role="listbox"]');
  if (menu && isMenuRootVisible(menu) && isGeminiChatMenu(menu)) {
    return menu;
  }
  return null;
}

function pickClosestMenu(menus: HTMLElement[], targetEl: HTMLElement): HTMLElement | null {
  const targetRect = targetEl.getBoundingClientRect();
  let bestMenu: HTMLElement | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  menus.forEach((menu) => {
    const rect = menu.getBoundingClientRect();
    const dx = rect.left - targetRect.right;
    const dy = rect.top - targetRect.top;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestMenu = menu;
    }
  });
  return bestMenu;
}

function pickTopmostMenu(menus: HTMLElement[]): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestZ = -Infinity;
  menus.forEach((menu) => {
    const z = getZIndex(menu);
    if (z > bestZ) {
      bestZ = z;
      best = menu;
    }
  });
  return best || menus[0] || null;
}

function getZIndex(element: HTMLElement): number {
  const z = window.getComputedStyle(element).zIndex;
  const parsed = Number(z);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function isGeminiChatMenu(root: HTMLElement): boolean {
  if (hasRequiredChatActions(root)) {
    return true;
  }
  const summary = summarizeChatMenu(root);
  return summary.recognizedActionCount >= 2 && (summary.pin || summary.rename || summary.delete);
}

interface NativeMenuItemMetrics {
  padStart: number;
  padEnd: number;
  iconBoxSize: number;
  iconVisualSize: number;
  gap: number;
  height: number;
  borderRadius: string;
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  lineHeight: string;
  letterSpacing: string;
  color: string;
}

function isNativeIconElement(el: Element): boolean {
  if (el.closest('mat-icon, gem-icon, svg')) return true;
  const fontFamily = getComputedStyle(el).fontFamily.toLowerCase();
  return /symbols|material\s+icons/.test(fontFamily);
}

function findNativeMenuIcon(item: HTMLElement): HTMLElement | null {
  const explicit = item.querySelector<HTMLElement>('mat-icon, gem-icon, svg');
  if (explicit) return explicit;
  for (const el of Array.from(item.querySelectorAll<HTMLElement>('span, i'))) {
    if (el.children.length === 0 && isNativeIconElement(el)) {
      return el;
    }
  }
  return null;
}

function findNativeMenuLabelInfo(item: HTMLElement): { rect: DOMRect; style: CSSStyleDeclaration } | null {
  const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (!parent || isNativeIconElement(parent)) continue;
    const raw = node.textContent || '';
    const firstNonSpace = raw.search(/\S/);
    if (firstNonSpace < 0) continue;
    const end = raw.trimEnd().length;
    const range = document.createRange();
    range.setStart(node, firstNonSpace);
    range.setEnd(node, end);
    const rect = range.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return { rect, style: getComputedStyle(parent) };
    }
  }
  return null;
}

function measureNativeMenuItemMetrics(referenceItem?: HTMLElement): NativeMenuItemMetrics {
  const defaults: NativeMenuItemMetrics = {
    padStart: 8,
    padEnd: 8,
    iconBoxSize: 20,
    iconVisualSize: 18,
    gap: 8,
    height: 36,
    borderRadius: PILL_RADIUS,
    fontFamily: UI_FONT_STACK,
    fontSize: '13px',
    fontWeight: '400',
    lineHeight: '17px',
    letterSpacing: 'normal',
    color: 'inherit'
  };
  if (!referenceItem) return defaults;

  const itemRect = referenceItem.getBoundingClientRect();
  const itemStyle = getComputedStyle(referenceItem);
  const isRtl = itemStyle.direction === 'rtl';
  // Base UI 菜单入场带 scale 动画，用 offsetWidth/offsetHeight 还原未缩放几何，避免注入项被缩成 29px。
  const rawScaleX = referenceItem.offsetWidth > 0 && itemRect.width > 0
    ? itemRect.width / referenceItem.offsetWidth
    : 1;
  const scaleX = rawScaleX > 0.5 && rawScaleX < 1.5 ? rawScaleX : 1;

  const cssPadStart = parseFloat(isRtl ? itemStyle.paddingRight : itemStyle.paddingLeft);
  const cssPadEnd = parseFloat(isRtl ? itemStyle.paddingLeft : itemStyle.paddingRight);
  let padStart = Number.isFinite(cssPadStart) && cssPadStart > 0 ? Math.round(cssPadStart) : defaults.padStart;
  const padEnd = Number.isFinite(cssPadEnd) && cssPadEnd > 0 ? Math.round(cssPadEnd) : defaults.padEnd;

  const nativeIcon = findNativeMenuIcon(referenceItem);
  const iconRect = nativeIcon?.getBoundingClientRect();
  const unscaledIconWidth = iconRect ? iconRect.width / scaleX : 0;
  const hasIconRect = Boolean(iconRect && unscaledIconWidth >= 12 && unscaledIconWidth <= 32 && itemRect.width > 0);
  const iconBoxSize = hasIconRect ? Math.round(unscaledIconWidth) : defaults.iconBoxSize;
  if (hasIconRect) {
    const measuredStart = Math.round(
      (isRtl ? itemRect.right - iconRect!.right : iconRect!.left - itemRect.left) / scaleX
    );
    if (measuredStart >= 0 && measuredStart <= 32) {
      padStart = measuredStart;
    }
  }
  // Material font icons (20px box) have ~2px optical inset around the glyph; scaling our 24px-viewBox SVG by -2px matches visual weight and left edge.
  const iconVisualSize = Math.max(14, iconBoxSize - 2);

  const labelInfo = findNativeMenuLabelInfo(referenceItem);
  let gap = defaults.gap;
  if (labelInfo && hasIconRect) {
    const measuredGap = Math.round(
      (isRtl ? iconRect!.left - labelInfo.rect.right : labelInfo.rect.left - iconRect!.right) / scaleX
    );
    if (measuredGap >= 4 && measuredGap <= 28) {
      gap = measuredGap;
    }
  } else if (labelInfo && itemRect.width > 0) {
    const labelStart = Math.round(
      (isRtl ? itemRect.right - labelInfo.rect.right : labelInfo.rect.left - itemRect.left) / scaleX
    );
    const derivedGap = labelStart - padStart - iconBoxSize;
    if (derivedGap >= 4 && derivedGap <= 28) {
      gap = derivedGap;
    }
  }

  const textStyle = labelInfo?.style ?? itemStyle;
  const unscaledHeight = referenceItem.offsetHeight || parseFloat(itemStyle.height) || itemRect.height;
  const height = unscaledHeight >= 28 && unscaledHeight <= 56 ? Math.round(unscaledHeight) : defaults.height;

  return {
    padStart,
    padEnd,
    iconBoxSize,
    iconVisualSize,
    gap,
    height,
    borderRadius: itemStyle.borderRadius && itemStyle.borderRadius !== '0px' ? itemStyle.borderRadius : defaults.borderRadius,
    fontFamily: textStyle.fontFamily || defaults.fontFamily,
    fontSize: textStyle.fontSize || defaults.fontSize,
    fontWeight: textStyle.fontWeight || defaults.fontWeight,
    lineHeight: textStyle.lineHeight && textStyle.lineHeight !== 'normal' ? textStyle.lineHeight : defaults.lineHeight,
    letterSpacing: textStyle.letterSpacing || defaults.letterSpacing,
    color: textStyle.color || defaults.color
  };
}

function injectMoveToProject(menuRoot: HTMLElement, actions: {
  hoverEnter: (item: HTMLElement) => void;
  open: (item: HTMLElement, keyboard: boolean) => void;
  leave: (origin: PointerPoint) => void;
  close: (restoreFocus: boolean) => void;
  onExportMarkdown?: () => void;
  onExportPdf?: () => void;
}): HTMLElement | null {
  const { container, deleteItem } = findMenuListContainer(menuRoot);
  if (!container || container === document.body || container === document.documentElement) {
    return null;
  }

  // Delete 项在新版 UI 中带红色警示色，优先以同级常规菜单项（如 Share/Rename）作为度量基准，避免误继承红色。
  const neutralSibling = Array.from(container.querySelectorAll<HTMLElement>('[role="menuitem"], button')).find(
    (el) => el !== deleteItem && !el.hasAttribute(MENU_ITEM_ATTR)
  );
  const metrics = measureNativeMenuItemMetrics(neutralSibling ?? deleteItem);

  const item = document.createElement('button');
  item.type = 'button';
  // 与原生 Base UI [role="menuitem"]（tabindex="-1"）保持一致，避免打开菜单时 FloatingFocusManager 将初始焦点抢到本项；
  // 键盘导航到达末项后仍可通过 trigger.focus() 正常聚焦。
  item.tabIndex = -1;
  item.setAttribute('aria-haspopup', 'menu');
  item.setAttribute('aria-expanded', 'false');
  item.style.width = '100%';
  item.style.pointerEvents = 'auto';
  item.setAttribute('role', 'menuitem');
  item.setAttribute(MENU_ITEM_ATTR, 'move-to-project');

  item.style.setProperty('display', 'flex', 'important');
  item.style.setProperty('align-items', 'center', 'important');
  item.style.setProperty('gap', `${metrics.gap}px`, 'important');
  item.style.textAlign = 'start';
  item.style.setProperty('height', `${metrics.height}px`, 'important');
  item.style.setProperty('min-height', `${metrics.height}px`, 'important');
  item.style.setProperty('max-height', `${metrics.height}px`, 'important');
  item.style.setProperty('flex-shrink', '0', 'important');
  item.style.setProperty('padding-top', '0', 'important');
  item.style.setProperty('padding-bottom', '0', 'important');
  item.style.setProperty('padding-inline-start', `${metrics.padStart}px`, 'important');
  item.style.setProperty('padding-inline-end', `${metrics.padEnd}px`, 'important');
  item.style.setProperty('margin', '0', 'important');
  item.style.setProperty('box-sizing', 'border-box', 'important');
  item.style.setProperty('cursor', 'pointer', 'important');
  item.style.setProperty('border-radius', metrics.borderRadius, 'important');
  item.style.setProperty('background', 'transparent', 'important');
  item.style.setProperty('color', metrics.color, 'important');
  item.style.setProperty('border', 'none', 'important');
  item.style.setProperty('font-family', metrics.fontFamily, 'important');
  item.style.setProperty('font-size', metrics.fontSize, 'important');
  item.style.setProperty('font-weight', metrics.fontWeight, 'important');
  item.style.setProperty('line-height', metrics.lineHeight, 'important');
  item.style.setProperty('letter-spacing', metrics.letterSpacing, 'important');

  const icon = document.createElement('span');
  icon.style.setProperty('width', `${metrics.iconBoxSize}px`, 'important');
  icon.style.setProperty('height', `${metrics.iconBoxSize}px`, 'important');
  icon.style.setProperty('flex', `0 0 ${metrics.iconBoxSize}px`, 'important');
  icon.style.display = 'inline-flex';
  icon.style.alignItems = 'center';
  icon.style.justifyContent = 'center';
  icon.innerHTML = renderUiIcon('folderPlus', metrics.iconVisualSize);

  const label = document.createElement('span');
  label.textContent = 'Move to Project';
  label.style.flex = '1';
  label.style.minWidth = '0';
  label.style.overflow = 'hidden';
  label.style.textOverflow = 'ellipsis';
  label.style.whiteSpace = 'nowrap';

  const arrow = document.createElement('span');
  arrow.style.display = 'inline-flex';
  arrow.style.flex = '0 0 16px';
  arrow.style.width = '16px';
  arrow.style.height = '16px';
  arrow.style.alignItems = 'center';
  arrow.style.justifyContent = 'center';
  arrow.style.opacity = '0.6';
  arrow.innerHTML = renderUiIcon('chevronRight', 16);

  item.appendChild(icon);
  item.appendChild(label);
  item.appendChild(arrow);

  item.addEventListener('mouseenter', () => actions.hoverEnter(item));
  item.addEventListener('mouseleave', (event) => actions.leave({ x: event.clientX, y: event.clientY }));
  item.addEventListener('focus', () => {
    if (item.matches(':focus-visible')) {
      item.style.outline = '2px solid currentColor';
      item.style.outlineOffset = '-2px';
    } else {
      item.style.outline = '';
    }
  });
  item.addEventListener('blur', () => { item.style.outline = ''; });
  item.addEventListener('click', (event) => {
    event.stopPropagation();
    actions.open(item, event.detail === 0);
  });
  item.addEventListener('keydown', (event) => {
    if (!['Enter', ' ', 'ArrowRight', 'ArrowUp', 'Escape'].includes(event.key)) return;
    if (event.key === 'ArrowUp') {
      const previous = item.previousElementSibling;
      if (!(previous instanceof HTMLElement)) return;
      previous.focus();
    } else if (event.key === 'Escape') {
      actions.close(true);
      return;
    } else {
      actions.open(item, true);
    }
    event.preventDefault();
    event.stopPropagation();
  });

  container.querySelectorAll(`[${MENU_ITEM_ATTR}]`).forEach((stale) => stale.remove());

  const insertParent = deleteItem?.parentNode || container;
  if (deleteItem?.parentNode) {
    deleteItem.parentNode.insertBefore(item, deleteItem.nextSibling);
  } else {
    insertParent.appendChild(item);
  }

  const ok = validateInjection(item, container);
  if (!ok.passed) {
    item.remove();
    return null;
  }

  const buildNativeActionItem = (
    attrValue: string,
    iconName: 'fileDown' | 'download',
    text: string,
    onClick: () => void
  ): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.tabIndex = -1;
    btn.setAttribute('role', 'menuitem');
    btn.setAttribute(MENU_ITEM_ATTR, attrValue);
    btn.style.width = '100%';
    btn.style.pointerEvents = 'auto';
    btn.style.setProperty('display', 'flex', 'important');
    btn.style.setProperty('align-items', 'center', 'important');
    btn.style.setProperty('gap', `${metrics.gap}px`, 'important');
    btn.style.textAlign = 'start';
    btn.style.setProperty('height', `${metrics.height}px`, 'important');
    btn.style.setProperty('min-height', `${metrics.height}px`, 'important');
    btn.style.setProperty('max-height', `${metrics.height}px`, 'important');
    btn.style.setProperty('flex-shrink', '0', 'important');
    btn.style.setProperty('padding-top', '0', 'important');
    btn.style.setProperty('padding-bottom', '0', 'important');
    btn.style.setProperty('padding-inline-start', `${metrics.padStart}px`, 'important');
    btn.style.setProperty('padding-inline-end', `${metrics.padEnd}px`, 'important');
    btn.style.setProperty('margin', '0', 'important');
    btn.style.setProperty('box-sizing', 'border-box', 'important');
    btn.style.setProperty('cursor', 'pointer', 'important');
    btn.style.setProperty('border-radius', metrics.borderRadius, 'important');
    btn.style.setProperty('background', 'transparent', 'important');
    btn.style.setProperty('color', metrics.color, 'important');
    btn.style.setProperty('border', 'none', 'important');
    btn.style.setProperty('font-family', metrics.fontFamily, 'important');
    btn.style.setProperty('font-size', metrics.fontSize, 'important');
    btn.style.setProperty('font-weight', metrics.fontWeight, 'important');
    btn.style.setProperty('line-height', metrics.lineHeight, 'important');
    btn.style.setProperty('letter-spacing', metrics.letterSpacing, 'important');
    const ic = document.createElement('span');
    ic.style.setProperty('width', `${metrics.iconBoxSize}px`, 'important');
    ic.style.setProperty('height', `${metrics.iconBoxSize}px`, 'important');
    ic.style.setProperty('flex', `0 0 ${metrics.iconBoxSize}px`, 'important');
    ic.style.display = 'inline-flex';
    ic.style.alignItems = 'center';
    ic.style.justifyContent = 'center';
    ic.innerHTML = renderUiIcon(iconName, metrics.iconVisualSize);
    const lbl = document.createElement('span');
    lbl.textContent = text;
    lbl.style.flex = '1';
    lbl.style.minWidth = '0';
    lbl.style.overflow = 'hidden';
    lbl.style.textOverflow = 'ellipsis';
    lbl.style.whiteSpace = 'nowrap';
    btn.appendChild(ic);
    btn.appendChild(lbl);
    btn.addEventListener('mouseenter', () => {
      btn.style.setProperty('background', 'rgba(128,128,128,0.12)', 'important');
    });
    btn.addEventListener('mouseleave', () => {
      btn.style.setProperty('background', 'transparent', 'important');
    });
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      onClick();
    });
    return btn;
  };

  let anchorSibling: Node = item;
  if (actions.onExportMarkdown) {
    const mdBtn = buildNativeActionItem('export-markdown', 'fileDown', 'Export chat (.md)', actions.onExportMarkdown);
    insertParent.insertBefore(mdBtn, anchorSibling.nextSibling);
    anchorSibling = mdBtn;
  }
  if (actions.onExportPdf) {
    const pdfBtn = buildNativeActionItem('export-pdf', 'download', 'Export chat (.pdf)', actions.onExportPdf);
    insertParent.insertBefore(pdfBtn, anchorSibling.nextSibling);
  }

  return item;
}

function validateInjection(item: HTMLElement, menuRoot: HTMLElement): { passed: boolean; overlap: number } {
  const menuRect = menuRoot.getBoundingClientRect();
  const itemRect = item.getBoundingClientRect();
  const overlapArea = intersectionArea(menuRect, itemRect);
  const itemArea = Math.max(1, itemRect.width * itemRect.height);
  const overlap = overlapArea / itemArea;
  const menuStyle = window.getComputedStyle(menuRoot);
  const isScrollableY =
    (menuStyle.overflowY === 'auto' || menuStyle.overflowY === 'scroll') &&
    menuRoot.scrollHeight > menuRoot.clientHeight + 2;
  const fitsHorizontally =
    itemRect.width > 0 &&
    itemRect.height > 0 &&
    itemRect.left >= menuRect.left - 2 &&
    itemRect.right <= menuRect.right + 2;
  const passed = menuRoot.contains(item) && (overlap >= 0.95 || (isScrollableY && fitsHorizontally));
  return { passed, overlap };
}

function intersectionArea(a: DOMRect, b: DOMRect): number {
  const x1 = Math.max(a.left, b.left);
  const y1 = Math.max(a.top, b.top);
  const x2 = Math.min(a.right, b.right);
  const y2 = Math.min(a.bottom, b.bottom);
  const w = Math.max(0, x2 - x1);
  const h = Math.max(0, y2 - y1);
  return w * h;
}

function isMenuRootVisible(element: HTMLElement): boolean {
  if (element.hasAttribute('data-closed') || element.hasAttribute('data-ending-style')) {
    return false;
  }
  if (element.hasAttribute('data-anchor-hidden') || element.closest('[data-anchor-hidden]')) {
    return false;
  }
  const portal = element.closest<HTMLElement>('[data-base-ui-portal]');
  if (portal) {
    const portalStyle = window.getComputedStyle(portal);
    if (portalStyle.display === 'none' || portalStyle.visibility === 'hidden' || portalStyle.opacity === '0') {
      return false;
    }
  }
  const style = window.getComputedStyle(element);
  if (style.display === 'none' || style.visibility === 'hidden') {
    return false;
  }
  // Base UI 刚挂载的 data-starting-style 菜单尚未完成 Floating UI 首次定位，允许按未缩放布局尺寸放行以便同步注入。
  if (element.hasAttribute('data-starting-style') && element.offsetWidth > 0 && element.offsetHeight > 0) {
    const layoutArea = element.offsetWidth * element.offsetHeight;
    const withinLayoutBounds =
      element.offsetWidth < window.innerWidth * 0.9 &&
      element.offsetHeight < window.innerHeight * 0.9;
    if (withinLayoutBounds && layoutArea > 2000) {
      return true;
    }
  }
  const rect = element.getBoundingClientRect();
  const inViewport =
    rect.width > 0 &&
    rect.height > 0 &&
    rect.right > 0 &&
    rect.bottom > 0 &&
    rect.left < window.innerWidth &&
    rect.top < window.innerHeight;
  const withinBounds = rect.width < window.innerWidth * 0.9 && rect.height < window.innerHeight * 0.9;
  const area = rect.width * rect.height;
  return inViewport && withinBounds && area > 2000;
}

function findMenuContainer(root: HTMLElement): HTMLElement {
  if (isMenuRootVisible(root) && isGeminiChatMenu(root)) {
    return root;
  }
  const candidates = Array.from(root.querySelectorAll<HTMLElement>('div, button, [role="menuitem"]'));
  for (const node of candidates) {
    const text = (node.textContent || '').toLowerCase();
    if (!MENU_TOKENS.some((token) => text.includes(token))) {
      continue;
    }
    let current: HTMLElement | null = node.parentElement;
    while (current && current !== document.body) {
      if (isGeminiChatMenu(current) && isMenuRootVisible(current)) {
        return current;
      }
      current = current.parentElement;
    }
  }
  return root;
}

function countMenuTokens(container: HTMLElement, tokens: string[]): number {
  let count = 0;
  const nodes = container.querySelectorAll<HTMLElement>('div, button, [role="menuitem"]');
  nodes.forEach((node) => {
    const text = (node.textContent || '').toLowerCase();
    if (tokens.some((token) => text.includes(token))) {
      count += 1;
    }
  });
  return count;
}

function ensureSubmenuStyles(shadow: ShadowRoot) {
  if (shadow.querySelector('style[data-gp="move-submenu"]')) return;
  const style = document.createElement('style');
  style.dataset.gp = 'move-submenu';
  style.textContent = `
    .gp-move-menu {
      position: fixed;
      min-width: 220px;
      max-width: calc(100vw - 16px);
      max-height: calc(100vh - 16px);
      overflow-y: auto;
      overscroll-behavior: contain;
      box-sizing: border-box;
      padding: var(--gp-menu-inset, 8px);
      border-radius: var(--gp-radius-menu, 25.6px);
      corner-shape: var(--gp-corner-shape, ${CONTINUOUS_CORNER_SHAPE});
      background: var(--gp-surface, #ffffff);
      color: var(--gp-fg, #141413);
      border: .5px solid var(--gp-border, rgb(31 30 29 / .15));
      box-shadow: var(--gp-shadow-menu, inset 0 1px 0 rgb(255 255 255 / .72), 0 12px 32px rgb(20 20 19 / .14), 0 2px 8px rgb(20 20 19 / .06));
      font-family: var(--gp-font-sans, ${UI_FONT_STACK});
      font-size: 14px;
      font-weight: 500;
      line-height: 20px;
      display: none;
      pointer-events: auto;
      z-index: 2147483647;
    }
    ${MOVE_PIN_CSS}
    .gp-move-item {
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: var(--gp-menu-item-height, 36px);
      padding: 0 12px;
      border-radius: var(--gp-radius-menu-item, ${MENU_ITEM_RADIUS});
      corner-shape: var(--gp-corner-shape, ${CONTINUOUS_CORNER_SHAPE});
      box-sizing: border-box;
      width: 100%;
      border: 0;
      background: transparent;
      font: inherit;
      text-align: left;
      cursor: pointer;
      color: var(--gp-fg, #141413);
      transition: background-color var(--gp-transition, .18s ease);
    }
    .gp-move-item:hover {
      background: var(--gp-bg-hover, #f1efe8);
    }
    .gp-move-item:focus-visible {
      outline: 2px solid var(--gp-focus);
      outline-offset: -2px;
    }
    .gp-move-item svg {
      width: 18px;
      height: 18px;
      flex: 0 0 18px;
    }
    .gp-move-item span {
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  `;
  shadow.appendChild(style);
}

function findChatRowFromTarget(target: HTMLElement): HTMLElement | null {
  const sidebarRoot = findSidebarRoot();
  const chatsHeader = sidebarRoot ? findChatsSection(sidebarRoot) : null;
  const chatsList = findChatsListContainer(chatsHeader);
  const resolved = findChatRowElement(target, chatsList);
  if (resolved) return resolved;

  const anchor = target.closest('a[href]') as HTMLElement | null;
  if (anchor) {
    return (anchor.closest('[role="listitem"], li') as HTMLElement | null) ?? anchor;
  }
  let current: HTMLElement | null = target;
  while (current && current !== document.body) {
    if (current.querySelector('a[href]')) {
      return current;
    }
    current = current.parentElement;
  }
  return target.closest('[role="listitem"], li, div') as HTMLElement | null;
}

function findMenuListContainer(menuRoot: HTMLElement): { container: HTMLElement; deleteItem?: HTMLElement } {
  // 优先只匹配真实交互菜单项，避免先命中包含所有子文本的外层包裹容器 div.mat-mdc-menu-content。
  const actionItems = Array.from(menuRoot.querySelectorAll<HTMLElement>('[role="menuitem"], button'));
  const isDeleteNode = (el: HTMLElement) => {
    const testId = (el.getAttribute('data-test-id') || '').toLowerCase();
    if (testId === 'delete-button') return true;
    const text = (el.textContent || '').trim().toLowerCase();
    return text.length > 0 && text.length <= 32 && DELETE_ACTION_TOKENS.some((token) => text.includes(token));
  };
  const deleteItem =
    actionItems.find(isDeleteNode) ??
    Array.from(menuRoot.querySelectorAll<HTMLElement>('div')).find(
      (el) => !el.querySelector('[role="menuitem"], button') && isDeleteNode(el)
    );
  if (deleteItem?.parentElement && menuRoot.contains(deleteItem.parentElement)) {
    return { container: deleteItem.parentElement, deleteItem };
  }
  const innerMenu = menuRoot.querySelector<HTMLElement>('[role="menu"], [role="listbox"]');
  if (innerMenu && innerMenu !== menuRoot && isMenuRootVisible(innerMenu)) {
    return { container: innerMenu };
  }
  const firstItem = actionItems.find((item) => {
    const text = (item.textContent || '').trim();
    if (!text || text.length > 48) return false;
    const rect = item.getBoundingClientRect();
    return rect.height > 20 && rect.height < 80;
  });
  if (firstItem?.parentElement && menuRoot.contains(firstItem.parentElement)) {
    return { container: firstItem.parentElement };
  }
  return { container: menuRoot };
}

function findActualMenuRoot(root: HTMLElement): HTMLElement {
  if (root.getAttribute('role') === 'menu' || root.getAttribute('role') === 'listbox') {
    if (isGeminiChatMenu(root)) {
      return root;
    }
  }
  const candidates = Array.from(root.querySelectorAll<HTMLElement>('[role="menu"], [role="listbox"]'));
  const visible = candidates.filter((menu) => isMenuRootVisible(menu) && isGeminiChatMenu(menu));
  if (!visible.length) return root;

  const best = visible
    .map((menu) => {
      const rect = menu.getBoundingClientRect();
      return { menu, hits: countMenuTokens(menu, MENU_TOKENS), area: rect.width * rect.height };
    })
    .sort((a, b) => {
      if (b.hits !== a.hits) return b.hits - a.hits;
      return a.area - b.area;
    })[0];

  if (best && best.hits >= 1) {
    return best.menu;
  }
  return root;
}
