import { getConversationId } from '../dom/anchors';
import {
  buildConversationBaseSlug,
  buildConversationMarkdownPackage,
  extractCurrentConversationSnapshot,
  extractCurrentConversationTurns,
  type ConversationSnapshot
} from './exportMarkdown';
import { exportConversationsToPdf } from './exportPdf';
import { buildZipArchive, triggerBrowserDownload, type ZipEntry } from './zipBuilder';

export type BatchExportFormat = 'markdown' | 'pdf';

export interface BatchExportTarget {
  conversationId: string;
  title: string;
  lastUrl?: string;
}

export interface BatchExportResult {
  ok: boolean;
  format: BatchExportFormat;
  exportedCount: number;
  skippedCount: number;
  imageCount: number;
  filename?: string;
  cancelled?: boolean;
  error?: string;
}

const PROGRESS_HOST_ID = 'gp-batch-export-host';

interface ProgressOverlay {
  update: (current: number, total: number, label: string) => void;
  destroy: () => void;
  isCancelled: () => boolean;
}

function createProgressOverlay(format: BatchExportFormat): ProgressOverlay {
  document.getElementById(PROGRESS_HOST_ID)?.remove();
  const host = document.createElement('div');
  host.id = PROGRESS_HOST_ID;
  host.style.position = 'fixed';
  host.style.right = '20px';
  host.style.bottom = '20px';
  host.style.zIndex = '2147483645';
  const shadow = host.attachShadow({ mode: 'open' });

  let cancelled = false;
  const formatLabel = format === 'pdf' ? 'PDF' : 'Markdown ZIP';
  shadow.innerHTML = `
    <style>
      .gp-be-card {
        width: 310px;
        padding: 12px 14px;
        border-radius: 14px;
        background: #1e2024;
        color: #f1f5f9;
        border: 1px solid rgba(255, 255, 255, 0.12);
        box-shadow: 0 12px 30px rgba(0, 0, 0, 0.32);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 12.5px;
      }
      .gp-be-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 6px;
      }
      .gp-be-title {
        font-weight: 600;
        color: #ffffff;
      }
      .gp-be-cancel {
        border: 1px solid rgba(255, 255, 255, 0.18);
        background: transparent;
        color: #cbd5e1;
        border-radius: 7px;
        padding: 2px 8px;
        font-size: 11.5px;
        cursor: pointer;
      }
      .gp-be-cancel:hover {
        background: rgba(255, 255, 255, 0.1);
        color: #ffffff;
      }
      .gp-be-sub {
        color: #94a3b8;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        margin-bottom: 8px;
      }
      .gp-be-track {
        height: 5px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.12);
        overflow: hidden;
      }
      .gp-be-fill {
        height: 100%;
        width: 0%;
        border-radius: 999px;
        background: #60a5fa;
        transition: width 0.2s ease;
      }
    </style>
    <div class="gp-be-card" role="status" aria-live="polite">
      <div class="gp-be-head">
        <span class="gp-be-title">Exporting ${formatLabel}…</span>
        <button type="button" class="gp-be-cancel">Cancel</button>
      </div>
      <div class="gp-be-sub">Preparing chats…</div>
      <div class="gp-be-track"><div class="gp-be-fill"></div></div>
    </div>
  `;

  const subEl = shadow.querySelector<HTMLElement>('.gp-be-sub')!;
  const fillEl = shadow.querySelector<HTMLElement>('.gp-be-fill')!;
  const cancelBtn = shadow.querySelector<HTMLButtonElement>('.gp-be-cancel')!;
  cancelBtn.addEventListener('click', () => {
    cancelled = true;
    subEl.textContent = 'Cancelling…';
    cancelBtn.disabled = true;
  });

  document.body.appendChild(host);
  return {
    update(current, total, label) {
      const pct = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 0;
      subEl.textContent = `${current} / ${total}: ${label}`;
      fillEl.style.width = `${pct}%`;
    },
    destroy() {
      host.remove();
    },
    isCancelled: () => cancelled
  };
}

function findSpaChatLink(conversationId: string): HTMLAnchorElement | null {
  const escaped = conversationId.replace(/["\\]/g, '');
  const selectors = [
    `a[href*="/app/${escaped}"]`,
    `a[href*="/gem/"][href*="/${escaped}"]`
  ];
  for (const selector of selectors) {
    const candidates = Array.from(document.querySelectorAll<HTMLAnchorElement>(selector));
    // Prefer native Gemini sidebar link over our own injected shadow DOM
    const nativeLink = candidates.find((el) => !el.closest('#gemini-projects-host'));
    if (nativeLink) return nativeLink;
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function waitForConversationLoaded(
  targetId: string,
  previousFingerprint: string,
  timeoutMs = 10_000
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;

  // Step 1: Wait until URL reflects the target conversation ID
  while (Date.now() < deadline) {
    if (getConversationId(window.location.href) === targetId) break;
    await sleep(120);
  }
  if (getConversationId(window.location.href) !== targetId) {
    return false;
  }

  // Step 2: Wait for turns to render and stabilize
  let lastCount = -1;
  let lastTextLen = -1;
  let stableSince = 0;

  while (Date.now() < deadline) {
    const turns = extractCurrentConversationTurns(document);
    const textLen = turns.reduce((acc, t) => acc + t.plainText.length, 0);
    const fingerprint = `${turns.length}:${turns[0]?.plainText.slice(0, 60) || ''}:${textLen}`;

    if (turns.length > 0 && fingerprint !== previousFingerprint) {
      if (turns.length === lastCount && textLen === lastTextLen) {
        if (stableSince === 0) stableSince = Date.now();
        if (Date.now() - stableSince >= 450) {
          return true;
        }
      } else {
        lastCount = turns.length;
        lastTextLen = textLen;
        stableSince = Date.now();
      }
    }
    await sleep(150);
  }

  return extractCurrentConversationTurns(document).length > 0;
}

async function navigateToConversationInSpa(
  target: BatchExportTarget,
  findNativeLink?: (conversationId: string) => HTMLAnchorElement | null
): Promise<boolean> {
  if (getConversationId(window.location.href) === target.conversationId) {
    return extractCurrentConversationTurns(document).length > 0;
  }

  const prevTurns = extractCurrentConversationTurns(document);
  const prevFingerprint = `${prevTurns.length}:${prevTurns[0]?.plainText.slice(0, 60) || ''}:${prevTurns.reduce((a, t) => a + t.plainText.length, 0)}`;

  const link = findNativeLink?.(target.conversationId) ?? findSpaChatLink(target.conversationId);
  if (link) {
    link.click();
    return waitForConversationLoaded(target.conversationId, prevFingerprint);
  }

  // Fallback: trigger Angular/SPA route via popstate when no sidebar link is mounted
  const targetPath = target.lastUrl
    ? (() => {
        try {
          const parsed = new URL(target.lastUrl, window.location.origin);
          return parsed.pathname + parsed.search + parsed.hash;
        } catch {
          return `/app/${target.conversationId}`;
        }
      })()
    : `/app/${target.conversationId}`;

  try {
    window.history.pushState({}, '', targetPath);
    window.dispatchEvent(new PopStateEvent('popstate'));
  } catch {
    return false;
  }
  return waitForConversationLoaded(target.conversationId, prevFingerprint, 6000);
}

export function buildBatchMarkdownZipEntries(
  snapshots: readonly ConversationSnapshot[],
  exportedAt = new Date()
): { entries: ZipEntry[]; totalImages: number } {
  const entries: ZipEntry[] = [];
  const usedNames = new Set<string>();
  const indexLines: string[] = [
    '# Gemini Conversations Export',
    '',
    `> Exported: ${exportedAt.toISOString()} · ${snapshots.length} conversation${snapshots.length === 1 ? '' : 's'}`,
    '',
    '## Contents',
    ''
  ];

  let totalImages = 0;

  snapshots.forEach((snapshot, idx) => {
    const prefixNum = String(idx + 1).padStart(2, '0');
    const rawSlug = buildConversationBaseSlug(snapshot.title, snapshot.exportedAt);
    let uniqueSlug = `${prefixNum}-${rawSlug}`;
    let counter = 2;
    while (usedNames.has(uniqueSlug)) {
      uniqueSlug = `${prefixNum}-${rawSlug}-${counter++}`;
    }
    usedNames.add(uniqueSlug);

    const hasImages = snapshot.images.some((img) => Boolean(img.bytes && img.bytes.length > 0));
    const folderPrefix = hasImages ? `${uniqueSlug}/` : '';
    const pkg = buildConversationMarkdownPackage(snapshot, folderPrefix);
    totalImages += pkg.bundledImages.length;

    if (hasImages) {
      entries.push(...pkg.entries);
      indexLines.push(
        `${idx + 1}. [${snapshot.title}](${uniqueSlug}/${pkg.baseSlug}.md) — ${snapshot.turns.length} messages, ${pkg.bundledImages.length} image${pkg.bundledImages.length === 1 ? '' : 's'}`
      );
    } else {
      entries.push({
        name: `${uniqueSlug}.md`,
        data: new TextEncoder().encode(pkg.markdown),
        date: snapshot.exportedAt
      });
      indexLines.push(
        `${idx + 1}. [${snapshot.title}](${uniqueSlug}.md) — ${snapshot.turns.length} messages`
      );
    }
  });

  entries.unshift({
    name: 'INDEX.md',
    data: new TextEncoder().encode(`${indexLines.join('\n')}\n`),
    date: exportedAt
  });

  return { entries, totalImages };
}

export async function runBatchExport(
  targets: readonly BatchExportTarget[],
  format: BatchExportFormat,
  findNativeLink?: (conversationId: string) => HTMLAnchorElement | null
): Promise<BatchExportResult> {
  if (!targets.length) {
    return {
      ok: false,
      format,
      exportedCount: 0,
      skippedCount: 0,
      imageCount: 0,
      error: 'No chats selected for export.'
    };
  }

  const originalConversationId = getConversationId(window.location.href);
  const originalUrl = window.location.href;
  const overlay = targets.length > 1 ? createProgressOverlay(format) : null;
  const snapshots: ConversationSnapshot[] = [];
  let skippedCount = 0;

  try {
    for (let i = 0; i < targets.length; i++) {
      if (overlay?.isCancelled()) {
        return {
          ok: false,
          format,
          exportedCount: snapshots.length,
          skippedCount,
          imageCount: snapshots.reduce((sum, s) => sum + s.images.length, 0),
          cancelled: true,
          error: 'Batch export cancelled.'
        };
      }

      const target = targets[i];
      overlay?.update(i + 1, targets.length, target.title || target.conversationId);

      const loaded = await navigateToConversationInSpa(target, findNativeLink);
      if (!loaded) {
        skippedCount++;
        continue;
      }

      const snapshot = await extractCurrentConversationSnapshot(target.title, document);
      if (snapshot.turns.length === 0) {
        skippedCount++;
        continue;
      }
      snapshots.push(snapshot);
    }
  } finally {
    overlay?.destroy();
    // Restore original chat if we navigated away
    if (originalConversationId && getConversationId(window.location.href) !== originalConversationId) {
      const backLink = findNativeLink?.(originalConversationId) ?? findSpaChatLink(originalConversationId);
      if (backLink) {
        backLink.click();
      } else {
        try {
          const parsed = new URL(originalUrl, window.location.origin);
          window.history.pushState({}, '', parsed.pathname + parsed.search + parsed.hash);
          window.dispatchEvent(new PopStateEvent('popstate'));
        } catch {
          // Ignore restore failure
        }
      }
    }
  }

  if (!snapshots.length) {
    return {
      ok: false,
      format,
      exportedCount: 0,
      skippedCount,
      imageCount: 0,
      error: 'Could not load any of the selected chats for export.'
    };
  }

  const now = new Date();
  if (format === 'pdf') {
    const pdfResult = await exportConversationsToPdf(snapshots);
    return {
      ok: pdfResult.ok,
      format,
      exportedCount: snapshots.length,
      skippedCount,
      imageCount: pdfResult.imageCount,
      error: pdfResult.error
    };
  }

  // Markdown format:
  // If single chat without images, download .md directly; otherwise download .zip
  if (snapshots.length === 1) {
    const pkg = buildConversationMarkdownPackage(snapshots[0]);
    if (pkg.bundledImages.length === 0) {
      const filename = `${pkg.baseSlug}.md`;
      triggerBrowserDownload(new Blob([pkg.markdown], { type: 'text/markdown;charset=utf-8' }), filename);
      return {
        ok: true,
        format,
        exportedCount: 1,
        skippedCount,
        imageCount: 0,
        filename
      };
    }
    const zipBytes = buildZipArchive(pkg.entries);
    const filename = `${pkg.baseSlug}.zip`;
    triggerBrowserDownload(new Blob([zipBytes], { type: 'application/zip' }), filename);
    return {
      ok: true,
      format,
      exportedCount: 1,
      skippedCount,
      imageCount: pkg.bundledImages.length,
      filename
    };
  }

  const { entries, totalImages } = buildBatchMarkdownZipEntries(snapshots, now);
  const zipBytes = buildZipArchive(entries);
  const filename = `${buildConversationBaseSlug(`gemini-chats-export-${snapshots.length}`, now)}.zip`;
  triggerBrowserDownload(new Blob([zipBytes], { type: 'application/zip' }), filename);
  return {
    ok: true,
    format,
    exportedCount: snapshots.length,
    skippedCount,
    imageCount: totalImages,
    filename
  };
}
