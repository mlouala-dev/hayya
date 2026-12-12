import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';
import { generateEnvironment } from '../web/environment.js';

const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;
const rectangle = (left, top, right, bottom) => [
  { x: left, y: top }, { x: right, y: top },
  { x: right, y: bottom }, { x: left, y: bottom },
];

function world(settings = {}, polygons = []) {
  const sim = new Simulation(1000, 700, {
    initialCells: 1, maxCells: 100, autoRestart: false,
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    accelerationEnabled: false, wanderStrength: 0, memoryStrength: 0,
    boundaryDistance: 0, boundaryStrength: 0, birthChance: 0,
    upgradeChance: 0, reproductionCooldown: 0.5, newbornMaturityPeriod: 0.5,
    combatFailChance: 0, downgradeChance: 0, ...settings,
  }, () => 0.5);
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
  sim.environment = new Environment(sim.width, sim.height, polygons.map(points => ({ kind: 'border', points })), 50);
  sim.boundaries = [sim.rectangle, sim.environment];
  return sim;
}

function assertBodies(sim) {
  for (const a of sim.cells) {
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y));
    assert.ok(sim.isPositionWalkable(a), `cell ${a.id} must remain outside land and walls`);
    for (const b of sim.cells) if (b.id > a.id) {
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      assert.ok(distance >= a.radius + b.radius - 1e-5, `cells ${a.id}/${b.id} overlap by ${a.radius + b.radius - distance}`);
    }
  }
}

function tangentPair(sim, first = {}, second = {}) {
  const a = sim.addCell({ x: 300, y: 350, angle: 0, ...first });
  const b = sim.addCell({ x: 600, y: 350, angle: 0, ...second });
  b.x = a.x + a.radius + b.radius; b.y = a.y;
  return [a, b];
}

test('an uncrowded cell retains exact free swimming and consumes no physics random draws', () => {
  const sim = world(), cell = sim.addCell({ x: 300, y: 350, angle: 0, cooldown: 60 });
  const start = { x: cell.x, y: cell.y }, speed = cell.speed;
  let draws = 0; sim.random = () => { draws++; return 0.5; };
  for (let tick = 0; tick < 30; tick++) sim.step(1 / 60);
  assert.ok(Math.abs(cell.x - start.x - speed * 0.5) < 1e-8);
  assert.equal(cell.y, start.y); assert.equal(cell.angle, 0);
  assert.equal(draws, 0, 'contact bookkeeping must not add randomness to ordinary movement');
  assertBodies(sim);
});

test('continuous physics contacts reconsider reproduction after either maturity or global cooldown expires', () => {
  for (const requirement of ['maturity', 'cooldown']) {
    const sim = world({ birthChance: 1 });
    const [a, b] = tangentPair(sim, requirement === 'maturity' ? { generation: 1 } : { cooldown: 0.5 });
    a.speed = b.speed = 0;
    sim.step(0.4);
    assert.equal(sim.stats.births, 0, `${requirement} must still block a cached physical contact`);
    assert.ok(Math.hypot(a.x - b.x, a.y - b.y) <= a.radius + b.radius + 1e-5);
    sim.step(0.15);
    assert.equal(sim.stats.births, 1, `${requirement} expiry must allow a touching pair without a new contact event`);
    assert.ok(a.cooldown > 0 && b.cooldown > 0);
    assertBodies(sim);
  }
});

test('a continuously touching newborn attacker becomes lethal on maturity without stale contact suppression', () => {
  const sim = world();
  const [attacker, victim] = tangentPair(sim, { level: 2, generation: 1 }, { level: 1 });
  attacker.speed = victim.speed = 0;
  sim.step(0.4);
  assert.equal(sim.stats.fights, 0); assert.equal(victim.alive, true);
  sim.step(0.15);
  assert.equal(sim.stats.fights, 1); assert.equal(sim.stats.meals, 1);
  assert.equal(victim.alive, false);
  assert.equal(sim.cells.includes(victim), false);
  assert.equal(attacker.experience, 1);
  assertBodies(sim);
});

test('cached neighbors survive growth, direct edits, death, new arrivals, resize and replacement terrain safely', () => {
  const sim = world({ factionMode: true, restartDelay: 60 });
  const [a, b] = tangentPair(sim, { cooldown: 60, factionId: 0 }, { cooldown: 60, factionId: 0 });
  for (let tick = 0; tick < 5; tick++) sim.step(1 / 60);
  b.level = 5; sim.updateTraits(b); sim.separateCells();
  for (let tick = 0; tick < 3; tick++) sim.step(1 / 60);
  assertBodies(sim);
  b.x = a.x + 2; b.y = a.y;
  sim.step(1 / 60); assertBodies(sim);
  assert.equal(sim.cells.length, 2); assert.equal(sim.stats.fights, 0);
  sim.kill(b); sim.step(1 / 60);
  assert.equal(sim.cells.includes(b), false);
  const arrival = sim.addCell({ x: 600, y: 350, angle: Math.PI, cooldown: 60, factionId: 0 });
  assert.ok(arrival);
  sim.resize(650, 500); sim.step(1 / 60); assertBodies(sim);
  sim.environment = new Environment(sim.width, sim.height, [
    { kind: 'border', points: rectangle(0, 0, 1, 0.2) },
  ], 50);
  sim.boundaries = [sim.rectangle, sim.environment];
  for (let tick = 0; tick < 5; tick++) sim.step(1 / 60);
  assertBodies(sim);
  assert.ok(sim.cells.every(cell => cell.radius === cell.naturalRadius), 'feasible cached-contact edits must not shrink bodies');
});

test('persistent moving shoreline packs avoid repeated positional recovery and preserve unrelated free movement', () => {
  for (const count of [24, 50]) {
    const sim = world({ visionDistance: 20 }, [rectangle(0, 0, 1, 0.2)]);
    const columns = count === 24 ? 6 : 10;
    const packed = [];
    for (let i = 0; i < count; i++) packed.push(sim.addCell({
      x: 300 + i % columns * 14.005,
      y: 147 + Math.floor(i / columns) * 14.005,
      angle: -Math.PI / 2, cooldown: 60,
    }));
    const free = sim.addCell({ x: 800, y: 500, angle: 0, cooldown: 60 });
    const freeX = free.x;
    for (let tick = 0; tick < 5; tick++) {
      for (const cell of packed) cell.angle = -Math.PI / 2;
      sim.step(1 / 60); assertBodies(sim);
    }
    const fallback = sim.diagnostics.solverFallbacks, passes = sim.diagnostics.solverPasses;
    for (let tick = 0; tick < 20; tick++) {
      for (const cell of packed) cell.angle = -Math.PI / 2;
      sim.step(1 / 60); assertBodies(sim);
      assert.ok(packed.every(cell => cell.angle === -Math.PI / 2), 'blocking actual motion must preserve the chosen swimming heading');
    }
    assert.equal(sim.cells.length, count + 1);
    assert.equal(sim.diagnostics.solverFallbacks, fallback, 'a valid persistent jam must not repeat placement recovery');
    assert.ok(sim.diagnostics.solverPasses - passes <= 40, 'final position validation should need at most two cheap passes per tick');
    assert.ok(sim.diagnostics.motionContactsReused > 0, 'stable pair constraints should be recycled across ticks');
    assert.ok(sim.diagnostics.motionBlockedCells > 0, 'at least the shoreline-facing cells must have blocked motion removed');
    assert.ok(Math.abs(free.x - freeX - free.speed * 25 / 60) < 1e-7, 'a packed island must not freeze a disconnected free swimmer');
    assert.ok(sim.cells.every(cell => cell.radius === cell.naturalRadius));
  }
});

test('a direct edit into terrain invalidates a previously certified motion start and is repaired', () => {
  for (const count of [1, 2]) {
    const sim = world({}, [rectangle(0.3, 0.1, 0.4, 0.9)]);
    const edited = sim.addCell({ x: 200, y: 350, angle: 0, cooldown: 60 });
    if (count === 2) sim.addCell({ x: 700, y: 500, angle: 0, cooldown: 60 });
    sim.step(1 / 60);
    edited.x = 350; edited.y = 350;
    assert.equal(sim.isPositionWalkable(edited), false);
    sim.step(1 / 60);
    assert.equal(sim.cells.length, count);
    assertBodies(sim);
  }
});

test('a leading cell can escape tangentially while its contact island remains jammed against a wall', () => {
  const sim = world({ baseRadius: 7 }), row = [];
  for (let index = 0; index < 20; index++) row.push(sim.addCell({
    x: 7 + 14 * index, y: 350,
    angle: index === 0 ? Math.PI / 2 : Math.PI, cooldown: 60,
  }));
  const front = row[0], startY = front.y, dt = 1 / 60;
  for (let tick = 0; tick < 20; tick++) {
    for (const [index, cell] of row.entries()) {
      cell._preferredDX = index === 0 ? 0 : -0.5;
      cell._preferredDY = index === 0 ? 0.2 : 0;
      cell.currentSpeed = Math.hypot(cell._preferredDX, cell._preferredDY) / dt;
    }
    sim.buildCollisionGrid(); sim.advanceConstrained(dt);
    assertBodies(sim);
    assert.ok(row.every(cell => cell.radius === cell.naturalRadius));
  }
  assert.ok(front.y - startY >= 3.9, `a jam must preserve the leading member’s feasible escape instead of freezing the whole island (advanced ${front.y - startY})`);
  assert.equal(front.x, front.radius);
  assert.equal(front.angle, Math.PI / 2);
});

test('concurrent high-speed paths cannot cross between valid separated endpoints', () => {
  const sim = world({ baseRadius: 2 });
  const a = sim.addCell({ x: 200, y: 204.1, angle: 0, cooldown: 60 });
  const b = sim.addCell({ x: 204.1, y: 200, angle: Math.PI / 2, cooldown: 60 });
  const start = [a, b].map(cell => ({ x: cell.x, y: cell.y })), dt = 1 / 60;
  a._preferredDX = 8.2; a._preferredDY = 0;
  b._preferredDX = 0; b._preferredDY = 8.2;
  a.currentSpeed = b.currentSpeed = 8.2 / dt;
  sim.buildCollisionGrid(); sim.advanceConstrained(dt);
  const px = start[1].x - start[0].x, py = start[1].y - start[0].y;
  const dx = (b.x - start[1].x) - (a.x - start[0].x);
  const dy = (b.y - start[1].y) - (a.y - start[0].y);
  const squaredTravel = dx * dx + dy * dy;
  const time = squaredTravel > 0 ? Math.max(0, Math.min(1, -(px * dx + py * dy) / squaredTravel)) : 0;
  assert.ok(Math.hypot(px + dx * time, py + dy * time) >= a.radius + b.radius - 1e-7,
    'relative swept paths must remain separate throughout the tick, not merely at their endpoints');
  assertBodies(sim);
  for (const cell of [a, b]) {
    assert.equal(cell.tail.at(0).x, cell.x);
    assert.equal(cell.tail.at(0).y, cell.y);
  }
});

test('a broad-phase neighbor chain does not turn separated rows or grids into one guarded island', () => {
  for (const layout of ['row', 'grid']) {
    const sim = world({ baseRadius: 14 }), cells = [], count = layout === 'row' ? 12 : 24;
    for (let index = 0; index < count; index++) {
      const column = layout === 'row' ? index : index % 6;
      const x = layout === 'row'
        ? (index === 0 ? 200 : 228 + (index - 1) * 31.74)
        : (index === 1 ? 228 : 200 + column * 31.74);
      const y = layout === 'row' ? 350 : 200 + Math.floor(index / 6) * 31.74;
      cells.push(sim.addCell({ x, y, angle: 0, cooldown: 60 }));
    }
    const start = cells.map(cell => ({ x: cell.x, y: cell.y })), dt = 1 / 60;
    for (const [index, cell] of cells.entries()) {
      cell._preferredDX = index < 2 ? (index === 0 ? 0.75 : -0.75) : (layout === 'row' ? 0.75 : 0);
      cell._preferredDY = index >= 2 && layout === 'grid' ? 0.75 : 0;
      cell.currentSpeed = Math.hypot(cell._preferredDX, cell._preferredDY) / dt;
    }
    sim.buildCollisionGrid(); sim.advanceConstrained(dt);
    // Prove that this fixture has one connected candidate graph. Its sparse
    // skin neighbors must remain available for CCD without becoming contacts.
    const visited = new Set([cells[0]]);
    for (let pass = 0; pass < count; pass++) {
      for (const pair of sim._motionPairs) {
        if (visited.has(pair.a)) visited.add(pair.b);
        if (visited.has(pair.b)) visited.add(pair.a);
      }
    }
    assert.equal(visited.size, count, `${layout} fixture must have a connected broad phase`);
    assert.ok(sim.diagnostics.motionIslands > 1, 'nearby candidates must not all be joined into one physical island');
    assert.ok(sim.diagnostics.motionGuardedCells > 0 && sim.diagnostics.motionGuardedCells < count,
      'the true local contact must be guarded without guarding every skin neighbor');
    for (let index = 2; index < count; index++) {
      assert.ok(Math.abs(cells[index].x - start[index].x - cells[index]._preferredDX) < 1e-8);
      assert.ok(Math.abs(cells[index].y - start[index].y - cells[index]._preferredDY) < 1e-8);
    }
    assertBodies(sim);
  }
});
