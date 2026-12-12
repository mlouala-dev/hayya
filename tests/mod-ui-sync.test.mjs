import test from 'node:test';
import assert from 'node:assert/strict';
import { createModController } from '../web/mod-ui.js';
import { normalizeSettings } from '../web/settings.js';
import { zipSync, strToU8 } from '../web/vendor/fflate-0.8.2.js';

function archive({ width = 20, height = 40, settings = {}, options = {} } = {}) {
  const png = new Uint8Array(32), view = new DataView(png.buffer);
  view.setUint32(0, 0x89504e47); view.setUint32(4, 0x0d0a1a0a);
  view.setUint32(8, 13); view.setUint32(12, 0x49484452); view.setUint32(16, width); view.setUint32(20, height);
  const manifest = { format: 'hayya-mod', formatVersion: 2, id: 'same-identity', version: '1.0.0', name: 'Shared mod',
    assets: { cells: [{ level: 1, image: 'body.png' }] }, settings, options };
  return zipSync({ 'mod.json': strToU8(JSON.stringify(manifest)), 'body.png': png }, { level: 0 });
}
function fixture(t) {
  const originals = Object.fromEntries(['document', 'localStorage', 'indexedDB', 'createImageBitmap'].map(key => [key, globalThis[key]]));
  t.after(() => { for (const [key, value] of Object.entries(originals)) {
    if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
  } });
  const state = { saved: null, reads: 0, writes: 0, deletes: 0, storageWrites: 0, decode: 0,
    notifications: 0, commits: 0, refreshes: 0, setSettings: 0, rendererChanges: [], canvases: [],
    modes: [], values: new Map(), failRead: false, decodeBarrier: null,
    settings: normalizeSettings({ colorMode: 'light', baseRadius: 9, gridOpacity: 0.1 }) };
  const fileInput = { files: [], value: '' };
  globalThis.document = { getElementById: () => fileInput, createElement: tag => {
    assert.equal(tag, 'canvas'); const canvas = { width: 0, height: 0,
      getContext: () => ({ drawImage() {}, fillRect() {} }) };
    state.canvases.push(canvas); return canvas;
  } };
  globalThis.localStorage = {
    getItem: key => state.values.get(key) ?? null,
    setItem: (key, value) => { state.storageWrites++; state.values.set(key, value); },
  };
  globalThis.createImageBitmap = async blob => {
    state.decode++; if (state.decodeBarrier) await state.decodeBarrier;
    const view = new DataView(await blob.arrayBuffer()); return { width: view.getUint32(16), height: view.getUint32(20), close() {} };
  };
  globalThis.indexedDB = { open: () => {
    const request = {};
    queueMicrotask(() => { request.result = {
      objectStoreNames: { contains: () => true }, close() {},
      transaction: (_name, mode) => {
        state.modes.push(mode);
        const transaction = { objectStore: () => {
          const run = action => { const result = {}; queueMicrotask(() => {
            if (state.failRead && mode === 'readonly') { result.error = new Error('read failed'); transaction.error = result.error; transaction.onerror?.(); return; }
            result.result = action(); result.onsuccess?.(); queueMicrotask(() => transaction.oncomplete?.());
          }); return result; };
          return {
            get: () => run(() => { state.reads++; return structuredClone(state.saved); }),
            put: value => run(() => { state.writes++; state.saved = structuredClone(value); }),
            delete: () => run(() => { state.deletes++; state.saved = null; }),
          };
        } }; return transaction;
      },
    }; request.onsuccess?.(); });
    return request;
  } };
  const controller = createModController({ renderer: { setMod: mod => state.rendererChanges.push(mod) },
    getSettings: () => state.settings, setSettings: value => { state.setSettings++; state.settings = normalizeSettings(value); },
    refresh: () => state.refreshes++, notify: () => state.notifications++, committed: () => state.commits++ });
  const counts = () => ({ writes: state.writes, deletes: state.deletes, storageWrites: state.storageWrites,
    notifications: state.notifications, commits: state.commits });
  const external = (bytes, previousSettings = state.settings) => { state.saved = { bytes: bytes.slice().buffer,
    previousSettings: structuredClone(previousSettings), fileName: 'external.hymod' }; state.values.set('hayya.mod.disabled', '0'); };
  return { state, controller, counts, external };
}

test('passive mod sync reuses byte-identical graphics without touching live settings or publishing storage', async t => {
  const { state, controller, counts } = fixture(t), input = archive();
  assert.equal(await controller.load(input), true);
  const active = controller.active, before = counts(), decode = state.decode, changes = state.rendererChanges.length;
  const settingCalls = state.setSettings, refreshes = state.refreshes;
  input.fill(0); // A caller retaining its original buffer cannot mutate our identity snapshot.
  state.settings = normalizeSettings({ ...state.settings, gridOpacity: 0.37 });
  const live = state.settings;
  assert.equal(await controller.sync(), true);
  assert.equal(controller.active, active); assert.equal(state.decode, decode);
  assert.equal(state.rendererChanges.length, changes); assert.equal(state.setSettings, settingCalls);
  assert.equal(state.settings, live); assert.equal(state.refreshes, refreshes); assert.deepEqual(counts(), before);
});

test('changed persisted graphics prepare before replacing the current mod and do not reapply defaults', async t => {
  const { state, controller, counts, external } = fixture(t);
  await controller.load(archive()); const old = controller.active, oldBody = old.levels[0].image;
  state.settings = normalizeSettings({ ...state.settings, baseRadius: 11, showBirthEchoes: true });
  external(archive({ width: 40, height: 20, settings: { baseRadius: 20 }, options: { birthEcho: false } }));
  const before = counts(); let release;
  state.decodeBarrier = new Promise(resolve => { release = resolve; });
  const syncing = controller.sync();
  while (state.decode < 2) await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(controller.active, old); assert.ok(oldBody.width > 0, 'old graphics survive while the replacement decodes');
  assert.equal(await controller.sync(), false, 'a concurrent sync is reported busy');
  release(); assert.equal(await syncing, true);
  assert.notEqual(controller.active, old); assert.equal(oldBody.width, 0);
  assert.equal(state.settings.baseRadius, 11, 'restore/sync does not replay designer defaults over live choices');
  assert.equal(state.settings.showBirthEchoes, false, 'designer prohibition is still enforced');
  assert.deepEqual(counts(), before);
});

test('missing session and explicit tombstone unload only local graphics and restore the snapshot', async t => {
  const { state, controller, counts } = fixture(t);
  for (const tombstone of [false, true]) {
    const original = structuredClone(state.settings);
    await controller.load(archive({ settings: { baseRadius: 21 } })); const old = controller.active;
    const before = counts(), reads = state.reads;
    if (tombstone) state.values.set('hayya.mod.disabled', '1'); else state.saved = null;
    assert.equal(await controller.sync(), true);
    assert.equal(controller.active, null); assert.equal(state.rendererChanges.at(-1), null);
    assert.deepEqual(state.settings, original); assert.equal(old.levels[0].image.width, 0);
    if (tombstone) assert.equal(state.reads, reads, 'a tombstone needs no IndexedDB cleanup/read');
    assert.deepEqual(counts(), before);
  }
});

test('failed reads or corrupt replacements retain the working mod and never repair global storage', async t => {
  const { state, controller, counts } = fixture(t);
  await controller.load(archive()); const active = controller.active, before = counts(), settingCalls = state.setSettings;
  state.failRead = true;
  assert.equal(await controller.sync(), false); assert.equal(controller.active, active);
  state.failRead = false; state.saved.bytes = new Uint8Array(30).buffer;
  assert.equal(await controller.sync(), false); assert.equal(controller.active, active);
  delete globalThis.indexedDB;
  assert.equal(await controller.sync(), false); assert.equal(controller.active, active);
  assert.equal(state.setSettings, settingCalls); assert.ok(active.levels[0].image.width > 0);
  assert.deepEqual(counts(), before);
});

test('sync can adopt a session without default replay and unchanged art retains the latest unload snapshot', async t => {
  const { state, controller, counts, external } = fixture(t);
  const firstSnapshot = normalizeSettings({ baseRadius: 13 });
  external(archive({ settings: { baseRadius: 25 } }), firstSnapshot);
  const liveRadius = state.settings.baseRadius, before = counts();
  assert.equal(await controller.sync(), true); assert.equal(state.settings.baseRadius, liveRadius);
  const active = controller.active, calls = state.setSettings;
  const newerSnapshot = normalizeSettings({ colorMode: 'dark', baseRadius: 17 });
  state.saved.previousSettings = newerSnapshot;
  assert.equal(await controller.sync(), true); assert.equal(state.setSettings, calls); assert.equal(controller.active, active);
  state.saved = null;
  assert.equal(await controller.sync(), true); assert.deepEqual(state.settings, newerSnapshot);
  assert.deepEqual(counts(), before);
});
