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
    tintColor: '#2a2b2f',
    tint: 0.66,
    borderColor: '#ffffff',
    borderAlpha: 0.14,
    outlineColor: '#000000',
    outlineAlpha: 0.22
  }
};

// 主确认圆形按钮（✓）启用态液态玻璃参数：单层通透液态蓝，收窄倒角与内描边避免小尺寸圆形出现双重套圈。
export const PRIMARY_ACTION_GLASS_OPTICS: GlassOptics = {
  tintColor: '#3187f8',
  borderColor: '#ffffff',
  borderAlpha: 0.16,
  outlineColor: '#1a5cc8',
  outlineAlpha: 0.08,
  outlineWidth: 0.75,
  bevel: 0.52,
  frostMix: 0.72,
  inner: 0.1,
  reflection: 0.16,
  caustic: 0,
  rim: 0.42,
  mirror: 0.14,
  refraction: 0.85,
  magnify: 0.04,
  dispersion: 0.04,
  saturation: 1.12,
  cursorLight: true,
  shadow: 0.38,
  shadowSoftness: 1.35,
  shadowOffset: 0.7,
  shadowFlush: true,
  dark: {
    tintColor: '#3b8eff',
    tint: 0.84,
    borderColor: '#ffffff',
    borderAlpha: 0.14,
    outlineColor: '#000000',
    outlineAlpha: 0.16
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
