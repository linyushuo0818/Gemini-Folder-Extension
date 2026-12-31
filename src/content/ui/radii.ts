export const PILL_RADIUS = '999px';
export const CIRCLE_RADIUS = '50%';
export const MENU_ITEM_RADIUS = '12px';
export const CONTINUOUS_CORNER_SHAPE = 'superellipse(1.4)';
// 超椭圆 45° 斜角等距修正系数：alpha(K) = (1 - 1/sqrt(2)) / (1 - 2^(-1/2^K))；K=1.4 时为 1.268，保证直边与 45° 角间距严格相等。
export const CONTINUOUS_OFFSET_FACTOR = '1.268';

// 弹窗与面板外圆角遵循严格同心圆公式 R_outer = R_inner + inset（corner-shape: round）：
// - Modal：40px 输入框/底部按钮（半径 20px）+ 16px 内边距 = 36px 外圆角；
// - Prompt Library：34px 顶部液态玻璃控件（半径 17px）+ 10px 内边距 = 27px 外圆角，列表项同步取 17px。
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

    --gp-project-action-height: 40px;
    --gp-project-footer-inset: 16px;
    --gp-radius-project-modal: 36px;

    --gp-prompt-action-height: 40px;
    --gp-prompt-footer-inset: 16px;
    --gp-radius-prompt-modal: 36px;
    --gp-radius-prompt-textarea: 20px;

    --gp-library-inset: 10px;
    --gp-radius-library-item: 17px;
    --gp-radius-library: 27px;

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
