export interface PendingNewChatTarget {
  projectId: string;
  scopeKey: string;
  contextVersion: number;
  baselineConversationIds: ReadonlySet<string>;
}

export type PendingNewChatDecision =
  | { kind: 'keep' }
  | { kind: 'disarm' }
  | { kind: 'assign'; projectId: string; conversationId: string };

export function extractAppConversationId(href: string, origin = 'https://gemini.google.com'): string | null {
  try {
    const url = new URL(href, origin);
    if (url.origin !== origin || url.username || url.password) return null;
    return /^\/(?:u\/\d+\/)?app\/([a-z0-9_-]+)\/?$/i.exec(url.pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function isBlankNewChatUrl(href: string, origin = 'https://gemini.google.com'): boolean {
  try {
    const url = new URL(href, origin);
    return /^\/(?:u\/\d+\/)?app\/?$/.test(url.pathname) &&
      url.hash.length <= 1 &&
      !['conversationId', 'conversation_id', 'id', 'cid'].some((key) => url.searchParams.getAll(key).some(Boolean));
  } catch {
    return false;
  }
}

export function evaluatePendingNewChatTransition(input: {
  target: PendingNewChatTarget | null;
  previousWasBlankNewChat: boolean;
  nextIsBlankNewChat: boolean;
  nextConversationId: string | null;
  currentScopeKey: string | null;
  currentContextVersion: number;
  projectExists: boolean;
  knownConversationIds: ReadonlySet<string>;
  triggeredByHistoryClick: boolean;
  triggeredByPopstate: boolean;
}): PendingNewChatDecision {
  const { target, nextConversationId } = input;
  if (!target) return { kind: 'keep' };
  if (
    input.triggeredByPopstate ||
    target.contextVersion !== input.currentContextVersion ||
    target.scopeKey !== input.currentScopeKey ||
    !input.projectExists
  ) return { kind: 'disarm' };
  if (input.nextIsBlankNewChat) return { kind: 'keep' };
  if (nextConversationId === null) return { kind: 'disarm' };
  if (
    input.previousWasBlankNewChat &&
    !input.triggeredByHistoryClick &&
    !target.baselineConversationIds.has(nextConversationId) &&
    !input.knownConversationIds.has(nextConversationId)
  ) return { kind: 'assign', projectId: target.projectId, conversationId: nextConversationId };
  return { kind: 'disarm' };
}
