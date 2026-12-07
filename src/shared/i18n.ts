import { webext } from './webext';

export function t(key: string, fallback: string): string {
  try {
    const message = webext?.i18n?.getMessage?.(key);
    if (typeof message === 'string' && message.trim()) {
      return message;
    }
  } catch {
    // 非扩展运行环境（如单元测试）直接回退到默认文案。
  }
  return fallback;
}
