import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync } from '../web/vendor/fflate-0.8.2.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const helper = join(root, 'scripts/native-web-assets.ps1');
const powershell = process.env.HAYYA_PWSH_PATH || 'pwsh';
const available = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], { windowsHide: true }).status === 0;
const allowed = {
  'index.html': '<!doctype html>', 'mods.js': 'loader', 'mod-ui.js': 'picker',
  'mod-renderer.js': 'sprites', 'nested/app.js': 'app', 'assets/logo.png': 'branding',
};
const excluded = {
  'mods/fantasy.hymod': 'archive', 'Mods/source/cell.png': 'mod art', 'nested/MoDs/mod.json': '{}',
  'future.HYMOD': 'future archive', 'nested/other.HyMoD': 'nested archive',
  'main.js.map': 'map', 'nested/debug.MAP': 'map', '.DS_Store': 'finder', 'nested/.ds_store': 'finder',
};
const encoded = entries => Object.fromEntries(Object.entries(entries).map(([path, text]) => [path, new TextEncoder().encode(text)]));

async function fixture(run) {
  const prefix = resolve(tmpdir(), 'hayya-native-assets-'), folder = await mkdtemp(prefix);
  try {
    const web = join(folder, 'web'), script = join(folder, 'check.ps1');
    for (const [relative, content] of Object.entries({ ...allowed, ...excluded })) {
      const path = join(web, relative); await mkdir(dirname(path), { recursive: true }); await writeFile(path, content);
    }
    await writeFile(script, `param($Helper, $WebRoot, $ArchivePath, $Mode, $Prefix = '')
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. $Helper
if ($Mode -eq 'write') { Write-HayyaNativeWebArchive -WebRoot $WebRoot -ArchivePath $ArchivePath }
else { Assert-HayyaNativeWebArchive -WebRoot $WebRoot -ArchivePath $ArchivePath -Prefix $Prefix }
`);
    const execute = (archive, mode = 'verify', assetPrefix = '') => spawnSync(powershell,
      ['-NoProfile', '-NonInteractive', '-File', script, helper, web, archive, mode, assetPrefix],
      { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    return await run({ folder, web, execute });
  } finally {
    if (!resolve(folder).startsWith(prefix)) throw Error('Unexpected native-asset test temporary path.');
    await rm(folder, { recursive: true, force: true });
  }
}

test('native Windows ZIP excludes every mod archive and mod source directory, and replaces stale staging', { skip: !available }, async () => fixture(async ({ folder, execute }) => {
  const archive = join(folder, 'web.zip');
  await writeFile(archive, zipSync(encoded({ 'mods/stale.hymod': 'stale', 'obsolete.js': 'old' })));
  const result = execute(archive, 'write');
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const bytes = new Uint8Array(await readFile(archive)), bundled = unzipSync(bytes);
  assert.deepEqual(Object.keys(bundled).sort(), Object.keys(allowed).sort());
  for (const [path, text] of Object.entries(allowed)) assert.equal(new TextDecoder().decode(bundled[path]), text);
  const second = join(folder, 'second.zip'), repeated = execute(second, 'write');
  assert.equal(repeated.status, 0, repeated.stderr || repeated.stdout);
  assert.deepEqual(new Uint8Array(await readFile(second)), bytes, 'filtered native assets remain reproducible');
}));

test('native artifact verification rejects mod content in APK/AAB assets and archives anywhere in the package', { skip: !available }, async () => fixture(async ({ folder, execute }) => {
  for (const prefix of ['assets/web/', 'base/assets/web/']) {
    const files = Object.fromEntries(Object.entries(allowed).map(([path, value]) => [prefix + path, value]));
    const clean = join(folder, prefix.startsWith('base') ? 'clean.aab' : 'clean.apk');
    await writeFile(clean, zipSync(encoded({ ...files, 'classes.dex': 'native' })));
    const accepted = execute(clean, 'verify', prefix);
    assert.equal(accepted.status, 0, accepted.stderr || accepted.stdout);
    for (const forbidden of [`${prefix}future.HYMOD`, `${prefix}nested/MoDs/source/cell.png`, 'res/raw/independent.HyMoD']) {
      const archive = join(folder, 'bad.zip');
      await writeFile(archive, zipSync(encoded({ ...files, [forbidden]: 'must not ship' })));
      const rejected = execute(archive, 'verify', prefix);
      assert.notEqual(rejected.status, 0, forbidden);
      assert.match(rejected.stderr + rejected.stdout, /must not be bundled|Excluded native web content/);
    }
  }
}));

test('native artifact verification still detects missing changed and stale web assets', { skip: !available }, async () => fixture(async ({ folder, execute }) => {
  const cases = [
    [{ ...allowed, 'mods.js': 'changed loader' }, /differs from source/],
    [Object.fromEntries(Object.entries(allowed).filter(([path]) => path !== 'mod-ui.js')), /Missing bundled web asset/],
    [{ ...allowed, 'stale.js': 'stale' }, /Unexpected or duplicate/],
  ];
  for (let index = 0; index < cases.length; index++) {
    const [files, pattern] = cases[index], archive = join(folder, `invalid-${index}.zip`);
    await writeFile(archive, zipSync(encoded(files)));
    const rejected = execute(archive);
    assert.notEqual(rejected.status, 0); assert.match(rejected.stderr + rejected.stdout, pattern);
  }
}));

test('native build entry points use the shared filter and validators while Android synchronizes exclusions', async () => {
  const [windows, android, gradle, control] = await Promise.all([
    readFile(join(root, 'scripts/build-windows.ps1'), 'utf8'), readFile(join(root, 'scripts/build-android.ps1'), 'utf8'),
    readFile(join(root, 'android/app/build.gradle'), 'utf8'), readFile(join(root, 'hayya.ps1'), 'utf8'),
  ]);
  assert.match(windows, /native-web-assets\.ps1/); assert.match(windows, /Write-HayyaNativeWebArchive/);
  assert.match(android, /Get-HayyaNativeWebFiles/); assert.match(android, /Assert-HayyaNativeWebArchive/);
  assert.match(android, /graphicalModContentAbsent = \$true/);
  assert.match(gradle, /tasks\.register\('syncWebAssets', Sync\)/);
  assert.match(gradle, /segments\.any \{ it\.equalsIgnoreCase\('mods'\) \}/);
  assert.match(gradle, /toLowerCase\(Locale\.ROOT\)\.endsWith\('\.hymod'\)/);
  assert.match(gradle, /includeEmptyDirs = false/);
  for (const action of ['Windows', 'Android', 'Build']) {
    const line = control.split(/\r?\n/).find(value => value.trimStart().startsWith(`${action} {`));
    assert.ok(line); assert.doesNotMatch(line, /Invoke-HayyaAction Mods|build-(?:example|reef)-mod/);
  }
});
