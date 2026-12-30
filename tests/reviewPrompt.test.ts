import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyReviewPromptAction,
  createDefaultReviewPromptState,
  CWS_REVIEW_URL,
  isReviewPromptEligible,
  markReviewPromptDismissed,
  markReviewPromptOutcome,
  markReviewPromptShown,
  MIN_INSTALL_AGE_MS,
  normalizeReviewPromptState,
  resolveReviewUrl,
  REVIEW_PROMPT_COOLDOWN_MS,
  REVIEW_PROMPT_STORAGE_KEY
} from '../src/shared/reviewPrompt';

import { createBackgroundService } from '../src/background/service';
import type { StorageAreaLike } from '../src/background/cloudSync';
import { DEFAULT_PROJECT_ICON_STYLE } from '../src/shared/types';

const DAY_MS = 24 * 60 * 60 * 1000;
const BASE_NOW = Date.UTC(2026, 11, 7, 12, 0, 0);

test('review prompt requires 7+ days and sticky usage, with earliest project fallback for upgraded users', () => {
  const freshUser = createDefaultReviewPromptState(BASE_NOW - 3 * DAY_MS);
  assert.equal(
    isReviewPromptEligible(
      freshUser,
      { projectCount: 4, assignedChatCount: 10, promptUsageCount: 5, earliestProjectCreatedAt: null },
      BASE_NOW
    ),
    false
  );

  // 老用户本地没有旧 firstSeenAt，但最早项目创建于 10 天前，应视为老用户。
  assert.equal(
    isReviewPromptEligible(
      freshUser,
      {
        projectCount: 3,
        assignedChatCount: 1,
        promptUsageCount: 0,
        earliestProjectCreatedAt: BASE_NOW - 10 * DAY_MS
      },
      BASE_NOW
    ),
    true
  );

  // 满 7 天但既不足 3 个项目又不足 5 次核心操作，不触发。
  const veteranLightUser = createDefaultReviewPromptState(BASE_NOW - MIN_INSTALL_AGE_MS - DAY_MS);
  assert.equal(
    isReviewPromptEligible(
      veteranLightUser,
      { projectCount: 2, assignedChatCount: 2, promptUsageCount: 2, earliestProjectCreatedAt: null },
      BASE_NOW
    ),
    false
  );

  // 满 7 天且核心操作（归类聊天 + 使用提示词）达到 5 次，即使只有 1 个项目也可触发。
  assert.equal(
    isReviewPromptEligible(
      veteranLightUser,
      { projectCount: 1, assignedChatCount: 3, promptUsageCount: 2, earliestProjectCreatedAt: null },
      BASE_NOW
    ),
    true
  );
});

test('review prompt enforces 14-day cooldown, max 2 shows, and permanent opt-out / outcomes', () => {
  const signals = {
    projectCount: 3,
    assignedChatCount: 6,
    promptUsageCount: 2,
    earliestProjectCreatedAt: null
  };
  let state = createDefaultReviewPromptState(BASE_NOW - 20 * DAY_MS);

  // 第 1 次展示后普通关闭：进入 14 天冷却。
  const firstShownAt = BASE_NOW;
  state = markReviewPromptShown(state, firstShownAt);
  state = markReviewPromptDismissed(state, false, firstShownAt + 1000);
  assert.equal(state.dismissedPermanently, false);
  assert.equal(isReviewPromptEligible(state, signals, firstShownAt + REVIEW_PROMPT_COOLDOWN_MS - 1000), false);
  assert.equal(isReviewPromptEligible(state, signals, firstShownAt + REVIEW_PROMPT_COOLDOWN_MS + 5000), true);

  // 第 2 次展示后普通关闭：达到 2 次上限，永久关闭。
  const secondShownAt = firstShownAt + REVIEW_PROMPT_COOLDOWN_MS + 10_000;
  state = markReviewPromptShown(state, secondShownAt);
  state = markReviewPromptDismissed(state, false, secondShownAt + 1000);
  assert.equal(state.dismissedPermanently, true);
  assert.equal(isReviewPromptEligible(state, signals, secondShownAt + 60 * DAY_MS), false);

  // 点击“不再提示”或“去评分 / 提建议”后立刻永久关闭。
  const rated = markReviewPromptOutcome(createDefaultReviewPromptState(BASE_NOW - 20 * DAY_MS), 'rated', BASE_NOW);
  assert.equal(rated.dismissedPermanently, true);
  assert.equal(isReviewPromptEligible(rated, signals, BASE_NOW + 60 * DAY_MS), false);

  const feedback = markReviewPromptOutcome(createDefaultReviewPromptState(BASE_NOW - 20 * DAY_MS), 'feedback', BASE_NOW);
  assert.equal(feedback.dismissedPermanently, true);
  assert.equal(isReviewPromptEligible(feedback, signals, BASE_NOW + 60 * DAY_MS), false);

  // 畸形本地数据会被安全规范化，不崩溃。
  const normalized = normalizeReviewPromptState({ shownCount: 2, firstSeenAt: 'bad' }, BASE_NOW);
  assert.equal(normalized.dismissedPermanently, true);
  assert.equal(normalized.firstSeenAt, BASE_NOW);
});

test('resolveReviewUrl uses the installed extension ID on the same Edge browser', (t) => {
  t.mock.getter(Object.getPrototypeOf(navigator), 'userAgent', () => 'Mozilla/5.0 Edg/131.0.0.0');
  assert.equal(resolveReviewUrl('okjjhdoncledadkchbbbcddpopbbgbic', 'edge-id'), CWS_REVIEW_URL);
  assert.equal(resolveReviewUrl('edge-id', ' edge-id '), 'https://microsoftedge.microsoft.com/addons/detail/edge-id');
  assert.equal(resolveReviewUrl('unknown', 'edge-id'), CWS_REVIEW_URL);
  assert.equal(resolveReviewUrl('', ' '), CWS_REVIEW_URL);
});

test('review actions preserve the first outcome and permanent dismissal', () => {
  const initial = createDefaultReviewPromptState(BASE_NOW);
  const rated = applyReviewPromptAction(initial, 'rated', false, BASE_NOW);
  const dismissed = applyReviewPromptAction(rated, 'dismiss', false, BASE_NOW + 1);
  assert.deepEqual(dismissed, { ...initial, outcome: 'rated', dismissedPermanently: true, lastShownAt: BASE_NOW + 1 });
  assert.equal(applyReviewPromptAction(dismissed, 'feedback').outcome, 'rated');
  const permanent = applyReviewPromptAction(initial, 'dismiss', true);
  assert.equal(applyReviewPromptAction(permanent, 'dismiss').dismissedPermanently, true);
});

test('eligibility handles clock rollback and invalid current timestamps', () => {
  const state = { ...createDefaultReviewPromptState(BASE_NOW - MIN_INSTALL_AGE_MS), lastShownAt: BASE_NOW + DAY_MS };
  const signals = { projectCount: 3, assignedChatCount: 0, promptUsageCount: 0, earliestProjectCreatedAt: null };
  assert.equal(isReviewPromptEligible(state, signals, BASE_NOW), true);
  for (const now of [NaN, Infinity, 0, -1]) {
    assert.equal(isReviewPromptEligible(state, signals, now), false);
  }
  assert.equal(normalizeReviewPromptState({ firstSeenAt: BASE_NOW + DAY_MS }, BASE_NOW).firstSeenAt, BASE_NOW);
});

function createLocalStorage(data: Record<string, unknown> = {}): StorageAreaLike {
  return {
    get: async () => structuredClone(data),
    set: async items => { Object.assign(data, structuredClone(items)); },
    remove: async keys => {
      for (const key of [keys].flat()) delete data[key];
    }
  };
}

const TEST_ACCOUNT_EMAIL = 'reviewer@example.com';

test('two concurrent claims grant one tab the prompt and persist one show', async () => {
  const state = { ...createDefaultReviewPromptState(BASE_NOW - MIN_INSTALL_AGE_MS), coreActionsCount: 5 };
  const data = { [REVIEW_PROMPT_STORAGE_KEY]: state };
  const service = createBackgroundService({ local: createLocalStorage(data), now: () => BASE_NOW });
  const claim = () => service.handleMessage({ type: 'claimReviewPrompt', detectedEmail: TEST_ACCOUNT_EMAIL });
  assert.deepEqual(await Promise.all([claim(), claim()]), [
    { ok: true, shouldShowReviewPrompt: true },
    { ok: true, shouldShowReviewPrompt: false }
  ]);
  assert.equal(data[REVIEW_PROMPT_STORAGE_KEY].shownCount, 1);
});

test('a failed review storage read rejects the claim without writing', async (t) => {
  const data: Record<string, unknown> = {
    gp_account_scope_salt_v1: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    gp_legacy_migration_v1: { status: 'empty', migratedAt: BASE_NOW }
  };
  const local = createLocalStorage(data);
  const origGet = local.get.bind(local);
  t.mock.method(local, 'get', async (keys?: string | string[] | Record<string, unknown> | null) => {
    if (keys === REVIEW_PROMPT_STORAGE_KEY || (Array.isArray(keys) && keys.includes(REVIEW_PROMPT_STORAGE_KEY))) {
      throw new Error('Unavailable');
    }
    return origGet(keys);
  });
  const write = t.mock.method(local, 'set');
  const service = createBackgroundService({ local });
  assert.deepEqual(await service.handleMessage({ type: 'claimReviewPrompt', detectedEmail: TEST_ACCOUNT_EMAIL }), {
    ok: false, error: 'Review prompt storage unavailable.'
  });
  assert.equal(write.mock.callCount(), 0);
});

test('project creation, chat assignment and prompt usage count toward a review, while pinning does not', async (t) => {
  const data: Record<string, unknown> = {};
  const service = createBackgroundService({ local: createLocalStorage(data), now: () => BASE_NOW });
  t.after(() => service.dispose());
  const count = () => normalizeReviewPromptState(data[REVIEW_PROMPT_STORAGE_KEY], BASE_NOW).coreActionsCount;
  const project = {
    id: 'project', name: 'Project', icon: 'default' as const, iconStyle: DEFAULT_PROJECT_ICON_STYLE,
    sortIndex: 0, createdAt: BASE_NOW, updatedAt: BASE_NOW
  };
  const send = (msg: Parameters<typeof service.handleMessage>[0]) =>
    service.handleMessage({ ...msg, detectedEmail: TEST_ACCOUNT_EMAIL } as Parameters<typeof service.handleMessage>[0]);
  assert.equal((await send({ type: 'upsertProject', project, editing: false })).ok, true);
  assert.equal(count(), 1);
  assert.equal((await send({ type: 'setProjectPinned', projectId: project.id, isPinned: true })).ok, true);
  assert.equal(count(), 1);
  assert.equal((await send({
    type: 'moveChat', projectId: project.id, conversationId: 'chat',
    metadata: { conversationId: 'chat', title: 'Chat', lastUrl: '/app/chat' }
  })).ok, true);
  assert.equal(count(), 2);
  const result = await send({ type: 'getPrompts' });
  assert.ok(result.ok && result.prompts);
  const [id] = Object.keys(result.prompts.prompts);
  assert.equal((await send({ type: 'trackPromptUsage', id })).ok, true);
  assert.equal(count(), 3);
});
