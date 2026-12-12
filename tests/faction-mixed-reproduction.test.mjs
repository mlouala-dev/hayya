import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';

function world(settings = {}) {
  const sim = new Simulation(1200, 800, {
    factionMode: true, factionCount: 2, initialCells: 1, maxCells: 30,
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    autoRestart: false, restartDelay: 60, birthChance: 1, upgradeChance: 0,
    reproductionCooldown: 5, newbornMaturityPeriod: 5,
    combatFailChance: 0, downgradeChance: 0, accelerationEnabled: false,
    baseSpeed: 5, speedDecay: 1, boundaryDistance: 0, boundaryStrength: 0,
    wanderStrength: 0, memoryStrength: 0, visionDistance: 1000, visionDecay: 1,
    ...settings,
  }, () => 0.5);
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
  return sim;
}

function pair(sim, first = {}, second = {}) {
  const a = sim.addCell({ factionId: 0, level: 2, x: 450, y: 400, angle: 0, ...first });
  const b = sim.addCell({ factionId: 0, level: 8, x: 900, y: 400, angle: Math.PI, ...second });
  b.x = a.x + a.radius + b.radius; b.y = a.y;
  return [a, b];
}

function newborn(sim) { return sim.cells.find(cell => cell.generation > 0); }

function birthRolls(sim, rounding = 0.25, success = 0) {
  const [a, b] = sim.cells;
  const fractional = a.level !== b.level && (a.level + b.level) % 2 !== 0;
  const rolls = fractional ? [rounding, success] : [success];
  if (a.level === b.level && a.level >= 6 && a.level < 10) rolls.unshift(0.99);
  sim.random = () => rolls.length ? rolls.shift() : 0.5;
}

test('mixed allied parents produce an exact intermediary level independent of parent and pending order', () => {
  for (const levels of [[2, 8], [8, 2]]) for (const reverse of [false, true]) {
    const sim = world({ upgradeChance: 1 });
    const [a, b] = pair(sim, { level: levels[0], factionId: 1 }, { level: levels[1], factionId: 1 });
    birthRolls(sim);
    sim.resolveContacts(sim.buildCollisionGrid(), reverse ? [b, a] : [a, b]);
    const child = newborn(sim);
    assert.ok(child);
    assert.equal(child.level, 5, 'mixed inheritance stays at the midpoint even when upgrade chance is 100%');
    assert.equal(child.factionId, 1);
    assert.equal(child.experience, 0);
    assert.equal(sim.stats.births, 1); assert.equal(sim.stats.fights, 0); assert.equal(sim.stats.meals, 0);
    assert.equal(a.level, levels[0]); assert.equal(b.level, levels[1]);
    assert.equal(a.cooldown, 5); assert.equal(b.cooldown, 5); assert.equal(child.cooldown, 5);
    assert.equal(sim.canReproduce(child), false); assert.equal(sim.canKill(child), false);
    const echo = sim.birthEchoes.at(0);
    assert.equal(echo.factionId, 1); assert.equal(echo.childLevel, 5);
    assert.equal(echo.x, (a.x + b.x) / 2); assert.equal(echo.y, (a.y + b.y) / 2);
    for (let i = 0; i < sim.cells.length; i++) for (let j = i + 1; j < sim.cells.length; j++) {
      const one = sim.cells[i], two = sim.cells[j];
      assert.ok(Math.hypot(one.x - two.x, one.y - two.y) >= one.radius + two.radius - 1e-5);
    }
  }
});

test('half-integer mixed midpoints round fairly in either parent order, including adjacent levels', () => {
  for (const levels of [[3, 8], [8, 3], [2, 3], [3, 2]]) {
    const observed = [];
    for (const roll of [0, 0.25, 0.499999, 0.5, 0.75, 0.999999]) {
      const sim = world({ upgradeChance: 1 });
      pair(sim, { level: levels[0] }, { level: levels[1] }); birthRolls(sim, roll);
      sim.resolveContacts();
      observed.push(newborn(sim)?.level);
      assert.equal(sim.stats.fights, 0);
    }
    const midpoint = (levels[0] + levels[1]) / 2;
    assert.deepEqual(observed.sort((a, b) => a - b), [Math.floor(midpoint), Math.floor(midpoint), Math.floor(midpoint), Math.ceil(midpoint), Math.ceil(midpoint), Math.ceil(midpoint)]);
  }
});

test('mixed birth success uses the prospective child level in either parent order', () => {
  for (const levels of [[1, 7], [7, 1]]) for (const [roll, succeeds] of [[0.349999, true], [0.35, false]]) {
    const sim = world({ birthChance: 0.5 });
    const [a, b] = pair(sim, { level: levels[0] }, { level: levels[1] });
    birthRolls(sim, 0.25, roll); sim.resolveContacts();
    assert.equal(sim.stats.births, Number(succeeds), 'the level-4 child contributes its 35% threshold instead of the level-7 parent\'s 20%');
    assert.equal(a.cooldown, 5); assert.equal(b.cooldown, 5);
    assert.equal(sim.stats.fights, 0);
    assert.equal(sim.birthEchoes.length, Number(succeeds));
  }
});

test('fractional mixed births use the chosen child level before the success roll', () => {
  for (const levels of [[2, 7], [7, 2], [4, 5], [5, 4]]) {
    for (const [rounding, expectedLevel, probability] of [[0.499999, 4, 0.35], [0.5, 5, 0.3]]) {
      for (const [success, succeeds] of [[probability - 1e-6, true], [probability, false]]) {
        const sim = world({ birthChance: 0.5, upgradeChance: 1 });
        const [a, b] = pair(sim, { level: levels[0] }, { level: levels[1] });
        birthRolls(sim, rounding, success); sim.resolveContacts();
        assert.equal(sim.stats.births, Number(succeeds));
        assert.equal(newborn(sim)?.level, succeeds ? expectedLevel : undefined);
        assert.equal(a.cooldown, 5); assert.equal(b.cooldown, 5);
        assert.equal(sim.stats.fights, 0);
      }
    }
  }
});

test('mixed child odds respect edited base probability and population limits', () => {
  for (const [base, succeeds] of [[0.2, false], [0.21, true]]) {
    const sim = world({ birthChance: base });
    pair(sim); sim.random = () => 0; sim.resolveContacts();
    assert.equal(sim.stats.births, Number(succeeds), 'a level-5 child uses the current level-one base minus twenty points');
  }
  const sim = world({ maxCells: 2 }), [a, b] = pair(sim, { level: 3 });
  let rolls = 0; sim.random = () => { rolls++; return 0; };
  sim.resolveContacts();
  assert.equal(sim.stats.births, 0); assert.equal(rolls, 0, 'a full scene must not choose or roll for an offspring');
  assert.equal(a.cooldown, 0); assert.equal(b.cooldown, 0);
  assert.deepEqual([a.state, b.state], ['wandering', 'wandering']);
});

test('same-level allied reproduction retains the existing upgrade chance including level-nine promotion', () => {
  for (const [level, upgradeChance, expected] of [[4, 0, 4], [4, 1, 5], [9, 1, 10]]) {
    const sim = world({ upgradeChance }); pair(sim, { level }, { level });
    birthRolls(sim); sim.resolveContacts();
    assert.equal(newborn(sim)?.level, expected);
    assert.equal(sim.stats.fights, 0); assert.equal(sim.stats.births, 1);
  }
});

test('both mixed parents must be mature and individually ready, with blocked touches left unlatched', () => {
  for (const blockedIndex of [0, 1]) for (const gate of ['cooldown', 'maturity']) {
    const sim = world();
    const options = [{}, {}]; options[blockedIndex] = gate === 'cooldown' ? { cooldown: 2 } : { generation: 1 };
    const parents = pair(sim, options[0], options[1]); sim.random = () => 0;
    sim.resolveContacts();
    assert.equal(sim.stats.births, 0); assert.equal(sim.stats.fights, 0); assert.equal(sim.contacts.size, 0);
    assert.equal(parents[1 - blockedIndex].cooldown, 0);
    assert.equal(sim.canPartner(parents[0], parents[1]), false);
    if (gate === 'cooldown') parents[blockedIndex].cooldown = 0;
    else sim.time = 5;
    sim.resolveContacts();
    assert.equal(sim.stats.births, 1, 'continuous touch can be reconsidered once both parents are ready');
  }
});

test('maturity and cooldown expiry allow an unlatched mixed touch through ordinary physics steps', () => {
  for (const gate of ['cooldown', 'maturity']) {
    const sim = world();
    const [a, b] = pair(sim, gate === 'maturity' ? { generation: 1 } : { cooldown: 0.1 });
    a.speed = b.speed = 0;
    if (gate === 'maturity') sim.time = 4.9;
    sim.random = () => 0; sim.resolveContacts();
    assert.equal(sim.contacts.size, 0); assert.equal(sim.stats.births, 0);
    sim.step(0.2);
    assert.equal(sim.stats.births, 1);
    assert.equal(sim.stats.fights, 0); assert.ok(a.cooldown > 4.8 && b.cooldown > 4.8);
  }
});

test('a failed mixed attempt applies global cooldown against a third allied level for either parent', () => {
  for (const parentIndex of [0, 1]) {
    const sim = world({ birthChance: 0 });
    const parents = pair(sim); sim.resolveContacts();
    assert.equal(sim.stats.births, 0); assert.ok(parents.every(cell => cell.cooldown === 5));
    const parent = parents[parentIndex], other = parents[1 - parentIndex];
    parent.x = 500; parent.y = 400; other.x = 950; other.y = 150;
    const incoming = sim.addCell({ factionId: 0, level: 5, x: 900, y: 650 });
    incoming.x = parent.x + parent.radius + incoming.radius; incoming.y = parent.y;
    sim.settings.birthChance = 1; sim.random = () => 0; sim.resolveContacts();
    assert.equal(sim.stats.births, 0); assert.equal(sim.stats.fights, 0);
    assert.equal(parent.cooldown, 5); assert.equal(incoming.cooldown, 0);
  }
});

test('mixed level-ten allies remain sterile and peaceful outside a final showdown in both parent positions', () => {
  for (const levels of [[1, 10], [10, 1]]) {
    const sim = world(), [a, b] = pair(sim, { level: levels[0] }, { level: levels[1] });
    sim.addCell({ level: 1, factionId: 0, x: 900, y: 600 });
    sim.random = () => 0; sim.resolveContacts();
    assert.equal(sim.finalShowdown, false);
    assert.equal(sim.stats.births, 0); assert.equal(sim.stats.fights, 0); assert.equal(sim.contacts.size, 0);
    assert.equal(sim.canPartner(a, b), false); assert.equal(sim.canPartner(b, a), false);
    assert.equal(a.cooldown, 0); assert.equal(b.cooldown, 0); assert.ok(a.alive && b.alive);
  }
});

test('mixed allied partner selection works through explicit, sensed and cached movement', () => {
  const sim = world(), [a, b] = pair(sim);
  b.x = 600;
  for (const [cell, target] of [[a, b], [b, a]]) {
    sim.move(cell, [target], 1 / 60);
    assert.equal(cell.state, 'seeking'); assert.equal(cell.targetId, target.id);
    sim.visionGrid.build(sim.cells, sim.width, sim.height, 160); sim.sense(cell);
    assert.equal(cell.friend, target); assert.equal(cell.prey, null); assert.equal(cell.enemy, null);
    sim.move(cell, null, 1 / 60);
    assert.equal(cell.state, 'seeking'); assert.equal(cell.targetId, target.id);
    target.cooldown = 1;
    sim.move(cell, null, 1 / 60);
    assert.equal(cell.state, 'wandering', 'a cached mixed partner must be revalidated each step');
    target.cooldown = 0;
  }
});

test('mixed ally memory is usable while level-ten and corpse memories stay ineligible', () => {
  const sim = world({ memoryStrength: 1 });
  const cell = sim.addCell({ factionId: 0, level: 3, x: 400, y: 400, angle: Math.PI / 2 });
  const mate = sim.addCell({ factionId: 0, level: 8, x: 600, y: 400 });
  const top = sim.addCell({ factionId: 0, level: 10, x: 900, y: 500 });
  sim.observe(cell, [mate, top]);
  const marks = new Map([...cell.memory].map(mark => [mark.sourceId, mark]));
  assert.equal(marks.get(mate.id).kind, 'friend'); assert.equal(marks.get(top.id).kind, 'ally');
  assert.equal(sim.canUseMemory(cell, marks.get(mate.id)), true);
  assert.equal(sim.canUseMemory(cell, marks.get(top.id)), false);
  sim.move(cell, [], 1 / 60); assert.equal(cell.state, 'remembering');
  assert.equal(cell.memoryGuide.sourceId, mate.id);
  cell.cooldown = 1; sim.selectMemoryGuide(cell); assert.equal(cell.memoryGuide, null);
  cell.cooldown = 0; sim.selectMemoryGuide(cell); assert.equal(cell.memoryGuide.sourceId, mate.id);
  sim.kill(mate); sim.corpseGrid.build(sim.corpses, sim.width, sim.height, 160); sim.observe(cell, []);
  const corpse = [...cell.memory].find(mark => mark.kind === 'corpse');
  assert.equal(sim.canUseMemory(cell, corpse), false);
});

test('promotion to sterile level ten and combat downgrade reinterpret shared ally facts consistently', () => {
  const sim = world({ memoryStrength: 1, downgradeChance: 1 });
  const cell = sim.addCell({ factionId: 0, level: 9, experience: 49, x: 400, y: 400 });
  const mate = sim.addCell({ factionId: 0, level: 3, x: 650, y: 400 });
  const enemy = sim.addCell({ factionId: 1, level: 9, x: 950, y: 500 });
  sim.observe(cell, [mate]); const mark = cell.memory.at(0);
  const shared = cell.memory;
  assert.equal(mate.memory, shared);
  assert.equal(mark.kind, 'friend');
  sim.awardExperience(cell);
  assert.equal(cell.level, 10); assert.equal(cell.memory, shared); assert.equal(mate.memory, shared);
  assert.equal(mark.kind, 'friend', 'sterility must not rewrite a fact shared by fertile teammates');
  assert.equal(sim.getMemoryKind(cell, mark), 'ally'); assert.equal(sim.canUseMemory(cell, mark), false);
  sim.random = () => 0; sim.awardCombatWin(enemy, cell);
  assert.equal(cell.level, 9); assert.equal(mark.kind, 'friend');
  assert.equal(cell.memory, shared); assert.equal(sim.getMemoryKind(cell, mark), 'friend');
  assert.equal(cell.cooldown, 5); assert.equal(sim.canUseMemory(cell, mark), false);
  cell.cooldown = 0; assert.equal(sim.canUseMemory(cell, mark), true);
});

test('unequal enemies still fight and normal mode keeps unequal reproduction forbidden', () => {
  for (const factionMode of [true, false]) {
    const sim = world({ factionMode }), [a, b] = pair(sim, { level: 2 }, { level: 8, factionId: 1 });
    assert.equal(sim.canPartner(a, b), false);
    sim.random = () => 0.99; sim.resolveContacts();
    assert.equal(sim.stats.births, 0); assert.equal(sim.stats.fights, 1); assert.equal(sim.stats.meals, 1);
    assert.equal(a.alive, false); assert.equal(b.alive, true); assert.equal(b.level, 8);
    assert.equal(sim.birthEchoes.length, 0);
  }
});
