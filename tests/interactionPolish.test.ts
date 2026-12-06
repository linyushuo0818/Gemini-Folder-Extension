import test from 'node:test';
import assert from 'node:assert/strict';
import { isPointerMovingTowardSubmenu } from '../src/content/ui/submenuIntent';
import { matchNativeMenuAction } from '../src/content/dom/nativeChatActions';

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

  // Localized text fallback
  assert.equal(matchNativeMenuAction({ text: '分享对话' }, 'share'), true);
  assert.equal(matchNativeMenuAction({ text: '重命名' }, 'rename'), true);
  assert.equal(matchNativeMenuAction({ text: '删除' }, 'delete'), true);

  // Never match unrelated, disabled, or extension-injected items
  assert.equal(matchNativeMenuAction({ testId: 'pin-button', iconNames: ['push_pin'], text: ' Pin ' }, 'share'), false);
  assert.equal(matchNativeMenuAction({ testId: 'delete-button', disabled: true, text: 'Delete' }, 'delete'), false);
  assert.equal(matchNativeMenuAction({ isExtensionItem: true, text: 'Delete' }, 'delete'), false);
});
