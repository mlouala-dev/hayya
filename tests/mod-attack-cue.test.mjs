import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';

function world(settings = {}) {
  const sim = new Simulation(1000, 700, {
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    initialCells: 1, maxCells: 20, autoRestart: false,
    newbornMaturityPeriod: 5, combatFailChance: 0, downgradeChance: 1,
    birthChance: 0, ...settings,
  }, () => 0.5);
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
  sim.time = 10;
  return sim;
}

function pair(sim, a = {}, b = {}) {
  const first = sim.addCell({ level: 4, x: 400, y: 350, ...a });
  const second = sim.addCell({ level: 2, x: 800, y: 350, ...b });
  second.x = first.x + first.radius + second.radius; second.y = first.y;
  return [first, second];
}

test('actual combat timestamps only attackers and continuous contact cannot restart the cue', () => {
  const sim = world(), [superior, inferior] = pair(sim);
  let rolls = 0; sim.random = () => { rolls++; return 0.5; };
  sim.resolveContacts();
  assert.equal(superior.attackedAt, 10); assert.equal(inferior.attackedAt, undefined);
  assert.equal(inferior.level, 1); assert.equal(superior.experience, 1);
  assert.equal(rolls, 2, 'the visual cue adds no random draws');
  sim.time = 10.25; sim.resolveContacts();
  assert.equal(superior.attackedAt, 10); assert.equal(rolls, 2);
});

test('a successful counterattack timestamps both attempts and rival duels timestamp eligible rivals', () => {
  const counter = world({ combatFailChance: 1 }), [superior, inferior] = pair(counter);
  counter.resolveContacts();
  assert.equal(superior.attackedAt, 10); assert.equal(inferior.attackedAt, 10);
  assert.equal(inferior.experience, 1);
  const duel = world({ factionMode: true }), [a, b] = pair(duel, { level: 4, factionId: 0 }, { level: 4, factionId: 1 });
  duel.resolveContacts();
  assert.equal(a.attackedAt, 10); assert.equal(b.attackedAt, 10);
  assert.equal(duel.stats.fights, 1);
});

test('mating and maturity-blocked encounters do not create attack cues', () => {
  const mating = world(), parents = pair(mating, { level: 3 }, { level: 3 });
  mating.resolveContacts();
  assert.ok(parents.every(cell => cell.attackedAt === undefined));
  const protectedWorld = world(), protectedPair = pair(protectedWorld, { generation: 1 }, { generation: 1 });
  protectedWorld.resolveContacts();
  assert.equal(protectedWorld.stats.fights, 0);
  assert.ok(protectedPair.every(cell => cell.attackedAt === undefined));
  const duel = world({ factionMode: true });
  const [adult, young] = pair(duel, { level: 4, factionId: 0 }, { level: 4, factionId: 1, generation: 1 });
  duel.resolveContacts();
  assert.equal(adult.attackedAt, 10); assert.equal(young.attackedAt, undefined);
});
