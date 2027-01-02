import { t } from '../../shared/i18n';
import { mergeFoldDelta, RESPONSE_FOLDING_ENABLED_KEY, RESPONSE_FOLDS_KEY } from '../../shared/responseFolding';
import { isSafeId } from '../../shared/storage';
import type { BackgroundRequest, BackgroundResponse } from '../../shared/types';
import { getWebext, runtimeSendMessage } from '../../shared/webext';
import { extractAppConversationId } from '../pendingNewChat';
import { shouldAnimateMotion } from '../ui/motion';
import { PILL_RADIUS } from '../ui/radii';
import { observeGeminiTheme } from '../ui/theme';
import { UI_FONT_STACK } from '../ui/typography';
import { renderUiIcon } from '../ui/uiIcons';

const STYLE_ID = 'gp-response-fold-style';
const FEATURE_ENABLED_KEY = RESPONSE_FOLDING_ENABLED_KEY;
const FOLDS_KEY = RESPONSE_FOLDS_KEY;
export { mergeFoldDelta, RESPONSE_FOLDING_ENABLED_KEY };
const PREV_TABINDEX_ATTR = 'data-gp-rf-prev-tabindex';
const TABBABLE_SELECTOR = 'a[href], button, input, textarea, select, summary, [tabindex], [contenteditable="true"]';

const ROOT_CLASS = 'gp-rf-root';
const COLLAPSED_CLASS = 'gp-rf-collapsed';
const BUTTON_CLASS = 'gp-rf-button';
const EXPAND_PILL_CLASS = 'gp-rf-expand-pill';
const BOTTOM_BUTTON_CLASS = 'gp-rf-button-bottom';
const UI_ATTR = 'data-gp-rf-ui';
const ROOT_KEY_ATTR = 'data-gp-rf-key';
const BUTTON_BOUND_ATTR = 'data-gp-rf-bound';

const EXCLUDED_ROOT_SELECTOR =
  '#gemini-projects-host, #gemini-projects-overlay, #gp-overlay-layer, #gp-prompt-picker-root, #gp-quick-search-root, #gp-conversation-outline-root';
const IGNORED_MUTATION_SELECTOR =
  `${EXCLUDED_ROOT_SELECTOR}, [${UI_ATTR}], nav, aside, bard-sidenav, input-area-v2, [data-node-type="input-area"], .input-area, rich-textarea`;
const DEFAULT_MIN_TEXT = 140;
const DEFAULT_COLLAPSED_HEIGHT = 220;
const TALL_RESPONSE_MIN_HEIGHT = 560;
const DEFAULT_MAX_REMEMBERED = 1200;
const DEFAULT_ERROR_THRESHOLD = 3;
const PERSIST_DELAY_MS = 180;
const SCAN_THROTTLE_MS = 220;

const RESPONSE_ROOT_TARGETS = [
  'model-response',
  '[data-message-author-role="assistant"]',
  '[data-message-author-role="model"]',
  '[data-test-id*="model-response"]',
  '[data-testid*="model-response"]',
  '[class*="model-response"]',
  '[class*="assistant-response"]'
];

const RESPONSE_ROOT_SELECTOR = ['main', '[role="main"]']
  .flatMap((container) => RESPONSE_ROOT_TARGETS.map((target) => `${container} ${target}`))
  .join(', ');

const RESPONSE_CONTENT_SELECTORS = [
  '.markdown',
  '[class*="markdown"]',
  '[data-test-id*="content"]',
  '[data-testid*="content"]',
  '[class*="response-content"]',
  '[class*="message-content"]',
  'article'
];

const USER_ROOT_SELECTORS = [
  'user-query',
  '[data-message-author-role="user"]',
  '[class*="user-query"]',
  '[class*="user-message"]'
];

export type ResponseFoldingAccountContext =
  | { status: 'resolving' }
  | { status: 'unavailable' }
  | { status: 'resolved'; email: string; scopeKey: string; responseFoldsKey: string };

interface ResponseFoldingOptions {
  minTextLength?: number;
  collapsedHeight?: number;
  maxRemembered?: number;
  errorThreshold?: number;
  sendMessage?: (message: BackgroundRequest) => Promise<BackgroundResponse>;
  accountContext?: ResponseFoldingAccountContext;
}

interface ResponseCandidate {
  root: HTMLElement;
  content: HTMLElement;
  text: string;
  key: string;
}

interface ContentMatch {
  node: HTMLElement;
  text: string;
}

interface RuntimeState {
  minTextLength: number;
  collapsedHeight: number;
  maxRemembered: number;
  errorThreshold: number;
  sendMessage: (message: BackgroundRequest) => Promise<BackgroundResponse>;
  accountManaged: boolean;
  accountContext: ResponseFoldingAccountContext;
  scopeGeneration: number;
  pendingDeltaScopeKey: string | null;
  foldState: Set<string>;
  pendingAdds: Set<string>;
  pendingDeletes: Set<string>;
  inFlightAdds: Set<string>;
  inFlightDeletes: Set<string>;
  opSeq: number;
  keyOpSeq: Map<string, number>;
  persistTails: Map<string, Promise<void>>;
  pendingRoots: Set<HTMLElement> | null;
  observedRoots: Set<HTMLElement>;
  idKeyByRoot: Map<HTMLElement, string>;
  contentByRoot: WeakMap<HTMLElement, HTMLElement>;
  observer: MutationObserver | null;
  stopThemeObserver: (() => void) | null;
  storageChangeListener: ((changes: Record<string, chrome.storage.StorageChange>, area: string) => void) | null;
  featureToggleListener: ((changes: Record<string, chrome.storage.StorageChange>, area: string) => void) | null;
  scanTimerId: number | null;
  persistTimerId: number | null;
  initialized: boolean;
  active: boolean;
  desiredEnabled: boolean | null;
  featureToggleSeq: number;
  tripped: boolean;
  consecutiveErrors: number;
}

const runtime: RuntimeState = {
  minTextLength: DEFAULT_MIN_TEXT,
  collapsedHeight: DEFAULT_COLLAPSED_HEIGHT,
  maxRemembered: DEFAULT_MAX_REMEMBERED,
  errorThreshold: DEFAULT_ERROR_THRESHOLD,
  sendMessage: (message) => runtimeSendMessage<BackgroundResponse>(message),
  accountManaged: false,
  accountContext: { status: 'resolving' },
  scopeGeneration: 0,
  pendingDeltaScopeKey: null,
  foldState: new Set<string>(),
  pendingAdds: new Set<string>(),
  pendingDeletes: new Set<string>(),
  inFlightAdds: new Set<string>(),
  inFlightDeletes: new Set<string>(),
  opSeq: 0,
  keyOpSeq: new Map<string, number>(),
  persistTails: new Map<string, Promise<void>>(),
  pendingRoots: null,
  observedRoots: new Set<HTMLElement>(),
  idKeyByRoot: new Map<HTMLElement, string>(),
  contentByRoot: new WeakMap<HTMLElement, HTMLElement>(),
  observer: null,
  stopThemeObserver: null,
  storageChangeListener: null,
  featureToggleListener: null,
  scanTimerId: null,
  persistTimerId: null,
  initialized: false,
  active: false,
  desiredEnabled: null,
  featureToggleSeq: 0,
  tripped: false,
  consecutiveErrors: 0
};

// 保留纯函数导出以便测试与复用，具体实现位于 shared/responseFolding.ts。

export const RESPONSE_FOLDING_UPDATED_EVENT = 'gp-response-folding-updated';

export interface ConversationOutlineItem {
  index: number;
  label: string;
  element: HTMLElement;
  responseKey: string | null;
  isFolded: boolean;
}

function notifyResponseFoldingUpdated(): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    window.dispatchEvent(new CustomEvent(RESPONSE_FOLDING_UPDATED_EVENT));
  } catch {
    window.dispatchEvent(new Event(RESPONSE_FOLDING_UPDATED_EVENT));
  }
}

export function getObservedResponseCount(): number {
  let count = 0;
  for (const root of runtime.observedRoots) {
    if (root.isConnected && root.classList.contains(ROOT_CLASS)) count += 1;
  }
  return count;
}

export function setAllResponsesFolded(collapsed: boolean): number {
  if (!runtime.active || runtime.tripped) return 0;
  if (runtime.accountManaged && runtime.accountContext.status !== 'resolved') return 0;
  let changed = 0;
  const newlyCollapsed: HTMLElement[] = [];

  for (const root of Array.from(runtime.observedRoots)) {
    if (!root.isConnected || !root.classList.contains(ROOT_CLASS)) continue;
    const key = root.getAttribute(ROOT_KEY_ATTR);
    const content = runtime.contentByRoot.get(root);
    if (!key || !content) continue;

    const currentlyCollapsed = content.classList.contains(COLLAPSED_CLASS);
    if (currentlyCollapsed === collapsed) continue;

    runtime.keyOpSeq.set(key, ++runtime.opSeq);
    if (collapsed) {
      rememberFoldedKey(key);
      runtime.pendingDeletes.delete(key);
      runtime.pendingAdds.add(key);
      newlyCollapsed.push(content);
    } else {
      runtime.foldState.delete(key);
      runtime.pendingAdds.delete(key);
      runtime.pendingDeletes.add(key);
    }

    const isTall = !collapsed && content.scrollHeight > TALL_RESPONSE_MIN_HEIGHT;
    const controls = ensureFoldControls(root);
    applyCollapsedState(content, controls, collapsed, isTall);
    changed += 1;
  }

  if (newlyCollapsed.length > 0) {
    syncClippedTabStops(newlyCollapsed);
  }
  if (changed > 0) {
    schedulePersist();
    notifyResponseFoldingUpdated();
  }
  return changed;
}

function isNodeAfter(reference: Node, target: Node): boolean {
  if (typeof reference.compareDocumentPosition === 'function') {
    return (reference.compareDocumentPosition(target) & 4) !== 0; // DOCUMENT_POSITION_FOLLOWING
  }
  return false;
}

function isNodeBefore(reference: Node, target: Node): boolean {
  if (typeof reference.compareDocumentPosition === 'function') {
    return (reference.compareDocumentPosition(target) & 2) !== 0; // DOCUMENT_POSITION_PRECEDING
  }
  return false;
}

export function getConversationOutline(doc: Document = document): ConversationOutlineItem[] {
  const main = doc.querySelector<HTMLElement>('main, [role="main"]');
  if (!main) return [];
  const userSelector = USER_ROOT_SELECTORS.join(', ');
  const rawQueries = Array.from(main.querySelectorAll<HTMLElement>(userSelector)).filter(
    (node) => node.isConnected && !isExcluded(node)
  );
  // 去掉嵌套命中的子节点，仅保留每轮提问最外层容器。
  const topQueries = rawQueries.filter(
    (node) => !rawQueries.some((other) => other !== node && other.contains(node))
  );

  // 仅收集当前对话内真正可折叠的回复节点，并按 DOM 区间（位于本轮提问之后且下一轮提问之前）精准关联。
  const foldableRoots = Array.from(runtime.observedRoots).filter(
    (root) => root.isConnected && root.classList.contains(ROOT_CLASS) && main.contains(root)
  );
  const canCompareDomOrder =
    topQueries.length > 0 && typeof topQueries[0].compareDocumentPosition === 'function';

  const items: ConversationOutlineItem[] = [];
  topQueries.forEach((queryEl, idx) => {
    const clean = normalizeText(queryEl.textContent || '');
    if (!clean) return;
    const label = clean.length > 72 ? `${clean.slice(0, 72).trimEnd()}…` : clean;
    const nextQueryEl = topQueries[idx + 1] ?? null;
    let matchedRoot: HTMLElement | null = null;
    if (canCompareDomOrder) {
      matchedRoot =
        foldableRoots.find(
          (root) =>
            isNodeAfter(queryEl, root) &&
            (!nextQueryEl || isNodeBefore(nextQueryEl, root))
        ) ?? null;
    } else {
      // 极简测试 DOM 若无 compareDocumentPosition，回退至同父级顺序区间匹配。
      const allChildren = Array.from(main.querySelectorAll<HTMLElement>('*'));
      const qPos = allChildren.indexOf(queryEl);
      const nextQPos = nextQueryEl ? allChildren.indexOf(nextQueryEl) : Number.POSITIVE_INFINITY;
      matchedRoot =
        foldableRoots.find((root) => {
          const rPos = allChildren.indexOf(root);
          return rPos > qPos && rPos < nextQPos;
        }) ?? null;
    }
    const responseKey = matchedRoot?.getAttribute(ROOT_KEY_ATTR) ?? null;
    const content = matchedRoot ? runtime.contentByRoot.get(matchedRoot) : null;
    const isFolded = Boolean(content?.classList.contains(COLLAPSED_CLASS));
    items.push({
      index: items.length + 1,
      label,
      element: queryEl,
      responseKey,
      isFolded
    });
  });
  return items;
}

export function isResponseFoldingEnabled(
  sendMessage: (message: BackgroundRequest) => Promise<BackgroundResponse> = runtime.sendMessage
): Promise<boolean> {
  return readFeatureEnabled(sendMessage);
}

export async function setResponseFoldingEnabled(
  enabled: boolean,
  sendMessage: (message: BackgroundRequest) => Promise<BackgroundResponse> = runtime.sendMessage
): Promise<void> {
  runtime.desiredEnabled = enabled;
  const response = await sendMessage({
    type: 'setResponseFoldingEnabled',
    enabled
  });
  if (!response?.ok) {
    throw new Error(response?.error || 'Could not update response folding preference.');
  }
  if (runtime.initialized) {
    await guardedAsync('setEnabled', () => applyFeatureEnabledState(enabled));
  }
}

export function initGeminiResponseFolding(options: ResponseFoldingOptions = {}): () => void {
  if (runtime.initialized || runtime.tripped) {
    return disposeGeminiResponseFolding;
  }
  runtime.initialized = true;

  runtime.minTextLength = typeof options.minTextLength === 'number' ? options.minTextLength : DEFAULT_MIN_TEXT;
  runtime.collapsedHeight = typeof options.collapsedHeight === 'number' ? options.collapsedHeight : DEFAULT_COLLAPSED_HEIGHT;
  runtime.maxRemembered = typeof options.maxRemembered === 'number' ? options.maxRemembered : DEFAULT_MAX_REMEMBERED;
  runtime.errorThreshold = typeof options.errorThreshold === 'number' ? options.errorThreshold : DEFAULT_ERROR_THRESHOLD;
  runtime.sendMessage = options.sendMessage ?? ((message) => runtimeSendMessage<BackgroundResponse>(message));
  runtime.accountManaged = options.accountContext !== undefined;
  runtime.accountContext = options.accountContext ?? { status: 'resolving' };
  runtime.scopeGeneration += 1;
  runtime.pendingDeltaScopeKey =
    runtime.accountContext.status === 'resolved' ? runtime.accountContext.scopeKey : null;

  ensureFeatureToggleListener();

  const bootSeq = ++runtime.featureToggleSeq;
  void guardedAsync('bootstrap', async () => {
    const enabled = await readFeatureEnabled(runtime.sendMessage);
    if (bootSeq !== runtime.featureToggleSeq || !runtime.initialized || runtime.tripped) return;
    const target = runtime.desiredEnabled ?? enabled;
    runtime.desiredEnabled = target;
    await applyFeatureEnabledState(target);
  });

  return disposeGeminiResponseFolding;
}

export function setResponseFoldingAccountContext(next: ResponseFoldingAccountContext): void {
  if (!runtime.initialized || runtime.tripped) {
    runtime.accountManaged = true;
    runtime.accountContext = next;
    return;
  }
  const prev = runtime.accountContext;
  const same =
    prev.status === next.status &&
    (prev.status !== 'resolved' ||
      (next.status === 'resolved' &&
        prev.email === next.email &&
        prev.scopeKey === next.scopeKey &&
        prev.responseFoldsKey === next.responseFoldsKey));
  if (same) return;

  // 若切离已确认作用域且有尚未落盘的折叠增量，先按原作用域冲刷到后台，避免切换时静默丢失。
  if (prev.status === 'resolved') {
    const switchingAway = next.status !== 'resolved' || next.scopeKey !== prev.scopeKey;
    if (switchingAway) {
      flushPendingPersist();
    }
  }

  runtime.accountManaged = true;
  runtime.accountContext = next;
  const nextScopeGen = ++runtime.scopeGeneration;

  if (next.status !== 'resolved') {
    // 若用户已在确认前产生待写增量（pendingDeltaScopeKey === null），保留它们等待首次确认；
    // 若切离上一已确认作用域，则重置当前内存折叠视图，避免展示旧账号折叠状态。
    if (prev.status === 'resolved') {
      runtime.foldState.clear();
      runtime.pendingAdds.clear();
      runtime.pendingDeletes.clear();
      runtime.inFlightAdds.clear();
      runtime.inFlightDeletes.clear();
      runtime.keyOpSeq.clear();
      runtime.pendingDeltaScopeKey = null;
      if (runtime.active) scheduleScan(0);
    }
    return;
  }

  // 从未确认态首次确认：保留此前缓冲的待写入增量并立即与后台合并落盘，不丢失任何用户操作。
  const hasBufferedPreConfirmDeltas =
    prev.status !== 'resolved' &&
    runtime.pendingDeltaScopeKey === null &&
    (runtime.pendingAdds.size > 0 || runtime.pendingDeletes.size > 0);

  if (hasBufferedPreConfirmDeltas) {
    runtime.pendingDeltaScopeKey = next.scopeKey;
  } else {
    runtime.pendingAdds.clear();
    runtime.pendingDeletes.clear();
    runtime.inFlightAdds.clear();
    runtime.inFlightDeletes.clear();
    runtime.keyOpSeq.clear();
    runtime.pendingDeltaScopeKey = next.scopeKey;
    runtime.foldState.clear();
  }

  const targetScopeKey = next.scopeKey;
  if (runtime.active) {
    void guardedAsync('accountSwitchLoad', async () => {
      // 仅等待目标作用域自身的落盘队列，避免旧作用域挂起的 persist 阻塞新账号加载。
      await getPersistTailForScope(targetScopeKey);
      if (nextScopeGen !== runtime.scopeGeneration || !runtime.active || runtime.tripped) return;
      await loadFoldState(nextScopeGen);
      if (nextScopeGen !== runtime.scopeGeneration || !runtime.active || runtime.tripped) return;
      if (runtime.pendingAdds.size > 0 || runtime.pendingDeletes.size > 0) {
        flushPendingPersist();
      }
      scheduleScan(0);
    });
  }
}

export function disposeGeminiResponseFolding(): void {
  runtime.featureToggleSeq += 1;
  runtime.scopeGeneration += 1;
  runtime.active = false;
  flushPendingPersist();
  stopRuntime();
  const storageOnChanged = getWebext()?.storage?.onChanged;
  if (runtime.featureToggleListener && storageOnChanged?.removeListener) {
    storageOnChanged.removeListener(runtime.featureToggleListener);
    runtime.featureToggleListener = null;
  }
  removeInjectedUi();
  removeStyle();
  delete document.documentElement.dataset.gpRfTheme;
  runtime.foldState.clear();
  runtime.pendingAdds.clear();
  runtime.pendingDeletes.clear();
  runtime.inFlightAdds.clear();
  runtime.inFlightDeletes.clear();
  runtime.opSeq = 0;
  runtime.keyOpSeq.clear();
  runtime.persistTails.clear();
  runtime.idKeyByRoot.clear();
  runtime.initialized = false;
  runtime.accountManaged = false;
  runtime.accountContext = { status: 'resolving' };
  runtime.pendingDeltaScopeKey = null;
  runtime.desiredEnabled = null;
  runtime.tripped = false;
  runtime.consecutiveErrors = 0;
  runtime.sendMessage = (message) => runtimeSendMessage<BackgroundResponse>(message);
}

function ensureFeatureToggleListener(): void {
  const storageOnChanged = getWebext()?.storage?.onChanged;
  if (runtime.featureToggleListener || !storageOnChanged?.addListener) {
    return;
  }
  runtime.featureToggleListener = (changes, area) => {
    if (area !== 'local' || !changes[FEATURE_ENABLED_KEY]) return;
    const nextEnabled = changes[FEATURE_ENABLED_KEY].newValue !== false;
    runtime.desiredEnabled = nextEnabled;
    void guardedAsync('featureToggle', () => applyFeatureEnabledState(nextEnabled));
  };
  storageOnChanged.addListener(runtime.featureToggleListener);
}

async function applyFeatureEnabledState(enabled: boolean): Promise<void> {
  if (runtime.tripped) {
    return;
  }
  if (!enabled) {
    runtime.featureToggleSeq += 1;
    runtime.active = false;
    // 普通关闭时先冲刷尚未落盘的折叠变更，避免 180ms 防抖窗口内的操作丢失。
    flushPendingPersist();
    stopRuntime();
    removeInjectedUi();
    removeStyle();
    return;
  }
  if (runtime.active) {
    return;
  }
  const seq = ++runtime.featureToggleSeq;
  const scopeGen = runtime.scopeGeneration;
  runtime.active = true;
  ensureStyles();
  await getPersistTailForScope(getCurrentPersistScopeKey());
  await loadFoldState(scopeGen);
  if (seq !== runtime.featureToggleSeq || !runtime.active || runtime.desiredEnabled === false || runtime.tripped) {
    return;
  }
  startObservers();
  scheduleScan(0);
}

async function readFeatureEnabled(
  sendMessage: (message: BackgroundRequest) => Promise<BackgroundResponse> = runtime.sendMessage
): Promise<boolean> {
  try {
    const detectedEmail =
      runtime.accountManaged && runtime.accountContext.status === 'resolved'
        ? runtime.accountContext.email
        : undefined;
    const response = await sendMessage({
      type: 'getResponseFoldingState',
      ...(detectedEmail ? { detectedEmail } : {})
    });
    return response?.ok ? response.responseFoldingEnabled !== false : true;
  } catch {
    return true;
  }
}

function startObservers(): void {
  if (runtime.observer) {
    return;
  }

  runtime.stopThemeObserver = observeGeminiTheme((theme) => {
    document.documentElement.dataset.gpRfTheme = theme;
  });

  const hasMainBoundary = (nodes: NodeList): boolean => {
    for (const node of Array.from(nodes)) {
      if (node instanceof Element && (node.matches('main, [role="main"]') || node.querySelector('main, [role="main"]'))) {
        return true;
      }
    }
    return false;
  };

  runtime.observer = new MutationObserver((mutations) => {
    if (!runtime.pendingRoots) return;
    const isUiNode = (node: Node) => node instanceof HTMLElement && node.hasAttribute(UI_ATTR);
    for (const mutation of mutations) {
      const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
      if (!target || target.closest(IGNORED_MUTATION_SELECTOR)) continue;
      if (mutation.type === 'childList' &&
          Array.from(mutation.addedNodes).every(isUiNode) &&
          Array.from(mutation.removedNodes).every(isUiNode)) continue;

      // 同一批事件中，结构变化触发的完整扫描优先于单条回复更新。
      let root = target.closest<HTMLElement>(RESPONSE_ROOT_SELECTOR);
      while (root) {
        const parent = root.parentElement?.closest<HTMLElement>(RESPONSE_ROOT_SELECTOR);
        if (!parent) break;
        root = parent;
      }
      if (!root) {
        if (mutation.type !== 'childList') continue;
        // 仅在 main 内部结构变动或 main 本身挂载/移除时降级全量扫描，避免无关区域变更拖慢长对话。
        if (
          !target.closest('main, [role="main"]') &&
          !hasMainBoundary(mutation.addedNodes) &&
          !hasMainBoundary(mutation.removedNodes)
        ) {
          continue;
        }
        scheduleScan();
        return;
      }
      runtime.pendingRoots.add(root);
    }
    if (runtime.pendingRoots.size) scheduleScan(SCAN_THROTTLE_MS, runtime.pendingRoots);
  });
  runtime.observer.observe(document.body, {
    childList: true, subtree: true, characterData: true, attributeFilter: ['style', 'hidden']
  });

  window.addEventListener('resize', onPassiveSignal, { passive: true });
  window.addEventListener('popstate', onPassiveSignal);
  window.addEventListener('hashchange', onPassiveSignal);
  const nav = (window as Window & { navigation?: EventTarget }).navigation;
  nav?.addEventListener?.('currententrychange', onPassiveSignal);

  const storageOnChanged = getWebext()?.storage?.onChanged;
  if (!runtime.storageChangeListener && storageOnChanged?.addListener) {
    runtime.storageChangeListener = (changes, area) => {
      if (area !== 'local') return;
      if (runtime.accountManaged && runtime.accountContext.status !== 'resolved') return;
      const targetKey = runtime.accountManaged && runtime.accountContext.status === 'resolved'
        ? runtime.accountContext.responseFoldsKey
        : FOLDS_KEY;
      if (!changes[targetKey]) return;
      const raw = changes[targetKey].newValue;
      const nextKeys = raw && typeof raw === 'object' ? Object.keys(raw as Record<string, unknown>).filter(Boolean) : [];
      const afterInFlight = mergeFoldDelta(nextKeys, runtime.inFlightAdds, runtime.inFlightDeletes, runtime.maxRemembered);
      runtime.foldState = new Set(
        mergeFoldDelta(afterInFlight, runtime.pendingAdds, runtime.pendingDeletes, runtime.maxRemembered)
      );
      scheduleScan(0);
    };
    storageOnChanged.addListener(runtime.storageChangeListener);
  }
}

function onPassiveSignal(): void {
  scheduleScan();
}

function scheduleScan(delay = SCAN_THROTTLE_MS, roots: Set<HTMLElement> | null = null): void {
  if (runtime.tripped) {
    return;
  }
  runtime.pendingRoots = roots;
  if (runtime.scanTimerId !== null) {
    if (delay > 0) return;
    window.clearTimeout(runtime.scanTimerId);
  }

  runtime.scanTimerId = window.setTimeout(() => {
    runtime.scanTimerId = null;
    void guardedAsync('scan', async () => {
      renderResponseFolding();
      runtime.consecutiveErrors = 0;
    });
  }, delay);
}

function renderResponseFolding(): void {
  const roots = runtime.pendingRoots;
  runtime.pendingRoots = new Set();
  const candidates = collectCandidates(roots);
  const collapsedContents: HTMLElement[] = [];
  const seenRoots = new Set<HTMLElement>();

  // 读写分批：先统一测量所有候选节点的折叠条件，再批量写 DOM，避免交替读写触发布局抖动。
  const measured = candidates.map((candidate) => ({
    candidate,
    foldable: isFoldable(candidate.content, candidate.text.length),
    isTall: candidate.content.scrollHeight > TALL_RESPONSE_MIN_HEIGHT
  }));

  let stateChanged = false;
  for (const { candidate, foldable, isTall } of measured) {
    seenRoots.add(candidate.root);
    runtime.observedRoots.add(candidate.root);
    const previous = runtime.contentByRoot.get(candidate.root);
    if (previous && previous !== candidate.content) {
      previous.classList.remove(COLLAPSED_CLASS);
      restoreClippedTabStops(previous);
      stateChanged = true;
    }
    runtime.contentByRoot.set(candidate.root, candidate.content);
    if (candidate.root.getAttribute(ROOT_KEY_ATTR) !== candidate.key) {
      candidate.root.setAttribute(ROOT_KEY_ATTR, candidate.key);
    }

    if (!foldable) {
      if (candidate.root.classList.contains(ROOT_CLASS)) stateChanged = true;
      clearRootUi(candidate.root);
      continue;
    }

    if (!candidate.root.classList.contains(ROOT_CLASS)) stateChanged = true;
    candidate.root.classList.add(ROOT_CLASS);
    const controls = ensureFoldControls(candidate.root);
    const wasCollapsed = candidate.content.classList.contains(COLLAPSED_CLASS);
    const collapsed = runtime.foldState.has(candidate.key);
    if (wasCollapsed !== collapsed) stateChanged = true;
    applyCollapsedState(candidate.content, controls, collapsed, isTall);
    if (collapsed) collapsedContents.push(candidate.content);
  }

  for (const root of roots ?? runtime.observedRoots) {
    if (!seenRoots.has(root) && runtime.observedRoots.has(root)) {
      if (root.classList.contains(ROOT_CLASS)) stateChanged = true;
      clearRootUi(root);
      runtime.observedRoots.delete(root);
      runtime.idKeyByRoot.delete(root);
      runtime.contentByRoot.delete(root);
    }
  }
  syncClippedTabStops(collapsedContents);
  if (stateChanged) {
    notifyResponseFoldingUpdated();
  }
}

function collectCandidates(changed: Set<HTMLElement> | null): ResponseCandidate[] {
  const main = document.querySelector<HTMLElement>('main, [role="main"]');
  if (!main || isExcluded(main)) return [];

  const candidates: ResponseCandidate[] = [];
  const rawConversationId = extractAppConversationId(window.location.href, window.location.origin);
  const conversationId = isSafeId(rawConversationId) ? rawConversationId : 'gemini-home';
  if (changed === null) {
    runtime.idKeyByRoot.clear();
  } else {
    for (const trackedRoot of Array.from(runtime.idKeyByRoot.keys())) {
      if (!main.contains(trackedRoot)) {
        runtime.idKeyByRoot.delete(trackedRoot);
      }
    }
  }
  for (const root of changed ?? main.querySelectorAll<HTMLElement>(RESPONSE_ROOT_SELECTOR)) {
    if (!main.contains(root) || root.parentElement?.closest(RESPONSE_ROOT_SELECTOR)) continue;
    if (!isUsableNode(root)) {
      runtime.idKeyByRoot.delete(root);
      continue;
    }
    if (isUserContent(root)) {
      runtime.idKeyByRoot.delete(root);
      continue;
    }

    const picked = pickBestContentNode(root);
    if (!picked) {
      runtime.idKeyByRoot.delete(root);
      continue;
    }

    const stableKey = deriveStableResponseKey(root, picked.node, picked.text, main);
    if (!stableKey) {
      runtime.idKeyByRoot.delete(root);
      continue;
    }

    const fullKey = `${conversationId}::${stableKey}`;
    if (stableKey.startsWith('id:')) {
      runtime.idKeyByRoot.set(root, fullKey);
    } else {
      runtime.idKeyByRoot.delete(root);
    }

    candidates.push({
      root,
      content: picked.node,
      text: picked.text,
      key: fullKey
    });
  }

  // 基于当前对话全部已追踪回复根统计重复 id 键，保证增量扫描与全量扫描的碰撞回退结果一致。
  const keyCounts = new Map<string, number>();
  for (const idKey of runtime.idKeyByRoot.values()) {
    keyCounts.set(idKey, (keyCounts.get(idKey) ?? 0) + 1);
  }
  let needsFullCollisionRescan = false;
  for (const candidate of candidates) {
    if ((keyCounts.get(candidate.key) ?? 0) > 1 && candidate.key.includes('::id:')) {
      const collidingIdKey = candidate.key;
      candidate.key = `${conversationId}::${hashContentKey(candidate.text)}`;
      if (changed !== null && !needsFullCollisionRescan) {
        for (const [trackedRoot, trackedKey] of runtime.idKeyByRoot.entries()) {
          if (trackedRoot !== candidate.root && trackedKey === collidingIdKey && trackedRoot.getAttribute(ROOT_KEY_ATTR) === collidingIdKey) {
            needsFullCollisionRescan = true;
            break;
          }
        }
      }
    }
  }
  if (needsFullCollisionRescan) {
    scheduleScan(0);
  }

  return candidates;
}

function pickBestContentNode(root: HTMLElement): ContentMatch | null {
  // 优先选择内部正文容器，避免选中 root 自身导致折叠遮罩淡化注入在 root 内的展开按钮。
  const innerCandidates = new Set<HTMLElement>();
  for (const selector of RESPONSE_CONTENT_SELECTORS) {
    root.querySelectorAll<HTMLElement>(selector).forEach((node) => {
      if (node !== root) innerCandidates.add(node);
    });
  }

  const pickBest = (candidates: Iterable<HTMLElement>): ContentMatch | null => {
    let best: ContentMatch | null = null;

    for (const node of candidates) {
      if (!isUsableNode(node) || isUserContent(node)) {
        continue;
      }
      if (node.querySelector('textarea, input, [contenteditable="true"]')) {
        continue;
      }

      const text = getCleanText(node);
      const score = text.length;
      if (score < runtime.minTextLength) {
        continue;
      }
      if (score > (best?.text.length ?? 0)) {
        best = { node, text };
      }
    }

    return best;
  };

  return pickBest(innerCandidates) ?? pickBest([root]);
}

function isFoldable(content: HTMLElement, textLen: number): boolean {
  if (textLen < runtime.minTextLength) {
    return false;
  }

  const fullHeight = content.scrollHeight;
  const visibleHeight = Math.max(content.clientHeight, Math.round(content.getBoundingClientRect().height));
  if (fullHeight <= 0 || visibleHeight <= 0) {
    return textLen > runtime.minTextLength * 2;
  }
  return fullHeight > runtime.collapsedHeight + 20 || fullHeight - visibleHeight > 20;
}

const CHEVRON_UP_SVG = renderUiIcon('chevronUp', 14);
const CHEVRON_DOWN_SVG = renderUiIcon('chevronDown', 14);

interface FoldControls {
  topButton: HTMLButtonElement;
  expandPill: HTMLButtonElement;
  bottomButton: HTMLButtonElement;
}

function bindToggleControl(control: HTMLButtonElement, root: HTMLElement): void {
  if (control.hasAttribute(BUTTON_BOUND_ATTR)) {
    return;
  }
  control.setAttribute(BUTTON_BOUND_ATTR, '1');
  control.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    void guardedAsync('toggle', async () => {
      const key = root.getAttribute(ROOT_KEY_ATTR);
      const content = runtime.contentByRoot.get(root);
      if (!key || !content) {
        return;
      }

      const wasFocused = document.activeElement === control;
      const nextCollapsed = !content.classList.contains(COLLAPSED_CLASS);
      const beforeTop = nextCollapsed ? root.getBoundingClientRect().top : 0;
      runtime.keyOpSeq.set(key, ++runtime.opSeq);
      if (nextCollapsed) {
        rememberFoldedKey(key);
        runtime.pendingDeletes.delete(key);
        runtime.pendingAdds.add(key);
      } else {
        runtime.foldState.delete(key);
        runtime.pendingAdds.delete(key);
        runtime.pendingDeletes.add(key);
      }
      content.classList.toggle(COLLAPSED_CLASS, nextCollapsed);
      const isTall = !nextCollapsed && content.scrollHeight > TALL_RESPONSE_MIN_HEIGHT;
      const controls = ensureFoldControls(root);
      applyCollapsedState(content, controls, nextCollapsed, isTall);
      if (nextCollapsed) syncClippedTabStops([content]);
      if (wasFocused && control.hidden) {
        const nextFocus = nextCollapsed
          ? controls.expandPill
          : (!controls.bottomButton.hidden ? controls.bottomButton : controls.topButton);
        nextFocus.focus({ preventScroll: true });
      }
      // 滚动锚定：收起已滚过顶部的长回复时把回复锚回视口，避免高度骤缩导致空间迷失。
      if (nextCollapsed && (beforeTop < 0 || root.getBoundingClientRect().top < 0)) {
        root.scrollIntoView({
          block: 'nearest',
          behavior: shouldAnimateMotion() ? 'smooth' : 'auto'
        });
      }
      schedulePersist();
      notifyResponseFoldingUpdated();
    });
  });
}

function ensureFoldControls(root: HTMLElement): FoldControls {
  let topButton = root.querySelector<HTMLButtonElement>(`:scope > .${BUTTON_CLASS}`);
  if (!topButton) {
    topButton = document.createElement('button');
    topButton.type = 'button';
    topButton.className = BUTTON_CLASS;
    topButton.setAttribute(UI_ATTR, '1');
    topButton.innerHTML = CHEVRON_UP_SVG;
    // 顶部按钮前置挂载，使键盘正向 Tab 序与视觉上下布局一致（顶部按钮 -> 回复正文控件 -> 底部按钮）。
    root.insertBefore(topButton, root.firstChild);
  } else if (root.firstElementChild !== topButton && document.activeElement !== topButton) {
    root.insertBefore(topButton, root.firstChild);
  }
  bindToggleControl(topButton, root);

  let expandPill = root.querySelector<HTMLButtonElement>(`:scope > .${EXPAND_PILL_CLASS}`);
  if (!expandPill) {
    expandPill = document.createElement('button');
    expandPill.type = 'button';
    expandPill.className = EXPAND_PILL_CLASS;
    expandPill.setAttribute(UI_ATTR, '1');
    expandPill.hidden = true;
    expandPill.innerHTML = `${CHEVRON_DOWN_SVG}<span></span>`;
    root.appendChild(expandPill);
  }
  bindToggleControl(expandPill, root);

  let bottomButton = root.querySelector<HTMLButtonElement>(`:scope > .${BOTTOM_BUTTON_CLASS}`);
  if (!bottomButton) {
    bottomButton = document.createElement('button');
    bottomButton.type = 'button';
    bottomButton.className = BOTTOM_BUTTON_CLASS;
    bottomButton.setAttribute(UI_ATTR, '1');
    bottomButton.hidden = true;
    bottomButton.innerHTML = CHEVRON_UP_SVG;
    root.appendChild(bottomButton);
  }
  bindToggleControl(bottomButton, root);

  return { topButton, expandPill, bottomButton };
}

function restoreClippedTabStops(content: HTMLElement): void {
  const managed = content.querySelectorAll<HTMLElement>(`[${PREV_TABINDEX_ATTR}]`);
  for (const el of Array.from(managed)) {
    const prev = el.getAttribute(PREV_TABINDEX_ATTR);
    el.removeAttribute(PREV_TABINDEX_ATTR);
    if (prev === '' || prev === null) {
      el.removeAttribute('tabindex');
    } else {
      el.setAttribute('tabindex', prev);
    }
  }
}

// 折叠后屏蔽裁切线以下不可见控件的顺序 Tab 聚焦，避免键盘焦点落入不可见区域或撑滚裁切容器。
function syncClippedTabStops(contents: HTMLElement[]): void {
  const measured: { el: HTMLElement; isClipped: boolean }[] = [];
  for (const content of contents) {
    const rect = content.getBoundingClientRect();
    if (rect.height <= 0) continue;
    for (const el of content.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)) {
      if (el.closest(`[${UI_ATTR}]`)) continue;
      measured.push({ el, isClipped: el.getBoundingClientRect().top >= rect.bottom - 2 });
    }
  }
  for (const { el, isClipped } of measured) {
    if (isClipped) {
      if (!el.hasAttribute(PREV_TABINDEX_ATTR)) {
        const currentTabIndex = el.getAttribute('tabindex');
        if (currentTabIndex === '-1') continue;
        el.setAttribute(PREV_TABINDEX_ATTR, currentTabIndex ?? '');
        el.setAttribute('tabindex', '-1');
      }
    } else if (el.hasAttribute(PREV_TABINDEX_ATTR)) {
      const prev = el.getAttribute(PREV_TABINDEX_ATTR);
      el.removeAttribute(PREV_TABINDEX_ATTR);
      if (prev === '' || prev === null) el.removeAttribute('tabindex');
      else el.setAttribute('tabindex', prev);
    }
  }
}

function applyCollapsedState(
  content: HTMLElement,
  controls: FoldControls,
  collapsed: boolean,
  isTall: boolean
): void {
  const labels = getLabels();
  const nextLabel = collapsed ? labels.expand : labels.collapse;
  const nextExpanded = collapsed ? 'false' : 'true';
  content.classList.toggle(COLLAPSED_CLASS, collapsed);
  if (!collapsed) restoreClippedTabStops(content);
  // 仅在状态变化时更新属性，避免无谓的 DOM 变更触发扫描。
  if (controls.topButton.title !== nextLabel) controls.topButton.title = nextLabel;
  if (controls.topButton.getAttribute('aria-label') !== nextLabel) controls.topButton.setAttribute('aria-label', nextLabel);
  if (controls.topButton.getAttribute('aria-expanded') !== nextExpanded) controls.topButton.setAttribute('aria-expanded', nextExpanded);

  if (controls.expandPill.hidden !== !collapsed) controls.expandPill.hidden = !collapsed;
  if (controls.expandPill.getAttribute('aria-label') !== labels.expand) controls.expandPill.setAttribute('aria-label', labels.expand);
  const pillLabel = controls.expandPill.querySelector('span');
  if (pillLabel && pillLabel.textContent !== labels.expand) pillLabel.textContent = labels.expand;

  const showBottomCollapse = !collapsed && isTall;
  if (controls.bottomButton.hidden !== !showBottomCollapse) controls.bottomButton.hidden = !showBottomCollapse;
  if (controls.bottomButton.title !== labels.collapse) controls.bottomButton.title = labels.collapse;
  if (controls.bottomButton.getAttribute('aria-label') !== labels.collapse) controls.bottomButton.setAttribute('aria-label', labels.collapse);
  if (controls.bottomButton.getAttribute('aria-expanded') !== nextExpanded) controls.bottomButton.setAttribute('aria-expanded', nextExpanded);
}

function clearRootUi(root: HTMLElement): void {
  root.classList.remove(ROOT_CLASS);

  const content = runtime.contentByRoot.get(root);
  if (content) {
    content.classList.remove(COLLAPSED_CLASS);
    restoreClippedTabStops(content);
  }

  root.querySelector<HTMLElement>(`:scope > .${BUTTON_CLASS}`)?.remove();
  root.querySelector<HTMLElement>(`:scope > .${EXPAND_PILL_CLASS}`)?.remove();
  root.querySelector<HTMLElement>(`:scope > .${BOTTOM_BUTTON_CLASS}`)?.remove();
}

function hashContentKey(cleanText: string): string {
  const head = cleanText.slice(0, 320);
  const tail = cleanText.slice(-320);
  return `hash:${fnv1a(`${head}|${cleanText.length}|${tail}`)}`;
}

function deriveStableResponseKey(
  root: HTMLElement,
  content: HTMLElement,
  cleanText: string,
  main: HTMLElement
): string | null {
  const stableById = findStableId(root, main, root) || findStableId(content, main, root);
  if (stableById) {
    return `id:${stableById}`;
  }

  if (cleanText.length < runtime.minTextLength) {
    return null;
  }

  return hashContentKey(cleanText);
}

function containsOtherResponseRoot(container: HTMLElement, ownerRoot: HTMLElement): boolean {
  const matches = container.querySelectorAll<HTMLElement>(RESPONSE_ROOT_SELECTOR);
  for (const el of Array.from(matches)) {
    if (el !== ownerRoot && !ownerRoot.contains(el) && !el.contains(ownerRoot)) {
      return true;
    }
  }
  return false;
}

function findStableId(start: HTMLElement, main: HTMLElement, ownerRoot: HTMLElement): string | null {
  let current: HTMLElement | null = start;
  const scopedAttrCandidates = ['data-message-id', 'data-response-id', 'data-turn-id', 'data-id', 'id'];
  const ancestorAttrCandidates = ['data-message-id', 'data-response-id', 'data-turn-id'];

  for (let i = 0; i < 5 && current; i += 1) {
    if (
      current === main ||
      current === document.body ||
      current === document.documentElement ||
      current.matches('main, [role="main"]')
    ) {
      break;
    }

    const isInsideOwner = current === ownerRoot || ownerRoot.contains(current);
    if (!isInsideOwner && containsOtherResponseRoot(current, ownerRoot)) {
      break;
    }

    const attrCandidates = isInsideOwner ? scopedAttrCandidates : ancestorAttrCandidates;
    for (const attr of attrCandidates) {
      const value = current.getAttribute(attr);
      if (looksStableId(value)) {
        return value as string;
      }
    }

    for (const [key, value] of Object.entries(current.dataset || {})) {
      if (!value) continue;
      const lower = key.toLowerCase();
      if (
        (lower.includes('message') || lower.includes('response') || lower.includes('turn')) &&
        lower.endsWith('id') &&
        looksStableId(value)
      ) {
        return value;
      }
    }

    current = current.parentElement;
  }
  return null;
}

function looksStableId(value: string | null): boolean {
  if (!value) return false;
  return value.length >= 6 && !/\s/.test(value);
}

function isUsableNode(node: HTMLElement): boolean {
  if (!node.isConnected) return false;
  if (!node.closest('main, [role="main"]')) return false;
  if (isExcluded(node)) return false;
  return true;
}

function isExcluded(node: HTMLElement): boolean {
  return !!node.closest(`${EXCLUDED_ROOT_SELECTOR}, nav, aside`);
}

function isUserContent(node: HTMLElement): boolean {
  return USER_ROOT_SELECTORS.some((selector) => !!node.closest(selector));
}

function rememberFoldedKey(key: string): void {
  if (runtime.foldState.has(key)) {
    runtime.foldState.delete(key);
  }
  runtime.foldState.add(key);

  while (runtime.foldState.size > runtime.maxRemembered) {
    const oldest = runtime.foldState.values().next().value as string | undefined;
    if (!oldest) break;
    runtime.foldState.delete(oldest);
  }
}

async function loadFoldState(expectedScopeGen = runtime.scopeGeneration): Promise<void> {
  if (runtime.accountManaged && runtime.accountContext.status !== 'resolved') {
    return;
  }
  const detectedEmail =
    runtime.accountManaged && runtime.accountContext.status === 'resolved'
      ? runtime.accountContext.email
      : undefined;
  try {
    const response = await runtime.sendMessage({
      type: 'getResponseFoldingState',
      ...(detectedEmail ? { detectedEmail } : {})
    });
    if (expectedScopeGen !== runtime.scopeGeneration) return;
    if (!response?.ok || !Array.isArray(response.foldedKeys)) {
      runtime.foldState = new Set<string>(
        mergeFoldDelta([], runtime.pendingAdds, runtime.pendingDeletes, runtime.maxRemembered)
      );
      return;
    }

    const keys = response.foldedKeys.filter(Boolean);
    const merged = mergeFoldDelta(keys, runtime.pendingAdds, runtime.pendingDeletes, runtime.maxRemembered);
    runtime.foldState = new Set<string>(merged);

    while (runtime.foldState.size > runtime.maxRemembered) {
      const oldest = runtime.foldState.values().next().value as string | undefined;
      if (!oldest) break;
      runtime.foldState.delete(oldest);
    }
  } catch {
    if (expectedScopeGen !== runtime.scopeGeneration) return;
    runtime.foldState = new Set<string>(
      mergeFoldDelta([], runtime.pendingAdds, runtime.pendingDeletes, runtime.maxRemembered)
    );
  }
}

function getCurrentPersistScopeKey(): string {
  if (!runtime.accountManaged) return '__default__';
  return runtime.accountContext.status === 'resolved'
    ? runtime.accountContext.scopeKey
    : '__unconfirmed__';
}

function getPersistTailForScope(scopeKey: string): Promise<void> {
  return runtime.persistTails.get(scopeKey) ?? Promise.resolve();
}

function flushPendingPersist(): void {
  if (runtime.persistTimerId !== null) {
    window.clearTimeout(runtime.persistTimerId);
    runtime.persistTimerId = null;
  }
  // 账号尚未确认时保留待写入增量，等待账号确认后再合入并落盘，不静默丢弃。
  if (runtime.accountManaged && runtime.accountContext.status !== 'resolved') {
    return;
  }
  const batchAdds = Array.from(runtime.pendingAdds);
  const batchDeletes = Array.from(runtime.pendingDeletes);
  if (!batchAdds.length && !batchDeletes.length) return;
  const batchKeySeq = new Map<string, number>();
  for (const key of batchAdds) {
    batchKeySeq.set(key, runtime.keyOpSeq.get(key) ?? 0);
  }
  for (const key of batchDeletes) {
    batchKeySeq.set(key, runtime.keyOpSeq.get(key) ?? 0);
  }
  runtime.pendingAdds.clear();
  runtime.pendingDeletes.clear();

  const targetScopeGen = runtime.scopeGeneration;
  const targetScopeKey = getCurrentPersistScopeKey();
  const detectedEmail =
    runtime.accountManaged && runtime.accountContext.status === 'resolved'
      ? runtime.accountContext.email
      : undefined;

  const restoreBatchIfSameScope = () => {
    if (targetScopeGen !== runtime.scopeGeneration) return;
    for (const key of batchAdds) {
      const latestSeq = runtime.keyOpSeq.get(key) ?? 0;
      const snappedSeq = batchKeySeq.get(key) ?? 0;
      // 若该回复已有更新的用户操作或相反待写意图，跳过旧失败批次的回填。
      if (latestSeq > snappedSeq || runtime.pendingDeletes.has(key) || !runtime.foldState.has(key)) {
        continue;
      }
      runtime.pendingAdds.add(key);
    }
    for (const key of batchDeletes) {
      const latestSeq = runtime.keyOpSeq.get(key) ?? 0;
      const snappedSeq = batchKeySeq.get(key) ?? 0;
      if (latestSeq > snappedSeq || runtime.pendingAdds.has(key) || runtime.foldState.has(key)) {
        continue;
      }
      runtime.pendingDeletes.add(key);
    }
  };

  // 经由后台单写者串行队列原子合并增量，防止多标签页同时折叠不同回复时互相覆盖。
  const task = async () => {
    const isSameScope = () => targetScopeGen === runtime.scopeGeneration;
    if (isSameScope()) {
      batchAdds.forEach((key) => {
        runtime.inFlightDeletes.delete(key);
        runtime.inFlightAdds.add(key);
      });
      batchDeletes.forEach((key) => {
        runtime.inFlightAdds.delete(key);
        runtime.inFlightDeletes.add(key);
      });
    }
    try {
      await guardedAsync('persist', async () => {
        let response: BackgroundResponse;
        try {
          response = await runtime.sendMessage({
            type: 'mergeResponseFolds',
            ...(detectedEmail ? { detectedEmail } : {}),
            adds: batchAdds,
            deletes: batchDeletes,
            maxRemembered: runtime.maxRemembered
          });
        } catch (error) {
          // 发送链路异常或 Promise reject 时按同作用域代次回填未落盘增量。
          restoreBatchIfSameScope();
          throw error;
        }
        if (!response?.ok || !Array.isArray(response.foldedKeys)) {
          // 后台未确认或写入失败时，若仍处于同一作用域则保留未落盘增量以便后续重试。
          restoreBatchIfSameScope();
          throw new Error(response && !response.ok ? response.error : 'Could not save response fold state.');
        }
        runtime.consecutiveErrors = 0;
        if (isSameScope()) {
          runtime.foldState = new Set(
            mergeFoldDelta(response.foldedKeys, runtime.pendingAdds, runtime.pendingDeletes, runtime.maxRemembered)
          );
        }
      });
    } finally {
      if (isSameScope()) {
        batchAdds.forEach((key) => runtime.inFlightAdds.delete(key));
        batchDeletes.forEach((key) => runtime.inFlightDeletes.delete(key));
      }
    }
  };
  const prevTail = getPersistTailForScope(targetScopeKey);
  const nextTail = prevTail.then(task, task);
  runtime.persistTails.set(targetScopeKey, nextTail);
  void nextTail.finally(() => {
    if (runtime.persistTails.get(targetScopeKey) === nextTail) {
      runtime.persistTails.delete(targetScopeKey);
    }
  });
}

function schedulePersist(): void {
  if (runtime.persistTimerId !== null) {
    window.clearTimeout(runtime.persistTimerId);
  }
  runtime.persistTimerId = window.setTimeout(() => {
    runtime.persistTimerId = null;
    flushPendingPersist();
  }, PERSIST_DELAY_MS);
}

async function guardedAsync(stage: string, fn: () => Promise<void>): Promise<void> {
  if (runtime.tripped) {
    return;
  }
  try {
    await fn();
  } catch (error) {
    runtime.consecutiveErrors += 1;
    // eslint-disable-next-line no-console
    console.warn(`[gp-response-folding] ${stage} failed`, error);
    if (runtime.consecutiveErrors >= runtime.errorThreshold) {
      await tripCircuit(stage, error);
    }
  }
}

async function tripCircuit(stage: string, error: unknown): Promise<void> {
  if (runtime.tripped) {
    return;
  }

  // 熔断仅作用于当前页面会话，刷新后可自动恢复，避免偶发异常永久关闭功能。
  runtime.tripped = true;
  runtime.active = false;
  const storageOnChanged = getWebext()?.storage?.onChanged;
  if (runtime.featureToggleListener && storageOnChanged?.removeListener) {
    storageOnChanged.removeListener(runtime.featureToggleListener);
    runtime.featureToggleListener = null;
  }
  stopRuntime();
  removeInjectedUi();
  removeStyle();

  console.error(`[gp-response-folding] circuit tripped at ${stage}`, error);
}

function stopRuntime(): void {
  if (runtime.observer) {
    runtime.observer.disconnect();
    runtime.observer = null;
  }

  runtime.stopThemeObserver?.();
  runtime.stopThemeObserver = null;

  if (runtime.scanTimerId !== null) {
    window.clearTimeout(runtime.scanTimerId);
    runtime.scanTimerId = null;
  }

  if (runtime.persistTimerId !== null) {
    window.clearTimeout(runtime.persistTimerId);
    runtime.persistTimerId = null;
  }

  window.removeEventListener('resize', onPassiveSignal);
  window.removeEventListener('popstate', onPassiveSignal);
  window.removeEventListener('hashchange', onPassiveSignal);
  const nav = (window as Window & { navigation?: EventTarget }).navigation;
  nav?.removeEventListener?.('currententrychange', onPassiveSignal);

  const storageOnChanged = getWebext()?.storage?.onChanged;
  if (runtime.storageChangeListener && storageOnChanged?.removeListener) {
    storageOnChanged.removeListener(runtime.storageChangeListener);
    runtime.storageChangeListener = null;
  }
  runtime.idKeyByRoot.clear();
}

function removeInjectedUi(): void {
  for (const root of Array.from(runtime.observedRoots)) {
    clearRootUi(root);
  }
  runtime.pendingRoots = null;
  runtime.observedRoots.clear();
  runtime.contentByRoot = new WeakMap<HTMLElement, HTMLElement>();
}

function getCleanText(node: HTMLElement): string {
  if (!node.querySelector(`[${UI_ATTR}]`)) {
    return normalizeText(node.textContent || '');
  }
  const parts: string[] = [];
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, {
    acceptNode(textNode) {
      return textNode.parentElement?.closest(`[${UI_ATTR}]`)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT;
    }
  });
  let current: Node | null;
  while ((current = walker.nextNode())) {
    if (current.nodeValue) parts.push(current.nodeValue);
  }
  return normalizeText(parts.join(''));
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

function getLabels(): { collapse: string; expand: string } {
  const lang = (document.documentElement.lang || navigator.language || '').toLowerCase();
  const isZh = lang.startsWith('zh');
  return {
    collapse: t('responseFoldCollapse', isZh ? '\u6298\u53e0\u56de\u590d' : 'Collapse response'),
    expand: t('responseFoldExpand', isZh ? '\u5c55\u5f00\u56de\u590d' : 'Expand response')
  };
}

function ensureStyles(): void {
  if (document.getElementById(STYLE_ID)) {
    return;
  }

  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .${ROOT_CLASS} {
      position: relative !important;
    }

    .${COLLAPSED_CLASS} {
      max-height: ${runtime.collapsedHeight}px !important;
      overflow: hidden !important;
    }

    .${COLLAPSED_CLASS}:not(.${ROOT_CLASS}) {
      mask-image: linear-gradient(to bottom, black 68%, transparent 100%);
      -webkit-mask-image: linear-gradient(to bottom, black 68%, transparent 100%);
    }

    .${COLLAPSED_CLASS}.${ROOT_CLASS}::after {
      content: '';
      position: absolute;
      inset-inline: 0;
      bottom: 0;
      height: 64px;
      pointer-events: none;
      z-index: 2;
      background: linear-gradient(to bottom, transparent, var(--gem-sys-color--surface, #ffffff));
    }

    :root[data-gp-rf-theme="dark"] .${COLLAPSED_CLASS}.${ROOT_CLASS}::after {
      background: linear-gradient(to bottom, transparent, var(--gem-sys-color--surface, #131314));
    }

    .${BUTTON_CLASS},
    .${BOTTOM_BUTTON_CLASS} {
      position: absolute;
      right: 8px;
      width: 26px;
      height: 26px;
      padding: 0;
      border-radius: ${PILL_RADIUS};
      border: .5px solid rgb(0 0 0 / .12);
      background: rgb(255 255 255 / .92);
      color: #48484c;
      box-shadow: inset 0 1px 0 rgb(255 255 255 / .8), 0 2px 6px rgb(0 0 0 / .08);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      opacity: .72;
      z-index: 3;
      transition: opacity .18s ease, background .18s ease, color .18s ease, box-shadow .18s ease, transform .14s cubic-bezier(0.22, 1, 0.36, 1);
    }

    .${BUTTON_CLASS} {
      top: 8px;
    }

    .${BOTTOM_BUTTON_CLASS} {
      bottom: 8px;
    }

    .${BOTTOM_BUTTON_CLASS}[hidden],
    .${EXPAND_PILL_CLASS}[hidden] {
      display: none;
    }

    /* 保持 26px 视觉克制，同时将可点击热区扩至 36px（菲茨定律）。 */
    .${BUTTON_CLASS}::after,
    .${BOTTOM_BUTTON_CLASS}::after {
      content: '';
      position: absolute;
      inset: -5px;
      border-radius: inherit;
    }

    .${BUTTON_CLASS} svg,
    .${BOTTOM_BUTTON_CLASS} svg {
      display: block;
      transition: transform .18s cubic-bezier(0.22, 1, 0.36, 1);
    }

    .${BUTTON_CLASS}[aria-expanded="false"] svg {
      transform: rotate(180deg);
    }

    .${BUTTON_CLASS}:hover,
    .${BUTTON_CLASS}:focus-visible,
    .${BOTTOM_BUTTON_CLASS}:hover,
    .${BOTTOM_BUTTON_CLASS}:focus-visible {
      opacity: 1;
      background: #f5f5f7;
      color: #141416;
      box-shadow: inset 0 1px 0 rgb(255 255 255 / .9), 0 4px 12px rgb(0 0 0 / .12);
    }

    .${BUTTON_CLASS}:focus-visible,
    .${BOTTOM_BUTTON_CLASS}:focus-visible,
    .${EXPAND_PILL_CLASS}:focus-visible {
      outline: 2px solid rgb(0 0 0 / .36);
      outline-offset: 2px;
    }

    .${BUTTON_CLASS}:active,
    .${BOTTOM_BUTTON_CLASS}:active {
      transform: scale(.94);
    }

    .${EXPAND_PILL_CLASS} {
      position: absolute;
      left: 50%;
      bottom: 8px;
      transform: translateX(-50%);
      z-index: 3;
      height: 28px;
      padding: 0 12px 0 10px;
      border-radius: ${PILL_RADIUS};
      border: .5px solid rgb(0 0 0 / .12);
      background: rgb(255 255 255 / .94);
      color: #48484c;
      box-shadow: inset 0 1px 0 rgb(255 255 255 / .85), 0 2px 8px rgb(0 0 0 / .1);
      font-family: ${UI_FONT_STACK};
      font-size: 12px;
      font-weight: 500;
      line-height: 1;
      white-space: nowrap;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      transition: background .18s ease, color .18s ease, box-shadow .18s ease, border-color .18s ease, transform .14s cubic-bezier(0.22, 1, 0.36, 1);
    }

    .${EXPAND_PILL_CLASS} svg {
      width: 14px;
      height: 14px;
      display: block;
      flex-shrink: 0;
    }

    .${EXPAND_PILL_CLASS}:hover,
    .${EXPAND_PILL_CLASS}:focus-visible {
      background: #ffffff;
      color: #141416;
      border-color: rgb(0 0 0 / .2);
      box-shadow: inset 0 1px 0 rgb(255 255 255 / .95), 0 4px 12px rgb(0 0 0 / .14);
    }

    .${EXPAND_PILL_CLASS}:active {
      transform: translateX(-50%) scale(.96);
    }

    :root[data-gp-rf-theme="dark"] .${BUTTON_CLASS},
    :root[data-gp-rf-theme="dark"] .${BOTTOM_BUTTON_CLASS} {
      border-color: rgb(255 255 255 / .14);
      background: rgb(41 42 45 / .92);
      color: #c4c5ca;
      box-shadow: inset 0 1px 0 rgb(255 255 255 / .08), 0 2px 8px rgb(0 0 0 / .34);
    }

    :root[data-gp-rf-theme="dark"] .${BUTTON_CLASS}:hover,
    :root[data-gp-rf-theme="dark"] .${BUTTON_CLASS}:focus-visible,
    :root[data-gp-rf-theme="dark"] .${BOTTOM_BUTTON_CLASS}:hover,
    :root[data-gp-rf-theme="dark"] .${BOTTOM_BUTTON_CLASS}:focus-visible {
      background: #323338;
      color: #f5f5f7;
      box-shadow: inset 0 1px 0 rgb(255 255 255 / .1), 0 4px 14px rgb(0 0 0 / .44);
    }

    :root[data-gp-rf-theme="dark"] .${BUTTON_CLASS}:focus-visible,
    :root[data-gp-rf-theme="dark"] .${BOTTOM_BUTTON_CLASS}:focus-visible,
    :root[data-gp-rf-theme="dark"] .${EXPAND_PILL_CLASS}:focus-visible {
      outline-color: rgb(255 255 255 / .42);
    }

    :root[data-gp-rf-theme="dark"] .${EXPAND_PILL_CLASS} {
      border-color: rgb(255 255 255 / .14);
      background: rgb(41 42 45 / .94);
      color: #c4c5ca;
      box-shadow: inset 0 1px 0 rgb(255 255 255 / .08), 0 2px 10px rgb(0 0 0 / .36);
    }

    :root[data-gp-rf-theme="dark"] .${EXPAND_PILL_CLASS}:hover,
    :root[data-gp-rf-theme="dark"] .${EXPAND_PILL_CLASS}:focus-visible {
      background: #323338;
      color: #f5f5f7;
      border-color: rgb(255 255 255 / .22);
      box-shadow: inset 0 1px 0 rgb(255 255 255 / .1), 0 4px 14px rgb(0 0 0 / .46);
    }

    @media (prefers-reduced-motion: reduce) {
      .${BUTTON_CLASS}, .${BUTTON_CLASS} svg, .${BOTTOM_BUTTON_CLASS}, .${BOTTOM_BUTTON_CLASS} svg, .${EXPAND_PILL_CLASS} { transition: none; }
    }
  `;
  document.head.appendChild(style);
}

function removeStyle(): void {
  const style = document.getElementById(STYLE_ID);
  if (style) {
    style.remove();
  }
}
