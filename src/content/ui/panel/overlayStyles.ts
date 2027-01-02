import { COLOR_OPTIONS, MULTICOLOR_ICON_PALETTE } from '../icons';
import { SHADOW_GLASS_CSS } from '../liquidGlass';
import { PROJECT_ICON_STYLE_CSS } from '../projectIconStyle';
import { MOVE_PIN_CSS } from '../projectList';
import { SURFACE_THEME_CSS } from '../surfaceTheme';
import { PANEL_TITLE_TYPOGRAPHY } from '../typography';

export const OVERLAY_STYLES_CSS = `
  ${SURFACE_THEME_CSS}
  ${SHADOW_GLASS_CSS}
  ${PROJECT_ICON_STYLE_CSS}
  :host {
    all: initial;
    color: var(--gp-fg);
    --gp-font: var(--gp-font-sans);
    --gp-fg-muted: var(--gp-fg-secondary);
    --gp-muted: var(--gp-fg-tertiary);
    --gp-hover: var(--gp-bg-hover);
    --gp-hover-strong: var(--gp-bg-active);
    --gp-chip-idle-opacity: .9;
    --gp-chip-hover-bg: var(--gp-surface-footer);
    --gp-on-accent: var(--gp-accent-fg);
    --gp-name-inset: 4px;
  }
  :host(.dark), :host([data-gp-theme="dark"]) {
    --gp-chip-idle-opacity: 1;
    --gp-chip-hover-bg: #2e3034;
    --gp-tooltip-text: #141416;
  }

  /* 宿主的行内 all: initial 会重置 color-scheme，在 Shadow DOM 内恢复主题。 */
  #gp-overlay-layer { color-scheme: light; }
  :host(.dark) #gp-overlay-layer, :host([data-gp-theme="dark"]) #gp-overlay-layer { color-scheme: dark; }

  .gp-floating-tooltip {
    position: fixed;
    z-index: 2147483646;
    pointer-events: none;
    box-sizing: border-box;
    max-width: calc(100vw - 16px);
    padding: 5px 9px;
    border-radius: 6px;
    background: var(--gp-fg);
    color: var(--gp-tooltip-text, white);
    font: 500 12px/16px var(--gp-font);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    box-shadow: var(--gp-shadow-sm, 0 2px 8px rgb(20 20 19 / .14));
  }

  .gp-pending-new-chat {
    position: fixed;
    bottom: 92px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 6px;
    box-sizing: border-box;
    max-width: calc(100vw - 16px);
    padding: 4px 5px 4px 10px;
    border: 1px solid var(--gp-border);
    border-radius: var(--gp-radius-pill);
    background: var(--gp-surface);
    color: var(--gp-fg);
    box-shadow: var(--gp-shadow-sm, 0 2px 8px rgb(20 20 19 / .14));
    font: 400 12px/16px var(--gp-font);
    pointer-events: none;
  }
  .gp-pending-new-chat[hidden] { display: none; }
  .gp-pending-chat-icon { display: flex; flex: 0 0 16px; color: var(--gp-fg-muted); }
  .gp-pending-chat-icon svg { width: 16px; height: 16px; }
  .gp-pending-chat-label { display: flex; gap: 4px; min-width: 0; white-space: nowrap; }
  .gp-pending-chat-label strong { max-width: 240px; overflow: hidden; text-overflow: ellipsis; font-weight: 600; }
  .gp-pending-chat-cancel {
    display: grid;
    place-items: center;
    flex: 0 0 24px;
    width: 24px;
    height: 24px;
    padding: 0;
    border: none;
    border-radius: var(--gp-radius-circle);
    background: transparent;
    color: var(--gp-fg-muted);
    cursor: pointer;
    pointer-events: auto;
  }
  .gp-pending-chat-cancel:hover { background: var(--gp-bg-active); color: var(--gp-fg); }
  .gp-pending-chat-cancel:focus-visible { outline: 2px solid var(--gp-fg-muted); outline-offset: -2px; }

  .gp-modal-backdrop {
    position: fixed;
    inset: 0;
    background: var(--gp-backdrop);
    backdrop-filter: var(--gp-backdrop-blur);
    display: none;
    align-items: center;
    justify-content: center;
    pointer-events: auto;
  }
  .gp-modal {
    --gp-icon-columns: 10;
    --gp-action-width: 124px;
    --gp-action-height: var(--gp-project-action-height);
    --gp-panel-inset: 14px;
    background: var(--gp-surface);
    box-sizing: border-box;
    width: 600px;
    max-width: calc(100vw - 32px);
    max-height: calc(100dvh - 32px);
    box-shadow: var(--gp-shadow);
    border: .5px solid var(--gp-border);
    border-radius: var(--gp-radius-project-modal);
    corner-shape: var(--gp-corner-shape);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    font: 14px/1.4 var(--gp-font);
    color: var(--gp-fg);
    position: relative;
  }
  .gp-sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }
  .gp-modal-body {
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    padding: var(--gp-panel-inset) var(--gp-panel-inset) 10px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .gp-modal-header + .gp-modal-body {
    padding-top: 14px;
  }
  .gp-modal-body > * { flex-shrink: 0; }
  .gp-modal-header, .gp-modal-actions { flex-shrink: 0; }
  .gp-modal, .gp-modal * { box-sizing: border-box; }
  .gp-form-status { margin: 0; font: 13px/1.5 var(--gp-font); color: var(--gp-danger); }
  .gp-form-status:empty { display: none; }
  .gp-modal[aria-busy="true"] { cursor: progress; }
  .gp-modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 20px 20px 0;
    width: 100%;
    font-size: 19px;
    font-weight: 800;
    font-family: var(--gp-font);
    letter-spacing: 0.01em;
    color: var(--gp-fg);
  }
  .gp-modal-header [data-gp-modal-title] {
    ${PANEL_TITLE_TYPOGRAPHY}
    margin: 0;
    font-style: normal;
  }
  .gp-modal-close {
    border: none;
    background: transparent;
    font-size: 18px;
    cursor: pointer;
    color: var(--gp-muted);
    width: 32px;
    height: 32px;
    flex: 0 0 32px;
    border-radius: var(--gp-radius-circle);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-right: 0;
    transition: background var(--gp-transition);
  }
  .gp-modal-close svg { width: 18px; height: 18px; }
  .gp-modal-close:hover { background: var(--gp-hover); }
  .gp-namebox {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    height: 36px;
    border: 1px solid var(--gp-control-border);
    border-radius: var(--gp-radius-pill);
    corner-shape: round;
    padding: 0 16px 0 6px;
    position: relative;
    background: var(--gp-surface-sunken);
    box-shadow: inset 0 1px 0 var(--gp-glass-rim);
    transition: background-color var(--gp-transition), border-color var(--gp-transition), box-shadow var(--gp-transition);
  }
  .gp-namebox:focus-within {
    background: var(--gp-input-focus-bg);
    border-color: var(--gp-input-focus-border);
    box-shadow: var(--gp-input-focus-shadow);
  }
  .gp-icon-button {
    width: 30px;
    height: 30px;
    border: none;
    border-radius: var(--gp-radius-circle);
    background: transparent;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: default;
    color: var(--gp-fg);
    flex: 0 0 30px;
    margin-left: 6px;
  }
  .gp-icon-button svg { width: 22px; height: 22px; stroke-width: 1.8; }
  .gp-name-input {
    flex: 1;
    min-width: 0;
    border: none;
    outline: none;
    background: transparent;
    font-size: 14px;
    color: var(--gp-fg);
    font-family: var(--gp-font);
  }
  .gp-name-input::placeholder { color: var(--gp-muted); }
  .gp-template-row { display: flex; flex-direction: column; gap: 12px; width: 100%; }
  .gp-template-grid {
    display: grid;
    grid-template-columns: repeat(var(--gp-icon-columns), minmax(0, 1fr));
    gap: 8px;
    width: 100%;
  }
  .gp-template-chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    min-width: 0;
    aspect-ratio: 1;
    min-height: 36px;
    padding: 0;
    border-radius: var(--gp-radius-chip);
    corner-shape: round;
    border: 0;
    cursor: pointer;
    background: transparent;
    transition: background-color var(--gp-transition), box-shadow var(--gp-transition);
    flex: 0 0 auto;
  }
  .gp-icon-toolbar:has(.gp-color-picker[aria-expanded="true"], .gp-style-picker[aria-expanded="true"]) + .gp-template-grid .gp-template-chip.selected {
    background: transparent;
    box-shadow: none;
  }
  .gp-template-chip:hover { background: var(--gp-chip-hover-bg); }
  .gp-template-chip.selected {
    background: color-mix(in srgb, currentColor 14%, transparent);
    box-shadow: none;
  }
  .gp-template-chip svg {
    width: 24px;
    height: 24px;
    stroke-width: 1.8;
    opacity: var(--gp-chip-idle-opacity);
    transition: opacity var(--gp-transition), transform var(--gp-transition);
  }
  :host(.dark) .gp-template-chip svg,
  :host([data-gp-theme="dark"]) .gp-template-chip svg {
    color: color-mix(in srgb, currentColor 80%, white);
  }
  .gp-template-chip:hover svg { opacity: 1; }
  .gp-template-chip.selected svg { opacity: 1; transform: scale(1.06); }
  .gp-template-chip:focus-visible, .gp-color-dot:focus-visible, .gp-modal-close:focus-visible, .gp-tool-button:focus-visible, .gp-primary:focus-visible { outline: 2px solid var(--gp-focus); outline-offset: 2px; }

  .gp-color-picker {
    display: flex;
    align-items: center;
    gap: 9px;
    height: 36px;
    min-width: 146px;
    padding: 0 12px;
    border: 1px solid var(--gp-control-border);
    border-radius: var(--gp-radius-pill);
    background: var(--gp-icon-switcher-track);
    box-shadow: inset 0 1px 0 var(--gp-glass-rim), 0 1px 3px rgb(0 0 0 / .04);
    font: 500 14px var(--gp-font);
    color: var(--gp-fg);
    cursor: pointer;
    transition: background-color var(--gp-transition), border-color var(--gp-transition);
  }
  .gp-color-picker:hover {
    background: var(--gp-bg-hover);
    border-color: var(--gp-border);
  }
  .gp-color-picker:focus-visible { outline: 2px solid var(--gp-focus); outline-offset: 2px; }
  .gp-color-picker svg { margin-left: auto; color: var(--gp-fg-secondary); transition: transform 200ms ease; }
  .gp-color-picker[aria-expanded="true"] svg { transform: rotate(180deg); }
  .gp-color-sample { width: 17px; height: 17px; border-radius: 50%; background: var(--gp-choice-color); }
  .gp-color-row {
    position: absolute;
    z-index: 3;
    top: calc(100% + 8px);
    left: 0;
    display: grid;
    grid-template-columns: repeat(${COLOR_OPTIONS.length + 1}, minmax(0, 1fr));
    gap: 2px;
    width: min(320px, 100%);
    padding: 8px;
    border: .5px solid var(--gp-border);
    border-radius: var(--gp-radius-pill);
    transform-origin: 22% 0;
    transition: opacity 160ms ease, transform 250ms cubic-bezier(.22,.86,.28,1.06), display 200ms allow-discrete;
  }
  .gp-color-row[hidden] { display: none; opacity: 0; transform: translateY(-8px) scale(.76); pointer-events: none; }
  @starting-style { .gp-color-row:not([hidden]) { opacity: 0; transform: translateY(-12px) scale(.64,.75); } }
  @media (max-width: 410px) {
    .gp-color-picker { min-width: 0; gap: 6px; padding: 0 10px; }
    .gp-color-row { width: 136px; grid-template-columns: repeat(3, 1fr); border-radius: var(--gp-radius-menu); }
  }
  @media (max-width: 369px) {
    .gp-color-name { display: none; }
  }
  .gp-color-dot {
    width: 100%;
    aspect-ratio: 1;
    border-radius: var(--gp-radius-circle);
    border: 0;
    background: transparent;
    cursor: pointer;
    padding: 0;
    position: relative;
    transition: background-color var(--gp-transition), box-shadow var(--gp-transition);
  }
  .gp-color-dot::before {
    content: '';
    position: absolute;
    inset: 6px;
    border-radius: var(--gp-radius-circle);
    background: var(--gp-choice-color);
    opacity: .88;
    transform: scale(.9);
    transition: opacity var(--gp-transition), transform var(--gp-transition), box-shadow var(--gp-transition);
  }
  .gp-color-dot:hover { background: var(--gp-chip-hover-bg); }
  .gp-color-dot:hover::before { opacity: 1; transform: scale(.98); }
  .gp-color-dot.selected { background: transparent; }
  .gp-color-dot.selected::before {
    opacity: 1;
    transform: scale(1);
    box-shadow: 0 0 0 2px var(--gp-surface), 0 0 0 3.5px var(--gp-fg);
  }
  .gp-color-adaptive { --gp-choice-color: var(--gp-fg); }
  .gp-color-multicolor {
    --gp-choice-color: conic-gradient(${MULTICOLOR_ICON_PALETTE.map((color, index) => {
      const step = 1 / MULTICOLOR_ICON_PALETTE.length;
      return `${color} ${index * step}turn ${(index + 1) * step}turn`;
    }).join(', ')});
  }

  .gp-modal-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    padding: 6px var(--gp-project-footer-inset) var(--gp-project-footer-inset);
    background: var(--gp-surface);
  }
  .gp-project-actions { justify-content: space-between; }
  .gp-project-actions .gp-tool-button { min-width: 0; }
  .gp-project-actions .gp-primary {
    width: var(--gp-action-height);
    min-width: 0;
    padding: 0;
    border-radius: var(--gp-radius-circle);
    corner-shape: round;
  }
  .gp-modal[aria-busy="true"] .gp-project-actions .gp-primary svg { display: none; }
  .gp-modal[aria-busy="true"] .gp-project-actions .gp-primary::after {
    content: '';
    width: 16px;
    height: 16px;
    border: 2px solid currentColor;
    border-right-color: transparent;
    border-radius: 50%;
    animation: gp-save-spin .8s linear infinite;
  }
  @keyframes gp-save-spin { to { transform: rotate(1turn); } }
  @media (prefers-reduced-motion: reduce) {
    .gp-modal[aria-busy="true"] .gp-project-actions .gp-primary::after { animation: none; }
  }
  .gp-legacy-drive-modal {
    width: 480px;
  }
  .gp-legacy-drive-body {
    gap: 12px;
  }
  .gp-legacy-drive-copy {
    margin: 0;
    font-size: 14px;
    line-height: 1.5;
    color: var(--gp-fg-secondary);
  }
  .gp-legacy-drive-actions {
    flex-wrap: wrap;
  }
  .gp-primary, .gp-tool-button {
    min-width: 88px;
    height: var(--gp-action-height);
    border-radius: var(--gp-radius-pill);
    corner-shape: round;
    font-family: var(--gp-font);
    letter-spacing: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    box-shadow: none;
    -webkit-font-smoothing: antialiased;
    -webkit-text-stroke: 0 transparent;
    text-shadow: none;
    paint-order: normal;
  }
  .gp-tool-button {
    padding: 0 18px;
    border: 1px solid var(--gp-control-border);
    background: var(--gp-surface-sunken);
    color: var(--gp-fg-secondary);
    font-size: 14px;
    font-weight: 500;
    gap: 9px;
    transition: background var(--gp-transition), border-color var(--gp-transition), color var(--gp-transition);
  }
  .gp-tool-button:hover { background: var(--gp-hover); border-color: var(--gp-border); color: var(--gp-fg); }
  .gp-tool-button svg { width: 20px; height: 20px; fill: none; flex: 0 0 20px; display: block; }
  .gp-tool-button span {
    display: inline-block;
    line-height: 1;
    -webkit-text-stroke: 0 transparent;
    -webkit-text-fill-color: currentColor;
    text-shadow: none;
    paint-order: normal;
  }
  .gp-primary {
    background: var(--gp-accent);
    color: var(--gp-on-accent);
    border: 1px solid var(--gp-accent);
    padding: 0 22px;
    font-size: 14px;
    font-weight: 600;
    transition: background var(--gp-transition), border-color var(--gp-transition), transform var(--gp-transition);
    overflow: hidden;
  }
  .gp-primary:hover { background: var(--gp-accent); border-color: var(--gp-accent); opacity: .88; transform: none; }
  :host(.dark) .gp-primary:hover { background: var(--gp-accent); border-color: var(--gp-accent); }
  .gp-primary:disabled {
    background: var(--gp-surface-elevated);
    border-color: transparent;
    color: var(--gp-muted);
    cursor: not-allowed;
    box-shadow: none;
  }

  .gp-menu {
    position: fixed;
    min-width: 220px;
    background: var(--gp-surface);
    border-radius: var(--gp-radius-menu);
    corner-shape: var(--gp-corner-shape);
    box-shadow: var(--gp-shadow-menu);
    border: .5px solid var(--gp-border);
    padding: var(--gp-menu-inset);
    display: none;
    pointer-events: auto;
    font-family: var(--gp-font);
    color: var(--gp-fg);
    z-index: 2147483647;
  }
  .gp-menu:focus { outline: none; }
  .gp-menu-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 6px 12px;
    border-radius: var(--gp-radius-menu-item);
    corner-shape: var(--gp-corner-shape);
    cursor: pointer;
    font-size: 14px;
    font-weight: 500;
    color: var(--gp-fg);
    line-height: 20px;
    transition: background var(--gp-transition), color var(--gp-transition);
  }
  .gp-menu-item:hover { background: var(--gp-hover); transform: none; }
  .gp-menu-item.danger { color: var(--gp-danger); }
  .gp-color-row, .gp-project-menu, .gp-section-menu, .gp-submenu {
    --gp-hover: light-dark(rgb(38 48 64 / .07), rgb(255 255 255 / .1));
    background: light-dark(rgb(252 253 255 / .84), rgb(32 33 36 / .88));
    backdrop-filter: blur(24px) saturate(120%);
    box-shadow: inset 0 1px 0 var(--gp-glass-rim), 0 10px 32px rgb(10 18 32 / .14), 0 2px 6px rgb(10 18 32 / .06);
  }
  /* 父菜单内部挂载 position: fixed 子菜单：禁止在 .gp-chat-menu 自身设置 backdrop-filter/transform，改由伪元素承载磨砂玻璃以免劫持子菜单包含块。 */
  .gp-chat-menu {
    --gp-hover: light-dark(rgb(38 48 64 / .07), rgb(255 255 255 / .1));
    background: transparent;
    box-shadow: inset 0 1px 0 var(--gp-glass-rim), 0 10px 32px rgb(10 18 32 / .14), 0 2px 6px rgb(10 18 32 / .06);
  }
  .gp-chat-menu::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
    corner-shape: inherit;
    background: light-dark(rgb(252 253 255 / .84), rgb(32 33 36 / .88));
    backdrop-filter: blur(24px) saturate(120%);
    pointer-events: none;
  }
  .gp-project-menu[data-gp-motion="menu"]:not([data-gp-motion-state="open"]) { transform: scale(.86); }
  .gp-project-menu {
    --gp-danger: light-dark(#c42c28, #ff8680);
    width: max-content;
    min-width: min(168px, 100vw - 16px);
    max-width: calc(100vw - 16px);
    box-sizing: border-box;
    padding: var(--gp-menu-inset);
    border-radius: var(--gp-radius-menu);
  }
  .gp-menu .gp-menu-item {
    width: 100%;
    min-height: var(--gp-menu-item-height);
    justify-content: flex-start;
    gap: 10px;
    padding: 0 12px;
    border: 0;
    background: transparent;
    box-sizing: border-box;
    font-family: inherit;
    text-align: left;
    font-size: 14px;
    font-weight: 500;
  }
  .gp-menu .gp-menu-item svg { flex: 0 0 18px; }
  .gp-menu .gp-menu-item:hover, .gp-menu .gp-menu-item:focus-visible { background: var(--gp-hover); }
  .gp-menu .gp-menu-item:focus-visible { outline: 2px solid var(--gp-focus); outline-offset: -2px; }
  .gp-menu .gp-menu-item:disabled { cursor: wait; opacity: 0.6; }
  .gp-menu .gp-menu-item.danger.confirming,
  .gp-menu .gp-menu-item.danger.confirming:hover,
  .gp-menu .gp-menu-item.danger.confirming:focus-visible {
    background: color-mix(in srgb, var(--gp-danger) 12%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--gp-danger) 55%, transparent);
    font-weight: 600;
  }
  .gp-menu-confirm-hint { font-size: 11.5px; line-height: 1.35; color: var(--gp-muted); padding: 4px 12px 2px; max-width: 196px; }
  .gp-menu-confirm-hint[hidden] { display: none; }

  .gp-section-menu {
    width: 264px;
    max-width: calc(100vw - 16px);
    max-height: calc(100vh - 16px);
    overflow-y: auto;
    overscroll-behavior: contain;
    box-sizing: border-box;
    padding: var(--gp-menu-inset);
    border-radius: var(--gp-radius-menu);
    corner-shape: var(--gp-corner-shape);
  }
  .gp-section-menu [hidden] { display: none; }
  .gp-section-menu-list { display: flex; flex-direction: column; gap: 2px; }
  .gp-section-menu .gp-menu-item {
    min-height: 36px;
    padding: 6px 12px;
    gap: 10px;
    border-radius: var(--gp-radius-menu-item);
    corner-shape: var(--gp-corner-shape);
  }
  .gp-section-menu .gp-menu-item svg { width: 18px; height: 18px; flex: 0 0 18px; display: block; }
  .gp-section-menu .gp-sync-row { min-height: 44px; padding: 7px 12px; align-items: center; }
  .gp-section-menu .gp-sync-header {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    padding: 7px 12px;
    box-sizing: border-box;
    border-radius: var(--gp-radius-menu-item);
    corner-shape: var(--gp-corner-shape);
  }
  .gp-section-menu .gp-sync-header svg { width: 18px; height: 18px; flex: 0 0 18px; display: block; }
  .gp-sync-copy { flex: 1 1 auto; display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .gp-sync-title { font-size: 14px; font-weight: 600; line-height: 18px; color: var(--gp-fg); }
  .gp-sync-meta { font-size: 12px; font-weight: 400; line-height: 15px; color: var(--gp-muted); }
  .gp-drive-status-dot { width: 7px; height: 7px; flex: 0 0 7px; margin-left: 10px; border-radius: var(--gp-radius-circle); background: #2f9e5b; }
  .gp-drive-status-dot.warn { background: #b5653f; }
  :host(.dark) .gp-drive-status-dot.warn, :host([data-gp-theme="dark"]) .gp-drive-status-dot.warn { background: #e0a28b; }
  .gp-menu-divider { height: 1px; background: var(--gp-border); margin: 4px 12px; }
  .gp-menu-toggle-label { flex: 1 1 auto; min-width: 0; }
  .gp-menu-switch {
    --gp-knob-shift: 16px;
    flex: 0 0 38px;
    width: 38px;
    height: 22px;
    padding: 2px;
    box-sizing: border-box;
    border-radius: var(--gp-radius-pill);
    background: color-mix(in srgb, var(--gp-fg) 22%, transparent);
    display: inline-flex;
    align-items: center;
    justify-content: flex-start;
    transition: background-color 200ms ease;
  }
  .gp-menu-switch:dir(rtl) { --gp-knob-shift: -16px; }
  .gp-menu-switch.checked { background: var(--gp-accent); }
  .gp-menu-switch-knob {
    display: block;
    flex: 0 0 18px;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: #ffffff;
    box-shadow: 0 1px 2.5px rgb(0 0 0 / .22);
    transition: transform 240ms cubic-bezier(.22,.8,.3,1.08), scale 140ms ease, background-color 140ms ease;
  }
  .gp-menu-switch.checked .gp-menu-switch-knob { transform: translateX(var(--gp-knob-shift)); }
  .gp-menu-item:active .gp-menu-switch-knob { scale: 1.08; background: rgb(255 255 255 / .92); }
  @media (prefers-reduced-transparency: reduce) {
    .gp-color-row, .gp-project-menu, .gp-section-menu, .gp-submenu, .gp-chat-menu::before { background: var(--gp-surface); backdrop-filter: none; }
  }
  .gp-sync-row-wrap { display: flex; align-items: center; gap: 2px; }
  .gp-sync-row-wrap .gp-sync-row, .gp-sync-row-wrap .gp-sync-header { flex: 1 1 auto; min-width: 0; width: auto; }
  .gp-sync-help-btn {
    width: 28px;
    height: 28px;
    flex: 0 0 28px;
    margin-right: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: var(--gp-radius-circle);
    background: transparent;
    color: var(--gp-muted);
    opacity: 0.72;
    cursor: pointer;
    padding: 0;
    transition: background-color 0.15s ease, color 0.15s ease, opacity 0.15s ease;
  }
  .gp-sync-help-btn svg { width: 16px; height: 16px; flex: 0 0 16px; display: block; }
  .gp-sync-help-btn:hover, .gp-sync-help-btn.active { background: var(--gp-hover); color: var(--gp-fg); opacity: 1; }
  .gp-sync-help-btn:focus-visible { outline: 2px solid var(--gp-focus); outline-offset: -2px; opacity: 1; }
  .gp-sync-help-collapse {
    display: grid;
    grid-template-rows: 0fr;
    opacity: 0;
    transition: grid-template-rows 180ms var(--gp-motion-ease), opacity 150ms var(--gp-motion-ease);
  }
  .gp-sync-help-collapse.open { grid-template-rows: 1fr; opacity: 1; }
  .gp-sync-help-inner { overflow: hidden; }
  .gp-sync-help-card {
    margin: 4px 0 6px;
    padding: 10px 12px;
    border-radius: var(--gp-radius-menu-item);
    corner-shape: var(--gp-corner-shape);
    background: var(--gp-surface-footer);
    color: var(--gp-fg-secondary);
    font-size: 12px;
    line-height: 1.45;
    white-space: normal;
  }

  /* Chat menu item with icons */
  .gp-chat-menu {
    width: max-content;
    min-width: 0;
    max-width: calc(100vw - 16px);
    box-sizing: border-box;
    padding: var(--gp-menu-inset);
    border-radius: var(--gp-radius-menu);
  }
  .gp-chat-menu .gp-menu-item {
    justify-content: flex-start;
    gap: 10px;
    min-height: var(--gp-menu-item-height);
    padding: 0 12px;
    font-size: 14px;
    font-weight: 500;
  }
  .gp-chat-menu .gp-menu-item svg { width: 18px; height: 18px; flex-shrink: 0; }
  .gp-chat-menu .gp-menu-item span { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
  .gp-chat-menu .gp-submenu-arrow { flex: 0 0 16px; width: 16px; height: 16px; }

  /* Submenu trigger arrow */
  .gp-submenu-arrow { width: 16px; height: 16px; margin-left: auto; opacity: 0.6; }

  /* Submenu panel */
  .gp-submenu {
    position: fixed;
    width: max-content;
    min-width: 0;
    max-width: calc(100vw - 16px);
    max-height: calc(100vh - 16px);
    overflow-y: auto;
    overscroll-behavior: contain;
    box-sizing: border-box;
    background: var(--gp-surface);
    border-radius: var(--gp-radius-menu);
    corner-shape: var(--gp-corner-shape);
    box-shadow: var(--gp-shadow-menu);
    border: .5px solid var(--gp-border);
    padding: var(--gp-menu-inset);
    display: none;
    z-index: 2147483647;
    font-family: var(--gp-font);
  }
  .gp-submenu .gp-menu-item { justify-content: flex-start; gap: 10px; min-height: var(--gp-menu-item-height); padding: 0 12px; font-size: 14px; }
  .gp-submenu .gp-menu-item svg { width: 18px; height: 18px; }
  ${MOVE_PIN_CSS}
  @media (max-width: 560px) { .gp-modal { --gp-icon-columns: 8; } }
  @media (max-width: 440px) { .gp-modal { --gp-icon-columns: 6; } .gp-template-grid { gap: 4px; } }
  @media (max-width: 360px) { .gp-modal { --gp-icon-columns: 5; } }
  @media (prefers-reduced-motion: reduce) { .gp-modal *, .gp-menu *, .gp-submenu * { transition: none !important; } }
  .gp-toast {
    position: fixed;
    bottom: 24px;
    right: 24px;
    background: var(--gp-toast-bg);
    color: var(--gp-toast-fg);
    padding: 10px 16px;
    border-radius: var(--gp-radius-pill);
    font-size: 13px;
    font-weight: 500;
    display: none;
    align-items: center;
    gap: 10px;
    pointer-events: auto;
    border: .5px solid var(--gp-border);
    box-shadow: var(--gp-shadow-menu);
    font-family: var(--gp-font);
  }
  .gp-toast-action {
    border: 0;
    background: color-mix(in srgb, currentColor 16%, transparent);
    color: inherit;
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    line-height: 1;
    padding: 5px 10px;
    margin: -3px -6px -3px 2px;
    border-radius: var(--gp-radius-pill);
    cursor: pointer;
    transition: background-color 140ms ease, transform 120ms var(--gp-motion-ease);
  }
  .gp-toast-action:hover { background: color-mix(in srgb, currentColor 26%, transparent); }
  .gp-toast-action:active { transform: scale(.96); }
  .gp-toast-action:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
`;

export function ensureOverlayLayer(shadow: ShadowRoot): HTMLElement {
  let layer = shadow.getElementById('gp-overlay-layer') as HTMLElement | null;
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'gp-overlay-layer';
    shadow.appendChild(layer);
  }
  if (!shadow.querySelector('style[data-gp="overlay"]')) {
    const style = document.createElement('style');
    style.dataset.gp = 'overlay';
    style.textContent = OVERLAY_STYLES_CSS;
    shadow.appendChild(style);
  }
  return layer;
}
