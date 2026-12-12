import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';
import { DEFAULT_SETTINGS } from '../web/settings.js';

const seededRandom = seed => () => { seed = Math.imul(seed, 1664525) + 1013904223 | 0; return (seed >>> 0) / 4294967296; };
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius;
const outward = (cell, partner) => Math.cos(cell.angle) * (cell.x - partner.x) + Math.sin(cell.angle) * (cell.y - partner.y);
const angleChange = (a, b) => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));

function world(settings = {}, seed = 1) {
  const sim = new Simulation(2000, 1200, {
    ...DEFAULT_SETTINGS, initialCells: 1, maxCells: 30, autoRestart: false, restartDelay: 60,
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    birthChance: 0, upgradeChance: 0, ...settings,
  }, seededRandom(seed));
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
  return sim;
}

function pair(sim, first = {}, second = {}) {
  const a = sim.addCell({ level: 1, factionId: 0, x: 980, y: 600, angle: 0, ...first });
  const b = sim.addCell({ level: 1, factionId: 0, x: 1500, y: 600, angle: Math.PI, ...second });
  b.x = a.x + a.radius + b.radius; b.y = a.y;
  return [a, b];
}

test('a failed reproduction makes both parents depart without new cell fields, histories or extra random draws', () => {
  const sim = world({ accelerationEnabled: false }), [a, b] = pair(sim);
  sim.buildCollisionGrid();
  const keys = [a, b].map(cell => Object.keys(cell).sort());
  const histories = [a.tail, a.memory, b.tail, b.memory];
  const angles = [a.angle, b.angle];
  let draws = 0; sim.random = () => { draws++; return 0.9; };
  sim.resolveContacts();
  assert.equal(draws, 1, 'the failed birth roll is the only randomness consumed');
  assert.equal(sim.stats.births, 0); assert.equal(sim.birthEchoes.length, 0);
  assert.equal(sim.contacts.size, 0);
  assert.deepEqual([a.cooldown, b.cooldown], [5, 5]);
  assert.deepEqual([a.state, b.state], ['departing', 'departing']);
  assert.deepEqual([a.targetId, b.targetId], [b.id, a.id]);
  assert.deepEqual([a.angle, b.angle], angles, 'failure does not snap either heading');
  assert.deepEqual(Object.keys(a).sort(), keys[0]); assert.deepEqual(Object.keys(b).sort(), keys[1]);
  assert.deepEqual([a.tail, a.memory, b.tail, b.memory], histories);
});

test('the original default high-level pair-lock fixtures separate and both head outward before cooldown expiry', () => {
  for (const [level, seed] of [[7, 3], [9, 1], [9, 4]]) {
    const sim = world({}, seed), [a, b] = pair(sim, { level }, { level });
    const random = sim.random;
    let chooseEncounter = true;
    sim.random = () => {
      if (chooseEncounter) { chooseEncounter = false; return 0.99; }
      return random();
    };
    sim.resolveContacts();
    sim.random = random;
    assert.equal(sim.stats.fights, 0, 'this fixture exercises failed reproduction after choosing that branch');
    sim.settings.birthChance = 1;
    let escaped = false;
    for (let step = 0; step < 300; step++) {
      const angles = [a.angle, b.angle];
      sim.step(1 / 60);
      for (const [i, cell] of [a, b].entries()) {
        assert.ok(angleChange(angles[i], cell.angle) <= Math.PI * cell.turnRate / 60 + 1e-9);
      }
      assert.ok(gap(a, b) >= -1e-5);
      if (gap(a, b) > 3 && outward(a, b) > 0 && outward(b, a) > 0) { escaped = true; break; }
    }
    assert.ok(escaped, `level ${level}, seed ${seed} must leave the old touching-pair lock`);
    assert.ok(a.cooldown > 0 && b.cooldown > 0);
    assert.equal(sim.stats.births, 0);
    assert.equal(sim.contacts.size, 0);
  }
});

test('different-level faction partners both turn outward even when the faster parent opens the gap first', () => {
  const sim = world({ factionMode: true, accelerationEnabled: false }), [a, b] = pair(sim, { level: 1 }, { level: 9 });
  sim.resolveContacts();
  let bothOutward = false;
  for (let i = 0; i < 300; i++) {
    sim.step(1 / 60);
    if (gap(a, b) > 3 && outward(a, b) > 0 && outward(b, a) > 0) { bothOutward = true; break; }
  }
  assert.ok(bothOutward, 'a slow-turning partner must not stop departing merely because the fast parent leaves');
  assert.equal(sim.stats.fights, 0); assert.equal(sim.stats.births, 0);
});

test('departure survives short cooldown retries while slow-turning parents finish separating', () => {
  const sim = world({ reproductionCooldown: 0.5, turnRate: 0.3, accelerationEnabled: false });
  const [a, b] = pair(sim, { level: 9 }, { level: 9 });
  sim.random = () => 0.99; // Choose reproduction, then fail its birth roll on every retry.
  sim.resolveContacts();
  let escaped = false;
  for (let i = 0; i < 900; i++) {
    sim.step(1 / 60);
    if (gap(a, b) > 3 && outward(a, b) > 0 && outward(b, a) > 0) { escaped = true; break; }
  }
  assert.ok(escaped, 'short recovery must not repeatedly restore mutual pursuit before the turn completes');
  assert.equal(sim.stats.fights, 0);
  assert.equal(sim.contacts.size, 0);
});

test('coincident failed parents get opposite outward directions with gradual turns', () => {
  const sim = world({ accelerationEnabled: false, boundaryStrength: 0 }), [a, b] = pair(sim);
  b.x = a.x; b.y = a.y; a.angle = b.angle = 0;
  sim.resolveContacts();
  const before = [a.angle, b.angle];
  sim.move(a, [], 1 / 60); sim.move(b, [], 1 / 60);
  for (const [i, cell] of [a, b].entries()) {
    assert.ok(Number.isFinite(cell.angle));
    assert.ok(angleChange(before[i], cell.angle) <= Math.PI * cell.turnRate / 60 + 1e-9);
  }
  assert.notEqual(a.angle, b.angle, 'atan2(0,0) must not send both failed parents in the same direction');
  for (let i = 0; i < 300 && gap(a, b) <= 3; i++) sim.step(1 / 60);
  assert.ok(gap(a, b) > 3);
});

test('a full population skips reproduction without departure or a birth random draw', () => {
  const sim = world({ maxCells: 2, birthChance: 1 }), [a, b] = pair(sim);
  let draws = 0; sim.random = () => { draws++; return 0; };
  sim.resolveContacts();
  assert.equal(draws, 0); assert.equal(sim.stats.births, 0);
  assert.deepEqual([a.state, b.state], ['wandering', 'wandering']);
  assert.deepEqual([a.cooldown, b.cooldown], [0, 0]);
  assert.equal(sim.contacts.size, 0); assert.equal(sim.birthEchoes.length, 0);
});

test('a rolled birth that cannot be placed still turns both unsuccessful parents away', () => {
  const sim = world({ birthChance: 1 }), [a, b] = pair(sim);
  const original = sim.addCell;
  sim.addCell = function(options) { return options.generation > 0 ? null : original.call(this, options); };
  sim.random = () => 0; sim.resolveContacts();
  assert.equal(sim.stats.births, 0); assert.equal(sim.birthEchoes.length, 0);
  assert.deepEqual([a.state, b.state], ['departing', 'departing']);
  assert.deepEqual([a.cooldown, b.cooldown], [5, 5]);
});

test('cooldown alone allows a successful retry while the same parents stay in contact', () => {
  const sim = world({ reproductionCooldown: 0.5, accelerationEnabled: false }), [a, b] = pair(sim);
  a.speed = b.speed = 0;
  sim.resolveContacts();
  assert.deepEqual([a.state, b.state], ['departing', 'departing']);
  sim.settings.birthChance = 1; sim.random = () => 0;
  sim.step(0.4); assert.equal(sim.stats.births, 0);
  sim.step(0.15);
  assert.equal(sim.stats.births, 1);
  assert.notEqual(a.state, 'departing'); assert.notEqual(b.state, 'departing');
  assert.equal(sim.contacts.size, 0);
});

test('a successful first birth does not request departure and retains normal cooldown and maturity', () => {
  const sim = world({ factionMode: true, birthChance: 1 }), [a, b] = pair(sim, { level: 2 }, { level: 8 });
  sim.random = () => 0; sim.resolveContacts();
  const child = sim.cells.find(cell => cell.generation === 1);
  assert.equal(child?.level, 5); assert.equal(child.factionId, 0);
  assert.notEqual(a.state, 'departing'); assert.notEqual(b.state, 'departing');
  assert.deepEqual([a.cooldown, b.cooldown, child.cooldown], [5, 5, 5]);
  assert.equal(sim.canReproduce(child), false); assert.equal(sim.contacts.size, 0);
});

test('blocked immature or recovering contacts do not request departure or consume birth randomness', () => {
  for (const blocked of [{ generation: 1 }, { cooldown: 2 }]) {
    const sim = world({ birthChance: 1 }), [a, b] = pair(sim, blocked);
    let draws = 0; sim.random = () => { draws++; return 0; };
    sim.resolveContacts();
    assert.equal(draws, 0); assert.equal(sim.stats.births, 0); assert.equal(sim.contacts.size, 0);
    assert.notEqual(a.state, 'departing'); assert.notEqual(b.state, 'departing');
    assert.equal(b.cooldown, 0);
  }
});

test('immediate danger overrides departure and a missing failed partner does not leave stale steering', () => {
  const danger = world({ memoryStrength: 0, accelerationEnabled: false }), [a, b] = pair(danger);
  danger.resolveContacts();
  const hunter = danger.addCell({ level: 10, x: a.x - 100, y: a.y });
  danger.move(a, [b, hunter], 1 / 60);
  assert.equal(a.state, 'fleeing'); assert.equal(a.targetId, hunter.id);
  const missing = world({ memoryStrength: 0, accelerationEnabled: false }), [c, d] = pair(missing);
  missing.resolveContacts(); missing.kill(d);
  missing.move(c, [], 1 / 60);
  assert.equal(c.state, 'wandering'); assert.equal(c.targetId, null);
});

test('failed-parent cooldown remains global and cannot be bypassed by a fresh partner', () => {
  const sim = world({ factionMode: true }), [a, b] = pair(sim, { level: 2 }, { level: 8 });
  sim.resolveContacts();
  const incoming = sim.addCell({ level: 5, factionId: 0, x: 1600, y: 900 });
  incoming.x = a.x - a.radius - incoming.radius; incoming.y = a.y;
  sim.settings.birthChance = 1; sim.random = () => 0; sim.resolveContacts();
  assert.equal(sim.stats.births, 0); assert.equal(incoming.cooldown, 0);
  assert.deepEqual([a.cooldown, b.cooldown], [5, 5]);
  assert.equal(a.targetId, b.id); assert.equal(b.targetId, a.id);
});

test('old reproduction contacts are discarded while combat latches remain through a downgrade', () => {
  const sim = world({ birthChance: 1 }), [a, b] = pair(sim);
  sim.contacts.set(`${a.id}:${b.id}`, { a, b });
  sim.random = () => 0; sim.resolveContacts();
  assert.equal(sim.stats.births, 1); assert.equal(sim.contacts.size, 0);
  const battle = world({ combatFailChance: 0, downgradeChance: 1 });
  const [hunter, prey] = pair(battle, { level: 5 }, { level: 3 });
  battle.random = () => 0; battle.resolveContacts();
  assert.equal(battle.stats.fights, 1); assert.equal(prey.level, 2);
  prey.x = hunter.x + hunter.radius + prey.radius; prey.y = hunter.y;
  battle.resolveContacts(); battle.resolveContacts();
  assert.equal(battle.stats.fights, 1); assert.equal(battle.contacts.size, 1);
  assert.equal(hunter.state, 'departing'); assert.equal(prey.state, 'departing');
});
