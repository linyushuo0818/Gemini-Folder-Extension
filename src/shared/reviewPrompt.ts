import { isRecord } from './storage';
import { webext } from './webext';

export const REVIEW_PROMPT_STORAGE_KEY = 'gp_review_prompt_v1';
export const CWS_REVIEW_URL = 'https://chromewebstore.google.com/detail/okjjhdoncledadkchbbbcddpopbbgbic/reviews';
// Microsoft Edge Add-ons CRX ID，用于将 Edge 商店安装用户的评分按钮路由到 Edge Add-ons 评价页。
export const EDGE_ADDONS_EXTENSION_ID = 'dldeonbnhlhdhogliiomgkfpjmagdjmk';
export const FEEDBACK_URL = 'https://github.com/linyushuo0818/Gemini-Folder-Extension/issues/new';

export const MIN_INSTALL_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const REVIEW_PROMPT_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000;
export const MAX_REVIEW_PROMPT_SHOWS = 2;
export const MIN_PROJECTS_FOR_REVIEW = 3;
export const MIN_CORE_ACTIONS_FOR_REVIEW = 5;

export type ReviewPromptOutcome = 'rated' | 'feedback' | null;

export type ReviewPromptAction = 'rated' | 'feedback' | 'dismiss';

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

  const firstSeenAt = isFinitePositiveNumber(raw.firstSeenAt) ? raw.firstSeenAt : now;
  return {
    firstSeenAt: isFinitePositiveNumber(now) ? Math.min(firstSeenAt, now) : firstSeenAt,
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
  if (!Number.isFinite(now) || now <= 0) return false;
  if (state.dismissedPermanently || state.outcome !== null) return false;
  if (state.shownCount >= MAX_REVIEW_PROMPT_SHOWS) return false;
  if (state.lastShownAt !== null && state.lastShownAt <= now && now - state.lastShownAt < REVIEW_PROMPT_COOLDOWN_MS) {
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
    outcome: state.outcome ?? outcome
  };
}

export function applyReviewPromptAction(
  state: ReviewPromptState,
  action: ReviewPromptAction,
  permanent = false,
  now = Date.now()
): ReviewPromptState {
  return action === 'dismiss'
    ? markReviewPromptDismissed(state, permanent, now)
    : markReviewPromptOutcome(state, action, now);
}

export function resolveReviewUrl(
  runtimeId = typeof webext !== 'undefined' ? (webext.runtime?.id ?? '') : '',
  edgeExtensionId = EDGE_ADDONS_EXTENSION_ID
): string {
  const trimmedEdgeId = edgeExtensionId.trim();
  if (trimmedEdgeId && runtimeId === trimmedEdgeId) {
    return `https://microsoftedge.microsoft.com/addons/detail/${encodeURIComponent(trimmedEdgeId)}`;
  }
  return CWS_REVIEW_URL;
}
