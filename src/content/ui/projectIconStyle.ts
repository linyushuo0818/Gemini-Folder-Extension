import { PROJECT_ICON_STYLES } from '../../shared/types';

const THUMB_POSITION_CSS = PROJECT_ICON_STYLES.map((_, index) => {
  const col = index + 1;
  const offset = index === 0
    ? '0'
    : `calc(${index * 100}% + var(--gp-segmented-gap) * ${index})`;
  return [
    `  .gp-icon-style-option:nth-of-type(${col}) { grid-column: ${col}; }`,
    `  .gp-icon-style-option:nth-of-type(${col}):has(input:checked) ~ .gp-icon-style-thumb {`,
    `    transform: translateX(${offset});`,
    `  }`
  ].join('\n');
}).join('\n');

export const PROJECT_ICON_STYLE_CSS = `
  :host {
    --gp-icon-switcher-track: #eae7df;
    --gp-icon-switcher-track-shadow: inset 0 1px 2px rgb(20 20 19 / .05);
    --gp-icon-switcher-active-bg: #ffffff;
    --gp-icon-switcher-active-shadow: 0 1px 3px rgb(20 20 19 / .12), 0 .5px 1px rgb(20 20 19 / .06);
    --gp-segmented-gap: 2px;
  }
  :host(.dark), :host([data-gp-theme="dark"]) {
    --gp-icon-switcher-track: #1d1d1b;
    --gp-icon-switcher-track-shadow: inset 0 1px 2px rgb(0 0 0 / .24);
    --gp-icon-switcher-active-bg: #40403c;
    --gp-icon-switcher-active-shadow: inset 0 1px 0 rgb(255 255 255 / .12), 0 1px 4px rgb(0 0 0 / .36);
  }
  .gp-icon-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    flex-wrap: wrap;
    width: 100%;
    min-width: 0;
  }
  .gp-icon-style-switcher {
    position: relative;
    direction: ltr;
    display: inline-grid;
    grid-template-columns: repeat(${PROJECT_ICON_STYLES.length}, minmax(0, 1fr));
    align-items: center;
    gap: var(--gp-segmented-gap);
    padding: var(--gp-segmented-inset);
    border-radius: var(--gp-radius-segmented);
    corner-shape: var(--gp-corner-shape);
    background: var(--gp-icon-switcher-track);
    box-shadow: var(--gp-icon-switcher-track-shadow);
    border: .5px solid var(--gp-border);
    max-width: 100%;
    flex-shrink: 0;
  }
  .gp-icon-style-thumb {
    grid-area: 1 / 1;
    z-index: 0;
    width: 100%;
    height: 100%;
    border-radius: var(--gp-radius-segmented-item);
    corner-shape: var(--gp-corner-shape);
    background: var(--gp-icon-switcher-active-bg);
    box-shadow: var(--gp-icon-switcher-active-shadow);
    pointer-events: none;
    transform: translateX(0);
    transition: transform 220ms var(--gp-motion-ease, cubic-bezier(0.22, 1, 0.36, 1));
  }
  .gp-icon-style-switcher[data-gp-motion-instant] .gp-icon-style-thumb,
  .gp-icon-style-switcher[data-gp-motion-instant] .gp-icon-style-option span {
    transition: none;
  }
${THUMB_POSITION_CSS}
  .gp-template-grid .gp-template-chip {
    color: var(--gp-grid-icon-color, var(--gp-fg));
  }
  [data-gp-icon-palette] .gp-template-grid .gp-template-chip {
    color: var(--gp-icon-palette-color);
  }
  .gp-icon-style-option {
    grid-row: 1;
    position: relative;
    z-index: 1;
    display: inline-flex;
    min-width: 0;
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
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    min-height: 26px;
    padding: 0 11px;
    border-radius: var(--gp-radius-segmented-item);
    corner-shape: var(--gp-corner-shape);
    font-family: var(--gp-font-sans);
    font-size: 12px;
    font-weight: 500;
    line-height: 16px;
    letter-spacing: 0;
    color: var(--gp-fg-tertiary);
    background: transparent;
    white-space: nowrap;
    user-select: none;
    transition: color 180ms ease;
  }
  @media (hover: hover) and (pointer: fine) {
    .gp-icon-style-option:hover input:not(:disabled):not(:checked) + span {
      color: var(--gp-fg-secondary);
    }
  }
  .gp-icon-style-option input:checked + span {
    color: var(--gp-fg);
  }
  @supports not selector(:has(*)) {
    .gp-icon-style-thumb { display: none; }
    .gp-icon-style-option input:checked + span {
      background: var(--gp-icon-switcher-active-bg);
      box-shadow: var(--gp-icon-switcher-active-shadow);
    }
  }
  .gp-icon-style-option input:focus-visible + span {
    outline: 2px solid var(--gp-focus);
    outline-offset: 2px;
  }
  .gp-icon-style-option input:disabled {
    cursor: not-allowed;
  }
  .gp-icon-style-option input:disabled + span {
    opacity: .55;
    cursor: not-allowed;
  }
  @media (pointer: coarse) {
    .gp-icon-style-option span {
      min-height: 32px;
      padding: 0 12px;
    }
  }
  @media (max-width: 360px) {
    .gp-icon-toolbar {
      gap: 6px 8px;
    }
    .gp-icon-style-option span {
      padding: 0 9px;
      font-size: 11.5px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .gp-icon-style-thumb {
      transition: none;
    }
    .gp-icon-style-option span {
      transition: color 120ms ease;
    }
  }
`;
