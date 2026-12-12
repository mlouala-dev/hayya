import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';

function world(settings = {}) {
  const sim = new Simulation(1200, 800, {
    initialCells: 1, maxCells: 100, autoRestart: false,
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    visionDistance: 160, visionDecay: 1, memoryStrength: 1,
    wanderStrength: 0, boundaryStrength: 0, accelerationEnabled: false,
    turnRate: 8, orientationDecay: 1, ...settings,
  }, () => 0.5);
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
  return sim;
}

function cell(sim, level, x, y = 300, factionId = null, values = {}) {
  return sim.addCell({ level, x, y, factionId, angle: Math.PI / 2, ...values });
}

function sight(id = 900, values = {}) {
  return { id, alive: true, level: 5, x: 300, y: 300, factionId: null, ...values };
}

test('normal cells share observations only with their level, including members beyond the witness vision', () => {
  const sim = world(), witness = cell(sim, 2, 200), remote = cell(sim, 2, 900), otherLevel = cell(sim, 3, 600);
  const target = sight();
  assert.equal(witness.memory, remote.memory);
  assert.notEqual(witness.memory, otherLevel.memory);
  sim.observe(witness, [target]);
  assert.equal(remote.memory.length, 1);
  assert.equal(otherLevel.memory.length, 0);
  assert.ok(Math.hypot(remote.x - target.x, remote.y - target.y) > remote.vision);
  sim.selectMemoryGuide(remote);
  assert.equal(remote.memoryGuide?.sourceId, target.id);
  assert.equal(remote.memoryGuide.x, witness.memory.at(0).x);
  assert.equal(remote.memoryGuide.seenAt, witness.memory.at(0).seenAt);
  assert.equal(sim.getMemoryKind(remote, remote.memoryGuide), 'enemy');
});

test('faction members at different levels share facts while prey and enemy interpretation stays observer-relative', () => {
  const sim = world({ factionMode: true, factionCount: 2 });
  const low = cell(sim, 2, 200, 250, 0), high = cell(sim, 7, 200, 350, 0), rival = cell(sim, 2, 900, 500, 1);
  const target = sight(901, { level: 4, factionId: 1, y: 250 });
  assert.equal(low.memory, high.memory);
  assert.notEqual(low.memory, rival.memory);
  sim.observe(low, [target]);
  sim.observe(high, [target]);
  assert.equal(low.memory.length, 1, 'different observer-relative kinds must not duplicate the same shared fact');
  const mark = low.memory.at(0), storedKind = mark.kind;
  assert.equal(sim.getMemoryKind(low, mark), 'enemy');
  assert.equal(sim.getMemoryKind(high, mark), 'prey');
  assert.equal(mark.kind, storedKind, 'a member must not overwrite the shared observation to reclassify it');
  low.speed = high.speed = 0;
  sim.move(low, [], 0.1); sim.move(high, [], 0.1);
  assert.equal(low.state, 'remembering'); assert.equal(high.state, 'remembering');
  assert.ok(Math.cos(low.angle) < 0, 'the lower member avoids the stronger remembered rival');
  assert.ok(Math.cos(high.angle) > 0, 'the higher member approaches the same remembered prey');
});

test('promotion and demotion rejoin normal level memories without replacing the other members history', () => {
  const sim = world(), moving = cell(sim, 2, 150), oldMate = cell(sim, 2, 500), nextMate = cell(sim, 3, 850);
  sim.observe(moving, [sight(902, { x: 250 })]);
  sim.observe(nextMate, [sight(903, { x: 950 })]);
  const original = oldMate.memory, promoted = nextMate.memory;
  moving.experience = 49;
  sim.awardExperience(moving);
  assert.equal(moving.level, 3);
  assert.equal(moving.memory, promoted);
  assert.equal(oldMate.memory, original);
  assert.equal(original.at(0).sourceId, 902);
  moving.level = 2; sim.updateTraits(moving);
  assert.equal(moving.memory, original);
  assert.equal(nextMate.memory, promoted);
});

test('faction memory survives level changes and joins the new faction after a faction edit', () => {
  const sim = world({ factionMode: true, factionCount: 2 });
  const moving = cell(sim, 2, 200, 300, 0), ally = cell(sim, 6, 600, 300, 0), other = cell(sim, 3, 1000, 300, 1);
  sim.observe(moving, [sight(904, { factionId: 1 })]);
  const factionMemory = moving.memory;
  moving.level = 8; sim.updateTraits(moving);
  assert.equal(moving.memory, factionMemory);
  assert.equal(ally.memory, factionMemory);
  moving.factionId = 1; sim.ensureHistories(moving);
  assert.equal(moving.memory, other.memory);
  assert.notEqual(moving.memory, factionMemory);
  assert.equal(ally.memory.length, 1);
});

test('shared observations deduplicate witnesses within an interval but retain later passages', () => {
  const sim = world(), a = cell(sim, 2, 200), b = cell(sim, 2, 400), target = sight(905);
  sim.observe(a, [target]); sim.observe(b, [target]);
  assert.equal(a.memory.length, 1, 'two witnesses must not spend two shared slots on the same sighting');
  sim.time += sim.settings.memorySampleInterval * 0.25;
  target.x += 10; sim.observe(b, [target]);
  assert.equal(a.memory.length, 1);
  sim.time += sim.settings.memorySampleInterval + 1e-6;
  target.x += 20; sim.observe(a, [target]);
  assert.equal(a.memory.length, 2);
  assert.notEqual(a.memory.at(0).x, a.memory.at(1).x, 'a shared map still contains historical path points');
  assert.ok(a.memory.at(0).seenAt < a.memory.at(1).seenAt);
});

test('a corpse observation is not lost to deduplication of the same living entity', () => {
  const sim = world({ corpseDuration: 8 }), witness = cell(sim, 2, 200), ally = cell(sim, 2, 450), target = cell(sim, 3, 300);
  sim.observe(witness, [target]);
  sim.kill(target);
  sim.corpseGrid.build(sim.corpses, sim.width, sim.height, 160);
  sim.observe(witness, [], sim.corpseGrid);
  assert.ok([...ally.memory].some(mark => mark.sourceId === target.id && sim.getMemoryKind(ally, mark) === 'corpse'));
});

test('duplicate witness batches stay deduplicated even when visible entities exceed retained history capacity', () => {
  const sim = world({ maxMemory: 20 }), a = cell(sim, 2, 200), b = cell(sim, 2, 400);
  const targets = Array.from({ length: 25 }, (_, index) => sight(1000 + index, { x: 290 + index * 0.1 }));
  sim.observe(a, targets);
  assert.equal(a.memory.length, 20);
  const version = a.memory.version;
  const positions = a.memory.map(mark => [mark.sourceId, mark.x, mark.y, mark.seenAt]);
  sim.observe(b, targets);
  assert.equal(a.memory.version, version, 'evicted slots must not make already-seen entities look newly observed in the same interval');
  assert.deepEqual(b.memory.map(mark => [mark.sourceId, mark.x, mark.y, mark.seenAt]), positions);
});

test('the observation cap belongs to the group and wrapped slots are reused across witnesses', () => {
  const sim = world({ maxMemory: 20 }), a = cell(sim, 2, 200), b = cell(sim, 2, 400), target = sight(906);
  for (let index = 0; index < 25; index++) {
    sim.time += sim.settings.memorySampleInterval + 1e-6;
    target.x = 290 + index * 0.1;
    sim.observe(index % 2 ? a : b, [target]);
  }
  assert.equal(a.memory, b.memory);
  assert.equal(a.memory.capacity, 20); assert.equal(a.memory.length, 20);
  const allocations = sim.diagnostics.historyAllocations, records = new Set(a.memory);
  for (let index = 0; index < 60; index++) {
    sim.time += sim.settings.memorySampleInterval + 1e-6;
    target.x = 300 + index * 0.1;
    sim.observe(index % 2 ? a : b, [target]);
  }
  assert.equal(a.memory.length, 20);
  assert.equal(sim.diagnostics.historyAllocations, allocations);
  assert.ok([...b.memory].every(mark => records.has(mark)));
});

test('expiry is shared, clears guide decisions and allows fresh observations of an expired entity', () => {
  const sim = world({ memoryDuration: 1 }), a = cell(sim, 2, 200), b = cell(sim, 2, 450), target = sight(907);
  sim.observe(a, [target]);
  sim.selectMemoryGuide(a); sim.selectMemoryGuide(b);
  assert.equal(a.memoryGuide?.sourceId, target.id);
  assert.equal(b.memoryGuide?.sourceId, target.id);
  sim.time = 3;
  assert.equal(a.memory.length, 0); assert.equal(b.memory.length, 0);
  sim.selectMemoryGuide(a); sim.selectMemoryGuide(b);
  assert.equal(a.memoryGuide, null); assert.equal(b.memoryGuide, null);
  sim.observe(b, [target]);
  assert.equal(a.memory.length, 1);
  assert.equal(a.memory.at(0).seenAt, sim.time);
});

test('viewport and memory settings transform shared observations once and preserve membership', () => {
  const sim = world({ visionDistance: 1000 }), a = cell(sim, 2, 200), b = cell(sim, 2, 700), target = sight(908, { x: 500, y: 350 });
  sim.observe(a, [target]);
  const history = a.memory, mark = history.at(0), x = mark.x, y = mark.y;
  sim.resize(1800, 640);
  assert.equal(a.memory, history); assert.equal(b.memory, history);
  assert.equal(mark.x, x * 1.5); assert.equal(mark.y, y * 0.8);
  sim.applySettings({ ...sim.settings, maxMemory: 80 });
  assert.equal(a.memory, b.memory); assert.equal(a.memory.capacity, 80);
  assert.equal(mark.x, x * 1.5); assert.equal(mark.y, y * 0.8);
});

test('a member death does not erase the surviving group and new members join its observations', () => {
  const sim = world(), a = cell(sim, 2, 200), b = cell(sim, 2, 500), target = sight(909);
  sim.observe(a, [target]);
  const history = b.memory;
  sim.kill(a);
  assert.equal(b.memory, history); assert.equal(b.memory.length, 1);
  const newcomer = cell(sim, 2, 900);
  assert.equal(newcomer.memory, history);
  assert.equal(newcomer.memory.at(0).sourceId, target.id);
});

test('reset and mode changes create fresh group memories without leaking the previous round', () => {
  const sim = world(), a = cell(sim, 2, 200);
  sim.observe(a, [sight(910)]);
  const original = a.memory;
  sim.reset();
  const afterReset = cell(sim, 2, 600);
  assert.notEqual(afterReset.memory, original); assert.equal(afterReset.memory.length, 0);
  sim.applySettings({ ...sim.settings, factionMode: true, factionCount: 2 });
  const first = cell(sim, 2, 200, 300, 0), second = cell(sim, 7, 700, 300, 0);
  assert.equal(first.memory, second.memory); assert.equal(first.memory.length, 0);
  sim.observe(first, [sight(911, { factionId: 1 })]);
  sim.applySettings({ ...sim.settings, factionMode: false });
  const normal = cell(sim, 2, 900);
  assert.notEqual(normal.memory, first.memory); assert.equal(normal.memory.length, 0);
});

test('a shared map cannot make a cell follow its own remembered position', () => {
  const sim = world(), observer = cell(sim, 2, 200), remembered = cell(sim, 2, 300);
  sim.observe(observer, [remembered]);
  assert.equal(remembered.memory.length, 1);
  sim.selectMemoryGuide(remembered);
  assert.equal(remembered.memoryGuide, null, 'a shared self-observation is not a target');
  sim.selectMemoryGuide(observer);
  assert.equal(observer.memoryGuide?.sourceId, remembered.id, 'the same fact remains usable by its teammate');
});

test('shared guide eligibility still respects each member maturity and reproduction cooldown', () => {
  const sim = world({ factionMode: true, factionCount: 2, newbornMaturityPeriod: 5 });
  const witness = cell(sim, 6, 200, 300, 0), young = cell(sim, 6, 450, 300, 0, { generation: 1 });
  const prey = sight(912, { level: 2, factionId: 1 });
  sim.observe(witness, [prey]);
  sim.selectMemoryGuide(witness); sim.selectMemoryGuide(young);
  assert.equal(witness.memoryGuide?.sourceId, prey.id); assert.equal(young.memoryGuide, null);
  sim.time += 5; sim.selectMemoryGuide(young);
  assert.equal(young.memoryGuide?.sourceId, prey.id);
  witness.memory.clear();
  const mate = sight(913, { level: 4, factionId: 0 });
  sim.observe(witness, [mate]);
  witness.cooldown = 5; young.cooldown = 0;
  sim.selectMemoryGuide(witness); sim.selectMemoryGuide(young);
  assert.equal(witness.memoryGuide, null); assert.equal(young.memoryGuide?.sourceId, mate.id);
});

test('a selected shared guide cannot mutate into another entity when the shared ring wraps', () => {
  const sim = world({ maxMemory: 20 }), a = cell(sim, 2, 200), b = cell(sim, 2, 400), target = sight(920);
  sim.observe(a, [target]); sim.selectMemoryGuide(a);
  const selected = a.memoryGuide;
  const facts = [selected.sourceId, selected.x, selected.y, selected.seenAt, selected.level];
  sim.observe(b, Array.from({ length: 25 }, (_, index) => sight(1100 + index, { x: 290 + index * 0.1 })));
  assert.ok([...a.memory].every(mark => mark.sourceId !== target.id), 'the old retained slot must actually have been overwritten');
  assert.deepEqual([selected.sourceId, selected.x, selected.y, selected.seenAt, selected.level], facts);
});

test('staggered shared observations do not force full guide ranking every physics step', () => {
  const sim = world(), a = cell(sim, 2, 200), b = cell(sim, 2, 400);
  sim.observe(a, [sight(921)]); sim.selectMemoryGuide(a);
  const scans = sim.diagnostics.memoryGuideScans;
  sim.time = 0.01;
  sim.observe(b, [sight(922, { x: 310 })]);
  sim.move(a, [], 0.01);
  assert.equal(sim.diagnostics.memoryGuideScans, scans,
    'another contributor changing the shared history must not bypass the scheduled guide cadence');
  sim.time = 0.11;
  sim.move(a, [], 0.01);
  assert.equal(sim.diagnostics.memoryGuideScans, scans + 1, 'the next scheduled decision still incorporates shared changes');
});

test('a fresh group sighting is not suppressed when memory expires before the observation interval ends', () => {
  const sim = world({ memoryDuration: 1, memorySampleInterval: 2 });
  const first = cell(sim, 2, 200), second = cell(sim, 2, 400), target = sight(930);
  assert.ok(sim.settings.memorySampleInterval > sim.settings.memoryDuration, 'the fixture needs a sampling interval longer than fading');
  sim.observe(first, [target]);
  assert.equal(first.memory.length, 1);
  sim.time = 1.2;
  assert.equal(first.memory.length, 0);
  target.x = 310;
  sim.observe(second, [target]);
  assert.equal(first.memory, second.memory);
  assert.equal(first.memory.length, 1, 'an expired fact must not consume the shared deduplication window');
  assert.equal(first.memory.at(0).sourceId, target.id);
  assert.equal(first.memory.at(0).seenAt, sim.time);
  assert.equal(first.memory.at(0).x, target.x);
});

test('changing the observation window cannot mistake a later sighting for the old numeric epoch', () => {
  const sim = world({ memorySampleInterval: 0.1 });
  const first = cell(sim, 2, 200), second = cell(sim, 2, 400), target = sight(931);
  sim.time = 1.01;
  sim.observe(first, [target]);
  assert.equal(first.memory.length, 1);
  const originalTime = first.memory.at(0).seenAt;
  const originalEpoch = Math.floor(sim.time / sim.settings.memorySampleInterval);
  sim.applySettings({ ...sim.settings, memorySampleInterval: 0.2 });
  assert.equal(first.memory.length, 1, 'editing the sample rate must preserve retained observations');
  sim.time = 2.01;
  assert.equal(Math.floor(sim.time / sim.settings.memorySampleInterval), originalEpoch,
    'the later window must deliberately collide with the old numeric epoch');
  target.x = 310;
  sim.observe(second, [target]);
  assert.equal(first.memory.length, 2, 'a changed window invalidates its old deduplication epoch');
  assert.equal(first.memory.at(0).seenAt, originalTime);
  assert.equal(first.memory.at(1).sourceId, target.id);
  assert.equal(first.memory.at(1).seenAt, sim.time);
  assert.equal(first.memory.at(1).x, target.x);
});
