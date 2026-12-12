import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';
import { HistoryBuffer } from '../web/history.js';

function world(settings = {}) {
  const sim = new Simulation(1000, 700, {
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    initialCells: 1, maxCells: 20, autoRestart: false,
    birthChance: 1, upgradeChance: 0, reproductionCooldown: 5,
    birthEchoDuration: 5, newbornMaturityPeriod: 5,
    combatFailChance: 0, downgradeChance: 0,
    accelerationEnabled: false, baseSpeed: 5, wanderStrength: 0,
    boundaryDistance: 0, boundaryStrength: 0, memoryStrength: 0,
    ...settings,
  }, () => 0.25);
  emptyPopulation(sim);
  return sim;
}

function emptyPopulation(sim) {
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts = [];
}

function parents(sim, level = 3) {
  const a = sim.addCell({ level, x: 400, y: 350, angle: 0 });
  const b = sim.addCell({ level, x: 800, y: 350, angle: Math.PI });
  b.x = a.x + a.radius + b.radius; b.y = a.y;
  return [a, b];
}

test('a successful birth emits its parent midpoint and appearance with the actual child identity and level', () => {
  const sim = world({ upgradeChance: 1 });
  const [a, b] = parents(sim);
  const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2, radius = (a.radius + b.radius) / 2;
  sim.time = 2.5;
  sim.resolveContacts();
  const child = sim.cells.find(cell => cell.generation === 1), echo = sim.birthEchoes.at(0);
  assert.ok(child);
  assert.ok(sim.birthEchoes instanceof HistoryBuffer);
  assert.equal(sim.stats.births, 1); assert.equal(sim.birthEchoes.length, 1);
  assert.deepEqual({ ...echo }, { id: child.id, x, y, radius, level: 3, childLevel: 4, bornAt: 2.5 });
  assert.ok(Math.hypot(child.x - x, child.y - y) > 1, 'the effect stays at reproduction, not the offset newborn spawn');
});

test('failed chance, full population, failed child placement and level-ten combat emit no birth echo', () => {
  for (const kind of ['chance', 'cap', 'placement', 'duel']) {
    const sim = world({ birthChance: kind === 'chance' ? 0 : 1, maxCells: kind === 'cap' ? 2 : 20 });
    parents(sim, kind === 'duel' ? 10 : 3);
    if (kind === 'placement') sim.addCell = () => null;
    sim.resolveContacts();
    assert.equal(sim.stats.births, 0, kind);
    assert.equal(sim.birthEchoes.length, 0, kind);
    if (kind === 'duel') assert.equal(sim.stats.fights, 1);
  }
});

test('echoes age only in scene time, and display iteration cannot prune or change their history', () => {
  const sim = world(); parents(sim); sim.resolveContacts(); emptyPopulation(sim);
  const history = sim.birthEchoes, event = history.at(0), version = history.version;
  for (let i = 0; i < 50; i++) { assert.equal([...history][0], event); assert.equal(history.length, 1); }
  assert.equal(history.version, version); assert.equal(sim.time, 0);
  for (let i = 0; i < 4; i++) sim.step(1);
  assert.equal(history.length, 1);
  sim.step(1);
  assert.equal(history.length, 0, 'five scene seconds expire the event independently of wall-clock playback');
  const record = history.reserve(); Object.assign(record, { id: 90, x: 1, y: 1, radius: 1, level: 1, childLevel: 1, bornAt: sim.time });
  sim.time += 10;
  assert.equal([...history].length, 1, 'reading alone never mutates visual history');
  sim.step(0.01);
  assert.equal(history.length, 0);
});

test('resize keeps event identity and scene age while reset clears history and reuses its storage', () => {
  const sim = world(); parents(sim); sim.resolveContacts();
  const history = sim.birthEchoes, event = history.at(0), before = { ...event };
  sim.resize(2000, 350);
  assert.equal(event.id, before.id); assert.equal(event.bornAt, before.bornAt);
  assert.equal(event.x, before.x * 2); assert.equal(event.y, before.y * 0.5);
  assert.equal(event.radius, before.radius * 0.5);
  assert.equal(event.level, before.level); assert.equal(event.childLevel, before.childLevel);
  sim.reset();
  assert.equal(sim.birthEchoes, history); assert.equal(history.length, 0);
  emptyPopulation(sim); parents(sim); sim.resolveContacts();
  assert.equal(history.at(0), event, 'reset retains the reusable record slot');
});

test('birth storage stays bounded and reused without adding random draws or depending on visual quality', () => {
  const simulations = [world({ qualityMode: 'high', showBirthEchoes: true }), world({ qualityMode: 'low', showBirthEchoes: false })];
  assert.notEqual(simulations[0].settings.qualityMode, simulations[1].settings.qualityMode);
  assert.notEqual(simulations[0].settings.showBirthEchoes, simulations[1].settings.showBirthEchoes);
  for (const sim of simulations) {
    const [a, b] = parents(sim, 1);
    let calls = 0; sim.random = () => { calls++; return 0.25; };
    for (let i = 0; i < 260; i++) {
      a.cooldown = b.cooldown = 0; sim.contacts.clear(); sim.pendingContacts = [];
      sim.resolveContacts();
      const child = sim.cells.find(cell => cell.generation === 1);
      assert.ok(child);
      sim.kill(child); sim.cells = sim.cells.filter(cell => cell.alive);
    }
    assert.equal(calls, 260 * 10, 'only the birth and newborn initialization consume draws, including one size roll');
    assert.equal(sim.birthEchoes.capacity, 128); assert.equal(sim.birthEchoes.length, 128);
    assert.equal(sim.birthEchoes.slots.filter(Boolean).length, 128);
    assert.equal(new Set(sim.birthEchoes).size, 128);
    const ids = sim.birthEchoes.map(echo => echo.id);
    assert.ok(ids.every((id, i) => !i || id > ids[i - 1]), 'wrap preserves chronological successful-birth order');
  }
  assert.deepEqual(simulations[0].birthEchoes.map(echo => ({ ...echo })), simulations[1].birthEchoes.map(echo => ({ ...echo })));
  assert.deepEqual(simulations[0].stats, simulations[1].stats);
});
