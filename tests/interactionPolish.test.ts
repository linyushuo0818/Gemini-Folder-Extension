import test from 'node:test';
import assert from 'node:assert/strict';
import { isPointerMovingTowardSubmenu } from '../src/content/ui/submenuIntent';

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
