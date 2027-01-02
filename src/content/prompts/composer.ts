const COMPOSER_SELECTOR = [
  '[data-test-id="prompt-input"]',
  '[data-lexical-editor="true"]',
  'rich-textarea [contenteditable="true"]',
  'div[contenteditable="true"][role="textbox"]',
  'rich-textarea textarea',
  'input-area textarea',
  'textarea[aria-label*="Message"]',
  'textarea[placeholder*="Ask"]'
].join(', ');

const LEXICAL_EDITOR_SELECTOR = '[data-lexical-editor="true"]';
const COMPOSER_ROOT_SELECTOR = 'input-area-v2, [data-node-type="input-area"], .input-area, form';
const COMPOSER_TOOLBAR_CONTROL_SELECTOR = 'button, [role="button"], [mat-icon-button], [mat-button]';
const COMPOSER_LAYOUT_BOUNDARY_SELECTOR =
  'model-response, user-query, [data-message-author-role], article.markdown, chat-spark-toggle, nav, aside, bard-sidenav, [role="navigation"], [role="complementary"], main, [role="main"]';
const MAX_COMPOSER_ROOT_DEPTH = 5;
const MAX_COMPOSER_WRAPPER_HEIGHT_DELTA = 180;
const MAX_COMPOSER_WRAPPER_HEIGHT_FALLBACK = 480;
const MAX_COMPOSER_WRAPPER_BUTTON_COUNT = 16;
const MAX_COMPOSER_TOOLBAR_CONTROL_HEIGHT = 96;

const EXCLUDED_COMPOSER_ANCESTOR =
  '#gp-prompt-picker-root, #gp-quick-search-root, #gp-conversation-outline-root, #gemini-projects-host, #gemini-projects-overlay, bard-sidenav, nav, aside, [role="navigation"], [role="complementary"]';

function isLexicalElement(el: HTMLElement): boolean {
  const value = el.getAttribute('data-lexical-editor');
  return value === 'true' || value === '';
}

export function findLexicalEditor(composer: HTMLElement): HTMLElement | null {
  if (isLexicalElement(composer)) return composer;
  return composer.querySelector<HTMLElement>(LEXICAL_EDITOR_SELECTOR);
}

function isForbiddenComposerRoot(el: HTMLElement): boolean {
  if (el === document.body || el === document.documentElement) return true;
  const tag = el.tagName.toLowerCase();
  if (tag === 'main' || tag === 'body' || tag === 'html') return true;
  if ((el.getAttribute('role') || '').trim().toLowerCase() === 'main') return true;
  return el.matches(EXCLUDED_COMPOSER_ANCESTOR);
}

export function findComposerRoot(composer: HTMLElement): HTMLElement {
  const knownRoot = composer.closest<HTMLElement>(COMPOSER_ROOT_SELECTOR);
  if (knownRoot) return knownRoot;

  const composerRect = composer.getBoundingClientRect();
  const viewportHeight = typeof window !== 'undefined' ? window.innerHeight || 0 : 0;
  const heightLimitBase = composerRect.height > 0
    ? Math.min(Math.max(composerRect.height + MAX_COMPOSER_WRAPPER_HEIGHT_DELTA, 260), MAX_COMPOSER_WRAPPER_HEIGHT_FALLBACK)
    : MAX_COMPOSER_WRAPPER_HEIGHT_FALLBACK;
  const maxWrapperHeight = viewportHeight > 0
    ? Math.min(heightLimitBase, Math.max(260, Math.floor(viewportHeight * 0.65)))
    : heightLimitBase;

  // Base UI 可能无 <form> 且输入行内带内联按钮；在有界深度内选覆盖更多工具栏控件的最紧凑卡片容器。
  let current: HTMLElement | null = composer;
  let bestRoot: HTMLElement | null = null;
  let bestControlCount = 0;
  for (let depth = 0; depth < MAX_COMPOSER_ROOT_DEPTH; depth += 1) {
    const parent: HTMLElement | null = current?.parentElement ?? null;
    if (!parent || isForbiddenComposerRoot(parent)) break;
    if (parent.querySelector(COMPOSER_LAYOUT_BOUNDARY_SELECTOR)) break;

    const parentRect = parent.getBoundingClientRect();
    if (parentRect.height > 0 && parentRect.height > maxWrapperHeight) break;

    const display = typeof getComputedStyle === 'function' ? getComputedStyle(parent).display : '';
    if (display !== 'contents') {
      const externalControls = Array.from(parent.querySelectorAll<HTMLElement>(COMPOSER_TOOLBAR_CONTROL_SELECTOR))
        .filter((ctrl) => !composer.contains(ctrl) && !ctrl.hasAttribute('data-gp-prompt-btn'));
      if (externalControls.length > MAX_COMPOSER_WRAPPER_BUTTON_COUNT) break;
      const hasCompactControl = externalControls.some((ctrl) => {
        const ctrlRect = ctrl.getBoundingClientRect();
        return ctrlRect.height === 0 || ctrlRect.height <= MAX_COMPOSER_TOOLBAR_CONTROL_HEIGHT;
      });
      if (hasCompactControl && externalControls.length > bestControlCount) {
        bestRoot = parent;
        bestControlCount = externalControls.length;
      }
    }

    current = parent;
  }

  return bestRoot ?? composer;
}

export function findComposer(): HTMLElement | null {
  const composers = Array.from(document.querySelectorAll<HTMLElement>(COMPOSER_SELECTOR))
    .filter((editor) => {
      if (editor.closest(EXCLUDED_COMPOSER_ANCESTOR)) return false;
      const rect = editor.getBoundingClientRect();
      const style = getComputedStyle(editor);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    });
  return composers.find((editor) => editor.contains(document.activeElement)) ?? composers[0] ?? null;
}

export function getComposerPlainText(composer: HTMLElement): string {
  return composer instanceof HTMLTextAreaElement
    ? composer.value
    : (composer.innerText || '').replace(/[\u200B\uFEFF]/g, '');
}

export interface ComposerSession {
  composer: HTMLElement;
  url: string;
  draft: string;
  range: Range | null;
  textareaSelection: [start: number, end: number] | null;
  slash: boolean;
}

function draftOf(composer: HTMLElement): string {
  return composer instanceof HTMLTextAreaElement ? composer.value : composer.innerHTML;
}

export function captureComposer(composer: HTMLElement, slash = false): ComposerSession {
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  return {
    composer,
    url: location.href,
    draft: draftOf(composer),
    range: range && composer.contains(range.commonAncestorContainer) ? range.cloneRange() : null,
    textareaSelection: composer instanceof HTMLTextAreaElement
      ? [composer.selectionStart, composer.selectionEnd] : null,
    slash
  };
}

export function isCurrentComposer(session: ComposerSession): boolean {
  return session.url === location.href && findComposer() === session.composer;
}

export function restoreComposerFocus(session: ComposerSession): boolean {
  if (!isCurrentComposer(session)) return false;
  const { composer, textareaSelection, range } = session;
  const lexicalTarget = findLexicalEditor(composer);
  const focusTarget = lexicalTarget ?? composer;
  focusTarget.focus({ preventScroll: true });
  if (draftOf(composer) !== session.draft) return false;

  if (composer instanceof HTMLTextAreaElement && textareaSelection) {
    composer.setSelectionRange(...textareaSelection);
  } else {
    const selection = window.getSelection();
    if (!selection) return false;
    const currentRange = range && composer.contains(range.commonAncestorContainer) && range.cloneRange();
    const target = currentRange || document.createRange();
    if (!currentRange) {
      target.selectNodeContents(focusTarget);
      target.collapse(false);
    }
    selection.removeAllRanges();
    selection.addRange(target);
  }
  return true;
}

const PLACEHOLDER_RE = /\{\{[^{}\r\n]+\}\}/;
const PLACEHOLDER_EXACT_RE = /^\{\{[^{}\r\n]+\}\}$/;
const PLACEHOLDER_SPLIT_RE = /(\{\{[^{}\r\n]+\}\})/g;

export function tokenizePromptPreview(content: string): Array<{ text: string; isVariable: boolean }> {
  // 先在原文上切分占位符，避免换行被压平后误高亮跨行 {{...}}（与 insertPrompt 保持一致）。
  const rawParts = content.split(PLACEHOLDER_SPLIT_RE).filter(Boolean);
  const tokens: Array<{ text: string; isVariable: boolean }> = [];
  for (const part of rawParts) {
    if (PLACEHOLDER_EXACT_RE.test(part)) {
      tokens.push({ text: part, isVariable: true });
      continue;
    }
    const normalized = part.replace(/\s+/g, ' ');
    const prev = tokens[tokens.length - 1];
    if (prev && !prev.isVariable) {
      prev.text = (prev.text + normalized).replace(/\s+/g, ' ');
    } else {
      tokens.push({ text: normalized, isVariable: false });
    }
  }
  while (tokens.length > 0 && !tokens[0].isVariable) {
    tokens[0].text = tokens[0].text.trimStart();
    if (!tokens[0].text) tokens.shift();
    else break;
  }
  while (tokens.length > 0 && !tokens[tokens.length - 1].isVariable) {
    tokens[tokens.length - 1].text = tokens[tokens.length - 1].text.trimEnd();
    if (!tokens[tokens.length - 1].text) tokens.pop();
    else break;
  }
  return tokens;
}

function dispatchLexicalPaste(composer: HTMLElement, text: string): boolean {
  if (typeof ClipboardEvent === 'undefined' || typeof DataTransfer === 'undefined') return false;
  try {
    document.dispatchEvent(new Event('selectionchange'));
    const dataTransfer = new DataTransfer();
    dataTransfer.setData('text/plain', text);
    const pasteEvent = new ClipboardEvent('paste', {
      clipboardData: dataTransfer,
      bubbles: true,
      cancelable: true
    });
    composer.dispatchEvent(pasteEvent);
    return pasteEvent.defaultPrevented;
  } catch {
    return false;
  }
}

export function insertPrompt(session: ComposerSession, text: string): boolean {
  if (!restoreComposerFocus(session)) return false;
  const { composer } = session;
  const lexicalTarget = findLexicalEditor(composer);
  const isLexical = lexicalTarget !== null;
  const textRoot = lexicalTarget ?? composer;
  const selection = window.getSelection();
  if (session.slash && getComposerPlainText(composer).trim() === '/') {
    if (composer instanceof HTMLTextAreaElement) {
      composer.select();
    } else if (selection) {
      const range = document.createRange();
      range.selectNodeContents(textRoot);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }

  const start = composer instanceof HTMLTextAreaElement
    ? composer.selectionStart
    : (textBeforeSelection(textRoot) ?? (textRoot !== composer ? textBeforeSelection(composer) : null));
  if (start === null) return false;

  // 新版 Gemini 输入框基于 Lexical：execCommand('insertText') 会吞掉换行符，走 paste 事件可同步保留多行段落。
  const inserted = lexicalTarget
    ? dispatchLexicalPaste(lexicalTarget, text) || document.execCommand('insertText', false, text)
    : document.execCommand('insertText', false, text);
  if (!inserted) return false;

  const placeholder = PLACEHOLDER_RE.exec(text);
  if (placeholder) {
    if (composer instanceof HTMLTextAreaElement) {
      composer.setSelectionRange(start + placeholder.index, start + placeholder.index + placeholder[0].length);
    } else {
      // execCommand 与 Lexical 段落对换行使用块节点，Range.toString() 只计入文本节点的字符。
      const insertedPrefix = text.slice(0, placeholder.index).replace(/[\r\n]/g, '');
      selectTextAt(textRoot, start + insertedPrefix.length, placeholder[0]);
      if (isLexical) document.dispatchEvent(new Event('selectionchange'));
    }
  }
  return true;
}

function textBeforeSelection(composer: HTMLElement): number | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!composer.contains(range.commonAncestorContainer)) return null;
  const prefix = document.createRange();
  prefix.selectNodeContents(composer);
  prefix.setEnd(range.startContainer, range.startOffset);
  return prefix.toString().length;
}

function selectTextAt(composer: HTMLElement, start: number, text: string) {
  const range = document.createRange();
  const walker = document.createTreeWalker(composer, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const end = offset + (node.nodeValue?.length ?? 0);
    if (!started && start < end) {
      range.setStart(node, start - offset);
      started = true;
    }
    if (started && start + text.length <= end) {
      range.setEnd(node, start + text.length - offset);
      const selection = window.getSelection();
      if (range.toString() === text && selection) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
      return;
    }
    offset = end;
  }
}

export const PROMPT_PICKER_MARGIN = 12;
export const PROMPT_PICKER_GAP = 10;
// 紧凑工具栏、列表留白和一条完整提示词所需的空间。
export const MIN_PROMPT_PICKER_SIDE_HEIGHT = 132;

export function computePromptPickerPlacement(input: {
  anchorTop: number;
  anchorBottom: number;
  desiredHeight: number;
  viewportHeight: number;
  margin?: number;
  gap?: number;
}): { placeAbove: boolean; maxHeight: number; height: number; top: number } {
  const margin = input.margin ?? PROMPT_PICKER_MARGIN;
  const gap = input.gap ?? PROMPT_PICKER_GAP;
  const above = Math.max(0, Math.floor(input.anchorTop - gap - margin));
  const below = Math.max(0, Math.floor(input.viewportHeight - input.anchorBottom - gap - margin));
  const placeAbove = below < input.desiredHeight && above > below;
  const sideSpace = placeAbove ? above : below;

  // 单侧空间足以容纳完整卡片或至少一条候选项时收紧高度并启用列表滚动，避免列表区被压近 0px。
  if (input.desiredHeight <= sideSpace || sideSpace >= MIN_PROMPT_PICKER_SIDE_HEIGHT) {
    const height = Math.min(input.desiredHeight, sideSpace);
    const top = Math.round(placeAbove ? input.anchorTop - gap - height : input.anchorBottom + gap);
    return { placeAbove, maxHeight: sideSpace, height, top };
  }

  const maxHeight = Math.max(0, Math.floor(input.viewportHeight - margin * 2));
  const height = Math.min(input.desiredHeight, maxHeight);
  const anchoredTop = placeAbove ? input.anchorTop - gap - height : input.anchorBottom + gap;
  const top = Math.round(Math.max(margin, Math.min(anchoredTop, input.viewportHeight - margin - height)));
  return { placeAbove, maxHeight, height, top };
}
