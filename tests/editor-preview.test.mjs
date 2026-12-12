import test from 'node:test';
import assert from 'node:assert/strict';
import { previewArchive, previewResourcePaths } from '../editor/preview.js';
import { parseModArchive, MOD_LIMITS } from '../web/mods.js';

const image = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'));
const manifest = patch => ({ format: 'hayya-mod', formatVersion: 3, id: 'preview-test', name: 'Unsaved name',
  assets: { cells: [{ level: 1, image: 'assets/body.png' }] }, ...patch });

test('editor preview collects the owning schema references only and shares reused resources', () => {
  const value = manifest({ assets: {
    cells: [{ level: 1, image: 'body.png', mask: 'mask.png', tail: 'tail.png' }, { level: 5, image: 'body.png' }],
    terrain: { filler: 'rock.png', playground: { image: 'ground.png', columns: 2, rows: 2 }, border: 'edge.png' },
    birth: { image: 'life.png', frames: 1 }, death: { image: 'life.png', frames: 1 },
  }, unrelatedSourceFile: 'large-source-atlas.png' });
  assert.deepEqual(previewResourcePaths(value), ['body.png', 'edge.png', 'ground.png', 'life.png', 'mask.png', 'rock.png', 'tail.png']);
  assert.deepEqual(previewResourcePaths({ cell: { body: 'old.png' } }), ['old.png']);
});

test('editor previews unsaved metadata and byte overrides through an actual parseable hymod', async () => {
  const value = manifest({ options: { spriteFit: 'cover', spriteAnchor: 'front' }, settings: { baseRadius: 17 },
    customNotes: { retained: 'Draft metadata is not rewritten by preview.' } });
  const original = JSON.stringify(value);
  const archive = await previewArchive({ manifest: value, files: new Map([['assets/body.png', new Blob([image])], ['unused.png', new Uint8Array([0])]]) });
  const parsed = parseModArchive(archive);
  assert.equal(parsed.manifest.name, 'Unsaved name');
  assert.equal(parsed.manifest.options.spriteFit, 'cover');
  assert.equal(parsed.manifest.options.spriteAnchor, 'front');
  assert.equal(parsed.manifest.settings.baseRadius, 17);
  assert.deepEqual(parsed.files.get('assets/body.png'), image);
  assert.equal(parsed.files.has('unused.png'), false);
  assert.equal(JSON.parse(new TextDecoder().decode(parsed.files.get('mod.json'))).customNotes.retained, value.customNotes.retained);
  assert.equal(JSON.stringify(value), original);
});

test('preview refuses invalid formats and traversal before asking the resource provider', async () => {
  let reads = 0;
  const getResource = () => { reads++; return image; };
  await assert.rejects(previewArchive({ manifest: manifest({ formatVersion: 999 }), getResource }), /newer or unsupported/);
  await assert.rejects(previewArchive({ manifest: manifest({ assets: { cells: [{ image: '../outside.png' }] } }), getResource }), /inside the archive/);
  assert.equal(reads, 0);
});

test('missing and oversized preview resources identify their fields without building a giant archive', async () => {
  await assert.rejects(previewArchive({ manifest: manifest(), getResource: () => null }), /assets\/body.png: Image is missing/);
  await assert.rejects(previewArchive({ manifest: manifest(), getResource: () => new Uint8Array(MOD_LIMITS.entryBytes + 1) }), /assets\/body.png: This image exceeds the 16 MiB/);
});
