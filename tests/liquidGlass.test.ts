import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { PromptPicker } from '../src/content/prompts/picker';
import { createPromptStore, type StorageChangedEventLike } from '../src/content/prompts/store';
import {
  clearDomSnapshotScratch,
  DISABLED_ACTION_GLASS_OPTICS,
  drawDom,
  faceOf,
  getGlassEngine,
  isScrollRelevantToBackdrop,
  mountGlassLayer,
  NEUTRAL_CONTROL_GLASS_OPTICS,
  PRIMARY_ACTION_GLASS_OPTICS,
  resetGlassEngineCache,
  SHADOW_GLASS_CSS,
  shouldAgeBackdropSnapshot,
  surfaceColorOf
} from '../src/content/ui/liquidGlass';
import { createBackgroundService } from '../src/background/service';
import type { StorageAreaLike } from '../src/background/cloudSync';
import { getScopeKeySet } from '../src/shared/accountScope';
import {
  addElement,
  createDomFixture,
  FixtureButtonElement,
  FixtureElement,
  FixtureEvent,
  FixtureInputElement,
  FixtureKeyboardEvent,
  restoreDomGlobals
} from './helpers/domFixture';

class InMemoryStorageArea implements StorageAreaLike {
  readonly data: Record<string, unknown> = {};
  readonly listeners = new Set<(changes: Record<string, chrome.storage.StorageChange>, area: string) => void>();
  readonly onChanged: StorageChangedEventLike = {
    addListener: (cb) => { this.listeners.add(cb); },
    removeListener: (cb) => { this.listeners.delete(cb); }
  };

  async get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>> {
    if (keys === undefined || keys === null) return JSON.parse(JSON.stringify(this.data));
    if (typeof keys === 'string') return Object.hasOwn(this.data, keys) ? { [keys]: JSON.parse(JSON.stringify(this.data[keys])) } : {};
    if (Array.isArray(keys)) {
      const out: Record<string, unknown> = {};
      for (const k of keys) if (Object.hasOwn(this.data, k)) out[k] = JSON.parse(JSON.stringify(this.data[k]));
      return out;
    }
    const out: Record<string, unknown> = {};
    for (const [k, def] of Object.entries(keys)) out[k] = Object.hasOwn(this.data, k) ? JSON.parse(JSON.stringify(this.data[k])) : JSON.parse(JSON.stringify(def));
    return out;
  }

  async set(items: Record<string, unknown>): Promise<void> {
    for (const [k, v] of Object.entries(items)) this.data[k] = JSON.parse(JSON.stringify(v));
  }

  async remove(keys: string | string[]): Promise<void> {
    for (const k of Array.isArray(keys) ? keys : [keys]) delete this.data[k];
  }
}

const cleanups: (() => void)[] = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  resetGlassEngineCache();
  restoreDomGlobals();
});

test('surfaceColorOf walks across open Shadow DOM boundaries to resolve the host page backdrop color', () => {
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  const outer = addElement(dom.body, 'div', { id: 'gemini-shell' });
  outer.style.setProperty('background-color', 'rgb(32, 33, 36)');
  const host = addElement(outer, 'div', { id: 'gp-prompt-picker-root' });
  const shadow = host.attachShadow({ mode: 'open' });
  const picker = dom.document.createElement('div');
  picker.className = 'picker';
  shadow.appendChild(picker);
  const searchBox = dom.document.createElement('div');
  searchBox.className = 'search-box';
  picker.appendChild(searchBox);

  assert.equal(surfaceColorOf(searchBox as unknown as Element), 'rgb(32, 33, 36)');
});

test('getGlassEngine returns null cleanly when WebGL2 is unavailable or prefers-reduced-transparency is enabled', () => {
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  assert.equal(getGlassEngine(), null);

  resetGlassEngineCache();
  dom.window.matchMedia('(prefers-reduced-transparency: reduce)').matches = true;
  assert.equal(getGlassEngine(), null);
});

test('drawDom never initiates remote network image fetches for external URLs and cleans scratch buffers', () => {
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  const root = addElement(dom.body, 'div', { id: 'gemini-surface' });
  root.setBoundingClientRect({ left: 0, top: 0, width: 400, height: 240 });
  root.style.setProperty('display', 'block');
  root.style.setProperty('opacity', '1');
  root.style.setProperty('background-color', 'rgb(255, 255, 255)');
  root.style.setProperty('background-image', 'url("https://example.invalid/remote-bg.png")');

  const child = addElement(root, 'div', { class: 'chip' }, 'Gemini');
  child.setBoundingClientRect({ left: 16, top: 16, width: 120, height: 36 });
  child.style.setProperty('display', 'block');
  child.style.setProperty('opacity', '1');
  child.style.setProperty('background-color', 'rgb(232, 240, 254)');
  child.style.setProperty('border-radius', '18px');

  const requestedUrls: string[] = [];
  const origImage = (globalThis as Record<string, unknown>).Image;
  class TrackingImage {
    private _src = '';
    decoding = '';
    crossOrigin = '';
    complete = false;
    naturalWidth = 0;
    naturalHeight = 0;
    get src() {
      return this._src;
    }
    set src(value: string) {
      this._src = value;
      requestedUrls.push(value);
    }
    addEventListener() {}
  }
  (globalThis as Record<string, unknown>).Image = TrackingImage;
  cleanups.push(() => {
    (globalThis as Record<string, unknown>).Image = origImage;
  });

  const fillRectCalls: number[][] = [];
  const roundRectCalls: number[][] = [];
  const noop = () => {};
  const ctx = {
    canvas: { width: 400, height: 240 },
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    direction: 'ltr',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: noop,
    restore: noop,
    beginPath: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    translate: noop,
    scale: noop,
    setLineDash: noop,
    fillText: noop,
    drawImage: noop,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    measureText: () => ({ width: 24, fontBoundingBoxAscent: 10, fontBoundingBoxDescent: 3 }),
    fillRect: (x: number, y: number, w: number, h: number) => fillRectCalls.push([x, y, w, h]),
    roundRect: (x: number, y: number, w: number, h: number) => roundRectCalls.push([x, y, w, h])
  } as unknown as CanvasRenderingContext2D;

  const origCreateRange = dom.document.createRange;
  dom.document.createRange = (() => ({
    selectNodeContents: noop,
    getClientRects: () => []
  })) as unknown as typeof dom.document.createRange;
  cleanups.push(() => {
    dom.document.createRange = origCreateRange;
  });

  drawDom(ctx, root as unknown as Element, {
    origin: { left: 0, top: 0 },
    region: { left: 0, top: 0, right: 400, bottom: 240 }
  });

  assert.equal(requestedUrls.length, 0, 'drawDom must never fetch remote image URLs');
  assert.ok(roundRectCalls.length >= 2, 'drawDom should paint local container and child boxes');
  assert.doesNotThrow(() => clearDomSnapshotScratch());
});

test('faceOf computes distinct light and dark hybrid glass faces with bezel refraction and split', () => {
  const lightFace = faceOf('hybrid', 400, 260, false, true, 0.42, { frost: 5.5, split: 0.24, bezel: 22, pull: 1.05 });
  const darkFace = faceOf('hybrid', 400, 260, true, true, 0.42, { frost: 5.5, split: 0.24, bezel: 22, pull: 1.05 });

  assert.equal(lightFace.dark, false);
  assert.equal(lightFace.bezel, 22);
  assert.equal(lightFace.pull, 1.05);
  assert.equal(lightFace.frost, 5.5);
  assert.equal(lightFace.split, 0.24);
  assert.equal(lightFace.follow, 1);

  assert.equal(darkFace.dark, true);
  assert.equal(darkFace.bezel, 22);
  assert.equal(darkFace.kitLight, 0.6);
  assert.equal(darkFace.hairline, 0);
  assert.ok(SHADOW_GLASS_CSS.includes('[data-glass-host][data-glass-ready]'));
  assert.ok(SHADOW_GLASS_CSS.includes('overflow: visible !important'));
  assert.equal(NEUTRAL_CONTROL_GLASS_OPTICS.caustic, 0);
  assert.equal(PRIMARY_ACTION_GLASS_OPTICS.tintColor, '#3187f8');
  assert.equal(PRIMARY_ACTION_GLASS_OPTICS.dark?.tintColor, '#3b8eff');
  assert.equal(DISABLED_ACTION_GLASS_OPTICS.cursorLight, false);
});

test('PromptPicker preserves CSS fallback, floating search/create controls, shortcuts, and clean teardown when WebGL2 is unavailable', async () => {
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  const scopeRes = await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'glass@example.com' });
  assert.equal(scopeRes.ok, true);
  const scopeKey = scopeRes.scopeKey!;

  const store = createPromptStore({
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged,
    accountContext: {
      status: 'resolved',
      email: 'glass@example.com',
      scopeKey,
      promptsKey: getScopeKeySet(scopeKey).promptsKey
    }
  });
  cleanups.push(() => store.dispose());
  await store.save({ title: 'Optical Refraction', content: 'Explain {{topic}} clearly.' });
  await store.save({ title: 'Code Audit', content: 'Review the diff for regressions.' });
  await store.refresh();
  const totalPrompts = store.getAll().length;
  assert.ok(totalPrompts >= 2);

  const composer = addElement(dom.body, 'div', { contenteditable: 'true', role: 'textbox' });
  composer.setBoundingClientRect({ left: 260, top: 200, width: 520, height: 64 });

  const picker = new PromptPicker(store);
  cleanups.push(() => picker.dispose());

  const host = dom.document.getElementById('gp-prompt-picker-root')!;
  const shadow = host.shadowRoot!;
  const pickerCard = shadow.querySelector<FixtureElement>('.picker')!;
  const searchBox = shadow.querySelector<FixtureElement>('.search-box')!;
  const searchInput = shadow.querySelector<FixtureInputElement>('.search-input')!;
  const createBtn = shadow.querySelector<FixtureButtonElement>('.btn-new')!;

  pickerCard.querySelector<FixtureElement>('.header')!.setBoundingClientRect({ left: 0, top: 0, width: 400, height: 42 });

  // Open picker: without WebGL2 in Node fixture, glass falls back cleanly to neutral CSS without data-glass-ready
  picker.toggle(composer as unknown as HTMLElement, null);
  assert.equal(picker.isVisible(), true);
  assert.equal(pickerCard.hasAttribute('data-glass-ready'), false);
  assert.equal(searchBox.hasAttribute('data-glass-ready'), false);
  assert.equal(createBtn.hasAttribute('data-glass-ready'), false);
  assert.equal(pickerCard.querySelector('[data-glass-canvas]'), null);
  assert.equal(shadow.querySelector('.search-clear'), null);

  // Verify mountGlassLayer returns inactive no-op handle cleanly without WebGL2
  const directHandle = mountGlassLayer(pickerCard as unknown as HTMLElement, { surface: 'hybrid' });
  assert.equal(directHandle.active, false);

  // Always-open search bar filters prompts on input
  searchInput.value = 'optical';
  searchInput.dispatchEvent(new FixtureEvent('input', { bubbles: true }));
  assert.equal(shadow.querySelectorAll('.item').length, 1);

  // First Escape while search query is non-empty clears the query without closing Prompt Library
  dom.document.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(picker.isVisible(), true);
  assert.equal(searchInput.value, '');
  assert.equal(shadow.querySelectorAll('.item').length, totalPrompts);

  // Escape while search query is empty closes picker cleanly
  dom.document.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(picker.isVisible(), false);
});

test('isScrollRelevantToBackdrop skips unrelated external scrollers and shouldAgeBackdropSnapshot respects backdropStatic', () => {
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  const mainChatScroller = addElement(dom.body, 'div', { id: 'gemini-main-scroller' });
  const modalBackdrop = addElement(dom.body, 'div', { class: 'modal' });
  const innerList = addElement(modalBackdrop, 'div', { class: 'list' });
  const glassBtn = addElement(modalBackdrop, 'button', { type: 'button' });

  // 弹窗外部的主页面滚动不会影响局部 modal backdropRoot，应当直接跳过避免回流。
  assert.equal(
    isScrollRelevantToBackdrop(
      mainChatScroller as unknown as Element,
      modalBackdrop as unknown as Element,
      glassBtn as unknown as Element
    ),
    false
  );
  // 弹窗内部列表滚动或包含弹窗的祖先滚动需要触发刷新。
  assert.equal(
    isScrollRelevantToBackdrop(
      innerList as unknown as Element,
      modalBackdrop as unknown as Element,
      glassBtn as unknown as Element
    ),
    true
  );
  assert.equal(
    isScrollRelevantToBackdrop(
      dom.body as unknown as Element,
      modalBackdrop as unknown as Element,
      glassBtn as unknown as Element
    ),
    true
  );

  // 静态局部 backdrop 不应因 120ms 老化而重复执行 DOM 快照；live 仍按 12ms 刷新。
  assert.equal(shouldAgeBackdropSnapshot(500, false, true), false);
  assert.equal(shouldAgeBackdropSnapshot(500, false, false), true);
  assert.equal(shouldAgeBackdropSnapshot(50, false, false), false);
  assert.equal(shouldAgeBackdropSnapshot(20, true, true), true);
});
