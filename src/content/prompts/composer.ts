const COMPOSER_SELECTOR = [
  '[data-test-id="prompt-input"]',
  'rich-textarea [contenteditable="true"]',
  'div[contenteditable="true"][role="textbox"]',
  'rich-textarea textarea',
  'input-area textarea',
  'textarea[aria-label*="Message"]',
  'textarea[placeholder*="Ask"]'
].join(', ');

const EXCLUDED_COMPOSER_ANCESTOR =
  '#gp-prompt-picker-root, #gemini-projects-host, #gemini-projects-overlay, bard-sidenav, nav, aside, [role="navigation"], [role="complementary"]';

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
  composer.focus({ preventScroll: true });
  if (draftOf(composer) !== session.draft) return false;

  if (composer instanceof HTMLTextAreaElement && textareaSelection) {
    composer.setSelectionRange(...textareaSelection);
  } else {
    const selection = window.getSelection();
    if (!selection) return false;
    const currentRange = range && composer.contains(range.commonAncestorContainer) && range.cloneRange();
    const target = currentRange || document.createRange();
    if (!currentRange) {
      target.selectNodeContents(composer);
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
  const selection = window.getSelection();
  if (session.slash && getComposerPlainText(composer).trim() === '/') {
    if (composer instanceof HTMLTextAreaElement) {
      composer.select();
    } else if (selection) {
      const range = document.createRange();
      range.selectNodeContents(composer);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }

  const start = composer instanceof HTMLTextAreaElement ? composer.selectionStart : textBeforeSelection(composer);
  if (start === null) return false;

  const isLexical = composer.hasAttribute('data-lexical-editor');
  // 新版 Gemini 输入框基于 Lexical：execCommand('insertText') 会吞掉换行符，走 paste 事件可同步保留多行段落。
  const inserted = isLexical
    ? dispatchLexicalPaste(composer, text) || document.execCommand('insertText', false, text)
    : document.execCommand('insertText', false, text);
  if (!inserted) return false;

  const placeholder = PLACEHOLDER_RE.exec(text);
  if (placeholder) {
    if (composer instanceof HTMLTextAreaElement) {
      composer.setSelectionRange(start + placeholder.index, start + placeholder.index + placeholder[0].length);
    } else {
      // execCommand 与 Lexical 段落对换行使用块节点，Range.toString() 只计入文本节点的字符。
      const insertedPrefix = text.slice(0, placeholder.index).replace(/[\r\n]/g, '');
      selectTextAt(composer, start + insertedPrefix.length, placeholder[0]);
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
export const MIN_PROMPT_PICKER_SIDE_HEIGHT = 250;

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
  const placeAbove = input.desiredHeight <= above || above >= below;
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
