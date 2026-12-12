import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';
import { normalizeSettings } from '../web/settings.js';

const dt = 1 / 60;
function world(settings = {}, random = () => 0.5) {
  const sim = new Simulation(2000, 1400, {
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100, initialCells: 1, autoRestart: false, boundaryStrength: 0,
    wanderStrength: 0, memoryStrength: 0, accelerationDuration: 4,
    accelerationCooldown: 30, accelerationMultiplier: 2, ...settings,
  }, random);
  sim.cells = [];
  sim.contacts.clear();
  return sim;
}
function pursuit(settings = {}, random) {
  const sim = world(settings, random);
  const cell = sim.addCell({ level: 3, x: 800, y: 700, angle: 0 });
  const prey = sim.addCell({ level: 1, x: 1000, y: 700, angle: 0 });
  return { sim, cell, prey, move: () => sim.move(cell, [prey], dt) };
}
function assertSeparated(sim) {
  for (let i = 0; i < sim.cells.length; i++) for (let j = i + 1; j < sim.cells.length; j++) {
    const a = sim.cells[i], b = sim.cells[j];
    assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.radius + b.radius - 1e-5);
  }
}

test('acceleration settings are compatible with old settings and reject invalid values', () => {
  const defaults = normalizeSettings({ baseSpeed: 52 });
  assert.equal(defaults.accelerationEnabled, true);
  assert.equal(defaults.accelerationCooldown, 30);
  assert.equal(defaults.accelerationDuration, 3);
  assert.equal(defaults.accelerationMultiplier, 2);
  const clamped = normalizeSettings({ accelerationEnabled: 'false', accelerationCooldown: -1, accelerationDuration: Infinity, accelerationMultiplier: 99 });
  assert.equal(clamped.accelerationEnabled, true);
  assert.equal(clamped.accelerationCooldown, 0);
  assert.equal(clamped.accelerationDuration, 3);
  assert.equal(clamped.accelerationMultiplier, 3);
});

test('bursts accelerate and decelerate smoothly without changing level speed or drawing random values each tick', () => {
  let draws = 0;
  const { sim, cell, move } = pursuit({}, () => { draws++; return 0.5; });
  const baseSpeed = cell.speed;
  move();
  assert.equal(cell.accelerationKind, 'chasing');
  assert.equal(cell.accelerationCount, 1);
  assert.equal(cell.speedMultiplier, 1);
  const afterStart = draws;
  const factors = [];
  for (const time of [0.001, 1, 2, 3, 3.999, 4]) {
    sim.time = time;
    move();
    factors.push(cell.speedMultiplier);
    assert.equal(cell.speed, baseSpeed);
    assert.ok(Math.abs(cell.currentSpeed - baseSpeed * cell.speedMultiplier) < 1e-10);
  }
  assert.ok(factors[0] > 1 && factors[0] < 1.00001);
  assert.ok(factors[1] > factors[0] && factors[2] > factors[1]);
  assert.ok(Math.abs(factors[1] - factors[3]) < 1e-10);
  assert.ok(Math.abs(factors[0] - factors[4]) < 1e-10);
  assert.equal(factors[2], cell.accelerationPeak);
  assert.equal(factors[5], 1);
  assert.equal(draws, afterStart, 'random strength and duration are sampled only when a burst begins');
});

test('one per-cell cooldown is shared by attack and escape and respects live cooldown edits', () => {
  const { sim, cell, move } = pursuit();
  move();
  const enemy = sim.addCell({ level: 5, x: 800, y: 750 });
  sim.time = cell.accelerationEnd + 10;
  sim.move(cell, [enemy], dt);
  assert.equal(cell.state, 'fleeing');
  assert.equal(cell.accelerationCount, 1, 'switching behavior cannot bypass the cooldown');
  assert.equal(cell.speedMultiplier, 1);
  sim.applySettings({ ...sim.settings, accelerationCooldown: 5 });
  sim.move(cell, [enemy], dt);
  assert.equal(cell.accelerationCount, 2);
  assert.equal(cell.accelerationKind, 'fleeing');
  const end = cell.accelerationEnd;
  sim.applySettings({ ...sim.settings, accelerationCooldown: 40 });
  sim.time = end + 39.9;
  sim.move(cell, [enemy], dt);
  assert.equal(cell.accelerationCount, 2);
  sim.time = end + 40;
  sim.move(cell, [enemy], dt);
  assert.equal(cell.accelerationCount, 3);
});

test('disabling bursts lets an active acceleration ease out and prevents new ones', () => {
  const { sim, cell, move } = pursuit();
  move();
  sim.time = 1;
  move();
  const factor = cell.speedMultiplier;
  sim.applySettings({ ...sim.settings, accelerationEnabled: false });
  move();
  assert.equal(cell.speedMultiplier, factor, 'the toggle must not abruptly drop an active burst');
  sim.time = 4;
  move();
  assert.equal(cell.speedMultiplier, 1);
  sim.time = 100;
  move();
  assert.equal(cell.accelerationCount, 1);
  sim.applySettings({ ...sim.settings, accelerationEnabled: true });
  move();
  assert.equal(cell.accelerationCount, 2);
});

test('escape takes priority, mates burst on approach, and newborns cannot trigger attack bursts', () => {
  const sim = world();
  const cell = sim.addCell({ level: 2, x: 800, y: 700, angle: 0 });
  const mate = sim.addCell({ level: 2, x: 900, y: 700 });
  const enemy = sim.addCell({ level: 3, x: 800, y: 760 });
  sim.move(cell, [mate, enemy], dt);
  assert.equal(cell.accelerationKind, 'fleeing');
  const court = world();
  const a = court.addCell({ x: 800, y: 700, angle: 0 });
  const b = court.addCell({ x: 1080, y: 700 });
  court.move(a, [b], dt);
  assert.equal(a.accelerationCount, 0, 'distant mating pursuit should wait for the approach range');
  b.x = 950;
  court.move(a, [b], dt);
  assert.equal(a.accelerationKind, 'seeking');
  const protectedWorld = world({ newbornMaturityPeriod: 5 });
  const newborn = protectedWorld.addCell({ level: 5, generation: 1, x: 800, y: 700 });
  const prey = protectedWorld.addCell({ level: 1, x: 900, y: 700 });
  protectedWorld.move(newborn, [prey], dt);
  assert.equal(newborn.accelerationCount, 0);
  protectedWorld.time = 6;
  protectedWorld.move(newborn, [prey], dt);
  assert.equal(newborn.accelerationKind, 'chasing');
});

test('wandering bursts have a random wait as well as the shared cooldown', () => {
  const sim = world();
  const cell = sim.addCell({ x: 800, y: 700, angle: 0 });
  sim.time = cell.randomAccelerationDelay - 0.01;
  sim.move(cell, [], dt);
  assert.equal(cell.accelerationCount, 0);
  sim.time += 0.01;
  sim.move(cell, [], dt);
  assert.equal(cell.accelerationKind, 'wandering');
  assert.equal(cell.accelerationCount, 1);
  const readyAt = cell.accelerationEnd + sim.settings.accelerationCooldown;
  sim.time = readyAt;
  sim.move(cell, [], dt);
  assert.equal(cell.accelerationCount, 1);
  sim.time = readyAt + cell.randomAccelerationDelay;
  sim.move(cell, [], dt);
  assert.equal(cell.accelerationCount, 2);
});

test('boosted mating partners still reach contact when only one can accelerate', () => {
  const sim = world({ maxCells: 3, birthChance: 1, upgradeChance: 0, accelerationMultiplier: 3 });
  const a = sim.addCell({ x: 980, y: 700, angle: -Math.PI / 2 });
  const b = sim.addCell({ x: 1020, y: 700, angle: Math.PI / 2 });
  b.accelerationCount = 1; b.accelerationStart = -4; b.accelerationEnd = -2;
  for (let step = 0; step < 300 && !sim.stats.births; step++) {
    sim.step(dt);
    assertSeparated(sim);
  }
  assert.equal(sim.stats.births, 1);
  assert.equal(a.accelerationCount, 1);
  assert.equal(b.accelerationCount, 1);
  assert.equal(a.speed, sim.settings.baseSpeed);
});

test('bursts cannot add tunnelling risk to already fast tiny bodies', () => {
  const { sim, cell, move } = pursuit({ baseSpeed: 200, baseRadius: 2, accelerationMultiplier: 3 });
  move();
  sim.time = (cell.accelerationStart + cell.accelerationEnd) / 2;
  move();
  assert.ok(cell.speedMultiplier > 1);
  assert.ok(cell.currentSpeed <= Math.max(cell.speed, cell.radius / dt));
});

test('burst envelopes pause with scene time and remain equal across fixed-step playback batching', () => {
  const make = () => {
    const sim = world({ visionDistance: 1000 });
    sim.addCell({ level: 1, x: 1000, y: 700, angle: 0 });
    sim.addCell({ level: 2, x: 800, y: 700, angle: 0 });
    return sim;
  };
  const a = make(), b = make();
  a.step(1);
  for (let i = 0; i < 60; i++) b.step(dt);
  const snapshot = sim => sim.cells.map(cell => [cell.x, cell.y, cell.speedMultiplier, cell.currentSpeed, cell.accelerationCount, cell.accelerationEnd]);
  assert.deepEqual(snapshot(a), snapshot(b));
  const before = snapshot(a);
  a.step(0);
  assert.deepEqual(snapshot(a), before);
});

test('seeded bursts vary strength and duration within the editable limits', () => {
  let seed = 37;
  const sim = world({}, () => { seed = Math.imul(seed, 1664525) + 1013904223 | 0; return (seed >>> 0) / 4294967296; });
  const peaks = new Set(), durations = new Set();
  for (let index = 0; index < 12; index++) {
    const cell = sim.addCell({ level: 3, x: 200 + index * 80, y: 500, angle: 0 });
    sim.move(cell, [{ id: 9999, level: 1, x: cell.x + 100, y: cell.y, radius: 7 }], dt);
    peaks.add(cell.accelerationPeak);
    const duration = cell.accelerationEnd - cell.accelerationStart;
    durations.add(duration);
    assert.ok(cell.accelerationPeak > 1 && cell.accelerationPeak <= sim.settings.accelerationMultiplier);
    assert.ok(duration >= sim.settings.accelerationDuration * 0.75 && duration <= sim.settings.accelerationDuration * 1.25);
  }
  assert.ok(peaks.size > 1);
  assert.ok(durations.size > 1);
});

test('an escaping prey can leave a protected newborn and combat still requires eligible contact', () => {
  const sim = world({ newbornMaturityPeriod: 0.25, baseSpeed: 5, speedDecay: 1, combatFailChance: 0, downgradeChance: 0 });
  const newborn = sim.addCell({ level: 3, generation: 1, x: 900, y: 700, angle: 0 });
  const prey = sim.addCell({ level: 1, x: 900 + newborn.radius + 7, y: 700, angle: 0 });
  sim.step(0.2);
  assert.equal(sim.canKill(newborn), false);
  assert.ok(sim.cells.includes(prey));
  assert.equal(sim.stats.fights, 0);
  assert.equal(prey.accelerationKind, 'fleeing');
  sim.time = 0.3;
  prey.x = newborn.x + newborn.radius + prey.radius;
  prey.y = newborn.y;
  sim.step(dt);
  assert.equal(sim.canKill(newborn), true);
  assert.ok(!sim.cells.includes(prey), 'a new actual contact is resolved once the newborn becomes eligible');
});
