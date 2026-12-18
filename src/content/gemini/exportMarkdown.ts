import { getConversationId } from '../dom/anchors';
import { buildZipArchive, triggerBrowserDownload, type ZipEntry } from './zipBuilder';

export interface ExportedImage {
  token: string;
  alt: string;
  src: string;
  relativePath: string;
  mimeType?: string;
  bytes?: Uint8Array;
  dataUrl?: string;
  element?: HTMLImageElement;
}

export interface ConversationTurn {
  role: 'user' | 'assistant';
  markdown: string;
  plainText: string;
  images?: ExportedImage[];
}

export interface ConversationSnapshot {
  conversationId: string | null;
  title: string;
  url: string;
  exportedAt: Date;
  turns: ConversationTurn[];
  images: ExportedImage[];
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
  '#gp-batch-export-host',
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

function isExportableImageElement(img: HTMLImageElement): boolean {
  const src = (img.currentSrc || img.getAttribute('src') || '').trim();
  if (!src || src.startsWith('javascript:')) return false;
  if (src.startsWith('data:image/svg+xml') && (img.width <= 32 || img.height <= 32)) return false;

  const alt = (img.getAttribute('alt') || '').trim().toLowerCase();
  const className = (img.className || '').toLowerCase();
  if (
    alt.includes('profile picture') ||
    alt.includes('avatar') ||
    alt === 'gemini' ||
    className.includes('avatar') ||
    className.includes('profile-image') ||
    className.includes('gb_')
  ) {
    return false;
  }

  // Skip tiny UI icons when dimensions are known
  const w = img.naturalWidth || img.width || 0;
  const h = img.naturalHeight || img.height || 0;
  if (w > 0 && h > 0 && w < 36 && h < 36) return false;

  return true;
}

export function extensionFromMimeType(mimeType?: string, fallbackUrl?: string): string {
  const mime = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (mime === 'image/png') return 'png';
  if (mime === 'image/jpeg' || mime === 'image/jpg') return 'jpg';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/gif') return 'gif';
  if (mime === 'image/svg+xml') return 'svg';
  if (mime === 'image/avif') return 'avif';
  if (fallbackUrl) {
    const clean = fallbackUrl.split('?')[0].split('#')[0];
    const match = /\.(png|jpe?g|webp|gif|svg|avif)$/i.exec(clean);
    if (match?.[1]) {
      const ext = match[1].toLowerCase();
      return ext === 'jpeg' ? 'jpg' : ext;
    }
  }
  return 'png';
}

interface SerializeContext {
  images: ExportedImage[];
  bySrc: Map<string, ExportedImage>;
}

function registerImage(img: HTMLImageElement, ctx?: SerializeContext): ExportedImage | null {
  if (!isExportableImageElement(img)) return null;
  const src = (img.currentSrc || img.getAttribute('src') || '').trim();
  const alt = cleanInlineText(img.getAttribute('alt') || '').replace(/[\r\n]+/g, ' ').trim();
  if (!ctx) {
    return {
      token: src,
      alt: alt || 'Image',
      src,
      relativePath: src,
      element: img
    };
  }
  const existing = ctx.bySrc.get(src);
  if (existing) return existing;

  const index = ctx.images.length + 1;
  const ext = extensionFromMimeType(undefined, src);
  const entry: ExportedImage = {
    token: `gp-img://${index}`,
    alt: alt || `Image ${index}`,
    src,
    relativePath: `images/image-${String(index).padStart(2, '0')}.${ext}`,
    element: img
  };
  ctx.images.push(entry);
  ctx.bySrc.set(src, entry);
  return entry;
}

function serializeChildren(node: Node, listDepth: number, ctx?: SerializeContext): string {
  let out = '';
  for (const child of Array.from(node.childNodes)) {
    out += serializeNode(child, listDepth, ctx);
  }
  return out;
}

function serializeTable(table: HTMLTableElement, ctx?: SerializeContext): string {
  const rows = Array.from(table.querySelectorAll('tr'));
  if (!rows.length) return '';
  const matrix = rows.map((tr) =>
    Array.from(tr.children)
      .filter((cell) => cell.tagName === 'TH' || cell.tagName === 'TD')
      .map((cell) => serializeChildren(cell, 0, ctx).replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|'))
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

function serializeList(list: HTMLElement, ordered: boolean, depth: number, ctx?: SerializeContext): string {
  const items = Array.from(list.children).filter((child): child is HTMLElement => child.tagName === 'LI');
  if (!items.length) return '';
  const indent = '  '.repeat(depth);
  const lines: string[] = [];
  items.forEach((li, index) => {
    const bullet = ordered ? `${index + 1}. ` : '- ';
    const raw = serializeChildren(li, depth + 1, ctx).trim();
    if (!raw) return;
    const subLines = raw.split('\n');
    const first = `${indent}${bullet}${subLines[0]}`;
    const rest = subLines.slice(1).map((line) => (line.trim() ? `${indent}  ${line}` : '')).join('\n');
    lines.push(rest ? `${first}\n${rest}` : first);
  });
  return depth === 0 ? `\n\n${lines.join('\n')}\n\n` : `\n${lines.join('\n')}`;
}

function serializeNode(node: Node, listDepth: number, ctx?: SerializeContext): string {
  if (node.nodeType === 3) {
    return cleanInlineText(node.nodeValue || '');
  }
  if (node.nodeType !== 1) return '';
  const el = node as HTMLElement;
  if (el.matches(EXCLUDED_SELECTOR)) return '';
  if (el.getAttribute('aria-hidden') === 'true' && !el.querySelector('code, pre, img')) return '';

  const tag = el.tagName.toUpperCase();
  if (tag === 'BR') return '\n';
  if (tag === 'HR') return '\n\n---\n\n';

  if (tag === 'IMG') {
    const imgInfo = registerImage(el as HTMLImageElement, ctx);
    if (!imgInfo) return '';
    const safeAlt = imgInfo.alt.replace(/[\[\]]/g, '');
    return `\n\n![${safeAlt}](${imgInfo.token})\n\n`;
  }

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
    const text = serializeChildren(el, listDepth, ctx).replace(/\s+/g, ' ').trim();
    return text ? `\n\n${'#'.repeat(level)} ${text}\n\n` : '';
  }

  if (tag === 'STRONG' || tag === 'B') {
    const text = serializeChildren(el, listDepth, ctx).trim();
    return text ? `**${text}**` : '';
  }

  if (tag === 'EM' || tag === 'I') {
    const text = serializeChildren(el, listDepth, ctx).trim();
    return text ? `*${text}*` : '';
  }

  if (tag === 'DEL' || tag === 'S') {
    const text = serializeChildren(el, listDepth, ctx).trim();
    return text ? `~~${text}~~` : '';
  }

  if (tag === 'A') {
    const href = el.getAttribute('href') || '';
    const label = serializeChildren(el, listDepth, ctx).replace(/\s+/g, ' ').trim();
    if (!label) return '';
    if (!href || href.startsWith('javascript:')) return label;
    return `[${label}](${href})`;
  }

  if (tag === 'BLOCKQUOTE') {
    const text = serializeChildren(el, listDepth, ctx).trim();
    if (!text) return '';
    const quoted = text.split('\n').map((line) => `> ${line}`).join('\n');
    return `\n\n${quoted}\n\n`;
  }

  if (tag === 'UL') return serializeList(el, false, listDepth, ctx);
  if (tag === 'OL') return serializeList(el, true, listDepth, ctx);
  if (tag === 'TABLE') return serializeTable(el as HTMLTableElement, ctx);

  if (tag === 'P' || tag === 'SECTION' || tag === 'ARTICLE' || tag === 'FIGURE') {
    const text = serializeChildren(el, listDepth, ctx).trim();
    return text ? `\n\n${text}\n\n` : '';
  }

  return serializeChildren(el, listDepth, ctx);
}

export function htmlElementToMarkdown(root: HTMLElement, ctx?: SerializeContext): string {
  const raw = serializeChildren(root, 0, ctx);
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
  // For user turns, keep root if it contains attached images outside the text node
  if (root.querySelector('img')) {
    return root;
  }
  return (
    root.querySelector<HTMLElement>('.query-text, [class*="query-text"], [class*="user-query-text"], p') ||
    root
  );
}

export function extractCurrentConversationTurns(
  doc: ParentNode = document,
  ctx?: SerializeContext
): ConversationTurn[] {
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
    const beforeCount = ctx ? ctx.images.length : 0;
    const contentEl = pickTurnContentElement(item.el, item.role);
    const markdown = htmlElementToMarkdown(contentEl, ctx);
    const plainText = cleanInlineText(contentEl.textContent || '').replace(/\s+/g, ' ').trim();
    const turnImages = ctx ? ctx.images.slice(beforeCount) : [];
    if (!markdown && !plainText && turnImages.length === 0) continue;
    turns.push({
      role: item.role,
      markdown: markdown || plainText,
      plainText: plainText || markdown,
      images: turnImages
    });
  }
  return turns;
}

function decodeDataUrl(dataUrl: string): { bytes: Uint8Array; mimeType: string } | null {
  const match = /^data:([^;,]+)?(?:;charset=[^;,]+)?(;base64)?,(.*)$/i.exec(dataUrl);
  if (!match) return null;
  const mimeType = (match[1] || 'image/png').toLowerCase();
  const isBase64 = Boolean(match[2]);
  const payload = match[3] || '';
  try {
    if (isBase64) {
      const bin = atob(payload);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return { bytes, mimeType };
    }
    const decoded = decodeURIComponent(payload);
    return { bytes: new TextEncoder().encode(decoded), mimeType };
  } catch {
    return null;
  }
}

function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

async function resolveSingleImage(image: ExportedImage): Promise<void> {
  const src = image.src;
  if (src.startsWith('data:')) {
    const decoded = decodeDataUrl(src);
    if (decoded) {
      image.bytes = decoded.bytes;
      image.mimeType = decoded.mimeType;
      image.dataUrl = src;
    }
    return;
  }

  // 1. Try fetch (works for blob:, same-origin, and CORS-enabled Google CDN images)
  try {
    const response = await fetch(src, { credentials: 'include' });
    if (response.ok) {
      const blob = await response.blob();
      const buffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      if (bytes.length > 0) {
        const mimeType = (blob.type || 'image/png').split(';')[0].trim();
        image.bytes = bytes;
        image.mimeType = mimeType;
        image.dataUrl = bytesToDataUrl(bytes, mimeType);
        return;
      }
    }
  } catch {
    // Fall through to canvas capture
  }

  // 2. Try drawing the loaded <img> onto an offscreen canvas
  if (image.element && image.element.complete && image.element.naturalWidth > 0) {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = image.element.naturalWidth;
      canvas.height = image.element.naturalHeight;
      const ctx2d = canvas.getContext('2d');
      if (ctx2d) {
        ctx2d.drawImage(image.element, 0, 0);
        const dataUrl = canvas.toDataURL('image/png');
        const decoded = decodeDataUrl(dataUrl);
        if (decoded) {
          image.bytes = decoded.bytes;
          image.mimeType = decoded.mimeType;
          image.dataUrl = dataUrl;
          return;
        }
      }
    } catch {
      // Cross-origin tainted canvas — keep remote src fallback
    }
  }
}

export async function resolveConversationImages(images: ExportedImage[]): Promise<void> {
  await Promise.all(images.map((img) => resolveSingleImage(img)));
  images.forEach((img, idx) => {
    const ext = extensionFromMimeType(img.mimeType, img.src);
    img.relativePath = `images/image-${String(idx + 1).padStart(2, '0')}.${ext}`;
  });
}

export function rewriteImageTokens(
  markdown: string,
  images: readonly ExportedImage[],
  mode: 'local-or-remote' | 'remote-only' = 'local-or-remote',
  pathPrefix = ''
): string {
  let out = markdown;
  for (const img of images) {
    const target =
      mode === 'local-or-remote' && img.bytes && img.bytes.length > 0
        ? `${pathPrefix}${img.relativePath}`
        : img.src;
    out = out.split(img.token).join(target);
  }
  return out;
}

export function buildConversationBaseSlug(title: string, date = new Date()): string {
  const slug = (title || 'gemini-conversation')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'gemini-conversation';
  const stamp = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  return `${slug}-${stamp}`;
}

export function buildMarkdownFilename(title: string, date = new Date()): string {
  return `${buildConversationBaseSlug(title, date)}.md`;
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

  let userCount = 0;
  turns.forEach((turn) => {
    const heading = turn.role === 'user' ? `## You (${++userCount})` : '## Gemini';
    lines.push('', heading, '', turn.markdown.trim());
  });

  return `${lines.join('\n')}\n`;
}

export function resolveConversationTitle(titleHint?: string): string {
  const hint = (titleHint || '').trim();
  if (hint) return hint;
  const docTitle = (document.title || '')
    .replace(/\s*[-–—|]\s*Google\s*Gemini\s*$/i, '')
    .replace(/^Gemini\s*$/i, '')
    .trim();
  if (docTitle) return docTitle;
  const id = getConversationId(window.location.href);
  return id ? `Gemini Chat ${id.slice(0, 8)}` : 'Gemini Conversation';
}

export async function extractCurrentConversationSnapshot(
  titleHint?: string,
  doc: ParentNode = document
): Promise<ConversationSnapshot> {
  const ctx: SerializeContext = { images: [], bySrc: new Map() };
  const turns = extractCurrentConversationTurns(doc, ctx);
  if (ctx.images.length > 0) {
    await resolveConversationImages(ctx.images);
  }
  return {
    conversationId: getConversationId(window.location.href),
    title: resolveConversationTitle(titleHint),
    url: window.location.href,
    exportedAt: new Date(),
    turns,
    images: ctx.images
  };
}

export function buildConversationMarkdownPackage(
  snapshot: ConversationSnapshot,
  pathPrefix = ''
): {
  markdown: string;
  baseSlug: string;
  bundledImages: ExportedImage[];
  entries: ZipEntry[];
} {
  const baseSlug = buildConversationBaseSlug(snapshot.title, snapshot.exportedAt);
  const bundledImages = snapshot.images.filter((img) => Boolean(img.bytes && img.bytes.length > 0));
  const resolvedTurns = snapshot.turns.map((turn) => ({
    ...turn,
    markdown: rewriteImageTokens(turn.markdown, snapshot.images, 'local-or-remote')
  }));
  const markdown = formatConversationMarkdown(snapshot.title, resolvedTurns, snapshot.url, snapshot.exportedAt);
  const entries: ZipEntry[] = [
    {
      name: `${pathPrefix}${baseSlug}.md`,
      data: new TextEncoder().encode(markdown),
      date: snapshot.exportedAt
    },
    ...bundledImages.map((img) => ({
      name: `${pathPrefix}${img.relativePath}`,
      data: img.bytes!,
      date: snapshot.exportedAt
    }))
  ];
  return { markdown, baseSlug, bundledImages, entries };
}

export async function downloadCurrentConversationMarkdown(titleHint?: string): Promise<{
  ok: boolean;
  filename?: string;
  turnCount: number;
  imageCount: number;
  packagedAsZip?: boolean;
  error?: string;
}> {
  const snapshot = await extractCurrentConversationSnapshot(titleHint, document);
  if (!snapshot.turns.length) {
    return { ok: false, turnCount: 0, imageCount: 0, error: 'No conversation messages found on this page.' };
  }

  const pkg = buildConversationMarkdownPackage(snapshot);
  if (pkg.bundledImages.length > 0) {
    const zipBytes = buildZipArchive(pkg.entries);
    const filename = `${pkg.baseSlug}.zip`;
    triggerBrowserDownload(new Blob([zipBytes], { type: 'application/zip' }), filename);
    return {
      ok: true,
      filename,
      turnCount: snapshot.turns.length,
      imageCount: pkg.bundledImages.length,
      packagedAsZip: true
    };
  }

  const filename = `${pkg.baseSlug}.md`;
  triggerBrowserDownload(new Blob([pkg.markdown], { type: 'text/markdown;charset=utf-8' }), filename);
  return {
    ok: true,
    filename,
    turnCount: snapshot.turns.length,
    imageCount: 0,
    packagedAsZip: false
  };
}

export async function copyCurrentConversationMarkdown(titleHint?: string): Promise<{
  ok: boolean;
  turnCount: number;
  error?: string;
}> {
  const snapshot = await extractCurrentConversationSnapshot(titleHint, document);
  if (!snapshot.turns.length) {
    return { ok: false, turnCount: 0, error: 'No conversation messages found on this page.' };
  }
  const resolvedTurns = snapshot.turns.map((turn) => ({
    ...turn,
    markdown: rewriteImageTokens(turn.markdown, snapshot.images, 'remote-only')
  }));
  const markdown = formatConversationMarkdown(snapshot.title, resolvedTurns, snapshot.url, snapshot.exportedAt);
  try {
    await navigator.clipboard.writeText(markdown);
    return { ok: true, turnCount: snapshot.turns.length };
  } catch {
    return { ok: false, turnCount: snapshot.turns.length, error: 'Could not write to clipboard.' };
  }
}
