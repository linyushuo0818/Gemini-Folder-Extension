import type { GlassOptics } from './layer';

// 纯净中性悬浮控件光学参数（用于搜索栏、+ 按钮、Cancel、Color/Style 胶囊等，caustic=0 零暖黄，轻阴影不显脏）。
export const NEUTRAL_CONTROL_GLASS_OPTICS: GlassOptics = {
  tintColor: '#ffffff',
  outlineColor: '#000000',
  outlineAlpha: 0.09,
  outlineWidth: 0.85,
  frostMix: 0.55,
  inner: 0.18,
  reflection: 0.22,
  caustic: 0,
  rim: 0.82,
  mirror: 0.25,
  refraction: 1.25,
  magnify: 0.08,
  dispersion: 0.14,
  saturation: 1.25,
  cursorLight: true,
  shadow: 0.42,
  shadowSoftness: 1.4,
  shadowOffset: 0.75,
  shadowFlush: true,
  dark: {
    tintColor: '#292a2d',
    tint: 0.62,
    borderColor: '#ffffff',
    borderAlpha: 0.24,
    outlineColor: '#000000',
    outlineAlpha: 0.18
  }
};

// 主确认圆形按钮（✓）启用态液态玻璃参数：浅色为深墨色玻璃、深色为高亮浅灰玻璃，具备完整按压挤压与边缘高光。
export const PRIMARY_ACTION_GLASS_OPTICS: GlassOptics = {
  tintColor: '#141416',
  borderColor: '#ffffff',
  borderAlpha: 0.26,
  outlineColor: '#000000',
  outlineAlpha: 0.16,
  outlineWidth: 0.85,
  frostMix: 0.7,
  inner: 0.18,
  reflection: 0.32,
  caustic: 0,
  rim: 0.9,
  mirror: 0.2,
  refraction: 1.15,
  magnify: 0.08,
  dispersion: 0.1,
  saturation: 1.15,
  cursorLight: true,
  shadow: 0.48,
  shadowSoftness: 1.5,
  shadowOffset: 0.8,
  shadowFlush: true,
  dark: {
    tintColor: '#f5f5f7',
    tint: 0.9,
    borderColor: '#ffffff',
    borderAlpha: 0.42,
    outlineColor: '#000000',
    outlineAlpha: 0.2
  }
};

// 主确认圆形按钮禁用态玻璃参数：克制柔雾质感，不启用挤压交互。
export const DISABLED_ACTION_GLASS_OPTICS: GlassOptics = {
  tintColor: '#eceef1',
  borderColor: '#ffffff',
  borderAlpha: 0.55,
  outlineColor: '#000000',
  outlineAlpha: 0.06,
  outlineWidth: 0.8,
  frostMix: 0.78,
  inner: 0.12,
  reflection: 0.14,
  caustic: 0,
  rim: 0.48,
  mirror: 0.12,
  refraction: 0.9,
  magnify: 0.04,
  dispersion: 0.06,
  saturation: 1.05,
  cursorLight: false,
  shadow: 0.18,
  shadowSoftness: 1.1,
  shadowOffset: 0.5,
  shadowFlush: true,
  dark: {
    tintColor: '#292a2d',
    tint: 0.82,
    borderColor: '#ffffff',
    borderAlpha: 0.14,
    outlineColor: '#000000',
    outlineAlpha: 0.14
  }
};
