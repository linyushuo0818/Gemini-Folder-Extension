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
