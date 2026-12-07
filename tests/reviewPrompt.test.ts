import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultReviewPromptState,
  CWS_REVIEW_URL,
  isReviewPromptEligible,
  markReviewPromptDismissed,
  markReviewPromptOutcome,
  markReviewPromptShown,
  MIN_INSTALL_AGE_MS,
  normalizeReviewPromptState,
  resolveReviewUrl,
  REVIEW_PROMPT_COOLDOWN_MS
} from '../src/shared/reviewPrompt';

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

test('resolveReviewUrl routes Edge installs to Edge Add-ons only when Edge ID is configured', () => {
  const chromeUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
  const edgeUa = `${chromeUa} Edg/131.0.0.0`;

  assert.equal(resolveReviewUrl(chromeUa, 'edge-id-123'), CWS_REVIEW_URL);
  assert.equal(resolveReviewUrl(edgeUa, ''), CWS_REVIEW_URL);
  assert.equal(
    resolveReviewUrl(edgeUa, 'edge-id-123'),
    'https://microsoftedge.microsoft.com/addons/detail/edge-id-123'
  );
});
