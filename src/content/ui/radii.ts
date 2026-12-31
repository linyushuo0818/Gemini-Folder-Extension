export const PILL_RADIUS = '999px';
export const CIRCLE_RADIUS = '50%';
export const MENU_ITEM_RADIUS = '12px';
export const CONTINUOUS_CORNER_SHAPE = 'superellipse(1.4)';
// 超椭圆 45° 斜角等距修正系数：alpha(K) = (1 - 1/sqrt(2)) / (1 - 2^(-1/2^K))；K=1.4 时为 1.268，保证直边与 45° 角间距严格相等。
export const CONTINUOUS_OFFSET_FACTOR = '1.268';

// 弹窗外圆角与底部 36px 胶囊/圆形按钮（半径 18px）及 14px 边距严格同心嵌套：18px + 14px = 32px。
export const RADIUS_TOKENS_CSS = `
  :host {
    --gp-corner-shape: round;
    --gp-corner-offset-k: 1;

    --gp-radius-pill: ${PILL_RADIUS};
    --gp-radius-circle: ${CIRCLE_RADIUS};
    --gp-radius-control: 12px;
    --gp-radius-chip: 14px;

    --gp-segmented-inset: 3px;
    --gp-radius-segmented-item: 8px;
    --gp-radius-segmented: calc(var(--gp-radius-segmented-item) + var(--gp-segmented-inset) * var(--gp-corner-offset-k) + .5px);

    --gp-project-action-height: 36px;
    --gp-project-footer-inset: 14px;
    --gp-radius-project-modal: 32px;

    --gp-prompt-action-height: 36px;
    --gp-prompt-footer-inset: 14px;
    --gp-radius-prompt-modal: 32px;
    --gp-radius-prompt-textarea: 18px;

    --gp-library-inset: 8px;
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
      --gp-radius-chip: 14px;
      --gp-radius-segmented-item: 10px;
      --gp-radius-menu-item: 15px;
    }
  }
`;
