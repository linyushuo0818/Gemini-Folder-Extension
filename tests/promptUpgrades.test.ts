import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { StorageAreaLike } from '../src/background/cloudSync';
import { createBackgroundService } from '../src/background/service';
import { PromptPicker } from '../src/content/prompts/picker';
import { createPromptStore, type StorageChangedEventLike } from '../src/content/prompts/store';
import { getScopeKeySet } from '../src/shared/accountScope';
import {
  extractPromptVariables,
  fillPromptVariables,
  sortPrompts,
  type Prompt
} from '../src/shared/prompts';
import {
  createEmptyTombstones,
  extractSyncSnapshot,
  mergeSyncData
} from '../src/shared/sync';
import { createEmptyState } from '../src/shared/storage';
import {
  addElement,
  createDomFixture,
  FixtureButtonElement,
  FixtureElement,
  FixtureEvent,
  FixtureInputElement,
  FixtureKeyboardEvent,
  FixtureTextAreaElement,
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
    const changes: Record<string, chrome.storage.StorageChange> = {};
    for (const [k, v] of Object.entries(items)) {
      const oldValue = Object.hasOwn(this.data, k) ? JSON.parse(JSON.stringify(this.data[k])) : undefined;
      this.data[k] = JSON.parse(JSON.stringify(v));
      changes[k] = { oldValue, newValue: JSON.parse(JSON.stringify(v)) };
    }
    for (const cb of this.listeners) cb(changes, 'local');
  }

  async remove(keys: string | string[]): Promise<void> {
    for (const k of Array.isArray(keys) ? keys : [keys]) delete this.data[k];
  }
}

const cleanups: (() => void)[] = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  restoreDomGlobals();
});

test('extractPromptVariables and fillPromptVariables deduplicate placeholders and preserve empty fields', () => {
  const tpl = 'Analyze {{error}} in {{file}} and re-check {{ error }} with {{context}}.';
  assert.deepEqual(extractPromptVariables(tpl), ['error', 'file', 'context']);

  const filled = fillPromptVariables(tpl, {
    error: 'TypeError',
    file: 'picker.ts',
    context: ''
  });
  assert.equal(
    filled,
    'Analyze TypeError in picker.ts and re-check TypeError with {{context}}.'
  );
});

test('PromptStore pin and reorder persist through background service and preserve across cloud sync merge', async () => {
  let clock = 10_000;
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local, now: () => (clock += 10) });
  const scope = await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'prompt-order@example.com' });
  assert.equal(scope.ok, true);
  const scopeKey = scope.scopeKey!;

  const store = createPromptStore({
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged,
    accountContext: {
      status: 'resolved',
      email: 'prompt-order@example.com',
      scopeKey,
      promptsKey: getScopeKeySet(scopeKey).promptsKey
    }
  });
  cleanups.push(() => store.dispose());

  await store.refresh();
  await store.save({ title: 'Alpha', content: 'Alpha body' });
  await store.save({ title: 'Beta', content: 'Beta body' });
  await store.save({ title: 'Gamma', content: 'Gamma body' });

  const byTitle = (t: string) => store.getAll().find((p) => p.title === t)!;
  const alphaId = byTitle('Alpha').id;
  const betaId = byTitle('Beta').id;
  const gammaId = byTitle('Gamma').id;

  // Pin Beta and Alpha, then reorder pinned group to [Alpha, Beta]
  await store.setPinned(betaId, true);
  await store.setPinned(alphaId, true);
  await store.reorder([alphaId, betaId], true);

  const orderedAfterPin = store.getAll();
  assert.equal(orderedAfterPin[0].id, alphaId);
  assert.equal(orderedAfterPin[1].id, betaId);
  assert.equal(orderedAfterPin[0].isPinned, true);
  assert.equal(orderedAfterPin[1].isPinned, true);
  assert.equal(orderedAfterPin[0].sortIndex, 0);
  assert.equal(orderedAfterPin[1].sortIndex, 1);

  // Editing a pinned & sorted prompt preserves isPinned and sortIndex
  await store.save({ id: alphaId, title: 'Alpha Edited', content: 'Updated body' });
  const editedAlpha = store.getAll().find((p) => p.id === alphaId)!;
  assert.equal(editedAlpha.title, 'Alpha Edited');
  assert.equal(editedAlpha.isPinned, true);
  assert.equal(editedAlpha.sortIndex, 0);

  // Reorder unpinned group places Gamma first among unpinned prompts
  const unpinnedIds = store.getAll().filter((p) => !p.isPinned).map((p) => p.id);
  const reorderedUnpinned = [gammaId, ...unpinnedIds.filter((id) => id !== gammaId)];
  await store.reorder(reorderedUnpinned, false);
  const afterUnpinnedReorder = store.getAll().filter((p) => !p.isPinned);
  assert.equal(afterUnpinnedReorder[0].id, gammaId);

  // Verify cloud sync round-trip preserves isPinned and sortIndex
  const stateRes = await service.handleMessage({ type: 'getPrompts', detectedEmail: 'prompt-order@example.com' });
  assert.equal(stateRes.ok, true);
  const snapshot = extractSyncSnapshot(createEmptyState(), stateRes.prompts!, createEmptyTombstones());
  const remoteMerge = mergeSyncData(
    createEmptyState(),
    { prompts: {}, version: 1 },
    createEmptyTombstones(),
    snapshot,
    clock + 100
  );
  const mergedList = sortPrompts(Object.values(remoteMerge.prompts.prompts));
  assert.equal(mergedList[0].id, alphaId);
  assert.equal(mergedList[0].isPinned, true);
  assert.equal(mergedList[0].sortIndex, 0);
  assert.equal(mergedList[1].id, betaId);
  assert.equal(mergedList[1].isPinned, true);
  assert.equal(mergedList[1].sortIndex, 1);
});

test('PromptPicker enters interactive variable fill for {{var}} prompts and PromptEditor hides static hint when no variables exist', async () => {
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local });
  const scope = await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'vars@example.com' });
  const scopeKey = scope.scopeKey!;

  const store = createPromptStore({
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged,
    accountContext: {
      status: 'resolved',
      email: 'vars@example.com',
      scopeKey,
      promptsKey: getScopeKeySet(scopeKey).promptsKey
    }
  });
  cleanups.push(() => store.dispose());
  await store.refresh();
  await store.save({
    title: 'Explain Topic',
    content: 'Explain {{topic}} to a {{audience}} audience.'
  });
  await store.save({
    title: 'Plain Note',
    content: 'Keep this summary concise.'
  });

  const composer = addElement(dom.body, 'textarea', { 'aria-label': 'Message' }) as unknown as FixtureTextAreaElement & {
    selectionStart: number;
    selectionEnd: number;
    setSelectionRange: (s: number, e: number) => void;
    select: () => void;
  };
  composer.style.setProperty('display', 'block');
  composer.setBoundingClientRect({ left: 200, top: 240, width: 520, height: 64 });
  composer.selectionStart = 0;
  composer.selectionEnd = 0;
  composer.setSelectionRange = (s: number, e: number) => {
    composer.selectionStart = s;
    composer.selectionEnd = e;
  };
  composer.select = () => {
    composer.selectionStart = 0;
    composer.selectionEnd = composer.value.length;
  };
  const insertedTexts: string[] = [];
  (dom.document as unknown as { execCommand: (cmd: string, ui: boolean, val?: string) => boolean }).execCommand = (
    cmd: string,
    _ui: boolean,
    val?: string
  ) => {
    if (cmd === 'insertText' && typeof val === 'string') {
      insertedTexts.push(val);
      composer.value += val;
      return true;
    }
    return false;
  };

  const picker = new PromptPicker(store);
  cleanups.push(() => picker.dispose());

  const host = dom.document.getElementById('gp-prompt-picker-root')!;
  const shadow = host.shadowRoot!;
  const pickerCard = shadow.querySelector<FixtureElement>('.picker')!;
  pickerCard.querySelector<FixtureElement>('.header')!.setBoundingClientRect({ left: 0, top: 0, width: 400, height: 42 });

  // Open picker and edit a plain prompt: no awkward static {{variable}} hint shown
  picker.toggle(composer as unknown as HTMLElement, null);
  const plainPrompt = store.getAll().find((p) => p.title === 'Plain Note')!;
  const plainEditBtn = shadow.querySelector<FixtureButtonElement>(`.item[data-id="${plainPrompt.id}"] [data-action="edit"]`)!;
  plainEditBtn.click();
  const varsContainer = shadow.querySelector<FixtureElement>('#content-vars')!;
  assert.equal(varsContainer.hidden, true);
  assert.equal(shadow.querySelector('.form-hint'), null);

  // Typing a {{variable}} dynamically reveals detected variable chips
  const contentArea = shadow.querySelector<FixtureTextAreaElement>('#prompt-content')!;
  contentArea.value = 'Summarize {{doc}} briefly.';
  contentArea.dispatchEvent(new FixtureEvent('input', { bubbles: true }));
  assert.equal(varsContainer.hidden, false);
  assert.equal(varsContainer.querySelectorAll('.content-var-chip').length, 1);

  // Close editor via Escape twice (unsaved draft guard)
  dom.document.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  dom.document.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

  // Click Explain Topic -> opens variable fill view with 2 inputs
  const varPrompt = store.getAll().find((p) => p.title === 'Explain Topic')!;
  const varRow = shadow.querySelector<FixtureElement>(`.item[data-id="${varPrompt.id}"]`)!;
  varRow.click();
  assert.equal(pickerCard.getAttribute('data-gp-var-fill'), 'true');
  const varInputs = shadow.querySelectorAll<FixtureInputElement>('.var-field-input');
  assert.equal(varInputs.length, 2);
  assert.equal(varInputs[0].dataset.gpVarName, 'topic');
  assert.equal(varInputs[1].dataset.gpVarName, 'audience');

  // Escape exits variable fill back to prompt list without closing picker
  dom.document.dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(pickerCard.getAttribute('data-gp-var-fill'), null);
  assert.equal(picker.isVisible(), true);

  // Re-open variable fill, type values, press Enter on last field -> inserts filled text
  shadow.querySelector<FixtureElement>(`.item[data-id="${varPrompt.id}"]`)!.click();
  const reopenedInputs = shadow.querySelectorAll<FixtureInputElement>('.var-field-input');
  reopenedInputs[0].value = 'WebGL2';
  reopenedInputs[1].value = 'beginner';
  reopenedInputs[1].dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

  assert.equal(insertedTexts.at(-1), 'Explain WebGL2 to a beginner audience.');
  assert.equal(picker.isVisible(), false);

  // Re-open and test Insert raw preserves {{placeholders}}
  picker.toggle(composer as unknown as HTMLElement, null);
  shadow.querySelector<FixtureElement>(`.item[data-id="${varPrompt.id}"]`)!.click();
  shadow.querySelector<FixtureButtonElement>('.var-btn-raw')!.click();
  assert.equal(insertedTexts.at(-1), 'Explain {{topic}} to a {{audience}} audience.');
});

test('Prompt reorder/pin never clobbers remote body edits or revives deleted prompts, handles __proto__ and multiline values, and resets drag on account switch', async () => {
  let clock = 20_000;
  const local = new InMemoryStorageArea();
  const service = createBackgroundService({ local, now: () => (clock += 100) });
  const scopeA = await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'a@example.com' });
  const scopeB = await service.handleMessage({ type: 'resolveAccountScope', detectedEmail: 'b@example.com' });
  const scopeAKey = scopeA.scopeKey!;
  const scopeBKey = scopeB.scopeKey!;

  const store = createPromptStore({
    sendMessage: (msg) => service.handleMessage(msg),
    storageChanged: local.onChanged,
    accountContext: {
      status: 'resolved',
      email: 'a@example.com',
      scopeKey: scopeAKey,
      promptsKey: getScopeKeySet(scopeAKey).promptsKey
    }
  });
  cleanups.push(() => store.dispose());
  await store.refresh();

  const initialPrompts = store.getAll();
  const p0 = initialPrompts[0];
  const p1 = initialPrompts[1];
  const p2 = initialPrompts[2];
  const originalP1UpdatedAt = p1.updatedAt;
  const originalP2UpdatedAt = p2.updatedAt;

  // Reorder and pin locally at a later timestamp
  await store.reorder([p1.id, p0.id, p2.id], false);
  await store.setPinned(p0.id, true);

  const afterLocal = (await service.handleMessage({ type: 'getPrompts', detectedEmail: 'a@example.com' })).prompts!;
  // Body updatedAt must stay untouched so remote edits/deletes win cleanly
  assert.equal(afterLocal.prompts[p1.id].updatedAt, originalP1UpdatedAt);
  assert.equal(afterLocal.prompts[p2.id].updatedAt, originalP2UpdatedAt);

  // Remote edited p1 body at an earlier time than local reorder, and deleted p2 earlier than local reorder
  const remoteSnapshot = extractSyncSnapshot(createEmptyState(), afterLocal, createEmptyTombstones());
  const remoteP1 = remoteSnapshot.prompts.find((p) => p.id === p1.id)!;
  remoteP1.content = 'Remote edited body';
  remoteP1.updatedAt = originalP1UpdatedAt + 5;
  remoteSnapshot.prompts = remoteSnapshot.prompts.filter((p) => p.id !== p2.id);
  remoteSnapshot.tombstones.prompts[p2.id] = originalP2UpdatedAt + 5;

  const merged = mergeSyncData(
    createEmptyState(),
    afterLocal,
    createEmptyTombstones(),
    remoteSnapshot,
    clock + 500
  );
  // Remote body edit preserved alongside local sortIndex; deleted p2 stays deleted
  assert.equal(merged.prompts.prompts[p1.id].content, 'Remote edited body');
  assert.equal(merged.prompts.prompts[p1.id].sortIndex, 0);
  assert.equal(merged.prompts.prompts[p2.id], undefined);
  assert.equal(merged.prompts.prompts[p0.id].isPinned, true);

  // Test __proto__ and multiline values + cross-account drag guard in PromptPicker
  const dom = createDomFixture({ lang: 'en', reducedMotion: true });
  const composer = addElement(dom.body, 'textarea', { 'aria-label': 'Message' }) as unknown as FixtureTextAreaElement & {
    selectionStart: number;
    selectionEnd: number;
    setSelectionRange: (s: number, e: number) => void;
    select: () => void;
  };
  composer.style.setProperty('display', 'block');
  composer.setBoundingClientRect({ left: 200, top: 240, width: 520, height: 64 });
  composer.selectionStart = 0;
  composer.selectionEnd = 0;
  composer.setSelectionRange = (s, e) => { composer.selectionStart = s; composer.selectionEnd = e; };
  composer.select = () => { composer.selectionStart = 0; composer.selectionEnd = composer.value.length; };
  const insertedTexts: string[] = [];
  (dom.document as unknown as { execCommand: (cmd: string, ui: boolean, val?: string) => boolean }).execCommand = (
    cmd,
    _ui,
    val
  ) => {
    if (cmd === 'insertText' && typeof val === 'string') {
      insertedTexts.push(val);
      composer.value += val;
      return true;
    }
    return false;
  };

  await store.save({ title: 'Proto & Multi', content: 'Key={{__proto__}}\nCode:\n{{code}}' });
  const picker = new PromptPicker(store);
  cleanups.push(() => picker.dispose());
  const shadow = dom.document.getElementById('gp-prompt-picker-root')!.shadowRoot!;
  shadow.querySelector<FixtureElement>('.header')!.setBoundingClientRect({ left: 0, top: 0, width: 400, height: 42 });

  picker.toggle(composer as unknown as HTMLElement, null);
  const specialPrompt = store.getAll().find((p) => p.title === 'Proto & Multi')!;
  shadow.querySelector<FixtureElement>(`.item[data-id="${specialPrompt.id}"]`)!.click();

  const inputs = shadow.querySelectorAll<FixtureTextAreaElement>('.var-field-input');
  assert.equal(inputs.length, 2);
  inputs[0].value = 'safe-value';
  inputs[1].value = 'line1\nline2';
  inputs[1].dispatchEvent(new FixtureKeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.equal(insertedTexts.at(-1), 'Key=safe-value\nCode:\nline1\nline2');

  // Cross-account drag guard: start drag under A, switch to B, drop must NOT reorder B
  picker.toggle(composer as unknown as HTMLElement, null);
  const firstItemA = shadow.querySelector<FixtureElement>('.item:not(.is-pinned)')!;
  firstItemA.dispatchEvent(new FixtureEvent('dragstart', { bubbles: true }));

  store.setAccountContext({
    status: 'resolved',
    email: 'b@example.com',
    scopeKey: scopeBKey,
    promptsKey: getScopeKeySet(scopeBKey).promptsKey
  });
  await store.refresh();
  const orderBeforeDropB = store.getAll().map((p) => p.id);
  const targetItemB = shadow.querySelectorAll<FixtureElement>('.item')[1];
  targetItemB.setBoundingClientRect({ left: 0, top: 50, width: 300, height: 40 });
  targetItemB.dispatchEvent(new FixtureEvent('dragover', { bubbles: true, cancelable: true }));
  targetItemB.dispatchEvent(new FixtureEvent('drop', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 20));
  const orderAfterDropB = store.getAll().map((p) => p.id);
  assert.deepEqual(orderAfterDropB, orderBeforeDropB);
});
