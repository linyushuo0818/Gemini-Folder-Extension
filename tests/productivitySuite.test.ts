import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBackgroundService } from '../src/background/service';
import type { StorageAreaLike } from '../src/background/cloudSync';
import { normalizeProjectsState, sanitizeSectionTitle } from '../src/shared/storage';
import { buildPanelMarkup } from '../src/content/ui/projectsPanel';
import { createDefaultSyncStatus } from '../src/shared/sync';
import { extractSlashCommandQuery, filterSlashPrompts } from '../src/content/prompts/slashCommands';
import { filterCommandItems, scoreCommandMatch } from '../src/content/ui/commandPalette';
import { buildConversationMarkdownPackage, buildMarkdownFilename, formatConversationMarkdown, type ConversationSnapshot } from '../src/content/gemini/exportMarkdown';
import { buildBatchMarkdownZipEntries } from '../src/content/gemini/batchExport';
import { buildPrintablePdfDocument, renderMarkdownToPrintHtml } from '../src/content/gemini/exportPdf';
import { buildZipArchive, crc32 } from '../src/content/gemini/zipBuilder';
import { filterOutlineTurns, summarizeTurnLabel } from '../src/content/gemini/conversationOutline';
import { computeComposerStats } from '../src/content/prompts/composerMeter';
import {
  exportPromptsToJson,
  extractPromptVariables,
  fillPromptVariables,
  filterPrompts,
  parseImportedPromptsJson,
  sortPrompts,
  type Prompt
} from '../src/shared/prompts';

function createMemoryStorage(): StorageAreaLike {
  const data: Record<string, unknown> = {};
  return {
    async get(keys) {
      if (keys == null) return { ...data };
      const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys);
      const out: Record<string, unknown> = {};
      for (const key of list) {
        if (key in data) out[key] = structuredClone(data[key]);
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        data[k] = structuredClone(v);
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) delete data[k];
    }
  };
}

test('reorderProjects updates sortIndex in requested order', async () => {
  let tick = 1000;
  const service = createBackgroundService({
    local: createMemoryStorage(),
    now: () => ++tick
  });

  await service.handleMessage({
    type: 'upsertProject',
    editing: false,
    project: { id: 'p1', name: 'Alpha', icon: 'coding', iconStyle: 'duotone', createdAt: 1, updatedAt: 1, sortIndex: 0 }
  });
  await service.handleMessage({
    type: 'upsertProject',
    editing: false,
    project: { id: 'p2', name: 'Beta', icon: 'writing', iconStyle: 'duotone', createdAt: 2, updatedAt: 2, sortIndex: 1 }
  });
  await service.handleMessage({
    type: 'upsertProject',
    editing: false,
    project: { id: 'p3', name: 'Gamma', icon: 'travel', iconStyle: 'duotone', createdAt: 3, updatedAt: 3, sortIndex: 2 }
  });

  const reordered = await service.handleMessage({
    type: 'reorderProjects',
    orderedIds: ['p3', 'p1', 'p2']
  });
  assert.equal(reordered.ok, true);
  assert.ok(reordered.ok && reordered.state);
  const byId = new Map(reordered.state.projects.map((p) => [p.id, p.sortIndex]));
  assert.equal(byId.get('p3'), 0);
  assert.equal(byId.get('p1'), 1);
  assert.equal(byId.get('p2'), 2);
});

test('batchMoveChats moves and unassigns multiple chats atomically', async () => {
  let tick = 2000;
  const service = createBackgroundService({
    local: createMemoryStorage(),
    now: () => ++tick
  });

  await service.handleMessage({
    type: 'upsertProject',
    editing: false,
    project: { id: 'proj_a', name: 'Work', icon: 'briefcase', iconStyle: 'duotone', createdAt: 1, updatedAt: 1, sortIndex: 0 }
  });
  await service.handleMessage({
    type: 'upsertProject',
    editing: false,
    project: { id: 'proj_b', name: 'Personal', icon: 'heart', iconStyle: 'duotone', createdAt: 2, updatedAt: 2, sortIndex: 1 }
  });
  const origin = 'https://gemini.google.com';
  await service.handleMessage({
    type: 'upsertChatRefs',
    chats: [
      { conversationId: 'chat_1', title: 'First', lastUrl: `${origin}/app/chat_1` },
      { conversationId: 'chat_2', title: 'Second', lastUrl: `${origin}/app/chat_2` }
    ]
  });

  const moved = await service.handleMessage({
    type: 'batchMoveChats',
    conversationIds: ['chat_1', 'chat_2'],
    projectId: 'proj_a'
  });
  assert.equal(moved.ok, true);
  assert.ok(moved.ok && moved.state);
  assert.equal(moved.state.chatIndex.chat_1.projectId, 'proj_a');
  assert.equal(moved.state.chatIndex.chat_2.projectId, 'proj_a');

  const removed = await service.handleMessage({
    type: 'batchMoveChats',
    conversationIds: ['chat_1', 'chat_2'],
    projectId: null
  });
  assert.equal(removed.ok, true);
  assert.ok(removed.ok && removed.state);
  assert.equal(removed.state.chatIndex.chat_1.projectId, null);
  assert.equal(removed.state.chatIndex.chat_2.projectId, null);
});

test('pinnedPromptIds are sanitized and persisted on projects', async () => {
  const normalized = normalizeProjectsState({
    schemaVersion: 1,
    projects: [
      {
        id: 'proj_1',
        name: 'Research',
        icon: 'research',
        iconStyle: 'duotone',
        pinnedPromptIds: ['pr_1', 'pr_1', 'bad id!', 'pr_2'],
        createdAt: 100,
        updatedAt: 100,
        sortIndex: 0
      }
    ],
    chatIndex: {},
    uiPrefs: { projectsCollapsed: false, iconMotionEnabled: true }
  });
  assert.ok(normalized);
  assert.deepEqual(normalized.projects[0].pinnedPromptIds, ['pr_1', 'pr_2']);
});

test('slash command query extraction and ranking', () => {
  assert.deepEqual(extractSlashCommandQuery('/rev'), { query: 'rev', startOffset: 0, tokenLength: 4 });
  assert.deepEqual(extractSlashCommandQuery('Please help /code'), { query: 'code', startOffset: 12, tokenLength: 5 });
  assert.equal(extractSlashCommandQuery('https://example.com/path'), null);
  assert.equal(extractSlashCommandQuery('hello world'), null);

  const prompts: Prompt[] = [
    { id: '1', title: 'Summarize Notes', content: 'Summarize {{text}}', createdAt: 1, updatedAt: 1, usageCount: 2, lastUsedAt: 10 },
    { id: '2', title: 'Code Review', content: 'Review this code', createdAt: 2, updatedAt: 2, usageCount: 5, lastUsedAt: 50 },
    { id: '3', title: 'Refactor', content: 'Clean up code smells', createdAt: 3, updatedAt: 3, usageCount: 1, lastUsedAt: 20 }
  ];
  const filtered = filterSlashPrompts(prompts, 'code');
  assert.equal(filtered[0].id, '2');
  assert.equal(filtered[1].id, '3');
});

test('command palette scoring and filtering', () => {
  assert.ok(scoreCommandMatch('export', 'Export conversation') > scoreCommandMatch('export', 'Backup', 'Export JSON'));
  const items = [
    { title: 'New folder', subtitle: 'Create project', keywords: 'add' },
    { title: 'Export conversation to Markdown', subtitle: 'Download .md', keywords: 'save' },
    { title: 'Fold all responses', subtitle: 'Collapse replies', keywords: 'toggle' }
  ];
  const matches = filterCommandItems(items, 'download md');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].title, 'Export conversation to Markdown');
});

test('markdown exporter formats conversation and filename cleanly', () => {
  const filename = buildMarkdownFilename('System Design: API Gateway!', new Date(2026, 11, 17));
  assert.equal(filename, 'system-design-api-gateway-2026-12-17.md');

  const md = formatConversationMarkdown(
    'API Gateway',
    [
      { role: 'user', markdown: 'How do I design rate limiting?', plainText: 'How do I design rate limiting?' },
      { role: 'assistant', markdown: 'Use a **token bucket** algorithm.', plainText: 'Use a token bucket algorithm.' }
    ],
    'https://gemini.google.com/app/abc123',
    new Date('2026-12-17T12:00:00.000Z')
  );
  assert.match(md, /^# API Gateway/);
  assert.match(md, /## You \(1\)/);
  assert.match(md, /## Gemini/);
  assert.match(md, /\*\*token bucket\*\*/);
});

test('conversation outline summarizes and filters turns', () => {
  assert.equal(summarizeTurnLabel('  Short   question  '), 'Short question');
  const long = summarizeTurnLabel('a'.repeat(120), 20);
  assert.equal(long.length, 20);
  assert.ok(long.endsWith('…'));

  const turns = [
    { label: 'Setup Vite config', fullText: 'How do I setup Vite config for Chrome extensions?' },
    { label: 'Write unit tests', fullText: 'Write unit tests with node:test' }
  ];
  assert.equal(filterOutlineTurns(turns, 'chrome').length, 1);
  assert.equal(filterOutlineTurns(turns, 'node:test')[0].label, 'Write unit tests');
});

test('zipBuilder creates valid PKZIP archive with CRC-32 and UTF-8 entries', () => {
  const payload = new TextEncoder().encode('Hello Gemini ZIP!');
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const zip = buildZipArchive([
    { name: 'notes/chat.md', data: payload },
    { name: 'notes/images/image-01.png', data: new Uint8Array([137, 80, 78, 71]) }
  ]);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint32(zip.length - 22, true), 0x06054b50);
  assert.equal(view.getUint16(zip.length - 12, true), 2);
});

test('markdown package bundles images into ZIP entries and batch export builds INDEX.md', () => {
  const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const snapWithImg: ConversationSnapshot = {
    conversationId: 'c_img',
    title: 'Diagram Review',
    url: '',
    exportedAt: new Date(2026, 11, 18),
    turns: [
      { role: 'user', markdown: 'Inspect this:\n\n![Arch](gp-img://1)', plainText: 'Inspect this' },
      { role: 'assistant', markdown: 'Looks great!', plainText: 'Looks great!' }
    ],
    images: [
      {
        token: 'gp-img://1',
        alt: 'Arch',
        src: 'data:image/png;base64,iVBORw0KGgo=',
        relativePath: 'images/image-01.png',
        mimeType: 'image/png',
        bytes: pngBytes,
        dataUrl: 'data:image/png;base64,iVBORw0KGgo='
      }
    ]
  };
  const snapTextOnly: ConversationSnapshot = {
    conversationId: 'c_txt',
    title: 'Quick Note',
    url: '',
    exportedAt: new Date(2026, 11, 18),
    turns: [{ role: 'user', markdown: 'Hi', plainText: 'Hi' }],
    images: []
  };

  const pkg = buildConversationMarkdownPackage(snapWithImg);
  assert.equal(pkg.bundledImages.length, 1);
  assert.match(pkg.markdown, /!\[Arch\]\(images\/image-01\.png\)/);
  assert.equal(pkg.entries.length, 2);

  const batch = buildBatchMarkdownZipEntries([snapWithImg, snapTextOnly], new Date(2026, 11, 18));
  assert.equal(batch.totalImages, 1);
  const names = batch.entries.map((e) => e.name);
  assert.ok(names.includes('INDEX.md'));
  assert.ok(names.some((n) => n.endsWith('images/image-01.png')));
  assert.ok(names.some((n) => n.endsWith('quick-note-2026-12-18.md')));
});

test('PDF exporter renders distinct user/assistant turns, code blocks, images, and batch TOC', () => {
  const htmlBody = renderMarkdownToPrintHtml('```ts\nconst x = 1;\n```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |');
  assert.match(htmlBody, /gp-pdf-code-head/);
  assert.match(htmlBody, /<table>/);

  const snap: ConversationSnapshot = {
    conversationId: 'c1',
    title: 'Design Spec',
    url: '',
    exportedAt: new Date('2026-12-18T00:00:00.000Z'),
    turns: [
      { role: 'user', markdown: 'Prompt ![Photo](gp-img://1)', plainText: 'Prompt' },
      { role: 'assistant', markdown: 'Answer with **bold**', plainText: 'Answer with bold' }
    ],
    images: [
      {
        token: 'gp-img://1',
        alt: 'Photo',
        src: 'data:image/png;base64,AAAA',
        relativePath: 'images/image-01.png',
        dataUrl: 'data:image/png;base64,AAAA'
      }
    ]
  };
  const doc = buildPrintablePdfDocument([snap, { ...snap, conversationId: 'c2', title: 'Second Chat' }]);
  assert.match(doc, /gp-pdf-cover/);
  assert.match(doc, /gp-pdf-turn-user/);
  assert.match(doc, /gp-pdf-turn-assistant/);
  assert.match(doc, /data:image\/png;base64,AAAA/);
});

test('prompt library metadata, variables, sorting, filtering, JSON import/export, and shortcut ranking', async () => {
  assert.deepEqual(extractPromptVariables('Fix {{error}} in {{file}} ({{error}})'), ['error', 'file']);
  assert.equal(fillPromptVariables('Fix {{error}} in {{file}}', { error: 'NPE', file: '' }), 'Fix NPE in {{file}}');

  const sample: Prompt[] = [
    { id: '1', title: 'Bug Hunter', content: 'Fix {{err}}', category: 'Coding', tags: ['debug', 'ts'], shortcut: 'bug', isFavorite: true, createdAt: 10, updatedAt: 10, usageCount: 3, lastUsedAt: 20 },
    { id: '2', title: 'Email Rewrite', content: 'Polish email', category: 'Writing', tags: ['email'], shortcut: 'mail', createdAt: 30, updatedAt: 30, usageCount: 9, lastUsedAt: 50 }
  ];

  assert.equal(filterPrompts(sample, { favoritesOnly: true }).length, 1);
  assert.equal(filterPrompts(sample, { category: 'coding' })[0].id, '1');
  assert.equal(filterPrompts(sample, { tag: 'email' })[0].id, '2');
  assert.equal(filterPrompts(sample, { query: '/bug' })[0].id, '1');
  assert.equal(sortPrompts(sample, 'most-used')[0].id, '2');
  assert.equal(sortPrompts(sample, 'favorites')[0].id, '1');
  assert.equal(filterSlashPrompts(sample, 'bug')[0].id, '1');

  const json = exportPromptsToJson(sample);
  const parsed = parseImportedPromptsJson(json);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].category, 'Coding');
  assert.equal(parsed[0].shortcut, 'bug');

  let tick = 1000;
  const service = createBackgroundService({ local: createMemoryStorage(), now: () => ++tick });
  const saveRes = await service.handleMessage({
    type: 'savePrompt',
    prompt: { title: 'My Prompt', content: 'Hello {{name}}', category: 'Work', tags: ['Ops', 'ops'], shortcut: '/ops', isFavorite: true }
  });
  assert.equal(saveRes.ok, true);
  const importRes = await service.handleMessage({
    type: 'importPrompts',
    prompts: [
      { title: 'My Prompt', content: 'Hello {{name}}' },
      { title: 'Imported One', content: 'Content here', category: 'Research', tags: ['ai'], shortcut: 'res' }
    ]
  });
  assert.equal(importRes.ok, true);
  if (importRes.ok) assert.equal(importRes.importedCount, 1);

  const stats = computeComposerStats('Hello world from Gemini');
  assert.equal(stats.words, 4);
  assert.ok(stats.tokens >= 5);
});

test('custom sectionTitle sanitizes, persists via updateUiPrefs, resets cleanly, and renders in panel markup', async () => {
  assert.equal(sanitizeSectionTitle('  My   Workspaces  '), 'My Workspaces');
  assert.equal(sanitizeSectionTitle('   '), undefined);
  assert.equal(sanitizeSectionTitle('A'.repeat(40))?.length, 32);

  let tick = 500;
  const service = createBackgroundService({ local: createMemoryStorage(), now: () => ++tick });
  const renameRes = await service.handleMessage({ type: 'updateUiPrefs', prefs: { sectionTitle: 'Workspaces' } });
  assert.equal(renameRes.ok, true);
  assert.equal(renameRes.state?.uiPrefs.sectionTitle, 'Workspaces');

  const markup = buildPanelMarkup(
    {
      projects: [],
      chatIndex: new Map(),
      expandedProjectIds: new Set(),
      nativeConversationIds: new Set(),
      nativeChatsReady: true,
      activeConversationId: null,
      ui: { createModalOpen: false, contextMenuOpen: false, pendingMoveConversationId: null },
      uiPrefs: { projectsCollapsed: false, iconMotionEnabled: true, sectionTitle: 'Workspaces' }
    },
    createDefaultSyncStatus()
  );
  assert.match(markup, /<span>Workspaces<\/span>/);
  assert.match(markup, /aria-label="Workspaces options"/);

  const resetRes = await service.handleMessage({ type: 'updateUiPrefs', prefs: { sectionTitle: '' } });
  assert.equal(resetRes.ok, true);
  assert.equal(resetRes.state?.uiPrefs.sectionTitle, undefined);
});
