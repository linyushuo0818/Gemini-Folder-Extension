import { isSafeId } from '../../shared/storage';
import { isExtensionDomElement } from './chatDom';

export const DELETED_CHAT_ALERT_SELECTOR =
  '[role="alert"], [aria-live="assertive"], simple-snack-bar, mat-snack-bar-container';

const BARD_VE_METADATA_KEY_PATTERN = /BardVeMetadataKey:([A-Za-z0-9+/_=-]+)/;
const BARD_VE_CONVERSATION_ID_PATTERN = /"c_([a-z0-9_-]+)"/i;
const MAX_ALERT_TEXT_LENGTH = 300;

// 仅匹配明确的“对话不存在或已被删除”文案，避免泛化的网络错误或服务异常误删项目归属。
const DELETED_CHAT_ALERT_PHRASES: readonly string[] = [
  // English
  "doesn't exist or was deleted",
  'does not exist or was deleted',
  "couldn't load this chat",
  // Simplified Chinese
  '无法加载此对话',
  '对话不存在或已被删除',
  '不存在或已被删除',
  // Traditional Chinese
  '無法載入這則對話',
  '對話不存在或已刪除',
  '不存在或已刪除',
  // Japanese
  'チャットを読み込めませんでした',
  '存在しないか、削除されました',
  // Korean
  '채팅을 로드할 수 없습니다',
  '존재하지 않거나 삭제되었습니다',
  // German
  'existiert nicht oder wurde gelöscht',
  'chat konnte nicht geladen werden',
  // French
  "n'existe pas ou a été supprimé",
  'impossible de charger cette discussion',
  // Spanish
  'no existe o se ha eliminado',
  'no se ha podido cargar este chat',
  'no se pudo cargar este chat',
  // Portuguese
  'não existe ou foi excluído',
  'não foi possível carregar esta conversa',
  // Italian
  'non esiste o è stata eliminata',
  'non esiste o è stato eliminato',
  'impossibile caricare questa chat',
  'impossibile caricare la chat',
  // Vietnamese
  'không tồn tại hoặc đã bị xóa',
  'không thể tải cuộc trò chuyện này',
  'không thể tải đoạn chat này'
];

function decodeBase64(base64: string): string | null {
  try {
    if (typeof atob === 'function') {
      return atob(base64);
    }
    const bufferCtor = (
      globalThis as {
        Buffer?: { from: (data: string, encoding: string) => { toString: (encoding: string) => string } };
      }
    ).Buffer;
    if (bufferCtor) {
      return bufferCtor.from(base64, 'base64').toString('utf8');
    }
    return null;
  } catch {
    return null;
  }
}

export function decodeBardVeConversationId(jslog: string | null | undefined): string | null {
  if (!jslog) return null;
  const keyMatch = BARD_VE_METADATA_KEY_PATTERN.exec(jslog);
  if (!keyMatch) return null;

  let normalized = keyMatch[1].replace(/-/g, '+').replace(/_/g, '/');
  const remainder = normalized.length % 4;
  if (remainder === 1) return null;
  if (remainder > 0) {
    normalized += '='.repeat(4 - remainder);
  }

  const decoded = decodeBase64(normalized);
  if (!decoded) return null;

  const idMatch = BARD_VE_CONVERSATION_ID_PATTERN.exec(decoded);
  const conversationId = idMatch?.[1] ?? null;
  return isSafeId(conversationId) ? conversationId : null;
}

export function matchesDeletedChatAlertText(rawText: string): boolean {
  const normalized = rawText
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!normalized || normalized.length > MAX_ALERT_TEXT_LENGTH) return false;
  return DELETED_CHAT_ALERT_PHRASES.some((phrase) => normalized.includes(phrase));
}

function findDecodedConversationIdForAlert(el: HTMLElement): string | null {
  const candidates: (string | null | undefined)[] = [
    el.getAttribute('jslog'),
    el.parentElement?.getAttribute('jslog')
  ];
  for (const jslog of candidates) {
    const id = decodeBardVeConversationId(jslog);
    if (id) return id;
  }
  for (const descendant of Array.from(el.querySelectorAll('[jslog]'))) {
    const id = decodeBardVeConversationId(descendant.getAttribute('jslog'));
    if (id) return id;
  }
  return null;
}

export function findDeletedChatAlert(doc: Document, expectedConversationId: string): HTMLElement | null {
  if (!isSafeId(expectedConversationId)) return null;
  const candidates = Array.from(doc.querySelectorAll<HTMLElement>(DELETED_CHAT_ALERT_SELECTOR));

  for (const el of candidates) {
    if (isExtensionDomElement(el)) continue;
    const text = (el.textContent || '').trim();
    if (!text) continue;

    const alertConversationId = findDecodedConversationIdForAlert(el);
    if (alertConversationId !== null) {
      if (alertConversationId !== expectedConversationId) continue;
      if (
        el.getAttribute('data-type') === 'error' ||
        el.getAttribute('role') === 'alert' ||
        matchesDeletedChatAlertText(text)
      ) {
        return el;
      }
      continue;
    }

    if (matchesDeletedChatAlertText(text)) {
      return el;
    }
  }
  return null;
}
