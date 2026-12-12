import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';
import { HistoryBuffer } from '../web/history.js';

function world(settings = {}) {
  const sim = new Simulation(1000, 700, {
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    initialCells: 1, maxCells: 30, autoRestart: false,
    accelerationEnabled: false, baseSpeed: 5, visionDistance: 1000,
    ...settings,
  }, () => 0.5);
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts = [];
  return sim;
}

function remember(sim, cell, values = {}) {
  cell.memory.push({ x: cell.x + 50, y: cell.y, kind: 'friend', level: cell.level,
    sourceId: 10, seenAt: sim.time, _strength: 1, ...values });
  return cell.memory.at(-1);
}

test('an ineligible memory result skips repeat scans and computes own gates once per query', () => {
  const sim = world(), cell = sim.addCell({ level: 2, x: 500, y: 350 });
  cell.cooldown = 5;
  for (let index = 0; index < 240; index++) remember(sim, cell, { sourceId: index });
  let partnerChecks = 0, killChecks = 0;
  const seekPartner = sim.canSeekPartner, kill = sim.canKill;
  sim.canSeekPartner = function (candidate) { if (candidate === cell) partnerChecks++; return seekPartner.call(this, candidate); };
  sim.canKill = function (candidate) { if (candidate === cell) killChecks++; return kill.call(this, candidate); };
  sim.selectMemoryGuide(cell);
  assert.equal(cell.memoryGuide, null);
  assert.equal(sim.diagnostics.memoryGuideMarks, 240);
  assert.equal(sim.diagnostics.memoryGuideScans, 1);
  sim.time += 0.05;
  sim.selectMemoryGuide(cell);
  assert.equal(sim.diagnostics.memoryGuideMarks, 240, 'a known empty eligible set needs no second slot scan');
  assert.equal(sim.diagnostics.memoryGuideCacheHits, 1);
  assert.equal(partnerChecks, 2);
  assert.equal(killChecks, 2);
  assert.equal(cell.nextMemoryGuide, sim.time + 0.1);
  assert.equal(cell.memoryGuideVersion, cell.memory.version);
});

test('cooldown, maturity and history mutations invalidate negative memory decisions', () => {
  const sim = world(), cell = sim.addCell({ level: 2, x: 500, y: 350 });
  cell.cooldown = 5;
  const friend = remember(sim, cell);
  sim.selectMemoryGuide(cell); sim.selectMemoryGuide(cell);
  cell.cooldown = 0;
  sim.selectMemoryGuide(cell);
  assert.equal(cell.memoryGuide, friend, 'cooldown expiry makes a remembered partner usable');
  cell.cooldown = 5;
  sim.selectMemoryGuide(cell);
  const originalVersion = cell.memory.version;
  friend.kind = 'enemy';
  assert.equal(cell.memory.version, originalVersion, 'in-place reclassification keeps the original scheduled refresh cadence');
  sim.selectMemoryGuide(cell);
  assert.equal(cell.memoryGuide, friend, 'writable kind edits invalidate the cached empty result');
  assert.equal(Object.getOwnPropertyDescriptor(friend, 'kind').enumerable, true);
  cell.memory.clear();
  cell.generation = 1; cell.bornAt = sim.time;
  const prey = remember(sim, cell, { kind: 'prey', level: 1 });
  sim.selectMemoryGuide(cell);
  assert.equal(cell.memoryGuide, null);
  sim.time += sim.settings.newbornMaturityPeriod;
  sim.selectMemoryGuide(cell);
  assert.equal(cell.memoryGuide, prey, 'maturity can enable a cached ineligible prey');
  cell.memory.clear();
  sim.selectMemoryGuide(cell);
  const enemy = remember(sim, cell, { kind: 'enemy' });
  sim.selectMemoryGuide(cell);
  assert.equal(cell.memoryGuide, enemy, 'new observations invalidate empty-history caching');
});

test('level, faction, history replacement and resizing cannot retain stale empty-result keys', () => {
  const sim = world({ factionMode: true, factionCount: 2 }), cell = sim.addCell({ level: 2, factionId: 0 });
  remember(sim, cell, { kind: 'ally' });
  sim.selectMemoryGuide(cell);
  for (const change of [() => { cell.level = 3; }, () => { cell.factionId = 1; },
    () => { sim.settings.factionMode = false; }, () => { cell.memory.resize(80); }]) {
    const scans = sim.diagnostics.memoryGuideScans;
    change(); sim.selectMemoryGuide(cell);
    assert.equal(sim.diagnostics.memoryGuideScans, scans + 1);
  }
  cell.memory = [];
  sim.ensureHistories(cell);
  const replacement = remember(sim, cell, { kind: 'enemy' });
  sim.selectMemoryGuide(cell);
  assert.equal(cell.memoryGuide, replacement);
});

test('usable zero-score observations are not cached as an ineligible set', () => {
  const sim = world(), cell = sim.addCell();
  const mark = remember(sim, cell, { kind: 'enemy', x: Infinity });
  sim.selectMemoryGuide(cell);
  assert.equal(cell.memoryGuide, null);
  const scans = sim.diagnostics.memoryGuideScans;
  mark.x = cell.x + 10;
  sim.selectMemoryGuide(cell);
  assert.equal(cell.memoryGuide, mark);
  assert.equal(sim.diagnostics.memoryGuideScans, scans + 1);
});

test('direct ring scans preserve wrapping, direction and equal-score tie order', () => {
  const sim = world({ maxMemory: 20 }), cell = sim.addCell();
  cell.memory.resize(3);
  for (let id = 1; id <= 4; id++) remember(sim, cell, { kind: 'enemy', sourceId: id });
  const expected = cell.memory.at(0);
  cell.memory[Symbol.iterator] = () => { throw Error('hot ranking must not construct a generator'); };
  sim.selectMemoryGuide(cell);
  assert.equal(cell.memoryGuide, expected);
  const reverse = new HistoryBuffer(3, { newestFirst: true });
  for (let id = 1; id <= 3; id++) reverse.push({ kind: 'enemy', sourceId: id, x: cell.x + 50, y: cell.y, seenAt: sim.time, _strength: 1 });
  cell.memory = reverse;
  sim.selectMemoryGuide(cell);
  assert.equal(cell.memoryGuide.sourceId, 3);
  const values = [{ kind: 'enemy', sourceId: 1, x: cell.x + 50, y: cell.y, seenAt: 0, _strength: 1 },
    { kind: 'enemy', sourceId: 2, x: cell.x - 50, y: cell.y, seenAt: 0, _strength: 1 }];
  cell.memory = values; sim.selectMemoryGuide(cell);
  assert.equal(cell.memoryGuide, values[0]);
  cell.memory = new Set(values); sim.selectMemoryGuide(cell);
  assert.equal(cell.memoryGuide, values[0], 'arbitrary iterable callers retain compatibility');
});

test('expiry checks are cached between observations while mutable oldest values remain live', () => {
  const sim = world(), cell = sim.addCell();
  let strengthChecks = 0;
  const strength = sim.getMemoryStrength;
  sim.getMemoryStrength = function (mark) { strengthChecks++; return strength.call(this, mark); };
  let mark = remember(sim, cell);
  sim.pruneMemory(cell.memory);
  const before = strengthChecks;
  for (let i = 0; i < 30; i++) { sim.time += 0.01; sim.pruneMemory(cell.memory); }
  assert.equal(strengthChecks, before, 'an unchanged oldest record cannot expire before its calculated deadline');
  mark.strength = 0.001;
  assert.equal(cell.memory.length, 0, 'strength edits are checked even without a buffer version change');
  mark = remember(sim, cell);
  sim.pruneMemory(cell.memory);
  mark.seenAt = -100;
  assert.equal(cell.memory.length, 0, 'timestamp edits invalidate oldest-record caching');
  remember(sim, cell, { seenAt: 0 });
  sim.time = 2; sim.pruneMemory(cell.memory);
  sim.applySettings({ ...sim.settings, memoryDuration: 1 });
  assert.equal(cell.memory.length, 0, 'live duration edits invalidate the deadline');
});

test('cached pruning retains exact age and strength boundary behavior', () => {
  for (const duration of [1, 12, 120]) for (const initial of [0.025, 0.5, 2]) {
    const expiry = duration * Math.log(initial / 0.025) / 3.5;
    for (const delta of [-1e-8, -1e-11, 0, 1e-11, 1e-8]) {
      const sim = world({ memoryDuration: duration }), cell = sim.addCell();
      remember(sim, cell, { _strength: initial, seenAt: 0 });
      sim.pruneMemory(cell.memory);
      sim.time = expiry + delta;
      const survives = sim.time <= duration * 1.1 && initial * Math.exp(-3.5 * Math.max(0, sim.time) / duration) >= 0.025;
      sim.pruneMemory(cell.memory);
      assert.equal(cell.memory.size, Number(survives), `duration ${duration}, strength ${initial}, delta ${delta}`);
    }
  }
});

test('retained memory accessors are shared and display strength reads do not alter decisions', () => {
  const sim = world(), cell = sim.addCell();
  const first = remember(sim, cell, { kind: 'enemy', sourceId: 1 });
  const second = remember(sim, cell, { kind: 'enemy', sourceId: 2 });
  assert.equal(Object.getOwnPropertyDescriptor(first, 'kind').get, Object.getOwnPropertyDescriptor(second, 'kind').get);
  assert.equal(Object.getOwnPropertyDescriptor(first, 'strength').get, Object.getOwnPropertyDescriptor(second, 'strength').get);
  sim.selectMemoryGuide(cell);
  const selected = cell.memoryGuide, version = cell.memory.version;
  const initial = first.strength;
  sim.time += 0.05;
  assert.ok(first.strength < initial);
  assert.equal(cell.memory.version, version);
  sim.selectMemoryGuide(cell);
  assert.equal(cell.memoryGuide, selected);
});

test('perception retains reference target ordering with one own eligibility check per query', () => {
  for (const factionMode of [false, true]) for (const level of [2, 6, 9, 10]) for (const generation of [0, 1]) {
    const sim = world({ factionMode, factionCount: 2 });
    const cell = sim.addCell({ level, generation, factionId: 0, x: 500, y: 350 });
    for (const [index, candidateLevel] of [1, 2, 3, 10, 2, 10].entries())
      sim.addCell({ level: candidateLevel, factionId: index % 2, generation: index % 3 === 0 ? 1 : 0,
        x: 200 + index * 95, y: index % 2 ? 200 : 500 });
    sim.visionGrid.build(sim.cells, sim.width, sim.height, 160);
    const expected = { friend: null, prey: null, enemy: null };
    const distances = { friend: Infinity, prey: Infinity, enemy: Infinity };
    sim.visionGrid.visit(cell.x, cell.y, cell.vision, other => {
      if (other === cell || !other.alive) return;
      const d = (other.x - cell.x) ** 2 + (other.y - cell.y) ** 2;
      if (d > cell.vision ** 2) return;
      const key = sim.isThreat(cell, other) && d < distances.enemy ? 'enemy'
        : sim.isPrey(cell, other) && d < distances.prey ? 'prey'
          : sim.canPartner(cell, other) && d < distances.friend ? 'friend' : null;
      if (key) { expected[key] = other; distances[key] = d; }
    });
    let partnerChecks = 0, killChecks = 0;
    const seekPartner = sim.canSeekPartner, kill = sim.canKill;
    sim.canSeekPartner = function (candidate) { if (candidate === cell) partnerChecks++; return seekPartner.call(this, candidate); };
    sim.canKill = function (candidate) { if (candidate === cell) killChecks++; return kill.call(this, candidate); };
    sim.sense(cell);
    assert.equal(cell.friend, expected.friend);
    assert.equal(cell.prey, expected.prey);
    assert.equal(cell.enemy, expected.enemy);
    assert.equal(partnerChecks, 1);
    assert.equal(killChecks, 1);
  }
});
