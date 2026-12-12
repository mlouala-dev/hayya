import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, stat, symlink, realpath } from 'node:fs/promises';
import { resolve, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { request as httpRequest } from 'node:http';
import { createModEditorServer } from '../scripts/mod-editor-server.mjs';
import { parseModArchive } from '../web/mods.js';

const manifest = (changes = {}) => ({ format: 'hayya-mod', formatVersion: 3, id: 'example', name: 'Example',
  version: '1.0.0', assets: { cells: [{ level: 1, image: 'body.png' }] }, options: { spriteFit: 'cover', spriteAnchor: 'front' },
  customAuthorNote: { retained: true }, ...changes });
function png(width = 20, height = 40) {
  const bytes = Buffer.alloc(32);
  bytes.writeUInt32BE(0x89504e47, 0); bytes.writeUInt32BE(0x0d0a1a0a, 4);
  bytes.writeUInt32BE(13, 8); bytes.write('IHDR', 12);
  bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20);
  return bytes;
}
async function fixture(run, options = {}) {
  const base = await mkdtemp(resolve(tmpdir(), 'hayya-editor-test-'));
  const library = resolve(base, 'mods'), editorRoot = resolve(base, 'editor'), webRoot = resolve(base, 'web');
  let editor;
  try {
    await mkdir(resolve(library, 'example'), { recursive: true });
    await mkdir(editorRoot); await mkdir(webRoot);
    await writeFile(resolve(editorRoot, 'index.html'), '<!doctype html><title>Standalone editor</title>');
    await writeFile(resolve(webRoot, 'module.js'), 'export const shared = true;');
    await writeFile(resolve(library, 'example/mod.json'), JSON.stringify(manifest(), null, 2));
    await writeFile(resolve(library, 'example/body.png'), png());
    await writeFile(resolve(library, 'example/extra.png'), png(10, 10));
    await writeFile(resolve(library, 'example/README.md'), 'Artist notes.');
    await writeFile(resolve(library, 'example/LICENSE'), 'Original license.');
    editor = await createModEditorServer({ modsFolder: library, editorRoot, webRoot, ...options });
    const url = await editor.listen(0);
    const request = async (path, { method = 'GET', body, token, headers = {} } = {}) => {
      const response = await fetch(new URL(path, url), { method,
        headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { 'X-Hayya-Editor-Token': token } : {}), ...headers },
        body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) })
        .catch(error => { error.message += ' (' + (error.cause?.message || 'no underlying cause') + ')'; throw error; });
      const binary = new Uint8Array(await response.arrayBuffer());
      let json; try { json = JSON.parse(new TextDecoder().decode(binary)); } catch { /* Binary and static responses are expected. */ }
      return { response, json, binary };
    };
    const session = (await request('/api/session')).json;
    await run({ base, library, editorRoot, webRoot, url, request, session, token: session.token });
  } finally {
    await editor?.close();
    const path = resolve(base);
    assert.equal(dirname(path), resolve(tmpdir()));
    assert.ok(basename(path).startsWith('hayya-editor-test-'));
    await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test('mod editor serves its separate page, raw manifests and scoped lazy resources', () => fixture(async ({ request, session }) => {
  assert.equal(session.mods.length, 1); assert.equal(session.mods[0].folder, 'example');
  const page = await request('/'); assert.match(new TextDecoder().decode(page.binary), /Standalone editor/);
  const shared = await request('/web/module.js'); assert.equal(shared.response.status, 200);
  assert.match(shared.response.headers.get('content-type'), /javascript/);
  const opened = await request('/api/mod?folder=example');
  assert.equal(opened.response.status, 200); assert.deepEqual(opened.json.manifest.customAuthorNote, { retained: true });
  assert.equal(opened.json.revision.length, 64);
  assert.equal(opened.json.files.find(file => file.path === 'body.png').referenced, true);
  assert.equal(opened.json.files.find(file => file.path === 'extra.png').referenced, false);
  assert.equal(opened.json.files[0].data, undefined, 'Opening a large source folder must not eagerly return image bytes.');
  const resource = await request('/api/resource?folder=example&path=body.png');
  assert.deepEqual(Buffer.from(resource.binary), png());
  assert.equal(resource.response.headers.get('cache-control'), 'no-store');
  const license = await request('/api/resource?folder=example&path=LICENSE');
  assert.equal(new TextDecoder().decode(license.binary), 'Original license.');
  assert.match(license.response.headers.get('content-type'), /text\/plain/);
}));

test('editor mutations reject missing tokens, foreign origins, invalid paths and portable filename aliases', () => fixture(async ({ request, token, url }) => {
  const valid = { folder: 'new-mod', manifest: manifest(), files: [{ path: 'body.png', data: png().toString('base64') }] };
  assert.equal((await request('/api/mod', { method: 'POST', body: valid })).response.status, 403);
  assert.equal((await request('/api/mod', { method: 'POST', body: valid, token, headers: { Origin: 'https://other.example' } })).response.status, 403);
  const foreignHost = await new Promise((done, reject) => {
    const outgoing = httpRequest(new URL('/api/session', url), { headers: { Host: 'other.example' } }, response => { response.resume(); done(response.statusCode); });
    outgoing.on('error', reject); outgoing.end();
  });
  assert.equal(foreignHost, 403);
  for (const path of ['../escape.png', '/absolute.png', 'C:/escape.png', 'assets/../../escape.png', 'CON.png', 'assets/LPT1.jpg', 'file.png.', 'a*.png']) {
    const response = await request('/api/mod', { method: 'POST', token, body: { ...valid, files: [{ path, data: png().toString('base64') }] } });
    assert.equal(response.response.status, 400, path);
  }
  const conflict = await request('/api/mod', { method: 'POST', token, body: { ...valid,
    files: [{ path: 'Body.png', data: png().toString('base64') }, { path: 'body.png', data: png().toString('base64') }] } });
  assert.equal(conflict.response.status, 400);
  const overlap = await request('/api/mod', { method: 'POST', token, body: { ...valid,
    files: [{ path: 'Body.png', data: png().toString('base64') }], remove: ['body.png'] } });
  assert.equal(overlap.response.status, 400);
}));

test('saving edits backs up only changed files, preserves raw fields and protects external revisions', () => fixture(async ({ request, token, library }) => {
  const original = (await request('/api/mod?folder=example')).json, changed = structuredClone(original.manifest);
  changed.name = 'Edited without losing author data';
  const saved = await request('/api/mod', { method: 'POST', token, body: { folder: 'example', manifest: changed,
    files: [{ path: 'body.png', data: png(24, 44).toString('base64') }], remove: ['extra.png'], expectedRevision: original.revision } });
  assert.equal(saved.response.status, 200, saved.json?.error); assert.equal(saved.json.saved, true);
  assert.equal(saved.json.validation.ok, true); assert.equal(saved.json.validation.stage, 'metadata');
  assert.deepEqual(saved.json.manifest.customAuthorNote, { retained: true });
  assert.notEqual(saved.json.revision, original.revision);
  assert.deepEqual(await readFile(resolve(saved.json.backupPath, 'body.png')), png());
  assert.deepEqual(await readFile(resolve(saved.json.backupPath, 'extra.png')), png(10, 10));
  assert.equal(await readFile(resolve(library, 'example/README.md'), 'utf8'), 'Artist notes.');
  await assert.rejects(stat(resolve(saved.json.backupPath, 'README.md')), { code: 'ENOENT' });
  await assert.rejects(stat(resolve(library, 'example/extra.png')), { code: 'ENOENT' });
  const stale = await request('/api/mod', { method: 'POST', token, body: { folder: 'example', manifest: changed, expectedRevision: original.revision } });
  assert.equal(stale.response.status, 409);
  const caseOnly = await request('/api/mod', { method: 'POST', token, body: { folder: 'example', manifest: changed,
    expectedRevision: saved.json.revision, files: [{ path: 'BODY.PNG', data: png().toString('base64') }] } });
  assert.equal(caseOnly.response.status, 409);
}));

test('incomplete drafts and malformed existing JSON can be saved and repaired without exporting invalid files', () => fixture(async ({ request, token, library }) => {
  await writeFile(resolve(library, 'example/mod.json'), '\uFEFF' + JSON.stringify(manifest()));
  const withBom = (await request('/api/mod?folder=example')).json;
  assert.equal(withBom.manifest.name, 'Example', 'Windows UTF-8 BOMs are accepted like the owning archive decoder.');
  await writeFile(resolve(library, 'example/mod.json'), '{ unfinished');
  const opened = (await request('/api/mod?folder=example')).json;
  assert.equal(opened.manifest, null); assert.equal(opened.manifestText, '{ unfinished');
  assert.equal(opened.validation.ok, false);
  const draft = { name: 'Work in progress', assets: { cells: [] }, customField: 'keep me' };
  const saved = await request('/api/mod', { method: 'POST', token, body: { folder: 'example', manifest: draft, expectedRevision: opened.revision } });
  assert.equal(saved.response.status, 200); assert.equal(saved.json.validation.ok, false);
  assert.equal(saved.json.manifest.customField, 'keep me');
  const exported = await request('/api/export', { method: 'POST', token, body: { folder: 'example', manifest: draft, expectedRevision: saved.json.revision } });
  assert.equal(exported.response.status, 422);
  assert.match(exported.json.error, /cell designs/);
}));

test('export validates an unsaved draft without saving, includes only referenced assets, and enforces the graphics budget', () => fixture(async ({ request, token, library }) => {
  const body = { manifest: manifest({ id: 'unsaved-copy', name: 'Unsaved copy' }),
    files: [{ path: 'body.png', data: png().toString('base64') }, { path: 'unused.png', data: png(12, 12).toString('base64') },
      { path: 'README.md', data: Buffer.from('New notes.').toString('base64') },
      { path: 'LICENSE', data: Buffer.from('Keep this license.').toString('base64') },
      { path: 'CREDITS', data: Buffer.from('Original artist.').toString('base64') }] };
  const exported = await request('/api/export', { method: 'POST', token, body });
  assert.equal(exported.response.status, 200, exported.json?.error);
  assert.match(exported.response.headers.get('content-disposition'), /unsaved-copy\.hymod/);
  const archive = parseModArchive(exported.binary);
  assert.equal(archive.manifest.id, 'unsaved-copy'); assert.equal(archive.files.has('unused.png'), false);
  assert.equal(new TextDecoder().decode(archive.files.get('README.md')), 'New notes.');
  assert.equal(new TextDecoder().decode(archive.files.get('LICENSE')), 'Keep this license.');
  assert.equal(new TextDecoder().decode(archive.files.get('CREDITS')), 'Original artist.');
  const raw = JSON.parse(new TextDecoder().decode(archive.files.get('mod.json')));
  assert.deepEqual(raw.customAuthorNote, { retained: true });
  assert.equal(Number(exported.response.headers.get('x-hayya-prepared-bytes')), 192 * 192 * 4);
  await assert.rejects(stat(resolve(library, 'unsaved-copy')), { code: 'ENOENT' });
  const opened = (await request('/api/mod?folder=example')).json;
  const diskExport = await request('/api/export', { method: 'POST', token, body: { folder: 'example', manifest: opened.manifest, expectedRevision: opened.revision } });
  assert.equal(diskExport.response.status, 200, diskExport.json?.error);
  assert.equal(new TextDecoder().decode(parseModArchive(diskExport.binary).files.get('LICENSE')), 'Original license.');
  const tooLarge = structuredClone(body);
  tooLarge.manifest.assets.terrain = { filler: { image: 'terrain.png', columns: 16, rows: 16 } };
  tooLarge.files.push({ path: 'terrain.png', data: png(4096, 2048).toString('base64') });
  const rejected = await request('/api/export', { method: 'POST', token, body: tooLarge });
  assert.equal(rejected.response.status, 422); assert.match(rejected.json.error, /24 MiB/);
}));

test('new mod creation rejects collisions and removal is a recoverable move', () => fixture(async ({ request, token, library }) => {
  const payload = { folder: 'new-mod', manifest: manifest({ id: 'new-mod' }), files: [{ path: 'body.png', data: png().toString('base64') }] };
  const created = await request('/api/mod', { method: 'POST', token, body: payload });
  assert.equal(created.response.status, 200, created.json?.error);
  assert.equal((await request('/api/mod', { method: 'POST', token, body: payload })).response.status, 409);
  const wrongRevision = await request('/api/mod?folder=new-mod&revision=wrong', { method: 'DELETE', token });
  assert.equal(wrongRevision.response.status, 409);
  const removed = await request('/api/mod?folder=new-mod&revision=' + created.json.revision, { method: 'DELETE', token });
  assert.equal(removed.response.status, 200); assert.equal(removed.json.removed, true);
  assert.equal(dirname(await realpath(removed.json.trashPath)), await realpath(resolve(library, '.hayya-editor-trash')));
  assert.equal((JSON.parse(await readFile(resolve(removed.json.trashPath, 'mod.json'), 'utf8'))).id, 'new-mod');
  assert.equal(removed.json.mods.some(mod => mod.folder === 'new-mod'), false);
}));

test('changing the library accepts a real folder, refreshes the list and invalidates earlier write tokens', () => fixture(async ({ request, token, base }) => {
  const other = resolve(base, 'other-mods');
  await mkdir(other);
  const changed = await request('/api/root', { method: 'POST', token, body: { path: other } });
  assert.equal(changed.response.status, 200); assert.equal(changed.json.root, await realpath(other));
  assert.deepEqual(changed.json.mods, []); assert.notEqual(changed.json.token, token);
  const rejected = await request('/api/mod', { method: 'POST', token, body: { folder: 'new-mod', manifest: manifest() } });
  assert.equal(rejected.response.status, 403);
  const bad = await request('/api/root', { method: 'POST', token: changed.json.token, body: { path: resolve(other, 'missing') } });
  assert.equal(bad.response.status, 400);
  assert.equal((await request('/api/session')).json.root, await realpath(other));
}));

test('linked resources and linked editor backup roots cannot escape the selected library', async context => fixture(async ({ request, token, base, library }) => {
  const outside = resolve(base, 'outside'); await mkdir(outside);
  await writeFile(resolve(outside, 'private.png'), png(9, 9));
  try {
    await symlink(outside, resolve(library, 'example/linked'), process.platform === 'win32' ? 'junction' : 'dir');
    await symlink(outside, resolve(library, '.hayya-editor-backups'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) { context.skip('This host cannot create test links.'); return; }
    throw error;
  }
  assert.equal((await request('/api/resource?folder=example&path=linked/private.png')).response.status, 403);
  const opened = (await request('/api/mod?folder=example')).json;
  const saved = await request('/api/mod', { method: 'POST', token, body: { folder: 'example', manifest: opened.manifest,
    expectedRevision: opened.revision, files: [{ path: 'body.png', data: png(30, 30).toString('base64') }] } });
  assert.equal(saved.response.status, 403);
  assert.deepEqual(await readFile(resolve(library, 'example/body.png')), png());
  assert.deepEqual(await readFile(resolve(outside, 'private.png')), png(9, 9));
}));
