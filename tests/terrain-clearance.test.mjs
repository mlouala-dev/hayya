import test from 'node:test';
import assert from 'node:assert/strict';
import { generateEnvironment } from '../web/environment.js';

const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;
const rectangle = (left, top, right, bottom) => [
  { x: left, y: top }, { x: right, y: top },
  { x: right, y: bottom }, { x: left, y: bottom },
];
const shapes = [
  [{ x: 0.3, y: 0.2 }, { x: 0.55, y: 0.2 }, { x: 0.55, y: 0.3 },
    { x: 0.4, y: 0.3 }, { x: 0.4, y: 0.7 }, { x: 0.55, y: 0.7 },
    { x: 0.55, y: 0.8 }, { x: 0.3, y: 0.8 }],
  rectangle(0.75, 0.12, 0.752, 0.88),
];
function environment(polygons = shapes, width = 1000, height = 600) {
  return new Environment(width, height, polygons.map(points => ({ kind: 'border', points })), 50);
}
function random(seed = 8543) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}
function exactReference(polygons = shapes, width = 1000, height = 600) {
  const result = environment(polygons, width, height);
  result.clearanceLowerBound = () => -Infinity;
  return result;
}
function spy(environment) {
  const calls = { exact: 0, sweep: 0, polygon: 0 };
  for (const [method, label] of [['_isDiscFreeExact', 'exact'], ['_sweep', 'sweep'], ['_polygonSample', 'polygon']]) {
    const original = environment[method];
    environment[method] = function (...args) { calls[label]++; return original.apply(this, args); };
  }
  return calls;
}
function compare(optimized, reference, cell, x, y) {
  const actual = { ...cell }, expected = { ...cell };
  const changed = optimized.constrain(actual, x, y), referenceChanged = reference.constrain(expected, x, y);
  assert.deepEqual(actual, expected);
  assert.equal(changed, referenceChanged);
  return actual;
}

test('cached clearance is a conservative lower bound through concave and thin terrain', () => {
  const terrain = environment(), draw = random();
  const sample = { distance: 0, clearance: 0, nx: 0, ny: 0 };
  for (let i = 0; i < 1200; i++) {
    const x = draw() * terrain.width, y = draw() * terrain.height;
    const exact = terrain._exactSample(x, y, sample).distance;
    assert.ok(terrain.clearanceLowerBound(x, y) <= exact + 1e-9, `unsafe bound at ${x}, ${y}`);
  }
  assert.equal(terrain.clearanceLowerBound(-1, 100), -Infinity);
  assert.equal(terrain.clearanceLowerBound(100, NaN), -Infinity);
});

test('far free discs and short clear routes skip exact checks without changing wall reflections', () => {
  const polygons = [rectangle(0.44, 0.3, 0.56, 0.7)];
  const terrain = environment(polygons), reference = exactReference(polygons), calls = spy(terrain);
  compare(terrain, reference, { x: 153, y: 104, radius: 7, angle: 0.1 }, 150, 100);
  compare(terrain, reference, { x: 160, y: 110, radius: 7, angle: 0.7 });
  const reflected = compare(terrain, reference, { x: -20, y: 100, radius: 7, angle: Math.PI }, 150, 100);
  assert.equal(reflected.x, 7);
  assert.deepEqual(calls, { exact: 0, sweep: 0, polygon: 0 });
});

test('a long motion through a thin island still sweeps and stops at its first shore', () => {
  const polygons = [rectangle(0.499, 0.1, 0.501, 0.9)];
  const terrain = environment(polygons), reference = exactReference(polygons), calls = spy(terrain);
  const actual = compare(terrain, reference, { x: 800, y: 300, radius: 5, angle: 0 }, 200, 300);
  assert.ok(calls.exact > 0 && calls.sweep > 0);
  assert.ok(actual.x < 499);
  assert.ok(terrain.isDiscFree(actual.x, actual.y, 5));
});

test('optimized constraint matches exact geometry for varied radii, corners, bays and motion lengths', () => {
  const terrain = environment(), reference = exactReference(), draw = random(20261025);
  const radii = [0, 1, 7, 30, 350];
  for (let i = 0; i < 800; i++) {
    const radius = radii[i % radii.length];
    const previousX = -40 + draw() * 1080, previousY = -40 + draw() * 680;
    const short = i % 3;
    const cell = { x: short ? previousX + (draw() - 0.5) * 12 : -40 + draw() * 1080,
      y: short ? previousY + (draw() - 0.5) * 12 : -40 + draw() * 680,
      radius, angle: (draw() - 0.5) * Math.PI * 4 };
    compare(terrain, reference, cell, i % 7 ? previousX : undefined, i % 7 ? previousY : undefined);
  }
  compare(terrain, reference, { x: -10, y: -12, radius: 7, angle: -Math.PI * 0.75 }, 20, 20);
  compare(terrain, reference, { x: 1003, y: 610, radius: 7, angle: Math.PI * 0.25 }, 980, 580);
});

test('blocked previous discs retain the exact fallback even when their endpoint is far away', () => {
  const terrain = environment(), reference = exactReference(), calls = spy(terrain);
  compare(terrain, reference, { x: 100, y: 100, radius: 7, angle: 0.2 }, 350, 300);
  assert.ok(calls.exact >= 2);
  assert.equal(calls.sweep, 0, 'an invalid start must keep the existing endpoint-only fallback');
});

test('Float32 rounding and nonfinite samples cannot certify an unsafe clearance', () => {
  const width = 1e8, edge = 33554431.5;
  const terrain = environment([rectangle(edge / width, 0, 0.9, 1)], width, width);
  const x = 0, y = width / 2, index = 128 * terrain._columns;
  const exact = terrain._exactSample(x, y, terrain._exact).distance;
  assert.ok(terrain._fieldDistance[index] > exact, 'the fixture must round its Float32 distance upward');
  // At this exact grid node the interpolation error is zero. Isolate the
  // quantization guard instead of letting the normal diagonal guard mask it.
  terrain._fieldError = 0;
  assert.ok(terrain.clearanceLowerBound(x, y) <= exact);
  terrain._fieldDistance[index] = Infinity;
  assert.equal(terrain.clearanceLowerBound(x, y), -Infinity);
});

test('resize rebuilds the bound and tiny empty scenes retain the original containment', () => {
  const terrain = environment(), reference = exactReference(), draw = random(13);
  for (const [width, height] of [[600, 1000], [1400, 400], [80, 60], [1000, 600]]) {
    terrain.resize(width, height); reference.resize(width, height);
    for (let i = 0; i < 60; i++) {
      const x = draw() * width, y = draw() * height;
      compare(terrain, reference, { x: x + (draw() - 0.5) * 40, y: y + (draw() - 0.5) * 40, radius: 7, angle: draw() * Math.PI * 2 }, x, y);
    }
  }
});

test('clearance shortcuts do not mutate the shared steering sample or its normal', () => {
  const terrain = environment();
  const sample = terrain.sample(150, 100), before = { ...sample };
  terrain.clearanceLowerBound(160, 110);
  terrain.constrain({ x: 151, y: 101, radius: 7, angle: 0.6 }, 150, 100);
  assert.deepEqual(sample, before);
});
