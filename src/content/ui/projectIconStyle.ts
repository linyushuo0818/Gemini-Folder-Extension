export const PROJECT_ICON_STYLE_CSS = `
  :host {
    --gp-icon-switcher-track: light-dark(#f5f5f7, #292a2d);
    --gp-icon-switcher-active-bg: light-dark(rgb(0 0 0 / .07), rgb(255 255 255 / .12));
    --gp-glass-rim: light-dark(rgb(255 255 255 / .95), rgb(255 255 255 / .16));
  }
  .gp-icon-toolbar {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    flex-wrap: wrap;
    width: 100%;
    min-width: 0;
  }
  .gp-style-picker-wrap {
    position: relative;
    flex-shrink: 0;
  }
  .gp-style-picker {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 36px;
    min-width: 132px;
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
  .gp-style-picker:hover {
    background: var(--gp-bg-hover);
    border-color: var(--gp-border);
  }
  .gp-style-picker:focus-visible {
    outline: 2px solid var(--gp-focus);
    outline-offset: 2px;
  }
  .gp-style-picker > svg {
    margin-left: auto;
    color: var(--gp-fg-secondary);
    transition: transform 200ms ease;
  }
  .gp-style-picker[aria-expanded="true"] > svg {
    transform: rotate(180deg);
  }
  .gp-style-sample {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    flex-shrink: 0;
    color: var(--gp-grid-icon-color, var(--gp-fg));
  }
  .gp-style-sample svg {
    width: 18px;
    height: 18px;
    display: block;
  }
  .gp-icon-style-switcher {
    position: absolute;
    z-index: 3;
    top: calc(100% + 8px);
    right: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 152px;
    padding: 6px;
    border: .5px solid var(--gp-border);
    border-radius: 20px;
    corner-shape: round;
    background: light-dark(rgb(255 255 255 / .94), rgb(36 37 41 / .94));
    backdrop-filter: blur(24px) saturate(120%);
    box-shadow: inset 0 1px 0 var(--gp-glass-rim), 0 10px 32px rgb(0 0 0 / .14), 0 2px 6px rgb(0 0 0 / .06);
    transform-origin: 82% 0;
    transition: opacity 160ms ease, transform 240ms cubic-bezier(.22, .86, .28, 1.06), display 200ms allow-discrete;
  }
  .gp-icon-style-switcher[hidden] {
    display: none;
    opacity: 0;
    transform: translateY(-8px) scale(.84);
    pointer-events: none;
  }
  @starting-style {
    .gp-icon-style-switcher:not([hidden]) {
      opacity: 0;
      transform: translateY(-10px) scale(.78);
    }
  }
  .gp-icon-style-switcher[data-gp-motion-instant],
  .gp-icon-style-switcher[data-gp-motion-instant] .gp-icon-style-option span {
    transition: none;
  }
  .gp-template-grid .gp-template-chip {
    color: var(--gp-grid-icon-color, var(--gp-fg));
  }
  [data-gp-icon-palette] .gp-template-grid .gp-template-chip {
    color: var(--gp-icon-palette-color);
  }
  .gp-icon-style-option {
    position: relative;
    display: flex;
    width: 100%;
    margin: 0;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }
  /* 保留覆盖选项区域的真实尺寸，确保键盘焦点、弹窗 Tab 捕获与触屏点击均可命中原生 radio。 */
  .gp-icon-style-option input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: pointer;
    appearance: none;
    -webkit-appearance: none;
  }
  .gp-icon-style-option span {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    height: 34px;
    padding: 0 12px;
    border-radius: var(--gp-radius-pill);
    color: var(--gp-fg-secondary);
    background: transparent;
    font: 500 13.5px var(--gp-font);
    pointer-events: none;
    transition: background-color 140ms ease, color 140ms ease;
  }
  .gp-icon-style-option em {
    font-style: normal;
  }
  .gp-icon-style-option svg {
    width: 18px;
    height: 18px;
    flex-shrink: 0;
    color: var(--gp-grid-icon-color, currentColor);
  }
  @media (hover: hover) and (pointer: fine) {
    .gp-icon-style-option:hover input:not(:disabled) + span {
      background: var(--gp-bg-hover);
      color: var(--gp-fg);
    }
  }
  .gp-icon-style-option input:checked + span {
    background: var(--gp-icon-switcher-active-bg);
    color: var(--gp-fg);
    font-weight: 600;
  }
  .gp-icon-style-option input:focus-visible + span {
    outline: 2px solid var(--gp-focus);
    outline-offset: -2px;
  }
  .gp-icon-style-option input:disabled {
    cursor: not-allowed;
  }
  .gp-icon-style-option input:disabled + span {
    opacity: .55;
    cursor: not-allowed;
  }
  @media (max-width: 410px) {
    .gp-icon-toolbar {
      gap: 6px 8px;
    }
    .gp-style-picker {
      min-width: 0;
      gap: 6px;
      padding: 0 10px;
    }
  }
  @media (max-width: 369px) {
    .gp-style-name {
      display: none;
    }
  }
  @media (prefers-reduced-transparency: reduce) {
    .gp-icon-style-switcher {
      background: var(--gp-surface);
      backdrop-filter: none;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .gp-icon-style-switcher,
    .gp-style-picker > svg,
    .gp-icon-style-option span {
      transition: none;
    }
  }
`;
