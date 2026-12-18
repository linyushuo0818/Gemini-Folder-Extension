import { SURFACE_THEME_CSS } from './surfaceTheme';
import { resolveGeminiTheme } from './theme';
import { UI_FONT_STACK } from './typography';

const HOST_ID = 'gp-shortcuts-modal-host';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
const MOD = IS_MAC ? '⌘' : 'Ctrl';
const ALT = IS_MAC ? '⌥' : 'Alt';

const SHORTCUT_GROUPS: Array<{ title: string; items: Array<{ keys: string[]; label: string }> }> = [
  {
    title: 'Navigation & Search',
    items: [
      { keys: [MOD, 'K'], label: 'Open Command Palette (folders, chats, prompts, actions)' },
      { keys: [ALT, 'K'], label: 'Alternate shortcut for Command Palette' },
      { keys: ['Esc'], label: 'Close any open palette, menu, or modal' }
    ]
  },
  {
    title: 'Prompt Library & Composer',
    items: [
      { keys: ['/'], label: 'Trigger inline Slash Commands in Gemini input' },
      { keys: [ALT, '/'], label: 'Toggle full Prompt Library' },
      { keys: [MOD, 'Enter'], label: 'Insert prompt (keep library open) or submit modal' },
      { keys: ['{{var}}'], label: 'Define template placeholders for interactive fill-in' }
    ]
  },
  {
    title: 'Folders, Batch & Export',
    items: [
      { keys: [MOD, 'Click'], label: 'Toggle multi-select on chats in folders' },
      { keys: ['Shift', 'Click'], label: 'Range-select chats for batch move or export' },
      { keys: ['Drag'], label: 'Reorder folders manually or move chats between folders' }
    ]
  }
];

export function openKeyboardShortcutsModal(): void {
  document.getElementById(HOST_ID)?.remove();

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.dataset.gpTheme = resolveGeminiTheme();
  host.style.position = 'fixed';
  host.style.inset = '0';
  host.style.zIndex = '2147483647';

  const shadow = host.attachShadow({ mode: 'open' });
  const groupsHtml = SHORTCUT_GROUPS.map((group) => `
    <div class="gp-sc-group">
      <div class="gp-sc-group-title">${group.title}</div>
      ${group.items.map((item) => `
        <div class="gp-sc-row">
          <span class="gp-sc-label">${item.label}</span>
          <span class="gp-sc-keys">${item.keys.map((k) => `<kbd>${k}</kbd>`).join('<span class="gp-sc-plus">+</span>')}</span>
        </div>
      `).join('')}
    </div>
  `).join('');

  shadow.innerHTML = `
    <style>
      ${SURFACE_THEME_CSS}
      :host { font-family: ${UI_FONT_STACK}; }
      .gp-sc-backdrop {
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.48);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      .gp-sc-card {
        width: min(500px, 100%);
        max-height: 82vh;
        display: flex;
        flex-direction: column;
        border-radius: 18px;
        background: var(--gp-surface);
        border: 1px solid var(--gp-border);
        color: var(--gp-text);
        box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
        overflow: hidden;
      }
      .gp-sc-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 14px 18px;
        border-bottom: 1px solid var(--gp-border);
      }
      .gp-sc-title {
        margin: 0;
        font-size: 15px;
        font-weight: 600;
      }
      .gp-sc-close {
        width: 30px;
        height: 30px;
        border: none;
        border-radius: 999px;
        background: transparent;
        color: var(--gp-muted);
        font-size: 18px;
        cursor: pointer;
      }
      .gp-sc-close:hover {
        background: var(--gp-hover);
        color: var(--gp-text);
      }
      .gp-sc-body {
        padding: 14px 18px 18px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 16px;
      }
      .gp-sc-group-title {
        font-size: 11px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        color: var(--gp-muted);
        margin-bottom: 8px;
      }
      .gp-sc-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 6px 0;
        border-bottom: 1px solid color-mix(in srgb, var(--gp-border) 55%, transparent);
      }
      .gp-sc-row:last-child { border-bottom: none; }
      .gp-sc-label {
        font-size: 13px;
        color: var(--gp-text);
      }
      .gp-sc-keys {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        flex-shrink: 0;
      }
      .gp-sc-plus {
        font-size: 11px;
        color: var(--gp-muted);
      }
      kbd {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11px;
        font-weight: 600;
        padding: 2px 7px;
        border-radius: 6px;
        border: 1px solid var(--gp-border);
        background: var(--gp-hover);
        color: var(--gp-text);
      }
    </style>
    <div class="gp-sc-backdrop">
      <div class="gp-sc-card" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
        <div class="gp-sc-head">
          <h3 class="gp-sc-title">Keyboard Shortcuts &amp; Tips</h3>
          <button type="button" class="gp-sc-close" aria-label="Close">×</button>
        </div>
        <div class="gp-sc-body">${groupsHtml}</div>
      </div>
    </div>
  `;

  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    host.remove();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  shadow.querySelector('.gp-sc-close')?.addEventListener('click', close);
  shadow.querySelector('.gp-sc-backdrop')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) close();
  });
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(host);
}
