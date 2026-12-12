import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from '../web/vendor/fflate-0.8.2.js';
import { MOD_FORMAT_VERSION, MOD_LIMITS, normalizeModManifest, parseModArchive, prepareModArchive,
  applyModDefaults, enforceModSettings, restoreModSession, clearModSession } from '../web/mods.js';
import { normalizeSettings } from '../web/settings.js';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { packModFolder } from '../scripts/pack-mod.mjs';

const decoder = new TextDecoder();
const manifest = edits => ({ format: 'hayya-mod', formatVersion: 1, id: 'test', name: 'Test mod',
  assets: { cells: [{ level: 1, image: 'body.png' }] }, ...edits });
function png(width = 20, height = 40) {
  const bytes = new Uint8Array(32), view = new DataView(bytes.buffer);
  view.setUint32(0, 0x89504e47); view.setUint32(4, 0x0d0a1a0a);
  view.setUint32(8, 13); view.setUint32(12, 0x49484452); view.setUint32(16, width); view.setUint32(20, height);
  return bytes;
}
function archive(source = manifest(), assets = {}, level = 6) {
  return zipSync({ 'mod.json': strToU8(JSON.stringify(source)), 'body.png': png(), ...assets }, { level });
}
function entries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), result = [];
  for (let i = 0; i + 46 <= bytes.length; i++) if (view.getUint32(i, true) === 0x02014b50) {
    const length = view.getUint16(i + 28, true), name = decoder.decode(bytes.subarray(i + 46, i + 46 + length));
    const local = view.getUint32(i + 42, true), data = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    result.push({ name, central: i, local, data });
  }
  return result;
}
function hooks({ failAt = Infinity, wrongDimensions = false } = {}) {
  const state = { decoded: 0, closed: 0, canvases: [] };
  return { state,
    decodeImage: async bytes => {
      if (++state.decoded === failAt) throw new Error('intentional decode failure');
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return { width: view.getUint32(16) + Number(wrongDimensions), height: view.getUint32(20), close: () => state.closed++ };
    },
    createCanvas: (width, height) => {
      const operations = [], ctx = { drawImage: (...args) => operations.push(['drawImage', ...args]), fillRect: (...args) => operations.push(['fillRect', ...args]) };
      const canvas = { width, height, operations, getContext: () => ctx };
      state.canvases.push(canvas); return canvas;
    },
  };
}

test('stored and deflated hymod ZIPs validate and expose a versioned manifest without a DOM', () => {
  for (const level of [0, 6]) {
    const bytes = archive(manifest(), { 'README.txt': strToU8('Ancillary files are never executed.') }, level);
    const result = parseModArchive(bytes);
    assert.equal(result.byteSize, bytes.length);
    assert.equal(result.manifest.formatVersion, MOD_FORMAT_VERSION);
    assert.equal(result.manifest.options.orientation, 'full');
    assert.equal(result.manifest.options.factionBaseHue, 210);
    assert.equal(result.manifest.options.tailProfile, 'trail');
    assert.equal(result.files.size, 3);
    assert.deepEqual(result.files.get('body.png'), png());
    assert.match(decoder.decode(result.files.get('README.txt')), /never executed/);
    assert.ok(Object.isFrozen(result.manifest.options));
  }
});

test('anatomical tail profile is an opt-in designer option and old mods retain trail tails', () => {
  const modern = normalizeModManifest(manifest({ options: { tailProfile: 'anatomical' } }));
  assert.equal(modern.options.tailProfile, 'anatomical');
  assert.equal(normalizeModManifest({ cells: ['body.png'] }).options.tailProfile, 'trail');
  assert.throws(() => normalizeModManifest(manifest({ options: { tailProfile: 'unknown' } })), /tailProfile/);
  assert.ok(Object.isFrozen(modern.options));
});

test('spriteFit cover is optional, validated, and legacy archives retain contain geometry', () => {
  assert.equal(normalizeModManifest({ cells: ['body.png'] }).options.spriteFit, 'contain');
  assert.equal(normalizeModManifest({ cells: ['body.png'] }).options.spriteAnchor, 'center');
  for (const version of [1, 2, 3]) {
    assert.equal(normalizeModManifest(manifest({ formatVersion: version })).options.spriteFit, 'contain');
    assert.equal(normalizeModManifest(manifest({ formatVersion: version, options: { spriteFit: 'cover' } })).options.spriteFit, 'cover');
    assert.equal(normalizeModManifest(manifest({ formatVersion: version, options: { spriteFit: 'cover', spriteAnchor: 'front' } })).options.spriteAnchor, 'front');
  }
  for (const value of ['stretch', '', false, 4, []])
    assert.throws(() => normalizeModManifest(manifest({ options: { spriteFit: value } })), /spriteFit/);
  for (const value of ['rear', '', false, 4, []])
    assert.throws(() => normalizeModManifest(manifest({ options: { spriteAnchor: value } })), /spriteAnchor/);
});

test('per-design reference hues override only valid levels and survive prepared sparse fallback', async () => {
  const source = manifest({ assets: { cells: [
    { level: 1, image: 'body.png', factionBaseHue: 0 },
    { level: 4, image: 'advanced.png', factionBaseHue: 240 },
    { level: 8, image: 'other.png', factionBaseHue: 'invalid' },
  ] } });
  const normalized = normalizeModManifest(source);
  assert.equal(normalized.assets.cells[0].factionBaseHue, 0, 'explicit zero is a valid reference hue');
  assert.equal(normalized.assets.cells[1].factionBaseHue, 240);
  assert.equal(Object.hasOwn(normalized.assets.cells[2], 'factionBaseHue'), false);
  for (const invalid of [-1, 361, null, Infinity, NaN])
    assert.equal(Object.hasOwn(normalizeModManifest(manifest({ assets: { cells: [{ image: 'body.png', factionBaseHue: invalid }] } })).assets.cells[0], 'factionBaseHue'), false);
  const fixture = hooks(), mod = await prepareModArchive(archive(source, { 'advanced.png': png(), 'other.png': png() }), fixture);
  assert.equal(mod.levels[0].factionBaseHue, 0); assert.equal(mod.levels[2].factionBaseHue, 0);
  assert.equal(mod.levels[3].factionBaseHue, 240); assert.equal(mod.levels[6].factionBaseHue, 240);
  assert.equal(Object.hasOwn(mod.levels[7], 'factionBaseHue'), false);
  assert.equal(Object.hasOwn(mod.levels[9], 'factionBaseHue'), false);
  assert.ok(Object.isFrozen(mod.levels[3])); mod.dispose();
});

test('legacy manifests migrate cell/path and settings aliases while future formats fail', () => {
  const old = normalizeModManifest({ name: 'Old mod', format: 'hymod', schemaVersion: 0,
    cells: { 1: { body: 'body.png' }, 7: 'advanced.png' },
    modSettings: { orientation: 'horizontal', tileSize: 900, borderWidth: -4 },
    appSettings: { glow: 30, newbornKillDelay: 12, birthChance: 0.8, wanderStrength: 0.65, retiredUnknown: 90 } });
  assert.equal(old.migratedFrom, 0);
  assert.deepEqual(old.assets.cells.map(cell => [cell.level, cell.image]), [[1, 'body.png'], [7, 'advanced.png']]);
  assert.equal(old.options.orientation, 'left-right');
  assert.equal(old.options.tileSize, 512); assert.equal(old.options.borderWidth, 0);
  assert.deepEqual(old.settings, { glowRadius: 30, newbornMaturityPeriod: 12, birthChance: 0.5,
    reproductionProbabilityVersion: 1, wanderStrength: 0.15, wanderingVersion: 1 });
  const previous = normalizeModManifest(manifest({ formatVersion: 1 }));
  assert.equal(previous.migratedFrom, 1); assert.equal(previous.formatVersion, MOD_FORMAT_VERSION);
  assert.equal(previous.options.tailProfile, 'trail', 'version-one designs retain the original tail geometry');
  assert.throws(() => normalizeModManifest(manifest({ formatVersion: MOD_FORMAT_VERSION + 1 })), /newer or unsupported/);
  assert.throws(() => normalizeModManifest(manifest({ formatVersion: -1 })), /newer or unsupported/);
  assert.throws(() => normalizeModManifest(manifest({ format: 'other-app' })), /not a Hayya/);
  assert.throws(() => normalizeModManifest(manifest({ options: { orientation: 'sideways' } })), /orientation/);
  assert.throws(() => normalizeModManifest(manifest({ id: '../outside' })), /simple identifier/);
  assert.equal(normalizeModManifest({ name: 'Legacy', id: 'Old Mod Name', cells: ['body.png'] }).id, 'old-mod-name');
});

test('app defaults override only supplied settings and migrate before merging existing canonical values', () => {
  const existing = normalizeSettings({ baseSpeed: 87, glowRadius: 12, newbornMaturityPeriod: 5,
    birthChance: 0.2, reproductionProbabilityVersion: 1, wanderStrength: 0.9, wanderingVersion: 1,
    backgroundColor: '#223344', lightBackgroundColor: '#fff0dd', factionMode: true, factionCount: 3 });
  const mod = { manifest: normalizeModManifest(manifest({ settings: { glow: 29, newbornKillDelay: 9,
    birthChance: 0.8, wanderStrength: 0.65, maxCells: 9000, nonexistentFutureOption: true,
    baseSpeed: 'invalid', showNames: true } })) };
  const applied = applyModDefaults(existing, mod);
  assert.equal(applied.glowRadius, 29); assert.equal(applied.newbornMaturityPeriod, 9);
  assert.equal(applied.birthChance, 0.5); assert.equal(applied.wanderStrength, 0.15);
  assert.equal(applied.maxCells, 400); assert.equal(applied.showNames, true);
  assert.equal(applied.baseSpeed, 87); assert.equal(applied.backgroundColor, '#223344');
  assert.equal(applied.lightBackgroundColor, '#fff0dd'); assert.equal(applied.factionCount, 3);
  assert.equal(applied.nonexistentFutureOption, undefined);
  assert.equal(existing.glowRadius, 12, 'default application must not mutate the saved baseline');
});

test('canonical zero settings and explicit migration markers win over legacy aliases', () => {
  const mod = normalizeModManifest(manifest({ settings: { glow: 30, glowRadius: 0,
    newbornKillDelay: 20, newbornMaturityPeriod: 0,
    birthChance: 0.8, reproductionProbabilityVersion: 1,
    wanderStrength: 0.65, wanderingVersion: 1 } }));
  const applied = applyModDefaults(normalizeSettings(), mod);
  assert.equal(applied.glowRadius, 0); assert.equal(applied.newbornMaturityPeriod, 0);
  assert.equal(applied.birthChance, 0.8); assert.equal(applied.wanderStrength, 0.65);
});

test('mods override only supplied terrain effects and retain canonical zero without replacing user tint choices', () => {
  const existing = normalizeSettings({ walkableInnerShadow: 0.4, terrainInnerShadow: 0.5, sceneGradient: 0.35,
    sceneGradientLightColor: '#eeddbb', sceneGradientDarkColor: '#112233', colorMode: 'light', baseSpeed: 67 });
  for (const version of [0, 1, MOD_FORMAT_VERSION]) {
    const patch = { walkableInnerShadow: 0, terrainInnerShadow: 9, sceneGradient: 0,
      sceneGradientLightColor: '#fff0c0', sceneGradientDarkColor: 'invalid', retiredEffect: 0.8 };
    const source = version === 0 ? { cells: ['body.png'], schemaVersion: 0, appSettings: patch }
      : manifest({ formatVersion: version, settings: patch });
    const normalized = normalizeModManifest(source);
    assert.deepEqual(normalized.settings, { walkableInnerShadow: 0, terrainInnerShadow: 0.6,
      sceneGradient: 0, sceneGradientLightColor: '#fff0c0' });
    const applied = applyModDefaults(existing, { manifest: normalized });
    assert.deepEqual([applied.walkableInnerShadow, applied.terrainInnerShadow, applied.sceneGradient], [0, 0.6, 0]);
    assert.equal(applied.sceneGradientLightColor, '#fff0c0'); assert.equal(applied.sceneGradientDarkColor, '#112233');
    assert.equal(applied.colorMode, 'light'); assert.equal(applied.baseSpeed, 67);
    assert.equal(applied.retiredEffect, undefined);
  }
  const old = { manifest: normalizeModManifest(manifest({ settings: { showNames: true } })) };
  const applied = applyModDefaults(existing, old);
  for (const key of ['walkableInnerShadow', 'terrainInnerShadow', 'sceneGradient', 'sceneGradientLightColor', 'sceneGradientDarkColor'])
    assert.equal(applied[key], existing[key], 'old mods leave each current effect preference in place');
  assert.equal(existing.walkableInnerShadow, 0.4, 'loading must not mutate the saved baseline');
});

test('designer birth-echo prohibition is reapplied to edits and imports without mutating settings', () => {
  const settings = normalizeSettings({ showBirthEchoes: true });
  const mod = { manifest: normalizeModManifest(manifest({ options: { explosion: false, birthEcho: false } })) };
  assert.equal(enforceModSettings(settings, mod).showBirthEchoes, false);
  assert.equal(settings.showBirthEchoes, true);
  assert.equal(mod.manifest.options.explosion, false);
  assert.equal(enforceModSettings({ ...settings, showBirthEchoes: false }, mod).showBirthEchoes, false);
  assert.equal(enforceModSettings(settings, null), settings);
  assert.equal(applyModDefaults(settings, mod).showBirthEchoes, false);
});

test('archives reject missing resources, invalid manifests and unsupported image references', () => {
  assert.throws(() => parseModArchive(zipSync({ 'readme.txt': strToU8('No manifest') })), /root mod.json/);
  assert.throws(() => parseModArchive(archive(manifest({ assets: { cells: [{ image: 'missing.png' }] } }))), /missing resource/);
  assert.throws(() => parseModArchive(zipSync({ 'mod.json': strToU8('{') })), /valid UTF-8 JSON/);
  for (const path of ['https://example.com/a.png', '../a.png', '/a.png', 'a\\b.png', 'a/../b.png', 'body.svg', 'script.js'])
    assert.throws(() => normalizeModManifest(manifest({ assets: { cells: [{ image: path }] } })), /path|inside|image type/);
  assert.throws(() => normalizeModManifest(manifest({ assets: { cells: [{ level: 1, image: 'body.png' }, { level: 1, image: 'other.png' }] } })), /unique integers/);
});

test('ZIP traversal, duplicate normalized paths, encryption, unsupported methods and symlinks fail', () => {
  for (const path of ['../bad.png', '/bad.png', 'a\\bad.png'])
    assert.throws(() => parseModArchive(archive(manifest(), { [path]: png() })), /path|inside/);
  assert.throws(() => parseModArchive(archive(manifest(), { './body.png': png() })), /duplicate/);
  for (const mutation of ['encryption', 'compression', 'symlink']) {
    const bytes = archive(), item = entries(bytes).find(entry => entry.name === 'body.png');
    const view = new DataView(bytes.buffer);
    if (mutation === 'encryption') { view.setUint16(item.central + 8, 1, true); view.setUint16(item.local + 6, 1, true); }
    if (mutation === 'compression') { view.setUint16(item.central + 10, 99, true); view.setUint16(item.local + 8, 99, true); }
    if (mutation === 'symlink') view.setUint32(item.central + 38, 0xa1ff0000, true);
    assert.throws(() => parseModArchive(bytes), /unencrypted|special files/);
  }
});

test('ZIP size limits run before inflation and dishonest expansion or CRC corruption fail', () => {
  const oversized = archive(), bigEntry = entries(oversized).find(entry => entry.name === 'body.png');
  new DataView(oversized.buffer).setUint32(bigEntry.central + 24, MOD_LIMITS.entryBytes + 1, true);
  assert.throws(() => parseModArchive(oversized), /size limit/);
  const many = {};
  for (let i = 0; i < MOD_LIMITS.entries; i++) many[`file-${i}.txt`] = new Uint8Array();
  assert.throws(() => parseModArchive(archive(manifest(), many)), /too many entries/);
  const corrupted = archive(manifest(), {}, 0), body = entries(corrupted).find(entry => entry.name === 'body.png');
  corrupted[body.data + 5] ^= 1;
  assert.throws(() => parseModArchive(corrupted), /checksum mismatch/);
  const bomb = archive(manifest(), { 'extra.bin': new Uint8Array(2 * 1024 * 1024) });
  const item = entries(bomb).find(entry => entry.name === 'extra.bin'), view = new DataView(bomb.buffer);
  view.setUint32(item.central + 24, 1, true); view.setUint32(item.local + 22, 1, true);
  assert.throws(() => parseModArchive(bomb), /expands beyond/);
  assert.throws(() => parseModArchive(new Uint8Array(21)), /empty|limit/);
  assert.throws(() => parseModArchive(archive().subarray(0, -5)), /valid ZIP/);
});

test('one body design is decoded once and shared at all ten levels; disposal releases surfaces', async () => {
  const fixture = hooks(), mod = await prepareModArchive(archive(), fixture);
  assert.equal(fixture.state.decoded, 1); assert.equal(fixture.state.closed, 1);
  assert.equal(mod.levels.length, 10);
  assert.ok(mod.levels.every(level => level === mod.levels[0]));
  assert.deepEqual([mod.levels[0].image.width, mod.levels[0].image.height], [192, 192]);
  assert.equal(mod.levels[0].tail, null); assert.equal(mod.levels[0].mask, null);
  const draw = mod.levels[0].image.operations.find(operation => operation[0] === 'drawImage');
  assert.deepEqual(draw.slice(2), [48, 0, 96, 192], 'portrait art must preserve its proportions inside the collision-sized square');
  assert.equal(mod.pixelBytes, 192 * 192 * 4);
  mod.dispose(); mod.dispose();
  assert.equal(mod.levels[0].image.width, 0); assert.equal(mod.levels[0].image.height, 0);
});

test('sparse per-level designs reuse the nearest lower design and use the first below its level', async () => {
  const source = manifest({ assets: { cells: [{ level: 3, image: 'body.png' }, { level: 7, image: 'advanced.png' }] } });
  const fixture = hooks(), mod = await prepareModArchive(archive(source, { 'advanced.png': png(80, 80) }), fixture);
  assert.equal(fixture.state.decoded, 2);
  for (let i = 0; i < 6; i++) assert.equal(mod.levels[i], mod.levels[0]);
  for (let i = 6; i < 10; i++) assert.equal(mod.levels[i], mod.levels[6]);
  assert.notEqual(mod.levels[0], mod.levels[6]); mod.dispose();
});

test('masks align with body letterboxing, tiles and tails scale once, and animation grids become strips', async () => {
  const source = manifest({ assets: { cells: [{ image: 'body.png', mask: 'mask.png', tail: 'tail.png' }],
    terrain: { filler: 'terrain.png', border: 'border.png', playground: 'terrain.png' },
    birth: { image: 'birth.png', frames: 6, columns: 3, rows: 2 } } });
  const assets = { 'mask.png': png(80, 80), 'tail.png': png(64, 1024), 'terrain.png': png(1024, 1024),
    'border.png': png(1024, 128), 'birth.png': png(768, 512) };
  const fixture = hooks(), mod = await prepareModArchive(archive(source, assets), fixture);
  assert.deepEqual([mod.levels[0].tail.width, mod.levels[0].tail.height], [16, 256]);
  assert.deepEqual([mod.terrain.filler.width, mod.terrain.filler.height], [512, 512]);
  assert.equal(mod.terrain.filler, mod.terrain.playground, 'the same tile must not be decoded twice');
  assert.deepEqual([mod.terrain.border.width, mod.terrain.border.height], [512, 64]);
  const maskDraw = mod.levels[0].mask.operations.find(operation => operation[0] === 'drawImage');
  assert.deepEqual(maskDraw.slice(2), [48, 0, 96, 192]);
  assert.deepEqual([mod.birth.frames, mod.birth.frameWidth, mod.birth.frameHeight, mod.birth.canvas.width, mod.birth.canvas.height], [6, 128, 128, 768, 128]);
  assert.equal(mod.birth.canvas.operations.filter(operation => operation[0] === 'drawImage').length, 6);
  assert.equal(fixture.state.decoded, fixture.state.closed);
  mod.dispose();
});

test('pre-decode image dimensions, signatures and animation counts reject malformed resources', async () => {
  for (const bytes of [png(4097, 2), png(4000, 4000), new Uint8Array([1, 2, 3])]) {
    const fixture = hooks();
    await assert.rejects(prepareModArchive(archive(manifest(), { 'body.png': bytes }), fixture), /invalid or oversized image/);
    assert.equal(fixture.state.decoded, 0);
  }
  assert.throws(() => normalizeModManifest(manifest({ assets: { cells: ['body.png'], death: { image: 'death.png', frames: 17 } } })), /1–16 frames/);
  const fixture = hooks({ wrongDimensions: true });
  await assert.rejects(prepareModArchive(archive(), fixture), /dimensions do not match/);
  assert.equal(fixture.state.closed, 1);
});

test('a later decode failure releases all earlier prepared images without affecting an already loaded mod', async () => {
  const activeHooks = hooks(), active = await prepareModArchive(archive(), activeHooks);
  const next = manifest({ assets: { cells: [{ image: 'body.png', mask: 'mask.png' }] } }), fixture = hooks({ failAt: 2 });
  await assert.rejects(prepareModArchive(archive(next, { 'mask.png': png() }), fixture), /intentional decode failure/);
  assert.equal(fixture.state.closed, 1);
  assert.ok(fixture.state.canvases.every(canvas => canvas.width === 0 && canvas.height === 0));
  assert.equal(active.levels[0].image.width, 192, 'failed preparation must not mutate the previous mod'); active.dispose();
});

test('missing IndexedDB leaves no stored session or unload failure', async () => {
  if (globalThis.indexedDB) return;
  assert.equal(await restoreModSession(), null);
  await clearModSession();
});

async function modFolder(run) {
  const prefix = resolve(tmpdir(), 'hayya-mod-pack-'), folder = await mkdtemp(prefix);
  try {
    await writeFile(join(folder, 'mod.json'), JSON.stringify(manifest()));
    await writeFile(join(folder, 'body.png'), png());
    return await run(folder);
  } finally {
    // Remove only the temporary folder created above, never a supplied path.
    if (!resolve(folder).startsWith(prefix)) throw new Error('Unexpected mod-test temporary path.');
    await rm(folder, { recursive: true, force: true });
  }
}

test('author packer writes deterministic valid archives with dimension receipts', async () => modFolder(async folder => {
  const first = await packModFolder(folder, { out: join(folder, 'first.hymod') });
  const second = await packModFolder(folder, { out: join(folder, 'second.hymod') });
  assert.equal(first.sha256, second.sha256);
  assert.deepEqual(first.bytes, second.bytes);
  assert.deepEqual(new Uint8Array(await readFile(first.path)), first.bytes);
  assert.deepEqual(first.resources['body.png'], { width: 20, height: 40, mime: 'image/png' });
  assert.equal(parseModArchive(first.bytes).manifest.name, 'Test mod');
}));

test('author packer rejects output extensions and source paths outside its folder', async () => modFolder(async folder => {
  await assert.rejects(packModFolder(folder, { out: join(folder, 'bad.zip') }), /\.hymod extension/);
  await writeFile(join(folder, 'mod.json'), JSON.stringify(manifest({ assets: { cells: [{ image: '../outside.png' }] } })));
  await assert.rejects(packModFolder(folder, { out: join(folder, 'bad.hymod') }), /inside the archive/);
}));

test('surface sheet grids default missing axes and normalize one probability per row-major tile', () => {
  const normalize = terrain => normalizeModManifest(manifest({ formatVersion: 3, assets: { cells: ['body.png'], terrain } })).assets.terrain;
  const terrain = normalize({ filler: { image: 'tiles.png', columns: 3, weights: [7, 1.5, 1.5] },
    playground: { image: 'vertical.png', rows: 2 } });
  assert.deepEqual(terrain.filler, { image: 'tiles.png', columns: 3, rows: 1, weights: [0.7, 0.15, 0.15] });
  assert.deepEqual(terrain.playground, { image: 'vertical.png', columns: 1, rows: 2, weights: [0.5, 0.5] });
  assert.ok(Object.isFrozen(terrain.filler.weights));
  assert.equal(normalize({ filler: 'legacy.png' }).filler, 'legacy.png');
  assert.deepEqual(normalize({ filler: { image: 'single.png' } }).filler.weights, [1]);
  assert.deepEqual(normalize({ filler: { image: 'tiles.png', columns: 2, weights: [0, 4] } }).filler.weights, [0, 1]);
  for (const columns of [0, -1, 17, 1.5, '3', null])
    assert.throws(() => normalize({ filler: { image: 'tiles.png', columns } }), /columns and rows/);
  for (const weights of [[], [1], [1, 1, 1], [0, 0], [-1, 2], ['1', 2], [Infinity, 1], [NaN, 1], [Number.MAX_VALUE, Number.MAX_VALUE], null])
    assert.throws(() => normalize({ playground: { image: 'tiles.png', columns: 2, weights } }), /weights/);
});

test('cell sheets default to movement on row zero and validate optional state row/frame pairs', () => {
  const normalize = design => normalizeModManifest(manifest({ assets: { cells: [{ image: 'body.png', ...design }] } })).assets.cells[0];
  assert.deepEqual([normalize({ frames: 4 }).frames, normalize({ frames: 4 }).columns, normalize({ frames: 4 }).rows], [4, 4, 1]);
  assert.deepEqual([normalize({ columns: 5 }).frames, normalize({ columns: 5 }).rows], [5, 1]);
  assert.deepEqual([normalize({ rows: 4 }).frames, normalize({ rows: 4 }).columns], [1, 1]);
  const result = normalize({ frames: 3, columns: 4, rows: 4,
    chase_line: 1, chase_frames: 4, flee_line: 2, flee_frames: 2, attack_line: 3, attack_frames: 1 });
  assert.deepEqual([result.frames, result.chase_line, result.chase_frames, result.flee_line, result.flee_frames, result.attack_line, result.attack_frames], [3, 1, 4, 2, 2, 3, 1]);
  assert.equal(normalize({ frames: 2, rows: 2, chase_line: 0, chase_frames: 1 }).chase_line, 0, 'row zero is a valid state override');
  assert.equal(Object.hasOwn(normalize({}), 'frames'), false, 'fixed legacy sprites remain fixed');
  for (const design of [{ frames: 0 }, { frames: 3, columns: 2 }, { frames: '2' }, { frames: null }, { columns: 17 }, { rows: 1.5 }])
    assert.throws(() => normalize(design), /frames|columns and rows/);
  for (const state of ['chase', 'flee', 'attack']) {
    for (const pair of [{ [`${state}_line`]: 1 }, { [`${state}_frames`]: 2 }, { [`${state}_line`]: -1, [`${state}_frames`]: 2 },
      { [`${state}_line`]: 2, [`${state}_frames`]: 2 }, { [`${state}_line`]: 1, [`${state}_frames`]: 3 },
      { [`${state}_line`]: 1, [`${state}_frames`]: 0 }])
      assert.throws(() => normalize({ frames: 2, rows: 2, ...pair }), new RegExp(`${state}_line`));
    assert.throws(() => normalize({ [`${state}_line`]: 0, [`${state}_frames`]: 1 }), /require.*sheet/);
  }
});

test('surface sheets crop row-major tiles once and share prepared pixels across weighted surfaces', async () => {
  const source = manifest({ formatVersion: 3, assets: { cells: ['body.png'], terrain: {
    filler: { image: 'tiles.png', columns: 2, rows: 2, weights: [7, 1, 1, 1] },
    playground: { image: 'tiles.png', columns: 2, rows: 2 },
  } } });
  const fixture = hooks(), mod = await prepareModArchive(archive(source, { 'tiles.png': png(1600, 800) }), fixture);
  assert.deepEqual(mod.terrain.filler.weights, [0.7, 0.1, 0.1, 0.1]);
  assert.deepEqual(mod.terrain.playground.weights, [0.25, 0.25, 0.25, 0.25]);
  assert.equal(fixture.state.decoded, 2, 'body and shared tile sheet each decode once');
  for (let index = 0; index < 4; index++) {
    const tile = mod.terrain.filler.tiles[index];
    assert.equal(tile, mod.terrain.playground.tiles[index]);
    assert.deepEqual([tile.width, tile.height], [512, 256]);
    assert.deepEqual(tile.operations[0].slice(2), [index % 2 * 800, Math.floor(index / 2) * 400, 800, 400, 0, 0, 512, 256]);
  }
  assert.equal(mod.pixelBytes, 192 * 192 * 4 + 4 * 512 * 256 * 4);
  mod.dispose(); assert.ok(fixture.state.canvases.every(canvas => canvas.width === 0 && canvas.height === 0));
});

test('cell sheet preparation crops only referenced frames with aligned masks and sparse-level reuse', async () => {
  const source = manifest({ formatVersion: 3, assets: { cells: [{ level: 3, image: 'body.png', mask: 'mask.png',
    frames: 2, columns: 4, rows: 4, chase_line: 1, chase_frames: 3, flee_line: 2, flee_frames: 1, attack_line: 3, attack_frames: 2 }] } });
  const fixture = hooks(), mod = await prepareModArchive(archive(source, { 'body.png': png(800, 400), 'mask.png': png(400, 200) }), fixture);
  const design = mod.levels[0], animation = design.animation;
  assert.equal(fixture.state.decoded, 2); assert.equal(fixture.state.closed, 2);
  assert.equal(design.image, animation.movement[0].image); assert.equal(design.mask, animation.movement[0].mask);
  assert.deepEqual(Object.values(animation).map(frames => frames.length), [2, 3, 1, 2]);
  assert.ok(mod.levels.every(level => level === design));
  assert.deepEqual(animation.movement[1].image.operations[0].slice(2), [200, 0, 200, 100, 0, 48, 192, 96]);
  assert.deepEqual(animation.chase[2].image.operations[0].slice(2), [400, 100, 200, 100, 0, 48, 192, 96]);
  assert.deepEqual(animation.flee[0].image.operations[0].slice(2), [0, 200, 200, 100, 0, 48, 192, 96]);
  assert.deepEqual(animation.attack[1].image.operations[0].slice(2), [200, 300, 200, 100, 0, 48, 192, 96]);
  assert.deepEqual(animation.chase[2].mask.operations.find(operation => operation[0] === 'drawImage').slice(2), [200, 50, 100, 50, 0, 48, 192, 96]);
  assert.equal(mod.pixelBytes, 8 * 2 * 192 * 192 * 4, 'unused cells and fallback body do not allocate duplicate surfaces');
  mod.dispose(); assert.ok(fixture.state.canvases.every(canvas => canvas.width === 0 && canvas.height === 0));
});

test('cell sheets reuse overlapping animation frames and omitted state rows stay absent', async () => {
  const source = manifest({ assets: { cells: [{ image: 'body.png', frames: 2, columns: 2, rows: 1, chase_line: 0, chase_frames: 1 }] } });
  const fixture = hooks(), mod = await prepareModArchive(archive(source, { 'body.png': png(40, 20) }), fixture);
  const animation = mod.levels[0].animation;
  assert.equal(animation.movement[0].image, animation.chase[0].image);
  assert.equal(animation.flee, undefined); assert.equal(animation.attack, undefined);
  assert.equal(fixture.state.canvases.length, 2); mod.dispose();
});

function crowdedAnimatedArchive() {
  const assets = {}, cells = Array.from({ length: 10 }, (_, index) => {
    const image = `cell-${index}.png`, mask = `mask-${index}.png`;
    assets[image] = png(800, 300); assets[mask] = png(400, 150);
    return { level: index + 1, image, mask, frames: 4, columns: 4, rows: 3,
      chase_line: 1, chase_frames: 4, flee_line: 2, flee_frames: 4 };
  });
  Object.assign(assets, { 'lava.png': png(768, 768), 'basalt.png': png(384, 384), 'rim.png': png(512, 64),
    'birth.png': png(512, 128), 'death.png': png(512, 128) });
  const source = manifest({ formatVersion: 3, assets: { cells, terrain: {
    playground: { image: 'lava.png', columns: 2, rows: 2 }, filler: 'basalt.png', border: 'rim.png',
  }, birth: { image: 'birth.png', frames: 4 }, death: { image: 'death.png', frames: 4 } } });
  return { source, assets };
}

test('120 masked animation frames preflight at 144 pixels while fixed bodies keep their prepared size', async () => {
  const { source, assets } = crowdedAnimatedArchive(), fixture = hooks();
  const mod = await prepareModArchive(archive(source, assets), fixture);
  assert.equal(mod.pixelBytes, 23511040);
  assert.ok(mod.pixelBytes <= MOD_LIMITS.preparedPixelBytes);
  for (const level of mod.levels) for (const sequence of Object.values(level.animation)) for (const frame of sequence) {
    assert.deepEqual([frame.image.width, frame.image.height, frame.mask.width, frame.mask.height], [144, 144, 144, 144]);
  }
  const frame = mod.levels[0].animation.flee[3];
  assert.deepEqual(frame.image.operations[0].slice(2), [600, 200, 200, 100, 0, 36, 144, 72]);
  assert.deepEqual(frame.mask.operations.find(operation => operation[0] === 'drawImage').slice(2), [300, 100, 100, 50, 0, 36, 144, 72]);
  assert.deepEqual(mod.terrain.playground.tiles.map(tile => [tile.width, tile.height]), Array(4).fill([384, 384]));
  assert.deepEqual([mod.terrain.filler.width, mod.terrain.border.width, mod.birth.frameWidth], [384, 512, 128]);
  assert.equal(fixture.state.decoded, fixture.state.closed);
  mod.dispose(); assert.ok(fixture.state.canvases.every(canvas => canvas.width === 0 && canvas.height === 0));

  const mixed = structuredClone(source);
  mixed.assets.cells[9] = { level: 10, image: 'cell-9.png', mask: 'mask-9.png' };
  const mixedHooks = hooks(), mixedMod = await prepareModArchive(archive(mixed, assets), mixedHooks);
  assert.equal(mixedMod.levels[0].image.width, 144);
  assert.deepEqual([mixedMod.levels[9].image.width, mixedMod.levels[9].mask.width], [192, 192]);
  assert.ok(mixedMod.pixelBytes <= MOD_LIMITS.preparedPixelBytes); mixedMod.dispose();
});

test('preflight shares identical sheets, tails, terrain and effects using aligned-mask cache keys', async () => {
  const cells = Array.from({ length: 10 }, (_, index) => ({ level: index + 1,
    image: index < 5 ? 'wide.png' : 'tall.png', mask: 'mask.png', tail: 'tail.png', frames: 4, columns: 4, rows: 3,
    chase_line: 1, chase_frames: 4, flee_line: 2, flee_frames: 4, attack_line: 0, attack_frames: 4 }));
  const source = manifest({ assets: { cells, terrain: { filler: { image: 'tiles.png', columns: 2, rows: 2 },
    playground: { image: 'tiles.png', columns: 2, rows: 2, weights: [1, 0, 0, 0] }, border: 'rim.png' },
  birth: { image: 'effect.png', frames: 4 }, death: { image: 'effect.png', frames: 4 } } });
  const fixture = hooks(), mod = await prepareModArchive(archive(source, { 'wide.png': png(800, 300), 'tall.png': png(400, 800),
    'mask.png': png(400, 150), 'tail.png': png(64, 1024), 'tiles.png': png(768, 768), 'rim.png': png(512, 64), 'effect.png': png(512, 128) }), fixture);
  assert.equal(mod.levels[0].image.width, 192, 'duplicate declared levels must not force lower-resolution preparation');
  assert.equal(mod.pixelBytes, 48 * 192 * 192 * 4 + 16 * 256 * 4 + 4 * 384 * 384 * 4 + 512 * 64 * 4 + 4 * 128 * 128 * 4);
  assert.equal(mod.levels[0].image, mod.levels[4].image);
  assert.equal(mod.levels[5].image, mod.levels[9].image);
  assert.equal(mod.levels[0].mask, mod.levels[4].mask);
  assert.notEqual(mod.levels[0].mask, mod.levels[5].mask, 'one mask resource with different body letterboxing needs distinct surfaces');
  assert.equal(mod.levels[0].animation.attack[0].image, mod.levels[0].animation.movement[0].image);
  assert.equal(mod.levels[0].tail, mod.levels[9].tail);
  assert.equal(mod.terrain.filler.tiles[0], mod.terrain.playground.tiles[0]);
  assert.equal(mod.birth, mod.death);
  assert.equal(fixture.state.decoded, 8, 'body and mask cache roles include aligned rectangles; remaining roles are shared');
  mod.dispose(); assert.ok(fixture.state.canvases.every(canvas => canvas.width === 0 && canvas.height === 0));
});

test('under-budget 80-frame mods retain 192-pixel bodies and adaptive preparation stops at its 64-pixel floor', async () => {
  const fixture = crowdedAnimatedArchive(), light = structuredClone(fixture.source);
  for (const cell of light.assets.cells) { cell.rows = 2; delete cell.chase_line; delete cell.chase_frames; cell.flee_line = 1; }
  light.assets.terrain.playground = 'lava.png';
  const lightAssets = { ...fixture.assets, 'lava.png': png(320, 320), 'basalt.png': png(320, 320) };
  const lightHooks = hooks(), lightMod = await prepareModArchive(archive(light, lightAssets), lightHooks);
  assert.equal(lightMod.pixelBytes, 25067520);
  assert.ok(lightMod.levels.every(level => Object.values(level.animation).flat().every(frame => frame.image.width === 192 && frame.mask.width === 192)));
  lightMod.dispose();

  const minimum = structuredClone(fixture.source);
  delete minimum.assets.birth; delete minimum.assets.death;
  minimum.assets.terrain = { playground: { image: 'floor.png', columns: 5, rows: 4 } };
  const minimumHooks = hooks(), minimumMod = await prepareModArchive(archive(minimum, { ...fixture.assets, 'floor.png': png(2560, 2048) }), minimumHooks);
  assert.equal(minimumMod.levels[0].image.width, 64);
  assert.equal(minimumMod.pixelBytes, 20 * 512 * 512 * 4 + 240 * 64 * 64 * 4);
  minimumMod.dispose();
  minimum.assets.terrain.playground = { image: 'floor.png', columns: 7, rows: 3 };
  const unfit = hooks();
  await assert.rejects(prepareModArchive(archive(minimum, { ...fixture.assets, 'floor.png': png(3584, 1536) }), unfit), /24 MiB graphics budget/);
  assert.equal(unfit.state.decoded, 0); assert.equal(unfit.state.canvases.length, 0);
});

test('preflight rejects unfit fixed resources before decoding and adaptive failures dispose allocated frames', async () => {
  const source = manifest({ assets: { cells: ['body.png'], terrain: { playground: { image: 'tiles.png', columns: 8, rows: 4 } } } });
  const fixture = hooks();
  await assert.rejects(prepareModArchive(archive(source, { 'tiles.png': png(4096, 2048) }), fixture), /24 MiB graphics budget/);
  assert.equal(fixture.state.decoded, 0); assert.equal(fixture.state.canvases.length, 0);
  const animated = crowdedAnimatedArchive(), failed = hooks({ failAt: 4 });
  await assert.rejects(prepareModArchive(archive(animated.source, animated.assets), failed), /intentional decode failure/);
  assert.equal(failed.state.closed, 3);
  assert.ok(failed.state.canvases.length > 0);
  assert.ok(failed.state.canvases.every(canvas => canvas.width === 0 && canvas.height === 0));
});

test('oversized sheet grids and prepared tile budgets fail atomically and release temporary graphics', async () => {
  const make = resource => manifest({ assets: { cells: ['body.png'], terrain: { playground: resource } } });
  const tooSmall = hooks();
  await assert.rejects(prepareModArchive(archive(make({ image: 'tiles.png', columns: 4 }), { 'tiles.png': png(3, 3) }), tooSmall), /grid is larger/);
  assert.equal(tooSmall.state.closed, tooSmall.state.decoded);
  assert.ok(tooSmall.state.canvases.every(canvas => canvas.width === 0));
  const tooLarge = hooks();
  await assert.rejects(prepareModArchive(archive(make({ image: 'tiles.png', columns: 8, rows: 4 }), { 'tiles.png': png(4096, 2048) }), tooLarge), /24 MiB graphics budget/);
  assert.equal(tooLarge.state.closed, tooLarge.state.decoded);
  assert.ok(tooLarge.state.canvases.every(canvas => canvas.width === 0));
  const cellSource = manifest({ assets: { cells: [{ image: 'body.png', columns: 16 }] } }), cellHooks = hooks();
  await assert.rejects(prepareModArchive(archive(cellSource, { 'body.png': png(8, 8) }), cellHooks), /grid is larger/);
  assert.equal(cellHooks.state.closed, 1);
});

test('author packer includes object surface sheets and animated cell references', async () => modFolder(async folder => {
  await writeFile(join(folder, 'tiles.png'), png(60, 20));
  await writeFile(join(folder, 'mod.json'), JSON.stringify(manifest({ formatVersion: 3, assets: {
    terrain: { playground: { image: 'tiles.png', columns: 3, weights: [0.7, 0.15, 0.15] } },
    cells: [{ image: 'body.png', frames: 2, columns: 2, rows: 2, chase_line: 1, chase_frames: 2 }],
  } })));
  const packed = await packModFolder(folder, { out: join(folder, 'sheets.hymod') });
  const parsed = parseModArchive(packed.bytes);
  assert.equal(parsed.files.has('tiles.png'), true); assert.equal(parsed.manifest.formatVersion, 3);
  assert.deepEqual(parsed.manifest.assets.terrain.playground.weights, [0.7, 0.15, 0.15]);
  assert.equal(parsed.manifest.assets.cells[0].chase_line, 1);
  assert.deepEqual(packed.resources['tiles.png'], { width: 60, height: 20, mime: 'image/png' });
}));
