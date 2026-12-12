import {
  createWorkspace, editableManifest, importArchive, collectResourceReferences,
  OPTION_FIELDS, METADATA_FIELDS, SETTING_GROUPS, DEFAULT_SETTINGS, MOD_LIMITS,
  suggestResourcePath, resourcePath, renameResource, removeResource, validateWorkspace, stableSnapshot,
} from './model.js';
import { createModEditorPreview } from './preview.js';
import { normalizeModManifest } from '../web/mods.js';

const $ = selector => document.querySelector(selector);
const textValue = value => value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
const escape = value => textValue(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const imageFile = path => /\.(png|jpe?g|webp|gif|bmp)$/i.test(path);
const imageMime = path => ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' }[path.split('.').at(-1).toLowerCase()] || 'image/png');
const humanize = value => String(value).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, character => character.toUpperCase());
const bytesText = bytes => bytes >= 1048576 ? (bytes / 1048576).toFixed(2) + ' MiB' : bytes >= 1024 ? (bytes / 1024).toFixed(1) + ' KiB' : bytes + ' B';
const own = (value, key) => Object.prototype.hasOwnProperty.call(value ?? {}, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = value => structuredClone(value);
const integerSettings = new Set(['initialCells', 'factionCount', 'startLevel', 'maxCells', 'maxMemory', 'tailLength', 'tailPerMeal', 'maxTailLength', 'minimumWalkableDesktop', 'minimumWalkableMobile']);
const state = {
  session: null, doc: null, tab: 'details', level: 1, history: [], future: [],
  busy: false, previewStatus: { state: 'loading' }, validation: null,
  settingsQuery: '', settingsGroup: '', resourceQuery: '', resourceFilter: 'used',
  picker: null, urls: new Map(), previewGeneration: 0, mergeKey: null, mergeAt: 0,
};
let previewTimer = 0, toastTimer = 0, dialogResolve = null, loadGeneration = 0;
const preview = createModEditorPreview({ host: $('#preview-host'), onStatus(status) {
  state.previewStatus = status; renderValidation(); renderHeader();
} });

function getAt(path, target = state.doc?.manifest) {
  return String(path).split('.').reduce((value, key) => value?.[key], target);
}
function setAt(path, value, target = state.doc.manifest) {
  const parts = String(path).split('.');
  if (parts.some(part => ['__proto__', 'constructor', 'prototype'].includes(part))) throw Error('Unsupported field path.');
  let parent = target;
  for (const part of parts.slice(0, -1)) {
    if (!object(parent[part]) && !Array.isArray(parent[part])) parent[part] = {};
    parent = parent[part];
  }
  if (value === undefined) delete parent[parts.at(-1)]; else parent[parts.at(-1)] = value;
}
function fingerprint(doc = state.doc) {
  if (!doc) return '';
  return stableSnapshot(doc.manifest, doc.overrides) + ':' + [...doc.removed].sort().join('|') + ':' + (doc.rawBroken || doc.rawPending ? doc.rawText : '');
}
function dirty() { return !!state.doc && (!state.doc.folder || fingerprint() !== state.doc.clean); }
function snapshot() {
  const doc = state.doc;
  return { manifest: clone(doc.manifest), entries: new Map(doc.entries), overrides: new Map(doc.overrides),
    removed: new Set(doc.removed), rawBroken: doc.rawBroken, rawPending: doc.rawPending, rawText: doc.rawText, level: state.level };
}
function restore(value) {
  Object.assign(state.doc, { manifest: clone(value.manifest), entries: new Map(value.entries), overrides: new Map(value.overrides),
    removed: new Set(value.removed), rawBroken: value.rawBroken, rawPending: value.rawPending, rawText: value.rawText });
  state.level = value.level; state.mergeKey = null; renderAll(); schedulePreview();
}
function change(mutator, { render = true, key = null, preserveRaw = false } = {}) {
  if (!state.doc) return;
  const now = Date.now();
  if (!key || state.mergeKey !== key || now - state.mergeAt > 900) {
    state.history.push(snapshot()); if (state.history.length > 40) state.history.shift();
  }
  state.mergeKey = key; state.mergeAt = now; state.future.length = 0;
  mutator(); if (!preserveRaw) { state.doc.rawText = null; state.doc.rawPending = false; }
  if (render) renderContent();
  renderHeader(); renderLibrary(); schedulePreview();
}
function undo() { if (!state.history.length || !state.doc) return; state.future.push(snapshot()); restore(state.history.pop()); }
function redo() { if (!state.future.length || !state.doc) return; state.history.push(snapshot()); restore(state.future.pop()); }
function toast(message, error = false) {
  clearTimeout(toastTimer); const element = $('#toast'); element.textContent = message;
  element.className = 'toast show' + (error ? ' error' : ''); toastTimer = setTimeout(() => { element.className = 'toast'; }, error ? 6500 : 3400);
}
async function api(path, { method = 'GET', body, blob = false } = {}) {
  const headers = {};
  if (method !== 'GET') headers['X-Hayya-Editor-Token'] = state.session?.token ?? '';
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (!response.ok) {
    let value; try { value = await response.json(); } catch { value = {}; }
    const error = Error(value.error || value.message || 'The editor could not complete this operation.');
    error.status = response.status; throw error;
  }
  return blob ? response : response.json();
}
function revokeUrls() { for (const url of state.urls.values()) URL.revokeObjectURL(url); state.urls.clear(); }
function resourceUrl(path, doc = state.doc) {
  if (!path || !doc || doc.removed.has(path)) return '';
  const bytes = doc.overrides.get(path);
  if (bytes) {
    if (!state.urls.has(bytes)) state.urls.set(bytes, URL.createObjectURL(new Blob([bytes], { type: imageMime(path) })));
    return state.urls.get(bytes);
  }
  return doc.folder ? '/api/resource?folder=' + encodeURIComponent(doc.folder) + '&path=' + encodeURIComponent(path) : '';
}
async function getResource(path, doc = state.doc) {
  if (!doc || doc.removed.has(path)) throw Error('Resource is missing: ' + path);
  if (doc.overrides.has(path)) return doc.overrides.get(path);
  if (doc.cache.has(path)) return doc.cache.get(path);
  if (!doc.folder || !doc.entries.has(path)) throw Error('Add the image before using it: ' + path);
  const response = await fetch('/api/resource?folder=' + encodeURIComponent(doc.folder) + '&path=' + encodeURIComponent(path));
  if (!response.ok) throw Error('Could not read resource: ' + path);
  const value = new Uint8Array(await response.arrayBuffer()); doc.cache.set(path, value); return value;
}
function references() {
  try { return collectResourceReferences(state.doc?.manifest); } catch { return []; }
}
function existingEntries() {
  return [...(state.doc?.entries.values() ?? [])].filter(entry => !state.doc.removed.has(entry.path));
}
function loadedFiles(doc = state.doc) {
  const files = new Map([...doc.cache, ...doc.overrides]);
  for (const path of doc.removed) files.delete(path);
  return files;
}
function documentFrom(opened, workspace = null) {
  const rawBroken = opened && !object(opened.manifest);
  const manifest = workspace?.manifest ?? (rawBroken ? { format: 'hayya-mod', formatVersion: 3, name: opened.folder, assets: {}, settings: {}, options: {} } : editableManifest(opened.manifest));
  const files = workspace?.files ?? new Map();
  const entries = workspace ? new Map([...files].map(([path, bytes]) => [path, { path, bytes: bytes.length, mime: imageFile(path) ? imageMime(path) : 'text/plain' }]))
    : new Map(opened.files.filter(entry => entry.path !== 'mod.json').map(entry => [entry.path, entry]));
  const doc = { folder: opened?.folder ?? null, path: opened?.path ?? null, revision: opened?.revision ?? null,
    manifest, entries, cache: new Map(), overrides: new Map(files), removed: new Set(), rawBroken,
    rawText: rawBroken ? opened.manifestText : null, originalManifestText: opened?.manifestText ?? null, rawPending: false, clean: '' };
  doc.clean = fingerprint(doc); return doc;
}
function activate(doc) {
  revokeUrls(); state.doc = doc; state.history = []; state.future = []; state.mergeKey = null;
  const firstLevel = Array.isArray(doc.manifest.assets?.cells) ? Number(doc.manifest.assets.cells[0]?.level) : 1;
  state.level = Number.isInteger(firstLevel) && firstLevel >= 1 && firstLevel <= 10 ? firstLevel : 1;
  state.previewStatus = { state: 'loading' }; state.validation = null;
  if (doc.rawBroken) state.tab = 'manifest';
  preview.setActive(true); renderAll(); schedulePreview(true);
  const url = new URL(location.href); if (doc.folder) url.searchParams.set('mod', doc.folder); else url.searchParams.delete('mod');
  history.replaceState(null, '', url);
}
function renderHeader() {
  const doc = state.doc, isDirty = dirty();
  $('#document-name').textContent = textValue(doc?.manifest.name) || (doc ? 'Untitled mod' : 'Mod editor');
  $('#document-status').textContent = !doc ? 'No mod open' : !doc.folder ? 'New draft' : isDirty ? 'Unsaved changes' : 'Saved';
  $('#document-status').classList.toggle('dirty', isDirty);
  $('#document-location').textContent = doc?.path || (doc ? 'Not saved to a folder yet' : 'Create a world, then see it come to life.');
  $('#save-mod').disabled = !doc || state.busy || !!doc.rawBroken || !!doc.rawPending || !isDirty;
  $('#save-mod').textContent = state.busy ? 'Working…' : 'Save folder';
  $('#export-mod').disabled = !doc || state.busy || state.previewStatus.state !== 'ready' || state.validation?.ok !== true;
  $('#undo').disabled = !state.history.length || state.busy; $('#redo').disabled = !state.future.length || state.busy;
  $('#save-as').disabled = !doc || state.busy || !!doc?.rawBroken || !!doc?.rawPending;
  $('#reload-mod').disabled = !doc?.folder || state.busy;
  $('#trash-mod').disabled = !doc?.folder || state.busy;
  document.title = (isDirty ? '• ' : '') + (textValue(doc?.manifest.name) || 'Hayya') + ' · Mod editor';
}
function renderLibrary() {
  if (!state.session) return;
  const query = $('#library-search').value.toLowerCase();
  $('#root-path').textContent = state.session.root; $('#root-path').title = state.session.root;
  const mods = (state.session.mods ?? []).filter(mod => (mod.name + ' ' + mod.folder).toLowerCase().includes(query));
  $('#mod-list').innerHTML = mods.length ? mods.map(mod =>
    '<button type="button" class="mod-item' + (state.doc?.folder === mod.folder ? ' active' : '') + '" data-folder="' + escape(mod.folder) + '">' +
      '<span class="mod-thumb">' + (mod.preview ? '<img src="/api/resource?folder=' + encodeURIComponent(mod.folder) + '&amp;path=' + encodeURIComponent(mod.preview) + '" loading="lazy" alt="">' : '◌') + '</span>' +
      '<span class="mod-item-text"><strong>' + escape(mod.name || mod.folder) + '</strong><small>' + escape(mod.error ? 'Needs attention' : mod.version ? mod.folder + ' · ' + mod.version : mod.folder) + '</small></span></button>').join('')
    : '<p class="empty-message">' + (query ? 'No mods match your search.' : 'No mod folders here yet. Create a new mod or open a .hymod file.') + '</p>';
}
function renderValidation() {
  const element = $('#validation-banner'), status = state.previewStatus;
  if (!state.doc) { element.className = 'validation-banner'; element.innerHTML = '<span class="status-dot"></span><span>Select a mod to begin.</span>'; return; }
  const errors = state.validation?.errors ?? [];
  if (state.doc.rawBroken || errors.length || status.state === 'error') {
    const messages = state.doc.rawBroken ? ['The manifest contains invalid JSON. Open Manifest to repair it.'] : errors.length ? errors : [status.message || 'The draft could not be previewed.'];
    element.className = 'validation-banner error';
    element.innerHTML = '<span class="status-dot"></span><details><summary>' + escape(messages[0]) + (messages.length > 1 ? ' +' + (messages.length - 1) + ' more' : '') + '</summary><ul>' + messages.map(message => '<li>' + escape(message) + '</li>').join('') + '</ul></details>';
  } else if (status.state === 'ready') {
    const resources = state.validation?.resourceCount ?? references().length;
    element.className = 'validation-banner';
    element.innerHTML = '<span class="status-dot"></span><span>Preview current · ' + resources + ' images' +
      (Number.isFinite(status.pixelBytes) ? ' · ' + bytesText(status.pixelBytes) + ' / 24 MiB graphics' : '') + '</span>';
  } else {
    element.className = 'validation-banner loading'; element.innerHTML = '<span class="status-dot"></span><span>Updating live preview…</span>';
  }
}
function intro(title, description) { return '<div class="section-intro"><h3>' + escape(title) + '</h3><p>' + escape(description) + '</p></div>'; }
function fieldHtml(field, path, { optional = false, value = getAt(path), className = '', humanRow = false } = {}) {
  const present = value !== undefined && value !== null, defaultValue = field.default ?? (path.startsWith('settings.') ? DEFAULT_SETTINGS[field.key] : '');
  const display = present ? value : defaultValue, id = 'field-' + path.replaceAll('.', '-');
  const label = field.label || humanize(field.key), required = !optional && ['name', 'id'].includes(field.key);
  const attrs = ' data-field="' + escape(path) + '" id="' + id + '"' + (optional && !present ? ' disabled' : '') + (required ? ' required' : '');
  let control;
  if (field.type === 'boolean') control = '<label class="checkbox-row"><input type="checkbox"' + attrs + (display ? ' checked' : '') + '><span>' + escape(display ? 'On' : 'Off') + '</span></label>';
  else if (field.type === 'select') control = '<select' + attrs + '>' + field.options.map(option => '<option value="' + escape(option.value) + '"' + (String(display) === String(option.value) ? ' selected' : '') + '>' + escape(option.label) + '</option>').join('') + '</select>';
  else if (field.type === 'textarea') control = '<textarea' + attrs + ' rows="3"' + (field.maxLength ? ' maxlength="' + field.maxLength + '"' : '') + '>' + escape(display) + '</textarea>';
  else if (field.type === 'color') control = '<div class="color-control"><input type="color"' + attrs + ' value="' + escape(display || '#ffffff') + '"><input type="text" data-field="' + escape(path) + '" aria-label="' + escape(label) + ' hexadecimal color" value="' + escape(display) + '" pattern="#[0-9a-fA-F]{6}"' + (optional && !present ? ' disabled' : '') + '></div>';
  else if (field.type === 'colors') control = '<div class="color-array">' + (Array.isArray(display) ? display : []).map((color, index) => '<label><input type="color" data-field="' + escape(path + '.' + index) + '" value="' + escape(color) + '" aria-label="' + escape(label + ' ' + (index + 1)) + '"' + (optional && !present ? ' disabled' : '') + '><span>' + (index + 1) + '</span></label>').join('') + '</div>';
  else if (field.type === 'number') {
    const integer = humanRow || /^assets\..*\.(frames|columns|rows|chase_line|chase_frames|flee_line|flee_frames|attack_line|attack_frames)$/.test(path) || path.startsWith('settings.') && integerSettings.has(field.key);
    control = '<input type="number"' + attrs + ' value="' + escape(humanRow && present ? Number(display) + 1 : display) + '" min="' + (humanRow ? 1 : field.min ?? 0) + '" max="' + (humanRow ? Number(field.max) + 1 : field.max ?? 100000) + '" step="' + (integer ? 1 : 'any') + '"' + (humanRow ? ' data-human-row="true"' : '') + '>';
  }
  else control = '<input type="text"' + attrs + ' value="' + escape(display) + '"' + (field.maxLength ? ' maxlength="' + field.maxLength + '"' : '') + (field.key === 'id' ? ' pattern="[a-zA-Z0-9][a-zA-Z0-9._\\x2d]{0,99}"' : '') + '>';
  return '<div class="field ' + escape(className) + (optional && !present ? ' inherited' : '') + '"><div class="field-label"><label for="' + id + '">' + escape(label) + '</label>' +
    (optional ? '<label class="override-toggle"><input type="checkbox" data-override="' + escape(path) + '" data-default="' + escape(JSON.stringify(defaultValue)) + '"' + (present ? ' checked' : '') + '> Override</label>' : '') +
    '</div>' + control + (field.help ? '<small>' + escape(field.help) + '</small>' : '') + '</div>';
}
function assignment(path, label, help, { required = false, image = getAt(path), showSheet = false } = {}) {
  const source = resourceUrl(image);
  return '<div class="resource-assignment"><div class="resource-image">' + (source ? '<img src="' + escape(source) + '" alt="">' : '<span class="placeholder">◇</span>') + '</div>' +
    '<div class="resource-assignment-text"><strong>' + escape(label) + (required ? ' <span class="muted">· required</span>' : '') + '</strong><span class="resource-path" title="' + escape(image || '') + '">' + escape(image || help || 'No image assigned') + '</span>' +
    '<div class="resource-buttons"><button class="button small" type="button" data-pick="' + escape(path) + '">' + (image ? 'Change image' : 'Choose image') + '</button>' +
    (image ? '<button class="button small" type="button" data-clear="' + escape(path) + '">Clear assignment</button>' : '') + '</div></div></div>' +
    (showSheet && source ? '<div class="sheet-preview"><img src="' + escape(source) + '" alt="' + escape(label) + '"><small>' + escape(help || 'The complete resource is kept in your library.') + '</small></div>' : '');
}
function renderDetails() {
  return intro('Make it your world', 'Give this mod a name, then choose how its artwork behaves. Every setting has a default; override only what your design needs.') +
    '<section class="panel"><div class="field-grid">' + METADATA_FIELDS.map(field => fieldHtml(field, field.key, { className: field.key === 'description' ? 'wide' : '' })).join('') +
    '</div><p class="metadata-note">Hayya graphical mod · Format 3 · ' + (Array.isArray(state.doc.manifest.assets?.cells) ? state.doc.manifest.assets.cells.length : 0) + ' creature designs</p></section>' +
    '<div class="section-heading"><div><h4>Artwork behavior</h4><p>Fixed options that travel with the mod.</p></div></div><section class="panel"><div class="field-grid">' +
    OPTION_FIELDS.map(field => fieldHtml(field, 'options.' + field.key, { optional: true })).join('') + '</div></section>';
}
function cells() { return Array.isArray(state.doc?.manifest.assets?.cells) ? state.doc.manifest.assets.cells : []; }
function renderCreatures() {
  const designs = cells(), selected = designs.find(cell => Number(cell.level) === Number(state.level)), index = designs.indexOf(selected);
  let html = intro('Creature designs', 'Build a family of up to ten levels. Assign existing artwork or add images, then describe the sprite sheet. Missing levels reuse the closest design.');
  html += '<div class="level-strip">' + Array.from({ length: 10 }, (_, level) => {
    const row = designs.find(cell => Number(cell.level) === level + 1), url = row?.image && resourceUrl(row.image);
    return '<button type="button" class="level-button' + (row ? '' : ' empty') + (state.level === level + 1 ? ' active' : '') + '" data-level="' + (level + 1) + '" title="' + (row ? 'Edit level ' : 'Add level ') + (level + 1) + '"><span>' + (url ? '<img src="' + escape(url) + '" alt="">' : '+') + '</span>' + (level + 1) + '</button>';
  }).join('') + '</div>';
  if (!selected) return html + '<section class="panel subtle"><h4>No design at level ' + state.level + '</h4><p class="inline-note">Add this level to give it its own artwork. Otherwise Hayya uses the nearest available design.</p><button class="button primary" type="button" data-action="add-level" style="margin-top:14px">＋ Add level ' + state.level + '</button></section>';
  const base = 'assets.cells.' + index, animated = ['frames', 'columns', 'rows'].some(key => own(selected, key));
  html += '<section class="panel"><div class="panel-title"><div><h4>Level ' + state.level + '</h4><p>Body artwork and optional extra layers.</p></div><div class="creature-actions"><button type="button" class="button small" data-action="duplicate-level">Copy level…</button><button type="button" class="button small danger-text" data-action="remove-level">Remove</button></div></div>' +
    assignment(base + '.image', 'Body image or sprite sheet', 'Transparent artwork keeps the silhouette clean.', { required: true, showSheet: true }) +
    assignment(base + '.mask', 'Faction color mask', 'White recolors; black protects. Use the same sheet layout.') +
    assignment(base + '.tail', 'Separate tail', 'Optional. Leave empty when the tail is inside the body image.') +
    fieldHtml({ key: 'factionBaseHue', label: 'Original faction hue (degrees)', type: 'number', min: 0, max: 360, step: 1, default: getAt('options.factionBaseHue') ?? 210,
      help: 'The hue painted into the recolorable areas of this design.' }, base + '.factionBaseHue', { optional: true }) + '</section>';
  html += '<section class="panel"><div class="toggle-line"><div><h4>Animate a sprite sheet</h4><p>Movement uses the first row. Fixed images need no sheet settings.</p></div><input type="checkbox" aria-label="Animate this creature" data-animation="' + index + '"' + (animated ? ' checked' : '') + '></div>';
  if (animated) {
    const columns = Number(selected.columns ?? selected.frames ?? 1), rows = Number(selected.rows ?? 1);
    html += '<div class="field-grid" style="margin-top:18px">' +
      fieldHtml({ key: 'columns', label: 'Columns', type: 'number', min: 1, max: 16, default: columns }, base + '.columns', { value: selected.columns ?? columns }) +
      fieldHtml({ key: 'rows', label: 'Rows', type: 'number', min: 1, max: 16, default: rows }, base + '.rows', { value: selected.rows ?? rows }) +
      fieldHtml({ key: 'frames', label: 'Movement frames', type: 'number', min: 1, max: columns, default: columns, help: 'Play this many frames from row 1.' }, base + '.frames', { value: selected.frames ?? columns }) + '</div>';
    html += '<p class="inline-note">Rows are shown starting at 1 here. The manifest stores row numbers starting at 0. Sprite loops run at 8 frames per scene second.</p>';
    for (const [key, label] of [['chase', 'Chasing'], ['flee', 'Fleeing'], ['attack', 'Attacking']]) {
      const enabled = own(selected, key + '_line') || own(selected, key + '_frames');
      html += '<div class="state-row"><div class="toggle-line"><div><h4>' + label + '</h4><p>' + (enabled ? 'Use a separate animation row.' : 'Uses the movement loop.') + '</p></div><input type="checkbox" aria-label="Separate ' + label.toLowerCase() + ' animation" data-state="' + key + '" data-index="' + index + '"' + (enabled ? ' checked' : '') + '></div>';
      if (enabled) html += '<div class="field-grid">' +
        fieldHtml({ key: key + '_line', label: label + ' row', type: 'number', min: 0, max: rows - 1, default: 0 }, base + '.' + key + '_line', { humanRow: true }) +
        fieldHtml({ key: key + '_frames', label: 'Frames', type: 'number', min: 1, max: columns, default: columns }, base + '.' + key + '_frames') + '</div>';
      html += '</div>';
    }
  }
  return html + '</section>';
}
function renderLandscape() {
  let html = intro('Landscape materials', 'Give the open surface, obstacles and their shoreline a material. A tile atlas can mix several variations without changing the terrain shape.');
  for (const [key, label, help] of [['playground', 'Playground surface', 'The open area creatures move across.'], ['filler', 'Obstacle terrain', 'The solid islands and rocks creatures swim around.'], ['border', 'Shore border', 'An optional strip drawn along obstacle edges.']]) {
    const path = 'assets.terrain.' + key, resource = getAt(path), tiled = object(resource), image = tiled ? resource.image : resource;
    html += '<section class="panel"><div class="panel-title"><div><h4>' + label + '</h4><p>' + help + '</p></div></div>' +
      assignment(path + (tiled ? '.image' : ''), label + ' image', help, { image, showSheet: !!image });
    if (key !== 'border') {
      html += '<div class="toggle-line"><div><h4>Use multiple tiles</h4><p>Split the image into rows and columns, then place tiles randomly.</p></div><input type="checkbox" aria-label="Use multiple ' + label.toLowerCase() + ' tiles" data-terrain-grid="' + key + '"' + (tiled ? ' checked' : '') + '></div>';
      if (tiled) {
        const columns = resource.columns ?? 1, rows = resource.rows ?? 1, weights = resource.weights;
        html += '<div class="field-grid" style="margin-top:16px">' + ['columns', 'rows'].map(axis => fieldHtml({ key: axis, label: humanize(axis), type: 'number', min: 1, max: 16, default: 1 }, path + '.' + axis, { value: resource[axis] ?? 1 })).join('') + '</div>' +
          '<label class="checkbox-row" style="margin-top:17px"><input type="checkbox" data-terrain-weights="' + key + '"' + (Array.isArray(weights) ? ' checked' : '') + '> Custom tile likelihoods</label>';
        if (Array.isArray(weights)) {
          const sum = weights.reduce((total, value) => total + (Number(value) || 0), 0), url = resourceUrl(image);
          html += '<div class="tile-weights">' + Array.from({ length: columns * rows }, (_, tile) => {
            const x = tile % columns, y = Math.floor(tile / columns);
            return '<div class="tile-weight"><div class="tile-swatch" style="' + (url ? 'background-image:url(&quot;' + escape(url) + '&quot;);background-size:' + columns * 100 + '% ' + rows * 100 + '%;background-position:' + (columns === 1 ? 0 : x / (columns - 1) * 100) + '% ' + (rows === 1 ? 0 : y / (rows - 1) * 100) + '%' : '') + '"></div><label>Tile ' + (tile + 1) + ' · ' + (sum > 0 ? Math.round((Number(weights[tile]) || 0) / sum * 100) : 0) + '%<input type="number" aria-label="' + label + ' tile ' + (tile + 1) + ' weight" min="0" step="any" data-field="' + path + '.weights.' + tile + '" value="' + escape(weights[tile] ?? 1) + '"></label></div>';
          }).join('') + '</div><p class="inline-note">Weights are relative: 60, 25, 10 and 5 work just like 0.60, 0.25, 0.10 and 0.05. At least one tile must have a positive weight.</p>';
        }
      }
    }
    html += '</section>';
  }
  html += '<section class="panel"><div class="field-grid">' + OPTION_FIELDS.filter(field => ['tileSize', 'borderWidth'].includes(field.key)).map(field => fieldHtml(field, 'options.' + field.key, { optional: true })).join('') + '</div></section>';
  return html;
}
function renderEffects() {
  let html = intro('Birth and death effects', 'Add a single image or a short sprite sequence. These visual effects use Hayya’s existing birth and death events.');
  for (const [key, label, help] of [['birth', 'Birth effect', 'Played when a creature appears.'], ['death', 'Death effect', 'Played when a creature dies.']]) {
    let value = getAt('assets.' + key); if (typeof value === 'string') value = { image: value };
    html += '<section class="panel"><div class="panel-title"><div><h4>' + label + '</h4><p>' + help + '</p></div><input type="checkbox" aria-label="Enable ' + label.toLowerCase() + '" data-effect="' + key + '"' + (value ? ' checked' : '') + '></div>';
    if (value) html += assignment('assets.' + key + '.image', label + ' sheet', 'Frames read from left to right, then top to bottom.', { required: true, image: value.image, showSheet: true }) +
      '<div class="field-grid">' + [['frames', 'Animation frames'], ['columns', 'Columns'], ['rows', 'Rows']].map(([name, title]) => fieldHtml({ key: name, label: title, type: 'number', min: 1, max: MOD_LIMITS.animationFrames, default: 1 }, 'assets.' + key + '.' + name, { value: value[name] ?? 1 })).join('') + '</div>';
    else html += '<p class="inline-note">No image effect assigned. Hayya keeps its standard appearance.</p>';
    html += '</section>';
  }
  return html;
}
function renderDefaults() {
  const query = state.settingsQuery.toLowerCase(), groups = SETTING_GROUPS.filter(group => group.fields.length && (!state.settingsGroup || group.title === state.settingsGroup));
  let html = intro('App defaults', 'Set the starting look and behavior offered by this mod. Fields without an override inherit Hayya’s defaults, and people can still adjust them after loading.');
  html += '<div class="defaults-toolbar"><input id="settings-search" type="search" aria-label="Search app defaults" placeholder="Find a setting…" value="' + escape(state.settingsQuery) + '"><select id="settings-group" aria-label="Settings category"><option value="">All categories</option>' +
    SETTING_GROUPS.filter(group => group.fields.length).map(group => '<option' + (state.settingsGroup === group.title ? ' selected' : '') + '>' + escape(group.title) + '</option>').join('') + '</select></div>';
  let count = 0;
  for (const group of groups) {
    const fields = group.fields.filter(field => (field.key + ' ' + (field.label || humanize(field.key)) + ' ' + (field.help || '')).toLowerCase().includes(query));
    if (!fields.length) continue; count += fields.length;
    html += '<section class="panel settings-group"><h4>' + escape(group.title) + '</h4>' +
      fields.map(field => '<div class="settings-field">' + fieldHtml(field, 'settings.' + field.key, { optional: true }) + '</div>').join('') + '</section>';
  }
  return html + (!count ? '<p class="empty-message">No settings match your search.</p>' : '');
}
function renderResources() {
  const refs = references(), counts = new Map();
  for (const ref of refs) counts.set(ref.path, (counts.get(ref.path) || 0) + 1);
  const entries = existingEntries().filter(entry => entry.path.toLowerCase().includes(state.resourceQuery.toLowerCase()) &&
    (state.resourceFilter === 'all' || state.resourceFilter === 'used' && counts.has(entry.path) || state.resourceFilter === 'unused' && !counts.has(entry.path)));
  return intro('Resource library', 'Add or replace artwork, rename files and inspect where they are used. Clearing an assignment keeps its image here; deleting a file is staged until you save.') +
    '<button type="button" class="drop-zone" data-action="upload-resources"><strong>＋ Add artwork or drop files here</strong><span>PNG, JPEG, WebP, GIF, BMP · README and text files are supported too.</span></button>' +
    '<div class="resources-toolbar"><input id="resource-filter-search" type="search" aria-label="Search resources" placeholder="Search file names…" value="' + escape(state.resourceQuery) + '"><select id="resource-filter" aria-label="Resource filter"><option value="used"' + (state.resourceFilter === 'used' ? ' selected' : '') + '>Used by this mod</option><option value="all"' + (state.resourceFilter === 'all' ? ' selected' : '') + '>All project files</option><option value="unused"' + (state.resourceFilter === 'unused' ? ' selected' : '') + '>Not currently used</option></select></div>' +
    '<div class="resource-list">' + (entries.length ? entries.slice(0, 300).map(entry => {
      const used = refs.filter(ref => ref.path === entry.path), url = imageFile(entry.path) ? resourceUrl(entry.path) : '';
      return '<div class="resource-row"><div class="resource-image">' + (url ? '<img src="' + escape(url) + '" loading="lazy" alt="">' : '<span class="placeholder">▤</span>') + '</div><div class="resource-row-info"><strong>' + escape(entry.path) + '</strong><small>' + bytesText(entry.bytes || 0) + ' · <span class="' + (used.length ? 'reference-badge' : '') + '">' + (used.length ? escape(used.map(ref => ref.label).join(', ')) : 'Not currently assigned') + '</span></small></div><div class="resource-buttons"><button type="button" class="button small" data-inspect="' + escape(entry.path) + '">Inspect</button><button type="button" class="button small" data-replace="' + escape(entry.path) + '">Replace</button><button type="button" class="button small" data-rename="' + escape(entry.path) + '">Rename</button><button type="button" class="button small danger-text" data-remove-file="' + escape(entry.path) + '">Delete</button></div></div>';
    }).join('') : '<p class="empty-message">No matching resources. Add an image or change the filter.</p>') + '</div>' +
    (entries.length > 300 ? '<p class="inline-note">Showing 300 files. Search to narrow this list.</p>' : '');
}
function renderManifest() {
  return intro('Advanced manifest', 'Edit the complete mod.json when you need exact control. Apply the JSON to update the forms and live preview. Extra fields are preserved.') +
    '<textarea id="manifest-json" class="manifest-editor" spellcheck="false" aria-label="Mod manifest JSON">' + escape(state.doc.rawText ?? JSON.stringify(state.doc.manifest, null, 2)) + '</textarea>' +
    '<div class="manifest-actions"><p>Current format: 3 · Changes are validated before export.</p><div class="resource-buttons"><button type="button" class="button" data-action="discard-manifest">Discard JSON edits</button><button type="button" class="button primary" data-action="apply-manifest">Apply JSON</button></div></div><p id="manifest-error" class="dialog-error" role="alert"></p>';
}
function renderContent() {
  const target = $('#editor-content');
  const active = document.activeElement, wasEditing = target.contains(active);
  const focusAttribute = wasEditing ? ['data-field', 'data-override', 'data-animation', 'data-state', 'data-terrain-grid', 'data-terrain-weights', 'data-effect', 'data-level', 'data-action'].find(key => active.hasAttribute(key)) : null;
  const focusValue = focusAttribute ? active.getAttribute(focusAttribute) : null;
  let selection = null; try { if (wasEditing && active.selectionStart !== null) selection = [active.selectionStart, active.selectionEnd]; } catch {}
  for (const button of $('#editor-tabs').children) { const selected = button.dataset.tab === state.tab; button.setAttribute('aria-selected', String(selected)); button.tabIndex = selected ? 0 : -1; }
  target.setAttribute('aria-labelledby', 'tab-' + state.tab);
  if (!state.doc) return;
  const renderers = { details: renderDetails, creatures: renderCreatures, landscape: renderLandscape, effects: renderEffects, defaults: renderDefaults, resources: renderResources, manifest: renderManifest };
  try { target.innerHTML = renderers[state.tab](); }
  catch (error) { target.innerHTML = intro('This draft needs a little repair', error.message) + '<button type="button" class="button" data-action="open-manifest">Open the manifest</button>'; }
  if (focusAttribute) {
    const replacement = [...target.querySelectorAll('[' + focusAttribute + ']')].find(element => element.getAttribute(focusAttribute) === focusValue);
    replacement?.focus({ preventScroll: true });
    try { if (selection) replacement?.setSelectionRange(...selection); } catch {}
  }
}
function renderAll() { renderHeader(); renderLibrary(); renderContent(); renderValidation(); }
function schedulePreview(immediate = false) {
  clearTimeout(previewTimer); state.previewStatus = { state: 'loading' }; state.validation = null; renderValidation(); renderHeader();
  previewTimer = setTimeout(updatePreview, immediate ? 0 : 420);
}
async function updatePreview() {
  const doc = state.doc, generation = ++state.previewGeneration;
  if (!doc) return;
  if (doc.rawBroken || doc.rawPending) { const message = doc.rawBroken ? 'Repair the manifest JSON before previewing.' : 'Apply the manifest changes to update the preview and export.'; state.validation = { ok: false, errors: [message] }; preview.invalidate(message); renderValidation(); renderHeader(); return; }
  try {
    const rows = doc.manifest.assets?.cells;
    if (Array.isArray(rows)) {
      if (!rows.length) throw Error('Add at least one creature design to preview and export this mod.');
      const missingBody = rows.find(row => object(row) && (typeof row.image !== 'string' || !row.image.trim()));
      if (missingBody) throw Error('Level ' + (Number(missingBody.level) || 1) + ' needs a body image. Choose one in Creatures.');
    }
    for (const [key, label] of [['birth', 'birth'], ['death', 'death']]) {
      const effect = doc.manifest.assets?.[key];
      if (object(effect) && !effect.image) throw Error('Choose an image for the ' + label + ' effect, or switch it off.');
    }
    normalizeModManifest(doc.manifest);
    const refs = [...new Set(collectResourceReferences(doc.manifest).map(ref => ref.path))];
    const declaredBytes = refs.reduce((total, path) => total + (doc.entries.get(path)?.bytes ?? doc.overrides.get(path)?.length ?? 0), 0);
    if (declaredBytes > MOD_LIMITS.uncompressedBytes) throw Error('The assigned artwork exceeds the 64 MiB resource limit. Choose smaller images.');
    const values = await Promise.all(refs.map(async path => [path, await getResource(path, doc)]));
    const files = new Map(values);
    if (doc.entries.has('README.md') && !doc.removed.has('README.md')) files.set('README.md', await getResource('README.md', doc));
    const validation = validateWorkspace(doc.manifest, files);
    if (generation !== state.previewGeneration || doc !== state.doc) return;
    state.validation = validation;
    const invalidInput = $('#editor-content').querySelector('input:invalid, select:invalid, textarea:invalid');
    if (invalidInput) { state.validation = { ...validation, ok: false, errors: ['Check the highlighted field before exporting.'] }; preview.invalidate(state.validation.errors[0]); renderValidation(); renderHeader(); return; }
    if (!validation.ok) { preview.invalidate(validation.errors[0]); renderValidation(); renderHeader(); return; }
    await preview.update({ manifest: clone(doc.manifest), getResource: path => getResource(path, doc) });
    if (doc === state.doc && generation === state.previewGeneration) { renderValidation(); renderHeader(); }
  } catch (error) {
    if (doc !== state.doc || generation !== state.previewGeneration) return;
    state.validation = { ok: false, errors: [error.message] }; preview.invalidate(error.message); state.previewStatus = { state: 'error', message: error.message }; renderValidation(); renderHeader();
  }
}

function setBusy(value) {
  state.busy = value; $('#editor-content').inert = value; $('#editor-tabs').inert = value; $('#mod-list').inert = value;
  $('#editor-content').setAttribute('aria-busy', String(value));
  for (const id of ['new-mod', 'import-mod', 'change-folder', 'refresh-library']) $('#' + id).disabled = value;
  renderHeader();
}
function showDialog({ title, eyebrow = 'WORKSPACE', body = '', wide = false, buttons = [{ label: 'Cancel', value: 'cancel' }, { label: 'Continue', value: 'confirm', primary: true }] }) {
  const dialog = $('#dialog');
  if (dialog.open) dialog.close();
  dialog.classList.toggle('wide', wide);
  $('#dialog-title').textContent = title; $('#dialog-eyebrow').textContent = eyebrow; $('#dialog-body').innerHTML = body;
  $('#dialog-footer').innerHTML = buttons.map(button => '<button type="' + (button.value === 'cancel' ? 'button' : 'submit') + '" class="button' + (button.primary ? ' primary' : '') + (button.danger ? ' danger' : '') + '" value="' + escape(button.value) + '"' + (button.value === 'cancel' ? ' data-dialog-cancel' : '') + '>' + escape(button.label) + '</button>').join('');
  return new Promise(resolve => {
    dialogResolve = resolve; dialog.showModal();
    requestAnimationFrame(() => { $('#dialog-body input:not([type=checkbox])')?.focus(); });
  });
}
function closeDialog(action = 'cancel', values = {}) {
  const resolve = dialogResolve; dialogResolve = null;
  if ($('#dialog').open) $('#dialog').close(); resolve?.({ action, values });
}
async function canLeave() {
  if (!dirty()) return true;
  const answer = await showDialog({
    title: 'Keep your changes?',
    body: '<p>Your draft has unsaved changes. Save them before leaving, or discard this draft.</p>',
    buttons: [{ label: 'Stay here', value: 'cancel' }, { label: 'Discard draft', value: 'discard' }, { label: 'Save changes', value: 'save', primary: true }],
  });
  if (answer.action === 'discard') return true;
  if (answer.action === 'save') return await saveDocument();
  return false;
}
async function refreshLibrary() {
  const session = await api('/api/session'); state.session = session; renderLibrary(); return session;
}
async function loadMod(folder, { skipGuard = false } = {}) {
  if (state.busy || !skipGuard && !await canLeave()) return;
  const generation = ++loadGeneration; setBusy(true);
  try {
    const opened = await api('/api/mod?folder=' + encodeURIComponent(folder));
    if (generation === loadGeneration) activate(documentFrom(opened));
  } catch (error) { toast(error.message, true); }
  finally { if (generation === loadGeneration) setBusy(false); }
}
async function newDocument() {
  if (state.busy || !await canLeave()) return;
  const result = await showDialog({
    title: 'Start a new mod',
    body: '<p>Start with ten simple creature placeholders. Replace the artwork and choose which options your world needs.</p><label class="field"><span class="field-label">Mod name</span><input name="name" aria-label="New mod name" maxlength="80" placeholder="My new world" required autofocus></label>',
    buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Create mod', value: 'create', primary: true }],
  });
  if (result.action !== 'create') return;
  state.tab = 'details'; activate(documentFrom(null, createWorkspace(result.values.name))); toast('New draft created. Nothing is saved yet.');
}
async function importFile(file) {
  if (!file || state.busy || !await canLeave()) return;
  setBusy(true);
  try {
    if (file.size > MOD_LIMITS.archiveBytes) throw Error('Choose a .hymod file smaller than 32 MiB.');
    const workspace = importArchive(new Uint8Array(await file.arrayBuffer()));
    state.tab = 'details'; activate(documentFrom(null, workspace)); toast('Mod opened as a new draft. Save a folder to keep editing it.');
  } catch (error) { toast(error.message, true); }
  finally { setBusy(false); }
}
function toBase64(bytes) {
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 32768) chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)));
  return btoa(chunks.join(''));
}
async function workingPayload({ folder = state.doc.folder, copy = false, allowMissing = false } = {}) {
  const doc = state.doc, files = new Map(doc.overrides);
  if (copy || !doc.folder) {
    const paths = new Set(references().map(ref => ref.path));
    for (const entry of existingEntries()) if (/^(README|LICEN[CS]E|NOTICE|CREDITS|COPYING)(\.[^/]+)?$/i.test(entry.path)) paths.add(entry.path);
    for (const path of paths) if (!doc.removed.has(path)) {
      if (allowMissing && !doc.entries.has(path) && !doc.overrides.has(path)) continue;
      files.set(path, await getResource(path, doc));
    }
  }
  return { ...(folder ? { folder } : {}), manifest: clone(doc.manifest),
    files: [...files].filter(([path]) => !doc.removed.has(path)).map(([path, bytes]) => ({ path, data: toBase64(bytes) })),
    remove: copy ? [] : [...doc.removed], expectedRevision: copy ? null : doc.revision };
}
async function saveDocument({ copy = false } = {}) {
  const doc = state.doc;
  if (!doc || state.busy) return false;
  if (doc.rawBroken || doc.rawPending) { toast('Apply valid JSON in the Manifest section before saving.', true); state.tab = 'manifest'; renderContent(); return false; }
  let folder = copy ? null : doc.folder;
  if (!folder) {
    const suggested = String(doc.manifest.id || doc.manifest.name || 'untitled-mod').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[._-]+|[._-]+$/g, '') || 'untitled-mod';
    const result = await showDialog({
      title: copy ? 'Save an editable copy' : 'Save your mod folder',
      body: '<p>' + (copy ? 'Create a separate mod with its used artwork and newly added files.' : 'Create a folder for this mod and its artwork.') + '</p><label class="field"><span class="field-label">Folder name</span><input name="folder" aria-label="Folder name" required maxlength="100" pattern="[a-zA-Z0-9][a-zA-Z0-9._\\x2d]*" value="' + escape(suggested + (copy ? '-copy' : '')) + '"></label><p class="inline-note">Location: ' + escape(state.session.root) + '</p>',
      buttons: [{ label: 'Cancel', value: 'cancel' }, { label: copy ? 'Save copy' : 'Save folder', value: 'save', primary: true }],
    });
    if (result.action !== 'save') return false; folder = result.values.folder;
  }
  setBusy(true);
  try {
    const payload = await workingPayload({ folder, copy: copy || !doc.folder, allowMissing: true });
    const result = await api('/api/mod', { method: 'POST', body: payload });
    const savedPaths = new Set(result.files.map(entry => entry.path));
    const tab = state.tab, level = state.level, cache = new Map([...doc.cache, ...doc.overrides].filter(([path]) => savedPaths.has(path)));
    activate(documentFrom(result)); state.doc.cache = cache; state.tab = tab; state.level = level; renderContent();
    await refreshLibrary(); toast(result.message || 'Mod saved.'); return true;
  } catch (error) {
    if (error.status === 409) await showDialog({
      title: 'This folder has changed',
      body: '<p>' + escape(error.message) + '</p><p>Your draft is still here. Reload the folder or use “Save a copy” to keep both versions.</p>',
      buttons: [{ label: 'Keep editing', value: 'cancel' }],
    }); else toast(error.message, true);
    return false;
  } finally { setBusy(false); }
}
async function exportDocument() {
  if (!state.doc || state.busy || state.validation?.ok !== true || state.previewStatus.state !== 'ready') return;
  setBusy(true);
  try {
    const response = await api('/api/export', { method: 'POST', body: await workingPayload(), blob: true });
    const bytes = await response.blob(), url = URL.createObjectURL(bytes), anchor = document.createElement('a');
    anchor.href = url; anchor.download = (state.doc.manifest.id || 'hayya-mod') + '.hymod'; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 30000);
    toast('Exported ' + anchor.download + '. Your draft stays open.');
  } catch (error) { toast(error.message, true); }
  finally { setBusy(false); }
}
async function changeRoot() {
  if (state.busy || !await canLeave()) return;
  const result = await showDialog({
    title: 'Choose a mods folder',
    body: '<p>Open any existing folder containing mod subfolders. Each mod has its own mod.json and artwork.</p><label class="field"><span class="field-label">Folder path</span><input name="path" aria-label="Mods folder path" required value="' + escape(state.session.root) + '"></label><p class="inline-note">Project folder: ' + escape(state.session.defaultRoot || '') + '</p>',
    buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Open folder', value: 'open', primary: true }],
  });
  if (result.action !== 'open') return;
  setBusy(true);
  try {
    state.session = await api('/api/root', { method: 'POST', body: { path: result.values.path } });
    state.doc = null; state.history = []; state.future = []; state.validation = null; revokeUrls(); preview.setActive(false);
    renderAll(); $('#editor-content').innerHTML = intro('Your mod library', 'Select a mod, or create a new design in this folder.');
    toast('Mods folder changed.');
  } catch (error) { toast(error.message, true); }
  finally { setBusy(false); }
}
async function trashDocument() {
  if (!state.doc?.folder || state.busy) return;
  const result = await showDialog({
    title: 'Move this mod to trash?',
    body: '<p>' + escape(state.doc.manifest.name || state.doc.folder) + ' will be moved into the editor’s recoverable trash folder. You can restore it from your file manager.</p>' + (dirty() ? '<p>This draft also has unsaved edits, which will be discarded.</p>' : ''),
    buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Move to trash', value: 'trash', danger: true }],
  });
  if (result.action !== 'trash') return;
  setBusy(true);
  try {
    const value = await api('/api/mod?folder=' + encodeURIComponent(state.doc.folder) + '&revision=' + encodeURIComponent(state.doc.revision), { method: 'DELETE' });
    state.session = value; state.doc = null; state.history = []; state.future = []; revokeUrls(); preview.setActive(false); renderAll();
    $('#editor-content').innerHTML = intro('Mod moved to trash', 'Choose another mod to continue, or create a new world.'); toast('Mod moved to recoverable trash.');
  } catch (error) { toast(error.message, true); }
  finally { setBusy(false); }
}
function clearAssignment(path) {
  if (/^assets\.terrain\.(playground|filler)\.image$/.test(path)) setAt(path.slice(0, -6), undefined);
  else if (/^assets\.(birth|death)\.image$/.test(path)) setAt(path.slice(0, -6), undefined);
  else setAt(path, undefined);
}
function renderPicker() {
  const query = $('#resource-search').value.toLowerCase(), counts = new Set(references().map(ref => ref.path));
  const entries = existingEntries().filter(entry => imageFile(entry.path) && entry.path.toLowerCase().includes(query))
    .sort((a, b) => Number(counts.has(b.path)) - Number(counts.has(a.path)) || a.path.localeCompare(b.path));
  $('#resource-picker-list').innerHTML = entries.length ? entries.slice(0, 240).map(entry =>
    '<button type="button" class="resource-choice" data-resource-path="' + escape(entry.path) + '"><span class="resource-image"><img src="' + escape(resourceUrl(entry.path)) + '" alt="" loading="lazy"></span><span class="resource-label">' + escape(entry.path) + '<small>' + bytesText(entry.bytes || 0) + (counts.has(entry.path) ? ' · Already used' : '') + '</small></span></button>').join('')
    : '<p class="empty-message">No matching images yet. Add an image to your library.</p>';
}
function chooseResource(path) {
  state.picker = { path }; $('#resource-search').value = '';
  $('#resource-dialog-title').textContent = path.endsWith('.mask') ? 'Choose a faction mask' : path.endsWith('.tail') ? 'Choose a tail image' : 'Choose an image';
  renderPicker(); $('#resource-dialog').showModal(); $('#resource-search').focus();
}
function closePicker() { $('#resource-dialog').close(); state.picker = null; }
async function uploadResources(files, { assign = null, replace = null } = {}) {
  if (!state.doc || !files.length || state.busy) return;
  const doc = state.doc, additions = [], available = new Map(doc.entries);
  try {
    for (const file of files) {
      if (file.size > MOD_LIMITS.entryBytes) throw Error(file.name + ' exceeds the 16 MiB resource limit.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      let path = replace;
      if (!path && imageFile(file.name)) {
        const folder = assign?.startsWith('assets.cells') ? 'assets/cells' : assign?.startsWith('assets.terrain') ? 'assets/terrain' : assign?.startsWith('assets.birth') || assign?.startsWith('assets.death') ? 'assets/effects' : 'assets';
        path = suggestResourcePath(available, file.name, folder);
      } else if (!path) {
        if (!/\.(md|txt|json|svg)$/i.test(file.name)) throw Error('Choose an image, README or text resource.');
        const safe = file.name.replace(/[^a-z0-9._-]/gi, '-');
        path = /^(README|LICEN[CS]E|NOTICE|CREDITS|COPYING)(\.|$)/i.test(safe) ? safe : 'assets/notes/' + safe;
        resourcePath(path);
        if ([...available.keys()].some(value => value.toLowerCase() === path.toLowerCase())) throw Error('A file named ' + path + ' already exists. Use Replace instead.');
      }
      if (assign && !imageFile(path)) throw Error('Choose a supported image for this assignment.');
      const entry = { path, bytes: bytes.length, mime: imageFile(path) ? imageMime(path) : 'text/plain' };
      additions.push({ path, bytes, entry }); available.set(path, entry);
    }
    if (doc !== state.doc) return;
    change(() => {
      for (const addition of additions) { doc.overrides.set(addition.path, addition.bytes); doc.entries.set(addition.path, addition.entry); doc.removed.delete(addition.path); }
      if (assign && additions[0]) setAt(assign, additions[0].path);
    });
    if ($('#resource-dialog').open && assign) closePicker();
    toast(additions.length === 1 ? 'Artwork added to your draft.' : additions.length + ' resources added to your draft.');
  } catch (error) { toast(error.message, true); }
}
async function inspectFile(path) {
  const entry = state.doc.entries.get(path), refs = references().filter(ref => ref.path === path);
  try {
    if (imageFile(path)) {
      const promise = showDialog({
        title: path.split('/').at(-1), eyebrow: 'IMAGE RESOURCE', wide: true,
        body: '<div class="sheet-preview resource-inspector"><img id="inspected-resource" src="' + escape(resourceUrl(path)) + '" alt="' + escape(path) + '"><small id="inspected-dimensions">Reading image dimensions…</small></div><p>' + escape(path) + ' · ' + bytesText(entry?.bytes || 0) + '</p><p>' + (refs.length ? 'Used by ' + escape(refs.map(ref => ref.label).join(', ')) : 'Not currently assigned to the mod.') + '</p>',
        buttons: [{ label: 'Close', value: 'cancel' }, { label: 'Download image', value: 'download', primary: true }],
      });
      const image = $('#inspected-resource'), dimensions = $('#inspected-dimensions');
      const measure = () => { dimensions.textContent = image.naturalWidth ? image.naturalWidth + ' × ' + image.naturalHeight + ' pixels · ' + path.split('.').at(-1).toUpperCase() : 'This image could not be decoded. Choose a supported image before exporting.'; };
      image.addEventListener('load', measure, { once: true }); image.addEventListener('error', measure, { once: true }); if (image.complete) measure();
      const result = await promise;
      if (result.action === 'download') {
        const bytes = await getResource(path), url = URL.createObjectURL(new Blob([bytes], { type: imageMime(path) })), anchor = document.createElement('a');
        anchor.href = url; anchor.download = path.split('/').at(-1); anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
      return;
    }
    const bytes = await getResource(path), editable = bytes.length <= 65536;
    const contents = editable ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : '';
    const result = await showDialog({
      title: path.split('/').at(-1), eyebrow: 'TEXT RESOURCE', wide: editable,
      body: '<p>' + escape(path) + ' · ' + bytesText(bytes.length) + '</p>' + (editable ? '<label class="field"><span class="field-label">File contents</span><textarea name="contents" aria-label="File contents" class="manifest-editor" style="min-height:300px" spellcheck="false">' + escape(contents) + '</textarea><small>Edits stay in your draft until you save the folder. Export includes supported README and license notes.</small></label>' : '<p>This file is too large for inline editing. Replace it with an updated file from your computer.</p>'),
      buttons: [{ label: 'Cancel', value: 'cancel' }, ...(editable ? [{ label: 'Save to draft', value: 'save', primary: true }] : [])],
    });
    if (result.action === 'save') {
      const updated = new TextEncoder().encode(result.values.contents);
      if (updated.length > 65536) throw Error('Keep inline text resources smaller than 64 KiB.');
      change(() => { state.doc.overrides.set(path, updated); state.doc.entries.set(path, { ...entry, bytes: updated.length }); });
      toast('Text resource updated in your draft.');
    }
  } catch (error) { toast(error.message, true); }
}
async function renameFile(path) {
  const result = await showDialog({
    title: 'Rename a resource',
    body: '<p>Assignments will follow the new name. The file is moved when you save.</p><label class="field"><span class="field-label">Resource path</span><input name="path" aria-label="Resource path" required value="' + escape(path) + '"></label>',
    buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Rename resource', value: 'rename', primary: true }],
  });
  if (result.action !== 'rename') return;
  try {
    const target = resourcePath(result.values.path), bytes = await getResource(path);
    if (target === path) return;
    if (target.toLowerCase() === path.toLowerCase()) throw Error('Use a different name; changes in capitalization alone are not supported.');
    if ([...state.doc.entries.keys()].some(value => value.toLowerCase() === target.toLowerCase())) throw Error('That resource name is already used.');
    change(() => {
      const workspace = { manifest: state.doc.manifest, files: loadedFiles() }; renameResource(workspace, path, target); state.doc.manifest = workspace.manifest;
      const entry = state.doc.entries.get(path); state.doc.entries.delete(path); state.doc.entries.set(target, { ...entry, path: target });
      state.doc.overrides.delete(path); state.doc.overrides.set(target, bytes); state.doc.removed.add(path); state.doc.removed.delete(target);
    }); toast('Resource renamed in your draft.');
  } catch (error) { toast(error.message, true); }
}
async function deleteFile(path) {
  const refs = references().filter(ref => ref.path === path);
  const result = await showDialog({
    title: 'Delete this resource?',
    body: '<p>' + escape(path) + '</p><p>' + (refs.length ? 'It is used by ' + escape(refs.map(ref => ref.label).join(', ')) + '. Those assignments will be cleared; you may need to choose replacements before exporting.' : 'This file is not currently assigned to the mod.') + '</p><p>The file is removed when you save. Undo can restore it while you are editing.</p>',
    buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Delete resource', value: 'delete', danger: true }],
  });
  if (result.action !== 'delete') return;
  try {
    await getResource(path);
    change(() => {
      for (const ref of refs) clearAssignment(ref.location.join('.'));
      state.doc.overrides.delete(path); state.doc.entries.delete(path); state.doc.removed.add(path);
    }); toast('Resource deletion staged. Save to apply it.');
  } catch (error) { toast(error.message, true); }
}
function applyManifest() {
  const text = $('#manifest-json')?.value ?? state.doc.rawText;
  try {
    const raw = JSON.parse(text);
    if (!object(raw)) throw Error('The manifest must be a JSON object.');
    const manifest = editableManifest(raw);
    change(() => { state.doc.manifest = manifest; state.doc.rawBroken = false; state.doc.rawPending = false; });
    toast('Manifest applied.'); return true;
  } catch (error) {
    $('#manifest-json')?.classList.add('invalid'); if ($('#manifest-error')) $('#manifest-error').textContent = error.message; toast('Check the JSON before applying it.', true); return false;
  }
}
function resizeTerrainWeights(path) {
  const match = path.match(/^assets\.terrain\.(playground|filler)\.(columns|rows)$/);
  if (!match) return;
  const value = getAt('assets.terrain.' + match[1]);
  if (!Array.isArray(value?.weights)) return;
  const count = Number(value.columns || 1) * Number(value.rows || 1);
  if (Number.isInteger(count) && count >= 1 && count <= 256) value.weights = Array.from({ length: count }, (_, index) => value.weights[index] ?? 1);
}
function handleField(event) {
  const input = event.target, path = input.dataset.field;
  if (!path || !state.doc || state.busy) return;
  const value = input.type === 'checkbox' ? input.checked : input.type === 'number' ? input.value === '' ? null : Number(input.value) - (input.dataset.humanRow ? 1 : 0) : input.value;
  change(() => { setAt(path, value); resizeTerrainWeights(path); }, { render: false, key: path });
}
$('#dialog-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!$('#dialog-form').reportValidity()) return;
  closeDialog(event.submitter?.value || 'confirm', Object.fromEntries(new FormData($('#dialog-form'))));
});
$('#dialog-footer').addEventListener('click', event => { if (event.target.closest('[data-dialog-cancel]')) closeDialog(); });
$('#close-dialog').addEventListener('click', () => closeDialog());
$('#dialog').addEventListener('cancel', event => { event.preventDefault(); closeDialog(); });
$('#dialog').addEventListener('close', () => { if (dialogResolve) closeDialog(); });
$('#close-resource-dialog').addEventListener('click', closePicker); $('#cancel-resource-dialog').addEventListener('click', closePicker);
$('#resource-dialog').addEventListener('cancel', () => { state.picker = null; });
$('#resource-search').addEventListener('input', renderPicker);
$('#resource-picker-list').addEventListener('click', event => {
  const button = event.target.closest('[data-resource-path]'); if (!button || !state.picker) return;
  const path = state.picker.path; change(() => setAt(path, button.dataset.resourcePath)); closePicker();
});
$('#resource-picker-upload').addEventListener('click', () => { $('#picker-input').value = ''; $('#picker-input').click(); });
$('#picker-input').addEventListener('change', () => uploadResources([...$('#picker-input').files], { assign: state.picker?.path }));
$('#library-search').addEventListener('input', renderLibrary);
$('#mod-list').addEventListener('click', event => { const button = event.target.closest('[data-folder]'); if (button) loadMod(button.dataset.folder); });
$('#editor-tabs').addEventListener('click', event => {
  const button = event.target.closest('[data-tab]'); if (!button || state.busy) return;
  if (state.doc?.rawPending && button.dataset.tab !== 'manifest') { toast('Apply or discard the JSON edits before switching sections.', true); return; }
  state.tab = button.dataset.tab; renderContent();
  if (state.tab === 'creatures') preview.setView({ mode: 'inspect', level: state.level });
});
$('#editor-tabs').addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault(); const tabs = [...$('#editor-tabs').children], current = tabs.findIndex(tab => tab.getAttribute('aria-selected') === 'true');
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
  tabs[index].click(); tabs[index].focus();
});
$('#editor-content').addEventListener('submit', event => event.preventDefault());
$('#editor-content').addEventListener('input', event => {
  const target = event.target;
  if (target.id === 'manifest-json') {
    change(() => { state.doc.rawText = target.value; state.doc.rawPending = true; }, { render: false, key: 'manifest-buffer', preserveRaw: true }); return;
  }
  if (target.id === 'settings-search' || target.id === 'resource-filter-search') {
    const key = target.id === 'settings-search' ? 'settingsQuery' : 'resourceQuery', position = target.selectionStart, id = target.id;
    state[key] = target.value; renderContent(); const input = $('#' + id); input.focus(); try { input.setSelectionRange(position, position); } catch {} return;
  }
  handleField(event);
});
$('#editor-content').addEventListener('change', event => {
  const input = event.target;
  if (input.dataset.field) { if (input.tagName === 'SELECT') handleField(event); if (/\.(columns|rows|weights\.\d+)$/.test(input.dataset.field) || input.type === 'checkbox') renderContent(); return; }
  if (input.id === 'settings-group') { state.settingsGroup = input.value; renderContent(); return; }
  if (input.id === 'resource-filter') { state.resourceFilter = input.value; renderContent(); return; }
  if (input.dataset.override) { change(() => setAt(input.dataset.override, input.checked ? clone(JSON.parse(input.dataset.default)) : undefined)); return; }
  if (input.dataset.animation !== undefined) {
    const row = cells()[Number(input.dataset.animation)];
    change(() => {
      if (input.checked) Object.assign(row, { frames: 1, columns: 1, rows: 1 });
      else for (const key of ['frames', 'columns', 'rows', 'chase_line', 'chase_frames', 'flee_line', 'flee_frames', 'attack_line', 'attack_frames']) delete row[key];
    }); return;
  }
  if (input.dataset.state) {
    const row = cells()[Number(input.dataset.index)], key = input.dataset.state;
    change(() => {
      if (input.checked) { row[key + '_line'] = Math.min(1, (row.rows || 1) - 1); row[key + '_frames'] = row.frames || row.columns || 1; }
      else { delete row[key + '_line']; delete row[key + '_frames']; }
    }); return;
  }
  if (input.dataset.terrainGrid) {
    const path = 'assets.terrain.' + input.dataset.terrainGrid, value = getAt(path);
    change(() => setAt(path, input.checked ? { image: typeof value === 'string' ? value : value?.image ?? '', columns: 1, rows: 1 } : value?.image || undefined)); return;
  }
  if (input.dataset.terrainWeights) {
    const value = getAt('assets.terrain.' + input.dataset.terrainWeights);
    change(() => { if (input.checked) value.weights = Array(value.columns * value.rows || 1).fill(1); else delete value.weights; }); return;
  }
  if (input.dataset.effect) {
    change(() => setAt('assets.' + input.dataset.effect, input.checked ? { image: '', frames: 1, columns: 1, rows: 1 } : undefined)); return;
  }
});
let replaceTarget = null;
$('#editor-content').addEventListener('click', async event => {
  const button = event.target.closest('button'); if (!button || state.busy || !state.doc) return;
  if (button.dataset.pick) return chooseResource(button.dataset.pick);
  if (button.dataset.clear) return change(() => clearAssignment(button.dataset.clear));
  if (button.dataset.level) { state.level = Number(button.dataset.level); preview.setView({ mode: 'inspect', level: state.level }); return renderContent(); }
  if (button.dataset.inspect) return inspectFile(button.dataset.inspect);
  if (button.dataset.rename) return renameFile(button.dataset.rename);
  if (button.dataset.removeFile) return deleteFile(button.dataset.removeFile);
  if (button.dataset.replace) { replaceTarget = button.dataset.replace; $('#resource-input').multiple = false; $('#resource-input').value = ''; return $('#resource-input').click(); }
  const action = button.dataset.action;
  if (action === 'upload-resources') { replaceTarget = null; $('#resource-input').multiple = true; $('#resource-input').value = ''; $('#resource-input').click(); }
  else if (action === 'apply-manifest') applyManifest();
  else if (action === 'discard-manifest') {
    change(() => { state.doc.rawPending = false; state.doc.rawText = state.doc.rawBroken ? state.doc.originalManifestText : null; }, { preserveRaw: true });
  }
  else if (action === 'open-manifest') { state.tab = 'manifest'; renderContent(); }
  else if (action === 'add-level') change(() => { if (!Array.isArray(state.doc.manifest.assets?.cells)) setAt('assets.cells', []); state.doc.manifest.assets.cells.push({ level: state.level, image: '' }); state.doc.manifest.assets.cells.sort((a, b) => a.level - b.level); });
  else if (action === 'remove-level') {
    const value = await showDialog({ title: 'Remove level ' + state.level + '?', body: '<p>Its images stay in the resource library. Hayya will use the nearest remaining design at this level.</p>', buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Remove level', value: 'remove', danger: true }] });
    if (value.action === 'remove') change(() => { state.doc.manifest.assets.cells = cells().filter(cell => cell.level !== state.level); });
  } else if (action === 'duplicate-level') {
    const value = await showDialog({ title: 'Copy this creature design', body: '<p>Copy its images and animation settings to another level. The original artwork is shared until you replace an assignment.</p><label class="field"><span class="field-label">Destination level</span><select name="level" aria-label="Destination level">' + Array.from({ length: 10 }, (_, index) => '<option value="' + (index + 1) + '">' + (index + 1) + (cells().some(row => row.level === index + 1) ? ' · replace design' : ' · new design') + '</option>').join('') + '</select></label>', buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Copy design', value: 'copy', primary: true }] });
    if (value.action === 'copy') change(() => {
      const level = Number(value.values.level), source = clone(cells().find(row => row.level === state.level)); source.level = level;
      state.doc.manifest.assets.cells = [...cells().filter(row => row.level !== level), source].sort((a, b) => a.level - b.level); state.level = level;
    });
  }
});
$('#resource-input').addEventListener('change', async () => { const replace = replaceTarget; replaceTarget = null; await uploadResources([...$('#resource-input').files], { replace }); });
$('#new-mod').addEventListener('click', newDocument);
$('#import-mod').addEventListener('click', () => { $('#archive-input').value = ''; $('#archive-input').click(); });
$('#archive-input').addEventListener('change', () => importFile($('#archive-input').files[0]));
$('#change-folder').addEventListener('click', changeRoot);
$('#refresh-library').addEventListener('click', async () => { try { await refreshLibrary(); toast('Mod library refreshed.'); } catch (error) { toast(error.message, true); } });
$('#save-mod').addEventListener('click', () => saveDocument());
$('#save-as').addEventListener('click', () => { $('details.overflow-menu').open = false; saveDocument({ copy: true }); });
$('#export-mod').addEventListener('click', exportDocument);
$('#reload-mod').addEventListener('click', () => { $('details.overflow-menu').open = false; if (state.doc?.folder) loadMod(state.doc.folder); });
$('#trash-mod').addEventListener('click', () => { $('details.overflow-menu').open = false; trashDocument(); });
$('#undo').addEventListener('click', undo); $('#redo').addEventListener('click', redo);
document.addEventListener('keydown', event => {
  if (!(event.ctrlKey || event.metaKey)) return;
  if (event.key.toLowerCase() === 's') {
    event.preventDefault(); if (state.doc?.rawPending && !applyManifest()) return; saveDocument({ copy: event.shiftKey }); return;
  }
  if (event.key === 'Enter' && event.target.id === 'manifest-json') { event.preventDefault(); applyManifest(); return; }
  if (event.key.toLowerCase() === 'z' && !event.target.closest('input,textarea,[contenteditable]')) { event.preventDefault(); if (event.shiftKey) redo(); else undo(); }
});
let dragDepth = 0;
document.addEventListener('dragenter', event => { if (event.dataTransfer?.types.includes('Files')) { event.preventDefault(); dragDepth++; $('#drop-overlay').hidden = false; } });
document.addEventListener('dragover', event => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); });
document.addEventListener('dragleave', event => { if (event.dataTransfer?.types.includes('Files') && --dragDepth <= 0) { dragDepth = 0; $('#drop-overlay').hidden = true; } });
document.addEventListener('drop', async event => {
  event.preventDefault(); dragDepth = 0; $('#drop-overlay').hidden = true;
  const files = [...(event.dataTransfer?.files ?? [])], archive = files.find(file => /\.hymod$/i.test(file.name));
  if (archive) await importFile(archive); else if (state.doc) await uploadResources(files); else toast('Create or open a mod before adding artwork.', true);
});
window.addEventListener('beforeunload', event => { if (dirty()) { event.preventDefault(); event.returnValue = ''; } });
window.addEventListener('pagehide', () => { preview.dispose(); revokeUrls(); });
window.__hayyaModEditor = { state, preview, get dirty() { return dirty(); }, diagnostics: () => ({
  folder: state.doc?.folder, dirty: dirty(), validation: state.validation?.ok ?? false, preview: preview.diagnostics,
  resourceCount: state.doc?.entries.size ?? 0, tab: state.tab, busy: state.busy,
}) };
async function start() {
  try {
    await refreshLibrary();
    const requested = new URL(location.href).searchParams.get('mod');
    const first = state.session.mods.find(mod => mod.folder === requested) || state.session.mods.find(mod => !mod.error) || state.session.mods[0];
    if (first) await loadMod(first.folder, { skipGuard: true }); else { renderAll(); toast('Your library is ready. Start with a new mod.'); }
  } catch (error) { toast(error.message, true); $('#validation-banner').className = 'validation-banner error'; $('#validation-banner').textContent = error.message; }
}
start();
