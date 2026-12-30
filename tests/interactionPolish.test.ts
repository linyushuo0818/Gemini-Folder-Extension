import test from 'node:test';
import assert from 'node:assert/strict';
import { computeShortenedCloseDelay, isPointerMovingTowardSubmenu } from '../src/content/ui/submenuIntent';
import {
  findNativeMenuActionButton,
  isDeleteConfirmButtonDescriptor,
  matchNativeMenuAction,
  NATIVE_PROXY_STYLE_CSS,
  revealHiddenNativeRowForProxy,
  selectOwnedNativeMenu
} from '../src/content/dom/nativeChatActions';
import { dispatchMenuEscapeSequence } from '../src/content/dom/chatDom';
import { findDeletedChatAlert, matchesDeletedChatAlertText } from '../src/content/dom/deletedChatAlert';
import { resolveUnscaledAnchorRect } from '../src/content/dom/menus';
import { projectOptimisticState } from '../src/content/optimisticState';
import { evaluatePendingNewChatTransition, extractAppConversationId, extractUserSlot, isBlankNewChatUrl } from '../src/content/pendingNewChat';
import {
  disposeGeminiResponseFolding,
  initGeminiResponseFolding,
  isResponseFoldingEnabled,
  mergeFoldDelta,
  RESPONSE_FOLDING_ENABLED_KEY,
  setResponseFoldingEnabled
} from '../src/content/gemini/responseFolding';
import { exportAllData, fetchBackupPayload, importData } from '../src/shared/backup';
import { addElement, createDomFixture, FakeMutationObserver, restoreDomGlobals } from './helpers/domFixture';
import { computePromptPickerPlacement, tokenizePromptPreview } from '../src/content/prompts/composer';
import { MOVE_PIN_CSS, renderProjectPin, sortedProjects } from '../src/content/ui/projectList';
import { buildPanelMarkup, computeNewChatTooltipPosition, computePendingNewChatPillPosition, getSectionMenuBounds } from '../src/content/ui/projectsPanel';
import { SURFACE_THEME_CSS } from '../src/content/ui/surfaceTheme';
import { observeGeminiTheme, resolveGeminiTheme } from '../src/content/ui/theme';
import { PANEL_TITLE_TYPOGRAPHY, UI_FONT_STACK } from '../src/content/ui/typography';
import { renderUiIcon } from '../src/content/ui/uiIcons';
import { createBackgroundService } from '../src/background/service';
import { RESPONSE_FOLDS_KEY } from '../src/shared/responseFolding';
import { CURRENT_SCHEMA_VERSION, normalizeProjectsState } from '../src/shared/storage';
import { createDefaultSyncStatus } from '../src/shared/sync';
import type { BackgroundRequest, BackgroundResponse, ChatRef, Project, RuntimeState } from '../src/shared/types';

const RIGHT_SUBMENU = { left: 240, top: 100, right: 460, bottom: 320 };
const LEFT_SUBMENU = { left: 20, top: 100, right: 240, bottom: 320 };

test('safe triangle keeps submenu open while moving diagonally toward right-side submenu', () => {
  assert.equal(
    isPointerMovingTowardSubmenu({ x: 180, y: 120 }, { x: 205, y: 170 }, RIGHT_SUBMENU),
    true
  );
  assert.equal(
    isPointerMovingTowardSubmenu({ x: 180, y: 200 }, { x: 215, y: 148 }, RIGHT_SUBMENU),
    true
  );
  // 射线明显偏离到子菜单顶部之外（在 x=240 处 y=80 < top=100）时应判定为离开。
  assert.equal(
    isPointerMovingTowardSubmenu({ x: 180, y: 200 }, { x: 215, y: 130 }, RIGHT_SUBMENU),
    false
  );
});

test('safe triangle keeps submenu open while moving diagonally toward left-side submenu', () => {
  assert.equal(
    isPointerMovingTowardSubmenu({ x: 300, y: 130 }, { x: 270, y: 210 }, LEFT_SUBMENU),
    true
  );
});

test('safe triangle rejects vertical movement away from submenu and retreating pointers', () => {
  // 垂直向上离开触发项去点相邻菜单项，不应阻滞子菜单关闭。
  assert.equal(
    isPointerMovingTowardSubmenu({ x: 180, y: 120 }, { x: 180, y: 70 }, RIGHT_SUBMENU),
    false
  );
  // 向反方向远离右侧子菜单
  assert.equal(
    isPointerMovingTowardSubmenu({ x: 180, y: 150 }, { x: 140, y: 150 }, RIGHT_SUBMENU),
    false
  );
  // 静止指针不应无限续期
  assert.equal(
    isPointerMovingTowardSubmenu({ x: 180, y: 150 }, { x: 180, y: 150 }, RIGHT_SUBMENU),
    false
  );
});

test('safe triangle accepts pointer already within submenu tolerance band', () => {
  assert.equal(
    isPointerMovingTowardSubmenu({ x: 230, y: 150 }, { x: 236, y: 150 }, RIGHT_SUBMENU),
    true
  );
});

test('matchNativeMenuAction matches by data-test-id, mat-icon, and localized text while skipping extension/disabled items', () => {
  // Exact Gemini DOM contracts verified on live gemini.google.com
  assert.equal(matchNativeMenuAction({ testId: 'share-button', iconNames: ['share_2'], text: ' Share conversation ' }, 'share'), true);
  assert.equal(matchNativeMenuAction({ testId: 'rename-button', iconNames: ['edit'], text: ' Rename ' }, 'rename'), true);
  assert.equal(matchNativeMenuAction({ testId: 'delete-button', iconNames: ['delete'], text: ' Delete ' }, 'delete'), true);

  // Icon fallback without testId or English text
  assert.equal(matchNativeMenuAction({ iconNames: ['share_2'], text: 'Partager' }, 'share'), true);
  assert.equal(matchNativeMenuAction({ iconNames: ['edit'], text: 'Renommer' }, 'rename'), true);
  assert.equal(matchNativeMenuAction({ iconNames: ['delete'], text: 'Supprimer' }, 'delete'), true);

  // Localized text fallback (Chinese, Korean, Japanese without testId or icon font)
  assert.equal(matchNativeMenuAction({ text: '分享对话' }, 'share'), true);
  assert.equal(matchNativeMenuAction({ text: '공유' }, 'share'), true);
  assert.equal(matchNativeMenuAction({ text: '대화 공유' }, 'share'), true);
  assert.equal(matchNativeMenuAction({ text: '共有' }, 'share'), true);
  assert.equal(matchNativeMenuAction({ text: '会話を共有' }, 'share'), true);
  assert.equal(matchNativeMenuAction({ text: '重命名' }, 'rename'), true);
  assert.equal(matchNativeMenuAction({ text: '删除' }, 'delete'), true);

  // Base UI menu items (no mat-icon, icon-font ligature text prefix, null testId on Share/Rename)
  assert.equal(matchNativeMenuAction({ testId: null, iconNames: ['share_2'], text: 'share_2Share' }, 'share'), true);
  assert.equal(matchNativeMenuAction({ testId: null, iconNames: ['edit'], text: 'editRename' }, 'rename'), true);
  assert.equal(matchNativeMenuAction({ testId: 'delete-button', iconNames: ['delete'], text: 'deleteDelete' }, 'delete'), true);

  // Never match unrelated, disabled, or extension-injected items
  assert.equal(matchNativeMenuAction({ testId: 'pin-button', iconNames: ['push_pin'], text: ' Pin ' }, 'share'), false);
  assert.equal(matchNativeMenuAction({ testId: 'delete-button', disabled: true, text: 'Delete' }, 'delete'), false);
  assert.equal(matchNativeMenuAction({ isExtensionItem: true, text: 'Delete' }, 'delete'), false);
});

test('selectOwnedNativeMenu strictly excludes pre-existing and closing menus from previous chat A when proxying chat B', () => {
  const menuA = { id: 'mat-menu-panel-1', isClosing: true };
  const preExistingVisible = { id: 'mat-menu-panel-2', isClosing: false };
  const menuB = { id: 'mat-menu-panel-3', isClosing: false };
  const preExisting = new Set([menuA, preExistingVisible]);

  // Before B's menu mounts, fallback must return null instead of picking A's dying menu
  assert.equal(selectOwnedNativeMenu([menuA, preExistingVisible], null, preExisting), null);
  assert.equal(selectOwnedNativeMenu([menuA], 'mat-menu-panel-1', preExisting), null);

  // Once B's menu mounts, selects B cleanly (with or without aria-controls)
  assert.equal(selectOwnedNativeMenu([menuA, preExistingVisible, menuB], 'mat-menu-panel-3', preExisting), menuB);
  assert.equal(selectOwnedNativeMenu([menuA, preExistingVisible, menuB], null, preExisting), menuB);

  // Base UI reused-node ownership: strictly rejects closing menus even when aria-label matches;
  // only accepts reused nodes once they are open and not closing, and never crosses to chat B.
  const baseUiClosingA = { id: '_r_af_', ariaLabel: 'More options for Chat A', isClosing: true, isOpen: false };
  const baseUiReopenedA = { id: '_r_af_', ariaLabel: 'More options for Chat A', isClosing: false, isOpen: true };
  const baseUiMenuB = { id: '_r_bg_', ariaLabel: 'More options for Chat B', isClosing: false, isOpen: true };
  const basePreExisting = new Set([baseUiClosingA, baseUiReopenedA]);
  assert.equal(selectOwnedNativeMenu([baseUiClosingA], null, basePreExisting, 'More options for Chat A'), null);
  assert.equal(selectOwnedNativeMenu([baseUiReopenedA], null, basePreExisting, 'More options for Chat A'), baseUiReopenedA);
  assert.equal(selectOwnedNativeMenu([baseUiReopenedA], '_r_af_', basePreExisting, 'More options for Chat A'), baseUiReopenedA);
  assert.equal(selectOwnedNativeMenu([baseUiClosingA], '_r_af_', basePreExisting, 'More options for Chat A'), null);
  assert.equal(selectOwnedNativeMenu([baseUiReopenedA], null, basePreExisting, 'More options for Chat B'), null);
  assert.equal(selectOwnedNativeMenu([baseUiReopenedA, baseUiMenuB], null, basePreExisting, 'More options for Chat B'), baseUiMenuB);
});

test('revealHiddenNativeRowForProxy reveals hidden native rows out-of-flow for Base UI proxy clicks and restores cleanly', () => {
  assert.match(
    NATIVE_PROXY_STYLE_CSS,
    /\[data-gp-native-hidden="true"\]\[data-gp-proxy-reveal-row="true"\][\s\S]*display:\s*flex\s*!important;[\s\S]*position:\s*fixed\s*!important;[\s\S]*opacity:\s*0\s*!important;[\s\S]*pointer-events:\s*none\s*!important;/
  );

  const makeEl = (attrs: Record<string, string>, parentElement: unknown = null) => {
    const map = new Map(Object.entries(attrs));
    let rectCalls = 0;
    return {
      parentElement,
      getAttribute: (name: string) => map.get(name) ?? null,
      setAttribute: (name: string, value: string) => { map.set(name, value); },
      removeAttribute: (name: string) => { map.delete(name); },
      getBoundingClientRect: () => {
        rectCalls += 1;
        return { width: 24, height: 24 };
      },
      get rectCalls() { return rectCalls; }
    };
  };

  const hiddenRow = makeEl({ 'data-gp-native-hidden': 'true' });
  const kebabButton = makeEl({}, hiddenRow);
  const restore = revealHiddenNativeRowForProxy(
    hiddenRow as unknown as HTMLElement,
    kebabButton as unknown as HTMLElement
  );

  // 代理期间保留 data-gp-native-hidden（避免可见性扫描失效）并叠加 data-gp-proxy-reveal-row 覆盖 display:none，同时同步刷新布局。
  assert.equal(hiddenRow.getAttribute('data-gp-native-hidden'), 'true');
  assert.equal(hiddenRow.getAttribute('data-gp-proxy-reveal-row'), 'true');
  assert.equal(kebabButton.getAttribute('data-gp-proxy-reveal-row'), null);
  assert.equal(kebabButton.rectCalls, 1);

  restore();
  restore(); // 幂等清理
  assert.equal(hiddenRow.getAttribute('data-gp-native-hidden'), 'true');
  assert.equal(hiddenRow.getAttribute('data-gp-proxy-reveal-row'), null);

  // 非隐藏行无需注入临时属性。
  const visibleRow = makeEl({});
  const visibleKebab = makeEl({}, visibleRow);
  const noopRestore = revealHiddenNativeRowForProxy(
    visibleRow as unknown as HTMLElement,
    visibleKebab as unknown as HTMLElement
  );
  assert.equal(visibleRow.getAttribute('data-gp-proxy-reveal-row'), null);
  assert.equal(visibleKebab.rectCalls, 0);
  noopRestore();
});

test('isDeleteConfirmButtonDescriptor accepts official delete confirm buttons and rejects Cancel/disabled buttons', () => {
  assert.equal(isDeleteConfirmButtonDescriptor({ testId: 'confirm-button', text: 'Delete' }), true);
  assert.equal(isDeleteConfirmButtonDescriptor({ text: 'Delete' }), true);
  assert.equal(isDeleteConfirmButtonDescriptor({ text: '删除' }), true);
  assert.equal(isDeleteConfirmButtonDescriptor({ text: 'Cancel' }), false);
  assert.equal(isDeleteConfirmButtonDescriptor({ text: '取消' }), false);
  assert.equal(isDeleteConfirmButtonDescriptor({ testId: 'confirm-button', text: 'Delete', disabled: true }), false);
});

test('projectOptimisticState keeps C visible when stale storage snapshot from A->B arrives mid-flight', () => {
  const projects: Project[] = [
    { id: 'pA', name: 'A', icon: 'default', iconStyle: 'duotone', isPinned: false, createdAt: 1, updatedAt: 1, sortIndex: 1 },
    { id: 'pB', name: 'B', icon: 'default', iconStyle: 'duotone', isPinned: false, createdAt: 2, updatedAt: 2, sortIndex: 2 },
    { id: 'pC', name: 'C', icon: 'default', iconStyle: 'duotone', isPinned: false, createdAt: 3, updatedAt: 3, sortIndex: 3 }
  ];
  // Stale storage.onChanged snapshot from intermediate move A -> B
  const committedChats = new Map<string, ChatRef>([
    ['chat-1', { conversationId: 'chat-1', title: 'Test', projectId: 'pB', updatedAt: 100, lastUrl: '/app/chat-1' }]
  ]);
  // Newer move B -> C is still pending in flight, and pA pin is still pending
  const pendingPins = new Map([['pA', { token: 1, isPinned: true }]]);
  const pendingMoves = new Map([
    ['chat-1', {
      token: 2,
      projectId: 'pC',
      fallbackChat: { conversationId: 'chat-1', title: 'Test', projectId: 'pC', updatedAt: 200, lastUrl: '/app/chat-1' }
    }]
  ]);

  const projected = projectOptimisticState(projects, committedChats, pendingPins, pendingMoves);
  assert.equal(projected.chatIndex.get('chat-1')?.projectId, 'pC');
  assert.equal(projected.projects.find((p) => p.id === 'pA')?.isPinned, true);
});

test('computeShortenedCloseDelay never postpones an already-shorter away close deadline', () => {
  // Initial base close deadline is 180ms out; moving away shortens it to 60ms
  assert.equal(computeShortenedCloseDelay(1000, 1180, 60), 60);
  // 20ms later while still moving away, deadline is 1060 (40ms left); must NOT postpone back to 1080
  assert.equal(computeShortenedCloseDelay(1020, 1060, 60), null);
  // If no timer exists (deadline 0), arms the requested delay
  assert.equal(computeShortenedCloseDelay(1000, 0, 60), 60);
});

test('mergeFoldDelta preserves concurrent fold toggles from two tabs without overwriting', () => {
  // Tab A persisted k1; Tab B folds k2 concurrently while unaware of k1
  const afterTabB = mergeFoldDelta(['k1'], ['k2'], [], 10);
  assert.deepEqual(afterTabB, ['k1', 'k2']);

  // Tab A unfolds k1 while Tab B's k2 stays intact
  const afterUnfold = mergeFoldDelta(afterTabB, [], ['k1'], 10);
  assert.deepEqual(afterUnfold, ['k2']);

  // Enforces LRU maxRemembered cap
  const capped = mergeFoldDelta(['k1', 'k2'], ['k3'], [], 2);
  assert.deepEqual(capped, ['k2', 'k3']);
});

test('tokenizePromptPreview splits {{placeholder}} variables safely without treating HTML as markup', () => {
  assert.deepEqual(
    tokenizePromptPreview('Review\n  {{code}} for   {{language}} <script>alert(1)</script>'),
    [
      { text: 'Review ', isVariable: false },
      { text: '{{code}}', isVariable: true },
      { text: ' for ', isVariable: false },
      { text: '{{language}}', isVariable: true },
      { text: ' <script>alert(1)</script>', isVariable: false }
    ]
  );

  // Unclosed, empty, or multiline braces are left as normal text (matching insertPrompt)
  assert.deepEqual(
    tokenizePromptPreview('Hello {{unclosed and {{}} and {{line1\nline2}}'),
    [{ text: 'Hello {{unclosed and {{}} and {{line1 line2}}', isVariable: false }]
  );

  assert.deepEqual(tokenizePromptPreview('   \n\t  '), []);
});

function createPanelState(): RuntimeState {
  return {
    projects: [],
    chatIndex: new Map(),
    expandedProjectIds: new Set(),
    nativeConversationIds: new Set(),
    unreadConversationIds: new Set(),
    activeConversationId: null,
    uiPrefs: { projectsCollapsed: false }
  };
}

test('project creation moves from the empty list to the persistent header', () => {
  const state = createPanelState();
  const status = createDefaultSyncStatus();
  const empty = buildPanelMarkup(state, status);
  assert.equal(empty.match(/data-gp-action="new-project"/g)?.length, 1);
  assert.match(empty, /data-gp-list-container[^]*data-gp-action="new-project"[^]*>New Project</);

  state.projects.push({
    id: 'writing', name: 'Writing', icon: 'default', iconStyle: 'duotone',
    isPinned: false, createdAt: 1, updatedAt: 1, sortIndex: 0
  });
  for (const collapsed of [false, true]) {
    state.uiPrefs.projectsCollapsed = collapsed;
    const markup = buildPanelMarkup(state, status);
    assert.equal(markup.match(/data-gp-action="new-project"/g)?.length, 1);
    assert.match(markup, /<button [^>]*data-gp-action="new-project"[^>]*aria-label="New Project"[^]*data-gp-list-container/);
  }
});

test('collapsed projects retain counts without mounting chats, expanded projects reflect the latest assignments', () => {
  const state = createPanelState();
  const render = () => buildPanelMarkup(state, createDefaultSyncStatus());
  for (const id of ['a', 'b']) {
    state.projects.push({
      id, name: id, icon: 'default', iconStyle: 'duotone',
      isPinned: id === 'b', createdAt: 1, updatedAt: 1, sortIndex: 0
    });
  }
  state.chatIndex.set('old', { conversationId: 'old', title: 'Old', projectId: 'a', updatedAt: 1 });
  state.chatIndex.set('new', { conversationId: 'new', title: 'New', projectId: 'a', updatedAt: 2 });
  state.chatIndex.set('other', { conversationId: 'other', title: 'Other', projectId: 'b', updatedAt: 3 });
  const closed = render();
  assert.doesNotMatch(closed, /data-gp-chat-id/);
  assert.match(closed, /data-gp-project-id="b"[^]*>1<\/span>[^]*data-gp-project-id="a"[^]*>2<\/span>/);

  state.activeConversationId = 'new';
  state.expandedProjectIds.add('a');
  const opened = render();
  assert.match(opened, /gp-chat-row active"[^>]*data-gp-chat-id="new"[^]*gp-chat-row "[^>]*data-gp-chat-id="old"/);
  assert.doesNotMatch(opened, /data-gp-chat-id="other"|gp-chat-missing|\bmissing\b/);
  state.expandedProjectIds.clear();
  state.chatIndex.get('old')!.projectId = 'b';
  state.expandedProjectIds.add('b');
  state.nativeConversationIds.add('old');
  state.nativeConversationIds.add('other');
  const moved = render();
  assert.match(moved, /data-gp-chat-id="other"[^]*data-gp-chat-id="old"/);
  assert.doesNotMatch(moved, /data-gp-chat-id="new"|gp-chat-missing/);
});

test('Drive help uses remaining space below the initial menu position', () => {
  const anchor = { top: 310, bottom: 338 };
  assert.deepEqual(getSectionMenuBounds(anchor, 317, 720), { top: 344, maxHeight: 368 });
  assert.deepEqual(getSectionMenuBounds(anchor, 317, 900), { top: 344, maxHeight: 548 });
  assert.deepEqual(getSectionMenuBounds(anchor, 317, 640), { top: 8, maxHeight: 624 });
  assert.deepEqual(getSectionMenuBounds({ top: 500, bottom: 528 }, 317, 720), { top: 177, maxHeight: 535 });
});

test('project lists pin in sort order and restore the original order after unpinning', () => {
  const projects: Project[] = [3, 1, 4, 2].map(sortIndex => ({
    id: String(sortIndex), name: String(sortIndex), icon: 'default', iconStyle: 'duotone',
    isPinned: sortIndex > 2, createdAt: 1, updatedAt: 1, sortIndex
  }));
  const sorted = sortedProjects(projects);
  assert.deepEqual(sorted.map(project => project.id), ['3', '4', '1', '2']);
  assert.deepEqual(projects.map(project => project.id), ['3', '1', '4', '2']);
  assert.match(renderProjectPin(sorted[0]), /aria-label="Pinned project"/);
  projects[0].isPinned = false;
  assert.equal(renderProjectPin(projects[0]), '');
  assert.deepEqual(sortedProjects(projects).map(project => project.id), ['4', '1', '2', '3']);
});

test('Move to Project pin SVG selector outranks generic submenu item SVG sizing', () => {
  assert.match(MOVE_PIN_CSS, /\.gp-submenu\s+\.gp-menu-item\s+\.gp-project-pin\s+svg\s*\{[^}]*width:\s*14px;[^}]*height:\s*14px;/);
});

test('shared UI typography tokens unify on Google Sans Flex and Google Sans', () => {
  assert.match(UI_FONT_STACK, /^"Google Sans Flex",\s*"Google Sans",/);
  assert.ok(SURFACE_THEME_CSS.includes(`--gp-font-sans: ${UI_FONT_STACK};`));
  assert.doesNotMatch(SURFACE_THEME_CSS, /Anthropic Sans Text|--gp-font-serif/);
  assert.ok(PANEL_TITLE_TYPOGRAPHY.includes('var(--gp-font-sans'));
});

test('resolveUnscaledAnchorRect recovers final unscaled Base UI anchor during scale-in animation', () => {
  // 原生菜单处于 scale(0.8) 入场动画时，itemRect 宽度被缩为 179.2px，直接定位会让二级子菜单左偏压在父菜单上。
  const scaled = resolveUnscaledAnchorRect({
    itemRect: { left: 258.4, top: 478, right: 437.6, bottom: 506.8, width: 179.2, height: 28.8 },
    itemOffset: { left: 8, top: 260, width: 224, height: 36 },
    positionerTranslate: { x: 252, y: 208 },
    viewport: { width: 1462, height: 839 }
  });
  assert.deepEqual(scaled, { left: 260, top: 468, right: 484, bottom: 504, width: 224, height: 36 });

  // 动画结束后 scale ≈ 1，直接保留 itemRect。
  const settledInput = { left: 260, top: 468, right: 484, bottom: 504, width: 224, height: 36 };
  assert.deepEqual(
    resolveUnscaledAnchorRect({
      itemRect: settledInput,
      itemOffset: { left: 8, top: 260, width: 224, height: 36 },
      positionerTranslate: { x: 252, y: 208 },
      viewport: { width: 1462, height: 839 }
    }),
    settledInput
  );

  // 无 positioner 位移（如旧版 CDK 菜单）或还原坐标越出视口时，安全回退至 itemRect。
  assert.deepEqual(
    resolveUnscaledAnchorRect({
      itemRect: { left: 258, top: 478, right: 437, bottom: 506, width: 179, height: 28 },
      itemOffset: { left: 8, top: 260, width: 224, height: 36 },
      positionerTranslate: null,
      viewport: { width: 1462, height: 839 }
    }),
    { left: 258, top: 478, right: 437, bottom: 506, width: 179, height: 28 }
  );
});

function createInMemoryLocalStorage() {
  const store = new Map<string, unknown>();
  return {
    store,
    async get(keys?: string | string[] | Record<string, unknown> | null) {
      if (keys == null) return Object.fromEntries(store.entries());
      if (typeof keys === 'string') {
        return store.has(keys) ? { [keys]: store.get(keys) } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) if (store.has(k)) out[k] = store.get(k);
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const [k, def] of Object.entries(keys)) out[k] = store.has(k) ? store.get(k) : def;
      return out;
    },
    async set(items: Record<string, unknown>) {
      for (const [k, v] of Object.entries(items)) store.set(k, v);
    },
    async remove(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    }
  };
}

test('background moveChat atomic expectedCurrentProjectId rejects stale cross-tab Undo', async () => {
  const local = createInMemoryLocalStorage();
  const service = createBackgroundService({ local });
  const detectedEmail = 'polish-user@example.com';
  try {
    const projectB: Project = {
      id: 'proj-b', name: 'B', icon: 'default', iconStyle: 'duotone',
      isPinned: false, createdAt: 1, updatedAt: 1, sortIndex: 0
    };
    const projectC: Project = {
      id: 'proj-c', name: 'C', icon: 'default', iconStyle: 'duotone',
      isPinned: false, createdAt: 2, updatedAt: 2, sortIndex: 1
    };
    await service.handleMessage({ type: 'upsertProject', detectedEmail, project: projectB, editing: false });
    await service.handleMessage({ type: 'upsertProject', detectedEmail, project: projectC, editing: false });

    // Tab A moves chat-1 into B
    const moveB = await service.handleMessage({
      type: 'moveChat',
      detectedEmail,
      conversationId: 'chat-1',
      projectId: 'proj-b',
      metadata: { conversationId: 'chat-1', title: 'Chat 1', lastUrl: 'https://gemini.google.com/app/chat-1' }
    });
    assert.equal(moveB.ok, true);

    // Tab C moves chat-1 into C, racing ahead of Tab A's Undo expecting proj-b
    const [moveC, staleUndo] = await Promise.all([
      service.handleMessage({ type: 'moveChat', detectedEmail, conversationId: 'chat-1', projectId: 'proj-c' }),
      service.handleMessage({
        type: 'moveChat',
        detectedEmail,
        conversationId: 'chat-1',
        projectId: null,
        expectedCurrentProjectId: 'proj-b'
      })
    ]);
    assert.equal(moveC.ok, true);
    assert.equal(staleUndo.ok, true);
    if (staleUndo.ok) {
      assert.equal(staleUndo.conflict, true);
      assert.equal(staleUndo.state?.chatIndex['chat-1']?.projectId, 'proj-c');
    }

    // Valid conditional Undo matching proj-c succeeds atomically
    const validUndo = await service.handleMessage({
      type: 'moveChat',
      detectedEmail,
      conversationId: 'chat-1',
      projectId: null,
      expectedCurrentProjectId: 'proj-c'
    });
    assert.equal(validUndo.ok, true);
    if (validUndo.ok) {
      assert.equal(validUndo.conflict, undefined);
      assert.equal(validUndo.state?.chatIndex['chat-1']?.projectId, null);
    }
  } finally {
    service.dispose();
  }
});

test('background mergeResponseFolds serializes concurrent deltas from two tabs without data loss', async () => {
  const local = createInMemoryLocalStorage();
  const service = createBackgroundService({ local });
  const detectedEmail = 'folds-user@example.com';
  try {
    const [resA, resB] = await Promise.all([
      service.handleMessage({ type: 'mergeResponseFolds', detectedEmail, adds: ['resp-a'], deletes: [], maxRemembered: 10 }),
      service.handleMessage({ type: 'mergeResponseFolds', detectedEmail, adds: ['resp-b'], deletes: [], maxRemembered: 10 })
    ]);
    assert.equal(resA.ok, true);
    assert.equal(resB.ok, true);
    const foldsKey = Array.from(local.store.keys()).find((k) => k.startsWith(`${RESPONSE_FOLDS_KEY}::`))!;
    const saved = local.store.get(foldsKey) as Record<string, 1>;
    assert.deepEqual(Object.keys(saved).sort(), ['resp-a', 'resp-b']);

    // Concurrent unfold of resp-a and fold of resp-c
    const [resC, resD] = await Promise.all([
      service.handleMessage({ type: 'mergeResponseFolds', detectedEmail, adds: [], deletes: ['resp-a'], maxRemembered: 10 }),
      service.handleMessage({ type: 'mergeResponseFolds', detectedEmail, adds: ['resp-c'], deletes: [], maxRemembered: 10 })
    ]);
    assert.equal(resC.ok, true);
    assert.equal(resD.ok, true);
    const finalSaved = local.store.get(foldsKey) as Record<string, 1>;
    assert.deepEqual(Object.keys(finalSaved).sort(), ['resp-b', 'resp-c']);
  } finally {
    service.dispose();
  }
});

test('blank new chat URLs allow app routes with no conversation ID', () => {
  for (const url of [
    '/app', '/app/', '/u/0/app', '/u/1/app?pageId=none',
    '/app?conversationId=&conversation_id=&id=&cid=#', 'https://gemini.google.com/u/0/app'
  ]) {
    assert.equal(isBlankNewChatUrl(url), true, url);
  }
  for (const url of [
    '/agent', '/u/0/agent', '/agent/123', '/library', '/image', '/scheduled', '/students', '/notebook/abc', '/gem/xyz',
    '/app/conv1', '/u/0/app/conv1', '/app?conversationId=c1', '/app?conversation_id=c1', '/app?id=c1', '/app?cid=c1',
    '/app?cid=&cid=c1', '/app#c1', 'https://['
  ]) {
    assert.equal(isBlankNewChatUrl(url), false, url);
  }
});

test('pending new chats only recognize conversation IDs in Gemini app paths', () => {
  for (const url of ['/app/chat-1', '/u/2/app/chat-1/', 'https://gemini.google.com/app/chat-1?source=gemini#top']) {
    assert.equal(extractAppConversationId(url), 'chat-1');
  }
  for (const url of ['/app', '/app?id=chat-1', '/agent?id=foo', '/library?cid=bar', '/u/no/app/chat-1',
    '/u/2/agent/chat-1', '/app/chat-1/subpage', 'https://example.test/app/chat-1', 'https://[']) {
    assert.equal(extractAppConversationId(url), null, url);
  }
});

const pendingChatTransition = {
  target: {
    projectId: 'writing',
    scopeKey: 'shared',
    contextVersion: 0,
    baselineConversationIds: new Set(['baseline-chat'])
  },
  previousWasBlankNewChat: true,
  nextIsBlankNewChat: false,
  nextConversationId: 'new-chat',
  currentScopeKey: 'shared',
  currentContextVersion: 0,
  projectExists: true,
  knownConversationIds: new Set(['known-chat']),
  triggeredByHistoryClick: false,
  triggeredByPopstate: false
};

test('pending project chat waits when navigation lands on a blank composer', () => {
  for (const [previousUrl, nextUrl] of [
    ['/agent', '/app'],
    ['/u/0/agent', '/u/0/app'],
    ['/app/old', '/app'],
    ['/u/0/app?pageId=none', '/u/0/app']
  ]) {
    assert.deepEqual(evaluatePendingNewChatTransition({
      ...pendingChatTransition,
      previousWasBlankNewChat: isBlankNewChatUrl(previousUrl),
      nextIsBlankNewChat: isBlankNewChatUrl(nextUrl),
      nextConversationId: null
    }), { kind: 'keep' }, `${previousUrl} -> ${nextUrl}`);
  }
});

test('pending project chat assigns a newly created conversation reached from the blank composer', () => {
  assert.deepEqual(evaluatePendingNewChatTransition(pendingChatTransition), {
    kind: 'assign', projectId: 'writing', conversationId: 'new-chat'
  });
});

test('pending project chat leaves navigation alone when there is no target', () => {
  assert.deepEqual(evaluatePendingNewChatTransition({
    ...pendingChatTransition, target: null, triggeredByPopstate: true
  }), { kind: 'keep' });
});

test('pending project chat disarms on navigation away from the blank composer to Agent or directly from Agent to a chat', () => {
  for (const [previousUrl, nextUrl] of [
    ['/app', '/agent'], ['/app', '/agent?id=foo'], ['/app', '/library?cid=bar'], ['/agent', '/app/new-chat']
  ]) {
    assert.deepEqual(evaluatePendingNewChatTransition({
      ...pendingChatTransition,
      previousWasBlankNewChat: isBlankNewChatUrl(previousUrl),
      nextIsBlankNewChat: isBlankNewChatUrl(nextUrl),
      nextConversationId: extractAppConversationId(nextUrl)
    }), { kind: 'disarm' }, `${previousUrl} -> ${nextUrl}`);
  }
});

test('pending project chat disarms for history, context changes, and removed projects', () => {
  for (const change of [
    { triggeredByHistoryClick: true },
    { nextConversationId: 'baseline-chat' },
    { nextConversationId: 'known-chat' },
    { triggeredByPopstate: true, nextIsBlankNewChat: true, nextConversationId: null },
    { currentScopeKey: 'other', nextIsBlankNewChat: true, nextConversationId: null },
    { currentScopeKey: null },
    { currentContextVersion: 1, nextIsBlankNewChat: true, nextConversationId: null },
    { projectExists: false, nextIsBlankNewChat: true, nextConversationId: null }
  ]) {
    assert.deepEqual(evaluatePendingNewChatTransition({
      ...pendingChatTransition, ...change
    }), { kind: 'disarm' }, JSON.stringify(change));
  }
});

test('squarePen renders a rounded 1.75px outline within the UI icon viewBox', () => {
  const svg = renderUiIcon('squarePen', 16);
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 24 24" width="16" height="16"[^>]*>.*<\/svg>$/);
  const paths = svg.match(/<path [^>]*\/>/g) ?? [];
  assert.equal(paths.length, 2);
  for (const path of paths) {
    assert.match(path, /d="M[^"]+" fill="none" stroke="currentColor" stroke-width="1\.75" stroke-linecap="round" stroke-linejoin="round"/);
  }
});

test('project trailing controls place new chat before the rightmost project menu', () => {
  const state = createPanelState();
  state.projects.push({
    id: 'writing', name: 'Writing', icon: 'default', iconStyle: 'duotone',
    isPinned: false, createdAt: 1, updatedAt: 1, sortIndex: 0
  });
  state.expandedProjectIds.add('writing');
  state.chatIndex.set('draft', { conversationId: 'draft', title: 'Draft', projectId: 'writing', updatedAt: 1 });
  const markup = buildPanelMarkup(state, createDefaultSyncStatus());
  assert.match(markup, /<span class="gp-row-trailing">\s*<span class="gp-project-count" aria-hidden="true">1<\/span>\s*<button class="gp-row-action gp-new-chat" type="button"[^>]*data-gp-action="new-chat-in-project" aria-label="New chat in project">.*?<\/button>\s*<button class="gp-kebab"[^>]*data-gp-action="project-menu"[^>]*>.*?<\/button>\s*<\/span>/s);
  assert.equal(markup.match(/data-gp-action="new-chat-in-project"/g)?.length, 1);
  assert.match(markup, /<button class="gp-chat-kebab"[^>]*data-gp-action="chat-menu"/);
});

test('new chat tooltip flips below near the top and stays within both viewport edges', () => {
  const tooltip = { width: 132, height: 26 };
  const viewport = { width: 320, height: 240 };
  assert.deepEqual(computeNewChatTooltipPosition(
    { left: 130, width: 28, top: 60, bottom: 88 }, tooltip, viewport
  ), { left: 78, top: 28 });
  assert.deepEqual(computeNewChatTooltipPosition(
    { left: 4, width: 28, top: 12, bottom: 40 }, tooltip, viewport
  ), { left: 8, top: 46 });
  assert.deepEqual(computeNewChatTooltipPosition(
    { left: 290, width: 28, top: 120, bottom: 148 }, tooltip, viewport
  ), { left: 180, top: 88 });
});

test('computePendingNewChatPillPosition stays centered when clear and avoids overlapping Prompt Library at 1022x664', () => {
  const pill = { width: 200, height: 34 };
  const viewport = { width: 1022, height: 664 };
  // 7 行草稿扩高后的居中输入框
  const composer = { left: 300, top: 230, right: 980, bottom: 450, width: 680, height: 220 };

  // Prompt Library 在上方且无重叠时，胶囊保持在输入框正上方居中
  const clearPicker = { left: 300, top: 12, right: 700, bottom: 178 };
  const centered = computePendingNewChatPillPosition({ composer, pill, viewport, obstacle: clearPicker });
  assert.equal(centered.left, 540);
  assert.equal(centered.bottom, 664 - 230 + 8);

  // Prompt Library 因空间受限压过胶囊区域（right=700 覆盖居中胶囊 [540, 740]）时，胶囊避让到面板右侧
  const overlappingPicker = { left: 300, top: 12, right: 700, bottom: 368 };
  const shiftedRight = computePendingNewChatPillPosition({ composer, pill, viewport, obstacle: overlappingPicker });
  assert.equal(shiftedRight.left, 708);
  assert.equal(shiftedRight.bottom, 664 - 230 + 8);
  assert.ok(shiftedRight.left >= overlappingPicker.right + 8);
  assert.ok(shiftedRight.left + pill.width <= viewport.width - 8);

  // 窄视口左右两侧都放不下时，退避至输入框下方且不与 Prompt Library 重叠
  const narrowViewport = { width: 520, height: 664 };
  const narrowComposer = { left: 60, top: 230, right: 460, bottom: 450, width: 400, height: 220 };
  const widePicker = { left: 60, top: 12, right: 460, bottom: 368 };
  const shiftedBelow = computePendingNewChatPillPosition({
    composer: narrowComposer,
    pill,
    viewport: narrowViewport,
    obstacle: widePicker
  });
  const shiftedTop = narrowViewport.height - shiftedBelow.bottom - pill.height;
  assert.equal(shiftedTop, narrowComposer.bottom + 8);
});

test('computePromptPickerPlacement clamps card height to side space so it never overlaps a centered composer', () => {
  // 还原空白 /app 首页居中输入框（viewport 746px，输入框 top=341 bottom=405）
  const centered = computePromptPickerPlacement({
    anchorTop: 341,
    anchorBottom: 405,
    desiredHeight: 356,
    viewportHeight: 746
  });
  assert.equal(centered.placeAbove, true);
  assert.equal(centered.maxHeight, 319);
  assert.equal(centered.height, 319);
  assert.equal(centered.top, 12);
  assert.equal(centered.top + centered.height, 331); // 严格停在 anchorTop - 10

  // 底部输入框上方空间充足时保持完整内容高度
  const bottomComposer = computePromptPickerPlacement({
    anchorTop: 640,
    anchorBottom: 704,
    desiredHeight: 356,
    viewportHeight: 746
  });
  assert.equal(bottomComposer.placeAbove, true);
  assert.equal(bottomComposer.height, 356);
  assert.equal(bottomComposer.top, 640 - 10 - 356);

  // 视口极矮时回退到视口高度约束，468px/466px 下不再将卡片压至 180px 导致列表区归零
  const short468 = computePromptPickerPlacement({
    anchorTop: 202,
    anchorBottom: 266,
    desiredHeight: 356,
    viewportHeight: 468
  });
  assert.equal(short468.height, 356);
  assert.equal(short468.maxHeight, 444);
  assert.equal(short468.top, 12);

  const short466 = computePromptPickerPlacement({
    anchorTop: 201,
    anchorBottom: 265,
    desiredHeight: 356,
    viewportHeight: 466
  });
  assert.equal(short466.height, 356);
  assert.equal(short466.maxHeight, 442);
  assert.equal(short466.top, 12);

  // 单侧高度达到 250px 时才收紧，确保头部、底部和至少一条候选项可见
  const clamp250 = computePromptPickerPlacement({
    anchorTop: 272,
    anchorBottom: 336,
    desiredHeight: 356,
    viewportHeight: 608
  });
  assert.equal(clamp250.height, 250);
  assert.equal(clamp250.maxHeight, 250);
  assert.equal(clamp250.top, 12);

  // 卡片本身小于 250px 且单侧可完整容纳时仍贴合单侧
  const compact = computePromptPickerPlacement({
    anchorTop: 252,
    anchorBottom: 316,
    desiredHeight: 220,
    viewportHeight: 568
  });
  assert.equal(compact.height, 220);
  assert.equal(compact.maxHeight, 230);
  assert.equal(compact.top, 22);

  const tiny = computePromptPickerPlacement({
    anchorTop: 150,
    anchorBottom: 214,
    desiredHeight: 300,
    viewportHeight: 320
  });
  assert.equal(tiny.maxHeight, 296);
  assert.equal(tiny.top, 12);
  assert.notEqual(extractUserSlot('/u/0/app'), extractUserSlot('/u/1/app'));
});

test('3-level unread markup highlights unread chats, folders, and collapsed section header while suppressing active chat', () => {
  const state = createPanelState();
  state.projects.push(
    { id: 'p1', name: 'Research', icon: 'default', iconStyle: 'duotone', isPinned: false, createdAt: 1, updatedAt: 1, sortIndex: 0 },
    { id: 'p2', name: 'Notes', icon: 'default', iconStyle: 'duotone', isPinned: false, createdAt: 2, updatedAt: 2, sortIndex: 1 }
  );
  state.chatIndex.set('c1', { conversationId: 'c1', title: 'Paper Summary', projectId: 'p1', updatedAt: 10 });
  state.chatIndex.set('c2', { conversationId: 'c2', title: 'Read Chat', projectId: 'p1', updatedAt: 5 });
  state.chatIndex.set('c3', { conversationId: 'c3', title: 'Collapsed Unread', projectId: 'p2', updatedAt: 8 });
  state.nativeConversationIds = new Set(['c1', 'c2', 'c3']);
  state.unreadConversationIds = new Set(['c1', 'c3']);
  state.expandedProjectIds.add('p1');
  state.uiPrefs.projectsCollapsed = true;

  const markup = buildPanelMarkup(state, createDefaultSyncStatus());
  assert.match(markup, /class="gp-title collapsed has-unread"\s+data-gp-unread="true"\s+aria-label="Projects \(Unread\)"[^>]*>[\s\S]*?<span class="gp-section-unread"/);
  assert.match(markup, /data-gp-project-id="p1"[\s\S]*?gp-project-row active has-unread"\s+data-gp-unread="true"[^>]*aria-label="Research \(Unread\)"/);
  assert.match(markup, /data-gp-project-id="p2"[\s\S]*?gp-project-row  has-unread"\s+data-gp-unread="true"[^>]*aria-label="Notes \(Unread\)"/);
  assert.match(markup, /gp-chat-row\s+unread"\s+data-gp-unread="true"[^>]*data-gp-chat-id="c1"[\s\S]*?<span class="gp-chat-trailing">\s*<span class="gp-chat-unread" aria-hidden="true"><\/span>/);
  assert.doesNotMatch(markup, /data-gp-chat-id="c2"[\s\S]*?gp-chat-unread/);

  // 展开分区移除折叠专用的 aria-label
  state.uiPrefs.projectsCollapsed = false;
  assert.doesNotMatch(buildPanelMarkup(state, createDefaultSyncStatus()), /aria-label="Projects \(Unread\)"/);
  state.uiPrefs.projectsCollapsed = true;

  // 打开 c1 立即清除 c1 与 p1 的未读状态
  state.activeConversationId = 'c1';
  const afterOpen = buildPanelMarkup(state, createDefaultSyncStatus());
  assert.doesNotMatch(afterOpen, /data-gp-project-id="p1"[^>]*has-unread/);
  assert.doesNotMatch(afterOpen, /data-gp-chat-id="c1"[\s\S]*?gp-chat-unread/);
  assert.match(afterOpen, /data-gp-project-id="p2"[\s\S]*?has-unread/);
});

test('backup export/import and response folding preference route exclusively through background single-writer messages', async () => {
  const store = new Map<string, unknown>();
  const local = {
    async get(keys?: string | string[] | Record<string, unknown> | null) {
      if (keys == null) return Object.fromEntries(store);
      const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
      const result: Record<string, unknown> = {};
      for (const k of list) {
        if (store.has(k)) result[k] = structuredClone(store.get(k));
        else if (!Array.isArray(keys) && typeof keys === 'object' && k in keys) result[k] = keys[k];
      }
      return result;
    },
    async set(items: Record<string, unknown>) {
      for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v));
    },
    async remove(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    }
  };

  const service = createBackgroundService({ local });
  const detectedEmail = 'backup-user@example.com';
  const observedMessages: BackgroundRequest['type'][] = [];
  const prevChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome');

  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    writable: true,
    value: {
      runtime: {
        lastError: null,
        sendMessage: (msg: BackgroundRequest) => {
          observedMessages.push(msg.type);
          return service.handleMessage(msg);
        }
      },
      storage: {
        local: {
          get: () => { throw new Error('Direct content storage.local.get is forbidden'); },
          set: () => { throw new Error('Direct content storage.local.set is forbidden'); },
          remove: () => { throw new Error('Direct content storage.local.remove is forbidden'); }
        }
      }
    }
  });

  try {
    const scopeRes = await service.handleMessage({ type: 'resolveAccountScope', detectedEmail });
    assert.equal(scopeRes.ok, true);
    assert.ok(scopeRes.scopeKey);

    // 1. Seed project and prompt through background writer
    await service.handleMessage({
      type: 'upsertProject',
      detectedEmail,
      editing: false,
      project: {
        id: 'p-bkp',
        name: 'Backed Up Project',
        icon: 'coding',
        iconStyle: 'duotone',
        isPinned: true,
        createdAt: 100,
        updatedAt: 100,
        sortIndex: 100
      }
    });
    await service.handleMessage({
      type: 'savePrompt',
      detectedEmail,
      prompt: { title: 'Audit Prompt', content: 'Check {{module}}' }
    });

    // 2. Frontend backup exportAllData & fetchBackupPayload read exclusively via exportBackupSnapshot message
    createDomFixture({ lang: 'en', url: 'https://gemini.google.com/app/conv-1' });
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    let createdBlob: Blob | null = null;
    URL.createObjectURL = (obj: Blob | MediaSource) => {
      createdBlob = obj as Blob;
      return 'blob:https://gemini.google.com/mock-backup';
    };
    URL.revokeObjectURL = () => {};
    try {
      await exportAllData({ detectedEmail });
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
    assert.ok(createdBlob);
    const exportedText = await (createdBlob as Blob).text();
    const exported = JSON.parse(exportedText);
    assert.equal(observedMessages.includes('exportBackupSnapshot'), true);
    assert.equal(exported.version, 1);
    assert.equal(exportedText.includes(detectedEmail), false, 'Exported backup JSON must never contain plaintext email');
    const directPayload = await fetchBackupPayload({ detectedEmail });
    assert.deepEqual(directPayload.projects, exported.projects);

    // Delete project locally, then restore from exported payload via importData()
    await service.handleMessage({ type: 'deleteProject', detectedEmail, projectId: 'p-bkp' });
    const backupFile = {
      text: async () => exportedText
    } as unknown as File;
    const restored = await importData(backupFile, { detectedEmail });
    assert.equal(restored.success, true);
    assert.equal(observedMessages.includes('restoreBackup'), true);

    const stateAfterRestore = await service.handleMessage({ type: 'getState', detectedEmail });
    assert.equal(stateAfterRestore.ok && stateAfterRestore.state?.projects[0]?.name, 'Backed Up Project');

    // 3. Response folding DOM observer + toggle + fold delta persist exclusively through background queue
    const main = addElement(document.body as unknown as Parameters<typeof addElement>[0], 'main');
    const respRoot = addElement(main, 'model-response', { 'data-response-id': 'resp-real-1' });
    const markdown = addElement(respRoot, 'div', { class: 'markdown' }, 'A'.repeat(240));
    const link1 = addElement(markdown, 'a', { href: 'https://example.test/1' }, 'Link 1');
    const copyBtn = addElement(markdown, 'button', {}, 'Copy');
    respRoot.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 720 });
    markdown.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 720 });
    Object.defineProperty(markdown, 'scrollHeight', { configurable: true, get: () => 720 });
    const origMarkdownRect = markdown.getBoundingClientRect.bind(markdown);
    markdown.getBoundingClientRect = () => {
      const rect = origMarkdownRect();
      if (!markdown.classList.contains('gp-rf-collapsed')) return rect;
      return { ...rect, height: 220, bottom: rect.top + 220 };
    };
    link1.setBoundingClientRect({ top: 320, left: 0, width: 80, height: 20 });
    copyBtn.setBoundingClientRect({ top: 460, left: 0, width: 60, height: 24 });

    initGeminiResponseFolding({
      minTextLength: 40,
      accountContext: {
        status: 'resolved',
        email: detectedEmail,
        scopeKey: scopeRes.scopeKey,
        responseFoldsKey: `${RESPONSE_FOLDS_KEY}::${scopeRes.scopeKey}`
      }
    });
    await new Promise((resolve) => setTimeout(resolve, 25));

    const foldButton = respRoot.querySelector('.gp-rf-button');
    const bottomButton = respRoot.querySelector('.gp-rf-button-bottom');
    assert.ok(foldButton, 'Response folding control must inject on qualifying response');
    assert.ok(bottomButton, 'Tall response must include bottom fold control');
    // 顶部折叠按钮前置在回复正文之前，底部折叠按钮后置在正文之后，使正向 Tab 序经过正文内部链接与 Copy 按钮。
    assert.equal(respRoot.firstElementChild, foldButton);
    assert.equal(respRoot.lastElementChild, bottomButton);
    const expandedTabbables = Array.from(respRoot.querySelectorAll('a[href], button'))
      .filter((el) => !(el as HTMLElement).hidden && el.getAttribute('tabindex') !== '-1');
    assert.deepEqual(expandedTabbables, [foldButton, link1, copyBtn, bottomButton]);

    // 折叠后裁切线以下控件被屏蔽，再次展开后顺序与可达性完整恢复。
    (foldButton as HTMLElement).click();
    assert.equal(link1.getAttribute('tabindex'), '-1');
    assert.equal(copyBtn.getAttribute('tabindex'), '-1');
    (foldButton as HTMLElement).click();
    assert.equal(link1.getAttribute('tabindex'), null);
    assert.equal(copyBtn.getAttribute('tabindex'), null);
    const reopenedTabbables = Array.from(respRoot.querySelectorAll('a[href], button'))
      .filter((el) => !(el as HTMLElement).hidden && el.getAttribute('tabindex') !== '-1');
    assert.deepEqual(reopenedTabbables, [foldButton, link1, copyBtn, bottomButton]);

    // 保持一次折叠以验证关闭开关时冲刷增量持久化。
    (foldButton as HTMLElement).click();

    // Disabling response folding flushes pending fold deltas via mergeResponseFolds without direct storage writes
    assert.equal(await isResponseFoldingEnabled(), true);
    await setResponseFoldingEnabled(false);
    await new Promise((resolve) => setTimeout(resolve, 25));

    assert.equal(store.get(RESPONSE_FOLDING_ENABLED_KEY), false);
    assert.equal(await isResponseFoldingEnabled(), false);
    assert.equal(observedMessages.includes('mergeResponseFolds'), true);
    assert.equal(observedMessages.includes('getResponseFoldingState'), true);
    assert.equal(observedMessages.includes('setResponseFoldingEnabled'), true);

    const foldState = await service.handleMessage({ type: 'getResponseFoldingState', detectedEmail });
    assert.equal(foldState.ok, true);
    if (foldState.ok) {
      assert.deepEqual(foldState.foldedKeys, ['conv-1::id:resp-real-1']);
      assert.equal(foldState.responseFoldingEnabled, false);
    }

    await setResponseFoldingEnabled(true);
    assert.equal(store.get(RESPONSE_FOLDING_ENABLED_KEY), true);
  } finally {
    disposeGeminiResponseFolding();
    restoreDomGlobals();
    service.dispose();
    if (prevChrome) Object.defineProperty(globalThis, 'chrome', prevChrome);
    else Reflect.deleteProperty(globalThis, 'chrome');
  }
});

test('response folding extracts winning content text once per scan across text-key, stable-ID, candidate-order, threshold, and characterData updates', async () => {
  const dom = createDomFixture({ lang: 'en', url: 'https://gemini.google.com/app/conv-reuse' });
  const sendMessage = async (msg: BackgroundRequest): Promise<BackgroundResponse> => {
    if (msg.type === 'getResponseFoldingState') {
      return { ok: true, responseFoldingEnabled: true, foldedKeys: [] };
    }
    if (msg.type === 'mergeResponseFolds') {
      return { ok: true, foldedKeys: [] };
    }
    return { ok: true };
  };

  const countTextReads = (el: object): { count: () => number; reset: () => void } => {
    let proto: object | null = Object.getPrototypeOf(el);
    let desc: PropertyDescriptor | undefined;
    while (proto && !desc) {
      desc = Object.getOwnPropertyDescriptor(proto, 'textContent');
      proto = Object.getPrototypeOf(proto);
    }
    assert.ok(desc?.get && desc?.set, 'Fixture element must expose textContent accessor');
    const origGet = desc.get;
    const origSet = desc.set;
    let reads = 0;
    Object.defineProperty(el, 'textContent', {
      configurable: true,
      get() {
        reads += 1;
        return origGet.call(this);
      },
      set(value: string) {
        origSet.call(this, value);
      }
    });
    return {
      count: () => reads,
      reset: () => {
        reads = 0;
      }
    };
  };

  try {
    const main = addElement(dom.body, 'main');

    // 1. Text-key response (no stable ID): should read textContent once per scan (down from 3).
    const textRoot = addElement(main, 'model-response');
    const textMarkdown = addElement(textRoot, 'div', { class: 'markdown' }, 'Text response body '.repeat(8));
    textRoot.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 720 });
    textMarkdown.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 720 });
    Object.defineProperty(textMarkdown, 'scrollHeight', { configurable: true, get: () => 720 });
    const textCounter = countTextReads(textMarkdown);

    // 2. Stable-ID response: should prefer id key and read textContent once per scan (down from 2).
    const idRoot = addElement(main, 'model-response', { 'data-response-id': 'resp-stable-1' });
    const idMarkdown = addElement(idRoot, 'div', { class: 'markdown' }, 'Stable id response '.repeat(8));
    idRoot.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 720 });
    idMarkdown.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 720 });
    Object.defineProperty(idMarkdown, 'scrollHeight', { configurable: true, get: () => 720 });
    const idCounter = countTextReads(idMarkdown);

    // 3. Candidate selection order & filtering: skip editable node, prefer longer inner candidate, keep earlier on tie.
    const multiRoot = addElement(main, 'model-response', { 'data-response-id': 'resp-multi-1' });
    const editableCandidate = addElement(multiRoot, 'div', { class: 'markdown' }, 'Editable '.repeat(40));
    addElement(editableCandidate, 'textarea', {}, '');
    const shorterCandidate = addElement(multiRoot, 'div', { class: 'markdown' }, 'Short '.repeat(10));
    const winnerCandidate = addElement(multiRoot, 'div', { class: 'response-content' }, 'Winner '.repeat(20));
    const tieCandidate = addElement(multiRoot, 'article', {}, 'Tied!! '.repeat(20));
    for (const el of [multiRoot, editableCandidate, shorterCandidate, winnerCandidate, tieCandidate]) {
      el.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 720 });
      Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 720 });
    }
    const winnerCounter = countTextReads(winnerCandidate);

    // 4. Zero-height fallback threshold: textLen > minTextLength * 2 folds; <= minTextLength * 2 does not.
    const zeroShortRoot = addElement(main, 'model-response', { 'data-response-id': 'resp-zero-short' });
    const zeroShortMd = addElement(zeroShortRoot, 'div', { class: 'markdown' }, 'Z'.repeat(60));
    zeroShortMd.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 0 });
    Object.defineProperty(zeroShortMd, 'scrollHeight', { configurable: true, get: () => 0 });
    const zeroShortCounter = countTextReads(zeroShortMd);

    const zeroLongRoot = addElement(main, 'model-response', { 'data-response-id': 'resp-zero-long' });
    const zeroLongMd = addElement(zeroLongRoot, 'div', { class: 'markdown' }, 'L'.repeat(100));
    zeroLongMd.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 0 });
    Object.defineProperty(zeroLongMd, 'scrollHeight', { configurable: true, get: () => 0 });
    const zeroLongCounter = countTextReads(zeroLongMd);

    initGeminiResponseFolding({ minTextLength: 40, sendMessage });
    await new Promise((resolve) => setTimeout(resolve, 25));

    const initialTextKey = textRoot.getAttribute('data-gp-rf-key');
    assert.match(initialTextKey ?? '', /^conv-reuse::hash:[0-9a-f]+$/);
    assert.equal(idRoot.getAttribute('data-gp-rf-key'), 'conv-reuse::id:resp-stable-1');
    assert.equal(multiRoot.getAttribute('data-gp-rf-key'), 'conv-reuse::id:resp-multi-1');

    assert.ok(textRoot.querySelector('.gp-rf-button'));
    assert.ok(idRoot.querySelector('.gp-rf-button'));
    assert.ok(multiRoot.querySelector('.gp-rf-button'));
    assert.equal(Boolean(zeroShortRoot.querySelector('.gp-rf-button')), false);
    assert.ok(zeroLongRoot.querySelector('.gp-rf-button'));

    // Verify tie-breaking chose winnerCandidate (earlier) by clicking fold and checking collapsed class target.
    (multiRoot.querySelector('.gp-rf-button') as HTMLElement).click();
    assert.equal(winnerCandidate.classList.contains('gp-rf-collapsed'), true);
    assert.equal(tieCandidate.classList.contains('gp-rf-collapsed'), false);

    // Every winning candidate had its text extracted exactly once on the initial scan.
    assert.equal(textCounter.count(), 1, 'Text-key candidate should extract text once per scan');
    assert.equal(idCounter.count(), 1, 'Stable-ID candidate should extract text once per scan');
    assert.equal(winnerCounter.count(), 1, 'Winning multi-candidate node should extract text once per scan');
    assert.equal(zeroShortCounter.count(), 1, 'Unfoldable candidate should extract text once per scan');
    assert.equal(zeroLongCounter.count(), 1, 'Zero-height foldable candidate should extract text once per scan');

    // Streaming characterData update must re-extract fresh text once and update the text hash key in place.
    textCounter.reset();
    idCounter.reset();
    const textNode = textMarkdown.childNodes[0] as unknown as { data: string };
    textNode.data += ' streamed update';
    FakeMutationObserver.flush([{ type: 'characterData', target: textMarkdown.childNodes[0] }]);
    await new Promise((resolve) => setTimeout(resolve, 260));

    const updatedTextKey = textRoot.getAttribute('data-gp-rf-key');
    assert.match(updatedTextKey ?? '', /^conv-reuse::hash:[0-9a-f]+$/);
    assert.notEqual(updatedTextKey, initialTextKey, 'characterData update must refresh text-hash key in place');
    assert.equal(textCounter.count(), 1, 'Streaming incremental scan should extract text once');
    assert.equal(idCounter.count(), 0, 'Untouched response should not be re-extracted during targeted scan');

    // Shrinking text below the zero-height fold threshold on a subsequent scan clears fold UI without stale cache.
    zeroLongCounter.reset();
    const zeroLongText = zeroLongMd.childNodes[0] as unknown as { data: string };
    zeroLongText.data = 'L'.repeat(60);
    FakeMutationObserver.flush([{ type: 'characterData', target: zeroLongMd.childNodes[0] }]);
    await new Promise((resolve) => setTimeout(resolve, 260));
    assert.equal(Boolean(zeroLongRoot.querySelector('.gp-rf-button')), false);
    assert.equal(zeroLongCounter.count(), 1);
  } finally {
    disposeGeminiResponseFolding();
    restoreDomGlobals();
  }
});

test('findNativeMenuActionButton resolves Korean and Japanese Share items without testId and dispatchMenuEscapeSequence bubbles Escape', () => {
  const dom = createDomFixture({ lang: 'ko' });
  try {
    const koMenu = addElement(dom.body, 'div', { role: 'menu' });
    const koShare = addElement(koMenu, 'button', { role: 'menuitem' }, '공유');
    addElement(koMenu, 'button', { role: 'menuitem' }, '이름 변경');
    assert.equal(findNativeMenuActionButton(koMenu as unknown as HTMLElement, 'share'), koShare);

    const jaMenu = addElement(dom.body, 'div', { role: 'menu' });
    const jaShare = addElement(jaMenu, 'div', { role: 'menuitem' }, '共有');
    const injectedFake = addElement(jaMenu, 'button', { role: 'menuitem', 'data-gp-item': 'move-to-project' }, '共有');
    void injectedFake;
    assert.equal(findNativeMenuActionButton(jaMenu as unknown as HTMLElement, 'share'), jaShare);

    const dispatchedTargets: string[] = [];
    koMenu.addEventListener('keydown', (e) => {
      if ((e as unknown as KeyboardEvent).key === 'Escape') dispatchedTargets.push('menu');
    });
    dom.document.addEventListener('keydown', (e) => {
      if ((e as unknown as KeyboardEvent).key === 'Escape' && e.target === dom.document) {
        dispatchedTargets.push('document');
      }
    });
    dispatchMenuEscapeSequence(koMenu as unknown as HTMLElement);
    assert.deepEqual(dispatchedTargets, ['menu', 'document']);
  } finally {
    restoreDomGlobals();
  }
});

test('responseFolding supports [role="main"], uses strict /app/ IDs, and prevents shared ancestor ID collisions', async () => {
  const dom = createDomFixture({
    url: 'https://gemini.google.com/library?cid=should-not-leak',
    lang: 'en'
  });
  let storedFolds: string[] = [];
  const sendMessage = async (msg: BackgroundRequest): Promise<BackgroundResponse> => {
    if (msg.type === 'getResponseFoldingState') {
      return { ok: true, responseFoldingEnabled: true, foldedKeys: [...storedFolds] };
    }
    if (msg.type === 'mergeResponseFolds') {
      storedFolds = mergeFoldDelta(storedFolds, msg.adds, msg.deletes, msg.maxRemembered);
      return { ok: true, foldedKeys: [...storedFolds] };
    }
    return { ok: true, foldedKeys: [...storedFolds] };
  };

  try {
    const main = addElement(dom.body, 'div', { role: 'main', id: 'main-thread-container' });
    const sharedWrapper = addElement(main, 'div', { id: 'shared-turn-wrapper', 'data-id': 'shared-data-id' });

    const respA = addElement(sharedWrapper, 'div', { 'data-message-author-role': 'assistant' });
    const mdA = addElement(respA, 'div', { class: 'markdown' }, 'Alpha response text '.repeat(12));
    mdA.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 420 });
    Object.defineProperty(mdA, 'scrollHeight', { configurable: true, get: () => 420 });
    Object.defineProperty(mdA, 'clientHeight', { configurable: true, get: () => 420 });

    const respB = addElement(sharedWrapper, 'div', { 'data-message-author-role': 'assistant' });
    const mdB = addElement(respB, 'div', { class: 'markdown' }, 'Beta response text '.repeat(12));
    mdB.setBoundingClientRect({ top: 440, left: 0, width: 640, height: 420 });
    Object.defineProperty(mdB, 'scrollHeight', { configurable: true, get: () => 420 });
    Object.defineProperty(mdB, 'clientHeight', { configurable: true, get: () => 420 });

    // Outside [role="main"] must be ignored
    const outside = addElement(dom.body, 'div', { 'data-message-author-role': 'assistant' });
    const mdOutside = addElement(outside, 'div', { class: 'markdown' }, 'Outside main text '.repeat(12));
    mdOutside.setBoundingClientRect({ top: 900, left: 0, width: 640, height: 420 });
    Object.defineProperty(mdOutside, 'scrollHeight', { configurable: true, get: () => 420 });

    initGeminiResponseFolding({ minTextLength: 40, sendMessage });
    await new Promise((resolve) => setTimeout(resolve, 25));

    const keyA = respA.getAttribute('data-gp-rf-key') ?? '';
    const keyB = respB.getAttribute('data-gp-rf-key') ?? '';
    assert.match(keyA, /^gemini-home::hash:[0-9a-f]+$/, 'Non-/app/ ?cid= must not pollute fold key; shared ancestor id must not be used');
    assert.match(keyB, /^gemini-home::hash:[0-9a-f]+$/, 'Shared ancestor id must not be used on sibling response');
    assert.notEqual(keyA, keyB, 'Sibling responses must produce distinct fold keys');
    assert.equal(outside.getAttribute('data-gp-rf-key'), null, 'Responses outside [role="main"] must not be folded');
    assert.ok(respA.querySelector('.gp-rf-button'));
    assert.ok(respB.querySelector('.gp-rf-button'));
  } finally {
    disposeGeminiResponseFolding();
    restoreDomGlobals();
  }
});

test('responseFolding keeps duplicate-ID hash fallback stable during single-root incremental scans', async () => {
  const dom = createDomFixture({
    url: 'https://gemini.google.com/app/conv-dup-inc',
    lang: 'en'
  });
  let storedFolds: string[] = [];
  const sendMessage = async (msg: BackgroundRequest): Promise<BackgroundResponse> => {
    if (msg.type === 'getResponseFoldingState') {
      return { ok: true, responseFoldingEnabled: true, foldedKeys: [...storedFolds] };
    }
    if (msg.type === 'mergeResponseFolds') {
      storedFolds = mergeFoldDelta(storedFolds, msg.adds, msg.deletes, msg.maxRemembered);
      return { ok: true, foldedKeys: [...storedFolds] };
    }
    return { ok: true, foldedKeys: [...storedFolds] };
  };

  try {
    const main = addElement(dom.body, 'main');
    const respA = addElement(main, 'model-response', { 'data-message-id': 'dup-msg-1' });
    const mdA = addElement(respA, 'div', { class: 'markdown' }, 'First duplicated response body '.repeat(10));
    mdA.setBoundingClientRect({ top: 0, left: 0, width: 640, height: 420 });
    Object.defineProperty(mdA, 'scrollHeight', { configurable: true, get: () => 420 });
    Object.defineProperty(mdA, 'clientHeight', { configurable: true, get: () => 420 });

    const respB = addElement(main, 'model-response', { 'data-message-id': 'dup-msg-1' });
    const mdB = addElement(respB, 'div', { class: 'markdown' }, 'Second duplicated response body '.repeat(10));
    mdB.setBoundingClientRect({ top: 440, left: 0, width: 640, height: 420 });
    Object.defineProperty(mdB, 'scrollHeight', { configurable: true, get: () => 420 });
    Object.defineProperty(mdB, 'clientHeight', { configurable: true, get: () => 420 });

    initGeminiResponseFolding({ minTextLength: 40, sendMessage });
    await new Promise((resolve) => setTimeout(resolve, 25));

    const initialKeyA = respA.getAttribute('data-gp-rf-key') ?? '';
    const initialKeyB = respB.getAttribute('data-gp-rf-key') ?? '';
    assert.match(initialKeyA, /^conv-dup-inc::hash:[0-9a-f]+$/);
    assert.match(initialKeyB, /^conv-dup-inc::hash:[0-9a-f]+$/);
    assert.notEqual(initialKeyA, initialKeyB);

    // Fold respA and trigger an incremental single-root mutation inside respA only
    const foldBtn = respA.querySelector('.gp-rf-button');
    assert.ok(foldBtn);
    foldBtn!.click();
    assert.equal(mdA.classList.contains('gp-rf-collapsed'), true);

    const badge = addElement(respA, 'span', { class: 'meta-badge' }, 'Updated');
    FakeMutationObserver.flush([{ type: 'childList', target: respA, addedNodes: [badge] }]);
    await new Promise((resolve) => setTimeout(resolve, 260));

    assert.equal(
      respA.getAttribute('data-gp-rf-key'),
      initialKeyA,
      'Incremental scan of one duplicate-ID response must not flip back to ::id:'
    );
    assert.equal(mdA.classList.contains('gp-rf-collapsed'), true, 'Collapsed response must stay collapsed');
  } finally {
    disposeGeminiResponseFolding();
    restoreDomGlobals();
  }
});

test('theme.ts observes data-color-mode and parses color(srgb r g b) channels accurately', () => {
  const dom = createDomFixture({ lang: 'en' });
  try {
    dom.body.style.setProperty('background-color', 'color(srgb 0.96 0.96 0.95)');
    assert.equal(resolveGeminiTheme(), 'light');

    dom.body.style.setProperty('background-color', 'color(srgb 0.08 0.08 0.09)');
    assert.equal(resolveGeminiTheme(), 'dark');

    dom.body.style.setProperty('background-color', 'color(srgb 95% 95% 95%)');
    assert.equal(resolveGeminiTheme(), 'light');

    const observed: string[] = [];
    const stop = observeGeminiTheme((theme) => observed.push(theme));
    try {
      dom.document.documentElement.setAttribute('data-color-mode', 'dark');
      FakeMutationObserver.flush([
        { type: 'attributes', target: dom.document.documentElement, attributeName: 'data-color-mode' }
      ]);
      assert.deepEqual(observed, ['light', 'dark']);
      const observer = Array.from(FakeMutationObserver.instances)[0];
      assert.ok(observer.observed.every((entry) => entry.options?.attributeFilter?.includes('data-color-mode')));
    } finally {
      stop();
    }
  } finally {
    restoreDomGlobals();
  }
});

test('deletedChatAlert recognizes Italian and Vietnamese missing-chat alerts without matching generic errors', () => {
  const dom = createDomFixture({ lang: 'it' });
  try {
    assert.equal(matchesDeletedChatAlertText('Questa chat non esiste o è stata eliminata.'), true);
    assert.equal(matchesDeletedChatAlertText('Impossibile caricare questa chat.'), true);
    assert.equal(matchesDeletedChatAlertText('Cuộc trò chuyện này không tồn tại hoặc đã bị xóa.'), true);
    assert.equal(matchesDeletedChatAlertText('Không thể tải cuộc trò chuyện này.'), true);
    assert.equal(matchesDeletedChatAlertText('Si è verificato un errore di rete.'), false);
    assert.equal(matchesDeletedChatAlertText('Lỗi kết nối mạng, vui lòng thử lại.'), false);

    const itAlert = addElement(dom.body, 'div', { role: 'alert' }, 'Impossibile caricare la chat.');
    assert.equal(findDeletedChatAlert(dom.document, 'chat-it'), itAlert);
    itAlert.remove();

    addElement(dom.body, 'div', { role: 'alert' }, 'Không thể tải đoạn chat này.');
    assert.ok(findDeletedChatAlert(dom.document, 'chat-vi'));
  } finally {
    restoreDomGlobals();
  }
});

test('normalizeProjectsState strips localized trailing Pinned tokens without corrupting normal titles', () => {
  const cases = [
    { raw: 'Roadmap 고정', expectedTitle: 'Roadmap', expectedPinned: true },
    { raw: 'Roadmap 固定', expectedTitle: 'Roadmap', expectedPinned: true },
    { raw: 'Roadmap Angeheftet', expectedTitle: 'Roadmap', expectedPinned: true },
    { raw: 'Roadmap Épinglé', expectedTitle: 'Roadmap', expectedPinned: true },
    { raw: 'Roadmap Fijado', expectedTitle: 'Roadmap', expectedPinned: true },
    { raw: 'Roadmap Fixado', expectedTitle: 'Roadmap', expectedPinned: true },
    { raw: 'Roadmap Fissato', expectedTitle: 'Roadmap', expectedPinned: true },
    { raw: 'Roadmap Đã ghim…', expectedTitle: 'Roadmap', expectedPinned: true },
    { raw: '标题 - 固定', expectedTitle: '标题', expectedPinned: true },
    { raw: 'Unpinned', expectedTitle: 'Unpinned', expectedPinned: false },
    { raw: 'CSS 固定布局', expectedTitle: 'CSS 固定布局', expectedPinned: false },
    { raw: '表头固定', expectedTitle: '表头固定', expectedPinned: false },
    { raw: 'CSS 定位固定', expectedTitle: 'CSS 定位固定', expectedPinned: false },
    { raw: '가격고정', expectedTitle: '가격고정', expectedPinned: false }
  ];

  const chatIndex = Object.fromEntries(
    cases.map((c, i) => [`chat-${i}`, { conversationId: `chat-${i}`, title: c.raw, projectId: null, updatedAt: 1 }])
  );
  const normalized = normalizeProjectsState({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    projects: [],
    chatIndex
  });
  assert.ok(normalized);
  cases.forEach((c, i) => {
    const entry = normalized.chatIndex[`chat-${i}`];
    assert.equal(entry.title, c.expectedTitle, `title mismatch for "${c.raw}"`);
    assert.equal(entry.isPinned, c.expectedPinned, `isPinned mismatch for "${c.raw}"`);
  });
});
