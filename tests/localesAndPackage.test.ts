import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { crc32 } from 'node:zlib';
import {
  assertSanitizedJson,
  assertSanitizedPng,
  assertSanitizedText,
  readZipEntryNames,
  resolveManifestString,
  SUPPORTED_CHROME_LOCALES
} from '../scripts/package-lib.mjs';
import { t } from '../src/shared/i18n';

const REPO_ROOT = process.cwd();
const EXPECTED_LOCALES = ['de', 'en', 'it', 'ja', 'ko', 'pt_BR', 'vi', 'zh_CN', 'zh_TW'];

test('manifest uses default_locale and i18n placeholders with minimal permissions', async () => {
  const manifest = JSON.parse(await readFile(resolve(REPO_ROOT, 'public/manifest.json'), 'utf8'));

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.default_locale, 'en');
  assert.equal(manifest.name, '__MSG_extName__');
  assert.equal(manifest.description, '__MSG_extDescription__');
  assert.equal(manifest.action?.default_title, '__MSG_extName__');
  assert.deepEqual(manifest.permissions, ['storage', 'identity']);
  assert.equal(manifest.host_permissions, undefined);
  assert.deepEqual(manifest.content_scripts?.[0]?.matches, ['https://gemini.google.com/*']);
});

test('all 9 locales are Chrome-supported and resolve within CWS length limits', async () => {
  const manifest = JSON.parse(await readFile(resolve(REPO_ROOT, 'public/manifest.json'), 'utf8'));
  const localesDir = resolve(REPO_ROOT, 'public/_locales');
  const entries = (await readdir(localesDir)).filter((name) => name !== '.DS_Store').sort();
  assert.deepEqual(entries, EXPECTED_LOCALES);

  for (const locale of EXPECTED_LOCALES) {
    assert.ok(SUPPORTED_CHROME_LOCALES.has(locale), `${locale}: unsupported Chrome locale`);
    const raw = await readFile(resolve(localesDir, locale, 'messages.json'), 'utf8');
    const data = assertSanitizedJson(`_locales/${locale}/messages.json`, raw);

    const resolvedName = resolveManifestString(manifest.name, data);
    const resolvedDesc = resolveManifestString(manifest.description, data);

    assert.ok(resolvedName.length > 0 && resolvedName.length <= 75, `${locale}: name length ${resolvedName.length}`);
    assert.ok(resolvedDesc.length > 0 && resolvedDesc.length <= 132, `${locale}: desc length ${resolvedDesc.length}`);

    for (const key of [
      'reviewPromptTitle',
      'reviewPromptBody',
      'reviewPromptRateCta',
      'reviewPromptFeedbackCta',
      'reviewPromptNeverCta',
      'reviewPromptCloseAria'
    ]) {
      const value = data[key]?.message;
      assert.ok(typeof value === 'string' && value.trim().length > 0, `${locale}: missing ${key}`);
    }
  }
});

test('sanitization rejects escaped JSON paths, Unicode home dirs, escaped emails, OAuth secrets, and PNG metadata', async () => {
  assert.throws(() => assertSanitizedText('sample.js', '/Users/测试/demo'), /macOS home path/);
  assert.throws(() => assertSanitizedText('sample.js', '/home/测试/demo'), /Linux home path/);
  assert.throws(() => assertSanitizedText('sample.js', 'C:\\Users\\tester\\repo'), /Windows user path/);
  assert.throws(() => assertSanitizedText('sample.js', 'GOCSPX-' + '0'.repeat(24)), /Google OAuth client secret/);
  assert.throws(
    () => assertSanitizedJson('sample.json', JSON.stringify({ path: 'C:\\Users\\tester' })),
    /Windows user path/
  );
  assert.throws(
    () => assertSanitizedJson('sample.json', '{"email":"tester\\u0040example.invalid"}'),
    /email address/
  );

  // 验证 PNG iTXt 翻译关键字和 eXIf 元数据块均会被拦截。
  const basePng = await readFile(resolve(REPO_ROOT, 'public/icons/icon-16.png'));
  const makeChunk = (type: string, data: Buffer) => {
    const chunk = Buffer.alloc(data.length + 12);
    chunk.writeUInt32BE(data.length, 0);
    chunk.write(type, 4, 'ascii');
    data.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
    return chunk;
  };
  const iTxtChunk = makeChunk('iTXt', Buffer.from('Author\0\0\0en\0tester@example.invalid\0sample'));
  const pngWithTranslatedEmail = Buffer.concat([basePng.subarray(0, -12), iTxtChunk, basePng.subarray(-12)]);
  assert.throws(() => assertSanitizedPng('icon.png', pngWithTranslatedEmail), /email address/);

  const exifChunk = makeChunk('eXIf', Buffer.from('Exif\0\0'));
  const pngWithExif = Buffer.concat([basePng.subarray(0, -12), exifChunk, basePng.subarray(-12)]);
  assert.throws(() => assertSanitizedPng('icon.png', pngWithExif), /eXIf metadata chunk/);
});

test('package-store cleans stale staging files and verifies exact ZIP entries for CWS and GitHub', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'gemini-projects-pkg-test-'));

  try {
    const storeOut = join(workDir, 'store');
    const githubOut = join(workDir, 'github');

    // 预置一个残留文件，验证打包脚本会彻底清空旧 staging，绝不夹带进最终 ZIP。
    await mkdir(join(storeOut, 'unpacked'), { recursive: true });
    await writeFile(join(storeOut, 'unpacked/stale-secret.txt'), 'should-not-survive');

    const storeRun = spawnSync(
      process.execPath,
      [resolve(REPO_ROOT, 'scripts/package-store.mjs'), '--out-dir', storeOut],
      { cwd: REPO_ROOT, encoding: 'utf8' }
    );
    assert.equal(storeRun.status, 0, storeRun.stderr || storeRun.stdout);

    const githubRun = spawnSync(
      process.execPath,
      [resolve(REPO_ROOT, 'scripts/package-store.mjs'), '--github', '--out-dir', githubOut],
      { cwd: REPO_ROOT, encoding: 'utf8' }
    );
    assert.equal(githubRun.status, 0, githubRun.stderr || githubRun.stdout);

    // 校验商店包剔除了 key，GitHub 包保留了固定 unpacked key。
    const storeManifest = JSON.parse(await readFile(join(storeOut, 'unpacked/manifest.json'), 'utf8'));
    const githubManifest = JSON.parse(await readFile(join(githubOut, 'unpacked/manifest.json'), 'utf8'));
    assert.equal('key' in storeManifest, false, 'CWS store manifest must strip key');
    assert.equal(typeof githubManifest.key, 'string', 'GitHub unpacked manifest must retain pinned key');

    const expectedZipEntries = [
      ...EXPECTED_LOCALES.map((loc) => `_locales/${loc}/messages.json`),
      'background.js',
      'content.js',
      'icons/icon-128.png',
      'icons/icon-16.png',
      'icons/icon-32.png',
      'icons/icon-48.png',
      'manifest.json'
    ].sort();

    // 直接校验实际生成的 ZIP 归档内容清单，确保无残留文件、无 .map、无隐藏文件。
    for (const outDir of [storeOut, githubOut]) {
      const zipName = (await readdir(outDir)).find((name) => name.endsWith('.zip'));
      assert.ok(zipName, `Missing ZIP archive in ${outDir}`);
      const zipEntries = readZipEntryNames(await readFile(join(outDir, zipName!)))
        .map((name) => name.replace(/\\/g, '/'))
        .filter((name) => !name.endsWith('/'))
        .sort();
      assert.deepEqual(zipEntries, expectedZipEntries);

      const contentJs = await readFile(join(outDir, 'unpacked/content.js'), 'utf8');
      const backgroundJs = await readFile(join(outDir, 'unpacked/background.js'), 'utf8');
      assert.equal(contentJs.includes('sourceMappingURL'), false);
      assert.equal(backgroundJs.includes('sourceMappingURL'), false);
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test('package-store --firefox builds sanitized AMO-ready package and rejects --github combination', async () => {
  const conflictRun = spawnSync(
    process.execPath,
    [resolve(REPO_ROOT, 'scripts/package-store.mjs'), '--github', '--firefox'],
    { cwd: REPO_ROOT, encoding: 'utf8' }
  );
  assert.notEqual(conflictRun.status, 0);
  assert.match(conflictRun.stderr, /Cannot combine --github and --firefox/);

  const workDir = await mkdtemp(join(tmpdir(), 'gemini-projects-ff-pkg-test-'));

  try {
    const firefoxOut = join(workDir, 'firefox');
    const firefoxRun = spawnSync(
      process.execPath,
      [resolve(REPO_ROOT, 'scripts/package-store.mjs'), '--firefox', '--out-dir', firefoxOut],
      { cwd: REPO_ROOT, encoding: 'utf8' }
    );
    assert.equal(firefoxRun.status, 0, firefoxRun.stderr || firefoxRun.stdout);

    const firefoxManifest = JSON.parse(await readFile(join(firefoxOut, 'unpacked/manifest.json'), 'utf8'));
    assert.equal('key' in firefoxManifest, false, 'Firefox manifest must strip key');
    assert.deepEqual(firefoxManifest.background, { scripts: ['background.js'], type: 'module' });
    assert.equal('service_worker' in firefoxManifest.background, false);
    assert.deepEqual(firefoxManifest.browser_specific_settings?.gecko, {
      id: 'gemini-projects@linyushuo0818.github',
      strict_min_version: '142.0',
      data_collection_permissions: {
        required: ['none']
      }
    });
    assert.deepEqual(firefoxManifest.permissions, ['storage', 'identity']);
    assert.equal(firefoxManifest.host_permissions, undefined);
    assert.deepEqual(firefoxManifest.content_scripts?.[0]?.matches, ['https://gemini.google.com/*']);

    const expectedZipEntries = [
      ...EXPECTED_LOCALES.map((loc) => `_locales/${loc}/messages.json`),
      'background.js',
      'content.js',
      'icons/icon-128.png',
      'icons/icon-16.png',
      'icons/icon-32.png',
      'icons/icon-48.png',
      'manifest.json'
    ].sort();

    const zipName = (await readdir(firefoxOut)).find((name) => name.endsWith('.zip'));
    assert.ok(zipName, 'Missing Firefox ZIP archive');
    assert.match(
      zipName!,
      new RegExp(`^gemini-projects-${firefoxManifest.version.replaceAll('.', '\\.')}-firefox-\\d{8}T\\d{6}Z\\.zip$`)
    );

    const zipEntries = readZipEntryNames(await readFile(join(firefoxOut, zipName!)))
      .map((name) => name.replace(/\\/g, '/'))
      .filter((name) => !name.endsWith('/'))
      .sort();
    assert.deepEqual(zipEntries, expectedZipEntries);

    const contentJs = await readFile(join(firefoxOut, 'unpacked/content.js'), 'utf8');
    const backgroundJs = await readFile(join(firefoxOut, 'unpacked/background.js'), 'utf8');
    assert.equal(contentJs.includes('sourceMappingURL'), false);
    assert.equal(backgroundJs.includes('sourceMappingURL'), false);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test('all static t() UI keys exist across all 9 locales with consistent $1 placeholders and fallback substitution works', async () => {
  assert.equal(t('nonexistentKeyForFallback', 'Moved to $1', 'Research'), 'Moved to Research');
  assert.equal(t('nonexistentKeyForFallback', '$1 -> $2', ['Alpha', 'Beta']), 'Alpha -> Beta');

  async function collectTsFiles(dir: string): Promise<string[]> {
    const out: string[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...(await collectTsFiles(full)));
      else if (entry.name.endsWith('.ts')) out.push(full);
    }
    return out;
  }

  const tsFiles = await collectTsFiles(resolve(REPO_ROOT, 'src'));
  const usedKeys = new Set<string>();
  const keyPattern = /\bt\(\s*['"]([A-Za-z0-9_]+)['"]/g;
  for (const file of tsFiles) {
    const text = await readFile(file, 'utf8');
    let match: RegExpExecArray | null;
    while ((match = keyPattern.exec(text)) !== null) {
      usedKeys.add(match[1]);
    }
  }
  assert.ok(usedKeys.size >= 100, `Expected >= 100 UI i18n keys, found ${usedKeys.size}`);

  const localesDir = resolve(REPO_ROOT, 'public/_locales');
  const enData = JSON.parse(await readFile(resolve(localesDir, 'en/messages.json'), 'utf8')) as Record<
    string,
    { message: string }
  >;
  const enKeys = Object.keys(enData).sort();

  for (const key of usedKeys) {
    assert.ok(Object.hasOwn(enData, key), `en/messages.json missing used UI key: ${key}`);
  }

  for (const locale of EXPECTED_LOCALES) {
    const data = JSON.parse(await readFile(resolve(localesDir, locale, 'messages.json'), 'utf8')) as Record<
      string,
      { message: string }
    >;
    assert.deepEqual(Object.keys(data).sort(), enKeys, `${locale}: key set mismatch vs en`);
    for (const key of enKeys) {
      const msg = data[key]?.message;
      assert.ok(typeof msg === 'string' && msg.trim().length > 0, `${locale}: empty message for ${key}`);
      const enPlaceholders = (enData[key].message.match(/\$\d+/g) ?? []).sort();
      const locPlaceholders = (msg.match(/\$\d+/g) ?? []).sort();
      assert.deepEqual(locPlaceholders, enPlaceholders, `${locale}.${key}: placeholder mismatch`);
    }
  }
});
