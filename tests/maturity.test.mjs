import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';

function world(settings = {}) {
  const sim = new Simulation(1000, 700, {
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100, initialCells: 1, maxCells: 20, autoRestart: false,
    newbornMaturityPeriod: 5, reproductionCooldown: 5,
    birthChance: 1, upgradeChance: 0, accelerationEnabled: false,
    baseSpeed: 5, speedDecay: 1, boundaryDistance: 0,
    boundaryStrength: 0, wanderStrength: 0, memoryStrength: 0,
    ...settings,
  }, () => 0.5);
  sim.cells = [];
  sim.byId.clear();
  sim.contacts.clear();
  sim.pendingContacts = [];
  return sim;
}

function tangentPair(sim, first = {}, second = {}) {
  const a = sim.addCell({ x: 500, y: 350, angle: 0, ...first });
  const b = sim.addCell({ x: 800, y: 350, angle: 0, ...second });
  b.x = a.x + a.radius + b.radius;
  b.y = a.y;
  return [a, b];
}

test('immature newborns cannot reproduce with either contact ID order or another immature newborn', () => {
  for (const generations of [[1, 0], [0, 1], [1, 1]]) {
    const sim = world();
    const pair = tangentPair(sim, { generation: generations[0] }, { generation: generations[1] });
    sim.resolveContacts(sim.buildCollisionGrid(), sim.pendingContacts);
    sim.resolveContacts();
    assert.equal(sim.stats.births, 0);
    assert.equal(sim.cells.length, 2);
    assert.ok(pair.every(cell => cell.cooldown === 0), 'maturity must block the attempt independently of reproduction cooldown');
    assert.equal(sim.contacts.size, 0, 'an immature touch must not latch a reproduction encounter');
    assert.ok(pair.some(cell => !sim.isMature(cell)));
  }
});

test('live, explicit and cached partner selection reject immature cells and immature friend-memory seeking', () => {
  const sim = world();
  const adult = sim.addCell({ level: 2, x: 400, y: 350, angle: 0 });
  const young = sim.addCell({ level: 2, generation: 1, x: 500, y: 350, angle: 0 });
  sim.step(1 / 60);
  assert.equal(adult.friend, null);
  assert.equal(young.friend, null);
  for (const [cell, other] of [[adult, young], [young, adult]]) {
    sim.move(cell, [other], 1 / 60);
    assert.notEqual(cell.state, 'seeking');
    cell.friend = other;
    sim.move(cell, null, 1 / 60);
    assert.notEqual(cell.state, 'seeking', 'cached eligibility must be rechecked before movement');
  }
  sim.applySettings({ ...sim.settings, memoryStrength: 0.8 });
  young.memory.clear();
  young.memory.push({ x: young.x + 100, y: young.y, kind: 'friend', level: young.level, sourceId: adult.id, _strength: 1, seenAt: sim.time });
  sim.move(young, [], 1 / 60);
  assert.equal(young.memoryGuide, null);
  assert.notEqual(young.state, 'remembering', 'an immature cell must not seek a mate through memory');
});

test('a naturally born child stays unable to reproduce after its shorter reproduction cooldown expires', () => {
  const sim = world({ reproductionCooldown: 0.5, newbornMaturityPeriod: 5, visionDistance: 20, maxCells: 6 });
  const [a, b] = tangentPair(sim);
  sim.resolveContacts();
  const child = sim.cells.find(cell => cell.generation === 1);
  assert.ok(child);
  a.x = 100; a.y = 100;
  b.x = 100; b.y = 550;
  child.x = 500; child.y = 350; child.angle = 0;
  const mate = sim.addCell({ x: 800, y: 350, angle: 0 });
  sim.step(0.6);
  assert.equal(child.cooldown, 0);
  assert.equal(sim.isMature(child), false);
  assert.equal(sim.canReproduce(child), false);
  mate.x = child.x + child.radius + mate.radius;
  mate.y = child.y;
  sim.resolveContacts();
  assert.equal(sim.stats.births, 1);
  for (let step = 0; step < 4; step++) sim.step(1);
  sim.step(0.3);
  assert.equal(sim.isMature(child), false);
  assert.equal(sim.stats.births, 1);
  sim.step(0.2);
  assert.equal(sim.isMature(child), true);
  assert.equal(sim.stats.births, 2, 'continuous contact may reproduce once both independent requirements are met');
});

test('maturity expiry never clears a longer reproduction cooldown', () => {
  const sim = world({ newbornMaturityPeriod: 0.5 });
  const [young, adult] = tangentPair(sim, { generation: 1, cooldown: 3 });
  sim.step(0.6);
  assert.equal(sim.isMature(young), true);
  assert.equal(sim.canKill(young), true);
  assert.ok(young.cooldown > 2);
  assert.equal(sim.canReproduce(young), false);
  assert.equal(adult.cooldown, 0);
  assert.equal(sim.stats.births, 0);
  sim.step(1); sim.step(1); sim.step(0.5);
  assert.equal(sim.stats.births, 1, 'the ordinary cooldown must expire independently before mating');
});

test('continuous contact through near-simultaneous maturity and cooldown expiry is not stuck behind a latch', () => {
  const sim = world({ newbornMaturityPeriod: 0.1 });
  const [young] = tangentPair(sim, { generation: 1, cooldown: 0.1 });
  sim.step(0.09);
  assert.equal(sim.isMature(young), false);
  assert.equal(sim.stats.births, 0);
  assert.equal(sim.contacts.size, 0);
  sim.step(0.02);
  assert.equal(sim.isMature(young), true);
  assert.equal(sim.stats.births, 1, 'floating-point timer residue cannot leave the newly eligible pair permanently blocked');
});

test('founders and zero-period newborns are mature immediately while ordinary reproduction cooldown still applies', () => {
  const founders = world({ newbornMaturityPeriod: 60 });
  const adults = tangentPair(founders);
  assert.ok(adults.every(cell => founders.isMature(cell) && founders.canKill(cell) && founders.canReproduce(cell)));
  founders.resolveContacts();
  assert.equal(founders.stats.births, 1);
  const zero = world({ newbornMaturityPeriod: 0 });
  const newborns = tangentPair(zero, { generation: 1 }, { generation: 1 });
  assert.ok(newborns.every(cell => zero.isMature(cell) && zero.canKill(cell) && zero.canReproduce(cell)));
  zero.resolveContacts();
  assert.equal(zero.stats.births, 1);
  const child = zero.cells.find(cell => cell.generation === 2);
  assert.ok(child);
  assert.equal(zero.isMature(child), true);
  assert.equal(zero.canKill(child), true);
  assert.equal(zero.canReproduce(child), false, 'zero maturity does not remove the newborn reproduction cooldown');
});

test('live maturity edits use existing age for attack and reproduction without altering reproduction cooldown', () => {
  const sim = world({ newbornMaturityPeriod: 5 });
  const young = sim.addCell({ generation: 1, x: 500, y: 350 });
  sim.time = 2;
  const bornAt = young.bornAt;
  assert.equal(sim.canKill(young), false);
  assert.equal(sim.canReproduce(young), false);
  sim.applySettings({ ...sim.settings, newbornMaturityPeriod: 1 });
  assert.equal(young.bornAt, bornAt);
  assert.equal(sim.canKill(young), true);
  assert.equal(sim.canReproduce(young), true);
  young.cooldown = 2;
  sim.applySettings({ ...sim.settings, newbornMaturityPeriod: 0 });
  assert.equal(young.cooldown, 2);
  assert.equal(sim.canKill(young), true);
  assert.equal(sim.canReproduce(young), false);
  young.cooldown = 0;
  sim.applySettings({ ...sim.settings, newbornMaturityPeriod: 10 });
  assert.equal(young.bornAt, bornAt);
  assert.equal(sim.canKill(young), false);
  assert.equal(sim.canReproduce(young), false);
  const mate = sim.addCell({ x: 800, y: young.y });
  mate.x = young.x + young.radius + mate.radius;
  sim.resolveContacts();
  assert.equal(sim.stats.births, 0);
  sim.applySettings({ ...sim.settings, newbornMaturityPeriod: 1 });
  sim.resolveContacts();
  assert.equal(sim.stats.births, 1, 'a previously immature contact may be reconsidered after a live duration edit');
  assert.ok(mate.cooldown > 0);
});

test('maturity does not grant immunity and an immature newborn cannot counterkill a failed attacker', () => {
  const successful = world({ newbornMaturityPeriod: 5, combatFailChance: 0, downgradeChance: 0 });
  const [hunter, prey] = tangentPair(successful, { level: 3 }, { level: 1, generation: 1 });
  successful.resolveContacts();
  assert.equal(prey.alive, false);
  assert.equal(hunter.eaten, 1);
  const failed = world({ newbornMaturityPeriod: 5, combatFailChance: 1, downgradeChance: 0 });
  const [adult, young] = tangentPair(failed, { level: 2 }, { level: 1, generation: 1 });
  failed.resolveContacts();
  assert.equal(adult.alive, true);
  assert.equal(young.alive, true);
  assert.equal(young.eaten, 0);
  assert.equal(failed.stats.failedAttacks, 1);
});
