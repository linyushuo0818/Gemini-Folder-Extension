import { findChatRowElement, getConversationId, getConversationIdFromChatRow } from './anchors';
import { dismissNativeMenu, isGeminiChatMenu } from './menus';

export type NativeChatAction = 'share' | 'rename' | 'delete';

const PROXY_ACTIVE_ATTR = 'data-gp-proxy-native-menu';
const PROXY_CLOSING_ATTR = 'data-gp-proxy-closing-menu';
const NATIVE_HIDDEN_ATTR = 'data-gp-native-hidden';
const PROXY_REVEAL_ROW_ATTR = 'data-gp-proxy-reveal-row';
const PROXY_STYLE_ID = 'gp-native-proxy-style';
const MENU_OPEN_MAX_FRAMES = 24;
const PROXY_HARD_TIMEOUT_MS = 850;
const CLOSING_MENU_CLEANUP_MS = 600;
const DELETE_CONFIRM_WATCH_MS = 60_000;

const DELETE_CONFIRM_TEST_IDS = ['confirm-button', 'delete-confirm-button', 'confirm-delete-button'];
const DELETE_CONFIRM_TEXT_TOKENS = ['delete', 'excluir', 'apagar', 'eliminar', 'löschen', 'elimina', 'supprimer', '删除', '刪除', '削除', '삭제', 'xóa'];
const CANCEL_TEXT_TOKENS = ['cancel', 'cancelar', 'abbrechen', 'annulla', 'annuler', '取消', 'キャンセル', '취소', 'hủy', 'close', 'fechar', '关闭', '關閉'];

const ACTION_SPECS: Record<NativeChatAction, {
  testIds: string[];
  iconNames: string[];
  textTokens: string[];
}> = {
  share: {
    testIds: ['share-button'],
    iconNames: ['share_2', 'share', 'ios_share'],
    textTokens: ['share conversation', 'share', 'compartilhar', 'compartir', 'teilen', 'condividi', 'partager', '分享', '共享', '共有', '공유', 'chia sẻ']
  },
  rename: {
    testIds: ['rename-button'],
    iconNames: ['edit', 'drive_file_rename_outline'],
    textTokens: ['rename', 'renomear', 'cambiar nombre', 'renombrar', 'umbenennen', 'rinomina', 'renommer', '重命名', '重新命名', '名前を変更', '이름 변경', '이름 바꾸기', 'đổi tên']
  },
  delete: {
    testIds: ['delete-button'],
    iconNames: ['delete', 'delete_outline'],
    textTokens: ['delete', 'excluir', 'apagar', 'eliminar', 'löschen', 'elimina', 'supprimer', '删除', '刪除', '削除', '삭제', 'xóa']
  }
};

let proxyActiveCount = 0;
let activeProxyPromise: Promise<boolean> | null = null;
let deleteConfirmController: AbortController | null = null;
let deleteConfirmTimer: number | null = null;

export function isDeleteConfirmButtonDescriptor(descriptor: {
  testId?: string | null;
  text?: string | null;
  ariaLabel?: string | null;
  disabled?: boolean;
}): boolean {
  if (descriptor.disabled) return false;
  const testId = (descriptor.testId || '').trim().toLowerCase();
  if (testId && DELETE_CONFIRM_TEST_IDS.includes(testId)) return true;

  const combined = `${descriptor.text || ''} ${descriptor.ariaLabel || ''}`
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!combined || combined.length > 48) return false;
  if (CANCEL_TEXT_TOKENS.some((token) => combined === token || combined.includes(token))) return false;
  return DELETE_CONFIRM_TEXT_TOKENS.some((token) => combined === token || combined.includes(token));
}

export function selectOwnedNativeMenu<
  T extends { id?: string; ariaLabel?: string | null; isClosing?: boolean; isOpen?: boolean }
>(
  candidates: T[],
  controlledId: string | null,
  preExisting: Set<T>,
  ownerLabel?: string | null
): T | null {
  // 一律排除正在退场的菜单节点，防止连续代理或同名会话误命中旧菜单。
  const activeCandidates = candidates.filter((item) => !item.isClosing);
  // 当触发器已通过 aria-controls 指向明确面板 ID 时，严格只认该 ID；允许复用节点在重新打开（isOpen）后被选中。
  if (controlledId) {
    const freshControlled = activeCandidates.find((item) => item.id === controlledId && !preExisting.has(item));
    if (freshControlled) return freshControlled;
    return activeCandidates.find((item) => item.id === controlledId && item.isOpen === true) ?? null;
  }
  const normalizedOwner = (ownerLabel || '').trim();
  if (normalizedOwner) {
    // Base UI 菜单复用同会话节点且携带与触发器一致的 aria-label：优先新挂载节点，其次仅允许未退场且已重新打开的复用节点。
    const freshOwned = activeCandidates.find(
      (item) => item.ariaLabel?.trim() === normalizedOwner && !preExisting.has(item)
    );
    if (freshOwned) return freshOwned;
    const reusedOpenOwned = activeCandidates.find(
      (item) => item.ariaLabel?.trim() === normalizedOwner && item.isOpen === true
    );
    if (reusedOpenOwned) return reusedOpenOwned;
  }
  const matchesOwnerOrUnlabeled = (item: T) =>
    !normalizedOwner || !item.ariaLabel?.trim() || item.ariaLabel.trim() === normalizedOwner;
  return activeCandidates.find(
    (item) => !preExisting.has(item) && matchesOwnerOrUnlabeled(item)
  ) ?? null;
}

function stopDeleteConfirmWatcher(): void {
  deleteConfirmController?.abort();
  deleteConfirmController = null;
  if (deleteConfirmTimer !== null) {
    window.clearTimeout(deleteConfirmTimer);
    deleteConfirmTimer = null;
  }
}

const EXTENSION_HOST_SELECTOR = '#gemini-projects-host, #gemini-projects-overlay, #gp-prompt-picker-root, #gp-review-prompt-host';

function isExtensionElement(el: Element | null): boolean {
  return Boolean(el && el.closest(EXTENSION_HOST_SELECTOR));
}

// 仅在用户实际点击 Gemini 官方删除确认框里的确认按钮时才通知已确认删除，避免点 Cancel 后误清理归属。
function watchNativeDeleteDialogConfirmation(onConfirmed: () => void): void {
  stopDeleteConfirmWatcher();
  const controller = new AbortController();
  deleteConfirmController = controller;
  const { signal } = controller;

  const isInsideNativeDialog = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof Element) || isExtensionElement(target)) return null;
    const dialog = target.closest<HTMLElement>(
      '.cdk-overlay-container [role="dialog"], .cdk-overlay-container mat-dialog-container, .cdk-overlay-container [role="alertdialog"], [role="dialog"], [role="alertdialog"], mat-dialog-container'
    );
    return dialog && !isExtensionElement(dialog) ? dialog : null;
  };

  const inspectButton = (button: HTMLButtonElement | null) => {
    if (!button) return;
    const dialog = isInsideNativeDialog(button);
    if (!dialog) return;
    const isConfirm = isDeleteConfirmButtonDescriptor({
      testId: button.getAttribute('data-test-id') || button.getAttribute('data-testid'),
      text: button.textContent,
      ariaLabel: button.getAttribute('aria-label'),
      disabled: button.disabled || button.getAttribute('aria-disabled') === 'true'
    });
    stopDeleteConfirmWatcher();
    if (isConfirm) {
      onConfirmed();
    }
  };

  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest<HTMLButtonElement>('button') ?? null;
    if (button && isInsideNativeDialog(button)) {
      inspectButton(button);
      return;
    }
    if (target?.closest('.cdk-overlay-backdrop')) {
      stopDeleteConfirmWatcher();
    }
  }, { capture: true, signal });

  // 原生 <button> 对鼠标点击、Enter 和 Space 都会在真正激活时派发 click，
  // 只监听 click 与 Escape 即可避免 Space 按下未松手又改点 Cancel 时误判。
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      stopDeleteConfirmWatcher();
    }
  }, { capture: true, signal });

  deleteConfirmTimer = window.setTimeout(() => {
    stopDeleteConfirmWatcher();
  }, DELETE_CONFIRM_WATCH_MS);
}

export function isNativeActionProxyActive(): boolean {
  return proxyActiveCount > 0;
}

// 在“移动到项目”随即隐藏原生聊天行前预先抑制 Base UI 退场门户，避免锚点消失后退场菜单闪现到左上角 (0, 0)。
export function suppressClosingNativeMenu(menu: HTMLElement | null): void {
  if (!menu || !menu.isConnected) return;
  ensureProxyStyle();
  markClosingMenuHidden(menu);
}

export const NATIVE_PROXY_STYLE_CSS = `
    :root[${PROXY_ACTIVE_ATTR}="true"] .cdk-overlay-container .cdk-overlay-pane:has(.conversation-actions-menu, .mat-mdc-menu-panel),
    :root[${PROXY_ACTIVE_ATTR}="true"] .cdk-overlay-container .conversation-actions-menu,
    :root[${PROXY_ACTIVE_ATTR}="true"] .cdk-overlay-container .mat-mdc-menu-panel,
    :root[${PROXY_ACTIVE_ATTR}="true"] .cdk-overlay-container .cdk-overlay-transparent-backdrop,
    .cdk-overlay-container [${PROXY_CLOSING_ATTR}="true"],
    .cdk-overlay-pane[${PROXY_CLOSING_ATTR}="true"],
    .cdk-overlay-connected-position-bounding-box[${PROXY_CLOSING_ATTR}="true"] {
      visibility: hidden !important;
      opacity: 0 !important;
      pointer-events: none !important;
      transition: none !important;
      animation: none !important;
    }
    [data-base-ui-portal]:has([data-anchor-hidden] [role="menu"]),
    [data-base-ui-portal]:has([role="menu"][data-anchor-hidden]),
    :root[${PROXY_ACTIVE_ATTR}="true"] [data-base-ui-portal]:has([role="menu"]),
    [data-base-ui-portal][${PROXY_CLOSING_ATTR}="true"] {
      visibility: hidden !important;
      opacity: 0 !important;
      pointer-events: none !important;
    }
    [${NATIVE_HIDDEN_ATTR}="true"][${PROXY_REVEAL_ROW_ATTR}="true"] {
      display: flex !important;
      position: fixed !important;
      top: 0 !important;
      left: 0 !important;
      width: max-content !important;
      height: auto !important;
      margin: 0 !important;
      opacity: 0 !important;
      pointer-events: none !important;
      z-index: -1 !important;
    }
  `;

function ensureProxyStyle(): void {
  if (document.getElementById(PROXY_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = PROXY_STYLE_ID;
  // 仅隐藏临时打开与退场中的原生菜单及其透明遮罩，绝不隐藏随后弹出的官方对话框（Share / Rename / Delete）。
  // Base UI 对隐藏锚点行会打上 data-anchor-hidden 并停留在左上角 (0,0)；只隐藏外层 portal 且不禁用内部 [role="menu"] 的 transition，
  // 既杜绝左上角闪现，又避免打断 Base UI 自身的 transitionend 卸载周期。
  // 代理点击隐藏行内的原生按钮期间，临时以脱离文档流且完全不可见的 fixed 盒恢复布局，避免 Base UI 对 display:none 触发器立刻自闭。
  style.textContent = NATIVE_PROXY_STYLE_CSS;
  document.documentElement.appendChild(style);
}

export function revealHiddenNativeRowForProxy(
  row: HTMLElement | null,
  clickTarget: HTMLElement | null
): () => void {
  const body = typeof document !== 'undefined' ? document.body : null;
  const docEl = typeof document !== 'undefined' ? document.documentElement : null;
  const revealed = new Set<HTMLElement>();
  const collect = (start: HTMLElement | null) => {
    let current = start;
    while (current && current !== body && current !== docEl) {
      if (current.getAttribute(NATIVE_HIDDEN_ATTR) === 'true') {
        revealed.add(current);
      }
      current = current.parentElement;
    }
  };
  collect(clickTarget);
  collect(row);

  if (!revealed.size) {
    return () => undefined;
  }

  for (const el of revealed) {
    el.setAttribute(PROXY_REVEAL_ROW_ATTR, 'true');
  }
  // 同步刷新布局，确保 Base UI 在触发点击当帧即可读取到非零触发器矩形。
  clickTarget?.getBoundingClientRect();

  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    for (const el of revealed) {
      el.removeAttribute(PROXY_REVEAL_ROW_ATTR);
    }
  };
}

function markClosingMenuHidden(menu: HTMLElement): void {
  const baseUiPortal = menu.closest<HTMLElement>('[data-base-ui-portal]');
  const targets = new Set<HTMLElement>();
  if (baseUiPortal && !isExtensionElement(baseUiPortal)) {
    // Base UI 场景仅标记外层 portal，保留内部 [role="menu"] 的原生过渡动画与同会话复检能力。
    targets.add(baseUiPortal);
  } else {
    targets.add(menu);
    const pane = menu.closest<HTMLElement>('.cdk-overlay-pane');
    if (pane) targets.add(pane);
    const boundingBox = menu.closest<HTMLElement>('.cdk-overlay-connected-position-bounding-box');
    if (boundingBox) targets.add(boundingBox);
  }
  if (!document.querySelector('.cdk-overlay-container [role="dialog"], .cdk-overlay-container mat-dialog-container')) {
    document
      .querySelectorAll<HTMLElement>('.cdk-overlay-container .cdk-overlay-transparent-backdrop')
      .forEach((backdrop) => targets.add(backdrop));
  }

  targets.forEach((el) => el.setAttribute(PROXY_CLOSING_ATTR, 'true'));

  // Angular Material 会在退场卸载后缓存并复用同一个 OverlayRef/pane 节点：
  // 节点一旦离树必须无条件清除退场标记，否则同一会话第二次触发原生代理时会带着旧标记被误判为退场中。
  let cleaned = false;
  let fallbackTimer: number | null = null;
  const clearAll = () => {
    if (cleaned) return;
    cleaned = true;
    if (fallbackTimer !== null) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    targets.forEach((el) => el.removeAttribute(PROXY_CLOSING_ATTR));
  };

  const waitUntilDetached = () => {
    if (cleaned) return;
    if (!menu.isConnected) {
      clearAll();
      return;
    }
    requestAnimationFrame(waitUntilDetached);
  };
  requestAnimationFrame(waitUntilDetached);
  fallbackTimer = window.setTimeout(clearAll, CLOSING_MENU_CLEANUP_MS);
}

function setProxyVisualSuppression(active: boolean): void {
  if (active) {
    ensureProxyStyle();
    document.documentElement.setAttribute(PROXY_ACTIVE_ATTR, 'true');
  } else {
    document.documentElement.removeAttribute(PROXY_ACTIVE_ATTR);
  }
}

export function findNativeChatRowById(
  conversationId: string,
  chatsList: HTMLElement | null
): HTMLElement | null {
  if (!chatsList || !chatsList.isConnected) return null;
  const links = Array.from(chatsList.querySelectorAll<HTMLAnchorElement>('a[href*="/app/"]'));
  for (const link of links) {
    if (link.closest('#gemini-projects-host')) continue;
    if (getConversationId(link.href) !== conversationId) continue;
    const row = findChatRowElement(link, chatsList);
    if (row && chatsList.contains(row)) return row;
  }
  const rows = Array.from(chatsList.querySelectorAll<HTMLElement>('gem-nav-list-item, [data-test-id="conversation"], [role="listitem"], li'));
  return rows.find((row) => !row.closest('#gemini-projects-host') && getConversationIdFromChatRow(row) === conversationId) ?? null;
}

export function findNativeKebabControl(row: HTMLElement | null): {
  triggerHost: HTMLElement;
  clickTarget: HTMLButtonElement;
} | null {
  if (!row || !row.isConnected) return null;

  const host =
    row.querySelector<HTMLElement>('gem-icon-button[data-test-id="actions-menu-button"]') ??
    row.querySelector<HTMLElement>('[data-test-id="actions-menu-button"]') ??
    row.querySelector<HTMLElement>('[aria-haspopup="menu"]');

  if (host) {
    const innerButton = host instanceof HTMLButtonElement
      ? host
      : host.querySelector<HTMLButtonElement>('button');
    if (innerButton && !innerButton.disabled && innerButton.getAttribute('aria-disabled') !== 'true') {
      return { triggerHost: host, clickTarget: innerButton };
    }
  }

  const buttons = Array.from(row.querySelectorAll<HTMLButtonElement>('button')).filter(
    (btn) => !btn.disabled && btn.getAttribute('aria-disabled') !== 'true'
  );
  const byIconOrLabel = buttons.find((btn) => {
    const iconName = (
      btn.querySelector('mat-icon')?.getAttribute('fonticon') ||
      btn.querySelector('mat-icon')?.getAttribute('data-mat-icon-name') ||
      ''
    ).toLowerCase();
    if (iconName === 'more_vert' || iconName === 'more_horiz') return true;
    const label = (btn.getAttribute('aria-label') || btn.getAttribute('title') || '').toLowerCase();
    return ['more options', 'conversation actions', '更多', '选项', '菜单', '選項', '選單'].some((t) => label.includes(t));
  });
  if (!byIconOrLabel) return null;
  return {
    triggerHost: byIconOrLabel.closest<HTMLElement>('gem-icon-button, [aria-haspopup="menu"]') ?? byIconOrLabel,
    clickTarget: byIconOrLabel
  };
}

export function hasNativeChatKebab(conversationId: string, chatsList: HTMLElement | null): boolean {
  const row = findNativeChatRowById(conversationId, chatsList);
  return findNativeKebabControl(row) !== null;
}

export function matchNativeMenuAction(
  item: {
    testId?: string | null;
    iconNames?: string[];
    text?: string | null;
    isExtensionItem?: boolean;
    disabled?: boolean;
  },
  action: NativeChatAction
): boolean {
  if (item.isExtensionItem || item.disabled) return false;
  const spec = ACTION_SPECS[action];

  const testId = (item.testId || '').trim().toLowerCase();
  if (testId && spec.testIds.includes(testId)) return true;

  const icons = (item.iconNames || []).map((name) => name.trim().toLowerCase()).filter(Boolean);
  if (icons.some((icon) => spec.iconNames.includes(icon))) return true;

  const normalizedText = (item.text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!normalizedText || normalizedText.length > 64) return false;
  return spec.textTokens.some((token) => normalizedText === token || normalizedText.includes(token));
}

function collectItemIconNames(item: HTMLElement): string[] {
  const names: string[] = [];
  for (const icon of Array.from(item.querySelectorAll('mat-icon'))) {
    names.push(icon.getAttribute('fonticon') || '', icon.getAttribute('data-mat-icon-name') || '');
  }
  for (const span of Array.from(item.querySelectorAll<HTMLElement>('span'))) {
    if (span.children.length !== 0) continue;
    const text = (span.textContent || '').trim();
    if (!text || text.length > 32) continue;
    const fontFamily = getComputedStyle(span).fontFamily.toLowerCase();
    if (/symbols|material\s+icons/.test(fontFamily)) {
      names.push(text);
    }
  }
  return names;
}

export function findNativeMenuActionButton(
  menuRoot: HTMLElement,
  action: NativeChatAction
): HTMLElement | null {
  const candidates = Array.from(menuRoot.querySelectorAll<HTMLElement>('[role="menuitem"], button'));
  for (const item of candidates) {
    const iconNames = collectItemIconNames(item);
    const disabled =
      (item instanceof HTMLButtonElement && item.disabled) ||
      item.getAttribute('aria-disabled') === 'true';
    const matched = matchNativeMenuAction(
      {
        testId: item.getAttribute('data-test-id') || item.getAttribute('data-testid'),
        iconNames,
        text: item.textContent,
        isExtensionItem: item.hasAttribute('data-gp-item'),
        disabled
      },
      action
    );
    if (matched) return item;
  }
  return null;
}

function isClosingMenuElement(el: HTMLElement): boolean {
  if (el.hasAttribute('data-closed') || el.hasAttribute('data-ending-style')) {
    return true;
  }
  // Base UI 复用同一 portal 重新打开同会话菜单时会带上 data-open，避免被上一次退场残留的 portal 标记误拒。
  if (el.hasAttribute('data-open')) {
    return false;
  }
  return (
    el.hasAttribute(PROXY_CLOSING_ATTR) ||
    Boolean(el.closest(`[${PROXY_CLOSING_ATTR}="true"]`))
  );
}

function isNativeMenuOpenElement(el: HTMLElement): boolean {
  if (isClosingMenuElement(el)) return false;
  if (el.hasAttribute('data-open')) return true;
  return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
}

function queryNativeMenuPanels(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '.cdk-overlay-container .conversation-actions-menu[role="menu"], .cdk-overlay-container .mat-mdc-menu-panel[role="menu"], [role="menu"]'
    )
  ).filter((panel) => !isExtensionElement(panel));
}

function getTriggerOwnerLabel(triggerHost: HTMLElement, clickTarget?: HTMLElement): string | null {
  const label = (
    triggerHost.getAttribute('aria-label') ||
    clickTarget?.getAttribute('aria-label') ||
    ''
  ).trim();
  return label || null;
}

function locateOpenedMenu(
  triggerHost: HTMLElement,
  preExistingMenus: Set<HTMLElement>,
  ownerLabel?: string | null
): HTMLElement | null {
  const controlledId = triggerHost.getAttribute('aria-controls');
  const candidateNodes: HTMLElement[] = [];
  if (controlledId) {
    const controlled = document.getElementById(controlledId);
    if (controlled && controlled.isConnected && controlled.querySelector('[role="menuitem"], button')) {
      candidateNodes.push(controlled);
    }
  }
  for (const panel of queryNativeMenuPanels()) {
    if (!candidateNodes.includes(panel) && panel.isConnected && isGeminiChatMenu(panel)) {
      candidateNodes.push(panel);
    }
  }

  const wrapped = candidateNodes.map((node) => ({
    node,
    id: node.id || undefined,
    ariaLabel: node.getAttribute('aria-label'),
    isClosing: isClosingMenuElement(node),
    isOpen: isNativeMenuOpenElement(node)
  }));
  const preExistingWrapped = new Set(wrapped.filter((entry) => preExistingMenus.has(entry.node)));
  const selected = selectOwnedNativeMenu(wrapped, controlledId, preExistingWrapped, ownerLabel);
  return selected?.node ?? null;
}

function waitForNativeMenu(
  triggerHost: HTMLElement,
  preExistingMenus: Set<HTMLElement>,
  ownerLabel: string | null,
  clickTarget: HTMLButtonElement,
  hadPreExistingOwnedMenu: boolean
): Promise<HTMLElement | null> {
  return new Promise((resolve) => {
    let frames = 0;
    let retriedToggle = false;
    const deadline = performance.now() + PROXY_HARD_TIMEOUT_MS;
    const poll = () => {
      const menu = locateOpenedMenu(triggerHost, preExistingMenus, ownerLabel);
      if (menu) {
        resolve(menu);
        return;
      }
      frames += 1;
      // 若首次点击只是将残留的同会话 Base UI 菜单切换关闭，则补点一次重新打开。
      if (!retriedToggle && hadPreExistingOwnedMenu && frames >= 3) {
        retriedToggle = true;
        clickTarget.click();
      }
      if (frames >= MENU_OPEN_MAX_FRAMES || performance.now() >= deadline) {
        resolve(null);
        return;
      }
      requestAnimationFrame(poll);
    };
    requestAnimationFrame(poll);
  });
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function dismissMenuForcefully(menu: HTMLElement | null, clickTarget: HTMLButtonElement): void {
  if (!menu || !menu.isConnected) return;
  const escapeInit: KeyboardEventInit = {
    key: 'Escape',
    code: 'Escape',
    keyCode: 27,
    which: 27,
    bubbles: true,
    cancelable: true
  };
  // menu 可能已经被设为 visibility:hidden，依次派发 Escape 给菜单与 document，兼容 Angular CDK 与 Base UI。
  menu.dispatchEvent(new KeyboardEvent('keydown', escapeInit));
  if (menu.isConnected) {
    document.dispatchEvent(new KeyboardEvent('keydown', escapeInit));
  }
  if (menu.isConnected) {
    dismissNativeMenu(menu, clickTarget);
  }
}

export async function triggerNativeChatAction(
  conversationId: string,
  action: NativeChatAction,
  chatsList: HTMLElement | null,
  options?: { onDeleteConfirmed?: () => void }
): Promise<boolean> {
  const pendingProxy = activeProxyPromise;
  if (pendingProxy) {
    await pendingProxy.catch(() => false);
    if (activeProxyPromise) return false;
  }

  const row = findNativeChatRowById(conversationId, chatsList);
  const control = findNativeKebabControl(row);
  if (!control) return false;

  const { triggerHost, clickTarget } = control;
  const ownerLabel = getTriggerOwnerLabel(triggerHost, clickTarget);

  const run = async (): Promise<boolean> => {
    proxyActiveCount += 1;
    setProxyVisualSuppression(true);
    let restoreHiddenRow: (() => void) | null = null;
    let safetyTimer: number | null = window.setTimeout(() => {
      setProxyVisualSuppression(false);
    }, PROXY_HARD_TIMEOUT_MS + 150);

    try {
      // 等到下一帧再触发原生按钮点击，确保外层 Shadow DOM 菜单的原始 click 冒泡已完全结束，
      // 不会撞上 Angular CDK 刚注册的 document outside-click 监听器导致原生菜单同帧自关。
      await nextFrame();

      // Base UI 对 display:none 触发器会在打开当帧同步自闭；代理期间临时恢复隐藏行布局盒（fixed + opacity:0），避免跳动与闪现。
      restoreHiddenRow = revealHiddenNativeRowForProxy(row, clickTarget);

      // 若当前触发器本身已处于展开态，先只关闭它自己的旧菜单。
      if (triggerHost.getAttribute('aria-expanded') === 'true') {
        const existingId = triggerHost.getAttribute('aria-controls');
        const existingMenu =
          (existingId ? document.getElementById(existingId) : null) ??
          (ownerLabel
            ? queryNativeMenuPanels().find((panel) => panel.getAttribute('aria-label')?.trim() === ownerLabel) ?? null
            : null);
        if (existingMenu) {
          markClosingMenuHidden(existingMenu);
          dismissMenuForcefully(existingMenu, clickTarget);
          await nextFrame();
        }
      }

      // 记录点击前已存在的菜单节点（含上一条会话尚未卸载的退场菜单），严格防止误点上一条会话的按钮。
      const preExistingMenus = new Set(queryNativeMenuPanels());
      const hadPreExistingOwnedMenu = Boolean(
        ownerLabel &&
        Array.from(preExistingMenus).some(
          (panel) => panel.closest('[data-base-ui-portal]') && panel.getAttribute('aria-label')?.trim() === ownerLabel
        )
      );

      clickTarget.click();
      const menu = await waitForNativeMenu(
        triggerHost,
        preExistingMenus,
        ownerLabel,
        clickTarget,
        hadPreExistingOwnedMenu
      );
      if (!menu) {
        const maybeControlledId = triggerHost.getAttribute('aria-controls');
        const maybeMenu = maybeControlledId ? document.getElementById(maybeControlledId) : null;
        if (maybeMenu && !preExistingMenus.has(maybeMenu)) {
          markClosingMenuHidden(maybeMenu);
          dismissMenuForcefully(maybeMenu, clickTarget);
        }
        return false;
      }

      const actionButton = findNativeMenuActionButton(menu, action);
      if (!actionButton) {
        markClosingMenuHidden(menu);
        dismissMenuForcefully(menu, clickTarget);
        await nextFrame();
        return false;
      }

      // 在触发原生按钮前锁定该退场菜单隐藏，覆盖 Angular ~250ms 的退场动画窗口，彻底消除左上角闪烁。
      markClosingMenuHidden(menu);
      if (action === 'delete' && options?.onDeleteConfirmed) {
        watchNativeDeleteDialogConfirmation(options.onDeleteConfirmed);
      }
      actionButton.click();
      await nextFrame();
      return true;
    } catch (error) {
      console.warn(`[gemini-projects] native chat action failed (${action})`, error);
      stopDeleteConfirmWatcher();
      return false;
    } finally {
      restoreHiddenRow?.();
      if (safetyTimer !== null) {
        window.clearTimeout(safetyTimer);
        safetyTimer = null;
      }
      proxyActiveCount = Math.max(0, proxyActiveCount - 1);
      if (proxyActiveCount === 0) {
        setProxyVisualSuppression(false);
      }
    }
  };

  activeProxyPromise = run().finally(() => {
    activeProxyPromise = null;
  });
  return activeProxyPromise;
}
