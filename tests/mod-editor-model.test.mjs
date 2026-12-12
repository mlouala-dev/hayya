import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from '../web/vendor/fflate-0.8.2.js';
import { parseModArchive } from '../web/mods.js';
import { createWorkspace, editableManifest, importArchive, collectResourceReferences, setResource, renameResource,
  removeResource, buildArchive, validateWorkspace, stableSnapshot, isDirty, suggestResourcePath, resourcePath,
  OPTION_FIELDS, CELL_FIELDS, LIFE_FIELDS, SETTING_GROUPS, DEFAULT_SETTINGS } from '../editor/model.js';

const raw = bytes => JSON.parse(new TextDecoder().decode(parseModArchive(bytes).files.get('mod.json')));

test('new editor project is immediately exportable and reuses one valid PNG across ten levels', () => {
  const workspace = createWorkspace('Quiet reef');
  const validation = validateWorkspace(workspace.manifest, workspace.files);
  assert.equal(validation.ok, true, validation.errors.join('\n'));
  assert.equal(workspace.manifest.id, 'quiet-reef');
  assert.equal(workspace.manifest.assets.cells.length, 10);
  assert.equal(validation.resourceCount, 1);
  assert.equal(validation.imageMetadata.get('assets/starter.png').width, 48);
  assert.equal(validation.imageMetadata.get('assets/starter.png').height, 48);
  const again = createWorkspace('Quiet reef');
  assert.deepEqual(buildArchive(workspace.manifest, workspace.files), buildArchive(again.manifest, again.files));
});

test('roundtrip retains unknown JSON fields, authored weights and omitted optional defaults', () => {
  const workspace = createWorkspace('Detailed');
  workspace.manifest.authorNotes = { palette: 'warm', scale: 3 };
  workspace.manifest.assets.cells[0].paintNotes = 'Keep these marks';
  workspace.manifest.assets.terrain.playground = { image: 'assets/starter.png', columns: 2, rows: 2, weights: [60, 25, 10, 5], tileNotes: 'Quiet edges' };
  workspace.manifest.options = {};
  const imported = importArchive(buildArchive(workspace.manifest, workspace.files));
  assert.deepEqual(imported.manifest.authorNotes, { palette: 'warm', scale: 3 });
  assert.equal(imported.manifest.assets.cells[0].paintNotes, 'Keep these marks');
  assert.deepEqual(imported.manifest.assets.terrain.playground.weights, [60, 25, 10, 5]);
  assert.equal(imported.manifest.assets.terrain.playground.tileNotes, 'Quiet edges');
  assert.deepEqual(imported.manifest.options, {});
  assert.equal(Object.hasOwn(imported.manifest.assets.cells[0], 'mask'), false);
  assert.deepEqual(raw(buildArchive(imported.manifest, imported.files)).options, {});
});

test('legacy aliases import into editable format three without losing their meaning', () => {
  const starter = createWorkspace(), png = starter.files.get('assets/starter.png');
  const legacy = { format: 'hymod', name: 'Legacy pond', cells: { 1: { body: './paint.png', note: 'old paint' } },
    modSettings: { orientation: 'horizontal' }, appSettings: { glow: 10 }, customData: { keep: true } };
  const bytes = zipSync({ 'mod.json': strToU8(JSON.stringify(legacy)), 'paint.png': png });
  const imported = importArchive(bytes);
  assert.equal(imported.originalFormatVersion, 0);
  assert.equal(imported.manifest.formatVersion, 3);
  assert.equal(imported.manifest.assets.cells[0].image, 'paint.png');
  assert.equal(imported.manifest.assets.cells[0].note, 'old paint');
  assert.equal(imported.manifest.options.orientation, 'left-right');
  assert.equal(imported.manifest.settings.glowRadius, 10);
  assert.equal(Object.hasOwn(imported.manifest.settings, 'glow'), false);
  assert.equal(Object.hasOwn(imported.manifest, 'appSettings'), false);
  assert.deepEqual(imported.manifest.customData, { keep: true });
  assert.equal(validateWorkspace(imported.manifest, imported.files).ok, true);
  assert.equal(parseModArchive(buildArchive(legacy, new Map([['paint.png', png]]))).manifest.name, 'Legacy pond');
});

test('single legacy cell extras survive canonical editing', () => {
  const manifest = editableManifest({ name: 'Legacy', cell: { body: 'paint.png', note: 'preserved' } });
  assert.equal(manifest.assets.cells[0].image, 'paint.png');
  assert.equal(manifest.assets.cells[0].note, 'preserved');
});

test('broken draft remains editable and validation explains row pairs and missing images', () => {
  const workspace = createWorkspace();
  workspace.manifest.assets.cells[0] = { level: 1, image: 'missing.png', frames: 4, columns: 4, rows: 2, flee_line: 1 };
  const draft = editableManifest(workspace.manifest);
  assert.equal(draft.assets.cells[0].flee_line, 1);
  let result = validateWorkspace(draft, workspace.files);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(error => error.includes('flee_line and flee_frames')));
  assert.ok(result.errors.some(error => error.includes('missing.png')));
  draft.assets.cells[0].flee_frames = 4;
  draft.assets.cells[0].image = 'assets/starter.png';
  result = validateWorkspace(draft, workspace.files);
  assert.equal(result.ok, true, result.errors.join('\n'));
});

test('renaming updates every body, mask, tail, terrain and life-effect reference', () => {
  const workspace = createWorkspace();
  workspace.manifest.assets.cells[0].mask = 'assets/starter.png';
  workspace.manifest.assets.cells[0].tail = 'assets/starter.png';
  workspace.manifest.assets.terrain = { filler: 'assets/starter.png', playground: { image: 'assets/starter.png', columns: 2, rows: 2 } };
  workspace.manifest.assets.birth = { image: 'assets/starter.png', frames: 1 };
  workspace.manifest.assets.death = 'assets/starter.png';
  const initialCount = collectResourceReferences(workspace.manifest).length;
  renameResource(workspace, 'assets/starter.png', 'assets/renamed.png');
  assert.equal(workspace.files.has('assets/starter.png'), false);
  assert.equal(workspace.files.has('assets/renamed.png'), true);
  assert.equal(collectResourceReferences(workspace.manifest).length, initialCount);
  assert.ok(collectResourceReferences(workspace.manifest).every(ref => ref.path === 'assets/renamed.png'));
  assert.equal(validateWorkspace(workspace.manifest, workspace.files).ok, true);
});

test('resource deletion requires detaching active uses and removes optional owners cleanly', () => {
  const workspace = createWorkspace();
  const bytes = workspace.files.get('assets/starter.png');
  setResource(workspace, 'assets/effect.png', bytes);
  workspace.manifest.assets.birth = { image: 'assets/effect.png', frames: 1 };
  workspace.manifest.assets.terrain.playground = { image: 'assets/effect.png', columns: 1, rows: 1 };
  assert.throws(() => removeResource(workspace, 'assets/effect.png'), /still used/);
  removeResource(workspace, 'assets/effect.png', { detach: true });
  assert.equal(Object.hasOwn(workspace.manifest.assets, 'birth'), false);
  assert.equal(Object.hasOwn(workspace.manifest.assets.terrain, 'playground'), false);
  assert.equal(workspace.files.has('assets/effect.png'), false);
  assert.equal(validateWorkspace(workspace.manifest, workspace.files).ok, true);
});

test('missing required body remains an honest invalid draft after explicit detach', () => {
  const workspace = createWorkspace();
  removeResource(workspace, 'assets/starter.png', { detach: true });
  assert.ok(workspace.manifest.assets.cells.every(cell => !Object.hasOwn(cell, 'image')));
  assert.equal(validateWorkspace(workspace.manifest, workspace.files).ok, false);
});

test('unsafe names, reserved manifest edits and accidental replacement are rejected', () => {
  const workspace = createWorkspace();
  for (const name of ['../other.png', '/other.png', 'C:/other.png', 'assets\\other.png', 'x//other.png']) assert.throws(() => resourcePath(name));
  assert.throws(() => setResource(workspace, 'mod.json', new Uint8Array()), /manifest/);
  assert.throws(() => renameResource(workspace, 'assets/starter.png', 'mod.json'), /managed/);
  setResource(workspace, 'assets/other.png', workspace.files.get('assets/starter.png'));
  assert.throws(() => renameResource(workspace, 'assets/starter.png', 'assets/other.png'), /already/);
  assert.equal(suggestResourcePath(workspace.files, 'starter.png'), 'assets/starter-2.png');
  assert.equal(suggestResourcePath(workspace.files, 'fish #1.png'), 'assets/fish-1.png');
  assert.equal(suggestResourcePath(workspace.files, 'CON.png'), 'assets/image-CON.png');
  assert.equal(suggestResourcePath(workspace.files, 'con.detail.png'), 'assets/image-con.detail.png');
  assert.equal(suggestResourcePath(workspace.files, 'STARTER.PNG'), 'assets/STARTER-2.png');
});

test('source-library files stay in the folder while export includes only used assets and notes', () => {
  const workspace = createWorkspace();
  setResource(workspace, 'source/unassigned.png', workspace.files.get('assets/starter.png'));
  setResource(workspace, 'README.md', strToU8('Notes for this design.'));
  setResource(workspace, 'LICENSE.txt', strToU8('Retain this author credit.'));
  setResource(workspace, 'CREDITS', strToU8('Original artwork credits.'));
  const result = validateWorkspace(workspace.manifest, workspace.files);
  assert.equal(result.ok, true);
  assert.ok(result.warnings.some(warning => warning.includes('unassigned')));
  const standard = parseModArchive(buildArchive(workspace.manifest, workspace.files));
  assert.equal(standard.files.has('source/unassigned.png'), false);
  assert.equal(standard.files.has('README.md'), true);
  assert.equal(standard.files.has('LICENSE.txt'), true);
  assert.equal(standard.files.has('CREDITS'), true);
  const complete = parseModArchive(buildArchive(workspace.manifest, workspace.files, { includeUnused: true }));
  assert.equal(complete.files.has('source/unassigned.png'), true);
});

test('dirty snapshots ignore object ordering but detect equal-length file replacement and settings edits', () => {
  const workspace = createWorkspace(), baseline = stableSnapshot(workspace);
  assert.equal(isDirty(baseline, workspace.manifest, workspace.files), false);
  workspace.manifest = Object.fromEntries(Object.entries(workspace.manifest).reverse());
  assert.equal(stableSnapshot(workspace), baseline);
  const bytes = workspace.files.get('assets/starter.png').slice(); bytes[bytes.length - 1] ^= 1;
  setResource(workspace, 'assets/starter.png', bytes);
  assert.equal(isDirty(baseline, workspace.manifest, workspace.files), true);
  const next = stableSnapshot(workspace);
  workspace.manifest.settings.baseRadius = 22;
  assert.equal(isDirty(next, workspace), true);
});

test('descriptors cover every normalized option and settings controls reuse the owning definitions', () => {
  const normalized = parseModArchive(buildArchive(createWorkspace().manifest, createWorkspace().files)).manifest;
  assert.deepEqual(OPTION_FIELDS.map(field => field.key).sort(), Object.keys(normalized.options).sort());
  assert.ok(CELL_FIELDS.some(field => field.key === 'attack_line' && field.min === 0));
  assert.ok(CELL_FIELDS.some(field => field.key === 'mask' && field.type === 'resource'));
  assert.ok(SETTING_GROUPS.flatMap(group => group.fields).some(field => field.key === 'baseRadius' && field.max === 24));
  assert.equal(DEFAULT_SETTINGS.baseRadius, 5);
});

test('editor validation prevents silently clamped options or invalid palette/settings overrides', () => {
  const workspace = createWorkspace();
  workspace.manifest.options.tileSize = 900;
  workspace.manifest.settings.baseRadius = 100;
  workspace.manifest.settings.levelColors = ['oops'];
  const result = validateWorkspace(workspace.manifest, workspace.files);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(error => error.includes('Surface tile width')));
  assert.ok(result.errors.some(error => error.includes('Level 1 radius')));
  assert.ok(result.errors.some(error => error.includes('six-digit colors')));
});

test('life-effect grid descriptors match the owning sixteen-frame and axis limits', () => {
  const workspace = createWorkspace();
  workspace.manifest.assets.birth = { image: 'assets/starter.png', frames: 16, columns: 16, rows: 16 };
  const validation = validateWorkspace(workspace.manifest, workspace.files);
  assert.equal(validation.ok, true, validation.errors.join('\n'));
  const parsed = parseModArchive(buildArchive(workspace.manifest, workspace.files));
  assert.deepEqual(parsed.manifest.assets.birth, { image: 'assets/starter.png', frames: 16, columns: 16, rows: 16 });
  assert.equal(LIFE_FIELDS.find(field => field.key === 'columns').max, 16);
  assert.equal(LIFE_FIELDS.find(field => field.key === 'rows').max, 16);
  assert.equal(LIFE_FIELDS.find(field => field.key === 'frames').max, 16);
  workspace.manifest.assets.birth.columns = 32;
  assert.equal(validateWorkspace(workspace.manifest, workspace.files).ok, false);
  workspace.manifest.assets.birth.columns = 16;
  workspace.manifest.assets.birth.rows = 32;
  assert.equal(validateWorkspace(workspace.manifest, workspace.files).ok, false);
  workspace.manifest.assets.birth.rows = 16;
  workspace.manifest.assets.birth.frames = 17;
  assert.equal(validateWorkspace(workspace.manifest, workspace.files).ok, false);
});
