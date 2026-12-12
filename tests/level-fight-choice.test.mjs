import test from 'node:test';
import assert from 'node:assert/strict';
import * as simulation from '../web/sim.js';

const { Simulation } = simulation;

function random(seed = 3917) {
  return () => { seed = Math.imul(seed, 1664525) + 1013904223 | 0; return (seed >>> 0) / 4294967296; };
}

function world(settings = {}, seed = 3917) {
  const sim = new Simulation(1400, 900, {
    initialCells: 1, factionCount: 2, maxCells: 30,
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    autoRestart: false, restartDelay: 60,
    reproductionCooldown: 5, newbornMaturityPeriod: 5,
    birthChance: 1, upgradeChance: 0, downgradeChance: 0,
    combatFailChance: 0, accelerationEnabled: false,
    baseSpeed: 70, speedDecay: 1, baseRadius: 7, radiusGrowth: 1,
    turnRate: 8, orientationDecay: 1,
    boundaryDistance: 0, boundaryStrength: 0,
    wanderStrength: 0, memoryStrength: 0,
    visionDistance: 1500, visionDecay: 1,
    ...settings,
  }, random(seed));
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
  return sim;
}

function pair(sim, level = 9, first = {}, second = {}) {
  const a = sim.addCell({ level, factionId: 0, x: 500, y: 450, angle: 0, ...first });
  const b = sim.addCell({ level, factionId: 0, x: 900, y: 450, angle: Math.PI, ...second });
  b.x = a.x + a.radius + b.radius; b.y = a.y;
  return [a, b];
}

function rolls(sim, values) {
  let count = 0;
  sim.random = () => values[count++] ?? 0.5;
  return () => count;
}

function assertBodies(sim) {
  for (const cell of sim.cells) {
    assert.ok(Number.isFinite(cell.x) && Number.isFinite(cell.y) && Number.isFinite(cell.angle));
    assert.ok(sim.isPositionWalkable(cell));
    for (const other of sim.cells) if (cell.id < other.id)
      assert.ok(Math.hypot(cell.x - other.x, cell.y - other.y) >= cell.radius + other.radius - 1e-5,
        `cells ${cell.id}/${other.id} must remain separated`);
  }
}

test('same-level fight choice rises by twenty percentage points from level six through ten', () => {
  assert.equal(typeof simulation.sameLevelFightChance, 'function');
  assert.deepEqual(Array.from({ length: 10 }, (_, index) => simulation.sameLevelFightChance(index + 1)),
    [0, 0, 0, 0, 0, 0.2, 0.4, 0.6, 0.8, 1]);
});

test('eligible friendly encounters choose combat strictly below each level threshold and reproduction at the threshold', () => {
  for (const factionMode of [false, true]) for (const [level, chance] of [[6, 0.2], [7, 0.4], [8, 0.6], [9, 0.8]]) {
    for (const fight of [false, true]) {
      const sim = world({ factionMode }), [a, b] = pair(sim, level);
      const draws = rolls(sim, fight ? [chance - 1e-10, 0.25, 0.9] : [chance, 0.99]);
      sim.resolveContacts();
      assert.equal(sim.stats.fights, Number(fight), `level ${level}, faction=${factionMode}, fight=${fight}`);
      assert.equal(sim.stats.births, 0);
      assert.equal(draws(), fight ? 3 : 2, 'choose once, then use only the selected outcome rolls');
      assert.deepEqual([a.cooldown, b.cooldown], [5, 5]);
      if (fight) {
        assert.equal(a.alive, true); assert.equal(b.alive, false);
        assert.equal(a.experience, 1); assert.equal(a.eaten, 1);
        assert.equal(sim.stats.meals, 1); assert.equal(sim.stats.deaths, 1);
      } else {
        assert.ok(a.alive && b.alive);
        assert.deepEqual([a.state, b.state], ['departing', 'departing']);
      }
    }
  }
});

test('chosen friendly duels retain canonical fair winners in either contact traversal order', () => {
  for (const factionMode of [false, true]) for (const reverse of [false, true]) for (const coin of [0.25, 0.75]) {
    const sim = world({ factionMode, combatFailChance: 1 }), [a, b] = pair(sim);
    const winner = coin < 0.5 ? a : b, loser = winner === a ? b : a;
    const draws = rolls(sim, [0.1, coin, 0.99]);
    sim.resolveContacts(sim.buildCollisionGrid(), reverse ? [b, a] : [a, b]);
    assert.equal(draws(), 3); assert.equal(sim.stats.fights, 1);
    assert.equal(sim.stats.failedAttacks, 0);
    assert.equal(winner.experience, 1); assert.equal(winner.eaten, 1);
    assert.equal(loser.alive, false); assert.deepEqual(sim.cells, [winner]);
    assert.equal(sim.birthEchoes.length, 0);
  }
});

test('the reproduction branch retains its own level-specific birth chance and newborn rules', () => {
  for (const factionMode of [false, true]) {
    const sim = world({ factionMode }), [a, b] = pair(sim);
    rolls(sim, [0.8, 0.59, 0.99, 0.25]);
    sim.resolveContacts();
    const child = sim.cells.find(cell => cell.generation === 1);
    assert.ok(child); assert.equal(child.level, 9); assert.equal(child.experience, 0);
    assert.equal(sim.stats.births, 1); assert.equal(sim.stats.fights, 0);
    assert.equal(sim.birthEchoes.length, 1);
    assert.deepEqual([a.cooldown, b.cooldown, child.cooldown], [5, 5, 5]);
    assert.equal(sim.isMature(child), false);
    if (factionMode) assert.equal(child.factionId, 0);
  }
});

test('immature or personally recovering level-six through nine encounters consume no decision roll', () => {
  for (const factionMode of [false, true]) for (const level of [6, 9]) for (const blockedIndex of [0, 1]) {
    for (const reason of ['maturity', 'cooldown']) {
      const sim = world({ factionMode });
      const edits = reason === 'maturity' ? { generation: 1 } : { cooldown: 5 };
      const cells = pair(sim, level, blockedIndex === 0 ? edits : {}, blockedIndex === 1 ? edits : {});
      sim.random = () => { throw Error('an ineligible encounter must not roll the fight choice'); };
      for (let pass = 0; pass < 3; pass++) sim.resolveContacts();
      assert.equal(sim.stats.fights, 0); assert.equal(sim.stats.births, 0);
      assert.equal(sim.contacts.size, 0);
      assert.equal(cells[1 - blockedIndex].cooldown, 0);
      assert.equal(cells[blockedIndex].cooldown, reason === 'cooldown' ? 5 : 0);
    }
  }
});

test('a full population permits the fight choice while a reproduction choice consumes no birth roll', () => {
  for (const factionMode of [false, true]) for (const fight of [false, true]) {
    const sim = world({ factionMode, maxCells: 2 }), [a, b] = pair(sim);
    const draws = rolls(sim, fight ? [0.1, 0.25, 0.99] : [0.8]);
    sim.resolveContacts();
    assert.equal(sim.stats.fights, Number(fight)); assert.equal(sim.stats.births, 0);
    assert.deepEqual([a.cooldown, b.cooldown], [5, 5]);
    assert.equal(draws(), fight ? 3 : 1, 'capacity blocks only the birth roll');
    if (!fight) assert.deepEqual([a.state, b.state], ['departing', 'departing']);
    for (let pass = 0; pass < 5; pass++) sim.resolveContacts();
    assert.equal(draws(), fight ? 3 : 1, 'continuous contact cannot repeatedly roll the decision');
    assert.equal(sim.stats.fights, Number(fight));
  }
});

test('ready high-level peers pursue through direct, cached and sensed targeting even at capacity', () => {
  for (const factionMode of [false, true]) {
    const sim = world({ factionMode, maxCells: 2 }), [a, b] = pair(sim);
    b.x = 800;
    assert.equal(sim.canReproduce(a), false, 'the population still blocks an actual birth');
    sim.move(a, [b], 1 / 60, true);
    assert.equal(a.state, 'seeking'); assert.equal(a.targetId, b.id);
    sim.visionGrid.build(sim.cells, sim.width, sim.height, 160);
    sim.sense(a);
    assert.equal(a.friend, b);
    sim.move(a, null, 1 / 60, true);
    assert.equal(a.state, 'seeking'); assert.equal(a.targetId, b.id);
    a.cooldown = 5;
    sim.sense(a); assert.equal(a.friend, null);
    sim.move(a, [b], 1 / 60, true);
    assert.equal(a.state, 'wandering', 'a pending encounter cooldown still blocks seeking another roll');
  }
});

test('a chosen fight remains latched after downgrade even if the pair can now reproduce as mixed allies', () => {
  const sim = world({ factionMode: true, downgradeChance: 1 }), [a, b] = pair(sim, 9);
  let draws = 0;
  sim.random = () => [0.1, 0.25, 0.25][draws++] ?? 0.99;
  sim.resolveContacts();
  assert.equal(sim.stats.fights, 1); assert.equal(b.level, 8);
  assert.equal(sim.contacts.size, 1);
  a.cooldown = b.cooldown = 0;
  for (const cell of [a, b]) { cell.state = 'seeking'; cell.targetId = cell === a ? b.id : a.id; }
  sim.move(a, [b], 1 / 60, true);
  assert.equal(a.state, 'departing', 'a latched friend target still needs real separation');
  for (let pass = 0; pass < 4; pass++) sim.resolveContacts();
  assert.equal(draws, 3, 'reclassifying to mixed mates must not bypass the old combat latch');
  assert.equal(sim.stats.fights, 1); assert.equal(sim.stats.births, 0);
});

test('level-ten allies always duel before the showdown while guaranteed branches add no fight-choice roll', () => {
  const sim = world({ factionMode: true }), [a, b] = pair(sim, 10);
  sim.addCell({ level: 1, factionId: 0, x: 1200, y: 700 });
  sim.visionGrid.build(sim.cells, sim.width, sim.height, 160);
  sim.sense(a); assert.equal(a.prey, b);
  assert.equal(sim.memoryKind(a, b.level, b.factionId), 'enemy');
  const draws = rolls(sim, [0.25, 0.99]);
  sim.resolveContacts();
  assert.equal(sim.finalShowdown, false);
  assert.equal(draws(), 2, 'a certain duel uses only winner and defeat rolls');
  assert.equal(sim.stats.fights, 1); assert.equal(b.alive, false);

  const low = world({ birthChance: 0 }); pair(low, 5);
  const lowDraws = rolls(low, [0.99]); low.resolveContacts();
  assert.equal(lowDraws(), 1, 'zero fight odds preserve the existing single birth roll');
  assert.equal(low.stats.fights, 0);
});

test('mixed-level faction partners retain their existing reproduction rule without a fight-choice draw', () => {
  const sim = world({ factionMode: true, birthChance: 0 });
  const [a, b] = pair(sim, 6, {}, { level: 8 });
  const draws = rolls(sim, [0.1]);
  sim.resolveContacts();
  assert.equal(draws(), 1, 'the midpoint is integral, so only the ordinary birth roll is needed');
  assert.equal(sim.stats.fights, 0); assert.equal(sim.stats.births, 0);
  assert.deepEqual([a.cooldown, b.cooldown], [5, 5]);
});

test('seeded crowded level-nine peers continue to fight and reduce a capped population', () => {
  for (const factionMode of [false, true]) for (const seed of [3917, 8021]) {
    const sim = world({ factionMode, maxCells: 12, birthChance: 0, reproductionCooldown: 0.5,
      downgradeChance: 0, wanderStrength: 0.1 }, seed);
    for (let index = 0; index < 12; index++) {
      const angle = index * Math.PI / 6;
      assert.ok(sim.addCell({ level: 9, factionId: 0, x: 700 + Math.cos(angle) * 100,
        y: 450 + Math.sin(angle) * 100, angle: angle + Math.PI }));
    }
    const finalCohort = factionMode ? 2 : 1;
    for (let tick = 0; tick < 3600 && sim.cells.length > finalCohort; tick++) {
      sim.step(1 / 60);
      if (tick % 60 === 0) assertBodies(sim);
    }
    assert.equal(sim.finalShowdown, false);
    assert.ok(sim.cells.length <= 3, `seed ${seed}, faction=${factionMode}: crowded peers must not stay packed`);
    assert.ok(sim.stats.fights >= 9);
    assert.equal(sim.stats.births, 0);
    assertBodies(sim);
  }
});
