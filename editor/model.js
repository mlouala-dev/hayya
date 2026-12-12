/** Browser/Node helpers shared by the standalone mod editor. No DOM or filesystem access. */
import { MOD_FORMAT_VERSION, MOD_LIMITS, normalizeModManifest, parseModArchive } from '../web/mods.js';
import { DEFAULT_SETTINGS, SETTING_GROUPS } from '../web/settings.js';
import { zipSync, zlibSync, strToU8 } from '../web/vendor/fflate-0.8.2.js';

export { MOD_FORMAT_VERSION, MOD_LIMITS, DEFAULT_SETTINGS, SETTING_GROUPS };
const own = (value, key) => Object.prototype.hasOwnProperty.call(value ?? {}, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = value => value === undefined ? undefined : structuredClone(value);
const number = (key, label, min, max, step, defaultValue, help = '') => ({ key, label, type: 'number', min, max, step, default: defaultValue, help });
const select = (key, label, values, defaultValue, help = '') => ({ key, label, type: 'select', options: values.map(([value, label]) => ({ value, label })), default: defaultValue, help });
const boolean = (key, label, defaultValue, help = '') => ({ key, label, type: 'boolean', default: defaultValue, help });

export const METADATA_FIELDS = Object.freeze([
  { key: 'name', label: 'Mod name', type: 'text', maxLength: 80, help: 'The name shown when this design is loaded.' },
  { key: 'id', label: 'Identifier', type: 'text', maxLength: 100, help: 'A stable name such as sugarwild. Use letters, numbers, dots, dashes or underscores.' },
  { key: 'version', label: 'Version', type: 'text', maxLength: 40, default: '1.0.0', help: 'Your artwork release version; the editor manages the file-format version separately.' },
  { key: 'author', label: 'Author', type: 'text', maxLength: 100 },
  { key: 'description', label: 'Description', type: 'textarea', maxLength: 600 },
]);
export const OPTION_FIELDS = Object.freeze([
  number('tileSize', 'Surface tile width (px)', 16, 512, 1, 128, 'Displayed width of a playground or obstacle tile. Larger tiles repeat less often.'),
  number('borderWidth', 'Shore border width (px)', 0, 96, 1, 24, 'Width of the border resource along obstacle edges. Zero hides the border.'),
  select('orientation', 'Creature direction', [['full', 'Follow the swimming direction'], ['left-right', 'Stay upright; turn left or right']], 'full'),
  select('spriteFit', 'Sprite sizing', [['contain', 'Fit the complete frame'], ['cover', 'Fill the contact diameter']], 'contain', 'Contact sizing crops transparent margins for display, preserves proportions and uses one steady scale across all poses.'),
  select('spriteAnchor', 'Sprite alignment', [['center', 'Center the artwork'], ['front', 'Align the front with contact']], 'center', 'With contact sizing, front alignment keeps a head facing right at the contact edge and lets a long tail extend behind.'),
  select('tailProfile', 'Separate tail behavior', [['trail', 'Flexible trail'], ['anatomical', 'Attached painted fin']], 'trail', 'Used only by cell designs with a separate tail resource.'),
  select('tailDirection', 'Tail image direction', [['top-bottom', 'Root at top, tip at bottom'], ['left-right', 'Root at left, tip at right']], 'top-bottom'),
  number('factionBaseHue', 'Original faction hue (degrees)', 0, 360, 1, 210, 'The hue painted into recolorable regions. Individual creature levels can override it.'),
  boolean('explosion', 'Use death effects', true, 'Allows the mod death animation.'),
  boolean('birthEcho', 'Allow birth echoes', true, 'Allows the app birth-echo setting; turn this off for designs with their own birth artwork.'),
]);
export const CELL_FIELDS = Object.freeze([
  number('level', 'Creature level', 1, 10, 1, 1, 'One design per level. Missing levels reuse the closest available design.'),
  { key: 'image', label: 'Body image or sprite sheet', type: 'resource', required: true },
  { key: 'mask', label: 'Faction color mask', type: 'resource', help: 'An aligned grayscale image: white recolors, black protects, gray blends. Match the body sheet layout.' },
  { key: 'tail', label: 'Separate tail image', type: 'resource', help: 'Leave empty when the whole tail is already painted inside the body sprite.' },
  number('factionBaseHue', 'Original faction hue', 0, 360, 1, 210, 'Overrides the global faction hue for this creature.'),
  number('frames', 'Movement frames', 1, 16, 1, 1, 'The first row is the movement loop. Remove all sheet fields to use a fixed sprite.'),
  number('columns', 'Sheet columns', 1, 16, 1, 1),
  number('rows', 'Sheet rows', 1, 16, 1, 1),
  ...['chase', 'flee', 'attack'].flatMap(state => [
    number(state + '_line', ({ chase: 'Chasing', flee: 'Fleeing', attack: 'Attacking' })[state] + ' row', 0, 15, 1, 0, 'Rows start at zero: the second row is 1. Supply this row together with its frame count.'),
    number(state + '_frames', ({ chase: 'Chasing', flee: 'Fleeing', attack: 'Attacking' })[state] + ' frames', 1, 16, 1, 1),
  ]),
]);
export const GRID_FIELDS = Object.freeze([
  number('columns', 'Columns', 1, 16, 1, 1), number('rows', 'Rows', 1, 16, 1, 1),
  { key: 'weights', label: 'Tile probabilities', type: 'numbers', help: 'One nonnegative weight per tile, left to right and then top to bottom. They do not have to add up to 1. Omit for equal probability.' },
]);
export const LIFE_FIELDS = Object.freeze([
  { key: 'image', label: 'Effect image or sprite sheet', type: 'resource', required: true },
  number('frames', 'Animation frames', 1, 16, 1, 1),
  number('columns', 'Columns', 1, MOD_LIMITS.animationFrames, 1, 1, 'Must fit within the image width.'),
  number('rows', 'Rows', 1, MOD_LIMITS.animationFrames, 1, 1, 'Must fit within the image height.'),
]);
export const IMAGE_EXTENSIONS = Object.freeze(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp']);

/** Match the owning archive validator, with friendly errors for staged files. */
export function resourcePath(value, { imageOnly = false } = {}) {
  if (typeof value !== 'string' || !value || value.length > 240 || /[\x00-\x1f\\:?#]/.test(value) || value.startsWith('/')) throw new Error('Use a relative resource path inside the mod folder.');
  const path = value.startsWith('./') ? value.slice(2) : value;
  if (path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Resource paths cannot leave the mod folder or contain empty path segments.');
  if (imageOnly && !IMAGE_EXTENSIONS.includes(path.split('.').at(-1).toLowerCase())) throw new Error('Choose a PNG, JPEG, WebP, GIF or BMP image.');
  return path;
}
export function suggestResourcePath(files, name, folder = 'assets') {
  const original = String(name).trim().replaceAll('\\', '/').split('/').at(-1) || 'resource.png';
  const dot = original.lastIndexOf('.'), extension = dot >= 0 ? original.slice(dot).toLowerCase() : '.png';
  let stem = (dot >= 0 ? original.slice(0, dot) : original).normalize('NFKD').replace(/[^a-z\d._-]+/gi, '-').replace(/^[._-]+|[._-]+$/g, '') || 'resource';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) stem = 'image-' + stem;
  const prefix = folder ? resourcePath(folder) + '/' : '';
  let candidate = resourcePath(prefix + stem + extension, { imageOnly: true }), number = 2;
  const taken = new Set((files instanceof Map ? [...files.keys()] : Object.keys(files ?? {})).map(key => key.toLowerCase()));
  const has = key => taken.has(key.toLowerCase());
  while (has(candidate)) candidate = prefix + stem + '-' + number++ + extension;
  return candidate;
}
const bytesOf = value => {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new Error('Resource contents must be binary data.');
};
const fileMap = files => files instanceof Map ? files : new Map(Object.entries(files ?? {}));
const cleanKnown = value => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null && item !== undefined));
export const NOTE_FILES = Object.freeze(['README.md', 'README.txt', 'LICENSE', 'LICENSE.txt', 'LICENSE.md', 'NOTICE', 'NOTICE.txt', 'CREDITS', 'CREDITS.md', 'CREDITS.txt', 'COPYING']);

/** Migrate aliases once, retaining extra fields for advanced JSON editing. */
export function editableManifest(input, { allowInvalid = true } = {}) {
  if (!object(input)) throw new Error('The manifest must be a JSON object.');
  const raw = clone(input);
  let normalized;
  try { normalized = normalizeModManifest(raw); }
  catch (error) {
    if (!allowInvalid) throw error;
    // Broken folders must remain editable. Validation reports the original
    // malformed values; it never replaces them with a silently valid design.
    return { ...raw, assets: object(raw.assets) ? raw.assets : {}, options: object(raw.options) ? raw.options : {}, settings: object(raw.settings) ? raw.settings : {} };
  }
  const legacy = normalized.migratedFrom === 0, sourceAssets = object(raw.assets) ? raw.assets : legacy ? raw : {};
  const sourceOptions = object(raw.options) ? raw.options : legacy && object(raw.modSettings) ? raw.modSettings : {};
  const result = { ...raw, format: 'hayya-mod', formatVersion: MOD_FORMAT_VERSION,
    id: normalized.id, name: normalized.name, version: normalized.version, author: normalized.author, description: normalized.description };
  delete result.schemaVersion; delete result.migratedFrom; delete result.modSettings; delete result.appSettings;
  if (legacy && !object(raw.assets)) for (const key of ['terrain', 'cells', 'cell', 'birth', 'death']) delete result[key];
  let originalCells = sourceAssets.cells ?? sourceAssets.cell ?? [];
  if (typeof originalCells === 'string' || !Array.isArray(originalCells) && object(originalCells) && ['image', 'body', 'path', 'level'].some(key => own(originalCells, key))) originalCells = [originalCells];
  if (!Array.isArray(originalCells)) originalCells = object(originalCells) ? Object.entries(originalCells).map(([level, value]) => typeof value === 'string' ? { level: Number(level), image: value } : { ...value, level: Number(level) }) : [];
  result.assets = { ...clone(object(sourceAssets) && !(!object(raw.assets) && legacy) ? sourceAssets : {}) };
  delete result.assets.cell;
  result.assets.cells = normalized.assets.cells.map(cell => {
    const supplied = originalCells.find((value, index) => (typeof value === 'string' ? index + 1 : value?.level ?? index + 1) === cell.level);
    const merged = { ...(object(supplied) ? clone(supplied) : {}), ...cleanKnown(cell) };
    delete merged.body; delete merged.path;
    for (const key of ['mask', 'tail']) if (!cell[key]) delete merged[key];
    return merged;
  });
  result.assets.terrain = { ...(object(sourceAssets.terrain) ? clone(sourceAssets.terrain) : {}) };
  for (const key of ['playground', 'filler', 'border']) {
    const value = normalized.assets.terrain[key], supplied = sourceAssets.terrain?.[key];
    if (!value) delete result.assets.terrain[key];
    else result.assets.terrain[key] = typeof value === 'string' ? value : { ...(object(supplied) ? clone(supplied) : {}),
      image: value.image, ...(own(supplied, 'columns') ? { columns: value.columns } : {}), ...(own(supplied, 'rows') ? { rows: value.rows } : {}),
      // Preserve authored weight magnitudes rather than normalizing their sum.
      ...(own(supplied, 'weights') ? { weights: clone(supplied.weights) } : {}) };
  }
  for (const key of ['birth', 'death']) {
    const value = normalized.assets[key];
    if (value) result.assets[key] = { ...(object(sourceAssets[key]) ? clone(sourceAssets[key]) : {}), ...value };
    else delete result.assets[key];
  }
  result.options = { ...clone(sourceOptions) };
  for (const field of OPTION_FIELDS) if (own(sourceOptions, field.key)) result.options[field.key] = normalized.options[field.key];
  result.settings = { ...clone(object(raw.settings) ? raw.settings : legacy && object(raw.appSettings) ? raw.appSettings : {}), ...normalized.settings };
  for (const [alias, canonical] of [['glow', 'glowRadius'], ['newbornKillDelay', 'newbornMaturityPeriod']]) if (own(result.settings, alias) && own(result.settings, canonical)) delete result.settings[alias];
  return result;
}

/** References include duplicates, so the UI can explain every use of a file. */
export function collectResourceReferences(manifest) {
  const refs = [], assets = manifest?.assets ?? {};
  const add = (path, role, label, location, ownerPath = location, cellLevel = null) => {
    if (typeof path === 'string' && path) refs.push({ path: path.startsWith('./') ? path.slice(2) : path, role, label, location, ownerPath, ...(cellLevel === null ? {} : { cellLevel }) });
  };
  for (const [key, label] of [['playground', 'Playground surface'], ['filler', 'Obstacle terrain'], ['border', 'Shore border']]) {
    const value = assets.terrain?.[key], path = ['assets', 'terrain', key];
    add(typeof value === 'string' ? value : value?.image, 'terrain-' + key, label, typeof value === 'string' ? path : [...path, 'image'], path);
  }
  if (Array.isArray(assets.cells)) assets.cells.forEach((cell, index) => {
    for (const [key, label] of [['image', 'body'], ['mask', 'faction mask'], ['tail', 'separate tail']])
      add(cell?.[key], 'cell-' + key, 'Level ' + (cell?.level ?? index + 1) + ' ' + label, ['assets', 'cells', index, key], ['assets', 'cells', index, key], cell?.level ?? index + 1);
  });
  for (const [key, label] of [['birth', 'Birth effect'], ['death', 'Death effect']]) {
    const value = assets[key], path = ['assets', key];
    add(typeof value === 'string' ? value : value?.image, key, label, typeof value === 'string' ? path : [...path, 'image'], path);
  }
  return refs;
}
function assignAt(target, location, value, remove = false) {
  let parent = target;
  for (const key of location.slice(0, -1)) { if (parent?.[key] == null) return; parent = parent[key]; }
  if (remove) delete parent[location.at(-1)]; else parent[location.at(-1)] = value;
}
export function setResource(workspace, path, bytes) {
  path = resourcePath(path, { imageOnly: false });
  if (path === 'mod.json') throw new Error('Edit the manifest fields instead of replacing mod.json as a resource.');
  workspace.files = fileMap(workspace.files); workspace.files.set(path, bytesOf(bytes).slice()); return workspace;
}
export function renameResource(workspace, oldPath, newPath) {
  oldPath = resourcePath(oldPath); newPath = resourcePath(newPath);
  if (oldPath === newPath) return workspace;
  if (oldPath === 'mod.json' || newPath === 'mod.json') throw new Error('mod.json is managed by the editor.');
  const files = fileMap(workspace.files);
  if (!files.has(oldPath)) throw new Error('The resource to rename is missing.');
  if (files.has(newPath)) throw new Error('A resource already uses that path.');
  const refs = collectResourceReferences(workspace.manifest).filter(ref => ref.path === oldPath);
  if (refs.length) resourcePath(newPath, { imageOnly: true });
  for (const ref of refs) assignAt(workspace.manifest, ref.location, newPath);
  files.set(newPath, files.get(oldPath)); files.delete(oldPath); workspace.files = files; return workspace;
}
export function removeResource(workspace, path, { detach = false } = {}) {
  path = resourcePath(path);
  if (path === 'mod.json') throw new Error('mod.json is managed by the editor.');
  const refs = collectResourceReferences(workspace.manifest).filter(ref => ref.path === path);
  if (refs.length && !detach) throw new Error('This resource is still used by ' + refs.map(ref => ref.label).join(', ') + '. Detach those uses before removing it.');
  for (const ref of refs) assignAt(workspace.manifest, ref.ownerPath, undefined, true);
  workspace.files = fileMap(workspace.files); workspace.files.delete(path); return workspace;
}

function exportFiles(manifest, files, { includeUnused = false } = {}) {
  const available = fileMap(files), wanted = new Set(collectResourceReferences(normalizeModManifest(manifest)).map(ref => ref.path));
  const result = Object.create(null);
  result['mod.json'] = strToU8(JSON.stringify(manifest, null, 2) + '\n');
  if (includeUnused) for (const key of available.keys()) if (key !== 'mod.json') wanted.add(resourcePath(key));
  for (const key of NOTE_FILES) if (available.has(key) && bytesOf(available.get(key)).length <= 65536) wanted.add(key);
  for (const path of [...wanted].sort()) {
    resourcePath(path);
    if (!available.has(path)) throw new Error('Missing resource: ' + path);
    result[path] = bytesOf(available.get(path));
  }
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b, 'en')));
}
export function buildArchive(manifest, files, { validate = true, includeUnused = false, level = 6 } = {}) {
  normalizeModManifest(manifest);
  const bytes = zipSync(exportFiles(manifest, files, { includeUnused }), { level, mtime: new Date(2000, 0, 1, 0, 0, 0) });
  if (validate) parseModArchive(bytes);
  return bytes;
}
export function importArchive(bytes) {
  const parsed = parseModArchive(bytes), raw = JSON.parse(new TextDecoder().decode(parsed.files.get('mod.json')));
  return { manifest: editableManifest(raw, { allowInvalid: false }), files: new Map([...parsed.files].filter(([path]) => path !== 'mod.json')),
    originalFormatVersion: parsed.manifest.migratedFrom };
}
export function validateWorkspace(manifest, files) {
  const errors = [], warnings = [], available = fileMap(files);
  const error = message => { const text = String(message).replace(/^Hayya mod:\s*/i, ''); if (!errors.includes(text)) errors.push(text); };
  let normalized = null, parsed = null, archive = null;
  try { normalized = normalizeModManifest(manifest); } catch (cause) { error(cause.message); }
  for (const field of OPTION_FIELDS) if (own(manifest?.options, field.key)) {
    const value = manifest.options[field.key];
    if (field.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value) || value < field.min || value > field.max)) error(field.label + ' must be a number from ' + field.min + ' to ' + field.max + '.');
    if (field.type === 'boolean' && typeof value !== 'boolean') error(field.label + ' must be on or off.');
    if (field.type === 'select' && !field.options.some(option => option.value === value)) error('Choose a valid value for ' + field.label.toLowerCase() + '.');
  }
  for (const field of METADATA_FIELDS) if (own(manifest, field.key) && (typeof manifest[field.key] !== 'string' || manifest[field.key].length > field.maxLength)) error(field.label + ' must be text of at most ' + field.maxLength + ' characters.');
  const references = collectResourceReferences(manifest), unique = new Set(references.map(ref => ref.path));
  for (const ref of references) {
    try { resourcePath(ref.path, { imageOnly: true }); } catch (cause) { error(ref.label + ': ' + cause.message); }
    if (!available.has(ref.path)) error(ref.label + ': missing resource ' + ref.path + '.');
  }
  for (const group of SETTING_GROUPS) for (const field of group.fields) if (own(manifest?.settings, field.key)) {
    const value = manifest.settings[field.key];
    if (field.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value) || value < field.min || value > field.max)) error(field.label + ' must be a number from ' + field.min + ' to ' + field.max + '.');
    if (field.type === 'boolean' && typeof value !== 'boolean') error(field.label + ' must be on or off.');
    if (field.type === 'color' && (typeof value !== 'string' || !/^#[\da-f]{6}$/i.test(value))) error((field.label ?? field.key) + ' needs a six-digit color such as #55aaff.');
    if (field.type === 'colors' && (!Array.isArray(value) || value.some(color => typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color)))) error((field.label ?? field.key) + ' needs a list of six-digit colors.');
    if (field.type === 'select' && !field.options.some(option => option.value === value)) error('Choose a valid value for ' + field.label.toLowerCase() + '.');
  }
  if (!errors.length) try {
    archive = buildArchive(manifest, available);
    parsed = parseModArchive(archive);
    for (const cell of normalized.assets.cells) {
      if (own(cell, 'frames')) for (const key of ['image', 'mask']) if (cell[key]) {
        const info = parsed.imageMetadata.get(cell[key]);
        if (info.width < cell.columns || info.height < cell.rows) error('Level ' + cell.level + ' ' + key + ' is smaller than its declared sheet grid.');
      }
    }
    for (const role of ['playground', 'filler']) {
      const item = normalized.assets.terrain[role];
      if (object(item)) { const info = parsed.imageMetadata.get(item.image); if (info.width < item.columns || info.height < item.rows) error(role + ' image is smaller than its declared tile grid.'); }
    }
    for (const role of ['birth', 'death']) {
      const item = normalized.assets[role];
      if (item) { const info = parsed.imageMetadata.get(item.image); if (info.width < item.columns || info.height < item.rows) error(role + ' image is smaller than its declared animation grid.'); }
    }
  } catch (cause) { error(cause.message); }
  const unused = [...available.keys()].filter(path => path !== 'mod.json' && !unique.has(path) && !(NOTE_FILES.includes(path) && bytesOf(available.get(path)).length <= 65536));
  if (unused.length) warnings.push(unused.length + ' unassigned resource' + (unused.length === 1 ? ' stays' : 's stay') + ' in the project folder and will not be included in the exported mod.');
  return { ok: errors.length === 0, errors, warnings, normalized, archive, resourceCount: unique.size,
    bytes: archive?.length ?? 0, imageMetadata: parsed?.imageMetadata ?? new Map(), unusedResources: unused, limits: MOD_LIMITS };
}

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) { let v = n; for (let bit = 0; bit < 8; bit++) v = v & 1 ? 0xedb88320 ^ v >>> 1 : v >>> 1; crcTable[n] = v >>> 0; }
const crc32 = data => { let value = -1; for (const byte of data) value = crcTable[(value ^ byte) & 255] ^ value >>> 8; return (value ^ -1) >>> 0; };
function pngChunk(type, bytes) {
  const tag = strToU8(type), output = new Uint8Array(bytes.length + 12), view = new DataView(output.buffer);
  view.setUint32(0, bytes.length); output.set(tag, 4); output.set(bytes, 8); view.setUint32(output.length - 4, crc32(output.subarray(4, output.length - 4))); return output;
}
function starterImage() {
  const side = 48, header = new Uint8Array(13), view = new DataView(header.buffer);
  view.setUint32(0, side); view.setUint32(4, side); header[8] = 8; header[9] = 6;
  const pixels = new Uint8Array(side * (side * 4 + 1));
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const distance = Math.hypot(x + 0.5 - side / 2, y + 0.5 - side / 2), highlight = Math.max(0, 1 - Math.hypot(x - 17, y - 14) / 25);
    const p = y * (side * 4 + 1) + 1 + x * 4;
    pixels[p] = 66 + Math.round(highlight * 95); pixels[p + 1] = 141 + Math.round(highlight * 78); pixels[p + 2] = 211 + Math.round(highlight * 37);
    pixels[p + 3] = Math.round(Math.max(0, Math.min(1, side / 2 - 2 - distance)) * 255);
  }
  const chunks = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header), pngChunk('IDAT', zlibSync(pixels)), pngChunk('IEND', new Uint8Array())];
  const result = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0)); let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; } return result;
}
const starter = starterImage();
export function createWorkspace(name = 'Untitled mod') {
  const id = String(name).toLowerCase().normalize('NFKD').replace(/[^a-z\d]+/g, '-').replace(/^-|-$/g, '').slice(0, 100) || 'untitled-mod';
  return { manifest: { format: 'hayya-mod', formatVersion: MOD_FORMAT_VERSION, id, name: String(name).slice(0, 80), version: '1.0.0', author: '', description: '',
    assets: { terrain: {}, cells: Array.from({ length: 10 }, (_, index) => ({ level: index + 1, image: 'assets/starter.png' })) },
    options: { spriteFit: 'cover', spriteAnchor: 'front', orientation: 'full' }, settings: { baseRadius: 18, radiusGrowth: 1.08 } },
    files: new Map([['assets/starter.png', starter.slice()]]), originalFormatVersion: MOD_FORMAT_VERSION };
}
const resourceHashes = new WeakMap();
function contentHash(value) {
  const bytes = bytesOf(value); let result = resourceHashes.get(bytes);
  if (!result) {
    let a = 2166136261, b = 0x9e3779b9;
    for (const byte of bytes) { a = Math.imul(a ^ byte, 16777619); b = Math.imul(b ^ byte, 2246822519); }
    result = (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0'); resourceHashes.set(bytes, result);
  }
  return result;
}
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (object(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
  return value;
}
/** Resource byte arrays are immutable; setResource replaces them on edits. */
export function stableSnapshot(manifest, files) {
  if (manifest?.manifest && files === undefined) ({ manifest, files } = manifest);
  const resources = [...fileMap(files)].filter(([path]) => path !== 'mod.json').sort(([a], [b]) => a.localeCompare(b, 'en'))
    .map(([path, bytes]) => [path, bytesOf(bytes).length, contentHash(bytes)]);
  return JSON.stringify([sorted(manifest), resources]);
}
export const isDirty = (snapshot, manifest, files) => snapshot !== stableSnapshot(manifest, files);
