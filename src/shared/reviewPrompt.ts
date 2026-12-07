import { isRecord } from './storage';
import { storageLocalGet, storageLocalSet } from './webext';

export const REVIEW_PROMPT_STORAGE_KEY = 'gp_review_prompt_v1';
export const CWS_REVIEW_URL = 'https://chromewebstore.google.com/detail/okjjhdoncledadkchbbbcddpopbbgbic/reviews';
// Edge Add-ons 建草稿拿到扩展 ID 后填入，即可让 Edge 端好评按钮自动跳转 Edge 商店评价页。
export const EDGE_ADDONS_EXTENSION_ID = '';
export const FEEDBACK_URL = 'https://github.com/linyushuo0818/Gemini-Folder-Extension/issues/new';

export const MIN_INSTALL_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const REVIEW_PROMPT_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000;
export const MAX_REVIEW_PROMPT_SHOWS = 2;
export const MIN_PROJECTS_FOR_REVIEW = 3;
export const MIN_CORE_ACTIONS_FOR_REVIEW = 5;

export type ReviewPromptOutcome = 'rated' | 'feedback' | null;

export interface ReviewPromptState {
  firstSeenAt: number;
  coreActionsCount: number;
  shownCount: number;
  lastShownAt: number | null;
  dismissedPermanently: boolean;
  outcome: ReviewPromptOutcome;
}

export interface ReviewPromptSignals {
  projectCount: number;
  assignedChatCount: number;
  promptUsageCount: number;
  earliestProjectCreatedAt: number | null;
}

function isFinitePositiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function createDefaultReviewPromptState(now = Date.now()): ReviewPromptState {
  return {
    firstSeenAt: now,
    coreActionsCount: 0,
    shownCount: 0,
    lastShownAt: null,
    dismissedPermanently: false,
    outcome: null
  };
}

export function normalizeReviewPromptState(raw: unknown, now = Date.now()): ReviewPromptState {
  if (!isRecord(raw)) return createDefaultReviewPromptState(now);
  const outcome: ReviewPromptOutcome =
    raw.outcome === 'rated' || raw.outcome === 'feedback' ? raw.outcome : null;
  const shownCount = isNonNegativeInt(raw.shownCount) ? Math.floor(raw.shownCount) : 0;
  const dismissedPermanently = raw.dismissedPermanently === true || outcome !== null || shownCount >= MAX_REVIEW_PROMPT_SHOWS;

  return {
    firstSeenAt: isFinitePositiveNumber(raw.firstSeenAt) ? raw.firstSeenAt : now,
    coreActionsCount: isNonNegativeInt(raw.coreActionsCount) ? Math.floor(raw.coreActionsCount) : 0,
    shownCount,
    lastShownAt: isFinitePositiveNumber(raw.lastShownAt) ? raw.lastShownAt : null,
    dismissedPermanently,
    outcome
  };
}

export function resolveEffectiveFirstSeenAt(
  state: ReviewPromptState,
  earliestProjectCreatedAt: number | null
): number {
  if (isFinitePositiveNumber(earliestProjectCreatedAt)) {
    return Math.min(state.firstSeenAt, earliestProjectCreatedAt);
  }
  return state.firstSeenAt;
}

export function isReviewPromptEligible(
  state: ReviewPromptState,
  signals: ReviewPromptSignals,
  now = Date.now()
): boolean {
  if (state.dismissedPermanently || state.outcome !== null) return false;
  if (state.shownCount >= MAX_REVIEW_PROMPT_SHOWS) return false;
  if (state.lastShownAt !== null && now - state.lastShownAt < REVIEW_PROMPT_COOLDOWN_MS) {
    return false;
  }

  const effectiveFirstSeenAt = resolveEffectiveFirstSeenAt(state, signals.earliestProjectCreatedAt);
  if (now - effectiveFirstSeenAt < MIN_INSTALL_AGE_MS) return false;

  const inferredCoreActions = Math.max(0, signals.assignedChatCount) + Math.max(0, signals.promptUsageCount);
  const totalCoreActions = Math.max(state.coreActionsCount, inferredCoreActions);
  return signals.projectCount >= MIN_PROJECTS_FOR_REVIEW || totalCoreActions >= MIN_CORE_ACTIONS_FOR_REVIEW;
}

export function markReviewPromptShown(state: ReviewPromptState, now = Date.now()): ReviewPromptState {
  return {
    ...state,
    shownCount: state.shownCount + 1,
    lastShownAt: now
  };
}

export function markReviewPromptDismissed(
  state: ReviewPromptState,
  permanent: boolean,
  now = Date.now()
): ReviewPromptState {
  const shouldStopForever = permanent || state.shownCount >= MAX_REVIEW_PROMPT_SHOWS;
  return {
    ...state,
    lastShownAt: now,
    dismissedPermanently: state.dismissedPermanently || shouldStopForever
  };
}

export function markReviewPromptOutcome(
  state: ReviewPromptState,
  outcome: Exclude<ReviewPromptOutcome, null>,
  now = Date.now()
): ReviewPromptState {
  return {
    ...state,
    lastShownAt: now,
    dismissedPermanently: true,
    outcome
  };
}

export function resolveReviewUrl(
  userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '',
  edgeExtensionId = EDGE_ADDONS_EXTENSION_ID
): string {
  const trimmedEdgeId = edgeExtensionId.trim();
  if (trimmedEdgeId && /\bEdg\//.test(userAgent)) {
    return `https://microsoftedge.microsoft.com/addons/detail/${encodeURIComponent(trimmedEdgeId)}`;
  }
  return CWS_REVIEW_URL;
}

export async function loadReviewPromptState(now = Date.now()): Promise<ReviewPromptState> {
  try {
    const raw = (await storageLocalGet<Record<string, unknown>>(REVIEW_PROMPT_STORAGE_KEY))[REVIEW_PROMPT_STORAGE_KEY];
    if (raw === undefined) {
      const initial = createDefaultReviewPromptState(now);
      await storageLocalSet({ [REVIEW_PROMPT_STORAGE_KEY]: initial });
      return initial;
    }
    return normalizeReviewPromptState(raw, now);
  } catch {
    return createDefaultReviewPromptState(now);
  }
}

export async function saveReviewPromptState(state: ReviewPromptState): Promise<void> {
  try {
    await storageLocalSet({ [REVIEW_PROMPT_STORAGE_KEY]: state });
  } catch {
    // 本地存储不可用时静默忽略，不影响主功能。
  }
}

export async function recordReviewCoreAction(now = Date.now()): Promise<ReviewPromptState> {
  const current = await loadReviewPromptState(now);
  if (current.dismissedPermanently || current.outcome !== null) {
    return current;
  }
  const next: ReviewPromptState = {
    ...current,
    coreActionsCount: current.coreActionsCount + 1
  };
  await saveReviewPromptState(next);
  return next;
}
