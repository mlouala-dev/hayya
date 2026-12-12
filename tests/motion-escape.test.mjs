import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';
import { generateEnvironment } from '../web/environment.js';

const DT = 1 / 60;
const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;

function world(settings = {}) {
  let draws = 0;
  const sim = new Simulation(1000, 700, {
    initialCells: 1, maxCells: 30, autoRestart: false,
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    accelerationEnabled: false, wanderStrength: 0, memoryStrength: 0,
    boundaryDistance: 0, boundaryStrength: 0,
    ...settings,
  }, () => { draws++; return 0.5; });
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
  return { sim, draws: () => draws };
}

function pair(sim) {
  const a = sim.addCell({ level: 2, x: 400, y: 350, angle: 0 });
  const b = sim.addCell({ level: 2, x: 700, y: 350, angle: Math.PI });
  return [a, b];
}

function advance(sim, seconds, direct = false) {
  let escaped = false;
  for (let tick = 0; tick < Math.round(seconds / DT); tick++) {
    const previous = sim.cells.map(cell => ({ cell, x: cell.x, y: cell.y, angle: cell.angle }));
    if (direct) {
      sim.time += DT;
      sim.move(sim.cells[0], [], DT);
    } else sim.step(DT);
    for (const { cell, x, y, angle } of previous) {
      escaped ||= cell.state === 'escaping';
      assert.ok(Number.isFinite(cell.x) && Number.isFinite(cell.y) && Number.isFinite(cell.angle));
      assert.ok(sim.isPositionWalkable(cell), 'escape must retain valid terrain and viewport clearance');
      assert.ok(sim.environment.isCorridorFree(x, y, cell.x, cell.y, cell.radius),
        'escape must not pass through terrain between valid endpoints');
      const turn = Math.abs(Math.atan2(Math.sin(cell.angle - angle), Math.cos(cell.angle - angle)));
      assert.ok(turn <= Math.PI * cell.turnRate * DT + 1e-8,
        'escape must use gradual turning rather than flipping the heading');
      for (const other of sim.cells) if (cell.id < other.id)
        assert.ok(Math.hypot(cell.x - other.x, cell.y - other.y) >= cell.radius + other.radius - 1e-7,
          'escape must not overlap other bodies');
    }
  }
  return escaped;
}

test('low-level cells facing inward at the population cap escape without inventing an encounter', () => {
  const { sim, draws } = world({ maxCells: 2 });
  const [a, b] = pair(sim);
  b.x = a.x + a.radius + b.radius; b.y = a.y;
  const start = sim.cells.map(cell => ({ x: cell.x, y: cell.y }));
  const before = draws();
  assert.equal(sim.canPartner(a, b), false);
  assert.equal(advance(sim, 8), true, 'a persistently blocked pair must start escape steering');
  for (let index = 0; index < sim.cells.length; index++)
    assert.ok(Math.hypot(sim.cells[index].x - start[index].x, sim.cells[index].y - start[index].y) > a.radius,
      'each cell must leave its frozen position');
  assert.equal(sim.cells.length, 2);
  assert.equal(sim.stats.births, 0); assert.equal(sim.stats.fights, 0);
  assert.equal(sim.contacts.size, 0);
  assert.equal(draws(), before, 'escape steering must not consume simulation randomness');
});

test('partners separated by impassable terrain stop pressing toward the unreachable target', () => {
  const { sim, draws } = world();
  sim.environment = new Environment(sim.width, sim.height, [{ kind: 'border', points: [
    { x: 0.45, y: 0 }, { x: 0.55, y: 0 }, { x: 0.55, y: 1 }, { x: 0.45, y: 1 },
  ] }], 30);
  sim.boundaries = [sim.rectangle, sim.environment];
  const [a, b] = pair(sim);
  a.x = 450 - a.radius; b.x = 550 + b.radius;
  const start = sim.cells.map(cell => ({ x: cell.x, y: cell.y }));
  const before = draws();
  assert.equal(sim.canPartner(a, b), true);
  assert.equal(sim.environment.isCorridorFree(a.x, a.y, b.x, b.y, a.radius), false);
  assert.equal(advance(sim, 8), true);
  for (let index = 0; index < sim.cells.length; index++)
    assert.ok(Math.hypot(sim.cells[index].x - start[index].x, sim.cells[index].y - start[index].y) > a.radius,
      'an unreachable partner must not keep a swimmer stationary');
  assert.ok(a.x <= 450 - a.radius + 1e-7 && b.x >= 550 + b.radius - 1e-7,
    'each swimmer must stay on its original side of the impassable barrier');
  assert.equal(sim.stats.births, 0); assert.equal(sim.stats.fights, 0);
  assert.equal(draws(), before);
});

test('direct movement with a custom boundary detects a blocked cell despite small sideways jitter', () => {
  const { sim, draws } = world();
  const cell = sim.addCell({ level: 2, x: 400, y: 350, angle: 0 });
  const wall = { constrain(body) {
    if (body.x > 400) body.x = 400;
    // Numerical-looking movement is much smaller than the requested travel.
    body.y += body.currentSpeed * DT * 0.02;
  } };
  sim.boundaries.push(wall);
  const before = draws();
  assert.equal(advance(sim, 8, true), true, 'tiny movement must not reset the blocked-motion watchdog');
  assert.ok(Math.hypot(cell.x - 400, cell.y - 350) > cell.radius);
  assert.ok(cell.x <= 400 + 1e-7, 'escape must keep respecting the custom boundary');
  assert.equal(sim.stats.births, 0); assert.equal(sim.stats.fights, 0);
  assert.equal(draws(), before);
});

test('paused time and an intentionally stopped cell do not activate escape steering', () => {
  const { sim, draws } = world();
  const cell = sim.addCell({ level: 2, x: 400, y: 350, angle: 0 });
  const before = draws();
  for (let tick = 0; tick < 120; tick++) {
    sim.step(0); sim.step(-1); sim.step(NaN);
  }
  assert.equal(sim.time, 0);
  assert.equal(cell._escapeCount ?? 0, 0);
  cell.speed = 0;
  assert.equal(advance(sim, 3), false);
  assert.equal(cell._escapeCount ?? 0, 0);
  assert.equal(cell.x, 400); assert.equal(cell.y, 350);
  assert.equal(draws(), before);
});

test('an unobstructed swimmer keeps its exact forward motion without escape activation', () => {
  const { sim, draws } = world();
  const cell = sim.addCell({ level: 2, x: 400, y: 350, angle: 0 });
  const before = draws();
  assert.equal(advance(sim, 5), false);
  assert.equal(cell._escapeCount ?? 0, 0);
  assert.ok(Math.abs(cell.x - 400 - cell.speed * 5) < 1e-7);
  assert.equal(cell.y, 350); assert.equal(cell.angle, 0);
  assert.equal(draws(), before);
});

test('temporary target avoidance reaches live, cached and shared-memory choices and expires', () => {
  for (const targetLevel of [1, 2]) {
    const { sim } = world({ memoryStrength: 1 });
    const cell = sim.addCell({ level: 2, x: 400, y: 350, angle: 0 });
    const target = sim.addCell({ level: targetLevel, x: 550, y: 350, angle: 0 });
    sim.observe(cell, [target]);
    const state = targetLevel === 2 ? 'seeking' : 'chasing';
    sim.move(cell, [target], DT, true);
    assert.equal(cell.state, state); assert.equal(cell.targetId, target.id);
    sim.beginMotionEscape(cell);
    // The escape turn is over, but the problematic target remains temporarily
    // excluded so a fresh decision cannot immediately recreate the same jam.
    sim.time = cell._escapeUntil + DT;
    sim.visionGrid.build(sim.cells, sim.width, sim.height, 160);
    sim.sense(cell);
    assert.equal(cell.friend, null); assert.equal(cell.prey, null);
    sim.move(cell, [target], DT, true);
    assert.equal(cell.targetId, null);
    cell.friend = cell.prey = target;
    sim.move(cell, null, DT, true);
    assert.equal(cell.targetId, null, 'stale target caches must respect temporary exclusion');
    sim.selectMemoryGuide(cell);
    assert.equal(cell.memoryGuide, null, 'shared observations must not immediately restore the excluded target');

    sim.time = cell._avoidTargetUntil + DT;
    sim.sense(cell);
    assert.equal(targetLevel === 2 ? cell.friend : cell.prey, target);
    sim.selectMemoryGuide(cell);
    assert.equal(cell.memoryGuide?.sourceId, target.id,
      'an empty memory-guide cache must not outlive target-avoidance expiry');
    sim.move(cell, null, DT, true);
    assert.equal(cell.state, state); assert.equal(cell.targetId, target.id);
  }
});

test('escape target avoidance never hides an immediate threat', () => {
  const { sim } = world();
  const cell = sim.addCell({ level: 2, x: 400, y: 350, angle: 0 });
  const threat = sim.addCell({ level: 3, x: 450, y: 350, angle: 0 });
  cell.targetId = threat.id;
  sim.beginMotionEscape(cell);
  sim.visionGrid.build(sim.cells, sim.width, sim.height, 160);
  sim.sense(cell);
  assert.equal(cell.enemy, threat);
  sim.move(cell, [threat], DT, true);
  assert.equal(cell.state, 'fleeing'); assert.equal(cell.targetId, threat.id);
});

test('a prey fleeing into a wall escapes along it without turning toward the threat', () => {
  const { sim, draws } = world();
  const prey = sim.addCell({ level: 2, x: 100, y: 350, angle: Math.PI });
  const threat = sim.addCell({ level: 3, x: 100, y: 350, angle: Math.PI });
  prey.x = prey.radius;
  threat.x = 100; threat.y = prey.y; threat.speed = 0;
  const initialDistance = Math.hypot(prey.x - threat.x, prey.y - threat.y);
  const before = draws();
  for (let tick = 0; tick < 480; tick++) {
    advance(sim, DT);
    const distance = Math.hypot(prey.x - threat.x, prey.y - threat.y);
    assert.ok(distance >= initialDistance - 1e-7,
      'a blocked fleeing cell must escape laterally or away rather than approaching its attacker');
    if (distance < prey.vision * 0.45) {
      assert.equal(prey.state, 'fleeing', 'escape must preserve urgent threat priority');
      assert.equal(prey.targetId, threat.id);
    }
  }
  assert.ok(prey._escapeCount > 0, 'fleeing intent must not suppress blocked-motion recovery');
  assert.ok(Math.abs(prey.y - 350) > prey.radius,
    'the prey must leave the stationary wall contact by moving along the wall');
  assert.equal(threat._escapeCount, 0, 'a deliberately stationary threat must not trigger its own escape');
  assert.equal(threat.x, 100); assert.equal(threat.y, 350);
  assert.equal(sim.stats.fights, 0); assert.equal(sim.stats.births, 0);
  assert.equal(draws(), before);
});
