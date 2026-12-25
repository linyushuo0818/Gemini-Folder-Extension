export const RESPONSE_FOLDS_KEY = 'gp_gemini_response_folds_v1';
export const RESPONSE_FOLDING_ENABLED_KEY = 'gp_feature_response_folding_enabled';

export function mergeFoldDelta(
  persistedKeys: Iterable<string>,
  adds: Iterable<string>,
  deletes: Iterable<string>,
  maxRemembered: number
): string[] {
  const merged = new Set<string>();
  for (const key of persistedKeys) {
    if (key) merged.add(key);
  }
  for (const key of deletes) {
    merged.delete(key);
  }
  for (const key of adds) {
    if (!key) continue;
    merged.delete(key);
    merged.add(key);
  }
  const safeMax = Math.max(0, Math.floor(maxRemembered));
  while (merged.size > safeMax) {
    const oldest = merged.values().next().value as string | undefined;
    if (!oldest) break;
    merged.delete(oldest);
  }
  return Array.from(merged);
}
