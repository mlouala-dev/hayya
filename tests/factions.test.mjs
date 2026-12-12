import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';

function random(seed = 3917) {
  return () => { seed = Math.imul(seed, 1664525) + 1013904223 | 0; return (seed >>> 0) / 4294967296; };
}

function world(settings = {}) {
  const sim = new Simulation(1000, 700, {
    factionMode: true, factionCount: 2, initialCells: 2, maxCells: 30,
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    autoRestart: false, restartDelay: 60, birthChance: 1, upgradeChance: 0,
    reproductionCooldown: 5, newbornMaturityPeriod: 5,
    combatFailChance: 0, downgradeChance: 0, accelerationEnabled: false,
    baseSpeed: 5, speedDecay: 1, boundaryDistance: 0, boundaryStrength: 0,
    wanderStrength: 0, memoryStrength: 0, visionDistance: 1000, visionDecay: 1,
    ...settings,
  }, random());
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
  return sim;
}

function pair(sim, first = {}, second = {}) {
  const a = sim.addCell({ factionId: 0, level: 1, x: 400, y: 350, angle: 0, ...first });
  const b = sim.addCell({ factionId: 1, level: 1, x: 750, y: 350, angle: Math.PI, ...second });
  b.x = a.x + a.radius + b.radius; b.y = a.y;
  return [a, b];
}

function assertBodies(sim) {
  for (const a of sim.cells) {
    assert.ok(sim.isPositionWalkable(a), `cell ${a.id} must stay outside terrain`);
    for (const b of sim.cells) if (a.id < b.id)
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.radius + b.radius - 1e-5, `cells ${a.id}/${b.id} overlap`);
  }
}

test('faction rounds start two nearby safe founders per configured team on desktop and mobile', () => {
  for (const mobile of [false, true]) for (const factionCount of [2, 4, 8]) {
    const sim = new Simulation(1600, 1000, { factionMode: true, factionCount, initialCells: 2 }, random(100 + factionCount), { mobile });
    assert.equal(sim.cells.length, factionCount * 2);
    assert.deepEqual([...sim.getFactionPopulations()], Array(factionCount).fill(2));
    const buffer = sim.getFactionPopulations();
    assert.equal(sim.getFactionPopulations(), buffer, 'population reads reuse storage');
    for (let factionId = 0; factionId < factionCount; factionId++) {
      const [a, b] = sim.cells.filter(cell => cell.factionId === factionId);
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) <= Math.min(a.vision, b.vision));
      assert.ok(sim.environment.isCorridorFree(a.x, a.y, b.x, b.y, Math.max(a.radius, b.radius)));
      assert.equal(a.generation, 0); assert.equal(b.generation, 0);
    }
    assertBodies(sim);
  }
});

test('mixed level-ten allies stay neutral while lower-level cells remain outside a final showdown', () => {
  for (const levels of [[9, 10], [10, 1]]) {
    const sim = world(), [a, b] = pair(sim, { level: levels[0] }, { level: levels[1], factionId: 0 });
    sim.addCell({ level: 1, factionId: 0, x: 900, y: 600 });
    sim.random = () => 0;
    sim.resolveContacts();
    assert.equal(sim.finalShowdown, false);
    assert.equal(sim.stats.fights, 0); assert.equal(sim.stats.births, 0);
    assert.equal(sim.stats.meals, 0); assert.equal(sim.stats.deaths, 0);
    assert.ok(a.alive && b.alive);
    assert.equal(sim.isThreat(a, b), false); assert.equal(sim.isPrey(a, b), false);
    assert.equal(a.cooldown, 0); assert.equal(b.cooldown, 0);
  }
});

test('equal level-ten allies always duel even while lower-level cells keep the final showdown inactive', () => {
  for (const coin of [0.25, 0.75]) {
    const sim = world(), [a, b] = pair(sim, { level: 10 }, { level: 10, factionId: 0 });
    const lower = sim.addCell({ level: 1, factionId: 0, x: 900, y: 600 });
    const winner = coin < 0.5 ? a : b, loser = winner === a ? b : a;
    assert.equal(sim.isPrey(a, b), true);
    assert.equal(sim.memoryKind(a, 10, 0), 'enemy');
    assert.equal(sim.canPartner(a, b), false);
    sim.random = () => coin; sim.resolveContacts();
    assert.equal(sim.finalShowdown, false);
    assert.equal(sim.stats.fights, 1); assert.equal(sim.stats.births, 0);
    assert.equal(sim.stats.meals, 1); assert.equal(sim.stats.deaths, 1);
    assert.equal(loser.alive, false); assert.deepEqual(sim.cells, [winner, lower]);
    assert.equal(winner.cooldown, 0);
  }
});

test('eligible allied parents keep their faction, level chance, maturity and global recovery', () => {
  const sim = world({ birthChance: 0.5, upgradeChance: 1 }), [a, b] = pair(sim, { factionId: 1 }, { factionId: 1 });
  sim.random = () => 0.49;
  sim.resolveContacts();
  const newborn = sim.cells.find(cell => cell.generation === 1);
  assert.ok(newborn); assert.equal(newborn.factionId, 1); assert.equal(newborn.level, 2);
  assert.equal(sim.birthEchoes.at(0).factionId, 1);
  assert.equal(sim.stats.fights, 0); assert.equal(sim.stats.births, 1);
  assert.equal(a.cooldown, 5); assert.equal(b.cooldown, 5); assert.equal(newborn.cooldown, 5);
  assert.equal(sim.canReproduce(newborn), false); assert.equal(sim.canKill(newborn), false);
  const failed = world({ birthChance: 0.5 }); pair(failed, {}, { factionId: 0 });
  failed.random = () => 0.5; failed.resolveContacts();
  assert.equal(failed.stats.births, 0); assert.ok(failed.cells.every(cell => cell.cooldown === 5));
});

test('equal-level enemies duel fairly at every level rather than reproducing, independent of traversal', () => {
  for (const level of [1, 4, 10]) for (const coin of [0.25, 0.75]) for (const reverse of [false, true]) {
    const sim = world({ upgradeChance: 1 }), [a, b] = pair(sim, { level }, { level });
    const winner = coin < 0.5 ? a : b, loser = winner === a ? b : a;
    sim.random = () => coin;
    sim.resolveContacts(sim.buildCollisionGrid(), reverse ? [b, a] : [a, b]);
    assert.equal(sim.stats.fights, 1); assert.equal(sim.stats.births, 0);
    assert.equal(sim.stats.meals, 1); assert.equal(winner.experience, 1);
    assert.equal(winner.cooldown, 0); assert.equal(loser.alive, false);
    assert.equal(sim.corpses[0].factionId, loser.factionId);
    assert.equal(sim.birthEchoes.length, 0);
  }
});

test('enemy equal-level newborn protection gates attacks and expiry rechecks an unlatched touch', () => {
  const sim = world(), [a, b] = pair(sim, { generation: 1, cooldown: 60 }, { generation: 1, cooldown: 60 });
  sim.random = () => 0.25;
  sim.resolveContacts();
  assert.equal(sim.stats.fights, 0); assert.equal(sim.contacts.size, 0);
  sim.time = 5;
  sim.resolveContacts();
  assert.equal(sim.stats.fights, 1); assert.equal(sim.stats.meals, 1);
  assert.equal(a.cooldown, 60); assert.equal(b.cooldown, 60);
  const protectedWin = world(), [adult, newborn] = pair(protectedWin, {}, { generation: 1 });
  protectedWin.random = () => 0.75; protectedWin.resolveContacts();
  assert.ok(adult.alive && newborn.alive);
  assert.equal(protectedWin.stats.failedAttacks, 1); assert.equal(protectedWin.stats.meals, 0);
  assert.equal(newborn.experience, 0);
});

test('unequal enemy combat retains underdog experience odds, defeat rules and faction identity', () => {
  const sim = world({ combatFailChance: 0, downgradeChance: 1 });
  const [superior, inferior] = pair(sim, { level: 5 }, { level: 2, experience: 49 });
  sim.random = () => 0.5;
  sim.resolveContacts();
  assert.equal(sim.stats.fights, 1); assert.equal(sim.stats.failedAttacks, 1);
  assert.equal(superior.level, 4); assert.equal(superior.factionId, 0);
  assert.equal(inferior.level, 3); assert.equal(inferior.experience, 0); assert.equal(inferior.factionId, 1);
  assert.equal(sim.stats.promotions, 1); assert.equal(sim.stats.downgrades, 1);
  assertBodies(sim);
});

test('sensing, direct and cached steering seek only eligible allies and chase or flee enemy factions', () => {
  const sim = world();
  const cell = sim.addCell({ level: 3, factionId: 0, x: 400, y: 350 });
  const largeAlly = sim.addCell({ level: 9, factionId: 0, x: 450, y: 400 });
  const mate = sim.addCell({ level: 3, factionId: 0, x: 300, y: 350 });
  const equalEnemy = sim.addCell({ level: 3, factionId: 1, x: 500, y: 350 });
  const largeEnemy = sim.addCell({ level: 6, factionId: 1, x: 550, y: 450 });
  sim.move(cell, [largeAlly], 1 / 60); assert.equal(cell.state, 'seeking'); assert.equal(cell.targetId, largeAlly.id);
  sim.move(cell, [mate, equalEnemy], 1 / 60); assert.equal(cell.state, 'seeking'); assert.equal(cell.targetId, mate.id);
  sim.move(cell, [equalEnemy], 1 / 60); assert.equal(cell.state, 'chasing'); assert.equal(cell.targetId, equalEnemy.id);
  sim.move(cell, [largeEnemy], 1 / 60); assert.equal(cell.state, 'fleeing'); assert.equal(cell.targetId, largeEnemy.id);
  sim.visionGrid.build(sim.cells, sim.width, sim.height, 160); sim.sense(cell);
  assert.equal(cell.friend, largeAlly); assert.equal(cell.prey, equalEnemy); assert.equal(cell.enemy, largeEnemy);
  cell.friend = equalEnemy; cell.enemy = largeAlly; cell.prey = largeAlly; cell.immediateEnemy = null;
  sim.move(cell, null, 1 / 60); assert.equal(cell.state, 'wandering', 'stale pointers cannot cross faction rules');
});

test('shared faction facts and corpses retain identity while promotion changes only observer interpretation', () => {
  const sim = world({ memoryStrength: 0.35 });
  const cell = sim.addCell({ level: 3, factionId: 0, experience: 49, x: 400, y: 350 });
  const ally = sim.addCell({ level: 3, factionId: 0, x: 300, y: 350 });
  const strongAlly = sim.addCell({ level: 7, factionId: 0, x: 450, y: 400 });
  const equalEnemy = sim.addCell({ level: 3, factionId: 1, x: 500, y: 350 });
  const largerEnemy = sim.addCell({ level: 6, factionId: 1, x: 550, y: 450 });
  sim.observe(cell, [ally, strongAlly, equalEnemy, largerEnemy]);
  const shared = cell.memory;
  assert.equal(ally.memory, shared); assert.equal(strongAlly.memory, shared);
  const marks = new Map([...cell.memory].map(mark => [mark.sourceId, mark]));
  assert.equal(marks.get(ally.id).kind, 'friend'); assert.equal(marks.get(strongAlly.id).kind, 'friend');
  assert.equal(marks.get(equalEnemy.id).kind, 'enemy'); assert.equal(marks.get(largerEnemy.id).kind, 'enemy');
  assert.equal(marks.get(ally.id).factionId, 0); assert.equal(marks.get(equalEnemy.id).factionId, 1);
  assert.equal(sim.canUseMemory(cell, marks.get(strongAlly.id)), true);
  sim.awardExperience(cell);
  assert.equal(cell.level, 4); assert.equal(cell.factionId, 0);
  assert.equal(cell.memory, shared); assert.equal(ally.memory, shared);
  assert.equal(marks.get(ally.id).kind, 'friend'); assert.equal(marks.get(equalEnemy.id).kind, 'enemy');
  assert.equal(sim.getMemoryKind(cell, marks.get(ally.id)), 'friend');
  assert.equal(sim.getMemoryKind(cell, marks.get(equalEnemy.id)), 'prey');
  assert.equal(sim.getMemoryKind(ally, marks.get(equalEnemy.id)), 'enemy', 'a teammate keeps its own level-relative view of the same fact');
  sim.kill(largerEnemy); sim.corpseGrid.build(sim.corpses, sim.width, sim.height, 160);
  sim.observe(cell, []);
  const corpse = [...cell.memory].find(mark => mark.kind === 'corpse');
  assert.equal(corpse.factionId, 1); assert.equal(sim.canUseMemory(cell, corpse), false);
});

function populations(sim, values) {
  for (let factionId = 0, index = 0; factionId < values.length; factionId++) for (let i = 0; i < values[factionId]; i++, index++)
    sim.addCell({ factionId, x: 120 + index * 150, y: 350 });
}

test('a remembered equal-level enemy attracts a mature cell but repels a protected newborn', () => {
  for (const generation of [0, 1]) {
    const sim = world({ memoryStrength: 1 });
    const cell = sim.addCell({ factionId: 0, level: 3, x: 400, y: 350, angle: Math.PI / 2, generation });
    cell.memory.push({ x: 500, y: 350, level: 3, factionId: 1, sourceId: -1,
      kind: 'enemy', seenAt: sim.time, _strength: 1 });
    sim.move(cell, [], 1 / 60);
    assert.equal(cell.state, 'remembering');
    assert.ok(generation ? cell.angle > Math.PI / 2 : cell.angle < Math.PI / 2,
      'memory steering must honor current attack maturity without treating rivals as allies');
  }
});

test('faction rounds renew after one viable faction remains, even with ordinary auto-renew disabled', () => {
  for (const counts of [[2, 1, 1], [3, 0, 0], [1, 0, 0], [0, 0, 0]]) {
    const sim = world({ factionCount: 3, restartDelay: 1 }); populations(sim, counts);
    sim.step(0.01); assert.notEqual(sim.lonelySince, null);
    sim.step(0.99); assert.ok(sim.time > 0.9, 'the delay must finish before renewal');
    sim.step(1 / 60);
    assert.equal(sim.time, 0); assert.deepEqual([...sim.getFactionPopulations()], [2, 2, 2]);
    assertBodies(sim);
  }
});

test('contested singletons remain active and replenishing factions cancels a pending round renewal', () => {
  const singletons = world({ factionCount: 3, restartDelay: 1 }); populations(singletons, [1, 1, 1]);
  singletons.step(1);
  assert.ok(Math.abs(singletons.time - 1) < 1e-9); assert.equal(singletons.lonelySince, null);
  const recovering = world({ factionCount: 3, restartDelay: 1 }); populations(recovering, [2, 1, 1]);
  recovering.step(0.01); assert.notEqual(recovering.lonelySince, null);
  assert.equal(recovering.addCellsForFactions().length, 3);
  recovering.cells.forEach((cell, index) => { cell.x = 120 + index * 110; cell.y = 350; });
  recovering.step(0.4); assert.equal(recovering.lonelySince, null);
  recovering.step(0.99); assert.equal(recovering.cells.length, 7); assert.ok(recovering.time > 1);
});

test('N-style additions give each configured faction one cell fairly, including an eliminated faction', () => {
  const sim = world({ factionCount: 3, maxCells: 9 }); sim.reset();
  assert.deepEqual([...sim.getFactionPopulations()], [2, 2, 2]);
  assert.deepEqual(sim.addCellsForFactions().map(cell => cell.factionId), [0, 1, 2]);
  assert.deepEqual([...sim.getFactionPopulations()], [3, 3, 3]);
  assertBodies(sim);
  const blocked = world({ factionCount: 3, maxCells: 7 }); blocked.reset();
  const before = blocked.cells.map(cell => [cell.id, cell.x, cell.y]);
  assert.deepEqual(blocked.addCellsForFactions(), []);
  assert.deepEqual(blocked.cells.map(cell => [cell.id, cell.x, cell.y]), before);
  const revived = world(); populations(revived, [2, 0]);
  assert.equal(revived.addCellsForFactions().length, 2);
  assert.deepEqual([...revived.getFactionPopulations()], [3, 1]);
});

test('mode changes and active team-count edits reset once while color and inactive team-count edits preserve life', () => {
  const sim = world(); sim.reset();
  let resets = 0; const reset = sim.reset.bind(sim);
  sim.reset = () => { resets++; return reset(); };
  sim.applySettings({ ...sim.settings, factionCount: 3 });
  assert.equal(resets, 1); assert.equal(sim.cells.length, 6);
  sim.applySettings({ ...sim.settings, factionColors: ['#123456', ...sim.settings.factionColors.slice(1)] });
  assert.equal(resets, 1);
  sim.applySettings({ ...sim.settings, factionMode: false });
  assert.equal(resets, 2); assert.equal(sim.cells.length, 2); assert.equal(sim.cells[0].factionId, null);
  sim.applySettings({ ...sim.settings, factionCount: 7 });
  assert.equal(resets, 2); assert.equal(sim.cells.length, 2);
  assert.deepEqual(sim.addCellsForFactions(), []);
});

test('normal mode preserves ordinary prey, level-ten rivalry, reproduction and observation kinds', () => {
  const sim = world({ factionMode: false });
  const [a, b] = pair(sim, { level: 10 }, { level: 10 });
  assert.equal(a.factionId, null); assert.equal(b.factionId, null);
  assert.equal(sim.isPrey(a, b), true); assert.equal(sim.memoryKind(a, 10), 'enemy');
  sim.random = () => 0.25; sim.resolveContacts();
  assert.equal(sim.stats.fights, 1); assert.equal(sim.stats.meals, 1);
  assert.equal('factionId' in sim.corpses[0], false, 'normal corpse records keep their prior shape');
});
