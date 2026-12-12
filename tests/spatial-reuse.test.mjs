import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';

function random(seed = 5197) {
  const next = () => {
    next.calls++;
    seed = Math.imul(seed, 1664525) + 1013904223 | 0;
    return (seed >>> 0) / 4294967296;
  };
  next.calls = 0;
  return next;
}

function world(overrides = {}, reference = false) {
  const rng = random();
  const sim = new Simulation(900, 650, {
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    initialCells: 1, maxCells: 80, autoRestart: false,
    baseSpeed: 40, accelerationEnabled: false, ...overrides,
  }, rng);
  sim.cells = []; sim.byId.clear(); sim.pendingContacts = []; sim.contacts.clear();
  if (reference) {
    const build = sim.buildCollisionGrid, separate = sim.separateCells;
    sim.buildCollisionGrid = function () { return build.call(this, false); };
    sim.separateCells = function (...args) {
      this._contactPairsReady = false;
      return separate.apply(this, args);
    };
  }
  return { sim, rng };
}

function fill(sim, count = 12, mixed = false) {
  for (let i = 0; i < count; i++) sim.addCell({
    x: 160 + (i % 6) * 35, y: 160 + Math.floor(i / 6) * 35,
    angle: i * 2.399963229728653, level: mixed ? 1 + i % 3 : 1,
    factionId: sim.settings.factionMode ? i % sim.settings.factionCount : null,
  });
}

const state = sim => ({
  time: sim.time, stats: { ...sim.stats },
  cells: sim.cells.map(c => ({
    id: c.id, factionId: c.factionId, level: c.level, experience: c.experience,
    x: c.x, y: c.y, radius: c.radius, angle: c.angle, cooldown: c.cooldown,
    bornAt: c.bornAt, generation: c.generation, eaten: c.eaten,
    state: c.state, targetId: c.targetId, speedMultiplier: c.speedMultiplier,
  })),
  corpses: sim.corpses.map(c => [c.id, c.level, c.factionId, c.x, c.y, c.diedAt]),
  echoes: Array.from(sim.birthEchoes, e => [e.id, e.x, e.y, e.level, e.childLevel, e.factionId, e.bornAt]),
});

test('ordinary ticks reuse the prior collision grid and share contact candidates with separation', () => {
  const { sim } = world({ birthChance: 0 }); fill(sim);
  sim.step(1 / 60);
  const builds = sim.diagnostics.gridBuilds, queries = sim.diagnostics.gridQueries;
  sim.step(1 / 60);
  assert.ok(sim.diagnostics.collisionGridReuses > 0);
  assert.ok(sim.diagnostics.sharedContactPairs >= 2);
  assert.equal(sim.diagnostics.gridBuilds - builds, 1, 'only the post-movement grid needs rebuilding on this tick');
  assert.equal(sim.diagnostics.gridQueries - queries, sim.cells.length * 2, 'immediate threat and contact queries remain, while solver candidates are shared');
});

test('reused bucket traversal is exactly the order of a fresh grid after solver-style updates', () => {
  const { sim } = world(); fill(sim, 6);
  const grid = sim.buildCollisionGrid();
  sim.cells[0].x = sim.cells[5].x + 0.5;
  sim.cells[0].y = sim.cells[5].y;
  grid.update(sim.cells[0]);
  assert.equal(grid.orderDirty, true);
  const before = sim.diagnostics.gridBuilds;
  sim.buildCollisionGrid(true);
  assert.equal(sim.diagnostics.gridBuilds, before);
  const actual = [], expected = [];
  grid.visit(450, 325, 1000, c => { actual.push(c.id); });
  const fresh = new grid.constructor({ gridBuilds: 0, gridQueries: 0, gridVisits: 0 });
  fresh.build(sim.cells, sim.width, sim.height, grid.size);
  fresh.visit(450, 325, 1000, c => { expected.push(c.id); });
  assert.deepEqual(actual, expected);
});

test('grid reuse validates direct position/radius/array edits and viewport dimensions', () => {
  for (const change of [
    sim => { sim.cells[0].x += 60; },
    sim => { sim.cells[0].radius += 0.1; },
    sim => { sim.cells.reverse(); },
    sim => { sim.cells = [...sim.cells]; },
    sim => { sim.width++; },
    sim => { sim.cells[0] = { ...sim.cells[0] }; },
  ]) {
    const { sim } = world(); fill(sim, 6); sim.buildCollisionGrid();
    const before = sim.diagnostics.gridBuilds;
    change(sim); sim.buildCollisionGrid(true);
    assert.equal(sim.diagnostics.gridBuilds, before + 1);
  }
});

test('direct edits within a bucket cannot reuse stale solver pairs', () => {
  const { sim } = world({ birthChance: 0 }); fill(sim, 2);
  sim.resolveContacts();
  assert.equal(sim._contactPairsReady, true);
  sim.cells[1].x = sim.cells[0].x + sim.cells[0].radius;
  sim.cells[1].y = sim.cells[0].y;
  sim.buildCollisionGrid();
  const shares = sim.diagnostics.sharedContactPairs || 0;
  sim.separateCells(true);
  assert.equal(sim.diagnostics.sharedContactPairs || 0, shares);
  assert.ok(Math.hypot(sim.cells[0].x - sim.cells[1].x, sim.cells[0].y - sim.cells[1].y) >= sim.cells[0].radius + sim.cells[1].radius - 1e-5);
});

test('normal and faction life events match forced fresh grids and fresh solver pairs', () => {
  for (const factionMode of [false, true]) {
    const options = { factionMode, factionCount: 3, newbornMaturityPeriod: 0.2, restartDelay: 60, birthChance: 1 };
    const optimized = world(options), reference = world(options, true);
    for (const item of [optimized, reference]) {
      fill(item.sim, 18, true);
      const [first, second] = item.sim.cells;
      if (factionMode) second.factionId = first.factionId;
      second.level = first.level; item.sim.updateTraits(second);
      second.x = first.x + first.radius + second.radius; second.y = first.y;
      item.sim.cells[2].experience = 49;
    }
    for (let tick = 0; tick < 240; tick++) {
      for (const { sim } of [optimized, reference]) {
        if (tick === 30) sim.addCell({ level: 4, generation: 1, x: 700, y: 400 });
        if (tick === 50) sim.applySettings({ ...sim.settings, baseRadius: 8 });
        if (tick === 80) sim.resize(740, 480);
        if (tick === 160) {
          sim.cells[0].x += 20;
          sim.cells[1].level = Math.min(10, sim.cells[1].level + 1);
          sim.updateTraits(sim.cells[1]);
        }
        if (tick === 200 && sim.cells.length > 3) sim.kill(sim.cells.at(-1));
        sim.step(1 / 60);
      }
      assert.deepEqual(state(optimized.sim), state(reference.sim), `mode ${factionMode}, tick ${tick}`);
      assert.equal(optimized.rng.calls, reference.rng.calls);
    }
    assert.ok(optimized.sim.diagnostics.gridBuilds < reference.sim.diagnostics.gridBuilds);
    assert.ok(optimized.sim.diagnostics.gridQueries < reference.sim.diagnostics.gridQueries);
    const memory = sim => sim.cells.map(c => Array.from(c.memory, m => [m.x, m.y, m.kind, m.level, m.factionId, m.seenAt, m._strength]));
    assert.deepEqual(memory(optimized.sim), memory(reference.sim));
  }
});

test('births, removals and promotion geometry invalidate a collected contact list', () => {
  for (const kind of ['birth', 'death', 'promotion', 'downgrade']) {
    const { sim } = world({ birthChance: 1, upgradeChance: 0, combatFailChance: 0, downgradeChance: kind === 'downgrade' ? 1 : 0 });
    const a = sim.addCell({ x: 400, y: 300, level: kind === 'birth' ? 1 : 5 });
    const b = sim.addCell({ x: 700, y: 300, level: kind === 'birth' ? 1 : 4 });
    b.x = a.x + a.radius + b.radius; b.y = a.y;
    if (kind === 'promotion') a.experience = 49;
    if (kind === 'downgrade') sim.random = () => 0.01; else sim.random = () => 0.5;
    sim.resolveContacts();
    assert.equal(sim._contactPairsReady, false, kind);
    sim.separateCells(true);
    for (let i = 0; i < sim.cells.length; i++) for (let j = i + 1; j < sim.cells.length; j++) {
      const x = sim.cells[i], y = sim.cells[j];
      assert.ok(Math.hypot(x.x - y.x, x.y - y.y) >= x.radius + y.radius - 1e-5, kind);
    }
  }
});
