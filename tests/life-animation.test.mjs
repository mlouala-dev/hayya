import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';
import { HistoryBuffer } from '../web/history.js';
import { DEFAULT_SETTINGS, SETTING_GROUPS, normalizeSettings, MAX_LIFE_ANIMATION_DURATION } from '../web/settings.js';

function world(settings = {}, random = () => 0.25) {
  const sim = new Simulation(1000, 700, {
    initialCells: 1, maxCells: 30, autoRestart: false, restartDelay: 120,
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    birthChance: 1, upgradeChance: 0, reproductionCooldown: 5,
    newbornMaturityPeriod: 5, combatFailChance: 0, downgradeChance: 0,
    accelerationEnabled: false, baseSpeed: 5, wanderStrength: 0,
    boundaryDistance: 0, boundaryStrength: 0, memoryStrength: 0,
    ...settings,
  }, random);
  emptyPopulation(sim);
  return sim;
}

function emptyPopulation(sim) {
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
}

function tangentPair(sim, first = {}, second = {}) {
  const a = sim.addCell({ level: 1, x: 400, y: 350, angle: 0, ...first });
  const b = sim.addCell({ level: 1, x: 800, y: 350, angle: Math.PI, ...second });
  b.x = a.x + a.radius + b.radius; b.y = a.y;
  return [a, b];
}

test('life-animation settings expose short independent scene-time controls with safe defaults and bounds', () => {
  assert.equal(DEFAULT_SETTINGS.showLifeAnimations, true);
  assert.equal(DEFAULT_SETTINGS.birthAnimationDuration, 1);
  assert.equal(DEFAULT_SETTINGS.deathAnimationDuration, 0.8);
  assert.equal(MAX_LIFE_ANIMATION_DURATION, 3);
  const fields = SETTING_GROUPS.find(group => group.title === 'Appearance').fields;
  assert.equal(fields.filter(field => field.key === 'showLifeAnimations').length, 1);
  assert.equal(fields.find(field => field.key === 'showLifeAnimations').type, 'boolean');
  for (const key of ['birthAnimationDuration', 'deathAnimationDuration']) {
    const matches = fields.filter(field => field.key === key);
    assert.equal(matches.length, 1);
    assert.deepEqual([matches[0].type, matches[0].min, matches[0].max, matches[0].step], ['number', 0.1, 3, 0.1]);
  }
  const custom = normalizeSettings({ showLifeAnimations: false, birthAnimationDuration: 0.35, deathAnimationDuration: 2.25 });
  assert.deepEqual([custom.showLifeAnimations, custom.birthAnimationDuration, custom.deathAnimationDuration], [false, 0.35, 2.25]);
  assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(custom))), custom);
  const bounded = normalizeSettings({ birthAnimationDuration: -10, deathAnimationDuration: 30 });
  assert.deepEqual([bounded.birthAnimationDuration, bounded.deathAnimationDuration], [0.1, 3]);
  for (const invalid of [undefined, null, '1', NaN, Infinity, {}, []]) {
    const settings = normalizeSettings({ showLifeAnimations: invalid, birthAnimationDuration: invalid, deathAnimationDuration: invalid });
    assert.deepEqual([settings.showLifeAnimations, settings.birthAnimationDuration, settings.deathAnimationDuration], [true, 1, 0.8]);
  }
});

test('actual death captures one immutable-heading event even when corpse visibility or animations are disabled', () => {
  for (const factionMode of [false, true]) for (const corpseDuration of [0, 8]) {
    const sim = world({ factionMode, corpseDuration, showLifeAnimations: false });
    const cell = sim.addCell({ level: 4, factionId: 1, x: 320, y: 230, angle: 2.34 });
    sim.time = 4.25;
    const expected = { id: cell.id, x: cell.x, y: cell.y, radius: cell.radius, angle: cell.angle, level: cell.level, diedAt: sim.time };
    const population = sim.cells.length;
    let draws = 0; sim.random = () => { draws++; return 0.25; };
    sim.kill(cell);
    assert.ok(sim.deathEvents instanceof HistoryBuffer);
    assert.equal(sim.deathEvents.length, 1); assert.equal(sim.stats.deaths, 1);
    const event = sim.deathEvents.at(0);
    for (const [key, value] of Object.entries(expected)) assert.equal(event[key], value, key);
    if (factionMode) assert.equal(event.factionId, 1);
    else assert.equal(Object.hasOwn(event, 'factionId'), false);
    assert.equal(sim.corpses.length, corpseDuration ? 1 : 0);
    assert.equal(sim.cells.length, population, 'visual fragments never create simulation cells');
    assert.equal(sim.cells.filter(item => item.alive).length, 0); assert.equal(sim.byId.has(cell.id), false);
    cell.angle = -1.2; cell.x = 800;
    assert.equal(event.angle, 2.34); assert.equal(event.x, 320, 'event geometry is captured rather than tracking the dead cell');
    sim.kill(cell);
    assert.equal(sim.deathEvents.length, 1); assert.equal(sim.stats.deaths, 1);
    assert.equal(draws, 0, 'capturing and replaying a death must consume no simulation randomness');
  }
});

test('surviving downgrades and maturity-protected counterkills emit no death fragments', () => {
  const surviving = world({ downgradeChance: 1 });
  const [hunter, survivor] = tangentPair(surviving, { level: 3 }, { level: 2 });
  surviving.resolveContacts();
  assert.equal(surviving.stats.fights, 1); assert.equal(surviving.stats.downgrades, 1);
  assert.equal(hunter.alive, true); assert.equal(survivor.alive, true); assert.equal(survivor.level, 1);
  assert.equal(surviving.stats.deaths, 0); assert.equal(surviving.deathEvents.length, 0);
  const protectedFight = world({ combatFailChance: 1 });
  const [adult, young] = tangentPair(protectedFight, { level: 2 }, { level: 1, generation: 1 });
  protectedFight.resolveContacts();
  assert.equal(protectedFight.stats.failedAttacks, 1);
  assert.equal(adult.alive, true); assert.equal(young.alive, true);
  assert.equal(protectedFight.stats.deaths, 0); assert.equal(protectedFight.deathEvents.length, 0);
  const lethal = world({ corpseDuration: 0 });
  const [, victim] = tangentPair(lethal, { level: 3 }, { level: 1 });
  lethal.resolveContacts();
  assert.equal(victim.alive, false); assert.equal(lethal.stats.deaths, 1);
  assert.equal(lethal.deathEvents.length, 1); assert.equal(lethal.deathEvents.at(0).id, victim.id);
});

test('death event storage remains bounded and reuses its records without particle cells or extra kill randomness', () => {
  const sim = world({ corpseDuration: 0 }), history = sim.deathEvents;
  let records;
  for (let i = 0; i < 300; i++) {
    const cell = sim.addCell({ x: 500, y: 350, angle: i / 20 });
    let draws = 0; const random = sim.random;
    sim.random = () => { draws++; return 0.25; };
    sim.kill(cell); sim.random = random;
    assert.equal(draws, 0);
    assert.equal(sim.cells.filter(item => item.alive).length, 0);
    emptyPopulation(sim);
    if (i === 127) records = new Set(history);
    if (i > 127) assert.ok([...history].every(event => records.has(event)), 'a full history must recycle existing event records');
  }
  assert.equal(history.capacity, 128); assert.equal(history.length, 128);
  assert.equal(history.slots.filter(Boolean).length, 128); assert.equal(new Set(history).size, 128);
  assert.equal(sim.stats.deaths, 300); assert.equal(sim.corpses.length, 0);
  const ids = history.map(event => event.id);
  assert.ok(ids.every((id, index) => !index || id > ids[index - 1]), 'the ring retains chronological death order after wrapping');
});

test('death retention uses three scene seconds independently of display duration and read-only iteration', () => {
  for (const [showLifeAnimations, deathAnimationDuration, corpseDuration] of [[false, 0.1, 0], [true, 3, 60]]) {
    const sim = world({ showLifeAnimations, deathAnimationDuration, corpseDuration });
    const cell = sim.addCell({ x: 500, y: 350, angle: 0.7 });
    sim.kill(cell); emptyPopulation(sim);
    const history = sim.deathEvents, event = history.at(0), version = history.version;
    for (let i = 0; i < 50; i++) { assert.equal([...history][0], event); assert.equal(history.length, 1); }
    for (const duration of [0, -1, NaN]) sim.step(duration);
    assert.equal(history.version, version); assert.equal(sim.time, 0);
    sim.step(1); sim.step(1); sim.step(0.99);
    assert.equal(history.length, 1, 'short/disabled rendering must not shorten retained event history');
    sim.step(0.01);
    assert.equal(history.length, 0, 'the maximum supported visual age bounds retained storage');
    assert.equal(sim.corpses.length, corpseDuration ? 1 : 0, 'logical corpse lifetime remains independent');
  }
});

test('resize scales captured death geometry while reset clears events and retains reusable storage', () => {
  const sim = world({ factionMode: true });
  const cell = sim.addCell({ level: 3, factionId: 1, x: 300, y: 200, angle: -0.75 });
  sim.time = 2.5; sim.kill(cell);
  const history = sim.deathEvents, event = history.at(0), before = { ...event };
  sim.resize(2000, 350);
  assert.equal(event.x, before.x * 2); assert.equal(event.y, before.y * 0.5);
  assert.equal(event.radius, before.radius * 0.5);
  for (const key of ['id', 'angle', 'level', 'factionId', 'diedAt']) assert.equal(event[key], before[key]);
  sim.reset();
  assert.equal(sim.deathEvents, history); assert.equal(history.length, 0);
  emptyPopulation(sim);
  const next = sim.addCell({ level: 1, factionId: 0, x: 500, y: 250, angle: 0.5 });
  sim.kill(next);
  assert.equal(history.at(0), event, 'reset must reuse the earlier record slot');
  assert.equal(event.factionId, 0); assert.equal(event.level, 1); assert.equal(event.angle, 0.5);
  sim.applySettings({ ...sim.settings, factionMode: false });
  emptyPopulation(sim);
  sim.kill(sim.addCell({ x: 500, y: 250, angle: -1 }));
  assert.equal(history.at(0), event);
  assert.equal(Object.hasOwn(event, 'factionId'), false, 'a recycled normal-mode record must discard its former faction');
});

test('initial cells, debug-style founders and natural newborns retain real birth times and full physical bodies', () => {
  const initial = new Simulation(1000, 700, {
    initialCells: 2, minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    showLifeAnimations: true,
  }, () => 0.25);
  assert.ok(initial.cells.every(cell => cell.bornAt === 0 && cell.generation === 0 && cell.radius === cell.naturalRadius));
  const sim = world(); sim.time = 3.5;
  const founder = sim.addCell({ level: 2, x: 100, y: 100 });
  assert.equal(founder.bornAt, 3.5); assert.equal(founder.generation, 0); assert.equal(founder.radius, founder.naturalRadius);
  emptyPopulation(sim); tangentPair(sim);
  sim.time = 4.25; sim.resolveContacts();
  const newborn = sim.cells.find(cell => cell.generation === 1);
  assert.ok(newborn); assert.equal(newborn.bornAt, 4.25); assert.equal(newborn.radius, newborn.naturalRadius);
  assert.equal(sim.isMature(newborn), false, 'a short visual growth never clears biological maturity');
  assert.equal(newborn.cooldown, sim.settings.reproductionCooldown);
});

function physicalState(sim) {
  return {
    time: sim.time, stats: { ...sim.stats }, radiusScale: sim.radiusScale,
    contacts: [...sim.contacts.keys()], deaths: sim.deathEvents.map(event => ({ ...event })),
    cells: sim.cells.map(cell => ({ id: cell.id, x: cell.x, y: cell.y, angle: cell.angle, level: cell.level,
      radius: cell.radius, naturalRadius: cell.naturalRadius, speed: cell.speed, vision: cell.vision,
      cooldown: cell.cooldown, bornAt: cell.bornAt, generation: cell.generation, state: cell.state, targetId: cell.targetId,
      eaten: cell.eaten, experience: cell.experience,
      tail: cell.tail.map(point => ({ x: point.x, y: point.y })),
      memory: cell.memory.map(mark => ({ x: mark.x, y: mark.y, level: mark.level, sourceId: mark.sourceId, seenAt: mark.seenAt })),
    })),
  };
}

function seededWorld() {
  let seed = 42, draws = 0;
  const random = () => { draws++; seed = Math.imul(seed, 1664525) + 1013904223 | 0; return (seed >>> 0) / 4294967296; };
  const sim = world({}, random);
  const a = sim.addCell({ x: 200, y: 250, angle: 0 });
  const b = sim.addCell({ x: 500, y: 250, angle: Math.PI });
  b.x = a.x + a.radius + b.radius;
  const hunter = sim.addCell({ level: 3, x: 700, y: 500, angle: 0 });
  const victim = sim.addCell({ x: 900, y: 500, angle: Math.PI });
  victim.x = hunter.x + hunter.radius + victim.radius;
  sim.resolveContacts();
  assert.equal(sim.stats.births, 1); assert.equal(sim.stats.deaths, 1);
  return { sim, draws: () => draws };
}

test('animation toggles, durations and render quality preserve physics, event retention and future seeded RNG', () => {
  const baseline = seededWorld(), variant = seededWorld();
  const before = physicalState(variant.sim), environment = variant.sim.environment;
  const draws = variant.draws(), diagnostics = { ...variant.sim.diagnostics };
  for (const [showLifeAnimations, birthAnimationDuration, deathAnimationDuration, qualityMode] of [
    [true, 1, 0.8, 'high'], [true, 0.1, 3, 'medium'], [false, 3, 0.1, 'low'],
  ]) {
    variant.sim.applySettings({ ...variant.sim.settings, showLifeAnimations, birthAnimationDuration, deathAnimationDuration, qualityMode });
    assert.deepEqual(physicalState(variant.sim), before); assert.equal(variant.sim.environment, environment);
    assert.deepEqual(variant.sim.diagnostics, diagnostics); assert.equal(variant.draws(), draws);
  }
  for (const key of ['showLifeAnimations', 'birthAnimationDuration', 'deathAnimationDuration', 'qualityMode'])
    assert.notEqual(variant.sim.settings[key], baseline.sim.settings[key]);
  for (let tick = 0; tick < 240; tick++) {
    baseline.sim.step(1 / 60); variant.sim.step(1 / 60);
    assert.deepEqual(physicalState(variant.sim), physicalState(baseline.sim));
  }
  assert.equal(variant.draws(), baseline.draws());
});
