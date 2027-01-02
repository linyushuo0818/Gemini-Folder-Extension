import { webext } from './webext';

function applySubstitutions(template: string, substitutions?: string | string[]): string {
  if (substitutions === undefined) return template;
  const list = Array.isArray(substitutions) ? substitutions : [substitutions];
  return template.replace(/\$(\d+)/g, (match, indexStr: string) => {
    const idx = Number(indexStr) - 1;
    return idx >= 0 && idx < list.length ? list[idx] : match;
  });
}

export function t(key: string, fallback: string, substitutions?: string | string[]): string {
  try {
    const message = webext?.i18n?.getMessage?.(key, substitutions);
    if (typeof message === 'string' && message.trim()) {
      return message;
    }
  } catch {
    // 非扩展运行环境（如单元测试）直接回退到默认文案。
  }
  return applySubstitutions(fallback, substitutions);
}
