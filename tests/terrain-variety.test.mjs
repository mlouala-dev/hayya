import test from 'node:test';
import assert from 'node:assert/strict';
import { generateEnvironment } from '../web/environment.js';
import { measureTerrain, seeded } from '../scripts/preview-terrain.mjs';

// A fixed population of maps checks distribution, rather than demanding that
// every naturally small satellite have the same complicated silhouette.
const seeds = Array.from({ length: 18 }, (_, i) => (i + 1) * 7919);
let sampleCache;
function samples() {
  return sampleCache ??= seeds.map(seed => ({
    seed,
    ...measureTerrain(generateEnvironment(1200, 800, 65, seeded(seed))),
  }));
}

test('procedural maps vary island count and can reach the five-island maximum', () => {
  const counts = new Set();
  for (const sample of samples()) {
    assert.ok(sample.count >= 1 && sample.count <= 5, `seed ${sample.seed}: ${sample.count} islands`);
    assert.ok(sample.freePercent >= 65 - 1e-8);
    counts.add(sample.count);
  }
  assert.ok(counts.has(5), 'five-island scenes must be reachable');
  assert.ok(counts.size >= 3, 'scene generation must vary the count across fixed seeds');
});

test('most multi-island scenes mix clearly different landmass sizes', () => {
  const multiple = samples().filter(sample => sample.count > 1);
  assert.ok(multiple.length >= 8, 'exercise a meaningful set of multi-island scenes');
  const varied = multiple.filter(sample => sample.areaRatio >= 3);
  assert.ok(varied.length / multiple.length >= 0.6,
    `only ${varied.length}/${multiple.length} multi-island maps have a 3× area spread`);
  assert.ok(multiple.some(sample => sample.areaRatio >= 8), 'include occasional large landmasses beside much smaller islands');
});

test('primary coastlines are predominantly detailed concave contours rather than repeated ellipses', () => {
  const primary = samples().map(sample => ({ seed: sample.seed, ...sample.islands[0] }));
  const complex = primary.filter(island => island.convexity < 0.9 && island.concaveVertices >= 6 && island.vertices >= 28);
  assert.ok(complex.length / primary.length >= 2 / 3,
    `only ${complex.length}/${primary.length} primary islands have detailed, visibly concave coasts`);
  assert.ok(primary.some(island => island.convexity < 0.75), 'some primary islands need deep bays or branching land');
  const circularities = primary.map(island => island.circularity);
  assert.ok(Math.max(...circularities) - Math.min(...circularities) >= 0.12,
    'primary contours need substantial silhouette variation across scenes');
});

test('primary coastlines usually close naturally without long rectangular field-crop edges', () => {
  const cropped = samples().filter(sample => sample.islands[0].longestAxisSpan > 0.35);
  assert.ok(cropped.length <= 2,
    `${cropped.length}/${samples().length} primary islands have an exactly axis-aligned edge spanning over 35% of their extent`);
});
