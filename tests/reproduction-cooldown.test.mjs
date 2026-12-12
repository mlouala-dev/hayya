import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';

function world(settings = {}) {
  const sim = new Simulation(1000, 700, {
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100, initialCells: 1, maxCells: 20, autoRestart: false,
    birthChance: 1, upgradeChance: 0, reproductionCooldown: 5,
    accelerationEnabled: false, baseRadius: 7, baseSpeed: 5, speedDecay: 1,
    boundaryDistance: 0, boundaryStrength: 0, wanderStrength: 0,
    memoryStrength: 0, ...settings,
  }, () => 0.5);
  sim.cells = [];
  sim.byId.clear();
  sim.contacts.clear();
  sim.pendingContacts = [];
  return sim;
}

function parents(sim) {
  const a = sim.addCell({ x: 300, y: 350, angle: 0 });
  const b = sim.addCell({ x: 314, y: 350, angle: Math.PI });
  sim.resolveContacts();
  return [a, b];
}

function meet(sim, parent, partner, side = 1) {
  partner.x = parent.x + side * (parent.radius + partner.radius);
  partner.y = parent.y;
  sim.resolveContacts();
}

function separate(sim, partner, y = 100) {
  partner.x = 800;
  partner.y = y;
  sim.resolveContacts();
}

test('both parents retain a global reproduction cooldown with multiple fresh partners', () => {
  for (const parentIndex of [0, 1]) {
    const sim = world();
    // An earlier ID exercises the case where the recovering parent is the
    // other contact participant; a later ID exercises the opposite order.
    const early = sim.addCell({ x: 800, y: 100, angle: 0 });
    const pair = parents(sim);
    assert.equal(sim.stats.births, 1);
    assert.ok(pair.every(cell => cell.cooldown === 5));
    const parent = pair[parentIndex];
    parent.x = 500;
    parent.y = 350;
    const later = sim.addCell({ x: 800, y: 200, angle: 0 });
    const latest = sim.addCell({ x: 800, y: 300, angle: 0 });
    for (const [index, partner] of [early, later, latest].entries()) {
      meet(sim, parent, partner, index % 2 ? -1 : 1);
      assert.equal(sim.stats.births, 1, 'changing partners must not bypass the parent cooldown');
      assert.equal(parent.cooldown, 5);
      assert.equal(partner.cooldown, 0, 'a blocked encounter must not consume the fresh partner cooldown');
      separate(sim, partner, 100 + index * 100);
    }
    assert.ok(pair.every(cell => cell.cooldown === 5));
  }
});

test('simultaneous neighbors and repeated contact passes cannot bypass a parent cooldown', () => {
  const sim = world();
  const parent = sim.addCell({ x: 500, y: 350, angle: 0 });
  const neighbors = [
    sim.addCell({ x: 514, y: 350, angle: Math.PI }),
    sim.addCell({ x: 486, y: 350, angle: 0 }),
    sim.addCell({ x: 500, y: 364, angle: -Math.PI / 2 }),
  ];
  sim.resolveContacts(sim.buildCollisionGrid(), sim.pendingContacts);
  assert.equal(sim.stats.births, 1, 'one parent may participate in at most one birth in the same pass');
  assert.equal(parent.cooldown, 5);
  assert.equal(neighbors.filter(cell => cell.cooldown > 0).length, 1);
  sim.resolveContacts(sim.buildCollisionGrid());
  sim.resolveContacts(sim.buildCollisionGrid(), sim.pendingContacts);
  sim.resolveContacts(sim.buildCollisionGrid());
  assert.equal(sim.stats.births, 1, 'pending and post-movement contact passes share the same parent cooldown');
  assert.equal(parent.cooldown, 5);
});

test('a parent can reproduce with another partner after scene-time expiry and a fresh contact', () => {
  for (const parentIndex of [0, 1]) {
    const sim = world({ reproductionCooldown: 1 });
    const incoming = sim.addCell({ x: 800, y: 350, angle: 0 });
    const pair = parents(sim);
    const parent = pair[parentIndex];
    assert.equal(sim.stats.births, 1);
    let away = 0;
    for (const cell of sim.cells) {
      cell.angle = 0;
      if (cell !== parent && cell !== incoming) {
        cell.x = 100;
        cell.y = 100 + away++ * 100;
      }
    }
    parent.x = 500;
    parent.y = 350;
    sim.step(0.75);
    assert.ok(parent.cooldown > 0);
    meet(sim, parent, incoming);
    assert.equal(sim.stats.births, 1);
    separate(sim, incoming, 350);
    sim.step(0.3);
    assert.equal(parent.cooldown, 0);
    assert.equal(sim.stats.births, 1);
    meet(sim, parent, incoming);
    assert.equal(sim.stats.births, 2, 'an expired cooldown must allow a new eligible partner encounter');
    assert.equal(parent.cooldown, 1);
    assert.equal(incoming.cooldown, 1);
  }
});

test('a failed reproduction attempt also applies its cooldown to every other partner', () => {
  for (const parentIndex of [0, 1]) {
    const sim = world({ birthChance: 0 });
    const early = sim.addCell({ x: 800, y: 100, angle: 0 });
    const pair = parents(sim);
    assert.equal(sim.stats.births, 0);
    assert.ok(pair.every(cell => cell.cooldown === 5));
    sim.applySettings({ ...sim.settings, birthChance: 1 });
    const parent = pair[parentIndex];
    parent.x = 500;
    parent.y = 350;
    const later = sim.addCell({ x: 800, y: 200, angle: 0 });
    meet(sim, parent, early);
    assert.equal(sim.stats.births, 0);
    separate(sim, early);
    meet(sim, parent, later, -1);
    assert.equal(sim.stats.births, 0, 'a different partner cannot bypass recovery from a failed attempt');
    assert.equal(parent.cooldown, 5);
    assert.equal(early.cooldown, 0);
    assert.equal(later.cooldown, 0);
  }
});
