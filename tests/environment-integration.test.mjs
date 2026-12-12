import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';

function random(seed = 4812) {
  return () => { seed = Math.imul(seed, 1664525) + 1013904223 | 0; return (seed >>> 0) / 4294967296; };
}
function checkBodies(sim) {
  for (const cell of sim.cells) {
    assert.ok(sim.isPositionWalkable(cell), `cell ${cell.id} entered terrain at ${cell.x},${cell.y}`);
    for (const other of sim.cells) if (other.id > cell.id) {
      assert.ok(Math.hypot(other.x - cell.x, other.y - cell.y) >= cell.radius + other.radius - 1e-5,
        `cells ${cell.id}/${other.id} overlap`);
    }
  }
}

test('desktop and mobile use their own free-area minimum and keep one to five islands', () => {
  for (const mobile of [false, true]) {
    const sim = new Simulation(1200, 800, {}, random(), { mobile });
    assert.equal(sim.mobileEnvironment, mobile);
    assert.ok(sim.environment.walkableFraction >= (mobile ? 0.8 : 0.65) - 1e-10);
    assert.ok(sim.environment.islands.length >= 1 && sim.environment.islands.length <= 5);
    checkBodies(sim);
  }
});

test('reset renews the environment, while proportional resize preserves normalized coastlines and aspect changes restore safely', () => {
  const sim = new Simulation(1200, 800, {}, random());
  const previous = sim.environment;
  const before = JSON.stringify(previous.obstacles.map(shape => shape.points));
  sim.reset();
  assert.notEqual(sim.environment, previous);
  assert.notEqual(JSON.stringify(sim.environment.obstacles.map(shape => shape.points)), before);
  const normalized = sim.environment.obstacles.map(shape => shape.points.map(p => [p.x / sim.width, p.y / sim.height]));
  const fraction = sim.environment.walkableFraction;
  sim.resize(600, 400);
  sim.environment.obstacles.forEach((shape, i) => shape.points.forEach((point, j) => {
    assert.ok(Math.abs(point.x / sim.width - normalized[i][j][0]) < 1e-10);
    assert.ok(Math.abs(point.y / sim.height - normalized[i][j][1]) < 1e-10);
  }));
  assert.ok(Math.abs(sim.environment.walkableFraction - fraction) < 1e-10);
  checkBodies(sim);
  sim.resize(420, 900);
  assert.ok(sim.environment.walkableFraction >= sim.settings.minimumWalkableDesktop / 100 - 1e-10);
  checkBodies(sim);
  sim.resize(1200, 800);
  sim.environment.obstacles.forEach((shape, i) => shape.points.forEach((point, j) => {
    assert.ok(Math.abs(point.x / sim.width - normalized[i][j][0]) < 1e-10);
    assert.ok(Math.abs(point.y / sim.height - normalized[i][j][1]) < 1e-10);
  }));
  checkBodies(sim);
});

test('live terrain edits preserve life and unrelated edits do not regenerate geometry', () => {
  const sim = new Simulation(900, 600, { initialCells: 35, birthChance: 0, autoRestart: false }, random());
  const original = sim.environment;
  const ids = sim.cells.map(cell => cell.id);
  sim.applySettings({ ...sim.settings, minimumWalkableMobile: 95, islandOpacity: 0.4, qualityMode: 'low', birthChance: 0.4 });
  assert.equal(sim.environment, original);
  sim.applySettings({ ...sim.settings, minimumWalkableDesktop: 50 });
  assert.notEqual(sim.environment, original);
  assert.deepEqual(sim.cells.map(cell => cell.id), ids);
  checkBodies(sim);
  sim.applySettings({ ...sim.settings, minimumWalkableDesktop: 100 });
  assert.equal(sim.environment.obstacles.length, 0);
  assert.equal(sim.environment.walkableFraction, 1);
  checkBodies(sim);
});

test('custom boundary fields survive environment renewal without duplicate terrain fields', () => {
  const sim = new Simulation(900, 600, {}, random());
  const custom = { sample: () => ({ distance: 1000, normal: { x: 0, y: 1 } }) };
  sim.boundaries.push(custom);
  for (let i = 0; i < 4; i++) sim.reset();
  assert.equal(sim.boundaries.length, 3);
  assert.ok(sim.boundaries.includes(custom));
  assert.ok(sim.boundaries.includes(sim.environment));
});

test('fast mixed populations stay separated and outside terrain through encounters', () => {
  const sim = new Simulation(900, 600, {
    initialCells: 32, startLevel: 2, maxCells: 55, minimumWalkableDesktop: 50,
    baseSpeed: 200, accelerationMultiplier: 3, birthChance: 1, reproductionCooldown: 0.5,
    newbornMaturityPeriod: 0.5, autoRestart: false,
  }, random(1986));
  for (let i = 0; i < sim.cells.length; i++) { sim.cells[i].level = 1 + i % 4; sim.updateTraits(sim.cells[i]); }
  sim.separateCells();
  for (let i = 0; i < 240; i++) { sim.step(1 / 60); checkBodies(sim); }
  assert.ok(sim.environment.islands.length > 0);
  assert.ok(sim.stats.births + sim.stats.fights > 0, 'exercise active encounter rules alongside exclusion');
});

test('free-space packing and tiny resize retain every cell without terrain or body overlap', () => {
  const sim = new Simulation(600, 400, {
    initialCells: 60, maxCells: 80, minimumWalkableDesktop: 50, autoRestart: false,
  }, random(438));
  const count = sim.cells.length;
  assert.equal(count, 60);
  sim.applySettings({ ...sim.settings, baseRadius: 24, radiusGrowth: 1.4 });
  sim.packCells();
  checkBodies(sim);
  sim.resize(45, 30);
  assert.equal(sim.cells.length, count);
  checkBodies(sim);
  sim.resize(1, 1);
  assert.equal(sim.cells.length, count);
  checkBodies(sim);
  sim.resize(900, 600);
  assert.equal(sim.cells.length, count);
  checkBodies(sim);
});
