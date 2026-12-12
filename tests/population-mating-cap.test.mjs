import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';

function world(edits = {}) {
  const sim = new Simulation(1400, 900, {
    initialCells: 1, maxCells: 20, autoRestart: false, restartDelay: 60,
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    birthChance: 1, upgradeChance: 0, reproductionCooldown: 5,
    combatFailChance: 0, downgradeChance: 0,
    accelerationEnabled: false, wanderStrength: 0, boundaryStrength: 0,
    boundaryDistance: 0, baseSpeed: 5, speedDecay: 1,
    visionDistance: 1200, visionDecay: 1, memoryStrength: 1,
    factionCount: 2, ...edits,
  }, () => 0.5);
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
  return sim;
}

function pair(sim, x = 350, y = 400) {
  const a = sim.addCell({ level: 2, factionId: 0, x, y, angle: Math.PI / 2 });
  const b = sim.addCell({ level: sim.settings.factionMode ? 8 : 2,
    factionId: 0, x: x + 150, y, angle: -Math.PI / 2 });
  return [a, b];
}

function touch(a, b) { b.x = a.x + a.radius + b.radius; b.y = a.y; }

test('the population cap suspends direct and cached mating pursuit in both modes and live limit edits reopen it', () => {
  for (const factionMode of [false, true]) {
    const sim = world({ factionMode, maxCells: 3 });
    const [a, b] = pair(sim);
    sim.visionGrid.build(sim.cells, sim.width, sim.height, 160);
    sim.sense(a);
    assert.equal(a.friend, b);
    sim.move(a, null, 0.05);
    assert.equal(a.state, 'seeking');
    sim.applySettings({ ...sim.settings, maxCells: 2 });
    assert.equal(sim.canPartner(a, b), false);
    sim.move(a, null, 0.05);
    assert.equal(a.state, 'wandering', 'a cached friend must no longer cause a mating orbit');
    assert.equal(a.targetId, null);
    sim.move(a, [b], 0.05);
    assert.equal(a.state, 'wandering', 'explicit/direct target selection respects the same limit');
    sim.sense(a);
    assert.equal(a.friend, null, 'sensing must not keep choosing a currently unusable mate');
    sim.applySettings({ ...sim.settings, maxCells: 3 });
    sim.sense(a);
    sim.move(a, null, 0.05);
    assert.equal(a.state, 'seeking');
    assert.equal(a.targetId, b.id);
    assert.equal(a.cooldown, 0); assert.equal(b.cooldown, 0);
    sim.addCell({ level: 10, factionId: 1, x: 1100, y: 700 });
    sim.applySettings({ ...sim.settings, maxCells: 2 });
    assert.equal(sim.cells.length, 3, 'lowering the cap does not remove existing life');
    sim.move(a, [b], 0.05);
    assert.equal(a.state, 'wandering', 'populations already above a lowered limit remain blocked too');
  }
});

test('a full touching population does not attempt reproduction or consume cooldown, random rolls or departure state', () => {
  for (const factionMode of [false, true]) {
    const sim = world({ factionMode, maxCells: 2 }), [a, b] = pair(sim);
    touch(a, b);
    sim.random = () => { throw Error('a population-blocked mating contact must not roll'); };
    for (let pass = 0; pass < 4; pass++) sim.resolveContacts();
    assert.equal(sim.stats.births, 0); assert.equal(sim.stats.fights, 0);
    assert.equal(a.cooldown, 0); assert.equal(b.cooldown, 0);
    assert.deepEqual([a.state, b.state], ['wandering', 'wandering']);
    assert.equal(sim.contacts.size, 0, 'capacity blocking must leave no contact latch');
    sim.applySettings({ ...sim.settings, maxCells: 3 });
    sim.random = () => 0;
    sim.resolveContacts();
    assert.equal(sim.stats.births, 1, 'continuous contact becomes eligible once a slot opens');
    assert.equal(a.cooldown, 5); assert.equal(b.cooldown, 5);
  }
});

test('observed and imported friend-memory guides stop at capacity and resume without new observations', () => {
  for (const factionMode of [false, true]) for (const observed of [false, true]) {
    const sim = world({ factionMode, maxCells: 3 }), [a, b] = pair(sim);
    if (observed) sim.observe(a, [b]);
    else a.memory.push({ kind: 'friend', level: b.level, factionId: b.factionId,
      sourceId: b.id, x: b.x, y: b.y, seenAt: sim.time, _strength: 1 });
    sim.selectMemoryGuide(a);
    assert.equal(a.memoryGuide?.sourceId, b.id);
    a.nextMemoryGuide = sim.time + 10;
    const historyVersion = a.memory.version;
    const filler = sim.addCell({ level: 10, factionId: 1, x: 1100, y: 700 });
    sim.move(a, [], 0.05);
    assert.equal(a.state, 'wandering');
    assert.equal(a.memoryGuide, null, 'the pre-cap positive guide must not keep attracting the cell');
    sim.selectMemoryGuide(a);
    sim.selectMemoryGuide(a);
    assert.equal(a.memoryGuide, null);
    sim.kill(filler);
    sim.move(a, [], 0.05);
    assert.equal(a.state, 'remembering');
    assert.equal(a.memoryGuide?.sourceId, b.id, 'negative capacity decisions must reopen when a cell dies');
    assert.equal(a.memory.version, historyVersion, 'capacity transitions do not rewrite observation history');
  }
});

test('a queued newborn reserves the final slot before later touching pairs can attempt mating', () => {
  for (const factionMode of [false, true]) {
    const sim = world({ factionMode, maxCells: 5 });
    const [a, b] = pair(sim, 300, 300), [c, d] = pair(sim, 950, 600);
    touch(a, b); touch(c, d);
    sim.random = () => 0;
    sim.resolveContacts();
    assert.equal(sim.cells.length, 5); assert.equal(sim.stats.births, 1);
    assert.equal(a.cooldown, 5); assert.equal(b.cooldown, 5);
    assert.equal(c.cooldown, 0); assert.equal(d.cooldown, 0);
    assert.deepEqual([c.state, d.state], ['wandering', 'wandering']);
    assert.equal(sim.cells.filter(cell => cell.generation > 0).length, 1);
  }
});

test('a death frees capacity before the dead object is compacted from the contact batch', () => {
  for (const factionMode of [false, true]) {
    const sim = world({ factionMode, maxCells: 3 }), [a, b] = pair(sim);
    const filler = sim.addCell({ level: 10, factionId: 1, x: 1100, y: 700 });
    touch(a, b);
    sim.random = () => 0;
    sim.resolveContacts();
    assert.equal(sim.stats.births, 0);
    sim.kill(filler);
    assert.equal(sim.cells.length, 3, 'the logical corpse still occupies an un-compacted array slot');
    sim.resolveContacts();
    assert.equal(sim.stats.births, 1);
    assert.equal(sim.cells.filter(cell => cell.alive).length, 3);
    assert.equal(sim.cells.includes(filler), false);
  }
});

test('flushed newborns are not counted again when a completed batch still leaves a free slot', () => {
  for (const factionMode of [false, true]) {
    const sim = world({ factionMode, maxCells: 4 }), [a, b] = pair(sim);
    touch(a, b); sim.random = () => 0;
    sim.resolveContacts();
    assert.equal(sim.stats.births, 1); assert.equal(sim.cells.length, 3);
    a.cooldown = b.cooldown = 0;
    assert.equal(sim.canPartner(a, b), true, 'the now-living child must not also reserve a second slot');
    const child = sim.cells.find(cell => cell.generation > 0);
    child.x = 1100; child.y = 700;
    touch(a, b);
    sim.resolveContacts();
    assert.equal(sim.stats.births, 2); assert.equal(sim.cells.length, 4);
    assert.equal(sim.canReproduce(a), false);
  }
});

test('a full scene still permits fleeing, hunting and enemy contact combat', () => {
  for (const factionMode of [false, true]) {
    const sim = world({ factionMode, maxCells: 2 });
    const hunter = sim.addCell({ level: 5, factionId: 0, x: 500, y: 400, angle: 0 });
    const prey = sim.addCell({ level: 2, factionId: 1, x: 650, y: 400, angle: 0 });
    sim.move(hunter, [prey], 0.05); sim.move(prey, [hunter], 0.05);
    assert.equal(hunter.state, 'chasing'); assert.equal(prey.state, 'fleeing');
    touch(hunter, prey); sim.random = () => 0;
    sim.resolveContacts();
    assert.equal(sim.stats.fights, 1); assert.equal(sim.stats.meals, 1);
    assert.equal(prey.alive, false); assert.equal(sim.stats.births, 0);
  }
});
