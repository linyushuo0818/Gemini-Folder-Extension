import { UI_FONT_STACK } from './typography';
import { RADIUS_TOKENS_CSS } from './radii';

// 独立面板共用纯中性色阶与表面层级（去暖黄）；侧栏继续沿用 Gemini 的原生样式。
export const SURFACE_THEME_CSS = `
  ${RADIUS_TOKENS_CSS}
  :host {
    --gp-font-sans: ${UI_FONT_STACK};
    --gp-surface: #ffffff;
    --gp-surface-sunken: #f5f5f7;
    --gp-surface-footer: #fafafa;
    --gp-surface-elevated: #ededef;
    --gp-surface-selected: #e5e5e8;
    --gp-fg: #141416;
    --gp-fg-secondary: #48484c;
    --gp-fg-tertiary: #76767c;
    --gp-border: rgb(0 0 0 / .11);
    --gp-control-border: rgb(0 0 0 / .09);
    --gp-button-border: rgb(0 0 0 / .2);
    --gp-bg-hover: var(--gp-surface-elevated);
    --gp-bg-active: var(--gp-surface-elevated);
    --gp-accent: #3187f8;
    --gp-accent-fg: #ffffff;
    --gp-focus: rgb(0 0 0 / .36);
    --gp-input-focus-bg: #ffffff;
    --gp-input-focus-border: rgb(0 0 0 / .18);
    --gp-input-focus-shadow: 0 2px 8px rgb(0 0 0 / .07), 0 1px 2px rgb(0 0 0 / .04);
    --gp-danger: #c42c28;
    --gp-backdrop: rgb(0 0 0 / .26);
    --gp-backdrop-blur: blur(3px);
    --gp-shadow: inset 0 1px 0 rgb(255 255 255 / .8), 0 24px 64px rgb(0 0 0 / .14), 0 4px 12px rgb(0 0 0 / .05);
    --gp-shadow-menu: inset 0 1px 0 rgb(255 255 255 / .8), 0 12px 32px rgb(0 0 0 / .14), 0 2px 8px rgb(0 0 0 / .06);
    --gp-toast-bg: #141416;
    --gp-toast-fg: #ffffff;
    --gp-transition: .18s ease;
    color-scheme: light;
  }
  :host(.dark), :host([data-gp-theme="dark"]) {
    --gp-surface: #202124;
    --gp-surface-sunken: #292a2d;
    --gp-surface-footer: #1b1c1f;
    --gp-surface-elevated: #323338;
    --gp-surface-selected: #3c3d42;
    --gp-fg: #f5f5f7;
    --gp-fg-secondary: #c4c5ca;
    --gp-fg-tertiary: #94969d;
    --gp-border: rgb(255 255 255 / .14);
    --gp-control-border: rgb(255 255 255 / .1);
    --gp-button-border: rgb(255 255 255 / .24);
    --gp-accent: #3b8eff;
    --gp-accent-fg: #ffffff;
    --gp-focus: rgb(255 255 255 / .42);
    --gp-input-focus-bg: #2e3034;
    --gp-input-focus-border: rgb(255 255 255 / .2);
    --gp-input-focus-shadow: inset 0 1px 0 rgb(255 255 255 / .07), 0 2px 10px rgb(0 0 0 / .28);
    --gp-danger: #ff8680;
    --gp-backdrop: rgb(0 0 0 / .58);
    --gp-backdrop-blur: blur(4px);
    --gp-shadow: inset 0 1px 0 rgb(255 255 255 / .08), 0 24px 64px rgb(0 0 0 / .56), 0 4px 16px rgb(0 0 0 / .32);
    --gp-shadow-menu: inset 0 1px 0 rgb(255 255 255 / .08), 0 14px 36px rgb(0 0 0 / .48), 0 2px 10px rgb(0 0 0 / .28);
    --gp-toast-bg: #2e3034;
    --gp-toast-fg: #f5f5f7;
    color-scheme: dark;
  }
`;
