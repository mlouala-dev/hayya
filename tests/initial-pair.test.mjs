import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';

function random(seed = 4812) {
  return () => {
    seed = Math.imul(seed, 1664525) + 1013904223 | 0;
    return (seed >>> 0) / 4294967296;
  };
}

const snapshot = sim => sim.cells.map(cell => ({
  id: cell.id, name: cell.name, level: cell.level,
  x: cell.x, y: cell.y, angle: cell.angle,
  phase: cell.phase, phase2: cell.phase2,
  radius: cell.radius, vision: cell.vision, speed: cell.speed,
  cooldown: cell.cooldown, generation: cell.generation, bornAt: cell.bornAt,
  randomAccelerationDelay: cell.randomAccelerationDelay,
}));

function checkBodies(sim) {
  assert.equal(sim.cells.length, 2);
  for (const cell of sim.cells) {
    assert.ok(sim.isPositionWalkable(cell), `cell ${cell.id} must fit outside terrain`);
    assert.ok([cell.x, cell.y, cell.radius, cell.vision].every(Number.isFinite));
  }
  const [a, b] = sim.cells;
  const distance = Math.hypot(a.x - b.x, a.y - b.y);
  assert.ok(distance >= a.radius + b.radius - 1e-5, 'founder bodies must remain separate');
  return { a, b, distance };
}

function checkPair(sim) {
  const { a, b, distance } = checkBodies(sim);
  assert.ok(distance > a.radius + b.radius + 1e-6, 'a fresh pair should approach rather than start touching');
  assert.ok(distance <= Math.min(a.vision, b.vision) + 1e-7, 'both founders must see their partner');
  assert.equal(sim.environment.isCorridorFree(a.x, a.y, b.x, b.y, Math.max(a.radius, b.radius)), true,
    'the initial approach must not cross an island or shore');
  for (const fraction of [0.25, 0.5, 0.75]) {
    assert.equal(sim.environment.isDiscFree(
      a.x + (b.x - a.x) * fraction, a.y + (b.y - a.y) * fraction, Math.max(a.radius, b.radius),
    ), true, 'intermediate approach discs must also fit outside terrain');
  }
  assert.ok(sim.cells.every(cell => cell.generation === 0 && cell.cooldown === 0 && sim.isMature(cell)));
  assert.equal(sim.stats.births, 0, 'initial placement is not itself a reproduction event');
}

test('two founders share mutual vision and a clear approach in seeded desktop and mobile terrain', () => {
  for (const mobile of [false, true]) for (const seed of [18, 53, 101, 303, 711]) {
    const sim = new Simulation(mobile ? 412 : 1600, mobile ? 892 : 900,
      { autoRestart: false }, random(seed), { mobile });
    checkPair(sim);
    assert.equal(sim.mobileEnvironment, mobile);
    assert.ok(sim.environment.obstacles.length > 0, 'exercise real terrain placement');
  }
});

test('manual and automatic scene renewal place a new mutually visible initial pair', () => {
  const sim = new Simulation(1000, 700, { restartDelay: 1, autoRestart: true }, random(20261025));
  checkPair(sim);
  for (let reset = 0; reset < 3; reset++) {
    const previousEnvironment = sim.environment;
    sim.reset();
    checkPair(sim);
    assert.notEqual(sim.environment, previousEnvironment);
    assert.equal(sim.time, 0);
  }
  const previousEnvironment = sim.environment;
  sim.cells.pop();
  sim.lonelySince = sim.time - sim.settings.restartDelay;
  sim.step(1 / 60);
  assert.notEqual(sim.environment, previousEnvironment);
  checkPair(sim);
});

test('starting levels use their actual level-dependent vision while level ten keeps its combat rule', () => {
  for (const [level, visionDistance] of [[1, 40], [5, 100], [9, 180], [10, 200]]) {
    const sim = new Simulation(900, 600, {
      startLevel: level, visionDistance, autoRestart: false,
    }, random(500 + level));
    checkPair(sim);
    for (const cell of sim.cells) {
      assert.equal(cell.level, level);
      assert.equal(cell.vision, visionDistance * sim.settings.visionDecay ** (level - 1));
      const levelRadius = sim.settings.baseRadius * sim.settings.radiusGrowth ** (level - 1);
      assert.ok(cell.radius >= levelRadius * 0.5 && cell.radius <= levelRadius * 1.5);
      assert.equal(sim.canReproduce(cell), level < 10);
    }
  }
});

test('small feasible viewports and short vision still receive a separated pair', () => {
  for (const seed of [7, 41, 93]) {
    const sim = new Simulation(96, 72, {
      minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
      visionDistance: 20, autoRestart: false,
    }, random(seed));
    checkPair(sim);
  }
});

test('impossible mutual vision preserves safe founders and their configured traits', () => {
  const sim = new Simulation(900, 600, {
    baseRadius: 24, radiusVariation: 0, visionDistance: 20, autoRestart: false,
  }, random(666));
  checkBodies(sim);
  const before = snapshot(sim);
  assert.equal(sim.positionInitialPair(), false);
  assert.deepEqual(snapshot(sim), before);
  assert.ok(sim.cells.every(cell => cell.radius === 24 && cell.vision === 20));
  assert.equal(sim.stats.births, 0);
});

test('larger starting populations retain ordinary seeded addCell placement and randomness', () => {
  for (const count of [3, 5]) {
    const settings = { initialCells: count, startLevel: 3, autoRestart: false };
    const full = new Simulation(1200, 800, settings, random(1942));
    const manual = new Simulation(1200, 800, { ...settings, initialCells: 1 }, random(1942));
    for (let i = 1; i < count; i++) manual.addCell({ level: settings.startLevel });
    assert.deepEqual(snapshot(full), snapshot(manual));
    assert.equal(full.cells.length, count);
  }
});

test('the initial pair targets each other through normal sensing and steering', () => {
  const sim = new Simulation(1000, 700, {
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    autoRestart: false, accelerationEnabled: false, wanderStrength: 0,
  }, random(73));
  const [a, b] = sim.cells;
  checkPair(sim);
  sim.step(1 / 60);
  assert.equal(a.friend, b);
  assert.equal(b.friend, a);
  assert.equal(a.targetId, b.id);
  assert.equal(b.targetId, a.id);
  assert.equal(a.state, 'seeking');
  assert.equal(b.state, 'seeking');
  assert.equal(sim.stats.births, 0);
});

test('initial proximity preserves the normal probability roll and both parent cooldowns', () => {
  for (const [roll, success] of [[0.49, true], [0.5, false]]) {
    const sim = new Simulation(1000, 700, {
      minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
      autoRestart: false, upgradeChance: 0,
    }, random(904));
    const [a, b] = sim.cells;
    assert.equal(sim.stats.births, 0);
    a.x = 400; a.y = 350;
    b.x = a.x + a.radius + b.radius; b.y = a.y;
    sim.random = () => roll;
    sim.resolveContacts();
    assert.equal(sim.stats.births, Number(success));
    assert.equal(sim.cells.length, success ? 3 : 2);
    assert.equal(a.cooldown, sim.settings.reproductionCooldown);
    assert.equal(b.cooldown, sim.settings.reproductionCooldown);
    assert.equal(sim.birthEchoes.length, Number(success));
  }
});
