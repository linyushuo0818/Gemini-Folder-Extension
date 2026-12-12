export const PANEL_TITLE_FONT_STACK = '"Iowan Old Style", "Palatino Linotype", "Book Antiqua", Georgia, "Songti SC", serif';

// 独立面板和弹窗的主标题共用同一层级，避免各模块单独调整后出现差异。
export const PANEL_TITLE_TYPOGRAPHY = `
  font-family: "Google Sans Flex", "Google Sans", var(--gp-font-sans);
  font-size: 22px;
  line-height: 28px;
  font-weight: 700;
  letter-spacing: normal;
  text-rendering: optimizeLegibility;
  -webkit-font-smoothing: antialiased;
`;
