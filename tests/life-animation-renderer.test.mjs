import test from 'node:test';
import assert from 'node:assert/strict';
import { CanvasRenderer, LIFE_ANIMATION_FRAMES, BIRTH_ANIMATION_POSES, DEATH_FRAGMENT_PATTERNS, deathBurstVariant, birthAnimationFrame, deathAnimationFrame } from '../web/renderer.js';
import { DEFAULT_SETTINGS } from '../web/settings.js';

function canvasFixture(shared = { creates: 0 }) {
  const calls = { images: [], transforms: [], arcs: [], blur: 0, filters: 0 };
  const context = new Proxy({}, {
    get(target, key) {
      if (key === 'drawImage') return (...args) => calls.images.push(args);
      if (key === 'setTransform') return (...args) => calls.transforms.push(args);
      if (key === 'arc') return (...args) => calls.arcs.push(args);
      if (key === 'createRadialGradient') return () => ({ addColorStop() {} });
      return target[key] ?? (() => {});
    },
    set(target, key, value) {
      if (key === 'shadowBlur') calls.blur++;
      if (key === 'filter' && value !== 'none') calls.filters++;
      target[key] = value; return true;
    },
  });
  const canvas = { width: 300, height: 150, getContext: () => context, calls, shared };
  canvas.ownerDocument = { createElement() { shared.creates++; return canvasFixture(shared); } };
  return canvas;
}
const settings = { ...DEFAULT_SETTINGS, showLifeAnimations: true, birthAnimationDuration: 1, deathAnimationDuration: 0.8,
  vignette: 0, gridOpacity: 0, showCellBlobs: false,
  walkableInnerShadow: 0, terrainInnerShadow: 0, sceneGradient: 0 };
const profile = { name: 'high', tailPoints: 24, opacityBands: 8, mindmapHz: 15 };
const cell = (id = 1, overrides = {}) => ({ id, x: 400, y: 300, radius: 7, angle: 0,
  level: 1, bornAt: 0, alive: true, memory: [], tail: [], ...overrides });
const death = (id = 1, overrides = {}) => ({ id, x: 400, y: 300, radius: 7,
  angle: 0, level: 1, diedAt: 0, ...overrides });
const world = (cells = [], deathEvents = [], corpses = []) => ({ cells, deathEvents, corpses, time: 0.25 });
function rendererFixture(width = 800, height = 600, dpr = 1) {
  const canvas = canvasFixture(), renderer = new CanvasRenderer(canvas);
  renderer.resize({ width, height, dpr });
  return { canvas, renderer };
}

test('six fixed birth poses grow monotonically and their initial shake settles to zero in scene time', () => {
  assert.equal(LIFE_ANIMATION_FRAMES, 6); assert.equal(BIRTH_ANIMATION_POSES.length, 6);
  const newborn = cell();
  let scale = 0, shake = Infinity;
  for (let frame = 0; frame < 6; frame++) {
    const pose = BIRTH_ANIMATION_POSES[frame];
    assert.ok(pose.scale > scale);
    assert.ok(Math.hypot(pose.x, pose.y) <= shake);
    assert.equal(birthAnimationFrame(newborn, (frame + 0.1) / 6, settings), frame);
    scale = pose.scale; shake = Math.hypot(pose.x, pose.y);
  }
  assert.deepEqual(BIRTH_ANIMATION_POSES[5], { scale: 1, x: 0, y: 0 });
  assert.equal(birthAnimationFrame(newborn, 1, settings), -1);
  assert.equal(birthAnimationFrame(newborn, -1, settings), -1);
  assert.equal(birthAnimationFrame({ radius: 7 }, 0, settings), -1);
  assert.equal(birthAnimationFrame(newborn, 0.1, { ...settings, showLifeAnimations: false }), -1);
  assert.equal(deathAnimationFrame(death(), 0.8, settings), -1);
});

test('growing heads suppress full-sized tails and membranes, scale their highlight and finish as ordinary heads', () => {
  const { canvas, renderer } = rendererFixture();
  const cells = [cell(), cell(2, { x: 415 })];
  for (const value of cells) value.tail = Array.from({ length: 60 }, (_, i) => ({ x: value.x - i, y: value.y }));
  const simulation = world(cells), before = JSON.stringify(simulation);
  const appearance = { ...settings, showCellBlobs: true };
  simulation.time = 0;
  const first = renderer.render({ simulation, settings: appearance, profile, nowMs: 0 });
  assert.equal(first.birthAnimations, 2); assert.equal(first.tailCacheEntries, 0); assert.equal(first.blobPairs, 0);
  assert.ok(canvas.calls.arcs.slice(-2).every(args => args[2] < 7 * 0.42));
  assert.equal(renderer.lifeAtlases.size, 1, 'same-looking newborns share their six-frame image');
  simulation.time = 0.9;
  renderer.render({ simulation, settings: appearance, profile, nowMs: 16 });
  assert.equal(renderer.metrics.birthAnimations, 0); assert.equal(renderer.metrics.tailCacheEntries, 2);
  assert.equal(renderer.metrics.blobPairs, 1);
  const sprite = renderer.cellSprites.get(cells[0]).sprite;
  const finalFrame = canvas.calls.images.filter(args => args[0] === sprite.canvas).at(-1);
  simulation.time = 2;
  renderer.render({ simulation, settings: appearance, profile, nowMs: 32 });
  assert.deepEqual(canvas.calls.images.filter(args => args[0] === sprite.canvas).at(-1), finalFrame);
  simulation.time = 0.25;
  assert.equal(JSON.stringify(simulation), before, 'rendering must not alter cells or their full physical radii');
  renderer.dispose();
});

test('birth and death reuse their baked frames while scene time is paused regardless of wall time', () => {
  const { canvas, renderer } = rendererFixture();
  const simulation = world([cell()], [death(2, { x: 200 })]), source = JSON.stringify(simulation);
  renderer.render({ simulation, settings, profile, nowMs: 0 });
  const creates = canvas.shared.creates;
  const atlases = [...renderer.lifeAtlases.values()];
  const sources = canvas.calls.images.filter(args => atlases.some(atlas => atlas.canvas === args[0]));
  for (let frame = 1; frame <= 5; frame++) {
    const start = canvas.calls.images.length;
    const metrics = renderer.render({ simulation, settings, profile, nowMs: frame * 10000 });
    assert.equal(metrics.lifeAtlasBuilds, 0); assert.equal(metrics.birthAnimations, 1); assert.equal(metrics.deathAnimations, 1);
    assert.deepEqual(canvas.calls.images.slice(start).filter(args => atlases.some(atlas => atlas.canvas === args[0])), sources);
    assert.equal(canvas.shared.creates, creates); assert.equal(JSON.stringify(simulation), source);
  }
  renderer.dispose();
});

test('directional death fragments use one image per event and rotate with the captured heading', () => {
  const { canvas, renderer } = rendererFixture();
  const events = [death(1, { x: 100, y: 100 }), death(5, { x: 300, y: 100, angle: Math.PI / 2 }),
    death(9, { x: 500, y: 100, angle: -Math.PI / 2 })];
  const simulation = world([], events), source = JSON.stringify(events);
  simulation.time = 0.4;
  const result = renderer.render({ simulation, settings, profile, nowMs: 0 });
  assert.equal(result.deathAnimations, 3); assert.equal(result.lifeAtlasBuilds, 1);
  assert.equal(result.mainDrawCalls, 4); assert.equal(canvas.calls.arcs.length, 0, 'fragment geometry is baked offscreen');
  const images = canvas.calls.images.filter(args => [...renderer.lifeAtlases.values()].some(atlas => atlas.canvas === args[0]));
  assert.equal(images.length, 3); assert.ok(images.every(args => args.length === 9));
  const transforms = canvas.calls.transforms.filter(values => values[5] === 100 && [100, 300, 500].includes(values[4]));
  assert.equal(transforms.length, 3);
  assert.ok(Math.abs(transforms[1][1] - 1) < 1e-12 && Math.abs(transforms[2][1] + 1) < 1e-12);
  assert.deepEqual(canvas.calls.transforms.at(-1), [1, 0, 0, 1, 0, 0]);
  assert.equal(JSON.stringify(events), source); assert.equal(canvas.calls.blur, 0); assert.equal(canvas.calls.filters, 0);
  renderer.dispose();
});

test('small-cell death fragments remain readable and enlarged bursts fit every baked frame', () => {
  for (const radius of [2, 7, 31]) for (const glowRadius of [0, 40]) for (const id of [1, 2, 3, 4]) {
    const { renderer } = rendererFixture(800, 600, 2);
    const appearance = { ...settings, glowRadius }, simulation = world([], [death(id, { radius })]);
    simulation.time = 0.4;
    renderer.render({ simulation, settings: appearance, profile, nowMs: 0 });
    const atlas = [...renderer.lifeAtlases.values()].find(value => value.kind === 'death');
    const draws = atlas.canvas.calls.images;
    assert.equal(draws.length, 25, 'one intact frame and four frames of six fragments');
    assert.ok(atlas.frameSide <= 80);
    for (let frame = 1; frame <= 4; frame++) {
      const fragments = draws.slice(1 + (frame - 1) * 6, 1 + frame * 6);
      const centers = [], coreRadii = [];
      for (const draw of fragments) {
        const source = [...renderer.sprites.values()].find(sprite => sprite.canvas === draw[0]);
        const scale = draw[3] / source.size;
        coreRadii.push(source.radius * scale);
        centers.push(draw[1] + source.extent * scale);
        assert.ok(draw[1] >= frame * atlas.logicalSide - 1e-8 && draw[1] + draw[3] <= (frame + 1) * atlas.logicalSide + 1e-8,
          'a fragment and its glow must stay inside their atlas column');
        assert.ok(draw[2] >= -1e-8 && draw[2] + draw[4] <= atlas.logicalSide + 1e-8,
          'a fragment and its glow must stay inside the atlas height');
      }
      if (frame === 3 && radius === 7) {
        assert.ok(Math.max(...coreRadii) >= 3 && Math.max(...coreRadii) <= 4, 'a level-1 burst should sit between the tiny and oversized versions');
        assert.ok(Math.max(...coreRadii) / Math.min(...coreRadii) > 2, 'fragments must have clearly different sizes');
        assert.ok(Math.max(...centers) - Math.min(...centers) >= 25, 'the burst must remain wider than a nearby cell head');
      }
    }
    assert.equal(simulation.deathEvents[0].radius, radius, 'visual emphasis must not alter the captured collision radius');
    renderer.dispose();
  }
});

test('seeded death shapes vary sizes and spacing while reusing four cached patterns', () => {
  assert.equal(DEATH_FRAGMENT_PATTERNS.length, 4);
  assert.equal(new Set(DEATH_FRAGMENT_PATTERNS.map(pattern => JSON.stringify(pattern))).size, 4);
  for (const pattern of DEATH_FRAGMENT_PATTERNS) {
    assert.equal(pattern.length, 6);
    const sizes = pattern.map(fragment => fragment.size);
    assert.ok(Math.max(...sizes) / Math.min(...sizes) > 2);
    assert.equal(new Set(sizes).size, 6);
  }
  const { canvas, renderer } = rendererFixture();
  const events = [1, 2, 3, 4].map(id => death(id));
  assert.equal(new Set(events.map(deathBurstVariant)).size, 4);
  const simulation = world([], events), source = JSON.stringify(events);
  renderer.render({ simulation, settings, profile, nowMs: 0 });
  assert.equal(renderer.metrics.lifeAtlasBuilds, 4);
  const creates = canvas.shared.creates;
  renderer.render({ simulation, settings, profile, nowMs: 10000 });
  assert.equal(renderer.metrics.lifeAtlasBuilds, 0); assert.equal(canvas.shared.creates, creates);
  assert.equal(JSON.stringify(events), source);
  renderer.dispose();
});

test('a recycled death record selects its new pattern without pinning the previous atlas', () => {
  const { renderer } = rendererFixture();
  const event = death(1), simulation = world([], [event]);
  renderer.render({ simulation, settings, profile, nowMs: 0 });
  const old = renderer.deathAnimationSprites.get(event).atlas;
  event.id = 2;
  renderer.prepareLifeAnimations(simulation, settings, profile);
  assert.notEqual(old.used, renderer.lifeSerial, 'a changed pattern must not protect the stale atlas');
  renderer.render({ simulation, settings, profile, nowMs: 1 });
  const current = renderer.deathAnimationSprites.get(event).atlas;
  assert.notEqual(current, old); assert.equal(current.variant, deathBurstVariant(event));
  renderer.render({ simulation, settings, profile, nowMs: 2 });
  assert.equal(renderer.metrics.lifeAtlasBuilds, 0);
  renderer.dispose();
});

test('quality caps the newest visible death events, and disabled, future or expired effects draw none', () => {
  const { renderer } = rendererFixture();
  const simulation = world([], Array.from({ length: 64 }, (_, i) => death(i + 1)));
  const source = JSON.stringify(simulation);
  for (const [name, expected] of [['high', 48], ['medium', 32], ['low', 20]]) {
    assert.equal(renderer.render({ simulation, settings, profile: { ...profile, name }, nowMs: 0 }).deathAnimations, expected);
  }
  assert.equal(JSON.stringify(simulation), source);
  assert.equal(renderer.render({ simulation, settings: { ...settings, showLifeAnimations: false }, profile, nowMs: 1 }).deathAnimations, 0);
  simulation.time = -1;
  assert.equal(renderer.render({ simulation, settings, profile, nowMs: 2 }).deathAnimations, 0);
  simulation.time = 0.8;
  assert.equal(renderer.render({ simulation, settings, profile, nowMs: 3 }).deathAnimations, 0);
  simulation.deathEvents = [];
  assert.equal(renderer.render({ simulation, settings, profile, nowMs: 4 }).deathAnimations, 0);
  renderer.dispose();
});

test('animation mode leaves a small fading corpse residue instead of restoring the whole dead head', () => {
  const { canvas, renderer } = rendererFixture();
  const simulation = world([], [], [death(1, { radius: 20 })]);
  simulation.time = 1;
  renderer.render({ simulation, settings, profile, nowMs: 0 });
  assert.equal(canvas.calls.arcs.at(-1)[2], 4.4);
  simulation.time = 2;
  renderer.render({ simulation, settings, profile, nowMs: 1 });
  assert.equal(canvas.calls.arcs.at(-1)[2], 4.4);
  renderer.render({ simulation, settings: { ...settings, showLifeAnimations: false }, profile, nowMs: 2 });
  assert.equal(canvas.calls.arcs.at(-1)[2], 20);
  renderer.dispose();
});

test('palette, glow and density changes invalidate only the needed life appearances within a bounded cache', () => {
  const { renderer } = rendererFixture();
  const simulation = world([cell()], [death(2, { x: 200 })]);
  renderer.render({ simulation, settings, profile, nowMs: 0 });
  const original = [...renderer.lifeAtlases.values()];
  renderer.render({ simulation, settings: { ...settings, glowIntensity: 0.25 }, profile, nowMs: 1 });
  assert.equal(renderer.metrics.lifeAtlasBuilds, 2);
  assert.ok(renderer.lifeAtlasPixels <= renderer.maximumLifeAtlasPixels);
  renderer.resize({ width: 800, height: 600, dpr: 2 });
  assert.ok(original.every(atlas => atlas.canvas.width === 0));
  renderer.render({ simulation, settings, profile, nowMs: 2 });
  assert.equal(renderer.metrics.lifeAtlasBuilds, 2);
  assert.ok(renderer.metrics.lifeAtlasBytes <= 8 * 1024 * 1024);
  renderer.dispose();
  assert.equal(renderer.lifeAtlases.size, 0); assert.equal(renderer.lifeAtlasPixels, 0);
});

test('80 faction-level births and 48 different death appearances settle without atlas or canvas thrashing', () => {
  const { canvas, renderer } = rendererFixture(1920, 1080, 2);
  const make = index => ({ level: index % 10 + 1, factionId: Math.floor(index / 10), radius: 7 * 1.18 ** (index % 10),
    x: 100 + index % 10 * 160, y: 100 + Math.floor(index / 10) * 110 });
  const simulation = world(Array.from({ length: 80 }, (_, i) => cell(i + 1, make(i))),
    Array.from({ length: 48 }, (_, i) => death(i + 1000, make(i))));
  const appearance = { ...settings, factionMode: true }, source = JSON.stringify(simulation);
  const first = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 0 }) };
  assert.equal(first.birthAnimations, 80); assert.equal(first.deathAnimations, 48);
  assert.ok(first.lifeAnimationFallbacks > 0);
  const creates = canvas.shared.creates;
  for (let frame = 1; frame <= 5; frame++) {
    const result = renderer.render({ simulation, settings: appearance, profile, nowMs: frame * 16 });
    assert.equal(result.lifeAtlasBuilds, 0, 'active styles must remain cached or use the fixed birth fallback');
    assert.equal(canvas.shared.creates, creates, 'no new atlas/head surfaces after warmup');
    assert.equal(result.birthAnimations, 80); assert.equal(result.deathAnimations, 48);
    assert.ok(result.lifeAtlasBytes <= 8 * 1024 * 1024);
    assert.ok(result.lifeAtlasEntries <= renderer.maximumLifeAtlasEntries);
    assert.ok(result.mainDrawCalls <= 131, 'one image per birth/death plus background/highlights');
    assert.equal(JSON.stringify(simulation), source);
  }
  assert.equal(canvas.calls.blur, 0); assert.equal(canvas.calls.filters, 0);
  renderer.dispose();
});
