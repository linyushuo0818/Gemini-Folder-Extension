import { CIRCLE_RADIUS } from '../ui/radii';
import { renderUiIcon } from '../ui/uiIcons';
import { findComposer, findComposerRoot } from './composer';
const PROMPT_BTN_ATTR = 'data-gp-prompt-btn';
const PROMPT_BTN_ID = 'gp-prompt-btn';
const TOOL_HINTS = [
    'tools',
    'werkzeuge',
    'strumenti',
    'ツール',
    '도구',
    'ferramentas',
    'công cụ',
    '工具'
];
const UPLOAD_HINTS = [
    'upload',
    'add files',
    'add file',
    'input menu',
    'hochladen',
    'dateien hinzufügen',
    'datei hinzufügen',
    'anhang',
    'eingabemenü',
    'carica',
    'aggiungi file',
    'allega',
    'allegato',
    'allegati',
    'allegare',
    'menu di input',
    'アップロード',
    'ファイルを追加',
    '添付',
    '入力メニュー',
    'ファイル',
    '업로드',
    '파일 추가',
    '첨부',
    '입력 메뉴',
    '파일',
    'fazer upload',
    'enviar arquivo',
    'adicionar arquivos',
    'adicionar arquivo',
    'anexar',
    'anexo',
    'menu de entrada',
    'tải lên',
    'thêm tệp',
    'đính kèm',
    'menu nhập',
    '附件',
    '上传',
    '上傳',
    '文件',
    '檔案',
    '输入菜单',
    '輸入選單'
];
const MIC_HINTS = [
    'mic',
    'microphone',
    'dictate',
    'voice',
    'mikrofon',
    'diktieren',
    'diktiermodus',
    'diktierfunktion',
    'diktat',
    'spracheingabe',
    'sprachaufnahme',
    'microfono',
    'detta',
    'dettatura',
    'voce',
    'vocale',
    'マイク',
    '音声',
    'ディクテーション',
    '마이크',
    '음성',
    '받아쓰기',
    'microfone',
    'ditado',
    'ditar',
    'entrada de voz',
    'voz',
    'micrô',
    'đọc chính tả',
    'giọng nói',
    'nhập bằng giọng',
    '麦克风',
    '麥克風',
    '语音',
    '語音',
    '听写',
    '聽寫'
];
const SPEED_HINTS = [
    'fast',
    'quick',
    'schnell',
    'veloce',
    'rapido',
    'rapida',
    '高速',
    'クイック',
    '빠름',
    '빠른',
    'rápido',
    'rápida',
    'nhanh',
    '快速',
    '极速',
    '極速'
];
const THINKING_HINTS = [
    'thinking',
    'reasoning',
    'denken',
    'denkt',
    'nachdenken',
    'überlegen',
    'schlussfolgern',
    'schlussfolgerung',
    'ragionamento',
    'pensiero',
    'riflessione',
    'riflettere',
    'シンキング',
    '思考',
    '推論',
    '사고',
    '추론',
    '생각',
    'raciocínio',
    'pensamento',
    'pensando',
    'suy luận',
    'tư duy',
    'đang suy nghĩ',
    'suy nghĩ',
    '推理'
];
const CHAT_TASK_TOGGLE_LABELS = new Set([
    'chat',
    'task',
    'aufgabe',
    'aufgaben',
    'attività',
    'チャット',
    'タスク',
    '채팅',
    '작업',
    'conversa',
    'tarefa',
    'tarefas',
    'trò chuyện',
    'tác vụ',
    'nhiệm vụ',
    '聊天',
    '对话',
    '對話',
    '任务',
    '任務'
]);

const LATIN_HINT_RE = /^[a-z0-9\u00C0-\u024F\u1E00-\u1EFF\s'-]+$/i;
const hintRegexCache = new Map<string, RegExp>();

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesHint(text: string, rawHint: string): boolean {
    const hint = normalize(rawHint);
    if (!hint) return false;
    if (!LATIN_HINT_RE.test(hint)) {
        return text.includes(hint);
    }
    let pattern = hintRegexCache.get(hint);
    if (!pattern) {
        pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(hint)}(?![\\p{L}\\p{N}])`, 'u');
        hintRegexCache.set(hint, pattern);
    }
    return pattern.test(text);
}

let observer: MutationObserver | null = null;
let buttonSizeObserver: ResizeObserver | null = null;
let navController: AbortController | null = null;
let currentButton: HTMLElement | null = null;
let currentComposer: HTMLElement | null = null;
let currentComposerRoot: HTMLElement | null = null;
let currentButtonContainer: HTMLElement | null = null;
let onClickHandler: (() => void) | null = null;
let injectTimer: number | null = null;
const INJECT_THROTTLE_MS = 160;

function normalize(value: string | null | undefined): string {
    return (value || '').trim().toLowerCase();
}

function isVisibleElement(el: HTMLElement | null): el is HTMLElement {
    if (!el) return false;
    if (!document.body.contains(el)) return false;
    if (el.hasAttribute(PROMPT_BTN_ATTR)) return false;
    if (el.closest('#gp-prompt-picker-root')) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') return false;
    const rect = el.getBoundingClientRect();
    return rect.width >= 18 && rect.height >= 18;
}

function elementLabel(el: Element): string {
    return normalize(
        (el.getAttribute('aria-label') || '') +
        ' ' +
        (el.getAttribute('title') || '') +
        ' ' +
        ((el.textContent || '').replace(/\s+/g, ' '))
    );
}

function containsAnyHint(text: string, hints: string[]): boolean {
    return hints.some((hint) => matchesHint(text, hint));
}

function elementVisibleText(el: Element): string {
    return normalize((el.textContent || '').replace(/\s+/g, ' '));
}

function isButtonLikeElement(el: HTMLElement): boolean {
    return el.tagName.toLowerCase() === 'button' || el.getAttribute('role') === 'button';
}

function isOversizedAnchor(el: HTMLElement): boolean {
    const rect = el.getBoundingClientRect();
    return rect.width > 320 || rect.height > 96;
}

function hasToolHint(el: HTMLElement): boolean {
    return containsAnyHint(elementLabel(el), TOOL_HINTS);
}

function hasUploadHint(el: HTMLElement): boolean {
    return containsAnyHint(elementLabel(el), UPLOAD_HINTS);
}

export function isIgnoredControl(el: HTMLElement): boolean {
    if (el.closest('chat-spark-toggle, gem-segmented-button-row, gem-segmented-button, gem-segmented-button-group, [role="tablist"]')) return true;
    if (el.getAttribute('data-test-id') === 'bard-mode-menu-button' || el.closest('[data-test-id="bard-mode-menu-button"]')) {
        return true;
    }
    const ariaLabel = normalize(el.getAttribute('aria-label'));
    const label = elementLabel(el);
    const text = elementVisibleText(el);
    const nodeType = normalize(el.getAttribute('data-node-type'));
    const tag = normalize(el.tagName);
    if (CHAT_TASK_TOGGLE_LABELS.has(text) || (!text && CHAT_TASK_TOGGLE_LABELS.has(ariaLabel))) return true;
    if (containsAnyHint(label, MIC_HINTS) || containsAnyHint(text, MIC_HINTS)) return true;
    if (containsAnyHint(label, SPEED_HINTS) || containsAnyHint(text, SPEED_HINTS)) return true;
    if (containsAnyHint(label, THINKING_HINTS) || containsAnyHint(text, THINKING_HINTS)) return true;
    if (nodeType.includes('speech_dictation_mic')) return true;
    if (tag === 'speech-dictation-mic-button') return true;
    if (el.closest('speech-dictation-mic-button')) return true;
    return false;
}

function collectNearComposerControls(composer: HTMLElement, root: ParentNode = document): HTMLElement[] {
    const selectors = 'button, [role="button"], [mat-icon-button], [mat-button]';
    const raw = Array.from(root.querySelectorAll<HTMLElement>(selectors));
    const normalized = raw
        .map((el) => {
            const interactive = el.closest<HTMLElement>('button, [role="button"], [mat-icon-button], [mat-button]');
            return interactive || el;
        })
        .filter(
            (el) =>
                isVisibleElement(el) &&
                !isOversizedAnchor(el) &&
                !isInSidebar(el) &&
                isNearComposer(el, composer) &&
                isLikelyComposerToolbarButton(el, composer) &&
                !isIgnoredControl(el)
        );
    return uniqueElements(normalized);
}

function uniqueElements(elements: HTMLElement[]): HTMLElement[] {
    const seen = new Set<HTMLElement>();
    const out: HTMLElement[] = [];
    for (const el of elements) {
        if (!seen.has(el)) {
            seen.add(el);
            out.push(el);
        }
    }
    return out;
}

function isInSidebar(el: Element): boolean {
    return !!el.closest('nav, aside, [role="navigation"], [role="complementary"]');
}

function rectDistance(a: DOMRect, b: DOMRect): { x: number; y: number } {
    const x = a.left > b.right ? a.left - b.right : b.left > a.right ? b.left - a.right : 0;
    const y = a.top > b.bottom ? a.top - b.bottom : b.top > a.bottom ? b.top - a.bottom : 0;
    return { x, y };
}

function isNearComposer(anchor: HTMLElement, composer: HTMLElement): boolean {
    const ar = anchor.getBoundingClientRect();
    const cr = composer.getBoundingClientRect();
    const d = rectDistance(ar, cr);

    // Toolbar buttons should be visually near the composer area.
    // Keep generous bounds for layout variations but reject far-away/sidebar controls.
    return d.y <= 180 && d.x <= 520;
}

function isLikelyComposerToolbarButton(anchor: HTMLElement, composer: HTMLElement): boolean {
    const ar = anchor.getBoundingClientRect();
    const cr = composer.getBoundingClientRect();
    const centerY = ar.top + ar.height / 2;
    const withinHorizontal = ar.right >= cr.left - 120 && ar.left <= cr.right + 40;
    const withinVertical = centerY >= cr.top - 16 && centerY <= cr.bottom + 64;
    const sensibleSize = ar.width <= 320 && ar.height <= 96;
    return withinHorizontal && withinVertical && sensibleSize;
}

function findToolsAnchorByText(composer: HTMLElement): HTMLElement | undefined {
    // 新版的模式切换与输入工具栏距离很近，先用输入区结构定位上传/工具入口。
    const composerRoot = findComposerRoot(composer);
    const toolbarTools = Array.from(composerRoot.querySelectorAll<HTMLElement>(
        'simplified-input-menu button, .leading-actions-wrapper button'
    )).find((el) => isVisibleElement(el) && !isIgnoredControl(el) && (hasToolHint(el) || hasUploadHint(el)));
    if (toolbarTools) return toolbarTools;
    const globalTools = Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]'))
        .map((el) => el.closest<HTMLElement>('button, [role="button"]') || el)
        .filter(
            (el) =>
                isVisibleElement(el) &&
                !isOversizedAnchor(el) &&
                !isInSidebar(el) &&
                isNearComposer(el, composer) &&
                !isIgnoredControl(el)
        )
        .filter((el) => isToolsAnchor(el));
    if (globalTools.length) {
        const cr = composer.getBoundingClientRect();
        return [...uniqueElements(globalTools)].sort((a, b) => {
            const ar = a.getBoundingClientRect();
            const br = b.getBoundingClientRect();
            const ay = Math.abs((ar.top + ar.height / 2) - (cr.bottom - 22));
            const by = Math.abs((br.top + br.height / 2) - (cr.bottom - 22));
            const ax = Math.abs(ar.left - cr.left);
            const bx = Math.abs(br.left - cr.left);
            const aScore = ay * 2 + ax;
            const bScore = by * 2 + bx;
            return aScore - bScore;
        })[0];
    }

    const root = findComposerRoot(composer);
    const candidates = uniqueElements([
        ...collectNearComposerControls(composer, root),
        ...collectNearComposerControls(composer, document)
    ]).filter((el) => isButtonLikeElement(el));
    const tools = uniqueElements(candidates).filter((el) => isToolsAnchor(el));
    if (!tools.length) return undefined;

    const cr = composer.getBoundingClientRect();
    return [...tools].sort((a, b) => {
        const ar = a.getBoundingClientRect();
        const br = b.getBoundingClientRect();
        const ay = Math.abs((ar.top + ar.height / 2) - (cr.bottom - 22));
        const by = Math.abs((br.top + br.height / 2) - (cr.bottom - 22));
        const ax = Math.abs(ar.left - cr.left);
        const bx = Math.abs(br.left - cr.left);
        const aScore = ay * 2 + ax;
        const bScore = by * 2 + bx;
        return aScore - bScore;
    })[0];
}

function getAnchorScore(anchor: HTMLElement, composer: HTMLElement): number {
    const label = elementLabel(anchor);
    const ar = anchor.getBoundingClientRect();
    const cr = composer.getBoundingClientRect();
    const centerX = ar.left + ar.width / 2;
    const composerMidX = cr.left + cr.width / 2;
    const verticalDistance = Math.abs(ar.top - (cr.bottom - 44));
    const horizontalFromLeft = Math.abs(ar.left - cr.left);

    let score = 0;
    if (containsAnyHint(label, TOOL_HINTS)) score += 300;
    if (containsAnyHint(label, UPLOAD_HINTS)) score += 180;
    if (centerX <= composerMidX) score += 140;
    else score -= 180;

    // Favor anchors near the composer action row and near the left edge.
    score += Math.max(0, 160 - verticalDistance);
    score += Math.max(0, 240 - horizontalFromLeft);
    return score;
}

function pickBestAnchor(candidates: HTMLElement[], composer: HTMLElement): HTMLElement | undefined {
    if (!candidates.length) return undefined;
    return [...candidates]
        .sort((a, b) => getAnchorScore(b, composer) - getAnchorScore(a, composer))[0];
}

export function pickLeftSideFallbackAnchor(candidates: HTMLElement[], composer: HTMLElement): HTMLElement | undefined {
    if (!candidates.length) return undefined;
    const cr = composer.getBoundingClientRect();
    const midX = cr.left + cr.width / 2;
    const leftSide = candidates.filter((el) => {
        const ar = el.getBoundingClientRect();
        const centerX = ar.left + ar.width / 2;
        return centerX <= midX + 16;
    });
    if (!leftSide.length) return undefined;
    return [...leftSide].sort((a, b) => {
        const ar = a.getBoundingClientRect();
        const br = b.getBoundingClientRect();
        const aCenterX = ar.left + ar.width / 2;
        const bCenterX = br.left + br.width / 2;
        // In left cluster, prefer the right-most one so inserted button sits near Tools area.
        return bCenterX - aCenterX;
    })[0];
}

function isToolsAnchor(el: HTMLElement): boolean {
    const className = normalize(el.className);
    return hasToolHint(el) || className.includes('toolbox-drawer-button');
}

function findHorizontalActionRowTarget(
    composer: HTMLElement,
    composerRoot: HTMLElement,
    anchorButton: HTMLElement
): { container: HTMLElement; sibling: HTMLElement } | null {
    let current: HTMLElement = anchorButton;
    for (let depth = 0; depth < 5; depth += 1) {
        const parent = current.parentElement;
        if (!parent || parent === composerRoot || parent === document.body) break;
        if (parent.contains(composer)) break;
        const parentStyle = window.getComputedStyle(parent);
        const isHorizontalFlex =
            (parentStyle.display === 'flex' || parentStyle.display === 'inline-flex') &&
            (parentStyle.flexDirection === 'row' || parentStyle.flexDirection === 'row-reverse');
        if (isHorizontalFlex) {
            return { container: parent, sibling: current };
        }
        // 穿透 Base UI / StyleX 的 display:contents 与单子元素包裹层，避免按钮在 block 容器内纵向堆叠。
        const canAscend = parentStyle.display === 'contents' || parent.children.length === 1;
        if (!canAscend) break;
        current = parent;
    }
    return null;
}

function resolveInsertionTarget(
    composer: HTMLElement,
    anchorButton: HTMLElement
): { container: HTMLElement | null; sibling: HTMLElement } {
    const composerRoot = findComposerRoot(composer);
    const legacyWrapper =
        anchorButton.closest<HTMLElement>('simplified-input-menu') ||
        anchorButton.closest<HTMLElement>('.toolbox-drawer-container, .toolbox-drawer-button-container') ||
        anchorButton.closest<HTMLElement>('gem-icon-button');
    if (legacyWrapper && (isToolsAnchor(anchorButton) || hasToolHint(anchorButton) || hasUploadHint(anchorButton))) {
        const container =
            legacyWrapper.parentElement ||
            anchorButton.closest<HTMLElement>('.leading-actions-wrapper') ||
            composerRoot;
        return { container, sibling: legacyWrapper };
    }

    const flexRowTarget = findHorizontalActionRowTarget(composer, composerRoot, anchorButton);
    if (flexRowTarget) {
        return flexRowTarget;
    }

    return {
        container: anchorButton.parentElement as HTMLElement | null,
        sibling: anchorButton
    };
}

function findAnchorNearComposer(composer: HTMLElement): HTMLElement | undefined {
    const root = findComposerRoot(composer);
    const uniq = uniqueElements([
        ...collectNearComposerControls(composer, root),
        ...collectNearComposerControls(composer, document)
    ]);
    const uniqHinted = uniq.filter((el) => hasToolHint(el) || hasUploadHint(el));
    return pickBestAnchor(uniqHinted, composer) || pickLeftSideFallbackAnchor(uniq, composer);
}

function ensurePromptButtonStyle() {
    if (document.getElementById('gp-prompt-button-style')) return;
    const style = document.createElement('style');
    style.id = 'gp-prompt-button-style';
    // 原生伪类不依赖注入时的主题，也不会因鼠标事件漏发而丢失圆形反馈。
    style.textContent = `
      #gp-prompt-btn {
        color: var(--gem-sys-color--on-surface, var(--bard-color-on-surface, inherit)) !important;
        background-color: transparent !important;
        box-shadow: none !important;
        outline: none !important;
        transition: background-color .18s ease, box-shadow .18s ease, transform .14s cubic-bezier(0.22, 1, 0.36, 1) !important;
      }
      #gp-prompt-btn svg {
        color: var(--gem-sys-color--primary, var(--bard-color-brand-text-gradient-stop-1, #1a73e8));
      }
      #gp-prompt-btn:hover {
        background-color: color-mix(in srgb, currentColor 14%, transparent) !important;
        box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 5%, transparent) !important;
      }
      #gp-prompt-btn:active {
        background-color: color-mix(in srgb, currentColor 20%, transparent) !important;
        transform: scale(.94) !important;
      }
      #gp-prompt-btn:focus-visible {
        background-color: color-mix(in srgb, currentColor 14%, transparent) !important;
        outline: 2px solid currentColor !important;
        outline-offset: 2px !important;
      }
      @media (prefers-reduced-motion: reduce) {
        #gp-prompt-btn { transition: none !important; }
      }
    `;
    document.head.appendChild(style);
}

export function injectPromptButton(onClick: () => void): () => void {
    onClickHandler = onClick;
    startObserver();
    tryInject();
    return disposePromptButton;
}

export function disposePromptButton(): void {
    if (injectTimer !== null) {
        window.clearTimeout(injectTimer);
        injectTimer = null;
    }
    observer?.disconnect();
    observer = null;
    buttonSizeObserver?.disconnect();
    buttonSizeObserver = null;
    navController?.abort();
    navController = null;
    currentButton?.remove();
    currentButton = null;
    currentComposer = null;
    currentComposerRoot = null;
    currentButtonContainer = null;
    onClickHandler = null;
    document.getElementById('gp-prompt-button-style')?.remove();
}

function scheduleTryInject() {
    if (injectTimer !== null) return;
    injectTimer = window.setTimeout(() => {
        injectTimer = null;
        tryInject();
    }, INJECT_THROTTLE_MS);
}

function startObserver() {
    if (observer) return;
    if (typeof ResizeObserver !== 'undefined') {
        // 让浏览器在布局完成后通知旧入口隐藏，流式输出期间只检查节点关系。
        buttonSizeObserver = new ResizeObserver(entries => {
            if (entries.some(({ target, contentRect }) =>
                target === currentButton && !contentRect.width && !contentRect.height
            )) {
                currentComposerRoot = null;
                currentButtonContainer = null;
                scheduleTryInject();
            }
        });
    }
    observer = new MutationObserver((mutations) => {
        if (
            currentButton?.isConnected &&
            currentComposer?.isConnected &&
            currentButtonContainer?.isConnected &&
            currentButtonContainer.contains(currentButton)
        ) {
            return;
        }
        const shouldCheck = mutations.some((m) => m.type === 'childList' && (m.addedNodes.length > 0 || m.removedNodes.length > 0));
        if (shouldCheck) {
            scheduleTryInject();
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    // Chat / Spark 等 SPA 路由切换时主动复核输入区，避免旧容器被隐藏但仍连接时漏注入。
    navController?.abort();
    navController = new AbortController();
    const { signal } = navController;
    window.addEventListener('popstate', scheduleTryInject, { signal });
    const nav = (window as Window & { navigation?: EventTarget }).navigation;
    nav?.addEventListener?.('currententrychange', scheduleTryInject, { signal });
}

function tryInject() {
    const composer = findComposer();
    if (!composer) {
        currentComposer = null;
        currentComposerRoot = null;
        currentButtonContainer = null;
        return;
    }
    const root = findComposerRoot(composer);
    let hiddenReusableButton: HTMLElement | null = null;
    if (currentButton && document.body.contains(currentButton)) {
        const sameComposerSiblingHost =
            currentComposer === composer &&
            Boolean(currentButtonContainer?.isConnected && currentButtonContainer.contains(currentButton)) &&
            isNearComposer(currentButton, composer);
        const inValidRoot =
            (root.contains(currentButton) || sameComposerSiblingHost) &&
            !currentButton.closest('chat-spark-toggle, gem-segmented-button-row, gem-segmented-button, gem-segmented-button-group, [role="tablist"]');
        if (inValidRoot) {
            const buttonRect = currentButton.getBoundingClientRect();
            if (buttonRect.width > 0 && buttonRect.height > 0) {
                currentComposer = composer;
                currentComposerRoot = root;
                return;
            }
            // 同输入区内工具栏暂时隐藏时暂留旧按钮，仅在确认存在新的可见锚点后替换。
            hiddenReusableButton = currentButton;
        } else {
            // Gemini 可能保留旧节点但把输入区换走，避免入口留在模式切换或旧输入区中。
            buttonSizeObserver?.disconnect();
            currentButton.remove();
            currentButton = null;
            currentComposer = null;
            currentComposerRoot = null;
            currentButtonContainer = null;
        }
    }

    const anchorButton = findToolsAnchorByText(composer) || findAnchorNearComposer(composer);
    if (!anchorButton) {
        return;
    }

    const composerRect = composer.getBoundingClientRect();
    const anchorRect = anchorButton.getBoundingClientRect();
    const anchorCenterX = anchorRect.left + anchorRect.width / 2;
    const composerMidX = composerRect.left + composerRect.width / 2;
    if (anchorCenterX > composerMidX + 16) {
        return;
    }

    const insertion = resolveInsertionTarget(composer, anchorButton);
    const targetContainer = insertion.container || root;
    if (!targetContainer) return;

    if (hiddenReusableButton) {
        buttonSizeObserver?.disconnect();
        hiddenReusableButton.remove();
        currentButton = null;
        currentComposer = null;
        currentComposerRoot = null;
        currentButtonContainer = null;
    }

    createAndInjectButton(targetContainer, insertion.sibling, anchorButton);
    currentComposer = composer;
    currentComposerRoot = root;
    currentButtonContainer = targetContainer;
}

function createAndInjectButton(container: HTMLElement, sibling: Element, anchorButton: HTMLElement) {
    const siblingEl = sibling as HTMLElement;
    const pickStyleSource = (): HTMLElement => {
        const anchorRect = anchorButton.getBoundingClientRect();
        if (anchorRect.height >= 28 && anchorRect.height <= 48) {
            return anchorButton;
        }
        const candidates = Array.from(container.querySelectorAll<HTMLElement>('button, div[role="button"]'))
            .filter((el) => el !== siblingEl && !el.hasAttribute(PROMPT_BTN_ATTR));
        const iconClassCandidates = candidates.filter((el) => /\bicon-button\b/.test(el.className));
        const pool = iconClassCandidates.length ? iconClassCandidates : candidates;
        if (!pool.length) return siblingEl;

        const siblingRect = siblingEl.getBoundingClientRect();
        pool.sort((a, b) => {
            const aRect = a.getBoundingClientRect();
            const bRect = b.getBoundingClientRect();
            const ad = Math.abs(aRect.left - siblingRect.left);
            const bd = Math.abs(bRect.left - siblingRect.left);
            return ad - bd;
        });
        return pool[0] as HTMLElement;
    };

    const styleSource = pickStyleSource();
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = PROMPT_BTN_ID;
    btn.setAttribute(PROMPT_BTN_ATTR, 'true');
    btn.setAttribute('aria-label', 'Prompts');
    btn.setAttribute('title', 'Prompts');
    btn.className = 'gp-prompt-btn';

    // Force flex centering and standard sizing
    btn.style.setProperty('display', 'flex', 'important');
    btn.style.setProperty('align-items', 'center', 'important');
    btn.style.setProperty('justify-content', 'center', 'important');
    btn.style.setProperty('margin', '0', 'important');
    btn.style.setProperty('cursor', 'pointer', 'important');
    btn.style.setProperty('flex', '0 0 auto', 'important');
    btn.style.setProperty('padding', '0', 'important');
    btn.style.setProperty('gap', '0', 'important');

    // Copy computed styles for width/height and force circular icon button
    const computed = window.getComputedStyle(styleSource);
    const parsedHeight = Number.parseFloat(computed.height || '');
    const iconButtonSize = Number.isFinite(parsedHeight) && parsedHeight > 0
        ? Math.max(32, Math.min(44, Math.round(parsedHeight)))
        : 40;
    const width = `${iconButtonSize}px`;
    const height = `${iconButtonSize}px`;
    const svgSize = iconButtonSize <= 34 ? 17 : 19;

    btn.style.setProperty('width', width, 'important');
    btn.style.setProperty('height', height, 'important');
    btn.style.setProperty('min-width', width, 'important');
    btn.style.setProperty('min-height', height, 'important');
    btn.style.setProperty('max-width', width, 'important');
    btn.style.setProperty('max-height', height, 'important');
    btn.style.setProperty('border-radius', CIRCLE_RADIUS, 'important');
    btn.style.setProperty('border', 'none', 'important');
    ensurePromptButtonStyle();

    // Create our icon
    const iconSpan = document.createElement('span');
    iconSpan.style.display = 'flex';
    iconSpan.style.alignItems = 'center';
    iconSpan.style.justifyContent = 'center';
    iconSpan.style.width = `${svgSize}px`;
    iconSpan.style.height = `${svgSize}px`;
    iconSpan.style.flex = `0 0 ${svgSize}px`;

    // Check if source had a specific icon class we might want to mimic (size-wise)
    // but honestly, we forced the button to flex centered, so just inserting our SVG/Icon is safest.

    // 每次注入生成独立实例 ID，避免 Duotone 蒙版与裁切路径在短时重注窗口冲突。
    iconSpan.innerHTML = renderUiIcon('stickyNotes', svgSize).trim();

    btn.appendChild(iconSpan);

    btn.style.opacity = '1';

    // 保留鼠标打开前 composer 的选区，键盘打开时仍可聚焦按钮。
    btn.addEventListener('mousedown', (event) => {
        if (event.button === 0 && findComposer()?.contains(document.activeElement)) event.preventDefault();
    });
    btn.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        onClickHandler?.();
    };

    sibling.insertAdjacentElement('afterend', btn);
    if (!container.contains(btn)) {
        container.appendChild(btn);
    }
    buttonSizeObserver?.disconnect();
    currentButton = btn;
    buttonSizeObserver?.observe(btn);
}

