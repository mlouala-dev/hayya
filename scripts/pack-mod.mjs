#!/usr/bin/env node
/** Deterministic .hymod packer; no application state or network access. */
import { readFile, writeFile, mkdir, realpath, stat } from 'node:fs/promises';
import { resolve, dirname, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { zipSync, strToU8 } from '../web/vendor/fflate-0.8.2.js';
import { normalizeModManifest, parseModArchive, MOD_LIMITS } from '../web/mods.js';

export async function packModFolder(folder, { out = null } = {}) {
  const root = await realpath(resolve(folder));
  const source = JSON.parse(await readFile(resolve(root, 'mod.json'), 'utf8'));
  const manifest = normalizeModManifest(source);
  const paths = new Set(Object.values(manifest.assets.terrain).filter(Boolean).map(value => typeof value === 'string' ? value : value.image));
  for (const cell of manifest.assets.cells) for (const key of ['image', 'mask', 'tail']) if (cell[key]) paths.add(cell[key]);
  for (const key of ['birth', 'death']) if (manifest.assets[key]) paths.add(manifest.assets[key].image);
  const files = { 'mod.json': strToU8(JSON.stringify(source, null, 2) + '\n') };
  for (const path of [...paths].sort()) {
    const absolute = await realpath(resolve(root, path));
    if (!absolute.startsWith(root + sep)) throw new Error(`Resource leaves the mod folder: ${path}`);
    const info = await stat(absolute);
    if (!info.isFile() || info.size > MOD_LIMITS.entryBytes) throw new Error(`Invalid or oversized mod resource: ${path}`);
    files[path] = new Uint8Array(await readFile(absolute));
  }
  try {
    const readme = await readFile(resolve(root, 'README.md'));
    if (readme.length <= 65536) files['README.md'] = new Uint8Array(readme);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const ordered = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b, 'en')));
  // Construct local calendar fields, so DOS timestamps do not depend on host TZ.
  const bytes = zipSync(ordered, { level: 9, mtime: new Date(2000, 0, 1, 0, 0, 0) });
  const validated = parseModArchive(bytes);
  const path = out ? resolve(out) : resolve(root, '..', `${manifest.id}.hymod`);
  if (extname(path).toLowerCase() !== '.hymod') throw new Error('Output files must use the .hymod extension.');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
  return { path, bytes, manifest: validated.manifest,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    resources: Object.fromEntries([...validated.imageMetadata].map(([name, info]) => [name, { width: info.width, height: info.height, mime: info.mime }])),
    entries: validated.files.size };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), folder = args.find(arg => !arg.startsWith('--'));
  if (!folder) throw new Error('Usage: node scripts/pack-mod.mjs <mod-folder> [--out=path/file.hymod]');
  const result = await packModFolder(folder, { out: args.find(arg => arg.startsWith('--out='))?.slice(6) });
  console.log(JSON.stringify({ path: result.path, bytes: result.bytes.length, sha256: result.sha256,
    name: result.manifest.name, entries: result.entries, resources: result.resources }, null, 2));
}
