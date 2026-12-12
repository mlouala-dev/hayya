#!/usr/bin/env node
/** Real-browser authoring checks. Every write goes to a new isolated .tmp fixture. */
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, mkdtemp, copyFile, readdir, stat } from 'node:fs/promises';
import { resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { createModEditorServer } from './mod-editor-server.mjs';
import { createWorkspace, collectResourceReferences } from '../editor/model.js';
import { parseModArchive, normalizeModManifest } from '../web/mods.js';
import { zlibSync, strToU8 } from '../web/vendor/fflate-0.8.2.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), args = process.argv.slice(2);
const argument = (name, fallback) => args.find(value => value.startsWith('--' + name + '='))?.slice(name.length + 3) ?? fallback;
const output = resolve(root, argument('out', '.tmp/mod-editor-check'));
await mkdir(output, { recursive: true }); await mkdir(resolve(root, '.tmp'), { recursive: true });
const fixture = await mkdtemp(resolve(root, '.tmp/mod-editor-fixture-'));
assert.equal(dirname(fixture), resolve(root, '.tmp')); assert.ok(basename(fixture).startsWith('mod-editor-fixture-'));
const library = resolve(fixture, 'mods'), alternate = resolve(fixture, 'alternate-mods');
await mkdir(library); await mkdir(alternate);
const seed = createWorkspace('Editor fixture');
seed.manifest.id = 'editor-fixture'; seed.manifest.customAuthorData = { retain: true };
function fixturePng(width, height, pixel) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let v = n; for (let bit = 0; bit < 8; bit++) v = v & 1 ? 0xedb88320 ^ v >>> 1 : v >>> 1; crcTable[n] = v >>> 0; }
  const crc = data => { let v = -1; for (const b of data) v = crcTable[(v ^ b) & 255] ^ v >>> 8; return (v ^ -1) >>> 0; };
  const chunk = (name, data) => { const bytes = new Uint8Array(data.length + 12), view = new DataView(bytes.buffer); view.setUint32(0, data.length); bytes.set(strToU8(name), 4); bytes.set(data, 8); view.setUint32(bytes.length - 4, crc(bytes.subarray(4, bytes.length - 4))); return bytes; };
  const header = new Uint8Array(13), view = new DataView(header.buffer); view.setUint32(0, width); view.setUint32(4, height); header[8] = 8; header[9] = 6;
  const raw = new Uint8Array(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * (width * 4 + 1) + 1 + x * 4);
  const chunks = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlibSync(raw)), chunk('IEND', new Uint8Array())];
  const result = new Uint8Array(chunks.reduce((sum, part) => sum + part.length, 0)); let offset = 0;
  for (const part of chunks) { result.set(part, offset); offset += part.length; } return result;
}
seed.files.set('assets/movement-sheet.png', fixturePng(192, 96, (x, y) => {
  const dx = x % 48 - 23.5, dy = y % 48 - 23.5, light = Math.max(0, 1 - Math.hypot(dx + 7, dy + 9) / 25);
  return [66 + Math.round(light * 95), 141 + Math.round(light * 78), 211 + Math.round(light * 37), Math.round(Math.max(0, Math.min(1, 22 - Math.hypot(dx, dy))) * 255)];
}));
seed.files.set('assets/terrain.png', fixturePng(32, 32, (x, y) => {
  const value = Math.floor(x / 16) + Math.floor(y / 16) * 2, noise = (x * 7 + y * 11) % 3;
  return [21 + value + noise, 17 + value + noise, 28 + value + noise, 255];
}));
async function writeProject(folder, workspace) {
  await mkdir(folder, { recursive: true }); await writeFile(resolve(folder, 'mod.json'), JSON.stringify(workspace.manifest, null, 2) + '\n');
  for (const [path, bytes] of workspace.files) { const target = resolve(folder, path); await mkdir(dirname(target), { recursive: true }); await writeFile(target, bytes); }
}
await writeProject(resolve(library, 'fixture'), seed);
await writeProject(resolve(alternate, 'alternate'), createWorkspace('Alternate library'));
const starter = seed.files.get('assets/starter.png');
const report = { ok: false, generatedAtUtc: new Date().toISOString(), fixture, library, output,
  scope: 'Real local editor UI, file authoring and owning Hayya preview. All mutations use an isolated fixture; actual mods are copied read-only.',
  stages: [], screenshots: [], consoleErrors: [], pageErrors: [], externalRequests: [], downloads: [], realMods: [] };
const require = createRequire(import.meta.url); let playwright;
for (const candidate of ['playwright', process.env.HAYYA_PLAYWRIGHT_PATH,
  resolve(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')].filter(Boolean)) {
  try { playwright = require(candidate); break; } catch { /* Try bundled runtime. */ }
}
if (!playwright) throw Error('Install Playwright or set HAYYA_PLAYWRIGHT_PATH.');
const launch = { headless: true, timeout: 30000 };
if (process.env.HAYYA_CHROMIUM_PATH) launch.executablePath = process.env.HAYYA_CHROMIUM_PATH;
else try {
  const cache = resolve(os.homedir(), 'AppData/Local/ms-playwright');
  const version = (await readdir(cache)).filter(value => /^chromium-\d+$/.test(value)).sort().at(-1);
  const folder = (await readdir(resolve(cache, version))).find(value => value.startsWith('chrome-win'));
  launch.executablePath = resolve(cache, version, folder, 'chrome.exe');
} catch { /* Use Playwright normal executable discovery. */ }
const server = await createModEditorServer({ modsFolder: library });
const url = await server.listen(0); report.url = url;
let browser, page, currentStage = 'startup';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function stage(name, run) {
  currentStage = name; const started = Date.now();
  try { const detail = await run(); report.stages.push({ name, ok: true, milliseconds: Date.now() - started, ...(detail ? { detail } : {}) }); console.log('PASS ' + name); }
  catch (error) { report.stages.push({ name, ok: false, milliseconds: Date.now() - started, error: error.stack ?? String(error) }); throw error; }
}
async function snapshot(name) {
  const path = resolve(output, name + '.png'); await page.screenshot({ path, fullPage: true });
  const bytes = await readFile(path); report.screenshots.push({ path, kind: 'full-page', bytes: bytes.length, sha256: hash(bytes) });
  const viewport = resolve(output, name + '-viewport.png'); await page.screenshot({ path: viewport, fullPage: false });
  const viewportBytes = await readFile(viewport); report.screenshots.push({ path: viewport, kind: 'viewport', bytes: viewportBytes.length, sha256: hash(viewportBytes) }); return path;
}
async function diagnostics() {
  return page.evaluate(() => {
    const editor = window.__hayyaModEditor;
    if (!editor) return null;
    const value = typeof editor.diagnostics === 'function' ? editor.diagnostics() : editor.diagnostics;
    const preview = editor.preview?.diagnostics;
    return value ?? { folder: editor.state?.doc?.folder, manifest: editor.state?.doc?.manifest,
      validation: editor.state?.validation, previewStatus: editor.state?.previewStatus, preview };
  });
}
async function currentManifest() { return page.evaluate(() => structuredClone(window.__hayyaModEditor.state.doc.manifest)); }
async function ready(timeout = 45000) {
  await page.waitForFunction(() => {
    const editor = window.__hayyaModEditor, state = editor?.state, value = editor?.preview?.diagnostics;
    const canvas = document.querySelector('.mod-preview-canvas');
    return !!state?.doc && !state.busy && state.validation?.ok && state.previewStatus?.state === 'ready'
      && state.previewStatus.manifest?.id === state.doc.manifest.id && value?.pixelBytes > 0 && canvas?.width > 96 && canvas?.height > 96;
  }, null, { timeout });
  const frame = await page.evaluate(() => window.__hayyaModEditor.preview.diagnostics.renderedFrames);
  await page.waitForFunction(previous => {
    const value = window.__hayyaModEditor.preview.diagnostics;
    return !value.view.playing || value.renderedFrames > previous;
  }, frame, { timeout });
  const colors = await page.evaluate(() => {
    const canvas = document.querySelector('.mod-preview-canvas'), ctx = canvas.getContext('2d'), data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const values = new Set();
    for (let y = 0; y < canvas.height; y += Math.max(1, Math.floor(canvas.height / 40))) for (let x = 0; x < canvas.width; x += Math.max(1, Math.floor(canvas.width / 40))) {
      const at = (y * canvas.width + x) * 4; values.add(data[at] + ',' + data[at + 1] + ',' + data[at + 2]);
    }
    return values.size;
  });
  assert.ok(colors > 3, 'Preview must contain rendered pixels rather than an enlarged blank canvas.');
}
async function tab(name) { await page.locator('[data-tab="' + name + '"]').click(); }
async function field(path, value) {
  const control = page.locator('[data-field="' + path + '"]').first();
  const tag = await control.evaluate(node => node.tagName.toLowerCase());
  if (tag === 'select') await control.selectOption(String(value));
  else { await control.fill(String(value)); await control.dispatchEvent('change'); }
}
async function override(path) {
  const toggle = page.locator('[data-override="' + path + '"]'); if (!await toggle.isChecked()) await toggle.check();
}
async function closeDiscardIfAny() {
  const dialog = page.locator('#dialog');
  if (await dialog.isVisible()) {
    const button = dialog.getByRole('button', { name: /discard|continue without saving/i });
    if (await button.count()) await button.first().click();
  }
}
async function dialogSubmit(name, values = {}) {
  const dialog = page.locator('#dialog'); await dialog.waitFor({ state: 'visible' });
  for (const [label, value] of Object.entries(values)) {
    const input = dialog.getByLabel(new RegExp(label, 'i'));
    if (await input.count()) await input.first().fill(String(value));
    else {
      const candidates = dialog.locator('input[type="text"],input:not([type])');
      assert.equal(await candidates.count(), 1, 'The ' + name + ' dialog needs a labeled input for ' + label);
      await candidates.fill(String(value));
    }
  }
  await dialog.getByRole('button', { name: new RegExp(name, 'i') }).last().click();
  await dialog.waitFor({ state: 'hidden' });
}
async function download() {
  const event = page.waitForEvent('download', { timeout: 45000 }); await page.locator('#export-mod').click();
  const result = await event, path = resolve(output, 'export-' + report.downloads.length + '.hymod');
  await result.saveAs(path); const bytes = await readFile(path), parsed = parseModArchive(bytes);
  report.downloads.push({ path, fileName: result.suggestedFilename(), bytes: bytes.length, sha256: hash(bytes), id: parsed.manifest.id });
  return { path, bytes, parsed, source: JSON.parse(new TextDecoder().decode(parsed.files.get('mod.json'))) };
}
async function picker(path, image = 'assets/starter.png') {
  await page.locator('[data-pick="' + path + '"]').click();
  const dialog = page.locator('#resource-dialog'); await dialog.waitFor({ state: 'visible' });
  const choice = dialog.locator('[data-resource-path="' + image + '"],[data-choose-resource="' + image + '"],[data-use-resource="' + image + '"],[data-resource="' + image + '"]');
  if (await choice.count()) await choice.first().click();
  else await dialog.getByRole('button').filter({ hasText: image }).first().click();
  await dialog.waitFor({ state: 'hidden' });
}
try {
  browser = await playwright.chromium.launch(launch); report.browserVersion = browser.version();
  const context = await browser.newContext({ viewport: { width: 1560, height: 1080 }, acceptDownloads: true, reducedMotion: 'reduce' });
  page = await context.newPage(); page.setDefaultTimeout(12000);
  page.on('pageerror', error => report.pageErrors.push(error.stack ?? String(error)));
  page.on('console', message => { if (message.type() === 'error') report.consoleErrors.push({ stage: currentStage, text: message.text() }); });
  await context.route('**/*', async route => {
    const target = route.request().url();
    if (target.startsWith(url) || target.startsWith('data:') || target.startsWith('blob:')) return route.continue();
    report.externalRequests.push(target); return route.abort('blockedbyclient');
  });
  await stage('library and real preview', async () => {
    await page.goto(url); await page.waitForFunction(() => !!window.__hayyaModEditor?.state?.session);
    await page.locator('[data-folder="fixture"]').click(); await ready();
    assert.equal(await page.locator('#document-name').textContent(), 'Editor fixture');
    await page.getByLabel('Scene', { exact: true }).selectOption('inspect');
    await page.waitForFunction(() => window.__hayyaModEditor.preview.diagnostics.renderedFrames > 1);
    await page.getByLabel('Scene', { exact: true }).selectOption('ecosystem');
    await page.waitForFunction(() => document.querySelector('.mod-preview-canvas').width > 96 && window.__hayyaModEditor.preview.diagnostics.time > 0.01);
    await snapshot('desktop-ecosystem');
    await page.getByLabel('Scene', { exact: true }).selectOption('inspect');
    await ready();
    await snapshot('desktop-initial'); return diagnostics();
  });
  await stage('human-readable metadata and optional controls', async () => {
    await tab('details'); await field('name', 'Edited studio'); await override('options.tileSize'); await field('options.tileSize', 480.5);
    await field('options.spriteFit', 'cover'); await field('options.spriteAnchor', 'front');
    await tab('defaults'); await override('settings.glowIntensity'); await field('settings.glowIntensity', 0.42);
    await ready(); const manifest = await currentManifest();
    assert.equal(manifest.name, 'Edited studio'); assert.equal(manifest.options.tileSize, 480.5); assert.equal(manifest.settings.glowIntensity, 0.42);
    assert.deepEqual(manifest.customAuthorData, { retain: true });
    return { name: manifest.name, tileSize: manifest.options.tileSize, glowIntensity: manifest.settings.glowIntensity };
  });
  await stage('sprite layout and human row numbers', async () => {
    await tab('creatures'); await page.locator('[data-level="1"]').click(); await page.locator('[data-animation="0"]').check();
    await field('assets.cells.0.columns', 4); await field('assets.cells.0.rows', 2); await field('assets.cells.0.frames', 4);
    await picker('assets.cells.0.image', 'assets/movement-sheet.png');
    await page.locator('[data-state="flee"][data-index="0"]').check();
    await field('assets.cells.0.flee_line', 2); await field('assets.cells.0.flee_frames', 4); await ready();
    const cell = (await currentManifest()).assets.cells[0];
    assert.deepEqual([cell.columns, cell.rows, cell.frames, cell.flee_line, cell.flee_frames], [4, 2, 4, 1, 4]);
    assert.equal(await page.locator('[data-field="assets.cells.0.flee_line"]').inputValue(), '2');
    await snapshot('creature-controls');
  });
  await stage('landscape atlas and weighted likelihoods', async () => {
    await tab('landscape'); await picker('assets.terrain.playground', 'assets/terrain.png');
    await page.locator('[data-terrain-grid="playground"]').check();
    await field('assets.terrain.playground.columns', 2); await field('assets.terrain.playground.rows', 2);
    await page.locator('[data-terrain-weights="playground"]').check();
    for (const [index, value] of [60, 25, 10, 5].entries()) await field('assets.terrain.playground.weights.' + index, value);
    await ready(); const resource = (await currentManifest()).assets.terrain.playground;
    assert.deepEqual(resource, { image: 'assets/terrain.png', columns: 2, rows: 2, weights: [60, 25, 10, 5] });
    await snapshot('landscape-controls');
  });
  await stage('resource upload, assignment, rename and clear', async () => {
    await tab('resources'); await page.locator('#resource-filter').selectOption('all');
    await page.locator('#resource-input').setInputFiles({ name: 'added.png', mimeType: 'image/png', buffer: Buffer.from(starter) });
    await page.locator('[data-rename="assets/added.png"]').waitFor();
    await tab('creatures'); await picker('assets.cells.0.mask', 'assets/added.png');
    await tab('resources'); await page.locator('#resource-filter').selectOption('all');
    await page.locator('[data-rename="assets/added.png"]').click(); await dialogSubmit('Rename', { 'path|name': 'assets/renamed.png' });
    await ready(); assert.equal((await currentManifest()).assets.cells[0].mask, 'assets/renamed.png');
    await tab('creatures'); await page.locator('[data-clear="assets.cells.0.mask"]').click(); await ready();
    assert.equal((await currentManifest()).assets.cells[0].mask, undefined);
    await tab('resources'); await page.locator('#resource-filter').selectOption('all');
    await page.locator('[data-remove-file="assets/renamed.png"]').click(); await dialogSubmit('Delete|Remove'); await ready();
    assert.equal(await page.locator('[data-rename="assets/renamed.png"]').count(), 0);
  });
  await stage('image inspection and editable author notes', async () => {
    await tab('resources'); await page.locator('#resource-filter').selectOption('all');
    await page.locator('[data-inspect="assets/starter.png"]').click();
    await page.locator('#inspected-dimensions').filter({ hasText: '48 × 48' }).waitFor();
    const imageEvent = page.waitForEvent('download'); await page.locator('#dialog').getByRole('button', { name: 'Download image', exact: true }).click();
    const imageDownload = await imageEvent, imagePath = resolve(output, 'inspected-starter.png'); await imageDownload.saveAs(imagePath);
    assert.deepEqual(new Uint8Array(await readFile(imagePath)), starter);
    report.resourceDownload = { path: imagePath, fileName: imageDownload.suggestedFilename(), sha256: hash(await readFile(imagePath)) };
    await page.locator('#resource-input').setInputFiles([
      { name: 'README.md', mimeType: 'text/markdown', buffer: Buffer.from('# Initial notes\nOriginal credit.\n') },
      { name: 'LICENSE.txt', mimeType: 'text/plain', buffer: Buffer.from('Keep this test artwork credit.\n') },
    ]);
    await page.locator('[data-inspect="README.md"]').click();
    await page.locator('#dialog').getByLabel('File contents', { exact: true }).fill('# Edited notes\nThe author credit stays with the mod.\n');
    await dialogSubmit('Save to draft'); await ready();
    await page.locator('[data-inspect="LICENSE.txt"]').click();
    assert.match(await page.locator('#dialog').getByLabel('File contents', { exact: true }).inputValue(), /Keep this test artwork credit/);
    await page.locator('#dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
    await snapshot('resource-inspection');
  });
  await stage('save folder and preserve actual resources', async () => {
    await page.locator('#save-mod').click(); await page.waitForFunction(() => !window.__hayyaModEditor.state.busy && document.querySelector('#document-status').textContent === 'Saved');
    const saved = JSON.parse(await readFile(resolve(library, 'fixture/mod.json'), 'utf8'));
    assert.equal(saved.name, 'Edited studio'); assert.equal(saved.assets.cells[0].flee_line, 1); assert.deepEqual(saved.customAuthorData, { retain: true });
    assert.deepEqual(new Uint8Array(await readFile(resolve(library, 'fixture/assets/starter.png'))), starter);
    assert.match(await readFile(resolve(library, 'fixture/README.md'), 'utf8'), /Edited notes/);
    return { savedName: saved.name, currentFolder: 'fixture' };
  });
  let exported;
  await stage('export includes an unsaved draft without saving disk', async () => {
    await tab('details'); await field('description', 'Unsaved export draft'); await ready(); exported = await download();
    assert.equal(exported.source.description, 'Unsaved export draft');
    const saved = JSON.parse(await readFile(resolve(library, 'fixture/mod.json'), 'utf8')); assert.notEqual(saved.description, 'Unsaved export draft');
    assert.equal(exported.source.assets.cells[0].flee_line, 1); assert.deepEqual(exported.source.assets.terrain.playground.weights, [60, 25, 10, 5]);
    assert.match(new TextDecoder().decode(exported.parsed.files.get('README.md')), /Edited notes/);
    assert.match(new TextDecoder().decode(exported.parsed.files.get('LICENSE.txt')), /Keep this test artwork credit/);
    return report.downloads.at(-1);
  });
  await stage('invalid JSON and invalid draft retain the last valid preview', async () => {
    const before = await diagnostics(); await tab('manifest'); await page.locator('#manifest-json').fill('{ unapplied');
    await page.locator('[data-tab="details"]').click();
    assert.equal(await page.evaluate(() => window.__hayyaModEditor.state.tab), 'manifest');
    await page.locator('[data-action="discard-manifest"]').click(); await ready();
    assert.equal(await page.evaluate(() => window.__hayyaModEditor.state.doc.rawPending), false);
    await page.locator('#manifest-json').fill('{ broken');
    await page.locator('[data-action="apply-manifest"]').click();
    assert.match(await page.locator('#manifest-error').textContent(), /JSON|invalid|property|position|expected/i);
    const afterSyntax = await diagnostics(); assert.ok((afterSyntax.preview?.pixelBytes ?? afterSyntax.pixelBytes ?? 1) > 0);
    const invalid = await currentManifest(); invalid.assets.cells[0].flee_line = 20;
    await page.locator('#manifest-json').fill(JSON.stringify(invalid, null, 2)); await page.locator('[data-action="apply-manifest"]').click();
    await page.waitForFunction(() => window.__hayyaModEditor.state.validation?.ok === false);
    assert.equal(await page.locator('#export-mod').isDisabled(), true);
    assert.ok(await page.locator('.mod-preview-canvas').isVisible());
    await snapshot('invalid-draft-last-preview');
    invalid.assets.cells[0].flee_line = 1; await page.locator('#manifest-json').fill(JSON.stringify(invalid, null, 2));
    await page.locator('[data-action="apply-manifest"]').click(); await ready(); return { prior: before, retained: true };
  });
  await stage('save copy and recoverable removal', async () => {
    await page.locator('.overflow-menu summary').click(); await page.locator('#save-as').click();
    await dialogSubmit('Save|Create', { 'folder': 'studio-copy' });
    await page.waitForFunction(() => window.__hayyaModEditor.state.doc?.folder === 'studio-copy'); await ready();
    assert.equal(JSON.parse(await readFile(resolve(library, 'studio-copy/mod.json'), 'utf8')).description, 'Unsaved export draft');
    await page.locator('.overflow-menu summary').click(); await page.locator('#trash-mod').click(); await dialogSubmit('Move|Trash|Remove');
    await page.waitForFunction(() => !window.__hayyaModEditor.state.session.mods.some(mod => mod.folder === 'studio-copy'));
    const removed = (await readdir(resolve(library, '.hayya-editor-trash'))).filter(name => name.endsWith('-studio-copy'));
    assert.equal(removed.length, 1); assert.ok((await stat(resolve(library, '.hayya-editor-trash', removed[0], 'mod.json'))).isFile());
    return { trashEntry: removed[0], originalStillPresent: (await stat(resolve(library, 'fixture/mod.json'))).isFile() };
  });
  await stage('new mod starts a usable unsaved project', async () => {
    await page.locator('#new-mod').click(); await closeDiscardIfAny();
    await dialogSubmit('Create mod', { 'New mod name': 'Fresh desktop world' }); await ready();
    const manifest = await currentManifest(); assert.equal(manifest.name, 'Fresh desktop world'); assert.equal(manifest.assets.cells.length, 10);
    assert.equal(await page.evaluate(() => window.__hayyaModEditor.state.doc.folder), null);
    assert.equal(await page.evaluate(() => window.__hayyaModEditor.dirty), true);
  });
  await stage('save an incomplete draft then repair its missing image', async () => {
    const incomplete = await currentManifest(); incomplete.assets.cells[0].image = 'assets/missing.png';
    await tab('manifest'); await page.locator('#manifest-json').fill(JSON.stringify(incomplete, null, 2)); await page.locator('[data-action="apply-manifest"]').click();
    await page.waitForFunction(() => window.__hayyaModEditor.state.validation?.ok === false);
    assert.equal(await page.locator('#export-mod').isDisabled(), true); assert.equal(await page.locator('#save-mod').isEnabled(), true);
    await page.locator('#save-mod').click(); await dialogSubmit('Save|Create', { 'Folder name': 'incomplete-draft' });
    await page.waitForFunction(() => !window.__hayyaModEditor.state.busy && window.__hayyaModEditor.state.doc?.folder === 'incomplete-draft');
    const saved = JSON.parse(await readFile(resolve(library, 'incomplete-draft/mod.json'), 'utf8'));
    assert.equal(saved.assets.cells[0].image, 'assets/missing.png');
    incomplete.assets.cells[0].image = 'assets/starter.png';
    await tab('manifest'); await page.locator('#manifest-json').fill(JSON.stringify(incomplete, null, 2)); await page.locator('[data-action="apply-manifest"]').click(); await ready();
    await page.locator('#save-mod').click();
    await page.waitForFunction(() => !window.__hayyaModEditor.state.busy && document.querySelector('#document-status').textContent === 'Saved');
    assert.equal(JSON.parse(await readFile(resolve(library, 'incomplete-draft/mod.json'), 'utf8')).assets.cells[0].image, 'assets/starter.png');
  });
  await stage('import the exported hymod and undo redo', async () => {
    await page.locator('#archive-input').setInputFiles(exported.path); await closeDiscardIfAny(); await ready();
    assert.equal((await currentManifest()).description, 'Unsaved export draft');
    assert.equal(await page.evaluate(() => window.__hayyaModEditor.state.doc.folder), null);
    await tab('details'); await field('name', 'Undo this change'); await page.locator('#undo').click();
    assert.equal((await currentManifest()).name, 'Edited studio'); await page.locator('#redo').click();
    assert.equal((await currentManifest()).name, 'Undo this change');
    await page.locator('#undo').click(); await ready();
  });
  await stage('mobile layout and preview controls', async () => {
    await page.setViewportSize({ width: 420, height: 920 }); await page.getByLabel('Viewport', { exact: true }).selectOption('mobile');
    await page.getByLabel('Scene', { exact: true }).selectOption('contact');
    await page.locator('.mod-preview-play').click();
    assert.equal(await page.evaluate(() => window.__hayyaModEditor.preview.diagnostics.view.playing), false);
    const dimensions = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }));
    assert.ok(dimensions.scroll <= dimensions.width + 1, 'Mobile editor must not have horizontal page overflow.');
    await snapshot('mobile-editor'); await page.locator('.mod-preview-play').click();
    await page.setViewportSize({ width: 1560, height: 1080 }); await page.getByLabel('Viewport', { exact: true }).selectOption('desktop');
    await snapshot('desktop-final'); return dimensions;
  });
  await stage('change the mods folder through the UI', async () => {
    await page.locator('[data-folder="fixture"]').click(); await closeDiscardIfAny(); await ready();
    await page.locator('#change-folder').click();
    await dialogSubmit('Open|Change|Use', { 'folder|path': alternate });
    await page.waitForFunction(expected => window.__hayyaModEditor.state.session.root === expected, alternate);
    await page.locator('[data-folder="alternate"]').waitFor();
    await page.locator('#change-folder').click(); await dialogSubmit('Open|Change|Use', { 'folder|path': library });
    await page.waitForFunction(expected => window.__hayyaModEditor.state.session.root === expected, library);
    return { alternateRoot: alternate, restoredRoot: library };
  });
  if (!args.includes('--skip-real-mods')) await stage('actual mod artwork in isolated copies', async () => {
    for (const name of ['sugarwild', 'emberkin-caldera', 'coral-drift']) {
      const source = resolve(root, 'mods', name), manifest = JSON.parse(await readFile(resolve(source, 'mod.json'), 'utf8'));
      const normalized = normalizeModManifest(manifest), folder = 'real-' + name, destination = resolve(library, folder);
      await mkdir(destination, { recursive: true }); await writeFile(resolve(destination, 'mod.json'), JSON.stringify(manifest, null, 2));
      for (const path of new Set(collectResourceReferences(normalized).map(ref => ref.path))) {
        const target = resolve(destination, path); await mkdir(dirname(target), { recursive: true }); await copyFile(resolve(source, path), target);
      }
      await page.locator('#refresh-library').click(); await page.locator('[data-folder="' + folder + '"]').click(); await closeDiscardIfAny(); await ready(60000);
      await tab('defaults'); await field('settings.baseRadius', 23.5); await ready(60000); await page.locator('#undo').click(); await ready(60000); await tab('details');
      const value = await diagnostics(); report.realMods.push({ name, diagnostics: value });
      assert.ok(await page.locator('.mod-preview-facts').textContent());
      await snapshot('actual-' + name);
    }
  });
  assert.deepEqual(report.pageErrors, [], 'No unhandled browser errors.');
  assert.deepEqual(report.externalRequests, [], 'Editor must work without external network requests.');
  assert.deepEqual(report.consoleErrors, [], 'No browser console errors.'); report.ok = true;
} catch (error) {
  report.error = error.stack ?? String(error); if (page) try { await snapshot('failed-' + currentStage.replace(/[^a-z\d]+/gi, '-').slice(0, 55)); } catch { /* Keep primary evidence. */ }
  throw error;
} finally {
  await browser?.close(); await server.close(); await writeFile(resolve(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
console.log(JSON.stringify({ ok: report.ok, report: resolve(output, 'report.json'), screenshots: report.screenshots.map(item => item.path), fixture, stages: report.stages.length }, null, 2));
