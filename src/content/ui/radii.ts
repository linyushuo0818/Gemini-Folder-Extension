export const PILL_RADIUS = '999px';
export const CIRCLE_RADIUS = '50%';
export const MENU_ITEM_RADIUS = '12px';
export const CONTINUOUS_CORNER_SHAPE = 'superellipse(1.4)';
// 超椭圆 45° 斜角等距修正系数：alpha(K) = (1 - 1/sqrt(2)) / (1 - 2^(-1/2^K))；K=1.4 时为 1.268，保证直边与 45° 角间距严格相等。
export const CONTINUOUS_OFFSET_FACTOR = '1.268';

// 默认回退值直接对齐 Gemini 原生圆角（round: 菜单 20px / 12px / inset 8px）；
// 支持 corner-shape 时按 1.25× 做光学补偿（superellipse(1.4) 视觉与原圆度等大），外圆角用 R_inner + inset * k + border 保证 45° 等距。
export const RADIUS_TOKENS_CSS = `
  :host {
    --gp-corner-shape: round;
    --gp-corner-offset-k: 1;

    --gp-radius-pill: ${PILL_RADIUS};
    --gp-radius-circle: ${CIRCLE_RADIUS};
    --gp-radius-control: 12px;
    --gp-radius-chip: 10px;

    --gp-segmented-inset: 3px;
    --gp-radius-segmented-item: 8px;
    --gp-radius-segmented: calc(var(--gp-radius-segmented-item) + var(--gp-segmented-inset) * var(--gp-corner-offset-k) + .5px);

    --gp-project-action-height: 40px;
    --gp-project-footer-inset: 14px;
    --gp-radius-project-modal: calc(var(--gp-radius-control) + var(--gp-project-footer-inset) * var(--gp-corner-offset-k) + .5px);

    --gp-prompt-action-height: 36px;
    --gp-prompt-footer-inset: 14px;
    --gp-radius-prompt-modal: calc(var(--gp-radius-control) + var(--gp-prompt-footer-inset) * var(--gp-corner-offset-k) + .5px);
    --gp-radius-prompt-textarea: var(--gp-radius-control);

    --gp-library-inset: 12px;
    --gp-radius-library-item: var(--gp-radius-control);
    --gp-radius-library: calc(var(--gp-radius-library-item) + var(--gp-library-inset) * var(--gp-corner-offset-k) + .5px);

    --gp-menu-inset: 8px;
    --gp-menu-item-height: 36px;
    --gp-radius-menu-item: ${MENU_ITEM_RADIUS};
    --gp-radius-menu: calc(var(--gp-radius-menu-item) + var(--gp-menu-inset) * var(--gp-corner-offset-k) + .5px);
  }

  @supports (corner-shape: ${CONTINUOUS_CORNER_SHAPE}) {
    :host {
      --gp-corner-shape: ${CONTINUOUS_CORNER_SHAPE};
      --gp-corner-offset-k: ${CONTINUOUS_OFFSET_FACTOR};
      --gp-radius-control: 16px;
      --gp-radius-chip: 12px;
      --gp-radius-segmented-item: 10px;
      --gp-radius-menu-item: 15px;
    }
  }
`;
