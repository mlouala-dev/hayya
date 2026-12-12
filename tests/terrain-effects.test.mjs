import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInteriorShadeRaster, TerrainInteriorShading, INTERIOR_SHADE_MAX_SIDE } from '../web/terrain-effects.js';

const rectangle = (x, y, width, height) => ({ points: [
  { x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height },
] });
const alpha = (raster, x, y) => raster.data[(y * raster.width + x) * 4 + 3];

test('walkable shading darkens the center progressively while viewport edges stay clear', () => {
  const raster = buildInteriorShadeRaster(101, 101, [], 0.2, 0.3);
  assert.equal(alpha(raster, 0, 50), 0);
  assert.equal(alpha(raster, 50, 0), 0);
  assert.equal(alpha(raster, 50, 50), 51);
  assert.ok(alpha(raster, 8, 50) < alpha(raster, 25, 50));
  assert.ok(alpha(raster, 25, 50) < alpha(raster, 50, 50));
  assert.equal(raster.terrainPixels, 0);
  assert.equal(raster.components, 1);
});

test('land interiors shade to thirty percent, clear at shores and never spill onto water when water shading is off', () => {
  const raster = buildInteriorShadeRaster(101, 101, [rectangle(20, 20, 61, 61)], 0, 0.3);
  assert.equal(alpha(raster, 50, 50), Math.round(255 * 0.3));
  assert.equal(alpha(raster, 20, 50), 0);
  assert.equal(alpha(raster, 19, 50), 0);
  assert.equal(alpha(raster, 10, 50), 0);
  assert.ok(alpha(raster, 21, 50) < alpha(raster, 35, 50));
  assert.equal(raster.terrainPixels, 61 * 61);
  assert.equal(raster.components, 2);
  for (let i = 0; i < raster.data.length; i += 4) {
    assert.deepEqual([...raster.data.slice(i, i + 3)], [0, 0, 0]);
    assert.ok(raster.data[i + 3] <= Math.round(255 * 0.3));
  }
});

test('each island reaches its chosen interior darkness regardless of size and overlapping polygons form a union', () => {
  const islands = [rectangle(8, 8, 17, 17), rectangle(50, 35, 41, 41), rectangle(55, 40, 10, 10)];
  const raster = buildInteriorShadeRaster(101, 101, islands, 0.2, 0.3);
  assert.equal(alpha(raster, 16, 16), 77);
  assert.equal(alpha(raster, 70, 55), 77);
  assert.equal(raster.terrainPixels, 17 * 17 + 41 * 41);
  assert.equal(raster.components, 3);
  assert.equal(alpha(raster, 0, 0), 0);
});

test('concave enclaves, reversed winding and edge-border polygons are classified without physics queries', () => {
  const points = [{ x: 20, y: 20 }, { x: 80, y: 20 }, { x: 80, y: 35 },
    { x: 35, y: 35 }, { x: 35, y: 80 }, { x: 20, y: 80 }];
  const obstacle = { points }, backwards = { points: [...points].reverse() };
  const raster = buildInteriorShadeRaster(101, 101, [obstacle, rectangle(-20, 0, 30, 101)], 0, 0.3);
  const reversed = buildInteriorShadeRaster(101, 101, [backwards, rectangle(-20, 0, 30, 101)], 0, 0.3);
  assert.deepEqual(raster.data, reversed.data);
  assert.ok(alpha(raster, 27, 55) > 0);
  assert.equal(alpha(raster, 55, 55), 0, 'concave bay remains water');
  assert.equal(alpha(raster, 0, 50), 0, 'screen edge remains clear, not a dark stroke');
  assert.ok(alpha(raster, 4, 50) > 0, 'the middle of an edge border is shaded');
  assert.equal(JSON.stringify(obstacle), JSON.stringify({ points }));
});

test('raster dimensions are bounded independently of DPR and invalid polygons cannot contaminate pixels', () => {
  const raster = buildInteriorShadeRaster(10000, 5000, [rectangle(0, 0, 10, 10),
    { points: [{ x: NaN, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }] }], 0.2, 0.3);
  assert.equal(raster.width, INTERIOR_SHADE_MAX_SIDE);
  assert.equal(raster.height, INTERIOR_SHADE_MAX_SIDE / 2);
  assert.ok(raster.data.byteLength <= INTERIOR_SHADE_MAX_SIDE ** 2 * 4);
  assert.ok(raster.data.every(Number.isFinite));
});

test('shading cache reuses its image and does zero warm pixel work, then releases on relevant invalidation', () => {
  let allocations = 0, imageWrites = 0, imageAllocations = 0;
  const cache = new TerrainInteriorShading((width, height) => {
    allocations++;
    return { canvas: { width, height }, ctx: {
      createImageData(w, h) { imageAllocations++; return { data: new Uint8ClampedArray(w * h * 4) }; },
      putImageData() { imageWrites++; },
      getImageData() { throw Error('Shading must not read Canvas pixels'); },
    } };
  });
  const environment = { version: 1, obstacles: [rectangle(20, 20, 61, 61)] };
  const before = JSON.stringify(environment);
  const first = cache.prepare(environment, 101, 101, 0.2, 0.3);
  assert.equal(cache.builds, 1);
  assert.equal(cache.bytes, 101 * 101 * 11);
  for (let i = 0; i < 100; i++) assert.equal(cache.prepare(environment, 101, 101, 0.2, 0.3), first);
  assert.deepEqual([allocations, imageWrites, imageAllocations], [1, 1, 1]);
  assert.equal(JSON.stringify(environment), before);
  const second = cache.prepare(environment, 101, 101, 0.1, 0.3);
  assert.equal(second, first, 'opacity edits reuse the surface');
  assert.equal(cache.geometryBuilds, 1, 'opacity edits reuse topology and normalized depth');
  assert.deepEqual([allocations, imageWrites, imageAllocations], [1, 2, 1]);
  environment.version++;
  const third = cache.prepare(environment, 101, 101, 0.1, 0.3);
  assert.notEqual(third, second); assert.equal(second.width, 0);
  const fourth = cache.prepare({ ...environment }, 101, 101, 0.1, 0.3);
  assert.notEqual(fourth, third);
  cache.prepare(environment, 201, 101, 0.1, 0.3);
  assert.equal(cache.builds, 5);
  assert.equal(cache.geometryBuilds, 4);
  cache.dispose(); assert.equal(cache.canvas, null); assert.equal(cache.bytes, 0);
});

test('zero strengths skip all raster and surface allocation, release prior pixels and allow reenabling', () => {
  let allocations = 0;
  const cache = new TerrainInteriorShading((width, height) => {
    allocations++;
    return { canvas: { width, height }, ctx: {
      createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4) }; }, putImageData() {},
    } };
  });
  assert.equal(cache.prepare(null, 101, 101, 0, 0), null);
  assert.equal(cache.prepare(null, 101, 101, 0, 0), null);
  assert.equal(allocations, 0);
  const image = cache.prepare(null, 101, 101, 0.2, 0);
  assert.ok(image); assert.equal(allocations, 1);
  assert.equal(cache.prepare(null, 101, 101, 0, 0), null);
  assert.equal(image.width, 0); assert.equal(cache.bytes, 0);
  assert.ok(cache.prepare(null, 101, 101, 0.2, 0));
  assert.equal(allocations, 2);
});

test('turning off the only populated region releases obsolete shading while retaining reusable geometry', () => {
  const cache = new TerrainInteriorShading((width, height) => ({ canvas: { width, height }, ctx: {
    createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4) }; }, putImageData() {},
  } }));
  const environment = { version: 1, obstacles: [rectangle(0, 0, 101, 101)] };
  const original = cache.prepare(environment, 101, 101, 0, 0.3);
  assert.ok(original);
  assert.equal(cache.prepare(environment, 101, 101, 0.2, 0), null);
  assert.equal(cache.canvas, null); assert.equal(original.width, 0);
  assert.equal(cache.prepare(environment, 101, 101, 0.2, 0), null);
  assert.equal(cache.geometryBuilds, 1);
  assert.ok(cache.prepare(environment, 101, 101, 0, 0.3));
  assert.equal(cache.geometryBuilds, 1);
});
