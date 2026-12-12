import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';
import { normalizeSettings } from '../web/settings.js';

const random = seed => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
function settings(edits = {}) {
  return { factionMode: true, factionCount: 3, initialCells: 3, maxCells: 100,
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100, birthChance: 0,
    accelerationEnabled: false, autoRestart: false, restartDelay: 60, ...edits };
}
function populations(sim, expected) {
  assert.equal(sim.cells.length, expected.reduce((sum, count) => sum + count, 0));
  assert.deepEqual([...sim.getFactionPopulations()], expected);
  assert.ok(sim.cells.every(cell => cell.generation === 0 && cell.level === sim.settings.startLevel && sim.isMature(cell)));
  assert.equal(sim.stats.births, 0);
}
function safe(sim) {
  for (let i = 0; i < sim.cells.length; i++) {
    const cell = sim.cells[i];
    assert.ok([cell.x, cell.y, cell.radius].every(Number.isFinite));
    assert.ok(sim.isPositionWalkable(cell), `founder ${cell.id} must fit outside terrain`);
    for (let j = i + 1; j < sim.cells.length; j++) {
      const other = sim.cells[j];
      assert.ok(Math.hypot(cell.x - other.x, cell.y - other.y) >= cell.radius + other.radius - 1e-5,
        `founders ${cell.id}/${other.id} must not overlap`);
    }
  }
}

test('Starting cells selects each faction population including one-cell factions', () => {
  for (const factionCount of [2, 3, 8]) for (const initialCells of [1, 2, 3, 7]) {
    const sim = new Simulation(1600, 1000, settings({ factionCount, initialCells }), random(915 + factionCount * 100 + initialCells));
    populations(sim, Array(factionCount).fill(initialCells));
    safe(sim);
  }
});

test('the default faction scene retains two mutually visible founders with a clear approach', () => {
  const sim = new Simulation(1600, 1000, { factionMode: true, factionCount: 4 }, random(529));
  populations(sim, [2, 2, 2, 2]); safe(sim);
  for (let factionId = 0; factionId < 4; factionId++) {
    const [a, b] = sim.cells.filter(cell => cell.factionId === factionId);
    assert.ok(Math.hypot(a.x - b.x, a.y - b.y) <= Math.min(a.vision, b.vision));
    assert.ok(sim.environment.isCorridorFree(a.x, a.y, b.x, b.y, Math.max(a.radius, b.radius)));
  }
});

test('configured faction populations remain separated in generated desktop and mobile terrain', () => {
  for (const mobile of [false, true]) for (const initialCells of [1, 3, 5]) {
    const sim = new Simulation(mobile ? 412 : 1600, mobile ? 892 : 1000,
      settings({ initialCells, minimumWalkableDesktop: 65, minimumWalkableMobile: 80, startLevel: 3 }), random(624 + initialCells), { mobile });
    populations(sim, Array(3).fill(initialCells)); safe(sim);
    assert.ok(sim.environment.obstacles.length > 0);
  }
});

test('large faction starts raise the configured cap fairly without exceeding 400 cells', () => {
  const sim = new Simulation(3000, 2000, settings({ factionCount: 8, initialCells: 80, maxCells: 2 }), random(419));
  assert.equal(sim.settings.initialCells, 50); assert.equal(sim.settings.maxCells, 400);
  populations(sim, Array(8).fill(50)); safe(sim);
  assert.equal(sim.radiusScale, 1, 'a large open viewport should retain natural founder radii');
});

test('editing Starting cells in faction mode resets once and repeated/color-only edits do not reset', () => {
  const sim = new Simulation(1600, 1000, settings({ initialCells: 2 }), random(728));
  let resets = 0; const reset = sim.reset.bind(sim);
  sim.reset = () => { resets++; return reset(); };
  sim.time = 4;
  const previousEnvironment = sim.environment;
  sim.applySettings({ ...sim.settings, initialCells: 5 });
  assert.equal(resets, 1); assert.equal(sim.time, 0); assert.notEqual(sim.environment, previousEnvironment);
  populations(sim, [5, 5, 5]); safe(sim);
  sim.applySettings({ ...sim.settings, initialCells: 5 });
  sim.applySettings({ ...sim.settings, factionColors: ['#123456', ...sim.settings.factionColors.slice(1)] });
  assert.equal(resets, 1);
  sim.applySettings({ ...sim.settings, initialCells: 3, factionCount: 4 });
  assert.equal(resets, 2); populations(sim, [3, 3, 3, 3]);
});

test('manual and automatic faction renewal both use the configured starting population', () => {
  const sim = new Simulation(1600, 1000, settings({ initialCells: 4, restartDelay: 1 }), random(837));
  const oldEnvironment = sim.environment;
  sim.reset(); populations(sim, [4, 4, 4]); assert.notEqual(sim.environment, oldEnvironment);
  const manualEnvironment = sim.environment;
  sim.cells = sim.cells.filter(cell => cell.factionId === 0);
  sim.lonelySince = sim.time - sim.settings.restartDelay;
  sim.step(1 / 60);
  assert.equal(sim.time, 0); assert.notEqual(sim.environment, manualEnvironment);
  populations(sim, [4, 4, 4]); safe(sim);
});

test('normal mode retains its total starting population and defers count changes until reset', () => {
  const sim = new Simulation(1600, 1000, settings({ factionMode: false, initialCells: 4 }), random(94));
  assert.equal(sim.cells.length, 4);
  const oldCells = [...sim.cells], environment = sim.environment;
  sim.applySettings({ ...sim.settings, initialCells: 7 });
  assert.deepEqual(sim.cells, oldCells); assert.equal(sim.environment, environment);
  sim.reset(); assert.equal(sim.cells.length, 7); assert.ok(sim.cells.every(cell => cell.factionId === null));
  sim.applySettings({ ...sim.settings, factionMode: true }); populations(sim, [7, 7, 7]);
  sim.applySettings({ ...sim.settings, factionMode: false }); assert.equal(sim.cells.length, 7);
});

test('saved faction counts round-trip and N still adds just one cell per faction', () => {
  const saved = normalizeSettings(JSON.parse(JSON.stringify(settings({ factionCount: 4, initialCells: 3, maxCells: 30 }))));
  const sim = new Simulation(1600, 1000, saved, random(104));
  populations(sim, [3, 3, 3, 3]);
  assert.deepEqual(sim.addCellsForFactions().map(cell => cell.factionId), [0, 1, 2, 3]);
  assert.deepEqual([...sim.getFactionPopulations()], [4, 4, 4, 4]); safe(sim);
  const capped = new Simulation(1600, 1000, settings({ factionCount: 4, initialCells: 3, maxCells: 12 }), random(105));
  assert.deepEqual(capped.addCellsForFactions(), []); populations(capped, [3, 3, 3, 3]);
});
