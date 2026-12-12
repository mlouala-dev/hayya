import test from 'node:test';
import assert from 'node:assert/strict';
import { generateEnvironment } from '../web/environment.js';
import { Simulation } from '../web/sim.js';

const seeds = [7919, 23757, 39595, 63352, 102947, 126704];
const seeded = seed => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);

// Recompute geometry independently: cached area metadata is not evidence that
// the actual polygons respect a limit on the full viewport's surface.
function polygonArea(points) {
  let twiceArea = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    twiceArea += a.x * b.y - b.x * a.y;
  }
  return Math.abs(twiceArea) / 2;
}

function islandFraction(environment) {
  return environment.islands.reduce((sum, island) => sum + polygonArea(island.points), 0) / (environment.width * environment.height);
}

function checkBudget(environment, mobile, minimum) {
  const cap = mobile ? 0.1 : 0.2;
  const fraction = islandFraction(environment);
  assert.ok(Number.isFinite(fraction) && fraction >= 0);
  assert.ok(fraction <= cap + 1e-10, `actual islands occupy ${(100 * fraction).toFixed(6)}%, exceeding the ${cap * 100}% device limit`);
  const allObstacles = environment.obstacles.reduce((sum, obstacle) => sum + polygonArea(obstacle.points), 0);
  assert.ok(1 - allObstacles / (environment.width * environment.height) >= minimum / 100 - 1e-10,
    'independent minimum free-area constraint must still hold');
  return fraction;
}

test('summed island polygons never exceed 20% of the desktop viewport across seeds and free-area minima', () => {
  for (const seed of seeds) for (const minimum of [50, 65, 80, 100]) {
    const environment = generateEnvironment(1200, 800, minimum, seeded(seed));
    checkBudget(environment, false, minimum);
    if (minimum === 100) assert.equal(environment.islands.length, 0);
  }
});

test('summed island polygons never exceed 10% of the mobile viewport even with a 50% free-area setting', () => {
  for (const seed of seeds) for (const minimum of [50, 65, 80, 100]) {
    const environment = generateEnvironment(420, 840, minimum, seeded(seed), { mobile: true });
    checkBudget(environment, true, minimum);
    if (minimum === 100) assert.equal(environment.islands.length, 0);
  }
});

test('device identity selects the island cap independently of viewport width and free-area minimum', () => {
  let desktopHasLargerPracticalFootprint = false;
  for (const seed of seeds) {
    const desktop = generateEnvironment(1200, 800, 80, seeded(seed), { mobile: false });
    const fraction = checkBudget(desktop, false, 80);
    const sameViewportMobile = generateEnvironment(1200, 800, 80, seeded(seed), { mobile: true });
    const mobileFraction = checkBudget(sameViewportMobile, true, 80);
    desktopHasLargerPracticalFootprint ||= fraction > mobileFraction + 1e-6;
    const mobile = generateEnvironment(1200, 800, 50, seeded(seed), { mobile: true });
    checkBudget(mobile, true, 50);
  }
  assert.ok(desktopHasLargerPracticalFootprint, 'the explicit desktop profile must permit larger practical footprints than mobile at the same viewport, seed and free-area minimum');
});

test('resizing preserves proportional area, conservatively fits changed aspects and restores the capped scene', () => {
  for (const mobile of [false, true]) {
    const environment = generateEnvironment(1200, 800, 50, seeded(102947), { mobile });
    const originalFraction = checkBudget(environment, mobile, 50);
    assert.ok(originalFraction > 0, 'exercise actual islands');
    const originalPoints = environment.islands.map(island => island.points.map(point => ({ x: point.x / 1200, y: point.y / 800 })));
    environment.resize(600, 400);
    assert.ok(Math.abs(checkBudget(environment, mobile, 50) - originalFraction) < 1e-12);
    environment.resize(420, 900);
    assert.ok(checkBudget(environment, mobile, 50) <= originalFraction + 1e-12,
      'a changed aspect may shrink footprints to preserve physical short-side bounds');
    environment.resize(45, 30);
    assert.equal(environment.islands.length, 0);
    assert.equal(checkBudget(environment, mobile, 50), 0);
    environment.resize(1200, 800);
    assert.ok(Math.abs(checkBudget(environment, mobile, 50) - originalFraction) < 1e-12);
    assert.deepEqual(environment.islands.map(island => island.points.map(point => ({ x: point.x / 1200, y: point.y / 800 }))), originalPoints);
  }
});

test('simulation device class keeps the hard cap through active and inactive free-area edits and resizing', () => {
  for (const mobile of [false, true]) {
    const sim = new Simulation(mobile ? 1200 : 420, mobile ? 800 : 840, {
      initialCells: 2, minimumWalkableDesktop: 80, minimumWalkableMobile: 50,
      autoRestart: false,
    }, seeded(102947), { mobile });
    checkBudget(sim.environment, mobile, mobile ? 50 : 80);
    const activeKey = mobile ? 'minimumWalkableMobile' : 'minimumWalkableDesktop';
    const inactiveKey = mobile ? 'minimumWalkableDesktop' : 'minimumWalkableMobile';
    const original = sim.environment;
    sim.applySettings({ ...sim.settings, [inactiveKey]: 65 });
    assert.equal(sim.environment, original, 'changing the other device setting must not regenerate this scene');
    for (const minimum of [50, 65, 80, 100, 50]) {
      sim.applySettings({ ...sim.settings, [activeKey]: minimum });
      checkBudget(sim.environment, mobile, minimum);
    }
    sim.resize(mobile ? 420 : 1200, mobile ? 840 : 800);
    checkBudget(sim.environment, mobile, 50);
    assert.equal(sim.mobileEnvironment, mobile, 'resizing must not change the device class');
    assert.equal(sim.cells.length, 2, 'terrain edits retain existing life');
  }
});
