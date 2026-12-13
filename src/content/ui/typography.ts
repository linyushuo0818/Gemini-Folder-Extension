export const UI_FONT_STACK = '"Google Sans Flex", "Google Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

// 独立面板和弹窗的主标题共用同一层级，避免各模块单独调整后出现差异。
export const PANEL_TITLE_TYPOGRAPHY = `
  font-family: var(--gp-font-sans, ${UI_FONT_STACK});
  font-size: 22px;
  line-height: 28px;
  font-weight: 700;
  letter-spacing: normal;
  text-rendering: optimizeLegibility;
  -webkit-font-smoothing: antialiased;
`;
