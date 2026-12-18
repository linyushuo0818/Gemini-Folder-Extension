import {
  buildConversationBaseSlug,
  extractCurrentConversationSnapshot,
  type ConversationSnapshot,
  type ExportedImage
} from './exportMarkdown';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/`/g, '&#96;');
}

function resolveImageSourceForPdf(
  href: string,
  imagesByToken: Map<string, ExportedImage>
): { src: string; altFallback?: string } {
  const found = imagesByToken.get(href);
  if (found) {
    return {
      src: found.dataUrl || found.src,
      altFallback: found.alt
    };
  }
  return { src: href };
}

function renderInlineMarkdown(
  raw: string,
  imagesByToken: Map<string, ExportedImage>
): string {
  const codeSpans: string[] = [];
  let text = raw.replace(/(`+)([^`]+?)\1/g, (_match, _ticks, inner) => {
    const idx = codeSpans.push(`<code>${escapeHtml(inner.trim())}</code>`) - 1;
    return `\u0000CODE${idx}\u0000`;
  });

  text = escapeHtml(text);

  // Inline images ![alt](url)
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt, href) => {
    const unescapedHref = href.replace(/&amp;/g, '&');
    const resolved = resolveImageSourceForPdf(unescapedHref, imagesByToken);
    const caption = (alt || resolved.altFallback || '').trim();
    const captionHtml = caption && !/^image(\s+\d+)?$/i.test(caption)
      ? `<figcaption>${caption}</figcaption>`
      : '';
    return `<figure class="gp-pdf-figure"><img src="${escapeAttr(resolved.src)}" alt="${escapeAttr(caption || 'Conversation image')}" />${captionHtml}</figure>`;
  });

  // Links [label](url)
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, label, href) => {
    const cleanHref = href.replace(/&amp;/g, '&');
    return `<a href="${escapeAttr(cleanHref)}" target="_blank" rel="noopener">${label}</a>`;
  });

  // Bold, Italic, Strikethrough
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

  // Restore inline code
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => codeSpans[Number(idx)] ?? '');
  return text;
}

function isTableSeparatorLine(line: string): boolean {
  return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(line.trim());
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, '|').trim());
}

export function renderMarkdownToPrintHtml(
  markdown: string,
  images: readonly ExportedImage[] = []
): string {
  const imagesByToken = new Map<string, ExportedImage>();
  for (const img of images) {
    imagesByToken.set(img.token, img);
    imagesByToken.set(img.relativePath, img);
    imagesByToken.set(img.src, img);
  }

  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const html: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block (``` or ~~~~)
    const fenceMatch = /^(`{3,}|~{3,})\s*([a-z0-9_+#.-]*)\s*$/i.exec(trimmed);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1][0];
      const fenceLen = fenceMatch[1].length;
      const lang = fenceMatch[2] || '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const closeLine = lines[i].trim();
        if (closeLine.startsWith(fenceChar.repeat(fenceLen)) && new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`).test(closeLine)) {
          i++;
          break;
        }
        codeLines.push(lines[i]);
        i++;
      }
      const headerHtml = lang
        ? `<div class="gp-pdf-code-head"><span>${escapeHtml(lang)}</span></div>`
        : '';
      html.push(
        `<div class="gp-pdf-code">${headerHtml}<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre></div>`
      );
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      html.push('<hr />');
      i++;
      continue;
    }

    // Heading
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(6, Math.max(1, headingMatch[1].length));
      // Offset heading levels inside turns so h1 becomes h3 visually
      const renderLevel = Math.min(6, level + 2);
      html.push(`<h${renderLevel}>${renderInlineMarkdown(headingMatch[2], imagesByToken)}</h${renderLevel}>`);
      i++;
      continue;
    }

    // Standalone image block
    const standaloneImg = /^!\[([^\]]*)\]\(([^)\s]+)\)$/.exec(trimmed);
    if (standaloneImg) {
      html.push(renderInlineMarkdown(trimmed, imagesByToken));
      i++;
      continue;
    }

    // GFM Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headerCells = splitTableRow(lines[i]);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        bodyRows.push(splitTableRow(lines[i]));
        i++;
      }
      const thHtml = headerCells.map((c) => `<th>${renderInlineMarkdown(c, imagesByToken)}</th>`).join('');
      const trHtml = bodyRows
        .map((row) => `<tr>${headerCells.map((_, colIdx) => `<td>${renderInlineMarkdown(row[colIdx] ?? '', imagesByToken)}</td>`).join('')}</tr>`)
        .join('');
      html.push(`<div class="gp-pdf-table-wrap"><table><thead><tr>${thHtml}</tr></thead><tbody>${trHtml}</tbody></table></div>`);
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      html.push(`<blockquote>${renderMarkdownToPrintHtml(quoteLines.join('\n'), images)}</blockquote>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*[-*+]\s+/, '');
        items.push(`<li>${renderInlineMarkdown(itemText, imagesByToken)}</li>`);
        i++;
      }
      html.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*\d+\.\s+/, '');
        items.push(`<li>${renderInlineMarkdown(itemText, imagesByToken)}</li>`);
        i++;
      }
      html.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Paragraph (collect contiguous plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(`{3,}|~{3,})/.test(lines[i].trim()) &&
      !/^(#{1,6})\s+/.test(lines[i].trim()) &&
      !/^>/.test(lines[i].trim()) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim()) &&
      !/^!\[([^\]]*)\]\(([^)\s]+)\)$/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    if (paraLines.length > 0) {
      html.push(`<p>${paraLines.map((l) => renderInlineMarkdown(l, imagesByToken)).join('<br />')}</p>`);
    }
  }

  return html.join('\n');
}

function formatReadableDate(date: Date): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

const GEMINI_SPARKLE_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 2C12.4 7.2 16.8 11.6 22 12C16.8 12.4 12.4 16.8 12 22C11.6 16.8 7.2 12.4 2 12C7.2 11.6 11.6 7.2 12 2Z" fill="currentColor"/></svg>`;

function renderConversationSection(snapshot: ConversationSnapshot, index: number, total: number): string {
  const pageBreakClass = index > 0 ? ' gp-pdf-page-break' : '';
  const imageCount = snapshot.images.length;
  const metaPills = [
    `<span>${escapeHtml(formatReadableDate(snapshot.exportedAt))}</span>`,
    `<span>${snapshot.turns.length} message${snapshot.turns.length === 1 ? '' : 's'}</span>`,
    ...(imageCount > 0 ? [`<span>${imageCount} image${imageCount === 1 ? '' : 's'}</span>`] : []),
    ...(total > 1 ? [`<span>Chat ${index + 1} of ${total}</span>`] : [])
  ].join('<span class="gp-pdf-dot">·</span>');

  let userTurnNum = 0;
  const turnsHtml = snapshot.turns
    .map((turn) => {
      const isUser = turn.role === 'user';
      if (isUser) userTurnNum++;
      const roleLabel = isUser ? `You` : `Gemini`;
      const turnTag = isUser ? `<span class="gp-pdf-turn-num">#${userTurnNum}</span>` : '';
      const badgeIcon = isUser ? '' : `<span class="gp-pdf-sparkle">${GEMINI_SPARKLE_SVG}</span>`;
      const bodyHtml = renderMarkdownToPrintHtml(turn.markdown, snapshot.images);
      return `
        <article class="gp-pdf-turn ${isUser ? 'gp-pdf-turn-user' : 'gp-pdf-turn-assistant'}">
          <div class="gp-pdf-turn-head">
            <span class="gp-pdf-role-badge">${badgeIcon}${roleLabel}</span>
            ${turnTag}
          </div>
          <div class="gp-pdf-turn-body">${bodyHtml}</div>
        </article>
      `;
    })
    .join('\n');

  const sourceLine = snapshot.url
    ? `<div class="gp-pdf-source"><a href="${escapeAttr(snapshot.url)}">${escapeHtml(snapshot.url)}</a></div>`
    : '';

  return `
    <section class="gp-pdf-conversation${pageBreakClass}" id="chat-${index + 1}">
      <header class="gp-pdf-header">
        <div class="gp-pdf-brand">${GEMINI_SPARKLE_SVG}<span>Gemini Conversation Export</span></div>
        <h1 class="gp-pdf-title">${escapeHtml(snapshot.title || 'Gemini Conversation')}</h1>
        <div class="gp-pdf-meta">${metaPills}</div>
        ${sourceLine}
      </header>
      <div class="gp-pdf-turns">
        ${turnsHtml}
      </div>
    </section>
  `;
}

export function buildPrintablePdfDocument(
  conversations: readonly ConversationSnapshot[],
  docTitle?: string
): string {
  const title = (docTitle || (conversations.length === 1 ? conversations[0]?.title : `Gemini Export (${conversations.length} Chats)`) || 'Gemini Conversation').trim();
  const exportedAt = conversations[0]?.exportedAt ?? new Date();
  const totalTurns = conversations.reduce((sum, c) => sum + c.turns.length, 0);
  const totalImages = conversations.reduce((sum, c) => sum + c.images.length, 0);

  const tocHtml = conversations.length > 1
    ? `
      <section class="gp-pdf-cover">
        <div class="gp-pdf-brand">${GEMINI_SPARKLE_SVG}<span>Projects &amp; Folders for Gemini</span></div>
        <h1 class="gp-pdf-cover-title">${escapeHtml(title)}</h1>
        <div class="gp-pdf-meta">
          <span>${escapeHtml(formatReadableDate(exportedAt))}</span>
          <span class="gp-pdf-dot">·</span>
          <span>${conversations.length} conversations</span>
          <span class="gp-pdf-dot">·</span>
          <span>${totalTurns} messages</span>
          ${totalImages > 0 ? `<span class="gp-pdf-dot">·</span><span>${totalImages} images</span>` : ''}
        </div>
        <div class="gp-pdf-toc">
          <div class="gp-pdf-toc-heading">Contents</div>
          <ol class="gp-pdf-toc-list">
            ${conversations.map((c, idx) => `
              <li>
                <span class="gp-pdf-toc-title">${escapeHtml(c.title)}</span>
                <span class="gp-pdf-toc-meta">${c.turns.length} msgs${c.images.length > 0 ? ` · ${c.images.length} img${c.images.length === 1 ? '' : 's'}` : ''}</span>
              </li>
            `).join('')}
          </ol>
        </div>
      </section>
    `
    : '';

  const sectionsHtml = conversations
    .map((conv, idx) => renderConversationSection(conv, conversations.length > 1 ? idx + 1 : idx, conversations.length))
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    @page {
      size: A4;
      margin: 15mm 14mm 16mm 14mm;
    }
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #0f172a;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      font-size: 10.5pt;
      line-height: 1.62;
    }
    .gp-pdf-page-break {
      page-break-before: always;
      break-before: page;
    }
    .gp-pdf-cover {
      padding: 20px 24px 24px;
      border-radius: 14px;
      background: linear-gradient(135deg, #f8faff 0%, #eef2ff 100%);
      border: 1px solid #dbe4ff;
    }
    .gp-pdf-cover-title {
      margin: 10px 0 8px;
      font-size: 22pt;
      line-height: 1.2;
      font-weight: 700;
      letter-spacing: -0.02em;
      color: #0f172a;
    }
    .gp-pdf-toc {
      margin-top: 22px;
      padding-top: 16px;
      border-top: 1px solid #cbd5e1;
    }
    .gp-pdf-toc-heading {
      font-size: 9pt;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: #475569;
      margin-bottom: 10px;
    }
    .gp-pdf-toc-list {
      margin: 0;
      padding-left: 20px;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }
    .gp-pdf-toc-list li {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 12px;
      padding-bottom: 5px;
      border-bottom: 1px dashed #cbd5e1;
    }
    .gp-pdf-toc-title {
      font-weight: 600;
      color: #1e293b;
    }
    .gp-pdf-toc-meta {
      font-size: 8.8pt;
      color: #64748b;
      white-space: nowrap;
    }
    .gp-pdf-header {
      padding: 16px 20px;
      margin-bottom: 18px;
      border-radius: 12px;
      background: linear-gradient(135deg, #f8faff 0%, #eef4ff 100%);
      border: 1px solid #d7e3fc;
      border-top: 3.5px solid #2563eb;
      break-inside: avoid;
    }
    .gp-pdf-brand {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 8.5pt;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.07em;
      color: #2563eb;
    }
    .gp-pdf-title {
      margin: 6px 0 6px;
      font-size: 17pt;
      line-height: 1.25;
      font-weight: 700;
      letter-spacing: -0.015em;
      color: #0f172a;
    }
    .gp-pdf-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      font-size: 9pt;
      color: #475569;
    }
    .gp-pdf-dot {
      color: #94a3b8;
    }
    .gp-pdf-source {
      margin-top: 6px;
      font-size: 8.2pt;
      color: #64748b;
      word-break: break-all;
    }
    .gp-pdf-source a {
      color: #3b82f6;
      text-decoration: none;
    }
    .gp-pdf-turns {
      display: flex;
      flex-direction: column;
      gap: 13px;
    }
    .gp-pdf-turn {
      border-radius: 12px;
      padding: 13px 16px;
      border: 1px solid #e2e8f0;
    }
    .gp-pdf-turn-user {
      background: #eff4ff;
      border-color: #c7d7fe;
    }
    .gp-pdf-turn-assistant {
      background: #ffffff;
      border-color: #e2e8f0;
      border-left: 3.5px solid #4f46e5;
    }
    .gp-pdf-turn-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 8px;
      break-after: avoid;
      page-break-after: avoid;
    }
    .gp-pdf-role-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 9px;
      border-radius: 999px;
      font-size: 8.5pt;
      font-weight: 700;
      letter-spacing: 0.02em;
    }
    .gp-pdf-turn-user .gp-pdf-role-badge {
      background: #2563eb;
      color: #ffffff;
    }
    .gp-pdf-turn-assistant .gp-pdf-role-badge {
      background: #eef2ff;
      color: #4338ca;
    }
    .gp-pdf-sparkle {
      display: inline-flex;
      align-items: center;
    }
    .gp-pdf-sparkle svg {
      width: 12px;
      height: 12px;
    }
    .gp-pdf-turn-num {
      font-size: 8.5pt;
      font-weight: 600;
      color: #64748b;
    }
    .gp-pdf-turn-body > :first-child {
      margin-top: 0;
    }
    .gp-pdf-turn-body > :last-child {
      margin-bottom: 0;
    }
    .gp-pdf-turn-body p {
      margin: 0 0 9px;
    }
    .gp-pdf-turn-body h3,
    .gp-pdf-turn-body h4,
    .gp-pdf-turn-body h5,
    .gp-pdf-turn-body h6 {
      margin: 14px 0 6px;
      color: #0f172a;
      line-height: 1.3;
      break-after: avoid;
    }
    .gp-pdf-turn-body h3 { font-size: 13pt; }
    .gp-pdf-turn-body h4 { font-size: 11.5pt; }
    .gp-pdf-turn-body h5 { font-size: 10.5pt; }
    .gp-pdf-turn-body ul,
    .gp-pdf-turn-body ol {
      margin: 6px 0 10px;
      padding-left: 22px;
    }
    .gp-pdf-turn-body li {
      margin-bottom: 4px;
    }
    .gp-pdf-turn-body a {
      color: #2563eb;
      text-decoration: underline;
    }
    .gp-pdf-turn-body code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 9pt;
      padding: 1.5px 5px;
      border-radius: 5px;
      background: rgba(15, 23, 42, 0.06);
      color: #0f172a;
    }
    .gp-pdf-code {
      margin: 10px 0;
      border-radius: 9px;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      overflow: hidden;
      break-inside: avoid;
    }
    .gp-pdf-code-head {
      padding: 4px 11px;
      background: #e2e8f0;
      color: #334155;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 8pt;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .gp-pdf-code pre {
      margin: 0;
      padding: 10px 12px;
      overflow-x: visible;
      white-space: pre-wrap;
      word-break: break-word;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 8.8pt;
      line-height: 1.5;
      color: #0f172a;
    }
    .gp-pdf-code pre code {
      padding: 0;
      background: transparent;
      border-radius: 0;
      font-size: inherit;
    }
    .gp-pdf-turn-body blockquote {
      margin: 10px 0;
      padding: 8px 13px;
      border-left: 3px solid #94a3b8;
      background: #f8fafc;
      color: #334155;
      border-radius: 0 8px 8px 0;
    }
    .gp-pdf-table-wrap {
      margin: 10px 0;
      break-inside: avoid;
    }
    .gp-pdf-turn-body table {
      width: 100%;
      border-collapse: collapse;
      font-size: 9.2pt;
    }
    .gp-pdf-turn-body th,
    .gp-pdf-turn-body td {
      border: 1px solid #cbd5e1;
      padding: 6px 9px;
      text-align: left;
      vertical-align: top;
    }
    .gp-pdf-turn-body th {
      background: #f1f5f9;
      font-weight: 700;
      color: #0f172a;
    }
    .gp-pdf-turn-body tbody tr:nth-child(even) td {
      background: #f8fafc;
    }
    .gp-pdf-figure {
      margin: 12px 0;
      text-align: center;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .gp-pdf-figure img {
      max-width: 100%;
      max-height: 440px;
      width: auto;
      height: auto;
      object-fit: contain;
      border-radius: 10px;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
    }
    .gp-pdf-figure figcaption {
      margin-top: 5px;
      font-size: 8.5pt;
      color: #64748b;
      font-style: italic;
    }
    .gp-pdf-turn-body hr {
      border: none;
      border-top: 1px solid #e2e8f0;
      margin: 12px 0;
    }
  </style>
</head>
<body>
  ${tocHtml}
  ${sectionsHtml}
</body>
</html>`;
}

async function waitForIframeImages(doc: Document, timeoutMs = 4000): Promise<void> {
  const imgs = Array.from(doc.querySelectorAll('img'));
  if (!imgs.length) return;
  await Promise.race([
    Promise.all(
      imgs.map((img) => {
        if (img.complete) return Promise.resolve();
        return new Promise<void>((resolve) => {
          img.addEventListener('load', () => resolve(), { once: true });
          img.addEventListener('error', () => resolve(), { once: true });
        });
      })
    ),
    new Promise<void>((resolve) => window.setTimeout(resolve, timeoutMs))
  ]);
}

export async function exportConversationsToPdf(
  conversations: readonly ConversationSnapshot[],
  filenameStem?: string
): Promise<{
  ok: boolean;
  conversationCount: number;
  turnCount: number;
  imageCount: number;
  error?: string;
}> {
  if (!conversations.length) {
    return { ok: false, conversationCount: 0, turnCount: 0, imageCount: 0, error: 'No conversations to export.' };
  }

  const totalTurns = conversations.reduce((sum, c) => sum + c.turns.length, 0);
  const totalImages = conversations.reduce((sum, c) => sum + c.images.length, 0);
  const stem = filenameStem || (
    conversations.length === 1
      ? buildConversationBaseSlug(conversations[0].title, conversations[0].exportedAt)
      : buildConversationBaseSlug(`gemini-chats-export-${conversations.length}`, conversations[0].exportedAt)
  );
  const html = buildPrintablePdfDocument(conversations, stem);

  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.visibility = 'hidden';

  const loadPromise = new Promise<void>((resolve) => {
    iframe.addEventListener('load', () => resolve(), { once: true });
  });

  iframe.srcdoc = html;
  document.body.appendChild(iframe);
  await loadPromise;

  const win = iframe.contentWindow;
  const doc = iframe.contentDocument;
  if (!win || !doc) {
    iframe.remove();
    return {
      ok: false,
      conversationCount: conversations.length,
      turnCount: totalTurns,
      imageCount: totalImages,
      error: 'Could not initialize PDF print frame.'
    };
  }

  await waitForIframeImages(doc);

  const prevTitle = document.title;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    document.title = prevTitle;
    iframe.remove();
  };

  document.title = stem;
  win.addEventListener('afterprint', cleanup, { once: true });
  // Fallback cleanup in case afterprint does not fire
  window.setTimeout(cleanup, 60_000);

  win.focus();
  win.print();

  return {
    ok: true,
    conversationCount: conversations.length,
    turnCount: totalTurns,
    imageCount: totalImages
  };
}

export async function exportCurrentConversationPdf(titleHint?: string): Promise<{
  ok: boolean;
  turnCount: number;
  imageCount: number;
  error?: string;
}> {
  const snapshot = await extractCurrentConversationSnapshot(titleHint, document);
  if (!snapshot.turns.length) {
    return { ok: false, turnCount: 0, imageCount: 0, error: 'No conversation messages found on this page.' };
  }
  const result = await exportConversationsToPdf([snapshot]);
  return {
    ok: result.ok,
    turnCount: result.turnCount,
    imageCount: result.imageCount,
    error: result.error
  };
}
