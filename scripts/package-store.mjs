import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile, lstat, realpath, copyFile, rm } from 'node:fs/promises';
import { dirname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertSafeFilename,
  assertSanitizedJson,
  assertSanitizedPng,
  assertSanitizedText,
  collectLocaleFiles,
  readZipEntryNames
} from './package-lib.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIREFOX_GECKO_ID = 'gemini-projects@linyushuo0818.github';
const FIREFOX_STRICT_MIN_VERSION = '142.0';

function run(command, args, cwd = root) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with status ${result.status}`);
}

function parseArgs(argv) {
  let isGithubUnpacked = false;
  let isFirefox = false;
  let customOutDir = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--github') {
      isGithubUnpacked = true;
    } else if (arg === '--firefox') {
      isFirefox = true;
    } else if (arg === '--out-dir') {
      const value = argv[i + 1];
      if (!value || value.startsWith('-')) {
        throw new Error('Missing value for --out-dir');
      }
      customOutDir = resolve(value);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (isGithubUnpacked && isFirefox) {
    throw new Error('Cannot combine --github and --firefox.');
  }
  return { isGithubUnpacked, isFirefox, customOutDir };
}

function collectAllowedDirEntries(sortedFiles) {
  const dirs = new Set();
  for (const file of sortedFiles) {
    let parent = dirname(file);
    while (parent && parent !== '.') {
      dirs.add(`${parent}/`);
      parent = dirname(parent);
    }
  }
  return dirs;
}

const { isGithubUnpacked, isFirefox, customOutDir } = parseArgs(process.argv.slice(2));
run(process.execPath, [resolve(root, 'scripts/build.mjs')]);
const dist = resolve(root, 'dist');
const manifest = JSON.parse(await readFile(resolve(dist, 'manifest.json'), 'utf8'));
if (!/^\d+(?:\.\d+){0,3}$/.test(manifest.version)) throw new Error('Invalid extension version');
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const outputDirPrefix = isGithubUnpacked
  ? 'github-release'
  : isFirefox
    ? 'firefox-upload'
    : 'store-upload';
const archiveChannel = isGithubUnpacked
  ? 'github'
  : isFirefox
    ? 'firefox'
    : 'webstore';
const output = customOutDir ?? resolve(
  root,
  `release/${outputDirPrefix}-${manifest.version}-${stamp}`
);
const unpacked = resolve(output, 'unpacked');
const archive = resolve(
  output,
  `gemini-projects-${manifest.version}-${archiveChannel}-${stamp}.zip`
);

// 每次打包前清空暂存目录并删除同名旧归档，杜绝历史残留文件混入 ZIP。
await rm(unpacked, { recursive: true, force: true });
await rm(archive, { force: true });
await mkdir(unpacked, { recursive: true });

// 仅打包清单实际引用的资源与多语言目录，排除 source map、历史脚本、隐藏文件和开发文档。
const files = new Set(['manifest.json']);
if (manifest.background?.service_worker) files.add(manifest.background.service_worker);
for (const file of manifest.background?.scripts ?? []) files.add(file);
for (const script of manifest.content_scripts ?? []) {
  for (const file of [...(script.js ?? []), ...(script.css ?? [])]) files.add(file);
}
for (const icons of [manifest.icons, manifest.action?.default_icon]) {
  for (const file of typeof icons === 'string' ? [icons] : Object.values(icons ?? {})) files.add(file);
}
for (const localeFile of await collectLocaleFiles(dist, manifest)) {
  files.add(localeFile);
}

for (const file of files) {
  assertSafeFilename(file);
  const source = resolve(dist, file);
  const path = relative(dist, source);
  const stat = await lstat(source);
  const resolvedPath = relative(dist, await realpath(source));
  if (!path || path.startsWith('..') || isAbsolute(path) || !stat.isFile()
      || stat.isSymbolicLink() || resolvedPath.startsWith('..') || isAbsolute(resolvedPath)) {
    throw new Error(`Invalid package resource: ${file}`);
  }
  const target = resolve(unpacked, path);
  await mkdir(dirname(target), { recursive: true });
  if (file.endsWith('.js')) {
    const text = (await readFile(source, 'utf8')).replace(/^\/\/# sourceMappingURL=.*(?:\r?\n|$)/gm, '');
    assertSanitizedText(file, text);
    await writeFile(target, text);
  } else if (file === 'manifest.json') {
    // 商店与 Firefox 上传包不能携带公钥 key；GitHub 手动加载包保留固定公钥以保证 OAuth 重定向 ID 一致。
    let outputManifest;
    if (isGithubUnpacked) {
      outputManifest = manifest;
    } else {
      const { key: _devKey, ...storeManifest } = manifest;
      if ('key' in storeManifest) throw new Error('Store manifest must not contain key.');
      if (isFirefox) {
        const backgroundScripts = manifest.background?.service_worker
          ? [manifest.background.service_worker]
          : [...(manifest.background?.scripts ?? [])];
        if (backgroundScripts.length === 0) {
          throw new Error('Firefox manifest requires a background script.');
        }
        outputManifest = {
          ...storeManifest,
          background: {
            scripts: backgroundScripts,
            ...(manifest.background?.type ? { type: manifest.background.type } : {})
          },
          browser_specific_settings: {
            ...storeManifest.browser_specific_settings,
            gecko: {
              id: FIREFOX_GECKO_ID,
              strict_min_version: FIREFOX_STRICT_MIN_VERSION,
              data_collection_permissions: {
                required: ['none']
              }
            }
          }
        };
      } else {
        outputManifest = storeManifest;
      }
    }
    const serialized = `${JSON.stringify(outputManifest, null, 4)}\n`;
    if (isFirefox) {
      // Gecko ID uses an email-like format required by AMO; validate it exactly and sanitize every other field.
      const { id: geckoId, ...restGecko } = outputManifest.browser_specific_settings.gecko;
      if (geckoId !== FIREFOX_GECKO_ID) {
        throw new Error(`Unexpected Firefox gecko.id: ${geckoId}`);
      }
      const sanitizedCopy = {
        ...outputManifest,
        browser_specific_settings: {
          ...outputManifest.browser_specific_settings,
          gecko: restGecko
        }
      };
      assertSanitizedJson(file, JSON.stringify(sanitizedCopy, null, 4));
    } else {
      assertSanitizedJson(file, serialized);
    }
    await writeFile(target, serialized);
  } else if (file.endsWith('.json')) {
    // 写回规范化重序列化 JSON，杜绝重复键覆盖导致被忽略的转义敏感文本残留在包内。
    const parsed = assertSanitizedJson(file, await readFile(source, 'utf8'));
    await writeFile(target, `${JSON.stringify(parsed, null, 2)}\n`);
  } else if (file.endsWith('.css') || file.endsWith('.html') || file.endsWith('.svg')) {
    const text = await readFile(source, 'utf8');
    assertSanitizedText(file, text);
    await writeFile(target, text);
  } else if (file.endsWith('.png')) {
    const data = await readFile(source);
    assertSanitizedPng(file, data);
    await copyFile(source, target);
  } else {
    throw new Error(`Unhandled file extension: ${file}`);
  }
}

const sortedFiles = [...files].sort();
if (process.platform === 'win32') {
  const quote = (value) => `'${value.replace(/'/g, "''")}'`;
  run('powershell', ['-NoProfile', '-Command',
    `$ProgressPreference = 'SilentlyContinue'; $ErrorActionPreference = 'Stop'; Compress-Archive -Path ${quote(resolve(unpacked, '*'))} -DestinationPath ${quote(archive)}`]);
} else {
  run('zip', ['-X', '-q', archive, ...sortedFiles], unpacked);
}

// 校验最终 ZIP 条目列表与白名单完全一致；若校验失败立即删除成品 ZIP，不留下问题归档。
try {
  const allowedDirs = collectAllowedDirEntries(sortedFiles);
  const rawEntries = readZipEntryNames(await readFile(archive)).map((name) => name.replace(/\\/g, '/'));
  const fileEntries = [];
  for (const entry of rawEntries) {
    if (entry.endsWith('/')) {
      if (!allowedDirs.has(entry)) {
        throw new Error(`Unexpected directory entry in ZIP: ${entry}`);
      }
    } else {
      fileEntries.push(entry);
    }
  }
  fileEntries.sort();
  if (fileEntries.length !== sortedFiles.length || fileEntries.some((entry, idx) => entry !== sortedFiles[idx])) {
    throw new Error(`ZIP entry mismatch. Expected ${sortedFiles.join(', ')}; got ${fileEntries.join(', ')}`);
  }
} catch (error) {
  await rm(archive, { force: true });
  throw error;
}

console.log(`Package: ${archive}`);
console.log(`Runtime resources (${sortedFiles.length}): ${sortedFiles.join(', ')}`);
