#!/usr/bin/env node
/** Standalone, loopback-only graphical-mod workspace. No mod code is executed. */
import { createServer } from 'node:http';
import { readFile, writeFile, readdir, mkdir, lstat, realpath, stat, rename, copyFile, rm, mkdtemp, open } from 'node:fs/promises';
import { resolve, relative, dirname, basename, extname, sep, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { normalizeModManifest, parseModArchive, prepareModArchive, MOD_LIMITS } from '../web/mods.js';
import { zipSync } from '../web/vendor/fflate-0.8.2.js';
import { NOTE_FILES } from '../editor/model.js';
import { packModFolder } from './pack-mod.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const defaultModsFolder = resolve(projectRoot, 'mods');
const maxRequestBytes = Math.ceil(MOD_LIMITS.uncompressedBytes * 4 / 3) + 1024 * 1024;
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
  '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };
const uploadTypes = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.md', '.txt', '.json']);
const imageTypes = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg']);
const knownNotes = new Set(NOTE_FILES.map(path => path.toLowerCase()));
const authorNote = path => !path.includes('/') && /^(?:README|LICEN[CS]E|NOTICE|CREDITS|COPYING)(?:\.[^/]+)?$/i.test(path) &&
  !imageTypes.has(extname(path).toLowerCase());
const allowedResource = path => uploadTypes.has(extname(path).toLowerCase()) || authorNote(path);
const reserved = value => /^\.hayya-editor(?:-|$)/i.test(value) || ['.git', '.hg', '.svn', 'node_modules'].includes(value.toLowerCase());
const hash = value => createHash('sha256').update(value).digest('hex');
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const encode = value => JSON.stringify(value, null, 2) + '\n';
const parseManifest = value => JSON.parse(String(value).replace(/^\uFEFF/, ''));
const validToken = (provided, token) => typeof provided === 'string' && provided.length === token.length &&
  /^[a-f0-9]+$/i.test(provided) && timingSafeEqual(Buffer.from(provided), Buffer.from(token));
function failure(status, message) { const error = new Error(message); error.status = status; return error; }
function inside(root, path) { const tail = relative(root, path); return tail === '' || !(isAbsolute(tail) || tail === '..' || tail.startsWith('..' + sep) || resolve(root, tail) !== path); }
function folderName(value) {
  if (typeof value !== 'string' || !value || value.length > 100 || value !== value.trim() ||
      value.startsWith('.') || /[\\/\x00-\x1f:?#<>|"*]/.test(value) || reserved(value) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value) || /[. ]$/.test(value))
    throw failure(400, 'Choose one folder name without path separators or reserved characters.');
  return value;
}
function resourcePath(value) {
  if (typeof value !== 'string' || !value || value.length > 240 || /^[\\/]/.test(value) ||
      /[\\:\x00-\x1f?#<>|"*]/.test(value)) throw failure(400, 'Resource paths must stay inside the selected mod folder.');
  const parts = value.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || reserved(part) || /[. ]$/.test(part) ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))
    throw failure(400, 'Resource paths must stay inside the selected mod folder.');
  return parts.join('/');
}
async function exists(path) { try { await lstat(path); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } }
async function checkedPath(root, resource, { missing = false, directory = false } = {}) {
  const parts = resourcePath(resource).split('/'), target = resolve(root, ...parts);
  if (!inside(root, target) || target === root) throw failure(403, 'That path is outside the selected mod folder.');
  let current = root;
  for (let index = 0; index < parts.length; index++) {
    current = resolve(current, parts[index]);
    let info;
    try { info = await lstat(current); }
    catch (error) {
      if (missing && error.code === 'ENOENT') return target;
      if (error.code === 'ENOENT') throw failure(404, 'File not found: ' + resource);
      throw error;
    }
    if (info.isSymbolicLink()) throw failure(403, 'Linked files or folders cannot be edited.');
    if (index + 1 < parts.length && !info.isDirectory()) throw failure(400, 'A resource path crosses a file.');
    if (index + 1 === parts.length && (directory ? !info.isDirectory() : !info.isFile()))
      throw failure(400, directory ? 'The selected path is not a folder.' : 'The selected resource is not a file.');
  }
  return target;
}
function referencedImages(normalized) {
  const paths = new Set();
  for (const value of Object.values(normalized.assets.terrain))
    if (value) paths.add(typeof value === 'string' ? value : value.image);
  for (const cell of normalized.assets.cells) for (const key of ['image', 'mask', 'tail']) if (cell[key]) paths.add(cell[key]);
  for (const key of ['birth', 'death']) if (normalized.assets[key]) paths.add(normalized.assets[key].image);
  return paths;
}
function manifestValidation(manifest) {
  try { normalizeModManifest(manifest); return { ok: true, error: null, stage: 'manifest' }; }
  catch (error) { return { ok: false, error: error.message, stage: 'manifest' }; }
}
async function enumerateFiles(root) {
  const files = [];
  const visit = async (folder, prefix = '') => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (reserved(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      const path = prefix + entry.name, absolute = resolve(folder, entry.name);
      if (entry.isDirectory()) await visit(absolute, path + '/');
      else if (entry.isFile()) {
        const info = await stat(absolute);
        files.push({ path, bytes: info.size, mime: mime[extname(path).toLowerCase()] || 'application/octet-stream', modifiedAt: info.mtime.toISOString() });
        if (files.length > 10000) throw failure(413, 'This folder contains too many files to edit as one mod.');
      }
    }
  };
  await visit(root);
  files.sort((a, b) => a.path.localeCompare(b.path, 'en'));
  return files;
}
function payloadFiles(input) {
  const entries = Array.isArray(input) ? input : plain(input) ? Object.entries(input).map(([path, data]) => ({ path, data })) : [];
  if (entries.length > 256) throw failure(413, 'Add no more than 256 resources in one save.');
  const files = new Map(), seen = new Set(); let total = 0;
  for (const entry of entries) {
    if (!plain(entry)) throw failure(400, 'Each resource needs a path and base64 data.');
    const path = resourcePath(entry.path), lower = path.toLowerCase();
    if (lower === 'mod.json' || !allowedResource(path))
      throw failure(400, 'Resources must be images, JSON or text documents. Edit mod.json through the manifest.');
    if (seen.has(lower)) throw failure(400, 'The resource list contains duplicate file names.');
    seen.add(lower);
    let encoded = entry.data ?? entry.base64;
    if (typeof encoded !== 'string') throw failure(400, 'Resource data must be base64 text.');
    if (/^data:[^,]*;base64,/i.test(encoded)) encoded = encoded.slice(encoded.indexOf(',') + 1);
    if (!/^(?:[a-z0-9+/]{4})*(?:[a-z0-9+/]{2}==|[a-z0-9+/]{3}=)?$/i.test(encoded))
      throw failure(400, 'A resource contains invalid base64 data.');
    const bytes = Buffer.from(encoded, 'base64');
    if (!bytes.length || bytes.length > MOD_LIMITS.entryBytes) throw failure(413, 'Each resource must be nonempty and at most 16 MiB.');
    total += bytes.length;
    if (total > MOD_LIMITS.uncompressedBytes) throw failure(413, 'Uploaded resources exceed the 64 MiB working limit.');
    files.set(path, bytes);
  }
  return files;
}
function readCandidate(payload, requireFolder = true) {
  if (!plain(payload) || !plain(payload.manifest)) throw failure(400, 'Provide a JSON object for the mod manifest.');
  const manifestText = encode(payload.manifest);
  if (Buffer.byteLength(manifestText) > MOD_LIMITS.manifestBytes) throw failure(413, 'The manifest must fit within 64 KiB.');
  const files = payloadFiles(payload.files);
  const remove = Array.isArray(payload.remove) ? [...new Set(payload.remove.map(resourcePath))] : [];
  if (remove.some(path => path.toLowerCase() === 'mod.json')) throw failure(400, 'Use Remove mod to remove the entire mod.');
  const changed = new Set([...files.keys()].map(path => path.toLowerCase()));
  if (remove.some(path => changed.has(path.toLowerCase()))) throw failure(400, 'A resource cannot be uploaded and removed in the same save.');
  return { folder: payload.folder == null && !requireFolder ? null : folderName(payload.folder), manifest: payload.manifest, manifestText, files, remove,
    expectedRevision: payload.expectedRevision ?? null };
}
async function managedDirectory(root, parts) {
  let current = root;
  for (const part of parts) {
    if (typeof part !== 'string' || !part || part === '.' || part === '..' || /[\\/:\x00-\x1f]/.test(part)) throw failure(403, 'Invalid editor backup location.');
    current = resolve(current, part);
    if (!inside(root, current) || current === root) throw failure(403, 'Invalid editor backup location.');
    if (!await exists(current)) await mkdir(current);
    const info = await lstat(current);
    if (info.isSymbolicLink() || !info.isDirectory()) throw failure(403, 'Editor backup and trash folders cannot be linked.');
  }
  return current;
}
function checkCaseCollisions(candidate, files) {
  const current = new Map(files.map(file => [file.path.toLowerCase(), file.path]));
  for (const path of [...candidate.files.keys(), ...candidate.remove]) {
    const actual = current.get(path.toLowerCase());
    if (actual && actual !== path) throw failure(409, 'Use the existing letter case for this resource: ' + actual);
  }
}
async function verifyPreparedBudget(bytes) {
  const parsed = parseModArchive(bytes), metadata = new Map();
  for (const [path, info] of parsed.imageMetadata) metadata.set(hash(parsed.files.get(path)), info);
  const prepared = await prepareModArchive(bytes, {
    decodeImage: async source => {
      const info = metadata.get(hash(source));
      if (!info) throw new Error('Image metadata could not be matched to a resource.');
      return { width: info.width, height: info.height, close() {} };
    },
    createCanvas: (width, height) => ({ width, height, getContext: () => ({ drawImage() {}, fillRect() {} }) }),
  });
  try { return prepared.pixelBytes; } finally { prepared.dispose(); }
}
async function cleanStaging(folder) {
  const absolute = resolve(folder), temp = resolve(tmpdir());
  if (dirname(absolute) !== temp || !basename(absolute).startsWith('hayya-mod-editor-')) throw new Error('Unexpected editor staging path.');
  try { await rm(absolute, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); }
  catch (error) { console.warn('Editor temporary folder could not be cleaned yet: ' + absolute + ' (' + error.code + ')'); }
}

/** Exported for real HTTP integration tests; importing never starts a server. */
export async function createModEditorServer({ modsFolder = defaultModsFolder, editorRoot = resolve(projectRoot, 'editor'),
  webRoot = resolve(projectRoot, 'web'), requestLimit = maxRequestBytes } = {}) {
  const initialRoot = await realpath(resolve(modsFolder));
  if (!(await stat(initialRoot)).isDirectory()) throw failure(400, 'The mods location must be an existing folder.');
  let root = initialRoot, token = randomBytes(24).toString('hex'), mutation = Promise.resolve();
  const json = (response, status, value) => {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(encode(value));
  };
  const modFolder = async (name, missing = false) => {
    const selected = folderName(name);
    const target = resolve(root, selected);
    if (!inside(root, target) || target === root) throw failure(403, 'That folder is outside the selected library.');
    const caseMatch = (await readdir(root)).find(entry => entry.toLowerCase() === selected.toLowerCase());
    if (caseMatch && caseMatch !== selected) throw failure(409, 'Use the existing letter case for this folder: ' + caseMatch);
    try {
      const info = await lstat(target);
      if (info.isSymbolicLink() || !info.isDirectory()) throw failure(403, 'Linked paths cannot be opened as mods.');
      const actual = await realpath(target);
      if (!inside(root, actual)) throw failure(403, 'That mod leaves the selected library.');
      return target;
    } catch (error) { if (missing && error.code === 'ENOENT') return target; if (error.code === 'ENOENT') throw failure(404, 'The selected mod folder was not found.'); throw error; }
  };
  const listMods = async () => {
    const mods = [];
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.') || reserved(entry.name)) continue;
      try {
        folderName(entry.name);
        const folder = await modFolder(entry.name);
        if (!await exists(resolve(folder, 'mod.json'))) continue;
        const path = await checkedPath(folder, 'mod.json');
        if ((await stat(path)).size > MOD_LIMITS.manifestBytes) throw failure(413, 'mod.json exceeds the 64 KiB manifest limit.');
        const bytes = await readFile(path);
        let source = null, error = null;
        try { source = parseManifest(bytes); } catch { error = 'mod.json is not valid JSON.'; }
        const validation = source ? manifestValidation(source) : { ok: false, error };
        let preview = null;
        for (const candidate of [source?.preview, 'preview.png']) if (typeof candidate === 'string' && imageTypes.has(extname(candidate).toLowerCase())) {
          try { await checkedPath(folder, candidate); preview = candidate; break; } catch { /* A missing thumbnail never blocks opening a mod. */ }
        }
        mods.push({ folder: entry.name, path: folder, name: typeof source?.name === 'string' ? source.name : entry.name,
          id: typeof source?.id === 'string' ? source.id : entry.name, version: typeof source?.version === 'string' ? source.version : '',
          description: typeof source?.description === 'string' ? source.description : '', preview, error: validation.error ?? null });
      } catch (error) { mods.push({ folder: entry.name, name: entry.name, error: error.message, preview: null }); }
    }
    mods.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    return mods;
  };
  const session = async () => ({ token, root, defaultRoot: initialRoot, mods: await listMods() });
  const readMod = async name => {
    const folder = await modFolder(name), path = await checkedPath(folder, 'mod.json');
    if ((await stat(path)).size > MOD_LIMITS.manifestBytes) throw failure(413, 'mod.json exceeds the 64 KiB manifest limit.');
    const manifestText = await readFile(path, 'utf8');
    let manifest = null, validation;
    try {
      manifest = parseManifest(manifestText); validation = manifestValidation(manifest);
      if (!plain(manifest)) manifest = null;
    }
    catch { validation = { ok: false, error: 'mod.json is not valid JSON.', stage: 'manifest' }; }
    const files = await enumerateFiles(folder), refs = new Set();
    try { for (const file of referencedImages(normalizeModManifest(manifest))) refs.add(file); } catch { /* A draft can be repaired in the editor. */ }
    const revision = hash(manifestText + '\n' + JSON.stringify(files.map(file => [file.path, file.bytes, file.modifiedAt])));
    return { folder: name, path: folder, manifest, manifestText, files: files.map(file => ({ ...file, referenced: refs.has(file.path) })),
      revision, validation };
  };
  const currentFor = async candidate => {
    const folder = await modFolder(candidate.folder, true), present = await exists(folder);
    if (!present) {
      if (candidate.expectedRevision) throw failure(409, 'This mod was removed or the library changed. Reload before saving.');
      return { folder, present: false, current: null };
    }
    if (!await exists(resolve(folder, 'mod.json'))) throw failure(409, 'That folder already exists. Choose another folder name.');
    const current = await readMod(candidate.folder);
    if (!candidate.expectedRevision || candidate.expectedRevision !== current.revision)
      throw failure(409, 'The mod changed on disk. Reload it before overwriting those changes.');
    return { folder, present, current };
  };
  const buildCandidate = async (candidate, existing = null) => {
    const normalized = normalizeModManifest(candidate.manifest), refs = referencedImages(normalized);
    const notes = new Set([...candidate.files.keys()].filter(path => knownNotes.has(path.toLowerCase())));
    if (existing) for (const path of await readdir(existing)) if (knownNotes.has(path.toLowerCase())) notes.add(path);
    const staging = await mkdtemp(resolve(tmpdir(), 'hayya-mod-editor-'));
    try {
      await writeFile(resolve(staging, 'mod.json'), candidate.manifestText);
      const stagedNotes = [];
      for (const path of new Set([...refs, ...notes])) {
        resourcePath(path);
        if (candidate.remove.includes(path)) {
          if (refs.has(path)) throw failure(422, 'The manifest still references the removed resource: ' + path);
          continue;
        }
        const upload = candidate.files.get(path);
        const destination = resolve(staging, path);
        if (!inside(staging, destination) || destination === staging) throw failure(403, 'Invalid resource path.');
        await mkdir(dirname(destination), { recursive: true });
        if (upload) {
          if (!refs.has(path) && upload.length > 65536) continue;
          await writeFile(destination, upload);
        }
        else if (existing) {
          try {
            const source = await checkedPath(existing, path), info = await stat(source);
            if (info.size > MOD_LIMITS.entryBytes) throw failure(413, 'Resource exceeds the 16 MiB file limit: ' + path);
            if (!refs.has(path) && info.size > 65536) continue;
            await copyFile(source, destination);
          }
          catch (error) {
            if (!refs.has(path) && error.status === 404) continue;
            throw failure(422, 'Resource missing or unavailable: ' + path);
          }
        } else if (refs.has(path)) throw failure(422, 'Add the resource before exporting: ' + path);
        if (notes.has(path) && await exists(destination)) stagedNotes.push(path);
      }
      const packed = await packModFolder(staging, { out: resolve(staging, 'export.hymod') });
      if (stagedNotes.length) {
        const files = Object.fromEntries(parseModArchive(packed.bytes).files);
        for (const path of stagedNotes) files[path] = new Uint8Array(await readFile(resolve(staging, path)));
        const ordered = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b, 'en')));
        packed.bytes = zipSync(ordered, { level: 9, mtime: new Date(2000, 0, 1, 0, 0, 0) });
        const checked = parseModArchive(packed.bytes);
        packed.sha256 = hash(packed.bytes); packed.entries = checked.files.size;
      }
      const pixelBytes = await verifyPreparedBudget(packed.bytes);
      return { ...packed, pixelBytes };
    } finally { await cleanStaging(staging); }
  };
  const saveCandidate = async candidate => {
    const { folder, present, current } = await currentFor(candidate);
    if (current) checkCaseCollisions(candidate, current.files);
    let validation;
    try {
      const result = await buildCandidate(candidate, present ? folder : null);
      validation = { ok: true, error: null, stage: 'metadata', archiveBytes: result.bytes.length,
        pixelBytes: result.pixelBytes, resources: Object.keys(result.resources).length,
        note: 'Manifest, image headers and graphics allocation checked. Live preview also decodes the images.' };
    } catch (error) { validation = { ok: false, error: error.message, stage: 'export' }; }
    if (present && (await readMod(candidate.folder)).revision !== current.revision)
      throw failure(409, 'The mod changed on disk during validation. Reload before saving.');
    const updates = new Map(candidate.files); updates.set('mod.json', Buffer.from(candidate.manifestText));
    const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomBytes(4).toString('hex');
    const backupRoot = await managedDirectory(root, ['.hayya-editor-backups', candidate.folder, stamp]);
    if (!present) await mkdir(folder);
    const backedUp = [], created = [];
    try {
      for (const path of new Set([...updates.keys(), ...candidate.remove])) {
        const target = await checkedPath(folder, path, { missing: true });
        if (await exists(target)) {
          const backup = await checkedPath(backupRoot, path, { missing: true });
          if (!inside(root, backup) || !inside(backupRoot, backup)) throw failure(403, 'Invalid backup path.');
          await mkdir(dirname(backup), { recursive: true });
          await rename(target, backup); backedUp.push({ target, backup });
        }
      }
      for (const [path, bytes] of updates) {
        const target = await checkedPath(folder, path, { missing: true });
        await mkdir(dirname(target), { recursive: true });
        await checkedPath(folder, path, { missing: true });
        const handle = await open(target, 'wx'); created.push(target);
        try { await handle.writeFile(bytes); } finally { await handle.close(); }
      }
    } catch (error) {
      for (const path of created.reverse()) { if (inside(folder, path)) await rm(path, { force: true }); }
      for (const { target, backup } of backedUp.reverse()) { await mkdir(dirname(target), { recursive: true }); await rename(backup, target); }
      throw error;
    }
    return { ...await readMod(candidate.folder), validation, saved: true,
      backupPath: backedUp.length ? backupRoot : null, message: validation.ok ? 'Mod saved.' : 'Draft saved. Fix the highlighted issue before exporting.' };
  };
  const readBody = async request => {
    const type = request.headers['content-type'] || '';
    if (!type.startsWith('application/json')) throw failure(415, 'Send editor changes as JSON.');
    const declared = Number(request.headers['content-length'] || 0);
    if (declared > requestLimit) throw failure(413, 'This editor request is too large.');
    const chunks = []; let size = 0;
    for await (const chunk of request) { size += chunk.length; if (size > requestLimit) throw failure(413, 'This editor request is too large.'); chunks.push(chunk); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw failure(400, 'The request is not valid JSON.'); }
  };
  const serve = async (response, path, { resource = false } = {}) => {
    const bytes = await readFile(path);
    response.writeHead(200, { 'Content-Type': resource && authorNote(basename(path)) ? 'text/plain; charset=utf-8' : mime[extname(path).toLowerCase()] || 'application/octet-stream',
      ...(resource ? { 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'" } : {}) });
    response.end(bytes);
  };
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    try {
      const address = server.address(), port = typeof address === 'object' ? address?.port : null;
      const permitted = new Set(['127.0.0.1:' + port, 'localhost:' + port]);
      if (!permitted.has(request.headers.host)) throw failure(403, 'Open the editor through its local address.');
      const origin = request.headers.origin;
      if (origin && ![...permitted].some(host => origin === 'http://' + host)) throw failure(403, 'Editor requests must come from its own local page.');
      const url = new URL(request.url, 'http://' + request.headers.host), method = request.method || 'GET';
      if (!['GET', 'HEAD', 'POST', 'DELETE'].includes(method)) throw failure(405, 'That editor operation is not supported.');
      if (['POST', 'DELETE'].includes(method)) {
        const provided = request.headers['x-hayya-editor-token'];
        if (!validToken(provided, token))
          throw failure(403, 'Reload the editor page before making changes.');
      }
      if (method === 'GET' && url.pathname === '/api/session') return json(response, 200, await session());
      if (method === 'GET' && url.pathname === '/api/mod') return json(response, 200, await readMod(url.searchParams.get('folder')));
      if (method === 'GET' && url.pathname === '/api/resource') {
        const folder = await modFolder(url.searchParams.get('folder')), path = resourcePath(url.searchParams.get('path'));
        if (!allowedResource(path)) throw failure(403, 'This file is not a mod resource or document.');
        const selected = await checkedPath(folder, path);
        if ((await stat(selected)).size > MOD_LIMITS.entryBytes) throw failure(413, 'This resource exceeds the 16 MiB file limit.');
        return await serve(response, selected, { resource: true });
      }
      if (method === 'POST' || method === 'DELETE') {
        const body = method === 'POST' ? await readBody(request) : null;
        const task = async () => {
          const provided = request.headers['x-hayya-editor-token'];
          if (!validToken(provided, token))
            throw failure(403, 'The library changed while this request was waiting. Reload before making changes.');
          if (method === 'POST' && url.pathname === '/api/root') {
            if (!plain(body) || typeof body.path !== 'string' || !body.path.trim()) throw failure(400, 'Enter an existing folder path.');
            let selected;
            try { selected = await realpath(resolve(body.path.trim())); }
            catch { throw failure(400, 'That folder could not be opened. Check its path and permissions.'); }
            if (!(await stat(selected)).isDirectory()) throw failure(400, 'Choose a folder rather than a file.');
            root = selected; token = randomBytes(24).toString('hex');
            return json(response, 200, await session());
          }
          if (method === 'POST' && url.pathname === '/api/mod') return json(response, 200, await saveCandidate(readCandidate(body)));
          if (method === 'POST' && ['/api/export', '/api/validate'].includes(url.pathname)) {
            const candidate = readCandidate(body, false);
            let existing = null;
            if (candidate.folder) {
              const selected = await currentFor(candidate);
              if (selected.current) checkCaseCollisions(candidate, selected.current.files);
              existing = selected.present ? selected.folder : null;
            }
            const result = await buildCandidate(candidate, existing);
            if (url.pathname === '/api/validate') return json(response, 200, { ok: true, archiveBytes: result.bytes.length,
              pixelBytes: result.pixelBytes, resourceCount: Object.keys(result.resources).length, sha256: result.sha256,
              note: 'Manifest, image headers and graphics allocation checked. Live preview performs actual image decoding.' });
            response.writeHead(200, { 'Content-Type': 'application/octet-stream',
              'Content-Disposition': 'attachment; filename="' + result.manifest.id + '.hymod"',
              'X-Hayya-Sha256': result.sha256, 'X-Hayya-Prepared-Bytes': String(result.pixelBytes) });
            return response.end(result.bytes);
          }
          if (method === 'DELETE' && url.pathname === '/api/mod') {
            const name = folderName(url.searchParams.get('folder')), current = await readMod(name);
            if (url.searchParams.get('revision') !== current.revision) throw failure(409, 'The mod changed on disk. Reload before removing it.');
            const folder = await modFolder(name), trash = await managedDirectory(root, ['.hayya-editor-trash']);
            const target = resolve(trash, new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomBytes(4).toString('hex') + '-' + name);
            if (!inside(root, folder) || !inside(trash, target)) throw failure(403, 'Invalid trash location.');
            await rename(folder, target);
            return json(response, 200, { removed: true, trashPath: target, message: 'Mod moved to the editor trash.', ...await session() });
          }
          throw failure(404, 'Editor operation not found.');
        };
        const operation = mutation.then(task, task); mutation = operation.catch(() => {}); return await operation;
      }
      if (method !== 'GET' && method !== 'HEAD') throw failure(405, 'That editor operation is not supported.');
      if (url.pathname === '/') return await serve(response, resolve(editorRoot, 'index.html'));
      const prefix = url.pathname.startsWith('/editor/') ? '/editor/' : url.pathname.startsWith('/web/') ? '/web/' : null;
      if (!prefix) throw failure(404, 'Editor page not found.');
      const base = resolve(prefix === '/editor/' ? editorRoot : webRoot), tail = decodeURIComponent(url.pathname.slice(prefix.length));
      return await serve(response, await checkedPath(base, tail));
    } catch (error) {
      if (response.headersSent) { response.destroy(); return; }
      const status = error.status || (error.code === 'ENOENT' ? 404 : error.code === 'EACCES' || error.code === 'EPERM' ? 403 : 422);
      json(response, status, { error: error.message || 'The editor could not complete that operation.' });
    }
  });
  return {
    server,
    async listen(port = 5174) {
      await new Promise((done, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => { server.removeListener('error', reject); done(); }); });
      return 'http://127.0.0.1:' + server.address().port + '/';
    },
    async close() { server.closeIdleConnections?.(); await new Promise(done => server.close(done)); },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
  const args = process.argv.slice(2), value = (name, fallback) => args.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3) ?? fallback;
  const port = Number(value('port', 5174));
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Choose a port from 1024 to 65535.');
  const editor = await createModEditorServer({ modsFolder: value('mods', defaultModsFolder) });
  const url = await editor.listen(port);
  console.log('Hayya Mod Editor: ' + url + '\nMods folder: ' + value('mods', defaultModsFolder) +
    '\nEditor files remain outside native app packages. Ctrl+C to stop.');
  if (args.includes('--open')) {
    const command = process.platform === 'win32' ? 'rundll32.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const openArgs = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
    const child = spawn(command, openArgs, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => console.log('Open the editor address above in your browser.')); child.unref();
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { editor.close().finally(() => process.exit(0)); });
  } catch (error) {
    const message = error.code === 'EADDRINUSE' ? 'That port is already in use. Choose another with -Port, for example -Port 5175.'
      : error.code === 'ENOENT' ? 'The mods folder could not be opened. Choose an existing folder with -ModsFolder.'
        : error.message;
    console.error('Hayya Mod Editor: ' + message); process.exitCode = 1;
  }
}
