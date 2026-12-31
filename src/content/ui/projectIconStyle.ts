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
    --gp-icon-switcher-track: light-dark(#f4f5f7, #222428);
    --gp-icon-switcher-active-bg: light-dark(rgb(44 52 65 / .1), rgb(255 255 255 / .16));
    --gp-glass-rim: light-dark(rgb(255 255 255 / .95), rgb(255 255 255 / .16));
    --gp-segmented-gap: 2px;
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
  .gp-icon-style-switcher {
    position: relative;
    direction: ltr;
    display: inline-grid;
    grid-template-columns: repeat(${PROJECT_ICON_STYLES.length}, minmax(0, 1fr));
    align-items: center;
    gap: var(--gp-segmented-gap);
    padding: var(--gp-segmented-inset);
    border-radius: var(--gp-radius-pill);
    background: var(--gp-icon-switcher-track);
    box-shadow: inset 0 1px 1px var(--gp-glass-rim), 0 2px 6px rgb(0 0 0 / .04);
    border: .5px solid var(--gp-border);
    max-width: 100%;
    flex-shrink: 0;
  }
  .gp-icon-style-thumb {
    grid-area: 1 / 1;
    z-index: 0;
    width: 100%;
    height: 100%;
    border-radius: var(--gp-radius-pill);
    background: var(--gp-icon-switcher-active-bg);
    box-shadow: inset 0 1px 1px var(--gp-glass-rim);
    pointer-events: none;
    transform: translateX(0);
    transition: transform 300ms cubic-bezier(.25, .88, .28, 1.08), scale 160ms ease, background-color 160ms ease;
  }
  .gp-icon-style-switcher:active .gp-icon-style-thumb {
    scale: 1.09 1.05;
    background-color: var(--gp-surface);
    box-shadow: inset 0 1px 1px var(--gp-glass-rim), 0 2px 8px rgb(0 0 0 / .13);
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
    min-height: 28px;
    width: 44px;
    border-radius: var(--gp-radius-pill);
    color: var(--gp-fg-secondary);
    background: transparent;
    pointer-events: none;
    transition: color 180ms ease;
  }
  /* 双色文件夹的轮廓比线框和实心更宽；文件夹主体的视觉重心略低。 */
  .gp-icon-style-option svg { width: 20px; height: 20px; transform: translateY(-.5px); }
  .gp-icon-style-option svg[data-gp-icon-style="duotone"] { width: 18px; height: 18px; }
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
      box-shadow: inset 0 1px 1px var(--gp-glass-rim);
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
      width: 46px;
    }
  }
  @media (max-width: 410px) {
    .gp-icon-toolbar {
      gap: 6px 8px;
    }
    .gp-icon-style-option span {
      width: 40px;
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
