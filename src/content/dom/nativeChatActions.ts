import { findChatRowElement, getConversationId, getConversationIdFromChatRow } from './anchors';
import { dismissNativeMenu, isGeminiChatMenu } from './menus';

export type NativeChatAction = 'share' | 'rename' | 'delete';

const PROXY_ACTIVE_ATTR = 'data-gp-proxy-native-menu';
const PROXY_CLOSING_ATTR = 'data-gp-proxy-closing-menu';
const PROXY_STYLE_ID = 'gp-native-proxy-style';
const MENU_OPEN_MAX_FRAMES = 24;
const PROXY_HARD_TIMEOUT_MS = 850;
const CLOSING_MENU_CLEANUP_MS = 600;

const ACTION_SPECS: Record<NativeChatAction, {
  testIds: string[];
  iconNames: string[];
  textTokens: string[];
}> = {
  share: {
    testIds: ['share-button'],
    iconNames: ['share_2', 'share', 'ios_share'],
    textTokens: ['share conversation', 'share', '分享', '共享']
  },
  rename: {
    testIds: ['rename-button'],
    iconNames: ['edit', 'drive_file_rename_outline'],
    textTokens: ['rename', '重命名', '重新命名', '名前を変更', '이름 변경']
  },
  delete: {
    testIds: ['delete-button'],
    iconNames: ['delete', 'delete_outline'],
    textTokens: ['delete', '删除', '刪除', '削除', '삭제']
  }
};

let proxyActiveCount = 0;
let activeProxyPromise: Promise<boolean> | null = null;

export function isNativeActionProxyActive(): boolean {
  return proxyActiveCount > 0;
}

function ensureProxyStyle(): void {
  if (document.getElementById(PROXY_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = PROXY_STYLE_ID;
  // 仅隐藏临时打开与退场中的原生菜单及其透明遮罩，绝不隐藏随后弹出的官方对话框（Share / Rename / Delete）。
  // 隐藏原生行 rect 为 (0,0)，若在 Angular 菜单退场动画结束前解除抑制，会在左上角短暂闪现菜单。
  style.textContent = `
    :root[${PROXY_ACTIVE_ATTR}="true"] .cdk-overlay-container .cdk-overlay-pane:has(.conversation-actions-menu, .mat-mdc-menu-panel),
    :root[${PROXY_ACTIVE_ATTR}="true"] .cdk-overlay-container .conversation-actions-menu,
    :root[${PROXY_ACTIVE_ATTR}="true"] .cdk-overlay-container .mat-mdc-menu-panel,
    :root[${PROXY_ACTIVE_ATTR}="true"] .cdk-overlay-container .cdk-overlay-transparent-backdrop,
    [${PROXY_CLOSING_ATTR}="true"] {
      visibility: hidden !important;
      opacity: 0 !important;
      pointer-events: none !important;
      transition: none !important;
      animation: none !important;
    }
  `;
  document.documentElement.appendChild(style);
}

function markClosingMenuHidden(menu: HTMLElement): void {
  const targets = new Set<HTMLElement>([menu]);
  const pane = menu.closest<HTMLElement>('.cdk-overlay-pane');
  if (pane) targets.add(pane);
  const boundingBox = menu.closest<HTMLElement>('.cdk-overlay-connected-position-bounding-box');
  if (boundingBox) targets.add(boundingBox);
  document
    .querySelectorAll<HTMLElement>('.cdk-overlay-container .cdk-overlay-transparent-backdrop')
    .forEach((backdrop) => targets.add(backdrop));

  targets.forEach((el) => el.setAttribute(PROXY_CLOSING_ATTR, 'true'));

  // Angular 通常在 ~150ms 内卸载菜单节点；兜底定时清理属性，避免节点复用时残留隐藏态。
  window.setTimeout(() => {
    targets.forEach((el) => {
      if (el.isConnected) el.removeAttribute(PROXY_CLOSING_ATTR);
    });
  }, CLOSING_MENU_CLEANUP_MS);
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
  const rows = Array.from(chatsList.querySelectorAll<HTMLElement>('gem-nav-list-item, [role="listitem"], li'));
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

export function findNativeMenuActionButton(
  menuRoot: HTMLElement,
  action: NativeChatAction
): HTMLButtonElement | null {
  const candidates = Array.from(menuRoot.querySelectorAll<HTMLButtonElement>('button[role="menuitem"], button'));
  for (const button of candidates) {
    const iconNames = Array.from(button.querySelectorAll('mat-icon')).flatMap((icon) => [
      icon.getAttribute('fonticon') || '',
      icon.getAttribute('data-mat-icon-name') || ''
    ]);
    const matched = matchNativeMenuAction(
      {
        testId: button.getAttribute('data-test-id') || button.getAttribute('data-testid'),
        iconNames,
        text: button.textContent,
        isExtensionItem: button.hasAttribute('data-gp-item'),
        disabled: button.disabled || button.getAttribute('aria-disabled') === 'true'
      },
      action
    );
    if (matched) return button;
  }
  return null;
}

function locateOpenedMenu(triggerHost: HTMLElement): HTMLElement | null {
  const controlledId = triggerHost.getAttribute('aria-controls');
  if (controlledId) {
    const panel = document.getElementById(controlledId);
    if (panel && panel.isConnected && panel.querySelector('button[role="menuitem"], button')) {
      return panel;
    }
  }
  const panels = Array.from(
    document.querySelectorAll<HTMLElement>(
      '.cdk-overlay-container .conversation-actions-menu[role="menu"], .cdk-overlay-container .mat-mdc-menu-panel[role="menu"]'
    )
  );
  return panels.find((panel) => panel.isConnected && isGeminiChatMenu(panel)) ?? null;
}

function waitForNativeMenu(triggerHost: HTMLElement): Promise<HTMLElement | null> {
  return new Promise((resolve) => {
    let frames = 0;
    const deadline = performance.now() + PROXY_HARD_TIMEOUT_MS;
    const poll = () => {
      const menu = locateOpenedMenu(triggerHost);
      if (menu) {
        resolve(menu);
        return;
      }
      frames += 1;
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

function dismissAnyStrayChatMenu(triggerHost: HTMLElement, clickTarget: HTMLButtonElement): void {
  const stray = locateOpenedMenu(triggerHost);
  if (stray) {
    dismissNativeMenu(stray, clickTarget);
  }
  const transparentBackdrops = document.querySelectorAll<HTMLElement>(
    '.cdk-overlay-container .cdk-overlay-transparent-backdrop.cdk-overlay-backdrop-showing'
  );
  if (transparentBackdrops.length > 0 && !document.querySelector('.cdk-overlay-container [role="dialog"]')) {
    transparentBackdrops.forEach((backdrop) => backdrop.click());
  }
}

export async function triggerNativeChatAction(
  conversationId: string,
  action: NativeChatAction,
  chatsList: HTMLElement | null
): Promise<boolean> {
  if (activeProxyPromise) {
    return false;
  }

  const row = findNativeChatRowById(conversationId, chatsList);
  const control = findNativeKebabControl(row);
  if (!control) return false;

  const { triggerHost, clickTarget } = control;

  const run = async (): Promise<boolean> => {
    proxyActiveCount += 1;
    setProxyVisualSuppression(true);
    let safetyTimer: number | null = window.setTimeout(() => {
      setProxyVisualSuppression(false);
    }, PROXY_HARD_TIMEOUT_MS + 150);

    try {
      // 如果已有遗留原生聊天菜单，先清掉避免叠加。
      dismissAnyStrayChatMenu(triggerHost, clickTarget);

      clickTarget.click();
      const menu = await waitForNativeMenu(triggerHost);
      if (!menu) {
        dismissAnyStrayChatMenu(triggerHost, clickTarget);
        return false;
      }

      const actionButton = findNativeMenuActionButton(menu, action);
      if (!actionButton) {
        markClosingMenuHidden(menu);
        dismissNativeMenu(menu, clickTarget);
        await nextFrame();
        dismissAnyStrayChatMenu(triggerHost, clickTarget);
        return false;
      }

      // 在触发原生按钮前锁定该退场菜单隐藏，覆盖 Angular ~150ms 的退场动画窗口，彻底消除左上角闪烁。
      markClosingMenuHidden(menu);
      actionButton.click();
      await nextFrame();
      return true;
    } catch (error) {
      console.warn(`[gemini-projects] native chat action failed (${action})`, error);
      dismissAnyStrayChatMenu(triggerHost, clickTarget);
      return false;
    } finally {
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
