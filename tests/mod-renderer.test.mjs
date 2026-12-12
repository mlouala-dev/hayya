import test from 'node:test';
import assert from 'node:assert/strict';
import { CanvasRenderer } from '../web/renderer.js';
import { ModGraphics, hueRotatePixels, colorHue } from '../web/mod-renderer.js';
import { normalizeSettings } from '../web/settings.js';

function fakeCanvases() {
  const all = [], totals = { reads: 0 };
  const create = (width = 32, height = 32) => {
    const calls = { images: [], imageStates: [], transforms: [], filters: 0, blur: 0, transform: null };
    const context = new Proxy({}, {
      get(target, key) {
        if (key === 'drawImage') return (...args) => {
          calls.images.push(args); calls.imageStates.push({ args, alpha: target.globalAlpha, transform: calls.transform });
          if (args[0]?.calls?.pixels || args[0]?.pixels || args[0]?.pixel) calls.pixels = args[0].calls?.pixels || args[0].pixels || args[0].pixel;
        };
        if (key === 'setTransform') return (...args) => { calls.transforms.push(args); calls.transform = args; };
        if (key === 'createRadialGradient') return () => ({ addColorStop() {} });
        if (key === 'createPattern') return () => ({});
        if (key === 'getImageData') return (x, y, w, h) => {
          totals.reads++; const data = new Uint8ClampedArray(w * h * 4); data.fill(160);
          const pixels = canvas.pixels || calls.pixels;
          if (pixels?.length === data.length) data.set(pixels);
          else {
            const pixel = canvas.pixel || pixels?.slice(0, 4);
            if (pixel) for (let p = 0; p < data.length; p += 4) data.set(pixel, p);
          }
          return { data, width: w, height: h };
        };
        if (key === 'createImageData') return (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
        if (key === 'putImageData') return image => { calls.pixels = image.data; };
        return target[key] ?? (() => {});
      },
      set(target, key, value) {
        if (key === 'filter' && value !== 'none') calls.filters++;
        if (key === 'shadowBlur' && value) calls.blur++;
        target[key] = value; return true;
      },
    });
    const canvas = { width, height, calls, getContext: () => context };
    canvas.ownerDocument = { createElement: () => create() };
    all.push(canvas); return canvas;
  };
  return { create, all, totals };
}

const profile = { name: 'high', tailPoints: 24, opacityBands: 8, mindmapHz: 15 };
// These sprite regressions isolate mod geometry; scene grading is covered by
// terrain-effects renderer/browser tests.
const settings = edits => normalizeSettings({ gridOpacity: 0, vignette: 0, showLifeAnimations: false,
  walkableInnerShadow: 0, terrainInnerShadow: 0, sceneGradient: 0, ...edits });
const cell = (id, edits = {}) => ({ id, name: `Cell ${id}`, alive: true, level: id % 10 + 1, factionId: id % 8,
  x: 30 + id % 20 * 30, y: 30 + Math.floor(id / 20) * 30, angle: id % 2 ? 0 : Math.PI,
  radius: 7 + id % 5, memory: [], tail: [], bornAt: -100, ...edits });
function prepared(factory, edits = {}) {
  const body = factory.create(), level = { image: body, mask: null, tail: null };
  return { manifest: { id: 'test', options: { tileSize: 64, borderWidth: 12, orientation: 'left-right',
    tailDirection: 'left-right', explosion: true, birthEcho: true, factionBaseHue: 210, ...edits.options } },
    levels: Array(10).fill(level), terrain: { filler: null, border: null, playground: null }, birth: null, death: null,
    pixelBytes: body.width * body.height * 4, ...edits };
}
function setup(modEdits = {}, settingEdits = {}) {
  const factory = fakeCanvases(), canvas = factory.create(800, 600), renderer = new CanvasRenderer(canvas);
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const mod = prepared(factory, modEdits); renderer.setMod(mod);
  return { factory, canvas, renderer, mod, appearance: settings(settingEdits) };
}

test('faction hue masks preserve black regions and source alpha, with no source mutation', () => {
  const source = Uint8ClampedArray.from([240, 30, 10, 0, 240, 30, 10, 180, 240, 30, 10, 255]);
  const copy = source.slice(), mask = Uint8ClampedArray.from([255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
  const result = hueRotatePixels(source, mask, 120);
  assert.deepEqual(source, copy);
  assert.equal(result[3], 0); assert.equal(result[7], 180); assert.equal(result[11], 255);
  assert.deepEqual(result.slice(4, 8), source.slice(4, 8));
  assert.notDeepEqual(result.slice(8, 11), source.slice(8, 11));
  assert.notDeepEqual(hueRotatePixels(source, null, 120).slice(4, 7), source.slice(4, 7), 'omitting a mask shifts the full graphic');
  assert.equal(colorHue('#ff0000'), 0); assert.equal(colorHue('#00ff00'), 120); assert.equal(colorHue('#0000ff'), 240);
});

test('300 no-tail mod cells use one image each and two facing batches without warm reads or allocations', () => {
  const { factory, canvas, renderer, appearance } = setup();
  const simulation = { cells: Array.from({ length: 300 }, (_, i) => cell(i + 1)), corpses: [], deathEvents: [], time: 10 };
  const before = JSON.stringify(simulation);
  const first = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 0 }) };
  assert.equal(first.modDrawCalls, 300); assert.equal(first.modTailBuilds, 0); assert.equal(first.modSpriteBuilds, 0);
  const allocations = factory.all.length, reads = factory.totals.reads;
  const transforms = canvas.calls.transforms.length;
  const second = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 16 }) };
  assert.equal(second.modDrawCalls, 300); assert.equal(second.mainDrawCalls, 301);
  assert.equal(second.cacheBuilds, 0); assert.equal(second.modBorderTriangles, 0);
  assert.equal(factory.all.length, allocations); assert.equal(factory.totals.reads, reads);
  assert.equal(canvas.calls.transforms.length - transforms, 3, 'left/right populations share two transforms and one restore');
  assert.equal(canvas.calls.filters, 0); assert.equal(canvas.calls.blur, 0);
  for (const call of canvas.calls.images.filter(call => call[0] === renderer.modGraphics.mod.levels[0].image))
    assert.ok(call[3] >= 14 && call[3] <= 22 && call[3] === call[4], 'head image stays inside the physical diameter box');
  assert.equal(JSON.stringify(simulation), before);
  renderer.dispose();
});

test('faction variants are baked once per palette and released when replaced or unloaded', () => {
  const { factory, renderer, appearance } = setup({}, { factionMode: true, factionCount: 8 });
  const simulation = { cells: [cell(1)], corpses: [], deathEvents: [], time: 10 };
  const first = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 0 }) };
  assert.equal(first.modSpriteBuilds, 80);
  const variants = [...renderer.modGraphics.variantSurfaces], reads = factory.totals.reads, allocations = factory.all.length;
  const second = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 16 }) };
  assert.equal(second.modSpriteBuilds, 0); assert.equal(second.modSpriteBuildsTotal, 80);
  assert.equal(factory.totals.reads, reads); assert.equal(factory.all.length, allocations);
  appearance.factionColors[0] = '#123456'; renderer.invalidateAppearance(appearance);
  renderer.render({ simulation, settings: appearance, profile, nowMs: 32 });
  assert.ok(variants.every(surface => surface.canvas.width === 0));
  assert.equal(factory.totals.reads, reads, 'palette edits reuse the original decoded pixels');
  const latest = [...renderer.modGraphics.variantSurfaces]; renderer.setMod(null);
  assert.ok(latest.every(surface => surface.canvas.width === 0));
  renderer.render({ simulation, settings: appearance, profile, nowMs: 48 });
  assert.equal(renderer.modGraphics, null); assert.equal(renderer.diagnostics.modBytes, 0);
  assert.ok(renderer.cellSprites.has(simulation.cells[0]), 'unload restores native cell graphics');
  renderer.dispose();
});

test('per-design faction reference hues align differently colored bodies and tails at bake time', () => {
  const { factory, renderer, mod, appearance } = setup({}, { factionMode: true, factionCount: 2,
    factionColors: ['#ff0000', '#00ff00'] });
  const red = factory.create(), blue = factory.create(), redTail = factory.create(32, 16), blueTail = factory.create(32, 16);
  red.pixel = redTail.pixel = [240, 30, 10, 255]; blue.pixel = blueTail.pixel = [10, 30, 240, 255];
  const base = { image: red, mask: null, tail: redTail, factionBaseHue: 0 };
  mod.levels = Array(10).fill(base);
  mod.levels[1] = { image: blue, mask: null, tail: blueTail, factionBaseHue: 240 };
  mod.levels[2] = { image: blue, mask: null, tail: blueTail };
  mod.manifest.options.factionBaseHue = 0;
  const simulation = { cells: [cell(1)], corpses: [], deathEvents: [], time: 10 };
  renderer.render({ simulation, settings: appearance, profile, nowMs: 0 });
  const variant = renderer.modGraphics.variants[0];
  for (const level of [0, 1]) {
    const body = variant[level].image.calls.pixels, tail = variant[level].tail.calls.pixels;
    assert.ok(body[0] > body[2] + 80, 'both red and blue source designs must become the red faction hue');
    assert.deepEqual(body.slice(0, 4), tail.slice(0, 4), 'matching anatomical parts must share hue and level brightness');
    assert.equal(body[3], 255);
  }
  assert.ok(variant[2].image.calls.pixels[2] > variant[2].image.calls.pixels[0] + 80,
    'an omitted per-design hue retains the global reference behavior');
  assert.equal(renderer.modGraphics.normalLevels[0].image, red);
  assert.equal(renderer.modGraphics.normalLevels[1].image, blue, 'normal mode keeps each fish original artwork');
  const allocations = factory.all.length, reads = factory.totals.reads;
  const warm = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 16 }) };
  assert.equal(warm.modSpriteBuilds, 0); assert.equal(factory.all.length, allocations); assert.equal(factory.totals.reads, reads);
  renderer.dispose();
});

test('80 masked animation frames retain every faction color within the variant budget at two and eight factions', () => {
  for (const count of [2, 8]) {
    const { factory, renderer, mod, appearance } = setup({}, { factionMode: true, factionCount: count,
      factionColors: ['#00ff00', '#0000ff', '#ff00ff', '#00ffff', '#ffff00', '#5f00ff', '#00ff80', '#ff8000'] });
    const mask = factory.create(192, 192);
    mask.pixels = new Uint8ClampedArray(192 * 192 * 4);
    for (let p = 0; p < mask.pixels.length; p += 4) {
      const weight = p / 4 % 192 < 96 ? 0 : 255;
      mask.pixels.set([weight, weight, weight, 255], p);
    }
    mod.levels = Array.from({ length: 10 }, (_, level) => {
      const frames = Array.from({ length: 8 }, (_, frame) => {
        const image = factory.create(192, 192);
        image.pixels = new Uint8ClampedArray(192 * 192 * 4);
        for (let p = 0; p < image.pixels.length; p += 4)
          image.pixels.set([200 + frame, 35 + level, 20, p / 4 % 192 < 96 ? 73 : 181], p);
        return { image, mask };
      });
      const movement = frames.slice(0, 4), flee = frames.slice(4);
      return { image: movement[0].image, mask, tail: null, factionBaseHue: 0,
        animation: { movement, flee, chase: movement } };
    });
    const simulation = { cells: Array.from({ length: count * 10 }, (_, id) => cell(id + 1,
      { level: id % 10 + 1, factionId: Math.floor(id / 10), state: 'fleeing' })),
    corpses: [], deathEvents: [], time: 10 };
    renderer.render({ simulation, settings: appearance, profile, nowMs: 0 });
    const graphics = renderer.modGraphics, variants = new Set();
    assert.ok(graphics.variantPixels <= graphics.maximumVariantPixels);
    for (let faction = 0; faction < count; faction++) for (let level = 0; level < 10; level++) {
      const source = mod.levels[level], variant = graphics.variants[faction][level];
      assert.equal(graphics.normalLevels[level].image, source.image, 'normal art keeps its prepared resolution');
      assert.equal(source.image.width, 192);
      for (const state of ['movement', 'flee']) for (let frame = 0; frame < 4; frame++) {
        const original = source.animation[state][frame].image, tinted = variant.animation[state][frame].image;
        assert.notEqual(tinted, original, `faction ${faction}, level ${level}, ${state} frame ${frame} must be recolored`);
        assert.equal(tinted.width, count === 2 ? 192 : 99); assert.equal(tinted.height, tinted.width);
        variants.add(tinted);
        const brightness = 0.65 + level * 0.035, pixels = tinted.calls.pixels;
        const protectedPixel = Uint8ClampedArray.from([...original.pixels.slice(0, 3)].map(value => value * brightness));
        assert.deepEqual(pixels.slice(0, 3), protectedPixel, 'black mask preserves original hue at level brightness');
        assert.equal(pixels[3], 73); assert.equal(pixels[96 * 4 + 3], 181, 'both protected and recolored source alpha survive');
        assert.notDeepEqual(pixels.slice(96 * 4, 96 * 4 + 3), protectedPixel, 'white mask receives faction hue rotation');
        assert.equal(variant.animation.chase[frame], variant.animation.movement[frame], 'shared state frames use one variant');
      }
    }
    assert.equal(variants.size, 80 * count);
    assert.equal(graphics.totalSpriteBuilds, 80 * count);
    const allocations = factory.all.length, reads = factory.totals.reads;
    simulation.time += 0.125;
    const warm = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 16 }) };
    assert.equal(warm.modSpriteBuilds, 0); assert.equal(warm.cacheBuilds, 0);
    assert.equal(factory.all.length, allocations); assert.equal(factory.totals.reads, reads);
    renderer.dispose();
  }
});

test('animated faction budgets reserve unchanged static bodies and vertical tails before choosing frame resolution', () => {
  const { factory, renderer, mod, appearance } = setup({}, { factionMode: true, factionCount: 8 });
  mod.manifest.options.tailDirection = 'top-bottom';
  const tail = factory.create(256, 64);
  mod.levels = Array.from({ length: 10 }, (_, level) => {
    const movement = Array.from({ length: level < 2 ? 1 : 8 }, () => ({ image: factory.create(192, 192), mask: null }));
    return { image: movement[0].image, mask: null, tail,
      ...(level < 2 ? {} : { animation: { movement, flee: movement } }) };
  });
  renderer.modGraphics.prepare(appearance);
  const graphics = renderer.modGraphics;
  assert.ok(graphics.variantPixels <= graphics.maximumVariantPixels);
  assert.equal(graphics.variantSurfaces.length, 1 + 8 * (2 + 8 * 8 + 10));
  for (let faction = 0; faction < 8; faction++) for (let level = 0; level < 10; level++) {
    const source = mod.levels[level], variant = graphics.variants[faction][level];
    assert.notEqual(variant.tail, tail); assert.equal(variant.tail.width, 32); assert.equal(variant.tail.height, 128);
    assert.notEqual(variant.image, source.image);
    assert.equal(variant.image.width, level < 2 ? 192 : 102, 'only animated bodies adapt to the reserved budget');
  }
  assert.equal(graphics.normalLevels[0].tail, graphics.normalLevels[9].tail, 'shared normal tail rotation is reserved once');
  assert.equal(graphics.normalLevels[0].tail.width, 32); assert.equal(graphics.normalLevels[0].tail.height, 128);
  renderer.dispose();
});

test('terrain repeats and deformed coastline ribbons are built only with the cached background', () => {
  const { factory, renderer, mod, appearance } = setup();
  mod.terrain = { filler: factory.create(64, 64), playground: factory.create(64, 64), border: factory.create(128, 24) };
  const environment = { version: 1, obstacles: [{ kind: 'island', points: [
    { x: 300, y: 200 }, { x: 400, y: 180 }, { x: 450, y: 260 }, { x: 380, y: 230 }, { x: 330, y: 300 },
  ] }] };
  const simulation = { cells: [cell(1)], corpses: [], deathEvents: [], environment, time: 10 };
  const first = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 0 }) };
  assert.ok(first.modBorderTriangles > 2 && first.modBorderTriangles <= 8192);
  assert.equal(first.environmentBuilds, 1);
  const second = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 16 }) };
  assert.equal(second.modBorderTriangles, 0); assert.equal(second.environmentBuilds, 0); assert.equal(second.cacheBuilds, 0);
  environment.version++;
  const resized = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 32 }) };
  assert.ok(resized.modBorderTriangles > 0); assert.equal(resized.environmentBuilds, 1);
  renderer.dispose();
});

test('shore ribbons reach viewport edges while omitting outer frame edges and retaining texture phase', () => {
  const { factory, renderer, mod } = setup();
  mod.terrain.border = factory.create(128, 24);
  const width = 200, height = 120, environment = { obstacles: [{ kind: 'border', points: [
    { x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: 60 }, { x: width / 2, y: 30 }, { x: 0, y: 60 },
  ] }] };
  const before = JSON.stringify(environment), paths = [], transforms = [];
  let current;
  const context = new Proxy({}, { get(target, key) {
    if (key === 'beginPath') return () => { current = []; };
    if (key === 'moveTo' || key === 'lineTo') return (x, y) => current.push([x, y]);
    if (key === 'transform') return (...values) => transforms.push(values);
    if (key === 'drawImage') return () => paths.push(current);
    return target[key] ?? (() => {});
  } });
  const draws = renderer.modGraphics.drawBorders(context, environment, width, height);
  assert.equal(draws, 16, 'both real shore segments draw; top and vertical outer frame segments do not');
  assert.equal(paths.length, draws);
  assert.ok(paths.every(path => path.every(([, y]) => y > 15)), 'no ribbon is painted along the top frame');
  assert.ok(paths.some(path => path.some(([x]) => x < 0)), 'left shoreline continues to the viewport clip');
  assert.ok(paths.some(path => path.some(([x]) => x > width)), 'right shoreline continues to the viewport clip');
  const sourceU = (paths[0][0][0] - transforms[0][4]) / transforms[0][0];
  assert.ok(Math.abs(sourceU - 8) < 1e-8, 'skipped 200px top and 60px side still advance the 64px texture repeat');
  assert.equal(renderer.modGraphics.metrics.borderTriangles, draws);
  assert.equal(JSON.stringify(environment), before, 'coastline rendering does not modify the terrain');
  renderer.dispose();
});

test('surface sheet choices follow weights and stay stable across redraws and viewport growth', () => {
  const { factory, renderer, mod } = setup();
  const graphics = renderer.modGraphics;
  const tiles = Array.from({ length: 3 }, () => factory.create(32, 16));
  const sheet = { tiles, weights: [0.7, 0.15, 0.15] };
  mod.terrain.playground = sheet;
  // Capture from a separate target, since the source factory also creates tiles.
  const target = factory.create(6400, 3200), ctx = target.getContext('2d');
  assert.equal(graphics.drawPlayground(ctx, 6400, 3200), 10000);
  const counts = tiles.map(tile => target.calls.images.filter(call => call[0] === tile).length);
  assert.ok(counts[0] > 6700 && counts[0] < 7300, `weighted distribution: ${counts}`);
  assert.ok(counts.slice(1).every(count => count > 1300 && count < 1700));
  const original = target.calls.images.map(call => [...call]); target.calls.images.length = 0;
  graphics.drawPlayground(ctx, 6464, 3232);
  const expanded = target.calls.images.filter(call => call[1] < 6400 && call[2] < 3200);
  assert.deepEqual(expanded, original, 'existing positions keep their tile when the viewport grows');
  target.calls.images.length = 0; sheet.weights = [0, 1, 0];
  // A prepared descriptor is immutable; use a replacement to change weights.
  mod.terrain.playground = { tiles, weights: sheet.weights };
  graphics.drawPlayground(ctx, 256, 128);
  assert.ok(target.calls.images.every(call => call[0] === tiles[1]));
  assert.ok(target.calls.images.every(call => call[3] === 64 && call[4] === 32), 'per-tile aspect ratio is retained');
  mod.terrain.filler = { tiles, weights: [1 / 3, 1 / 3, 1 / 3] };
  target.calls.images.length = 0;
  graphics.drawTerrain(ctx, { obstacles: [{ points: [{ x: 65, y: 33 }, { x: 127, y: 33 }, { x: 127, y: 63 }] }] }, 6400, 3200);
  assert.equal(target.calls.images.length, 1, 'clipped terrain bounds avoid filling the entire viewport per obstacle');
  assert.deepEqual(target.calls.images[0].slice(1, 3), [64, 32]);
  renderer.dispose();
});

test('extremely thin surface tiles keep their aspect and complete coverage within a bounded draw count', () => {
  const { factory, renderer, mod } = setup();
  const tile = factory.create(512, 1), target = factory.create(3840, 2160);
  mod.manifest.options.tileSize = 16;
  mod.terrain.playground = { tiles: [tile], weights: [1] };
  const draws = renderer.modGraphics.drawPlayground(target.getContext('2d'), 3840, 2160);
  assert.ok(draws <= 32768 && draws > 0);
  const first = target.calls.images[0], last = target.calls.images.at(-1);
  assert.equal(first[3] / first[4], 512);
  assert.ok(last[1] + last[3] >= 3840 && last[2] + last[4] >= 2160);
  renderer.dispose();
});

test('cell sheets use scene time, switch state rows and play attacks once before falling back', () => {
  const { factory, renderer, mod, appearance, canvas } = setup();
  const sequence = count => Array.from({ length: count }, () => ({ image: factory.create(), mask: null }));
  const animation = { movement: sequence(2), chase: sequence(3), flee: sequence(2), attack: sequence(2) };
  mod.levels = Array(10).fill({ image: animation.movement[0].image, mask: null, tail: null, animation });
  const a = cell(1, { state: 'wandering' }), simulation = { cells: [a], corpses: [], deathEvents: [], time: 10 };
  const draw = (time, state = a.state) => {
    simulation.time = time; a.state = state;
    renderer.render({ simulation, settings: appearance, profile, nowMs: time * 1000 });
    return canvas.calls.images.at(-1)[0];
  };
  assert.equal(draw(10), animation.movement[0].image);
  const reads = factory.totals.reads, allocations = factory.all.length;
  assert.equal(draw(10.125), animation.movement[1].image);
  assert.equal(draw(10.125), animation.movement[1].image, 'paused scene time freezes playback');
  assert.equal(draw(10.25), animation.movement[0].image, 'movement loops');
  assert.equal(draw(10.25, 'chasing'), animation.chase[1].image);
  assert.equal(draw(10.25, 'fleeing'), animation.flee[0].image);
  a.attackedAt = 10.25;
  assert.equal(draw(10.25), animation.attack[0].image, 'attack takes precedence over fleeing');
  assert.equal(draw(10.375), animation.attack[1].image);
  assert.equal(draw(10.5), animation.flee[0].image, 'expired attack resumes the current state');
  assert.equal(draw(10.125), animation.flee[1].image, 'a future attack cue cannot affect rewound time');
  assert.equal(factory.totals.reads, reads); assert.equal(factory.all.length, allocations);
  assert.equal(renderer.diagnostics.modSpriteBuilds, 0);
  renderer.dispose();
});

test('missing cell state rows use movement and full orientation retains the physical diameter', () => {
  const { factory, renderer, mod, appearance, canvas } = setup();
  mod.manifest.options.orientation = 'full';
  const movement = [{ image: factory.create(), mask: null }, { image: factory.create(), mask: null }];
  mod.levels = Array(10).fill({ image: movement[0].image, mask: null, tail: null, animation: { movement } });
  const a = cell(1, { angle: Math.PI / 2, radius: 12, state: 'chasing', attackedAt: 10 });
  const simulation = { cells: [a], corpses: [], deathEvents: [], time: 10.125 };
  renderer.render({ simulation, settings: appearance, profile, nowMs: 0 });
  const rendered = canvas.calls.images.at(-1);
  assert.equal(rendered[0], movement[1].image);
  assert.deepEqual(rendered.slice(1), [-12, -12, 24, 24]);
  assert.ok(Math.abs(canvas.calls.imageStates.at(-1).transform[1] - 1) < 1e-10);
  a.state = 'fleeing'; simulation.time = 10.25;
  renderer.render({ simulation, settings: appearance, profile, nowMs: 16 });
  assert.equal(canvas.calls.images.at(-1)[0], movement[0].image);
  renderer.dispose();
});

test('every cell frame receives cached faction tint and anatomical atlas registration', () => {
  const factory = fakeCanvases(), source = factory.create(), mask = factory.create();
  source.pixel = [240, 30, 10, 180]; mask.pixel = [255, 255, 255, 255];
  const first = { image: source, mask }, second = { image: factory.create(), mask: factory.create() };
  second.image.pixel = [240, 30, 10, 220]; second.mask.pixel = [0, 0, 0, 255];
  const animation = { movement: [first, second], chase: [{ image: source, mask }] };
  const level = { image: source, mask, tail: null, animation };
  const mod = prepared(factory, { levels: Array(10).fill(level) });
  const createSurface = (w, h) => { const canvas = factory.create(w, h); return { canvas, ctx: canvas.getContext('2d') }; };
  const graphics = new ModGraphics(mod, createSurface);
  const appearance = settings({ factionMode: true, factionCount: 2, factionColors: ['#00ff00', '#0000ff'] });
  graphics.prepare(appearance);
  const tinted = graphics.variants[0][0].animation;
  assert.equal(tinted.chase[0].image, tinted.movement[0].image, 'overlapping state frames share a tint variant');
  assert.notDeepEqual(tinted.movement[0].image.calls.pixels.slice(0, 3), [156, 20, 6]);
  assert.deepEqual([...tinted.movement[1].image.calls.pixels.slice(0, 4)], [156, 20, 6, 220], 'black frame mask preserves source hue and alpha');
  const reads = factory.totals.reads, allocations = factory.all.length;
  graphics.prepare(appearance);
  assert.equal(factory.totals.reads, reads); assert.equal(factory.all.length, allocations);
  graphics.dispose();
  mod.manifest.options.tailProfile = 'anatomical';
  const atlased = new ModGraphics(mod, createSurface); atlased.prepare(appearance);
  for (const level of [atlased.normalLevels[0], atlased.variants[0][0]])
    for (const frames of Object.values(level.animation)) for (const frame of frames)
      assert.ok(atlased.atlasSprites.has(frame.image), 'each state frame is registered in the shared atlas');
  assert.ok(atlased.atlasPixels <= atlased.maximumAtlasPixels);
  atlased.dispose();
});

test('textured tails keep their cached world history fixed when only the head rotates', () => {
  const { factory, renderer, mod, appearance } = setup();
  mod.levels[0].tail = factory.create(8, 32);
  mod.manifest.options.tailDirection = 'top-bottom';
  const a = cell(1, { level: 1, x: 200, y: 200, angle: 0 });
  a.tail = Array.from({ length: 30 }, (_, i) => ({ x: 200 - i * 3, y: 200 }));
  const simulation = { cells: [a], corpses: [], deathEvents: [], time: 10 };
  const first = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 0 }) };
  assert.equal(first.modTailBuilds, 1);
  const entry = renderer.modGraphics.tailCache.get(a), world = [entry.minX, entry.minY, entry.width, entry.height];
  const allocations = factory.all.length, reads = factory.totals.reads;
  a.angle = Math.PI / 2;
  const second = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 1000 }) };
  assert.equal(second.modTailBuilds, 0);
  assert.deepEqual([entry.minX, entry.minY, entry.width, entry.height], world);
  assert.equal(factory.all.length, allocations); assert.equal(factory.totals.reads, reads);
  assert.ok(renderer.modGraphics.tailPixels <= renderer.modGraphics.maximumTailPixels);
  renderer.resize({ width: 800, height: 600, dpr: 2 });
  const density = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 1016 }) };
  assert.equal(density.modTailBuilds, 1, 'a backing-density change must refresh the cached tail resolution');
  renderer.dispose();
});

test('designer-disabled death explosions and birth echoes cannot be enabled by app settings', () => {
  const { factory, renderer, mod, appearance } = setup({}, { showLifeAnimations: true, showBirthEchoes: true });
  mod.manifest.options.explosion = false; mod.manifest.options.birthEcho = false;
  mod.death = { canvas: factory.create(192, 32), frames: 6, frameWidth: 32, frameHeight: 32 };
  const simulation = { cells: [cell(1)], corpses: [], time: 10,
    deathEvents: [{ id: 3, x: 300, y: 300, angle: 1.5, level: 3, radius: 8, diedAt: 9.8 }],
    birthEchoes: [{ id: 2, x: 200, y: 200, radius: 8, level: 3, childLevel: 3, bornAt: 9.8 }] };
  const before = JSON.stringify(simulation);
  const frame = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 0 }) };
  assert.equal(frame.deathAnimations, 0); assert.equal(frame.birthEchoes, 0);
  assert.equal(frame.modDrawCalls, 1); assert.equal(JSON.stringify(simulation), before);
  renderer.dispose();
});

function anatomicalFixture(settingEdits = {}) {
  const fixture = setup({}, { tailLength: 18, tailPerMeal: 0, maxTailLength: 18, tailWidth: 0.55,
    tailOpacity: 1, cellOpacity: 1, ...settingEdits });
  fixture.mod.manifest.options.orientation = 'full';
  fixture.mod.manifest.options.tailProfile = 'anatomical';
  fixture.tail = fixture.factory.create(160, 96);
  fixture.mod.levels[0].tail = fixture.tail;
  return fixture;
}

function imageDraws(canvas, renderer, image) {
  const atlas = renderer.modGraphics.atlasSprites.get(image);
  if (!atlas) return canvas.calls.imageStates.filter(call => call.args[0] === image);
  return canvas.calls.imageStates.filter(({ args }) => args[0] === atlas.canvas && args.length === 9
    && args[2] === atlas.sy && args[4] === atlas.sh && args[1] >= atlas.sx && args[1] + args[3] <= atlas.sx + atlas.sw);
}

test('anatomical fins appear immediately, remain opaque and share the newborn body growth pose', () => {
  const { renderer, canvas, tail, appearance } = anatomicalFixture({ showLifeAnimations: true, birthAnimationDuration: 1 });
  const a = cell(1, { level: 1, x: 200, y: 200, angle: 0, radius: 14, bornAt: 10 });
  const simulation = { cells: [a], corpses: [], deathEvents: [], time: 10 }, before = JSON.stringify(simulation);
  const first = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 0 }) };
  const small = imageDraws(canvas, renderer, tail);
  assert.equal(small.length, 2, 'empty movement history must not leave a newborn without its fin');
  assert.equal(first.modDrawCalls, 3); assert.equal(first.modTailBuilds, 0);
  assert.ok(small.every(call => call.alpha === 1), 'a fin is anatomy, not a fading trace');
  for (const call of small) assert.ok(Math.abs(call.args[8] - 2 * 14 * 0.55 * 0.14) < 1e-10,
    'the fin must grow at the same initial 14 percent scale as the body');
  assert.equal(JSON.stringify(simulation), before);
  const entry = renderer.modGraphics.tailCache.get(a), tip = [entry.tipX, entry.tipY];
  a.angle = Math.PI / 2;
  renderer.render({ simulation, settings: appearance, profile, nowMs: 16 });
  assert.deepEqual([entry.tipX, entry.tipY], tip, 'a seeded fin end must not turn with the head before movement begins');
  simulation.time = 11.1;
  renderer.render({ simulation, settings: appearance, profile, nowMs: 32 });
  const grown = imageDraws(canvas, renderer, tail).slice(-2);
  for (const call of grown) assert.ok(Math.abs(call.args[8] - 2 * 14 * 0.55) < 1e-10);
  assert.equal(a.radius, 14, 'visual growth never changes the circular body');
  renderer.dispose();
});

test('anatomical caudal fans keep width and historic orientation when only the head turns', () => {
  const { factory, renderer, canvas, tail, appearance } = anatomicalFixture();
  const a = cell(1, { level: 1, x: 200, y: 200, angle: 0, radius: 20 });
  a.tail = Array.from({ length: 20 }, (_, i) => ({ x: 200 - i * 3, y: 200 }));
  a.tail.distanceLimit = 17 * 20 * 46 / (60 * 7);
  const simulation = { cells: [a], corpses: [], deathEvents: [], time: 10 };
  renderer.render({ simulation, settings: appearance, profile, nowMs: 0 });
  const original = imageDraws(canvas, renderer, tail), fin = original[0];
  const entry = renderer.modGraphics.tailCache.get(a), end = [entry.finRootX, entry.finRootY, entry.tipX, entry.tipY];
  const allocations = factory.all.length, reads = factory.totals.reads;
  a.angle = Math.PI / 2;
  const second = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 1000 }) };
  const turned = imageDraws(canvas, renderer, tail).slice(-2);
  assert.deepEqual([entry.finRootX, entry.finRootY, entry.tipX, entry.tipY], end);
  assert.deepEqual(turned[0].transform, fin.transform, 'head rotation cannot rotate the terminal fan');
  assert.deepEqual(turned[0].args, fin.args, 'terminal fan pixels retain the same crop and placement');
  assert.notDeepEqual(turned[1].transform, original[1].transform, 'only the narrow connector follows the current rear anchor');
  assert.ok(turned.every(call => call.args[8] === 22 && call.alpha === 1), 'the far end has full texture height without geometric pinching');
  assert.equal(second.modTailBuilds, 0); assert.equal(renderer.modGraphics.tailPixels, 0);
  assert.equal(factory.all.length, allocations); assert.equal(factory.totals.reads, reads);
  renderer.dispose();
});

test('anatomical tail UVs preserve dorsal and ventral markings from horizontally mirrored source artwork', () => {
  for (const angle of [0, Math.PI / 2, Math.PI, -Math.PI / 3]) {
    const { renderer, canvas, tail, appearance } = anatomicalFixture();
    // An asymmetric source has a dorsal mark at V=.2 and a ventral one at
    // V=.8. The caudal crop mirrors only U, so their world ordering must match
    // the body artwork at every full-heading orientation.
    const a = cell(1, { level: 1, x: 200, y: 200, angle, radius: 20 });
    const simulation = { cells: [a], corpses: [], deathEvents: [], time: 10 };
    renderer.render({ simulation, settings: appearance, profile, nowMs: 0 });
    const spans = imageDraws(canvas, renderer, tail);
    assert.equal(spans.length, 2);
    for (const draw of spans) {
      const [ax, ay, bx, by] = draw.transform;
      const [,,,,, x, y, width, height] = draw.args;
      const dorsalX = ax * (x + width / 2) + bx * (y + height * 0.2);
      const dorsalY = ay * (x + width / 2) + by * (y + height * 0.2);
      const ventralX = ax * (x + width / 2) + bx * (y + height * 0.8);
      const ventralY = ay * (x + width / 2) + by * (y + height * 0.8);
      const downX = -Math.sin(angle), downY = Math.cos(angle);
      assert.ok((ventralX - dorsalX) * downX + (ventralY - dorsalY) * downY > height * 0.59,
        'the source ventral mark must stay on the same side as the body ventral mark');
      assert.ok(ax * by - ay * bx < 0, 'the mirrored-U source needs a reflected, rather than rotated, frame');
    }
    renderer.dispose();
  }
});

test('left-right anatomical attachment follows the upright displayed body rear at diagonal swimming headings', () => {
  for (const angle of [Math.PI / 3, Math.PI * 2 / 3]) {
    const { renderer, canvas, tail, mod, appearance } = anatomicalFixture();
    mod.manifest.options.orientation = 'left-right';
    const a = cell(1, { level: 1, x: 200, y: 200, angle, radius: 20 });
    const simulation = { cells: [a], corpses: [], deathEvents: [], time: 10 };
    renderer.render({ simulation, settings: appearance, profile, nowMs: 0 });
    const spans = imageDraws(canvas, renderer, tail), facing = Math.cos(angle) < 0 ? -1 : 1;
    assert.equal(spans.length, 2);
    assert.equal(spans[1].transform[4], a.x - facing * 0.85 * a.radius);
    assert.equal(spans[1].transform[5], a.y, 'rear attachment must remain level with the upright body center');
    for (const draw of spans) {
      assert.equal(draw.transform[0], -facing);
      assert.equal(Math.abs(draw.transform[1]), 0);
      assert.equal(Math.abs(draw.transform[2]), 0);
      assert.equal(draw.transform[3], 1, 'dorsal/ventral texture orientation stays upright for both horizontal facings');
    }
    renderer.dispose();
  }
});

test('300 moving anatomical tails stay at two blits each without per-frame surfaces or pixel reads', () => {
  const { factory, renderer, appearance } = anatomicalFixture();
  const simulation = { cells: Array.from({ length: 300 }, (_, i) => cell(i + 1, { level: 1, angle: 0 })), corpses: [], deathEvents: [], time: 10 };
  renderer.render({ simulation, settings: appearance, profile, nowMs: 0 });
  const allocations = factory.all.length, reads = factory.totals.reads;
  for (let frame = 1; frame <= 3; frame++) {
    for (const a of simulation.cells) { a.x += 0.4; a.angle += 0.02; }
    const before = JSON.stringify(simulation);
    const draw = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: frame * 16 }) };
    assert.equal(draw.modDrawCalls, 900); assert.equal(draw.mainDrawCalls, 901);
    assert.equal(draw.modTailBuilds, 0); assert.equal(draw.modSpriteBuilds, 0); assert.equal(draw.cacheBuilds, 0);
    assert.equal(renderer.modGraphics.tailCache.size, 300); assert.equal(renderer.modGraphics.tailPixels, 0);
    assert.equal(factory.all.length, allocations); assert.equal(factory.totals.reads, reads);
    assert.equal(JSON.stringify(simulation), before, 'sprite attachment cannot write history or cell state');
  }
  renderer.dispose();
});

test('anatomical faction sprites share bounded atlases with exact source rectangles and palette lifetimes', () => {
  const { factory, renderer, mod, canvas, appearance } = anatomicalFixture({ factionMode: true, factionCount: 8 });
  mod.levels[0].image.width = mod.levels[0].image.height = 192;
  const simulation = { cells: Array.from({ length: 300 }, (_, i) => cell(i + 1)), corpses: [], deathEvents: [], time: 10 };
  const first = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 0 }) }, graphics = renderer.modGraphics;
  assert.equal(first.modDrawCalls, 900); assert.ok(graphics.atlasPages.length >= 1 && graphics.atlasPages.length <= 3);
  assert.ok(graphics.atlasPixels > 0 && graphics.atlasPixels <= graphics.maximumAtlasPixels);
  assert.equal(graphics.variantPixels, 0); assert.equal(graphics.variantSurfaces.length, 0, 'copied palette buffers are released');
  const distinct = new Set();
  for (const levels of [graphics.normalLevels, ...graphics.variants]) for (const level of levels) {
    for (const image of [level.image, level.tail]) {
      const atlas = graphics.atlasSprites.get(image); assert.ok(atlas); distinct.add(atlas.canvas);
      const copy = atlas.canvas.calls.images.find(args => args[0] === image);
      assert.deepEqual(copy, [image, atlas.sx, atlas.sy], 'the source pixels are copied without scaling, rotation or alpha changes');
      assert.ok(atlas.sx >= 1 && atlas.sy >= 1 && atlas.sx + atlas.sw < atlas.canvas.width && atlas.sy + atlas.sh < atlas.canvas.height,
        'a transparent gutter isolates each source rectangle');
    }
  }
  assert.equal(distinct.size, graphics.atlasPages.length);
  const drawSources = new Set(canvas.calls.imageStates.slice(-900).map(draw => draw.args[0]));
  assert.ok(drawSources.size <= graphics.atlasPages.length, '300 fish reuse shared source textures');
  const reads = factory.totals.reads, allocations = factory.all.length, builds = graphics.totalAtlasBuilds;
  renderer.render({ simulation, settings: appearance, profile, nowMs: 16 });
  assert.equal(factory.totals.reads, reads); assert.equal(factory.all.length, allocations); assert.equal(graphics.totalAtlasBuilds, builds);
  const oldPages = [...graphics.atlasPages]; appearance.factionColors[0] = '#123456'; renderer.invalidateAppearance(appearance);
  renderer.render({ simulation, settings: appearance, profile, nowMs: 32 });
  assert.ok(oldPages.every(page => page.image.width === 0 && page.image.height === 0));
  assert.equal(factory.totals.reads, reads, 'a new palette uses retained original source pixels');
  assert.equal(mod.levels[0].image.width, 192, 'loader originals remain available for later palettes');
  const lastPages = [...graphics.atlasPages]; renderer.setMod(null);
  assert.ok(lastPages.every(page => page.image.width === 0 && page.image.height === 0));
  assert.equal(graphics.atlasPixels, 0); assert.equal(graphics.atlasPages.length, 0);
  renderer.dispose();
});

test('anatomical atlases freeze synchronously to immutable bitmaps where supported and close them on unload', () => {
  const fixture = anatomicalFixture(), { factory, renderer, appearance } = fixture;
  const previous = globalThis.OffscreenCanvas, bitmaps = [];
  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      const source = factory.create(width, height);
      source.transferToImageBitmap = () => {
        const bitmap = { width: source.width, height: source.height, calls: source.calls, closed: false,
          close() { this.closed = true; } };
        bitmaps.push(bitmap); return bitmap;
      };
      return source;
    }
  };
  try {
    const simulation = { cells: [cell(1, { level: 1 })], corpses: [], deathEvents: [], time: 10 };
    renderer.render({ simulation, settings: appearance, profile, nowMs: 0 });
    const graphics = renderer.modGraphics, allocations = factory.all.length;
    assert.ok(bitmaps.length > 0); assert.ok(graphics.atlasPages.every(page => page.surface === null && bitmaps.includes(page.image)));
    assert.ok(bitmaps.every(bitmap => !bitmap.closed));
    assert.equal(graphics.atlasSprites.get(fixture.tail).canvas, bitmaps[0]);
    renderer.render({ simulation, settings: appearance, profile, nowMs: 16 });
    assert.equal(factory.all.length, allocations, 'immutable atlas creation happens only at preparation');
    renderer.setMod(null); assert.ok(bitmaps.every(bitmap => bitmap.closed));
  } finally {
    renderer.dispose();
    if (previous === undefined) delete globalThis.OffscreenCanvas; else globalThis.OffscreenCanvas = previous;
  }
});

test('anatomical atlas budgets preserve uncopied sprite fallback instead of dropping graphics', () => {
  const { renderer, canvas, tail, appearance } = anatomicalFixture();
  renderer.modGraphics.maximumAtlasPixels = 0;
  const simulation = { cells: [cell(1, { level: 1 })], corpses: [], deathEvents: [], time: 10 };
  const frame = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 0 }) };
  assert.equal(frame.modDrawCalls, 3); assert.equal(imageDraws(canvas, renderer, tail).length, 2);
  assert.equal(renderer.modGraphics.atlasPages.length, 0); assert.equal(renderer.modGraphics.atlasPixels, 0);
  renderer.dispose();
});

function coverFixture(options = {}) {
  const factory = fakeCanvases();
  const sprite = (left, top, right, bottom) => {
    const image = factory.create(20, 12); image.pixels = new Uint8ClampedArray(20 * 12 * 4);
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++)
      image.pixels.set([200, 80, 20, 255], (y * 20 + x) * 4);
    return image;
  };
  const frames = [sprite(8, 5, 16, 8), sprite(4, 4, 17, 9), sprite(9, 3, 15, 8)];
  // Faint source alpha is preserved when drawn, but does not expand the fit.
  frames[0].pixels.set([20, 10, 5, 8], 0);
  const mask = factory.create(20, 12); mask.pixel = [255, 255, 255, 255];
  const level = { image: frames[0], mask, tail: null,
    animation: { movement: frames.slice(0, 2).map(image => ({ image, mask })),
      chase: [{ image: frames[1], mask }], attack: [{ image: frames[2], mask }] } };
  const mod = prepared(factory, { options: { spriteFit: 'cover', orientation: 'full', ...options } });
  mod.levels = Array(10).fill(level);
  const graphics = new ModGraphics(mod, (w, h) => { const canvas = factory.create(w, h); return { canvas, ctx: canvas.getContext('2d') }; });
  return { factory, graphics, mod, frames, mask };
}

function approximately(actual, expected, message) {
  assert.equal(actual.length, expected.length, message);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-10, message));
}

test('cover shares an asymmetric all-state crop, preserves proportions and leaves warm draws allocation-free', () => {
  const { factory, graphics, frames, mod } = coverFixture();
  const appearance = settings(), target = factory.create(800, 600), ctx = target.getContext('2d');
  const saved = frames.map(image => image.pixels.slice());
  graphics.prepare(appearance);
  const fit = graphics.normalLevels[0].fit;
  assert.deepEqual(fit.bounds, [3 / 20, 2 / 12, 18 / 20, 10 / 12]);
  approximately([fit.left, fit.top, fit.width, fit.height], [-7, -4, 40 / 3, 8]);
  assert.equal(fit.minFrameShortSide, 3); assert.equal(fit.unionShortSide, 8);
  for (const shortSide of [3, 5, 5]) assert.ok(shortSide * fit.height / 12 >= 2,
    'even the flattest pose reaches the physical diameter with one shared scale');
  approximately([fit.width / fit.height], [20 / 12], 'the complete source image retains its pixel aspect ratio');
  assert.equal(graphics.sourcePixelBytes, 0, 'normal-only bounds scans retain geometry, not RGBA copies');
  assert.equal(factory.totals.reads, 3, 'shared levels and reused state frames are scanned once');
  const reads = factory.totals.reads, allocations = factory.all.length;
  for (const [state, time, expected] of [['wandering', 0, frames[0]], ['wandering', 0.125, frames[1]],
    ['chasing', 0, frames[1]], ['attacking', 0, frames[2]], ['fleeing', 0, frames[0]]]) {
    graphics.drawHeads(ctx, [cell(1, { level: 1, state, x: 100, y: 80, radius: 10, angle: 0 })], time, appearance, 800, 1);
    const draw = target.calls.images.at(-1); assert.equal(draw[0], expected);
    approximately(draw.slice(1), [-70, -40, (40 / 3) * 10, 80], 'all states use the same stable registered transform');
  }
  assert.equal(factory.totals.reads, reads); assert.equal(factory.all.length, allocations);
  graphics.prepare(appearance);
  assert.equal(factory.totals.reads, reads); assert.equal(graphics.bodyFit(mod.levels[0]), fit);
  frames.forEach((image, i) => assert.deepEqual(image.pixels, saved[i], 'fit never edits source colors or alpha'));
  graphics.dispose();
});

test('cover geometry is identical for mirrored and rotated normal/faction atlas sprites', () => {
  for (const orientation of ['left-right', 'full']) {
    const { factory, graphics } = coverFixture({ orientation, tailProfile: 'anatomical' });
    const appearance = settings({ factionMode: true, factionCount: 2 }), target = factory.create(800, 600), ctx = target.getContext('2d');
    graphics.prepare(appearance);
    const fit = graphics.normalLevels[0].fit;
    for (const variant of graphics.variants) assert.equal(variant[0].fit, fit);
    const reads = factory.totals.reads, allocations = factory.all.length;
    for (const factionMode of [false, true]) {
      const active = { ...appearance, factionMode };
      const subject = cell(1, { level: 1, factionId: 0, x: 100, y: 80, radius: 10,
        angle: orientation === 'left-right' ? Math.PI : Math.PI / 2 });
      const level = graphics.level(subject, active), image = level.image, atlas = graphics.atlasSprites.get(image);
      assert.ok(atlas, 'the test exercises the atlas path');
      graphics.drawHeads(ctx, [subject], 0, active, 800, 1);
      const destination = orientation === 'left-right' ? [630, 40, (40 / 3) * 10, 80] : [-70, -40, (40 / 3) * 10, 80];
      assert.deepEqual(target.calls.images.at(-1).slice(0, 5), [atlas.canvas, atlas.sx, atlas.sy, atlas.sw, atlas.sh]);
      approximately(target.calls.images.at(-1).slice(5), destination);
      const transform = target.calls.imageStates.at(-1).transform;
      if (orientation === 'left-right') assert.deepEqual(transform, [-1, 0, 0, 1, 800, 0]);
      else { assert.ok(Math.abs(transform[0]) < 1e-12); assert.deepEqual(transform.slice(1), [1, -1, Math.cos(Math.PI / 2), 100, 80]); }
    }
    assert.equal(factory.totals.reads, reads); assert.equal(factory.all.length, allocations);
    graphics.dispose();
  }
});

test('contain keeps the complete diameter box and transparent cover sprites have finite geometry', () => {
  const legacy = coverFixture({ spriteFit: 'contain', spriteAnchor: 'front' }), appearance = settings();
  legacy.graphics.prepare(appearance);
  assert.equal(legacy.factory.totals.reads, 0); assert.equal(legacy.graphics.normalLevels[0].fit, null);
  const target = legacy.factory.create(800, 600);
  legacy.graphics.drawHeads(target.getContext('2d'), [cell(1, { level: 1, radius: 10, angle: 0 })], 0, appearance, 800, 1);
  assert.deepEqual(target.calls.images.at(-1).slice(1), [-10, -10, 20, 20]);
  legacy.graphics.dispose();
  const empty = coverFixture(); empty.frames.forEach(image => image.pixels.fill(0)); empty.graphics.prepare(appearance);
  const fit = empty.graphics.normalLevels[0].fit;
  assert.ok([fit.left, fit.top, fit.width, fit.height].every(Number.isFinite));
  assert.deepEqual(fit.bounds, [0, 0, 1, 1]); empty.graphics.dispose();
});

test('cover overhang remains visible when the contact circle is outside the viewport', () => {
  const { factory, mod, frames, graphics } = coverFixture(); graphics.dispose();
  const canvas = factory.create(800, 600), renderer = new CanvasRenderer(canvas);
  renderer.resize({ width: 800, height: 600, dpr: 1 }); renderer.setMod(mod);
  const appearance = settings(), subject = cell(1, { level: 1, x: -12, y: 80, radius: 10, angle: 0 });
  const simulation = { cells: [subject], corpses: [], deathEvents: [], time: 0 };
  const result = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 0 }) };
  assert.equal(result.modDrawCalls, 1);
  const draw = canvas.calls.imageStates.find(entry => entry.args[0] === frames[0]);
  assert.ok(draw, 'the outer renderer must not cull a long sprite by its offscreen contact circle');
  assert.equal(draw.transform[4], -12);
  const fit = renderer.modGraphics.normalLevels[0].fit;
  assert.ok(subject.x + (fit.left + fit.bounds[2] * fit.width) * subject.radius > 0,
    'the visible sprite union actually extends into the viewport');
  const reads = factory.totals.reads, allocations = factory.all.length;
  renderer.render({ simulation, settings: appearance, profile, nowMs: 16 });
  assert.equal(factory.totals.reads, reads); assert.equal(factory.all.length, allocations);
  renderer.dispose();
});

test('front cover aligns opposing noses at physical contact in normal and faction atlas/mirror paths', () => {
  for (const orientation of ['left-right', 'full']) for (const atlas of [false, true]) {
    const { factory, graphics } = coverFixture({ orientation, spriteAnchor: 'front', tailProfile: atlas ? 'anatomical' : 'trail' });
    const appearance = settings({ factionMode: true, factionCount: 2 }), target = factory.create(800, 600), ctx = target.getContext('2d');
    graphics.prepare(appearance);
    const fit = graphics.normalLevels[0].fit;
    assert.deepEqual(fit.visibleBounds, [4 / 20, 3 / 12, 17 / 20, 9 / 12]);
    approximately([fit.left + fit.visibleBounds[2] * fit.width], [1], 'visible union nose is at the physical front radius');
    approximately([fit.top + (fit.bounds[1] + fit.bounds[3]) / 2 * fit.height], [0], 'vertical registration remains fixed');
    assert.equal(fit.minFrameShortSide, 3);
    const reads = factory.totals.reads, allocations = factory.all.length;
    for (const factionMode of [false, true]) {
      const active = { ...appearance, factionMode };
      const subjects = [cell(1, { level: 1, factionId: 0, state: 'chasing', x: 100, y: 80, radius: 10, angle: 0 }),
        cell(2, { level: 1, factionId: 0, state: 'chasing', x: 120, y: 80, radius: 10, angle: Math.PI })];
      graphics.drawHeads(ctx, subjects, 0, active, 800, 1);
      for (const draw of target.calls.imageStates.slice(-2)) {
        const [x, y, width, height] = draw.args.slice(-4), transform = draw.transform;
        const noseX = x + fit.visibleBounds[2] * width;
        const centerY = y + (fit.bounds[1] + fit.bounds[3]) / 2 * height;
        approximately([transform[0] * noseX + transform[2] * centerY + transform[4],
          transform[1] * noseX + transform[3] * centerY + transform[5]], [110, 80],
        'centers two radii apart have a shared nose contact, rather than overlapping heads');
        assert.equal(draw.args.length, atlas ? 9 : 5);
      }
    }
    assert.equal(factory.totals.reads, reads); assert.equal(factory.all.length, allocations);
    graphics.dispose();
  }
});
