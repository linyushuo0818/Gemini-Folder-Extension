import { getConversationId } from '../dom/anchors';

export interface ConversationTurn {
  role: 'user' | 'assistant';
  markdown: string;
  plainText: string;
}

const EXCLUDED_SELECTOR = [
  '[data-gp-rf-ui]',
  '#gemini-projects-host',
  '#gemini-projects-overlay',
  '#gp-overlay-layer',
  '#gp-prompt-picker-root',
  '#gp-outline-host',
  '#gp-command-palette-host',
  '#gp-slash-commands-host',
  'button',
  'mat-icon',
  'svg',
  'script',
  'style',
  'noscript'
].join(', ');

const USER_TURN_SELECTORS = [
  'main user-query',
  'main [data-message-author-role="user"]'
];

const MODEL_TURN_SELECTORS = [
  'main model-response',
  'main [data-message-author-role="assistant"]',
  'main [data-message-author-role="model"]'
];

function cleanInlineText(text: string): string {
  return text.replace(/\u200B|\uFEFF/g, '');
}

function detectCodeLanguage(codeEl: HTMLElement): string {
  const classNames = `${codeEl.className || ''} ${codeEl.parentElement?.className || ''}`;
  const match = /\blanguage-([a-z0-9_+-]+)\b/i.exec(classNames) || /\blang-([a-z0-9_+-]+)\b/i.exec(classNames);
  if (match?.[1]) return match[1].toLowerCase();

  const codeBlock = codeEl.closest('code-block, .code-block');
  const headerLabel = codeBlock?.querySelector<HTMLElement>('.code-block-decoration span, .code-block-decoration');
  const label = (headerLabel?.textContent || '').trim().toLowerCase();
  if (label && /^[a-z0-9_+#.-]{1,24}$/.test(label) && label !== 'copy' && label !== 'code') {
    return label;
  }
  return '';
}

function serializeChildren(node: Node, listDepth: number): string {
  let out = '';
  for (const child of Array.from(node.childNodes)) {
    out += serializeNode(child, listDepth);
  }
  return out;
}

function serializeTable(table: HTMLTableElement): string {
  const rows = Array.from(table.querySelectorAll('tr'));
  if (!rows.length) return '';
  const matrix = rows.map((tr) =>
    Array.from(tr.children)
      .filter((cell) => cell.tagName === 'TH' || cell.tagName === 'TD')
      .map((cell) => serializeChildren(cell, 0).replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|'))
  ).filter((row) => row.length > 0);
  if (!matrix.length) return '';

  const colCount = Math.max(...matrix.map((row) => row.length));
  const pad = (row: string[]) => Array.from({ length: colCount }, (_, idx) => row[idx] ?? '');
  const header = pad(matrix[0]);
  const divider = Array.from({ length: colCount }, () => '---');
  const body = matrix.slice(1).map(pad);
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${divider.join(' | ')} |`,
    ...body.map((row) => `| ${row.join(' | ')} |`)
  ];
  return `\n\n${lines.join('\n')}\n\n`;
}

function serializeList(list: HTMLElement, ordered: boolean, depth: number): string {
  const items = Array.from(list.children).filter((child): child is HTMLElement => child.tagName === 'LI');
  if (!items.length) return '';
  const indent = '  '.repeat(depth);
  const lines: string[] = [];
  items.forEach((li, index) => {
    const bullet = ordered ? `${index + 1}. ` : '- ';
    const raw = serializeChildren(li, depth + 1).trim();
    if (!raw) return;
    const subLines = raw.split('\n');
    const first = `${indent}${bullet}${subLines[0]}`;
    const rest = subLines.slice(1).map((line) => (line.trim() ? `${indent}  ${line}` : '')).join('\n');
    lines.push(rest ? `${first}\n${rest}` : first);
  });
  return depth === 0 ? `\n\n${lines.join('\n')}\n\n` : `\n${lines.join('\n')}`;
}

function serializeNode(node: Node, listDepth: number): string {
  if (node.nodeType === 3) {
    return cleanInlineText(node.nodeValue || '');
  }
  if (node.nodeType !== 1) return '';
  const el = node as HTMLElement;
  if (el.matches(EXCLUDED_SELECTOR)) return '';
  if (el.getAttribute('aria-hidden') === 'true' && !el.querySelector('code, pre')) return '';

  const tag = el.tagName.toUpperCase();
  if (tag === 'BR') return '\n';
  if (tag === 'HR') return '\n\n---\n\n';

  if (tag === 'PRE') {
    const codeEl = el.querySelector<HTMLElement>('code') || el;
    const lang = detectCodeLanguage(codeEl);
    const codeText = cleanInlineText(codeEl.textContent || '').replace(/\n$/, '');
    const fence = codeText.includes('```') ? '~~~~' : '```';
    return `\n\n${fence}${lang}\n${codeText}\n${fence}\n\n`;
  }

  if (tag === 'CODE') {
    if (el.closest('pre')) return cleanInlineText(el.textContent || '');
    const text = cleanInlineText(el.textContent || '').trim();
    if (!text) return '';
    return text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``;
  }

  if (/^H[1-6]$/.test(tag)) {
    const level = Number(tag.slice(1));
    const text = serializeChildren(el, listDepth).replace(/\s+/g, ' ').trim();
    return text ? `\n\n${'#'.repeat(level)} ${text}\n\n` : '';
  }

  if (tag === 'STRONG' || tag === 'B') {
    const text = serializeChildren(el, listDepth).trim();
    return text ? `**${text}**` : '';
  }

  if (tag === 'EM' || tag === 'I') {
    const text = serializeChildren(el, listDepth).trim();
    return text ? `*${text}*` : '';
  }

  if (tag === 'DEL' || tag === 'S') {
    const text = serializeChildren(el, listDepth).trim();
    return text ? `~~${text}~~` : '';
  }

  if (tag === 'A') {
    const href = el.getAttribute('href') || '';
    const label = serializeChildren(el, listDepth).replace(/\s+/g, ' ').trim();
    if (!label) return '';
    if (!href || href.startsWith('javascript:')) return label;
    return `[${label}](${href})`;
  }

  if (tag === 'BLOCKQUOTE') {
    const text = serializeChildren(el, listDepth).trim();
    if (!text) return '';
    const quoted = text.split('\n').map((line) => `> ${line}`).join('\n');
    return `\n\n${quoted}\n\n`;
  }

  if (tag === 'UL') return serializeList(el, false, listDepth);
  if (tag === 'OL') return serializeList(el, true, listDepth);
  if (tag === 'TABLE') return serializeTable(el as HTMLTableElement);

  if (tag === 'P' || tag === 'SECTION' || tag === 'ARTICLE') {
    const text = serializeChildren(el, listDepth).trim();
    return text ? `\n\n${text}\n\n` : '';
  }

  return serializeChildren(el, listDepth);
}

export function htmlElementToMarkdown(root: HTMLElement): string {
  const raw = serializeChildren(root, 0);
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function deduplicateOutermost(elements: HTMLElement[]): HTMLElement[] {
  const unique = Array.from(new Set(elements));
  return unique.filter((node) => !unique.some((other) => other !== node && other.contains(node)));
}

function pickTurnContentElement(root: HTMLElement, role: 'user' | 'assistant'): HTMLElement {
  if (role === 'assistant') {
    return (
      root.querySelector<HTMLElement>('.markdown, [class*="markdown"], [class*="response-content"], [class*="message-content"]') ||
      root
    );
  }
  return (
    root.querySelector<HTMLElement>('.query-text, [class*="query-text"], [class*="user-query-text"], p') ||
    root
  );
}

export function extractCurrentConversationTurns(doc: ParentNode = document): ConversationTurn[] {
  const userRoots = deduplicateOutermost(
    USER_TURN_SELECTORS.flatMap((selector) => Array.from(doc.querySelectorAll<HTMLElement>(selector)))
  );
  const modelRoots = deduplicateOutermost(
    MODEL_TURN_SELECTORS.flatMap((selector) => Array.from(doc.querySelectorAll<HTMLElement>(selector)))
  );

  const tagged: Array<{ role: 'user' | 'assistant'; el: HTMLElement }> = [
    ...userRoots.map((el) => ({ role: 'user' as const, el })),
    ...modelRoots.map((el) => ({ role: 'assistant' as const, el }))
  ];

  tagged.sort((a, b) => {
    if (a.el === b.el) return 0;
    const pos = a.el.compareDocumentPosition(b.el);
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
    if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    return 0;
  });

  const turns: ConversationTurn[] = [];
  for (const item of tagged) {
    const contentEl = pickTurnContentElement(item.el, item.role);
    const markdown = htmlElementToMarkdown(contentEl);
    const plainText = cleanInlineText(contentEl.textContent || '').replace(/\s+/g, ' ').trim();
    if (!markdown && !plainText) continue;
    turns.push({
      role: item.role,
      markdown: markdown || plainText,
      plainText: plainText || markdown
    });
  }
  return turns;
}

export function buildMarkdownFilename(title: string, date = new Date()): string {
  const slug = (title || 'gemini-conversation')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'gemini-conversation';
  const stamp = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  return `${slug}-${stamp}.md`;
}

export function formatConversationMarkdown(
  title: string,
  turns: readonly ConversationTurn[],
  url?: string,
  exportedAt = new Date()
): string {
  const safeTitle = (title || '').trim() || 'Gemini Conversation';
  const lines: string[] = [`# ${safeTitle}`];
  const metaParts: string[] = [`Exported: ${exportedAt.toISOString()}`];
  if (url) metaParts.push(`Source: ${url}`);
  lines.push('', `> ${metaParts.join(' · ')}`);

  turns.forEach((turn, idx) => {
    const heading = turn.role === 'user' ? `## You (${Math.floor(idx / 2) + 1})` : '## Gemini';
    lines.push('', heading, '', turn.markdown.trim());
  });

  return `${lines.join('\n')}\n`;
}

function resolveConversationTitle(titleHint?: string): string {
  const hint = (titleHint || '').trim();
  if (hint) return hint;
  const docTitle = (document.title || '').replace(/\s*[-–—|]\s*Google\s*Gemini\s*$/i, '').replace(/^Gemini\s*$/i, '').trim();
  if (docTitle) return docTitle;
  const id = getConversationId(window.location.href);
  return id ? `Gemini Chat ${id.slice(0, 8)}` : 'Gemini Conversation';
}

export function downloadCurrentConversationMarkdown(titleHint?: string): {
  ok: boolean;
  filename?: string;
  turnCount: number;
  error?: string;
} {
  const turns = extractCurrentConversationTurns(document);
  if (!turns.length) {
    return { ok: false, turnCount: 0, error: 'No conversation messages found on this page.' };
  }
  const title = resolveConversationTitle(titleHint);
  const markdown = formatConversationMarkdown(title, turns, window.location.href);
  const filename = buildMarkdownFilename(title);
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return { ok: true, filename, turnCount: turns.length };
}

export async function copyCurrentConversationMarkdown(titleHint?: string): Promise<{
  ok: boolean;
  turnCount: number;
  error?: string;
}> {
  const turns = extractCurrentConversationTurns(document);
  if (!turns.length) {
    return { ok: false, turnCount: 0, error: 'No conversation messages found on this page.' };
  }
  const title = resolveConversationTitle(titleHint);
  const markdown = formatConversationMarkdown(title, turns, window.location.href);
  try {
    await navigator.clipboard.writeText(markdown);
    return { ok: true, turnCount: turns.length };
  } catch {
    return { ok: false, turnCount: turns.length, error: 'Could not write to clipboard.' };
  }
}
