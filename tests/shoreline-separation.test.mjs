import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';
import { generateEnvironment } from '../web/environment.js';

const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;
const rectangle = (left, top, right, bottom) => [
  { x: left, y: top }, { x: right, y: top },
  { x: right, y: bottom }, { x: left, y: bottom },
];
function world(polygons = [], settings = {}) {
  const sim = new Simulation(1000, 700, {
    initialCells: 1, maxCells: 100, autoRestart: false,
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    accelerationEnabled: false, wanderStrength: 0, memoryStrength: 0,
    boundaryStrength: 0, birthChance: 0, baseRadius: 7, ...settings,
  }, () => 0.5);
  sim.cells = []; sim.byId.clear(); sim.pendingContacts.length = 0; sim.contacts.clear();
  sim.environment = new Environment(sim.width, sim.height, polygons.map(points => ({ kind: 'border', points })), 50);
  sim.boundaries = [sim.rectangle, sim.environment];
  return sim;
}
function cell(sim, x, y, level = 1) { return sim.addCell({ x, y, level, angle: 0.7, cooldown: 60 }); }
function assertBodies(sim) {
  for (const a of sim.cells) {
    assert.ok(sim.isPositionWalkable(a), `cell ${a.id} must fit terrain and walls`);
    for (const b of sim.cells) if (b.id > a.id)
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.radius + b.radius - 1e-5, `cells ${a.id}/${b.id} overlap`);
  }
}
function forceFallback(sim) {
  sim.solveOverlap = function () { this._solverChanged = true; };
}

test('a shore-blocked correction is transferred to the free neighboring cell', () => {
  const sim = world([rectangle(0, 0, 1, 0.2)]);
  const a = cell(sim, 400, 147), b = cell(sim, 450, 200);
  b.x = a.x; b.y = a.y + a.radius + b.radius - 1;
  const first = { x: a.x, y: a.y }, angles = [a.angle, b.angle];
  sim.separateCells();
  assert.equal(a.x, first.x); assert.equal(a.y, first.y);
  assert.ok(b.y >= first.y + a.radius + b.radius);
  assert.deepEqual([a.angle, b.angle], angles, 'position correction does not invent a heading reflection');
  assert.ok(sim.diagnostics.constraintTransfers > 0);
  assert.ok(sim.diagnostics.lastSolverPasses <= 3);
  assert.equal(sim.diagnostics.solverFallbacks, 0);
  assertBodies(sim);
});

test('the same directional transfer handles a hard viewport edge without terrain', () => {
  const sim = world(), a = cell(sim, 7, 350), b = cell(sim, 100, 350);
  b.x = a.x + a.radius + b.radius - 1;
  sim.separateCells();
  assert.equal(a.x, a.radius);
  assert.ok(b.x >= a.x + a.radius + b.radius);
  assert.equal(sim.diagnostics.solverFallbacks, 0);
  assertBodies(sim);
});

test('free-water corrections preserve the symmetric pair midpoint and normal displacement', () => {
  const sim = world(), a = cell(sim, 400, 350), b = cell(sim, 500, 350);
  b.x = a.x + a.radius + b.radius - 2;
  const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
  sim.separateCells();
  assert.equal((a.x + b.x) / 2, x); assert.equal((a.y + b.y) / 2, y);
  assert.ok(Math.abs(b.x - a.x - a.radius - b.radius - 0.0000025) < 1e-10);
  assertBodies(sim);
});

test('corner contacts and unequal radii retain full-body containment', () => {
  for (const levels of [[1, 1], [5, 1], [1, 5]]) {
    const sim = world([rectangle(0, 0, 1, 0.2), rectangle(0, 0.2, 0.1, 1)]);
    const a = cell(sim, 350, 350, levels[0]), b = cell(sim, 700, 500, levels[1]);
    a.x = 100 + a.radius; a.y = 140 + a.radius;
    const offset = (a.radius + b.radius - 1) / Math.SQRT2;
    b.x = a.x + offset; b.y = a.y + offset;
    const radii = [a.radius, b.radius];
    sim.separateCells();
    assert.deepEqual([a.radius, b.radius], radii);
    assertBodies(sim);
  }
});

test('a large pair correction cannot tunnel through a thin island', () => {
  const sim = world([rectangle(0.3, 0.1, 0.302, 0.9)]);
  const a = cell(sim, 291, 350), b = cell(sim, 200, 350);
  b.x = a.x - 1;
  sim.separateCells();
  assert.ok(a.x + a.radius <= 300 + 1e-6);
  assert.ok(b.x + b.radius <= 300 + 1e-6);
  assertBodies(sim);
});

test('a disconnected invalid disc from a direct edit is repaired without moving valid neighbors', () => {
  const sim = world([rectangle(0.3, 0.2, 0.4, 0.8)]);
  const invalid = cell(sim, 200, 350), fixed = cell(sim, 800, 500);
  invalid.x = 350; invalid.y = 350;
  const expected = [fixed.x, fixed.y, fixed.angle];
  sim.separateCells();
  assertBodies(sim);
  assert.deepEqual([fixed.x, fixed.y, fixed.angle], expected);
  assert.equal(sim.diagnostics.localizedRecoveryCells, 1);
  assert.equal(sim.diagnostics.recoveryReservedCells, 1);
});

test('fallback repairs the unresolved component and reserves the distant population', () => {
  const sim = world();
  const cluster = [cell(sim, 300, 350), cell(sim, 340, 350), cell(sim, 380, 350)];
  cluster.forEach((a, i) => { a.x = 300 + i * 13; });
  const fixed = [cell(sim, 700, 150), cell(sim, 800, 250), cell(sim, 700, 550)];
  const expected = fixed.map(a => [a.x, a.y, a.angle]);
  const original = sim.findFreePosition, relocated = [];
  sim.findFreePosition = function (a, ...args) { relocated.push(a.id); return original.call(this, a, ...args); };
  forceFallback(sim); sim.separateCells();
  assert.deepEqual(relocated, cluster.map(a => a.id));
  assert.deepEqual(fixed.map(a => [a.x, a.y, a.angle]), expected);
  assert.equal(sim.diagnostics.localizedRecoveryCells, 3);
  assert.equal(sim.diagnostics.recoveryReservedCells, 3);
  assertBodies(sim);
});

test('last-pass completion does not trigger unnecessary fallback placement', () => {
  const sim = world(), a = cell(sim, 400, 350), b = cell(sim, 450, 350);
  b.x = a.x + 13;
  const solve = sim.solveOverlap; let calls = 0;
  sim.solveOverlap = function (other) { if (++calls < 32) this._solverChanged = true; else solve.call(this, other); };
  sim.findFreePosition = () => { throw Error('completed constraints do not need recovery'); };
  sim.separateCells();
  assert.equal(sim.diagnostics.solverFallbacks, 0);
  assertBodies(sim);
});

test('localized recovery retains the global fitting fallback when no reserved placement is available', () => {
  const sim = world(), a = cell(sim, 400, 350), b = cell(sim, 450, 350);
  b.x = a.x + 13;
  const pack = sim.packCells; let packs = 0;
  sim.packCells = function () { packs++; return pack.call(this); };
  sim.findFreePosition = () => null;
  forceFallback(sim); sim.separateCells();
  assert.equal(packs, 1); assert.equal(sim.diagnostics.recoveryGlobalPacks, 1);
  assertBodies(sim);
});

test('custom boundary implementations retain the general constraint path', () => {
  const sim = world(), a = cell(sim, 300, 350), b = cell(sim, 400, 350);
  let checks = 0;
  sim.boundaries.push({ constrain(point) { checks++; if (point.x < 300) point.x = 300; } });
  b.x = a.x + 13;
  sim.separateCells();
  assert.ok(checks > 0);
  assert.ok(a.x >= 300 && b.x >= 300);
  assertBodies(sim);
});

test('a moving shoreline crowd remains separated through repeated physics steps', () => {
  const sim = world([rectangle(0, 0, 1, 0.2)]);
  for (let i = 0; i < 40; i++) cell(sim, 300 + i % 10 * 14.01, 147 + Math.floor(i / 10) * 14.01);
  for (let step = 0; step < 60; step++) {
    for (const a of sim.cells) a.angle = -Math.PI / 2;
    sim.step(1 / 60);
    assertBodies(sim);
  }
});
