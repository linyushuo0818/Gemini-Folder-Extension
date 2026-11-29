import { lstat, readFile, readdir } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';

// Chrome Web Store 官方支持的 locale 代码白名单。
export const SUPPORTED_CHROME_LOCALES = new Set([
  'am', 'ar', 'bg', 'bn', 'ca', 'cs', 'da', 'de', 'el', 'en', 'en_AU', 'en_GB', 'en_US',
  'es', 'es_419', 'et', 'fa', 'fi', 'fil', 'fr', 'gu', 'he', 'hi', 'hr', 'hu', 'id', 'it',
  'ja', 'kn', 'ko', 'lt', 'lv', 'ml', 'mr', 'ms', 'nl', 'no', 'pl', 'pt_BR', 'pt_PT', 'ro',
  'ru', 'sk', 'sl', 'sr', 'sv', 'sw', 'ta', 'te', 'th', 'tr', 'uk', 'vi', 'zh_CN', 'zh_TW'
]);

const ALLOWED_PACKAGE_EXTENSIONS = new Set(['.js', '.json', '.css', '.html', '.png', '.svg']);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// 严格脱敏校验：阻断本地路径（含非 ASCII 与转义反斜杠）、邮箱、私钥、常见密钥前缀与 sourceMappingURL。
const FORBIDDEN_CONTENT_PATTERNS = [
  { label: 'sourceMappingURL', regex: /sourceMappingURL/ },
  { label: 'macOS home path', regex: /\/Users\/[^\s"'`\\<>|]+/u },
  { label: 'Linux home path', regex: /\/home\/[^\s"'`\\<>|]+/u },
  { label: 'Windows user path', regex: /[A-Za-z]:\\{1,2}Users\\{1,2}[^\s"'`<>|]+/u },
  { label: 'private key block', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { label: 'email address', regex: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  { label: 'GitHub token', regex: /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { label: 'Google API key', regex: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
  { label: 'Google OAuth client secret', regex: /\bGOCSPX-[0-9A-Za-z_-]{16,}\b/ },
  { label: 'OAuth access token', regex: /\bya29\.[0-9A-Za-z_-]{20,}\b/ }
];

const FORBIDDEN_FILE_PATTERNS = [
  /(?:^|\/)\./,
  /\.map$/i,
  /\.(?:env|pem|key|crx|log)$/i
];

export function collectManifestMessageKeys(node, keys = new Set()) {
  if (typeof node === 'string') {
    for (const match of node.matchAll(/__MSG_([A-Za-z0-9_@]+)__/g)) {
      const key = match[1];
      if (!key.startsWith('@@')) keys.add(key);
    }
    return keys;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectManifestMessageKeys(item, keys);
    return keys;
  }
  if (node && typeof node === 'object') {
    for (const value of Object.values(node)) collectManifestMessageKeys(value, keys);
  }
  return keys;
}

export function resolveManifestString(template, messages) {
  if (typeof template !== 'string') return '';
  return template.replace(/__MSG_([A-Za-z0-9_@]+)__/g, (full, key) => {
    if (key.startsWith('@@')) return full;
    const msg = messages?.[key]?.message;
    if (typeof msg !== 'string') {
      throw new Error(`Missing message key "${key}" when resolving manifest field.`);
    }
    return msg;
  });
}

export function assertSafeFilename(file) {
  for (const pattern of FORBIDDEN_FILE_PATTERNS) {
    if (pattern.test(file)) {
      throw new Error(`Forbidden file in package: ${file}`);
    }
  }
  const ext = extname(file).toLowerCase();
  if (!ALLOWED_PACKAGE_EXTENSIONS.has(ext)) {
    throw new Error(`Unsupported file type in package: ${file}`);
  }
}

export function assertSanitizedText(file, content) {
  for (const { label, regex } of FORBIDDEN_CONTENT_PATTERNS) {
    if (regex.test(content)) {
      throw new Error(`Sanitization check failed for ${file}: matched ${label}`);
    }
  }
}

function scanJsonValues(file, node) {
  if (typeof node === 'string') {
    assertSanitizedText(file, node);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) scanJsonValues(file, item);
    return;
  }
  if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      assertSanitizedText(file, key);
      scanJsonValues(file, value);
    }
  }
}

// 校验 JSON 原文与解析后的全部键值；调用方入包时应写入重序列化结果以消除重复键残留。
export function assertSanitizedJson(file, rawText) {
  assertSanitizedText(file, rawText);
  const parsed = JSON.parse(rawText);
  scanJsonValues(file, parsed);
  return parsed;
}

// 校验 PNG 签名与元数据块（tEXt / zTXt / iTXt 全部字段，并禁止携带 eXIf 元数据）。
export function assertSanitizedPng(file, buffer) {
  if (buffer.length < PNG_SIGNATURE.length || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error(`Invalid PNG signature in ${file}`);
  }
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) {
      throw new Error(`Truncated PNG chunk "${type}" in ${file}`);
    }
    const chunkData = buffer.subarray(dataStart, dataEnd);
    if (type === 'eXIf') {
      throw new Error(`Sanitization check failed for ${file}: unexpected eXIf metadata chunk`);
    } else if (type === 'tEXt') {
      assertSanitizedText(`${file}:${type}`, chunkData.toString('latin1'));
    } else if (type === 'zTXt') {
      const nul = chunkData.indexOf(0);
      if (nul > 0 && nul + 2 <= chunkData.length) {
        const keyword = chunkData.subarray(0, nul).toString('latin1');
        const text = inflateSync(chunkData.subarray(nul + 2)).toString('latin1');
        assertSanitizedText(`${file}:${type}`, `${keyword}\n${text}`);
      }
    } else if (type === 'iTXt') {
      const nul = chunkData.indexOf(0);
      if (nul > 0 && nul + 3 <= chunkData.length) {
        const keyword = chunkData.subarray(0, nul).toString('utf8');
        const compressionFlag = chunkData[nul + 1];
        const rest = chunkData.subarray(nul + 3);
        const langEnd = rest.indexOf(0);
        if (langEnd >= 0) {
          const langTag = rest.subarray(0, langEnd).toString('utf8');
          const afterLang = rest.subarray(langEnd + 1);
          const transEnd = afterLang.indexOf(0);
          if (transEnd >= 0) {
            const translatedKeyword = afterLang.subarray(0, transEnd).toString('utf8');
            const payload = afterLang.subarray(transEnd + 1);
            const text = (compressionFlag === 1 ? inflateSync(payload) : payload).toString('utf8');
            assertSanitizedText(`${file}:${type}`, `${keyword}\n${langTag}\n${translatedKeyword}\n${text}`);
          }
        }
      }
    }
    offset = dataEnd + 4;
    if (type === 'IEND') break;
  }
}

// 纯 Node 读取 ZIP Central Directory 条目列表，跨平台核验最终归档内容与白名单完全一致。
export function readZipEntryNames(buffer) {
  const minEocd = 22;
  const maxComment = 65535;
  const searchStart = Math.max(0, buffer.length - minEocd - maxComment);
  let eocdOffset = -1;
  for (let i = buffer.length - minEocd; i >= searchStart; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('Invalid ZIP archive: missing EOCD record.');

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);
  const names = [];
  let ptr = centralDirOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (buffer.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error('Invalid ZIP archive: malformed central directory entry.');
    }
    const nameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const name = buffer.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    names.push(name);
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

export function assertResolvedManifestLimits(contextLabel, manifest, messages) {
  const resolvedName = resolveManifestString(manifest.name, messages);
  const resolvedDesc = resolveManifestString(manifest.description, messages);
  if (!resolvedName.trim() || resolvedName.length > 75) {
    throw new Error(`Resolved manifest.name out of 1..75 chars (${resolvedName.length}) for ${contextLabel}`);
  }
  if (!resolvedDesc.trim() || resolvedDesc.length > 132) {
    throw new Error(`Resolved manifest.description out of 1..132 chars (${resolvedDesc.length}) for ${contextLabel}`);
  }
}

export async function collectLocaleFiles(dist, manifest) {
  const localeFiles = [];
  const requiredKeys = collectManifestMessageKeys(manifest);

  if (!manifest.default_locale) {
    if (requiredKeys.size > 0) {
      throw new Error('Manifest references __MSG_*__ placeholders without default_locale.');
    }
    assertResolvedManifestLimits('manifest.json', manifest, null);
    return localeFiles;
  }

  if (!SUPPORTED_CHROME_LOCALES.has(manifest.default_locale)) {
    throw new Error(`Unsupported default_locale: ${manifest.default_locale}`);
  }

  const localesDir = resolve(dist, '_locales');
  const localesStat = await lstat(localesDir);
  if (!localesStat.isDirectory() || localesStat.isSymbolicLink()) {
    throw new Error('Missing or invalid dist/_locales directory.');
  }

  const entries = (await readdir(localesDir)).sort();
  if (!entries.includes(manifest.default_locale)) {
    throw new Error(`Default locale "${manifest.default_locale}" missing from dist/_locales.`);
  }

  for (const locale of entries) {
    // 跳过 macOS Finder 自动生成的元数据文件，绝不打包进发布产物。
    if (locale === '.DS_Store') continue;
    if (!SUPPORTED_CHROME_LOCALES.has(locale)) {
      throw new Error(`Unsupported locale directory name: ${locale}`);
    }
    const dirPath = resolve(localesDir, locale);
    const dirStat = await lstat(dirPath);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      throw new Error(`Invalid locale entry: _locales/${locale}`);
    }

    const relPath = `_locales/${locale}/messages.json`;
    const msgPath = resolve(dist, relPath);
    const raw = await readFile(msgPath, 'utf8');
    const parsed = assertSanitizedJson(relPath, raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`Invalid messages.json structure in ${relPath}`);
    }

    for (const key of requiredKeys) {
      const message = parsed[key]?.message;
      if (typeof message !== 'string' || !message.trim()) {
        throw new Error(`Missing required message "${key}" in ${relPath}`);
      }
    }

    assertResolvedManifestLimits(relPath, manifest, parsed);
    localeFiles.push(relPath);
  }

  return localeFiles;
}
