import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';

const seeded = seed => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const largeCells = {
  initialCells: 1, startLevel: 10, maxCells: 80,
  baseRadius: 24, radiusGrowth: 1.4,
  minimumWalkableDesktop: 50, autoRestart: false,
};

function checkBodies(sim, expectedCount) {
  assert.equal(sim.cells.length, expectedCount, 'retain every living cell');
  for (let i = 0; i < sim.cells.length; i++) {
    const cell = sim.cells[i];
    assert.ok(cell.radius > 0 && Number.isFinite(cell.radius));
    assert.ok(sim.isPositionWalkable(cell), `cell ${cell.id} must fit outside terrain and walls`);
    for (let j = 0; j < i; j++) {
      const other = sim.cells[j];
      assert.ok(Math.hypot(cell.x - other.x, cell.y - other.y) >= cell.radius + other.radius - 1e-7,
        `cells ${cell.id} and ${other.id} must remain separated`);
    }
  }
}

test('a lone large survivor remains fully walkable across small terrain-bearing resizes', () => {
  for (const seed of [1, 7, 17, 29]) {
    const sim = new Simulation(1000, 700, largeCells, seeded(seed));
    const id = sim.cells[0].id;
    for (const size of [96, 120, 200, 96]) {
      sim.resize(size, size);
      assert.ok(sim.environment.obstacles.length > 0);
      assert.equal(sim.cells[0].id, id);
      checkBodies(sim, 1);
    }
  }
});

test('live terrain and maximum radius edits preserve a walkable singleton', () => {
  for (const size of [96, 120, 200]) {
    const sim = new Simulation(size, size, { ...largeCells, baseRadius: 7, radiusGrowth: 1.18, minimumWalkableDesktop: 100 }, seeded(size));
    const cell = sim.cells[0];
    for (let edit = 0; edit < 4; edit++) {
      sim.applySettings({ ...sim.settings, minimumWalkableDesktop: 50, baseRadius: 24, radiusGrowth: 1.4 });
      assert.equal(sim.cells[0], cell, 'edits retain the original living cell');
      checkBodies(sim, 1);
      sim.applySettings({ ...sim.settings, minimumWalkableDesktop: 100, baseRadius: 7, radiusGrowth: 1.18 });
      checkBodies(sim, 1);
    }
  }
});

test('large founders fit the complete requested population instead of silently dropping initial spawns', () => {
  for (const size of [96, 120, 200]) {
    const sim = new Simulation(size, size, { ...largeCells, initialCells: 80 }, seeded(size + 7));
    assert.ok(sim.radiusScale < 1, 'crowded initial populations need proportional fitting');
    checkBodies(sim, 80);
    assert.equal(sim.byId.size, 80);
    sim.resize(size + 24, size + 24);
    checkBodies(sim, 80);
  }
});
