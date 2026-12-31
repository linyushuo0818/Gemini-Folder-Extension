import { RADIUS_TOKENS_CSS } from '../radii';
import { UI_FONT_STACK } from '../typography';

export const PANEL_COLLAPSE_ANIMATION_MS = 190;
export const PROJECT_COLLAPSE_ANIMATION_MS = 180;
export const CHAT_EXIT_ANIMATION_MS = 180;

export const PANEL_STYLES_CSS = `
      ${RADIUS_TOKENS_CSS}
      :host {
        all: initial;
        color: var(--gp-fg, #1f1f1f);
        box-sizing: border-box;

        /* Native Fonts & Colors (Gemini) */
        --gp-font: ${UI_FONT_STACK};
        --gp-fg: #1f1f1f;
        --gp-fg-muted: #5f6368;
        --gp-section: rgba(0, 0, 0, 0.54);
        --gp-bg-hover: rgba(31, 31, 31, 0.06); 
        --gp-bg-active: #f1f3f4;
        --gp-unread: var(--lumi-sys-color-acc-color--accent-fixed, #3186ff);
        --gp-drop-line: #1a73e8;

        --gp-spacing-row: 0px;

        display: block;
        width: 100%;
        pointer-events: auto;
        position: relative;
        isolation: isolate;
      }

      #gp-panel-root {
        font-family: var(--gp-font);
        padding-top: 12px;
        padding-bottom: 0;
      }

      :host(.dark) {
        --gp-fg: #e3e3e3;
        --gp-tooltip-text: #1f1f1f;
        --gp-fg-muted: #bdc1c6;
        --gp-section: rgba(255, 255, 255, 0.62);
        --gp-bg-hover: rgba(255, 255, 255, 0.08); 
        --gp-bg-active: rgba(255, 255, 255, 0.12);
        --gp-unread: var(--lumi-sys-color-acc-color--accent-fixed, #a8c7fa);
        --gp-drop-line: #a8c7fa;
      }

      * {
        box-sizing: border-box;
      }

      .gp-panel {
        display: flex;
        flex-direction: column;
        gap: var(--gp-spacing-row);
        background: transparent;
        padding: 0;
        pointer-events: auto;
      }

      .gp-header {
        color: var(--lumi-sys-color--on-surface-variant, var(--gp-section));
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
      }

      .gp-title, .gp-label {
        font-family: var(--gp-font);
        font-size: var(--gem-sys-typography-type-scale--body-s-font-size, 13px);
        font-weight: var(--gem-sys-typography-type-scale--body-s-font-weight, 400);
        line-height: var(--gem-sys-typography-type-scale--body-s-line-height, 17px);
        font-variation-settings: "ROND" 0, "slnt" 0,
          var(--gem-sys-typography-type-scale--body-s-font-width, "wdth" 92),
          var(--gem-sys-typography-type-scale--body-s-font-wght, "wght" 400);
        -webkit-font-smoothing: antialiased;
      }

      .gp-title {
        flex: 1;
        min-width: 0;
        display: flex;
        align-items: center;
        justify-content: flex-start;
        gap: 4px;
        margin: 0;
        padding: 0 8px 0 16px;
        height: 32px;
        color: inherit;
        white-space: nowrap;
        cursor: pointer;
        user-select: none;
        border-radius: var(--gp-radius-pill);
        transition: background 0.1s ease;
      }

      .gp-header-menu {
        position: relative;
        width: 28px;
        height: 28px;
        margin-right: 4px;
        border-radius: var(--gp-radius-circle);
        border: none;
        background: transparent;
        display: flex;
        align-items: center;
        justify-content: center;
        color: inherit;
        cursor: pointer;
        transition: background 0.15s ease, color 0.15s ease;
        flex-shrink: 0;
      }

      .gp-create {
        padding: 0;
        margin-right: 0;
      }

      .gp-create::after {
        content: attr(aria-label);
        position: absolute;
        right: calc(100% + 4px);
        z-index: 1;
        padding: 5px 9px;
        border-radius: 6px;
        background: var(--gp-fg);
        color: var(--gp-tooltip-text, white);
        font: 500 12px/16px var(--gp-font);
        white-space: nowrap;
        pointer-events: none;
        visibility: hidden;
      }

      .gp-create:hover::after,
      .gp-create:focus-visible::after {
        visibility: visible;
        transition: visibility 0s 300ms;
      }

      .gp-header-menu svg {
        width: 18px;
        height: 18px;
      }

      .gp-header-menu:hover {
        background: var(--gp-bg-hover);
        color: var(--gp-fg);
      }

      .gp-sync-dot {
        position: absolute;
        top: 4px;
        right: 4px;
        width: 6px;
        height: 6px;
        border-radius: var(--gp-radius-circle);
        background: #b5653f;
        display: none;
        pointer-events: none;
      }

      :host(.dark) .gp-sync-dot {
        background: #e0a28b;
      }

      .gp-sync-dot.visible {
        display: block;
      }

      .gp-chevron {
        width: 16px;
        height: 16px;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: transform ${PANEL_COLLAPSE_ANIMATION_MS}ms var(--gp-motion-ease);
      }

      .gp-chevron svg {
        width: 13px;
        height: 13px;
        fill: none;
        display: block;
      }

      .gp-title.collapsed .gp-chevron {
        transform: rotate(-90deg);
      }

      @keyframes gp-unread-in {
        from { opacity: 0; transform: scale(0.5); }
        to { opacity: 1; transform: scale(1); }
      }

      .gp-section-unread {
        width: 7px;
        height: 7px;
        margin-inline-start: 4px;
        border-radius: var(--gp-radius-circle);
        background: var(--gp-unread);
        flex: 0 0 7px;
        display: none;
      }

      .gp-title.collapsed.has-unread .gp-section-unread {
        display: inline-block;
        animation: gp-unread-in 180ms var(--gp-motion-ease) both;
      }

      .gp-list-container {
        display: grid;
        grid-template-rows: 1fr;
        overflow: hidden;
        opacity: 1;
        transition:
          grid-template-rows ${PANEL_COLLAPSE_ANIMATION_MS}ms var(--gp-motion-ease),
          opacity 140ms var(--gp-motion-ease);
      }

      .gp-list-container.collapsed {
        grid-template-rows: 0fr;
        opacity: 0;
      }

      .gp-list-content {
        min-height: 0;
        /* 折叠只裁切内容，避免 flex 将行高从 32px 挤到图标的最小高度。 */
        display: block;
        overflow: hidden;
      }

      .gp-project-collapse {
        display: grid;
        grid-template-rows: 1fr;
        opacity: 1;
        transition: grid-template-rows ${PROJECT_COLLAPSE_ANIMATION_MS}ms var(--gp-motion-ease),
                    opacity ${PROJECT_COLLAPSE_ANIMATION_MS}ms var(--gp-motion-ease);
      }
      .gp-project-collapse.collapsed { grid-template-rows: 0fr; opacity: 0; }
      .gp-project-collapse > .gp-project-chats { min-height: 0; overflow: hidden; }
      .gp-title:focus-visible, .gp-header-menu:focus-visible, .gp-row:focus-visible,
      .gp-new-chat:focus-visible, .gp-kebab:focus-visible, .gp-chat-kebab:focus-visible, .gp-chat-link:focus-visible {
        outline: 2px solid var(--gp-fg-muted); outline-offset: -2px;
      }
      [data-gp-motion-instant], [data-gp-motion-instant] .gp-chevron,
      [data-gp-motion-instant] .gp-row-trailing::after,
      [data-gp-motion-instant] .gp-chat-unread,
      [data-gp-motion-instant] .gp-section-unread,
      [data-gp-motion-instant] .gp-chat-row.gp-chat-exiting { transition: none !important; animation: none !important; }
      @media (prefers-reduced-motion: reduce) {
        .gp-project-collapse, .gp-list-container, .gp-chevron,
        .gp-row-trailing::after, .gp-chat-unread, .gp-section-unread,
        .gp-chat-row.gp-chat-exiting { transition: none; animation: none; }
      }

      .gp-row {
        display: flex;
        align-items: center;
        gap: 10px;
        margin: 0 2px 0 8px;
        padding: 0 8px 0 6px;
        width: calc(100% - 10px);
        height: 32px;
        border-radius: var(--gp-radius-pill);
        text-decoration: none;
        color: var(--gp-fg);
        cursor: pointer;
        font-family: var(--gp-font);
        font-size: 13px;
        font-weight: 400;
        line-height: 17px;
        position: relative;
        transition: background 0.1s ease;
        pointer-events: auto;
      }

      .gp-row:hover, .gp-row:focus-within {
        background: var(--gp-bg-hover);
      }

      .gp-row.gp-force-hover {
        background: var(--gp-bg-hover);
      }

      .gp-project {
        position: relative;
      }

      .gp-project.gp-project-drop-before::before,
      .gp-project.gp-project-drop-after::after {
        content: '';
        position: absolute;
        left: 14px;
        right: 10px;
        height: 2px;
        border-radius: 999px;
        background: var(--gp-drop-line);
        pointer-events: none;
        z-index: 2;
      }

      .gp-project.gp-project-drop-before::before {
        top: 0;
      }

      .gp-project.gp-project-drop-after::after {
        bottom: 0;
      }

      .gp-row.gp-drop-target {
        background: var(--gp-bg-active);
        box-shadow: inset 0 0 0 1.5px var(--gp-fg-muted);
      }

      .gp-project-row.gp-dragging,
      .gp-chat-row.gp-dragging {
        opacity: 0.45;
      }

      /* Removed: Active state background creates visual clutter with stacked pill shapes.
         Only hover is now highlighted for a cleaner look.
      .gp-row.active {
        background: var(--gp-bg-active);
      }
      */

      .gp-label {
        flex: 1;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .gp-project-row.has-unread:not(.active) .gp-label {
        font-weight: 500;
        font-variation-settings: "ROND" 0, "slnt" 0,
          var(--gem-sys-typography-type-scale--body-s-font-width, "wdth" 92),
          "wght" 500;
      }

      .gp-new .gp-icon {
        color: var(--gp-fg-muted);
      }

      .gp-project-pin {
        display: flex;
        align-items: center;
        flex-shrink: 0;
        color: var(--gp-fg-muted);
      }
      .gp-project-pin svg {
        width: 14px;
        height: 14px;
      }

      .gp-icon {
        width: 24px;
        height: 24px;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        color: var(--gp-fg-muted);
        line-height: 0;
      }

      .gp-icon svg {
        width: 20px;
        height: 20px;
        display: block;
        flex: 0 0 20px;
      }

      .gp-row-trailing {
        position: relative;
        width: auto;
        min-width: 32px;
        height: 32px;
        margin-right: -8px;
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: flex-end;
      }

      .gp-project-count {
        position: absolute;
        right: 0;
        top: 0;
        width: 32px;
        height: 32px;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 11px;
        font-variant-numeric: tabular-nums;
        color: var(--gp-section);
        opacity: 1;
        transition: opacity 0.15s ease;
        pointer-events: none;
      }

      .gp-row:focus-within .gp-project-count,
      .gp-row:hover .gp-project-count,
      .gp-row.gp-force-hover .gp-project-count,
      .gp-project-row.has-unread:not(.active) .gp-project-count {
        opacity: 0;
      }

      .gp-row-trailing::after {
        content: '';
        position: absolute;
        inset-inline-end: 12px;
        top: 12px;
        width: 8px;
        height: 8px;
        border-radius: var(--gp-radius-circle);
        background: var(--gp-unread);
        opacity: 0;
        transform: scale(0.6);
        transition: opacity 0.15s ease, transform 180ms var(--gp-motion-ease);
        pointer-events: none;
      }

      .gp-project-row.has-unread:not(.active) .gp-row-trailing::after {
        opacity: 1;
        transform: scale(1);
      }

      .gp-project-row.has-unread:not(.active):hover .gp-row-trailing::after,
      .gp-project-row.has-unread:not(.active):focus-within .gp-row-trailing::after,
      .gp-project-row.has-unread:not(.active).gp-force-hover .gp-row-trailing::after {
        opacity: 0;
        transform: scale(0.6);
      }

      .gp-new-chat {
        width: 0;
        height: 28px;
        padding: 0;
        border: none;
        border-radius: var(--gp-radius-circle);
        background: transparent;
        color: var(--gp-fg-muted);
        opacity: 0;
        overflow: hidden;
        pointer-events: none;
        cursor: pointer;
        display: grid;
        place-items: center;
        flex-shrink: 0;
        transition: width 0.15s ease, opacity 0.15s ease, background 0.15s ease, color 0.15s ease;
      }

      .gp-row:hover .gp-new-chat,
      .gp-row:focus-within .gp-new-chat,
      .gp-row.gp-force-hover .gp-new-chat {
        width: 28px;
        opacity: 1;
        pointer-events: auto;
      }

      .gp-new-chat:hover {
        background: var(--gp-bg-active);
        color: var(--gp-fg);
      }

      .gp-kebab {
        width: 32px;
        height: 32px;
        border-radius: var(--gp-radius-circle);
        border: none;
        background: transparent;
        display: flex;
        align-items: center;
        justify-content: center;
        color: var(--gp-fg-muted);
        cursor: pointer;
        opacity: 0;
        transition: background 0.15s ease, opacity 0.15s ease;
        flex-shrink: 0;
      }

      .gp-kebab svg {
        width: 20px;
        height: 20px;
      }

      .gp-row:focus-within .gp-kebab,
      .gp-row:hover .gp-kebab, 
      .gp-row.gp-force-hover .gp-kebab,
      .gp-kebab:focus {
        opacity: 1;
      }

      .gp-kebab:hover {
        background: var(--gp-bg-active);
        color: var(--gp-fg);
      }

      .gp-project-chats {
        display: flex;
        flex-direction: column;
        gap: 0;
        position: relative;
        margin-left: 26px;
        padding-left: 6px;
        border-left: 1px solid color-mix(in srgb, var(--gp-project-color) 25%, transparent);
      }

      .gp-chat-row {
        height: 32px;
        padding: 0 8px 0 12px;
        margin: 0 2px 0 0;
        display: flex;
        align-items: center;
        text-decoration: none;
        color: var(--gp-fg-muted);
        font-family: var(--gp-font);
        font-size: 13px;
        font-weight: 400;
        line-height: 20px;
        border-radius: var(--gp-radius-pill);
        opacity: 1;
        transform: translateY(0);
        transition: background 0.1s;
        pointer-events: auto;
      }

      .gp-chat-row.gp-chat-exiting {
        opacity: 0;
        height: 0;
        min-height: 0;
        margin-top: 0;
        margin-bottom: 0;
        padding-top: 0;
        padding-bottom: 0;
        overflow: hidden;
        pointer-events: none;
        transform: translateY(-4px);
        transition:
          opacity 140ms var(--gp-motion-ease),
          height ${CHAT_EXIT_ANIMATION_MS}ms var(--gp-motion-ease),
          transform 160ms var(--gp-motion-ease);
      }

      .gp-chat-row.gp-chat-exiting * {
        pointer-events: none;
      }

      .gp-chat-row:hover {
        background: var(--gp-bg-hover);
      }

      .gp-chat-row.active {
        background: color-mix(in srgb, var(--gp-project-color) 9%, var(--gp-bg-active));
        color: var(--gp-fg);
        font-weight: 500;
      }

      .gp-chat-row.active .gp-chat-link {
        color: var(--gp-fg);
      }

      .gp-chat-row.unread:not(.active) {
        color: var(--gp-fg);
        font-weight: 500;
      }

      .gp-chat-row.gp-force-hover:not(.active) {
        background: var(--gp-bg-hover);
      }

      .gp-chat-row:hover .gp-chat-link {
        color: var(--gp-fg);
      }

      .gp-chat-row.gp-force-hover .gp-chat-link {
        color: var(--gp-fg);
      }

      .gp-chat-link {
        border-radius: var(--gp-radius-pill);
        flex: 1;
        min-width: 0; /* Allow text truncation */
        display: flex;
        align-items: center;
        gap: 8px;
        height: 100%;
        text-decoration: none;
        color: inherit;
        pointer-events: auto;
      }

      .gp-chat-color {
        width: 6px;
        height: 6px;
        border-radius: var(--gp-radius-circle);
        background: var(--gp-project-color);
        flex: 0 0 6px;
        opacity: .65;
      }

      .gp-chat-row.active .gp-chat-color {
        opacity: 1;
        box-shadow: 0 0 0 3px color-mix(in srgb, var(--gp-project-color) 16%, transparent);
      }

      .gp-chat-title {
        flex: 1;
        min-width: 0;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .gp-chat-trailing {
        position: relative;
        width: 24px;
        height: 24px;
        margin-inline-end: -4px;
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: center;
      }

      .gp-chat-unread {
        position: absolute;
        width: 8px;
        height: 8px;
        border-radius: var(--gp-radius-circle);
        background: var(--gp-unread);
        pointer-events: none;
        opacity: 1;
        transform: scale(1);
        transition: opacity 0.15s ease, transform 180ms var(--gp-motion-ease);
      }

      .gp-chat-row:focus-within .gp-chat-unread,
      .gp-chat-row:hover .gp-chat-unread,
      .gp-chat-row.gp-force-hover .gp-chat-unread {
        opacity: 0;
        transform: scale(0.6);
      }

      .gp-chat-kebab {
        position: relative;
        width: 24px;
        height: 24px;
        border-radius: var(--gp-radius-circle);
        border: none;
        background: transparent;
        display: flex;
        align-items: center;
        justify-content: center;
        color: var(--gp-fg-muted);
        cursor: pointer;
        opacity: 0;
        transition: background 0.15s ease, opacity 0.15s ease;
        flex-shrink: 0;
      }
      /* 视觉保持 24px 克制尺寸，透明热区扩展至 32px 以对齐行高（菲茨定律）。 */
      .gp-chat-kebab::after {
        content: '';
        position: absolute;
        inset: -4px;
        border-radius: var(--gp-radius-circle);
      }

      .gp-chat-kebab svg {
        width: 18px;
        height: 18px;
      }

      .gp-chat-row:focus-within .gp-chat-kebab,
      .gp-chat-row:hover .gp-chat-kebab,
      .gp-chat-row.gp-force-hover .gp-chat-kebab {
        opacity: 1;
      }

      .gp-chat-kebab:hover {
        background: var(--gp-bg-active);
        color: var(--gp-fg);
      }

      .gp-chat-empty {
        padding: 8px 16px 8px 52px;
        margin: 0;
        font-size: 12px;
        color: var(--gp-section);
        font-style: italic;
      }

      .gp-account-status {
        margin: 2px 8px 4px 16px;
        padding: 8px 0;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .gp-account-status-text {
        font-size: 12px;
        line-height: 17px;
        color: var(--gp-fg-muted);
      }

      .gp-account-status-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }

      .gp-account-status-btn {
        height: 26px;
        padding: 0 10px;
        border-radius: var(--gp-radius-pill);
        border: 1px solid color-mix(in srgb, var(--gp-fg-muted) 28%, transparent);
        background: transparent;
        color: var(--gp-fg);
        font-family: var(--gp-font);
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: background 0.12s ease, border-color 0.12s ease;
      }

      .gp-account-status-btn:hover {
        background: var(--gp-bg-hover);
      }

      .gp-account-status-btn:focus-visible {
        outline: 2px solid var(--gp-fg-muted);
        outline-offset: 1px;
      }
    `;

export function ensurePanelRoot(shadow: ShadowRoot): HTMLElement {
  let root = shadow.getElementById('gp-panel-root') as HTMLElement | null;
  if (!root) {
    root = document.createElement('div');
    root.id = 'gp-panel-root';
    shadow.appendChild(root);
  }
  if (!shadow.querySelector('style[data-gp="panel"]')) {
    const style = document.createElement('style');
    style.dataset.gp = 'panel';
    style.textContent = PANEL_STYLES_CSS;
    shadow.appendChild(style);
  }
  return root;
}
