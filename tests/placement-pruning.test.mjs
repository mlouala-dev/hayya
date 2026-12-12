import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';
import { generateEnvironment } from '../web/environment.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const distanceSquared = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const TAU = Math.PI * 2;
const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;

// Frozen pre-optimization placement oracle: retain the original ordering,
// projection, geometry validation and distance tie handling independently.
function reference(cell, others, existingGrid = null, existingMaxRadius = 0) {
  const origin = { x: cell.x, y: cell.y };
  let maxRadius = existingMaxRadius || 1;
  if (!existingGrid) for (const other of others) maxRadius = Math.max(maxRadius, other.radius);
  const grid = existingGrid || this.placementGrid.build(others, this.width, this.height, Math.max(8, maxRadius * 2));
  let bestX = 0, bestY = 0, bestDistance = Infinity;
  const point = { x: 0, y: 0, radius: cell.radius, angle: cell.angle };
  this._placementCell = cell;
  const consider = (x, y, project = false) => {
    point.x = clamp(x, cell.radius, this.width - cell.radius); point.y = clamp(y, cell.radius, this.height - cell.radius); point.angle = cell.angle;
    if (!project && !this.environment.isDiscFree(point.x, point.y, cell.radius)) return;
    this.constrain(point);
    if (!this.isPositionWalkable(point)) return;
    const d = distanceSquared(point, origin);
    if (d >= bestDistance) return;
    this._placementPoint = point;
    if (!grid.visit(point.x, point.y, cell.radius + maxRadius, this.positionIsFree, this)) return;
    bestX = point.x; bestY = point.y; bestDistance = d;
  };
  consider(origin.x, origin.y, true);
  if (bestDistance === 0) return { x: bestX, y: bestY };
  this._placementCandidates.length = 0;
  grid.visit(origin.x, origin.y, (cell.radius + maxRadius) * 3, this.collectPlacementCandidate, this);
  this._placementCandidates.sort((a, b) => distanceSquared(a, origin) - distanceSquared(b, origin));
  for (const other of this._placementCandidates) {
    if (other === cell || !other.alive) continue;
    const angle = Math.atan2(origin.y - other.y, origin.x - other.x);
    const distance = cell.radius + other.radius + 1e-5 * 0.25;
    for (let i = 0; i < 24; i++) {
      const direction = angle + i * TAU / 24;
      consider(other.x + Math.cos(direction) * distance, other.y + Math.sin(direction) * distance);
    }
  }
  if (bestDistance < Infinity) return { x: bestX, y: bestY };
  const columns = Math.max(1, Math.min(80, Math.floor(this.width / (cell.radius * 2))));
  const rows = Math.max(1, Math.min(80, Math.floor(this.height / (cell.radius * 2))));
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++)
    consider((column + 0.5) * this.width / columns, (row + 0.5) * this.height / rows);
  return bestDistance < Infinity ? { x: bestX, y: bestY } : null;
}

const random = seed => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
function world(terrain = false) {
  const sim = new Simulation(1000, 600, { initialCells: 1, maxCells: 100,
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100, autoRestart: false }, random(149));
  sim.cells = []; sim.byId.clear(); sim.pendingContacts.length = 0;
  for (let i = 0; i < 24; i++) sim.addCell({ x: 350 + i % 8 * 23, y: 260 + Math.floor(i / 8) * 23 });
  if (terrain) {
    sim.environment = new Environment(1000, 600, [{ kind: 'border', points: [
      { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.15 },
      { x: 0.6, y: 0.15 }, { x: 0.6, y: 0.23 }, { x: 0.4, y: 0.23 }, { x: 0.4, y: 0.15 }, { x: 0, y: 0.15 },
    ] }], 65);
    sim.boundaries = [sim.rectangle, sim.environment];
  }
  return sim;
}

test('guarded placement preserves exact pre-optimization choices and tie order across ordinary crowded positions', () => {
  let cases = 0;
  for (const terrain of [false, true]) {
    const sim = world(terrain), draw = random(6583);
    for (const radius of [7, 14, 24, 150]) for (let i = 0; i < 16; i++) {
      const cell = { radius, x: draw() * 1200 - 100, y: draw() * 720 - 60, angle: 0.7 };
      const expected = reference.call(sim, cell, sim.cells);
      assert.deepEqual(sim.findFreePosition(cell, sim.cells), expected);
      if (expected) assert.ok(sim.environment.isDiscFree(expected.x, expected.y, radius));
      cases++;
    }
    for (const cell of sim.cells.slice(0, 4)) {
      const probe = { x: cell.x, y: cell.y, radius: cell.radius, angle: 0 };
      assert.deepEqual(sim.findFreePosition(probe, sim.cells), reference.call(sim, probe, sim.cells)); cases++;
    }
  }
  assert.equal(cases, 136);
});

test('custom boundaries, dimension mismatch and tolerance-edge radii retain the original projection path', () => {
  for (const policy of ['custom', 'dimensions', 'radii']) {
    const sim = world(), draw = random(916);
    if (policy === 'custom') sim.boundaries.push({ constrain(point) { if (point.x < 400) point.x = 400; } });
    if (policy === 'dimensions') sim.rectangle.resize(995, 595);
    for (const radius of (policy === 'radii' ? [300 + 1e-8, 301, -1, NaN] : [7, 24])) for (let i = 0; i < 8; i++) {
      const cell = { radius, x: draw() * 1000, y: draw() * 600, angle: 0.3 };
      assert.deepEqual(sim.findFreePosition(cell, sim.cells), reference.call(sim, cell, sim.cells));
    }
    assert.equal(sim.diagnostics.placementPrunes, 0);
    assert.equal(sim.diagnostics.placementValidationsReused, 0);
  }
});

test('losing placement candidates and already-proven free points avoid redundant terrain checks', () => {
  const sim = world(true), original = sim.environment.isDiscFree;
  let checks = 0;
  sim.environment.isDiscFree = function (...args) { checks++; return original.apply(this, args); };
  const cell = { x: sim.cells[10].x, y: sim.cells[10].y, radius: 7, angle: 0 };
  const expected = reference.call(sim, cell, sim.cells), oldChecks = checks;
  checks = 0;
  assert.deepEqual(sim.findFreePosition(cell, sim.cells), expected);
  assert.ok(checks < oldChecks / 2, `${checks} checks should be substantially below ${oldChecks}`);
  assert.ok(sim.diagnostics.placementPrunes > 0);
  assert.ok(sim.diagnostics.placementValidationsReused > 0);
});

test('existing placement grids use the same nearest result as the original search', () => {
  const sim = world(true), maxRadius = Math.max(...sim.cells.map(c => c.radius));
  const grid = sim.placementGrid.build(sim.cells, sim.width, sim.height, maxRadius * 2);
  const cell = { x: 375, y: 275, radius: 13, angle: 0 };
  const expected = reference.call(sim, cell, sim.cells, grid, maxRadius);
  assert.deepEqual(sim.findFreePosition(cell, sim.cells, grid, maxRadius), expected);
});
