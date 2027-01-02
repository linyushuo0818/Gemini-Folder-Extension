import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createConversationOutline } from '../src/content/ui/conversationOutline';
import {
  disposeGeminiResponseFolding,
  getConversationOutline,
  initGeminiResponseFolding,
  setAllResponsesFolded,
  setResponseFoldingAccountContext
} from '../src/content/gemini/responseFolding';
import { OVERLAY_STYLES_CSS } from '../src/content/ui/panel/overlayStyles';
import {
  addElement,
  createDomFixture,
  FixtureButtonElement,
  restoreDomGlobals
} from './helpers/domFixture';

const cleanups: (() => void)[] = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  restoreDomGlobals();
});

test('chat menu does not apply backdrop-filter directly to .gp-chat-menu so fixed Move to Project submenu stays viewport-positioned', () => {
  const directBackdropRules = OVERLAY_STYLES_CSS.match(/[^{}]*\.gp-chat-menu\b(?!::before)[^{}]*\{[^}]*backdrop-filter\s*:/g);
  assert.equal(directBackdropRules, null, 'Applying backdrop-filter directly to .gp-chat-menu breaks position:fixed .gp-submenu');
  assert.ok(OVERLAY_STYLES_CSS.includes('.gp-chat-menu::before'), 'Frosted glass layer should live on .gp-chat-menu::before');
});

test('ConversationOutline appears for long chats (>= 3 turns) and folds/expands all responses cleanly', async () => {
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  const main = addElement(dom.body, 'main');
  const scrolledTo: HTMLElement[] = [];

  for (let i = 1; i <= 3; i += 1) {
    const query = addElement(main, 'user-query', {}, `Question number ${i} about Gemini architecture`);
    (query as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {
      scrolledTo.push(query as unknown as HTMLElement);
    };
    const resp = addElement(main, 'model-response', { 'data-message-id': `resp-turn-${i}` });
    const markdown = addElement(resp, 'div', { class: 'markdown' }, 'A'.repeat(260));
    markdown.setBoundingClientRect({ left: 0, top: i * 400, width: 600, height: 420 });
    Object.defineProperty(markdown, 'scrollHeight', { value: 640, configurable: true });
    Object.defineProperty(markdown, 'clientHeight', { value: 420, configurable: true });
  }

  initGeminiResponseFolding({
    minTextLength: 100,
    sendMessage: async (msg) => {
      if (msg.type === 'getResponseFoldingState') {
        return { ok: true, responseFoldingEnabled: true, foldedKeys: [] };
      }
      return { ok: true };
    }
  });
  cleanups.push(() => disposeGeminiResponseFolding());
  await new Promise((r) => setTimeout(r, 40));

  const outlineItems = getConversationOutline(dom.document as unknown as Document);
  assert.equal(outlineItems.length, 3);
  assert.match(outlineItems[0].label, /Question number 1/);

  const outline = createConversationOutline({
    doc: dom.document as unknown as Document,
    win: dom.window as unknown as Window,
    isEnabled: () => true
  });
  cleanups.push(() => outline.dispose());
  outline.refresh();

  const host = dom.document.getElementById('gp-conversation-outline-root')!;
  assert.equal(host.style.display, 'block');
  const shadow = host.shadowRoot!;
  assert.equal(shadow.querySelector('#co-count')?.textContent, '3');

  // Fold all & expand all via outline controls
  shadow.querySelector<FixtureButtonElement>('#co-pill')!.click();
  shadow.querySelector<FixtureButtonElement>('#co-fold-all')!.click();
  assert.equal(getConversationOutline(dom.document as unknown as Document).every((item) => item.isFolded), true);

  const expandedCount = setAllResponsesFolded(false);
  assert.equal(expandedCount, 3);
  assert.equal(getConversationOutline(dom.document as unknown as Document).every((item) => !item.isFolded), true);

  // Clicking first outline item scrolls to first user query
  shadow.querySelector<FixtureButtonElement>('.co-item')!.click();
  assert.equal(scrolledTo.length, 1);
});

test('setAllResponsesFolded fails closed when account is unconfirmed and skips non-foldable short turns without shifting outline markers', async () => {
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  const main = addElement(dom.body, 'main');

  // Turn 1: short non-foldable response (text meets minTextLength, but height <= collapsedHeight)
  addElement(main, 'user-query', {}, 'Short turn 1');
  const resp1 = addElement(main, 'model-response', { 'data-message-id': 'resp-short-1' });
  const md1 = addElement(resp1, 'div', { class: 'markdown' }, 'B'.repeat(220));
  md1.setBoundingClientRect({ left: 0, top: 100, width: 600, height: 120 });
  Object.defineProperty(md1, 'scrollHeight', { value: 120, configurable: true });
  Object.defineProperty(md1, 'clientHeight', { value: 120, configurable: true });

  // Turn 2: tall foldable response
  addElement(main, 'user-query', {}, 'Tall turn 2');
  const resp2 = addElement(main, 'model-response', { 'data-message-id': 'resp-tall-2' });
  const md2 = addElement(resp2, 'div', { class: 'markdown' }, 'C'.repeat(300));
  md2.setBoundingClientRect({ left: 0, top: 300, width: 600, height: 420 });
  Object.defineProperty(md2, 'scrollHeight', { value: 680, configurable: true });
  Object.defineProperty(md2, 'clientHeight', { value: 420, configurable: true });

  initGeminiResponseFolding({
    minTextLength: 100,
    accountContext: { status: 'resolving' },
    sendMessage: async (msg) => {
      if (msg.type === 'getResponseFoldingState') {
        return { ok: true, responseFoldingEnabled: true, foldedKeys: [] };
      }
      return { ok: true };
    }
  });
  cleanups.push(() => disposeGeminiResponseFolding());
  await new Promise((r) => setTimeout(r, 40));

  // Unconfirmed account must fail closed on batch fold
  assert.equal(setAllResponsesFolded(true), 0);

  // Confirm account and verify only Turn 2 folds, and outline marks Turn 2 (NOT Turn 1)
  setResponseFoldingAccountContext({
    status: 'resolved',
    email: 'outline@example.com',
    scopeKey: 'scope_outline',
    responseFoldsKey: 'gp_response_folds_v1:scope_outline'
  });
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(setAllResponsesFolded(true), 1);
  const outline = getConversationOutline(dom.document as unknown as Document);
  assert.equal(outline.length, 2);
  assert.equal(outline[0].isFolded, false);
  assert.equal(outline[0].responseKey, null);
  assert.equal(outline[1].isFolded, true);
  assert.match(outline[1].responseKey ?? '', /id:resp-tall-2$/);
});
