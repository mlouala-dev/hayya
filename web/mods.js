import { Inflate } from './vendor/fflate-0.8.2.js';
import { DEFAULT_SETTINGS, SETTING_GROUPS, normalizeSavedSettings, normalizeSettings } from './settings.js';

export const MOD_FORMAT_VERSION = 3;
export const MOD_LIMITS = Object.freeze({
  archiveBytes: 32 * 1024 * 1024, uncompressedBytes: 64 * 1024 * 1024,
  entryBytes: 16 * 1024 * 1024, entries: 128, manifestBytes: 65536,
  sourceSide: 4096, sourcePixels: 8 * 1024 * 1024, preparedPixelBytes: 24 * 1024 * 1024,
  bodySide: 192, tailSide: 256, tileSide: 512, animationSide: 128, animationFrames: 16,
});
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const fail = message => { throw new Error(`Hayya mod: ${message}`); };
const utf8 = new TextDecoder('utf-8', { fatal: true });
const imageTypes = Object.freeze({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' });
const fieldByKey = new Map(SETTING_GROUPS.flatMap(group => group.fields).map(field => [field.key, field]));
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let value = n;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ value >>> 1 : value >>> 1;
  crcTable[n] = value >>> 0;
}
function crc32(bytes) {
  let crc = -1;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 255] ^ crc >>> 8;
  return (crc ^ -1) >>> 0;
}
function bytesOf(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return fail('the archive must be binary data.');
}
function archivePath(input, directory = false) {
  if (typeof input !== 'string' || !input || input.length > 240 || /[\x00-\x1f\\:?#]/.test(input) || input.startsWith('/')) fail('invalid archive resource path.');
  const path = input.startsWith('./') ? input.slice(2) : input;
  const pieces = (directory && path.endsWith('/') ? path.slice(0, -1) : path).split('/');
  if (pieces.some(piece => !piece || piece === '.' || piece === '..')) fail('resource paths must stay inside the archive.');
  return directory && path.endsWith('/') ? path.slice(0, -1) : path;
}
function imagePath(value) {
  const path = archivePath(value);
  const extension = path.split('.').at(-1).toLowerCase();
  if (!own(imageTypes, extension)) fail(`unsupported image type in ${path}. Use PNG, JPEG, WebP, GIF or BMP.`);
  return path;
}
function optionalImage(value) { return value == null || value === '' ? null : imagePath(value); }
function numberOption(value, fallback, min, max) {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : fallback;
}
function booleanOption(value, fallback = true) { return typeof value === 'boolean' ? value : fallback; }
function sheetGrid(columns, rows, label) {
  if (![columns, rows].every(value => Number.isInteger(value) && value >= 1 && value <= 16)) fail(`${label} columns and rows must be integers from 1 to 16.`);
  return { columns, rows };
}
function terrainResource(value) {
  if (!plain(value)) return optionalImage(value);
  const { columns, rows } = sheetGrid(own(value, 'columns') ? value.columns : 1, own(value, 'rows') ? value.rows : 1, 'terrain');
  const count = columns * rows;
  let weights = Array(count).fill(1 / count);
  if (own(value, 'weights')) {
    if (!Array.isArray(value.weights) || value.weights.length !== count || !value.weights.every(weight => typeof weight === 'number' && Number.isFinite(weight) && weight >= 0)) fail('terrain weights must contain one finite nonnegative number per tile.');
    const total = value.weights.reduce((sum, weight) => sum + weight, 0);
    if (!(total > 0 && Number.isFinite(total))) fail('terrain weights must have a positive finite total.');
    weights = value.weights.map(weight => weight / total);
  }
  return Object.freeze({ image: imagePath(value.image), columns, rows, weights: Object.freeze(weights) });
}
function cellSheet(row) {
  const states = ['chase', 'flee', 'attack'];
  const supplied = ['frames', 'columns', 'rows'].some(key => own(row, key));
  if (!supplied) {
    if (states.some(state => own(row, `${state}_line`) || own(row, `${state}_frames`))) fail('cell state animations require a frames, columns or rows sheet declaration.');
    return {};
  }
  const { columns, rows } = sheetGrid(own(row, 'columns') ? row.columns : own(row, 'frames') ? row.frames : 1, own(row, 'rows') ? row.rows : 1, 'cell');
  const frames = own(row, 'frames') ? row.frames : columns;
  if (!Number.isInteger(frames) || frames < 1 || frames > columns) fail('cell frames must be an integer from 1 to columns.');
  const result = { frames, columns, rows };
  for (const state of states) {
    const lineKey = `${state}_line`, framesKey = `${state}_frames`;
    if (!own(row, lineKey) && !own(row, framesKey)) continue;
    if (!Number.isInteger(row[lineKey]) || row[lineKey] < 0 || row[lineKey] >= rows || !Number.isInteger(row[framesKey]) || row[framesKey] < 1 || row[framesKey] > columns) fail(`${state}_line and ${state}_frames must specify an existing zero-based row and 1 to columns frames.`);
    result[lineKey] = row[lineKey]; result[framesKey] = row[framesKey];
  }
  return result;
}
function normalizedPartialSettings(input) {
  if (!plain(input)) return {};
  const normalized = normalizeSettings(input), patch = {};
  for (const [key, field] of fieldByKey) {
    if (!own(input, key)) continue;
    const value = input[key];
    const valid = field.type === 'number' ? typeof value === 'number' && Number.isFinite(value)
      : field.type === 'boolean' ? typeof value === 'boolean'
        : field.type === 'color' ? typeof value === 'string' && /^#[\da-f]{6}$/i.test(value)
          : field.type === 'colors' ? Array.isArray(value)
            : field.type === 'select' ? field.options.some(option => option.value === value) : false;
    if (valid) patch[key] = Array.isArray(normalized[key]) ? [...normalized[key]] : normalized[key];
  }
  // Normalize the partial input before merging. Current canonical keys and
  // migration-version markers must not shadow old keys supplied by a mod.
  for (const [alias, canonical] of [['glow', 'glowRadius'], ['newbornKillDelay', 'newbornMaturityPeriod']]) {
    if (!own(patch, canonical) && typeof input[alias] === 'number' && Number.isFinite(input[alias])) patch[canonical] = normalized[canonical];
  }
  if (own(patch, 'birthChance')) patch.reproductionProbabilityVersion = DEFAULT_SETTINGS.reproductionProbabilityVersion;
  if (own(patch, 'wanderStrength')) patch.wanderingVersion = DEFAULT_SETTINGS.wanderingVersion;
  return patch;
}

/** Version-zero aliases are migrated once; future formats fail before loading. */
export function normalizeModManifest(input) {
  if (!plain(input)) fail('mod.json must contain an object.');
  const version = input.formatVersion ?? input.schemaVersion ?? 0;
  if (!Number.isInteger(version) || version < 0 || version > MOD_FORMAT_VERSION) fail('this .hymod format is newer or unsupported.');
  if (input.format != null && input.format !== 'hayya-mod' && !(version === 0 && input.format === 'hymod')) fail('mod.json is not a Hayya graphical mod.');
  const assets = plain(input.assets) ? input.assets : version === 0 ? input : {};
  const terrain = plain(assets.terrain) ? assets.terrain : {};
  let rows = assets.cells;
  if (version === 0 && rows == null) rows = assets.cell ? [assets.cell] : [];
  if (typeof rows === 'string') rows = [rows];
  if (version === 0 && plain(rows)) rows = Object.entries(rows).map(([level, value]) => typeof value === 'string' ? { level: Number(level), image: value } : { ...value, level: Number(level) });
  if (!Array.isArray(rows) || !rows.length || rows.length > 10) fail('provide one to ten cell designs.');
  const used = new Set();
  const cells = rows.map((value, index) => {
    const row = typeof value === 'string' ? { image: value, level: index + 1 } : value;
    if (!plain(row)) fail('invalid cell design.');
    const level = row.level ?? index + 1;
    if (!Number.isInteger(level) || level < 1 || level > 10 || used.has(level)) fail('cell levels must be unique integers from 1 to 10.');
    used.add(level);
    const hue = typeof row.factionBaseHue === 'number' && Number.isFinite(row.factionBaseHue) && row.factionBaseHue >= 0 && row.factionBaseHue <= 360
      ? { factionBaseHue: row.factionBaseHue } : {};
    return Object.freeze({ level, image: imagePath(row.image ?? (version === 0 ? row.body ?? row.path : undefined)), mask: optionalImage(row.mask), tail: optionalImage(row.tail), ...hue, ...cellSheet(row) });
  }).sort((a, b) => a.level - b.level);
  const animation = value => {
    if (value == null) return null;
    if (typeof value === 'string') value = { image: value };
    if (!plain(value)) fail('invalid life-animation resource.');
    const frames = value.frames ?? 1, columns = value.columns ?? frames, rows = value.rows ?? Math.ceil(frames / columns);
    if (![frames, columns, rows].every(Number.isInteger) || frames < 1 || frames > MOD_LIMITS.animationFrames || columns < 1 || columns > MOD_LIMITS.animationFrames || rows < 1 || rows > MOD_LIMITS.animationFrames || columns * rows < frames) fail('animation sheets need 1–16 frames and a valid grid.');
    return Object.freeze({ image: imagePath(value.image ?? (version === 0 ? value.path : undefined)), frames, columns, rows });
  };
  const sourceOptions = plain(input.options) ? input.options : version === 0 && plain(input.modSettings) ? input.modSettings : {};
  const oldOrientation = sourceOptions.orientation === 'horizontal' ? 'left-right' : sourceOptions.orientation === 'target' ? 'full' : sourceOptions.orientation;
  const orientation = oldOrientation ?? 'full';
  const tailDirection = sourceOptions.tailDirection ?? 'top-bottom';
  const tailProfile = sourceOptions.tailProfile ?? 'trail';
  const spriteFit = sourceOptions.spriteFit ?? 'contain';
  const spriteAnchor = sourceOptions.spriteAnchor ?? 'center';
  if (!['full', 'left-right'].includes(orientation)) fail('orientation must be full or left-right.');
  if (!['top-bottom', 'left-right'].includes(tailDirection)) fail('tailDirection must be top-bottom or left-right.');
  if (!['trail', 'anatomical'].includes(tailProfile)) fail('tailProfile must be trail or anatomical.');
  if (!['contain', 'cover'].includes(spriteFit)) fail('spriteFit must be contain or cover.');
  if (!['center', 'front'].includes(spriteAnchor)) fail('spriteAnchor must be center or front.');
  const text = (value, fallback, length) => typeof value === 'string' && value.trim() ? value.trim().slice(0, length) : fallback;
  const name = text(input.name, 'Untitled mod', 80);
  const slug = value => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'hayya-mod';
  let id = text(input.id, slug(name), 100);
  if (!/^[a-z\d][a-z\d._-]{0,99}$/i.test(id)) {
    if (version === 0) id = slug(id).slice(0, 100);
    else fail('mod id must be a simple identifier without paths or spaces.');
  }
  return Object.freeze({
    format: 'hayya-mod', formatVersion: MOD_FORMAT_VERSION, migratedFrom: version,
    id,
    name, version: text(input.version, '1.0.0', 40), author: text(input.author, '', 100), description: text(input.description, '', 600),
    assets: Object.freeze({ terrain: Object.freeze({ filler: terrainResource(terrain.filler), border: optionalImage(terrain.border), playground: terrainResource(terrain.playground) }), cells: Object.freeze(cells), birth: animation(assets.birth), death: animation(assets.death) }),
    options: Object.freeze({ tileSize: numberOption(sourceOptions.tileSize, 128, 16, 512), borderWidth: numberOption(sourceOptions.borderWidth, 24, 0, 96),
      tailDirection, tailProfile, orientation, spriteFit, spriteAnchor, explosion: booleanOption(sourceOptions.explosion), birthEcho: booleanOption(sourceOptions.birthEcho),
      factionBaseHue: numberOption(sourceOptions.factionBaseHue, 210, 0, 360) }),
    settings: Object.freeze(normalizedPartialSettings(input.settings ?? (version === 0 ? input.appSettings : undefined))),
  });
}

/** Read central metadata first, so declared ZIP budgets precede decompression. */
function zipEntries(bytes) {
  if (bytes.byteLength > MOD_LIMITS.archiveBytes || bytes.byteLength < 22) fail('archive is empty or exceeds the 32 MiB limit.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), length = bytes.length;
  let end = -1;
  for (let offset = length - 22; offset >= Math.max(0, length - 65557); offset--) {
    if (view.getUint32(offset, true) === 0x06054b50 && offset + 22 + view.getUint16(offset + 20, true) === length) { end = offset; break; }
  }
  if (end < 0 || view.getUint32(0, true) !== 0x04034b50) fail('choose a valid ZIP-based .hymod archive.');
  const count = view.getUint16(end + 10, true), start = view.getUint32(end + 16, true), size = view.getUint32(end + 12, true);
  if (view.getUint16(end + 4, true) || view.getUint16(end + 6, true) || view.getUint16(end + 8, true) !== count || count === 65535 || start === 0xffffffff || size === 0xffffffff) fail('multi-volume and ZIP64 archives are unsupported.');
  if (!count || count > MOD_LIMITS.entries || start + size !== end || start < 30) fail('invalid ZIP directory or too many entries.');
  const entries = [], seen = new Set(), spans = [];
  let cursor = start, total = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || view.getUint32(cursor, true) !== 0x02014b50) fail('invalid ZIP entry.');
    const flags = view.getUint16(cursor + 8, true), method = view.getUint16(cursor + 10, true), crc = view.getUint32(cursor + 16, true), compressed = view.getUint32(cursor + 20, true), uncompressed = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true), extraLength = view.getUint16(cursor + 30, true), commentLength = view.getUint16(cursor + 32, true), external = view.getUint32(cursor + 38, true), local = view.getUint32(cursor + 42, true);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > end || !nameLength || local === 0xffffffff || compressed === 0xffffffff || uncompressed === 0xffffffff || view.getUint16(cursor + 34, true)) fail('unsupported or truncated ZIP entry.');
    if (flags & 0x41 || ![0, 8].includes(method)) fail('only unencrypted stored or deflated ZIP entries are supported.');
    let rawName;
    try { rawName = utf8.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength)); } catch { fail('ZIP filenames must use UTF-8.'); }
    const directory = rawName.endsWith('/'), name = archivePath(rawName, directory), mode = external >>> 16 & 0xf000;
    if (mode && mode !== 0x8000 && mode !== 0x4000) fail('ZIP links and special files are unsupported.');
    if (seen.has(name)) fail('duplicate resource path in archive.');
    seen.add(name);
    if (uncompressed > MOD_LIMITS.entryBytes || compressed > MOD_LIMITS.entryBytes || (total += uncompressed) > MOD_LIMITS.uncompressedBytes) fail('archive resources exceed the decompressed size limit.');
    if (local + 30 > start || view.getUint32(local, true) !== 0x04034b50 || view.getUint16(local + 6, true) !== flags || view.getUint16(local + 8, true) !== method) fail('ZIP local metadata does not match its directory.');
    const localNameLength = view.getUint16(local + 26, true), localExtra = view.getUint16(local + 28, true), data = local + 30 + localNameLength + localExtra;
    if (localNameLength !== nameLength || data + compressed > start || !bytes.subarray(local + 30, local + 30 + localNameLength).every((value, j) => value === bytes[cursor + 46 + j])) fail('truncated ZIP data or mismatched resource name.');
    if (!(flags & 8) && (view.getUint32(local + 14, true) !== crc || view.getUint32(local + 18, true) !== compressed || view.getUint32(local + 22, true) !== uncompressed)) fail('inconsistent ZIP resource size or checksum.');
    spans.push([local, data + compressed]);
    if (!directory) entries.push({ name, data, method, compressed, uncompressed, crc });
    else if (uncompressed || compressed) fail('ZIP directory entries must be empty.');
    cursor = next;
  }
  if (cursor !== end) fail('invalid ZIP directory size.');
  spans.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < spans.length; i++) if (spans[i][0] < spans[i - 1][1]) fail('overlapping ZIP entries are unsupported.');
  return entries;
}
function extractEntry(bytes, entry) {
  let output;
  const compressed = bytes.subarray(entry.data, entry.data + entry.compressed);
  if (entry.method === 0) {
    if (entry.compressed !== entry.uncompressed) fail('stored ZIP resource has an invalid size.');
    output = compressed.slice();
  } else {
    output = new Uint8Array(entry.uncompressed);
    let written = 0, finalized = false;
    const decoder = new Inflate((chunk, final) => {
      // Small compressed pushes bound even a dishonest expansion before the
      // callback can reject it; never allocate an attacker-declared output.
      if (written + chunk.length > entry.uncompressed) fail('resource expands beyond its declared size.');
      output.set(chunk, written); written += chunk.length; finalized = final;
    });
    try {
      if (!compressed.length) decoder.push(compressed, true);
      for (let offset = 0; offset < compressed.length; offset += 1024) decoder.push(compressed.subarray(offset, offset + 1024), offset + 1024 >= compressed.length);
    } catch (error) { fail(error.message?.startsWith('Hayya mod:') ? error.message.slice(11) : 'invalid deflated resource.'); }
    if (!finalized || written !== entry.uncompressed) fail('deflated resource has an invalid size.');
  }
  if (crc32(output) !== entry.crc) fail('resource checksum mismatch.');
  return output;
}

/** Pure archive and manifest validation; no DOM, storage or active-app changes. */
export function parseModArchive(value) {
  const bytes = bytesOf(value), entries = zipEntries(bytes), files = new Map();
  const manifestEntry = entries.find(entry => entry.name === 'mod.json');
  if (!manifestEntry || manifestEntry.uncompressed > MOD_LIMITS.manifestBytes) fail('a root mod.json manifest of at most 64 KiB is required.');
  let source;
  try { source = JSON.parse(utf8.decode(extractEntry(bytes, manifestEntry))); } catch (error) { fail(error.message?.startsWith('Hayya mod:') ? error.message.slice(11) : 'mod.json is not valid UTF-8 JSON.'); }
  const manifest = normalizeModManifest(source);
  const paths = new Set(Object.values(manifest.assets.terrain).filter(Boolean).map(value => typeof value === 'string' ? value : value.image));
  for (const cell of manifest.assets.cells) for (const key of ['image', 'mask', 'tail']) if (cell[key]) paths.add(cell[key]);
  for (const key of ['birth', 'death']) if (manifest.assets[key]) paths.add(manifest.assets[key].image);
  for (const path of paths) if (!entries.some(entry => entry.name === path)) fail(`missing resource: ${path}.`);
  // All CRCs are checked, including ancillary files; none are executed.
  for (const entry of entries) files.set(entry.name, extractEntry(bytes, entry));
  const imageMetadata = new Map();
  for (const path of paths) imageMetadata.set(path, imageInfo(files.get(path), path));
  return { manifest, files, imageMetadata, byteSize: bytes.byteLength };
}

function imageInfo(bytes, path) {
  const extension = path.split('.').at(-1).toLowerCase(), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0, height = 0;
  if (extension === 'png' && bytes.length >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a && view.getUint32(12) === 0x49484452) {
    width = view.getUint32(16); height = view.getUint32(20);
  } else if (['jpg', 'jpeg'].includes(extension) && bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216) {
    let offset = 2;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset++] !== 255) break;
      while (offset < bytes.length && bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (marker === 217 || marker === 218) break;
      if (marker === 1 || marker >= 208 && marker <= 215) continue;
      if (offset + 2 > bytes.length) break;
      const length = view.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) break;
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker) && length >= 7) { height = view.getUint16(offset + 3); width = view.getUint16(offset + 5); break; }
      offset += length;
    }
  } else if (extension === 'gif' && bytes.length >= 10 && /^GIF8[79]a$/.test(String.fromCharCode(...bytes.subarray(0, 6)))) {
    width = view.getUint16(6, true); height = view.getUint16(8, true);
  } else if (extension === 'bmp' && bytes.length >= 26 && bytes[0] === 66 && bytes[1] === 77) {
    const dib = view.getUint32(14, true);
    if (dib === 12) { width = view.getUint16(18, true); height = view.getUint16(20, true); }
    else if (dib >= 40 && bytes.length >= 54) { width = view.getInt32(18, true); height = Math.abs(view.getInt32(22, true)); }
  } else if (extension === 'webp' && bytes.length >= 25 && view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
    const kind = view.getUint32(12);
    if (kind === 0x56503858 && bytes.length >= 30) { width = 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16); height = 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16); }
    else if (kind === 0x56503820 && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a) { width = view.getUint16(26, true) & 16383; height = view.getUint16(28, true) & 16383; }
    else if (kind === 0x5650384c && bytes[20] === 0x2f) { const bits = view.getUint32(21, true); width = (bits & 16383) + 1; height = (bits >>> 14 & 16383) + 1; }
  }
  if (!width || !height || width < 0 || width > MOD_LIMITS.sourceSide || height > MOD_LIMITS.sourceSide || width * height > MOD_LIMITS.sourcePixels) fail(`invalid or oversized image: ${path}. Images must be at most 4096 pixels per side and 8 megapixels.`);
  return { width, height, mime: imageTypes[extension] };
}
async function decodeImage(bytes, mime) {
  const blob = new Blob([bytes], { type: mime });
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(blob); } catch { /* Older WebViews may need the HTML image decoder. */ }
  }
  if (typeof Image !== 'function' || !globalThis.URL?.createObjectURL) fail('this runtime cannot decode mod images.');
  const url = URL.createObjectURL(blob), image = new Image();
  try {
    await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(new Error('Unable to decode mod image.')); image.src = url; });
    image.close = () => { image.src = ''; };
    return image;
  } finally { URL.revokeObjectURL(url); }
}
function makeCanvas(width, height) {
  const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(width, height) : null;
  if (!canvas) fail('this runtime cannot prepare mod images.');
  canvas.width = width; canvas.height = height; return canvas;
}

function preparationKey(path, role, rectangle, animation) {
  return `${path}|${role}|${rectangle?.join(',') ?? ''}|${animation ? `${animation.frames},${animation.columns},${animation.rows},${animation.indices?.join(',') ?? ''}` : ''}`;
}
function cellAnimationSheet(cell) {
  const sequences = { movement: Array.from({ length: cell.frames }, (_, frame) => frame) };
  for (const state of ['chase', 'flee', 'attack']) if (own(cell, `${state}_line`))
    sequences[state] = Array.from({ length: cell[`${state}_frames`] }, (_, frame) => cell[`${state}_line`] * cell.columns + frame);
  return { sequences, sheet: { columns: cell.columns, rows: cell.rows, indices: [...new Set(Object.values(sequences).flat())] } };
}
function bodyRectangle(width, height, side, columns = 1, rows = 1) {
  const frameWidth = width / columns, frameHeight = height / rows;
  const scale = Math.min(side / frameWidth, side / frameHeight);
  return [(side - frameWidth * scale) / 2, (side - frameHeight * scale) / 2, frameWidth * scale, frameHeight * scale];
}

/** Plan unique prepared allocations before decoding. Only animated body/mask
 * squares adapt; every fixed sprite and other resource keeps its normal cap. */
function plannedBodySide(manifest, metadata) {
  const estimate = bodySide => {
    const cache = new Set();
    let bytes = 0;
    const resource = (path, role, rectangle = null, animation = null) => {
      if (!path) return;
      const key = preparationKey(path, role, rectangle, animation);
      if (cache.has(key)) return;
      cache.add(key);
      const info = metadata.get(path);
      let width = info.width, height = info.height, count = 1;
      if (role === 'body' || role === 'mask') width = height = MOD_LIMITS.bodySide;
      else if (role === 'body-sheet' || role === 'mask-sheet') {
        width = height = bodySide; count = animation.indices.length;
      } else if (role === 'animation') {
        width = MOD_LIMITS.animationSide * animation.frames; height = MOD_LIMITS.animationSide;
      } else {
        if (role === 'tiles') { width /= animation.columns; height /= animation.rows; count = animation.indices.length; }
        const side = role === 'tail' ? MOD_LIMITS.tailSide : MOD_LIMITS.tileSide;
        const scale = Math.min(1, side / Math.max(width, height));
        width = Math.max(1, Math.round(width * scale)); height = Math.max(1, Math.round(height * scale));
      }
      bytes += width * height * count * 4;
    };
    for (const cell of manifest.assets.cells) {
      const info = metadata.get(cell.image);
      if (own(cell, 'frames')) {
        const { sheet } = cellAnimationSheet(cell);
        const rectangle = bodyRectangle(info.width, info.height, bodySide, cell.columns, cell.rows);
        resource(cell.image, 'body-sheet', null, sheet);
        resource(cell.mask, 'mask-sheet', rectangle, sheet);
      } else {
        resource(cell.image, 'body');
        resource(cell.mask, 'mask', bodyRectangle(info.width, info.height, MOD_LIMITS.bodySide));
      }
      resource(cell.tail, 'tail');
    }
    for (const value of Object.values(manifest.assets.terrain)) {
      if (value && typeof value !== 'string') resource(value.image, 'tiles', null,
        { columns: value.columns, rows: value.rows, indices: Array.from({ length: value.columns * value.rows }, (_, index) => index) });
      else resource(value, 'tile');
    }
    for (const role of ['birth', 'death']) if (manifest.assets[role])
      resource(manifest.assets[role].image, 'animation', null, manifest.assets[role]);
    return bytes;
  };
  for (let side = MOD_LIMITS.bodySide; side >= 64; side -= 16)
    if (estimate(side) <= MOD_LIMITS.preparedPixelBytes) return side;
  fail('prepared images exceed the 24 MiB graphics budget.');
}

/** Decode, letterbox and scale once. Prepared resources contain no live images. */
export async function prepareModArchive(value, hooks = {}) {
  const parsed = parseModArchive(value), { manifest, files } = parsed;
  const animatedBodySide = plannedBodySide(manifest, parsed.imageMetadata);
  const decode = hooks.decodeImage ?? decodeImage, createCanvas = hooks.createCanvas ?? makeCanvas;
  const owned = new Set(), cache = new Map();
  let pixelBytes = 0, disposed = false;
  const dispose = () => {
    if (disposed) return; disposed = true;
    for (const canvas of owned) { canvas.width = 0; canvas.height = 0; }
    owned.clear(); cache.clear();
  };
  const surface = (width, height) => {
    const bytes = width * height * 4;
    if (pixelBytes + bytes > MOD_LIMITS.preparedPixelBytes) fail('prepared images exceed the 24 MiB graphics budget.');
    const canvas = createCanvas(width, height); canvas.width = width; canvas.height = height;
    owned.add(canvas); pixelBytes += bytes;
    const ctx = canvas.getContext('2d');
    if (!ctx) fail('unable to prepare a mod image.');
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    return { canvas, ctx };
  };
  const load = async (path, role, rectangle = null, animation = null) => {
    if (!path) return null;
    const key = preparationKey(path, role, rectangle, animation);
    if (cache.has(key)) return cache.get(key);
    const bytes = files.get(path), info = imageInfo(bytes, path);
    let image;
    try {
      image = await decode(bytes, info.mime);
      const width = image.naturalWidth || image.width, height = image.naturalHeight || image.height;
      // Image decoders may apply EXIF orientation, transposing valid source
      // dimensions without changing its pixel budget.
      if (!(width === info.width && height === info.height) && !(width === info.height && height === info.width)) fail(`decoded image dimensions do not match ${path}.`);
      let prepared;
      if (role === 'tiles' || role === 'body-sheet' || role === 'mask-sheet') {
        if (width < animation.columns || height < animation.rows) fail(`sheet grid is larger than its image: ${path}.`);
        const frameWidth = width / animation.columns, frameHeight = height / animation.rows;
        const body = role !== 'tiles', side = body ? animatedBodySide : MOD_LIMITS.tileSide;
        const scale = Math.min(body ? Infinity : 1, side / Math.max(frameWidth, frameHeight));
        const w = body ? side : Math.max(1, Math.round(frameWidth * scale));
        const h = body ? side : Math.max(1, Math.round(frameHeight * scale));
        const rect = rectangle ?? (body ? bodyRectangle(width, height, side, animation.columns, animation.rows) : [0, 0, w, h]);
        const frames = new Map();
        for (const index of animation.indices) {
          const target = surface(w, h);
          if (role === 'mask-sheet') { target.ctx.fillStyle = '#000'; target.ctx.fillRect(0, 0, w, h); }
          target.ctx.drawImage(image, index % animation.columns * frameWidth, Math.floor(index / animation.columns) * frameHeight,
            frameWidth, frameHeight, ...rect);
          frames.set(index, target.canvas);
        }
        prepared = { frames, rectangle: rect };
      } else if (role === 'animation') {
        if (width < animation.columns || height < animation.rows) fail(`animation grid is larger than its image: ${path}.`);
        const frameWidth = width / animation.columns, frameHeight = height / animation.rows;
        const side = MOD_LIMITS.animationSide, target = surface(side * animation.frames, side);
        const scale = Math.min(side / frameWidth, side / frameHeight);
        const w = frameWidth * scale, h = frameHeight * scale;
        for (let frame = 0; frame < animation.frames; frame++) target.ctx.drawImage(image,
          frame % animation.columns * frameWidth, Math.floor(frame / animation.columns) * frameHeight, frameWidth, frameHeight,
          frame * side + (side - w) / 2, (side - h) / 2, w, h);
        prepared = { canvas: target.canvas, frames: animation.frames, frameWidth: side, frameHeight: side };
      } else if (role === 'body' || role === 'mask') {
        const side = MOD_LIMITS.bodySide, target = surface(side, side);
        const rect = rectangle ?? bodyRectangle(width, height, side);
        if (role === 'mask') { target.ctx.fillStyle = '#000'; target.ctx.fillRect(0, 0, side, side); }
        target.ctx.drawImage(image, ...rect);
        prepared = { canvas: target.canvas, rectangle: rect };
      } else {
        const side = role === 'tail' ? MOD_LIMITS.tailSide : MOD_LIMITS.tileSide;
        const scale = Math.min(1, side / Math.max(width, height));
        const target = surface(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
        target.ctx.drawImage(image, 0, 0, target.canvas.width, target.canvas.height);
        prepared = { canvas: target.canvas };
      }
      cache.set(key, prepared); return prepared;
    } finally { image?.close?.(); }
  };
  try {
    const designs = new Map();
    for (const cell of manifest.assets.cells) {
      let image, mask, animation;
      if (own(cell, 'frames')) {
        const { sequences, sheet } = cellAnimationSheet(cell);
        const body = await load(cell.image, 'body-sheet', null, sheet);
        const masks = await load(cell.mask, 'mask-sheet', body.rectangle, sheet);
        animation = Object.freeze(Object.fromEntries(Object.entries(sequences).map(([state, indices]) => [state,
          Object.freeze(indices.map(index => Object.freeze({ image: body.frames.get(index), mask: masks?.frames.get(index) ?? null })))])));
        image = animation.movement[0].image; mask = animation.movement[0].mask;
      } else {
        const body = await load(cell.image, 'body');
        image = body.canvas; mask = (await load(cell.mask, 'mask', body.rectangle))?.canvas ?? null;
      }
      const tail = await load(cell.tail, 'tail');
      designs.set(cell.level, Object.freeze({ image, mask, tail: tail?.canvas ?? null,
        ...(animation ? { animation } : {}),
        ...(own(cell, 'factionBaseHue') ? { factionBaseHue: cell.factionBaseHue } : {}) }));
    }
    const first = manifest.assets.cells[0].level;
    const levels = Array.from({ length: 10 }, (_, index) => {
      let selected = first;
      for (const cell of manifest.assets.cells) if (cell.level <= index + 1) selected = cell.level;
      return designs.get(selected);
    });
    const terrain = {};
    for (const key of ['filler', 'border', 'playground']) {
      const resource = manifest.assets.terrain[key];
      if (resource && typeof resource !== 'string') {
        const sheet = { columns: resource.columns, rows: resource.rows, indices: Array.from({ length: resource.columns * resource.rows }, (_, index) => index) };
        const prepared = await load(resource.image, 'tiles', null, sheet);
        terrain[key] = Object.freeze({ tiles: Object.freeze([...prepared.frames.values()]), weights: resource.weights });
      } else terrain[key] = (await load(resource, 'tile'))?.canvas ?? null;
    }
    const birth = manifest.assets.birth ? await load(manifest.assets.birth.image, 'animation', null, manifest.assets.birth) : null;
    const death = manifest.assets.death ? await load(manifest.assets.death.image, 'animation', null, manifest.assets.death) : null;
    return { manifest, levels: Object.freeze(levels), terrain: Object.freeze(terrain), birth, death,
      byteSize: parsed.byteSize, pixelBytes, dispose };
  } catch (error) { dispose(); throw error; }
}

/** Designer prohibitions apply again after every user edit or settings import. */
export function enforceModSettings(settings, mod) {
  const options = mod?.manifest?.options ?? mod?.options;
  return options?.birthEcho === false && settings.showBirthEchoes !== false ? { ...settings, showBirthEchoes: false } : settings;
}
export function applyModDefaults(existingSettings, mod) {
  const manifest = mod?.manifest ?? mod;
  const patch = normalizedPartialSettings(manifest?.settings);
  return enforceModSettings(normalizeSettings({ ...existingSettings, ...patch }), mod);
}

const DB_NAME = 'hayya.graphical-mods.v1', STORE_NAME = 'sessions';
async function openDatabase() {
  if (!globalThis.indexedDB) fail('mod storage is unavailable in this runtime.');
  return await new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    let finished = false;
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME); };
    request.onsuccess = () => { if (finished) request.result.close(); else { finished = true; resolve(request.result); } };
    request.onerror = () => { finished = true; reject(request.error ?? new Error('Unable to open mod storage.')); };
    request.onblocked = () => { finished = true; reject(new Error('Mod storage is busy in another window.')); };
  });
}
async function storedOperation(mode, action) {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, mode), request = action(transaction.objectStore(STORE_NAME));
      let result;
      request.onsuccess = () => { result = request.result; };
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = transaction.onabort = () => reject(transaction.error ?? request.error ?? new Error('Unable to save mod storage.'));
    });
  } finally { db.close(); }
}
export async function saveModSession(value, previousSettings, fileName = '') {
  const bytes = bytesOf(value);
  if (bytes.length > MOD_LIMITS.archiveBytes) fail('archive exceeds the 32 MiB storage limit.');
  await storedOperation('readwrite', store => store.put({ bytes: bytes.slice().buffer,
    previousSettings: normalizeSettings(previousSettings), fileName: typeof fileName === 'string' ? fileName.slice(0, 120) : '' }, 'active'));
}
export async function restoreModSession(options) {
  if (!globalThis.indexedDB) return null;
  const saved = await storedOperation('readonly', store => store.get('active'));
  if (!saved) return null;
  const bytes = bytesOf(saved.bytes);
  if (bytes.length > MOD_LIMITS.archiveBytes) fail('stored archive exceeds the supported size limit.');
  return { bytes, previousSettings: normalizeSavedSettings(saved.previousSettings, options), fileName: saved.fileName ?? '' };
}
export async function clearModSession() {
  if (!globalThis.indexedDB) return;
  await storedOperation('readwrite', store => store.delete('active'));
}
