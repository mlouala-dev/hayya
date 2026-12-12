import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation, RectangleBoundary, generateName, combatFailureChance } from '../web/sim.js';
import { DEFAULT_SETTINGS, normalizeSettings } from '../web/settings.js';

function random(seed = 42) {
  return () => { seed |= 0; seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
function empty(settings = {}, rng = random()) {
  const sim = new Simulation(1000, 700, { ...DEFAULT_SETTINGS, minimumWalkableDesktop: 100, minimumWalkableMobile: 100, autoRestart: false, wanderStrength: 0, ...settings }, rng);
  sim.cells = [];
  return sim;
}
const overlap = sim => [sim.addCell({ x: 500, y: 350, angle: 0 }), sim.addCell({ x: 501, y: 350, angle: Math.PI })];

function addTouchingPrey(sim, hunter, options = {}) {
  const prey = sim.addCell({ level: 1, x: 800, y: 550, ...options });
  prey.x = hunter.x + hunter.radius + prey.radius;
  prey.y = hunter.y;
  return prey;
}

test('settings reject malformed persistence, clamp probabilities and preserve ten valid colors', () => {
  const settings = normalizeSettings({ initialCells: 9999, maxCells: 3, baseSpeed: NaN, birthChance: -1,
    backgroundColor: 'url(evil)', autoRestart: 'false', levelColors: ['#123456', 'bad'], renderScale: 9 });
  assert.equal(settings.initialCells, 3);
  assert.equal(settings.baseSpeed, DEFAULT_SETTINGS.baseSpeed);
  assert.equal(settings.birthChance, 0);
  assert.equal(settings.backgroundColor, DEFAULT_SETTINGS.backgroundColor);
  assert.equal(settings.autoRestart, true);
  assert.equal(settings.levelColors.length, 10);
  assert.equal(settings.levelColors[0], '#123456');
  assert.equal(settings.levelColors[1], DEFAULT_SETTINGS.levelColors[1]);
  assert.equal(settings.renderScale, 2);
  assert.deepEqual(normalizeSettings(null), normalizeSettings());
});

test('names contain two to four pronounceable syllables', () => {
  const rng = random();
  for (let i = 0; i < 100; i++) assert.match(generateName(rng), /^[A-Z][a-z](?:[a-z]{2}){1,3}$/);
});

test('default scene starts with two cells; traits grow and decay exponentially by level', () => {
  const sim = new Simulation(1000, 700, DEFAULT_SETTINGS, () => 0.5);
  assert.equal(sim.cells.length, 2);
  const first = sim.cells[0];
  const top = sim.addCell({ level: 10 });
  assert.ok(top.radius > first.radius);
  assert.ok(top.speed < first.speed);
  assert.ok(top.vision < first.vision);
  assert.equal(top.radius / first.radius, DEFAULT_SETTINGS.radiusGrowth ** 9);
});

test('cells roll sizes within their current level range and retain them through live settings edits and resize', () => {
  const sim = empty();
  const originalRadii = new Map();
  for (const level of [1, 6, 10]) {
    const levelRadius = sim.settings.baseRadius * sim.settings.radiusGrowth ** (level - 1);
    sim.random = () => 0;
    const small = sim.addCell({ level, x: 200, y: level * 50 });
    sim.random = () => 0.999;
    const large = sim.addCell({ level, x: 700, y: level * 50 });
    assert.equal(small.radius, levelRadius * 0.5);
    assert.ok(large.radius >= levelRadius * 1.49 && large.radius <= levelRadius * 1.5);
    originalRadii.set(small, small.radius);
    originalRadii.set(large, large.radius);
  }

  sim.random = () => assert.fail('resizing an existing cell must keep its original size roll');
  sim.applySettings({ ...sim.settings, radiusVariation: 0 });
  for (const cell of sim.cells) {
    assert.equal(cell.radius, sim.settings.baseRadius * sim.settings.radiusGrowth ** (cell.level - 1));
  }
  sim.applySettings({ ...sim.settings, radiusVariation: DEFAULT_SETTINGS.radiusVariation });
  sim.resize(1100, 750);
  for (const cell of sim.cells) assert.equal(cell.radius, originalRadii.get(cell));
  assertSeparated(sim);
});

test('large levels retain size variation within the physical radius limit on compact screens', () => {
  const sim = new Simulation(100, 100, {
    initialCells: 1, startLevel: 10, minimumWalkableDesktop: 100, baseRadius: 24, radiusGrowth: 1.4,
  }, () => 0);
  const [small] = sim.cells;
  sim.random = () => 0.999;
  const large = sim.addCell({ level: 10, x: 75, y: 75 });
  assert.equal(small.radius, 11);
  assert.equal(large.radius, 22);
  assertSeparated(sim);
});

test('same-level touch produces one upgraded newborn and applies both cooldowns', () => {
  const sim = empty({ birthChance: 1, upgradeChance: 1 });
  const parents = overlap(sim);
  sim.step(1 / 60);
  assert.equal(sim.stats.births, 1);
  assert.equal(sim.cells.length, 3);
  assert.equal(sim.cells[2].level, 2);
  assert.equal(sim.cells[2].generation, 1);
  assert.ok(parents.every(cell => cell.cooldown > 4.9));
});

test('failed mating retries after cooldown without requiring a new contact', () => {
  const sim = empty({ birthChance: 0, reproductionCooldown: 0.5, baseSpeed: 5 });
  const parents = overlap(sim);
  for (const parent of parents) parent.speed = 0;
  sim.resolveContacts();
  assert.ok(parents.every(cell => cell.cooldown > 0));
  assert.equal(sim.contacts.size, 0, 'reproduction uses personal cooldowns rather than a contact latch');
  sim.settings.birthChance = 1;
  sim.random = () => 0;
  sim.step(0.4);
  assert.equal(sim.stats.births, 0);
  sim.step(0.15);
  assert.equal(sim.stats.births, 1);
  assert.equal(sim.contacts.size, 0);
});

test('level cap is respected for upgraded births and population cap blocks additions', () => {
  const sim = empty({ birthChance: 1, upgradeChance: 1, maxCells: 3 });
  const parents = overlap(sim);
  parents.forEach(cell => { cell.level = 9; sim.updateTraits(cell); });
  let chooseEncounter = true;
  sim.random = () => {
    if (chooseEncounter) { chooseEncounter = false; return 0.99; }
    return 0.25; // Below the level-9 birth odds, even with its fertility penalty.
  };
  sim.step(1 / 60);
  assert.equal(sim.cells[2].level, 10);
  assert.equal(sim.addCell(), null);
});

test('superior wins guaranteed fight, gains tail allowance and leaves visible corpse', () => {
  const sim = empty({ combatFailChance: 0, downgradeChance: 0, corpseDuration: 2 });
  const superior = sim.addCell({ level: 5, x: 500, y: 350 });
  const inferior = sim.addCell({ level: 1, x: 501, y: 350 });
  const before = sim.tailCapacity(superior);
  sim.step(1 / 60);
  assert.equal(sim.stats.fights, 1);
  assert.equal(sim.stats.deaths, 1);
  assert.equal(sim.cells.length, 1);
  assert.equal(superior.eaten, 1);
  assert.ok(sim.tailCapacity(superior) > before);
  assert.equal(sim.corpses[0].id, inferior.id);
  sim.step(0.5);
  assert.ok(superior.memory.some(mark => mark.kind === 'corpse'));
  sim.step(1); sim.step(1);
  assert.equal(sim.corpses.length, 0);
});

test('defeated cells can downgrade and combat is latched through overlap', () => {
  const sim = empty({ combatFailChance: 0, downgradeChance: 1 });
  sim.addCell({ level: 5, x: 500, y: 350 });
  const inferior = sim.addCell({ level: 3, x: 501, y: 350 });
  sim.step(1 / 60);
  assert.equal(inferior.level, 2);
  assert.equal(sim.cells.length, 2);
  sim.step(1 / 60);
  assert.equal(sim.stats.fights, 1);
});

test('a failed attack defeats the superior; failure probability decreases with level gap', () => {
  assert.equal(combatFailureChance(2, 1), 0.1);
  assert.ok(Math.abs(combatFailureChance(10, 1) - 0.01) < 1e-12);
  for (let level = 3; level <= 10; level++) assert.ok(combatFailureChance(level, 1) < combatFailureChance(level - 1, 1));
  // Constant 0.05 fails against a gap of 1 at 10%, succeeds with a gap of 9.
  const fight = gap => {
    const sim = empty({ combatFailChance: 0.1, downgradeChance: 0 }, () => 0.05);
    const superior = sim.addCell({ level: 1 + gap, x: 500, y: 350 });
    const inferior = sim.addCell({ level: 1, x: 501, y: 350 });
    sim.step(1 / 60);
    return { sim, superior, inferior };
  };
  const near = fight(1), far = fight(9);
  assert.equal(near.sim.cells[0].id, near.inferior.id);
  assert.equal(near.sim.stats.failedAttacks, 1);
  assert.equal(far.sim.cells[0].id, far.superior.id);
  assert.equal(far.sim.stats.failedAttacks, 0);
});

test('vision respects range; observer stores prey/enemy traces and stale memory fades', () => {
  const sim = empty({ memoryDuration: 1, visionDistance: 100, baseSpeed: 5 });
  const observer = sim.addCell({ level: 3, x: 500, y: 350 });
  sim.addCell({ level: 1, x: 550, y: 350 });
  sim.addCell({ level: 5, x: 500, y: 400 });
  const hidden = sim.addCell({ level: 10, x: 900, y: 600 });
  sim.step(1 / 60);
  assert.ok(observer.memory.some(mark => mark.kind === 'prey'));
  assert.ok(observer.memory.some(mark => mark.kind === 'enemy'));
  assert.ok(observer.memory.every(mark => mark.sourceId !== hidden.id));
  sim.cells = [observer];
  const initialStrength = observer.memory.at(0).strength;
  sim.step(0.5);
  assert.ok(observer.memory.at(0).strength < initialStrength);
  sim.step(1);
  assert.equal(observer.memory.length, 0);
});

test('same-level attraction, immediate fleeing and memory guidance have priorities', () => {
  const sim = empty({ visionDistance: 500 });
  const observer = sim.addCell({ level: 3, x: 500, y: 350 });
  const friend = sim.addCell({ level: 3, x: 650, y: 350 });
  sim.addCell({ level: 1, x: 600, y: 350 });
  sim.step(1 / 60);
  assert.equal(observer.state, 'seeking');
  assert.equal(observer.targetId, friend.id);
  sim.addCell({ level: 10, x: 500, y: 450 });
  sim.step(1 / 60);
  assert.equal(observer.state, 'fleeing');
  sim.cells = [observer];
  sim.step(1 / 60);
  assert.equal(observer.state, 'remembering');
});

test('signed-distance boundaries gently repel and accept future custom fields', () => {
  const sim = empty({ boundaryDistance: 150, boundaryStrength: 8 });
  const cell = sim.addCell({ x: 50, y: 350, angle: Math.PI });
  for (let i = 0; i < 120; i++) sim.step(1 / 60);
  assert.ok(cell.x > 50);
  assert.ok(cell.x >= cell.radius);
  assert.equal(new RectangleBoundary(100, 80).sample(10, 20)[0].distance, 10);
  let samples = 0;
  sim.boundaries.push({ sample() { samples++; return { distance: 10, normal: { x: 0, y: 1 } }; } });
  sim.step(1 / 60);
  assert.ok(samples > 0);
});

test('a boundary turn persists so a wandering cell leaves the border behind', () => {
  const sim = empty({ boundaryDistance: 150, boundaryStrength: 8, wanderStrength: 0 });
  const cell = sim.addCell({ x: 50, y: 350, angle: Math.PI });
  for (let i = 0; i < 900; i++) sim.step(1 / 60);
  assert.ok(cell.x > 300, 'the cell should explore the interior instead of returning to its old wall heading');
});

test('resize scales traces and positions; extreme small screens stay finite', () => {
  const sim = empty();
  const cell = sim.addCell({ x: 500, y: 350 });
  sim.step(0.1);
  const originalX = cell.x;
  sim.resize(500, 350);
  assert.equal(cell.x, originalX / 2);
  sim.resize(1, 1);
  for (let i = 0; i < 60; i++) sim.step(1 / 60);
  assert.ok(Number.isFinite(cell.x) && Number.isFinite(cell.y));
  assert.ok(cell.x >= cell.radius && cell.x <= 1 - cell.radius);
});

test('memory and tails remain bounded during a long accelerated population run', () => {
  const sim = new Simulation(1280, 720, { initialCells: 35, maxCells: 60, maxMemory: 40, maxTailLength: 50, autoRestart: false }, random(2026));
  for (let i = 0; i < 45; i++) sim.step(1);
  assert.ok(sim.time > 44);
  assert.ok(sim.cells.length > 0);
  assert.ok(sim.cells.length <= 60);
  for (const cell of sim.cells) {
    assert.ok([cell.x, cell.y, cell.angle, cell.radius, cell.speed, cell.vision].every(Number.isFinite));
    assert.ok(cell.memory.length <= 40);
    assert.ok(cell.tail.length <= 50);
    assert.ok(cell.level >= 1 && cell.level <= 10);
    assert.ok(cell.x >= cell.radius && cell.x <= sim.width - cell.radius);
    assert.ok(cell.y >= cell.radius && cell.y <= sim.height - cell.radius);
  }
});

test('lonely scenes renew only when enabled, and invalid time does not advance', () => {
  const sim = new Simulation(1000, 700, { initialCells: 2, autoRestart: true, restartDelay: 1 }, random());
  sim.cells.length = 1;
  sim.step(NaN); sim.step(-1); sim.step(0);
  assert.equal(sim.time, 0);
  sim.step(0.5); sim.step(0.6);
  assert.equal(sim.cells.length, 2);
  assert.ok(sim.time < 0.2);
});

const separationTolerance = 1e-5;
function assertSeparated(sim) {
  for (let i = 0; i < sim.cells.length; i++) {
    const a = sim.cells[i];
    assert.ok(a.x >= a.radius - separationTolerance && a.x <= sim.width - a.radius + separationTolerance, `${a.name} stays inside horizontal bounds`);
    assert.ok(a.y >= a.radius - separationTolerance && a.y <= sim.height - a.radius + separationTolerance, `${a.name} stays inside vertical bounds`);
    for (let j = i + 1; j < sim.cells.length; j++) {
      const b = sim.cells[j];
      const gap = Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius;
      assert.ok(gap >= -separationTolerance, `cells ${a.id}/${b.id} overlap by ${-gap}px`);
    }
  }
}

test('lower-level cells wander more widely and turn faster than higher-level cells', () => {
  const angleAfterStep = level => {
    const sim = empty({ wanderStrength: 1, orientationDecay: 0.9, boundaryStrength: 0, memoryStrength: 0 });
    const cell = sim.addCell({ level, x: 500, y: 350, angle: 0 });
    cell.phase = cell.phase2 = 0;
    sim.step(1 / 60);
    return { cell, angle: Math.abs(cell.angle) };
  };
  const low = angleAfterStep(1), high = angleAfterStep(10);
  assert.ok(low.cell.wanderStrength > high.cell.wanderStrength);
  assert.ok(low.cell.turnRate > high.cell.turnRate);
  assert.ok(low.angle > high.angle * 2, 'level decay must affect actual movement, not only exposed traits');

  const turning = level => {
    const sim = empty({ wanderStrength: 0, orientationDecay: 0.9, boundaryStrength: 0 });
    const cell = sim.addCell({ level, x: 500, y: 350, angle: 0 });
    const target = { id: 999, level: 1, x: 500, y: 500, radius: 7, cooldown: 0, alive: true };
    sim.move(cell, [target], 1 / 60);
    return Math.abs(cell.angle);
  };
  assert.ok(turning(2) > turning(10), 'chasing and directed turns also become less agile with level');
  const unchanged = empty({ orientationDecay: 1 });
  const first = unchanged.addCell({ level: 1 });
  const last = unchanged.addCell({ level: 10 });
  assert.equal(first.turnRate, last.turnRate);
  assert.equal(first.wanderStrength, last.wanderStrength);
});

test('tangential same-level partners converge and reproduce instead of orbiting', () => {
  for (const level of [1, 2, 3]) for (const bearing of [0, Math.PI / 2]) for (const clockwise of [-1, 1]) {
    const sim = empty({ birthChance: 1, upgradeChance: 0, maxCells: 3, boundaryStrength: 0, memoryStrength: 0 });
    const dx = Math.cos(bearing) * 20, dy = Math.sin(bearing) * 20;
    const a = sim.addCell({ level, x: 500 - dx, y: 350 - dy, angle: bearing - clockwise * Math.PI / 2 });
    const b = sim.addCell({ level, x: 500 + dx, y: 350 + dy, angle: bearing + clockwise * Math.PI / 2 });
    const traits = [a.speed, a.turnRate, b.speed, b.turnRate];
    for (let step = 0; step < 300 && sim.stats.births === 0; step++) {
      const previousA = a.angle, previousB = b.angle;
      sim.step(1 / 60);
      assertSeparated(sim);
      assert.ok(Math.abs(a.angle - previousA) <= Math.PI * a.turnRate / 60 + 1e-10, 'arrival must preserve the existing turning response');
      assert.ok(Math.abs(b.angle - previousB) <= Math.PI * b.turnRate / 60 + 1e-10, 'arrival must not snap either heading');
    }
    assert.equal(sim.stats.births, 1, `level ${level} partners must reach contact from either tangential direction`);
    assert.deepEqual([a.speed, a.turnRate, b.speed, b.turnRate], traits, 'arrival speed must not mutate level traits');
  }
});

test('partner arrival scales with maximum speed and minimum turning response', () => {
  const sim = empty({ birthChance: 1, upgradeChance: 0, maxCells: 3, baseSpeed: 200, turnRate: 0.3, boundaryStrength: 0, memoryStrength: 0 });
  const a = sim.addCell({ x: 480, y: 350, angle: -Math.PI / 2 });
  const b = sim.addCell({ x: 520, y: 350, angle: Math.PI / 2 });
  for (let step = 0; step < 1200 && sim.stats.births === 0; step++) {
    sim.step(1 / 60);
    assertSeparated(sim);
  }
  assert.equal(sim.stats.births, 1, 'even fast cells with a slow turn response must escape the pursuit orbit');
  assert.equal(a.speed, 200);
  assert.equal(b.speed, 200);
});

test('partner arrival keeps moving forward and leaves other steering speeds unchanged', () => {
  const sim = empty({ boundaryStrength: 0, memoryStrength: 0 });
  const cell = sim.addCell({ level: 2, x: 500, y: 350, angle: -Math.PI / 2 });
  const mate = sim.addCell({ level: 2, x: 530, y: 350, angle: Math.PI / 2 });
  const step = visible => {
    const x = cell.x, y = cell.y;
    sim.move(cell, visible, 1 / 60);
    const dx = cell.x - x, dy = cell.y - y;
    assert.ok(dx * Math.cos(cell.angle) + dy * Math.sin(cell.angle) > 0, 'arrival must keep moving forward');
    return Math.hypot(dx, dy);
  };
  const approachDistance = step([mate]);
  assert.equal(cell.state, 'seeking');
  assert.ok(approachDistance < cell.speed / 60 * 0.95, 'a close turning partner should ease its speed');
  const enemy = sim.addCell({ level: 3, x: 500, y: 390 });
  assert.ok(Math.abs(step([mate, enemy]) - cell.speed / 60) < 1e-9, 'an available mate must never slow immediate flight');
  assert.equal(cell.state, 'fleeing');
  const prey = sim.addCell({ level: 1, x: 550, y: 350 });
  assert.ok(Math.abs(step([prey]) - cell.speed / 60) < 1e-9);
  assert.equal(cell.state, 'chasing');
  assert.ok(Math.abs(step([]) - cell.speed / 60) < 1e-9);
  assert.equal(cell.state, 'wandering');
  mate.x = 700;
  assert.ok(Math.abs(step([mate]) - cell.speed / 60) < 1e-9, 'distant partners retain normal travel speed');
});

test('cells are separated immediately at coincident spawns, including near walls', () => {
  const sim = empty({ birthChance: 0, baseRadius: 12 });
  for (let i = 0; i < 16; i++) {
    assert.ok(sim.addCell({ level: 1 + i % 5, x: i < 8 ? 1 : 999, y: i < 8 ? 1 : 699 }));
    assertSeparated(sim);
  }
  const crowded = new Simulation(1, 1, { ...DEFAULT_SETTINGS, initialCells: 80, maxCells: 80, autoRestart: false }, random());
  assert.ok(crowded.cells.length > 0);
  assert.ok(crowded.cells.length < 80, 'impossible additional spawns must be refused');
  assertSeparated(crowded);
});

test('cell bodies remain separate while mating, fighting, and moving in a crowd', () => {
  const sim = new Simulation(640, 420, { ...DEFAULT_SETTINGS, initialCells: 35, maxCells: 55, birthChance: 1, baseSpeed: 120, autoRestart: false }, random(20261024));
  assertSeparated(sim);
  for (let i = 0; i < 360; i++) {
    sim.step(1 / 60);
    assertSeparated(sim);
  }
  assert.ok(sim.stats.births > 0, 'physical separation must still permit reproduction on touch');

  const fight = empty({ combatFailChance: 0, downgradeChance: 0 });
  const hunter = fight.addCell({ level: 5, x: 500, y: 350, angle: 0 });
  const prey = addTouchingPrey(fight, hunter, { angle: Math.PI });
  fight.step(1 / 60);
  assert.ok(!fight.cells.includes(prey), 'touching separated bodies must still trigger combat');
  assertSeparated(fight);
});

test('resize and larger-radius settings preserve living cells without overlapping bodies', () => {
  const sim = new Simulation(640, 420, { ...DEFAULT_SETTINGS, initialCells: 18, birthChance: 0, autoRestart: false }, random(2026));
  const ids = sim.cells.map(cell => cell.id);
  sim.applySettings({ ...sim.settings, baseRadius: 24, radiusGrowth: 1.4 });
  assert.deepEqual(sim.cells.map(cell => cell.id), ids);
  assertSeparated(sim);
  sim.resize(45, 30);
  assert.deepEqual(sim.cells.map(cell => cell.id), ids, 'resize must not silently remove life to make it fit');
  assertSeparated(sim);
  for (let i = 0; i < 60; i++) {
    sim.step(1 / 60);
    assertSeparated(sim);
  }
});

test('newborns cannot harm prey until their configurable maturity period expires', () => {
  const sim = empty({ newbornMaturityPeriod: 5, combatFailChance: 0, downgradeChance: 1 });
  const newborn = sim.addCell({ level: 5, x: 500, y: 350, generation: 1, angle: 0 });
  const prey = sim.addCell({ level: 3, x: 600, y: 350, angle: 0 });
  assert.equal(sim.canKill(newborn), false);
  sim.step(1 / 60);
  assert.notEqual(newborn.state, 'chasing', 'newborns should not pursue prey they cannot harm');
  newborn.x = 500; newborn.y = 350; prey.x = 500 + newborn.radius + prey.radius; prey.y = 350;
  sim.step(1 / 60);
  assert.ok(sim.cells.includes(prey));
  assert.equal(prey.level, 3, 'the maturity period also prevents downgrade damage');
  assert.equal(newborn.eaten, 0);
  assert.equal(sim.stats.deaths, 0);
  assertSeparated(sim);

  sim.cells = [newborn];
  for (let i = 0; i < 4; i++) sim.step(1);
  sim.step(0.9);
  assert.equal(sim.canKill(newborn), false);
  sim.step(0.1);
  assert.equal(sim.canKill(newborn), true);
  const nextPrey = addTouchingPrey(sim, newborn);
  sim.step(1 / 60);
  assert.ok(!sim.cells.includes(nextPrey));
  assert.equal(newborn.eaten, 1);
});

test('natural births receive the delay; adults and zero-delay newborns may fight immediately', () => {
  const birth = empty({ birthChance: 1, upgradeChance: 1, newbornMaturityPeriod: 5 });
  overlap(birth);
  birth.step(1 / 60);
  const newborn = birth.cells.find(cell => cell.generation === 1);
  assert.ok(newborn);
  assert.ok(newborn.bornAt <= birth.time && newborn.bornAt >= birth.time - 1 / 60);
  assert.equal(birth.canKill(newborn), false);
  assertSeparated(birth);

  for (const generation of [0, 1]) {
    const sim = empty({ newbornMaturityPeriod: generation === 0 ? 60 : 0, combatFailChance: 0, downgradeChance: 0 });
    const hunter = sim.addCell({ level: 3, generation, x: 500, y: 350 });
    const prey = addTouchingPrey(sim, hunter);
    assert.equal(sim.canKill(hunter), true);
    sim.step(1 / 60);
    assert.ok(!sim.cells.includes(prey));
    assert.equal(hunter.eaten, 1);
  }
  const normalized = normalizeSettings({ newbornMaturityPeriod: -10, orientationDecay: 50 });
  assert.equal(normalized.newbornMaturityPeriod, 0);
  assert.equal(normalized.orientationDecay, 1);
});

test('newborn maturity period does not grant immunity or allow counterkills on failed adult attacks', () => {
  const failed = empty({ newbornMaturityPeriod: 5, combatFailChance: 1, downgradeChance: 0 }, () => 0.5);
  const adult = failed.addCell({ level: 2, x: 500, y: 350 });
  const newborn = addTouchingPrey(failed, adult, { generation: 1 });
  failed.step(1 / 60);
  assert.ok(failed.cells.includes(adult), 'a harmless newborn cannot kill the adult when its attack fails');
  assert.equal(newborn.eaten, 0);

  const successful = empty({ newbornMaturityPeriod: 5, combatFailChance: 0, downgradeChance: 0 });
  const hunter = successful.addCell({ level: 3, x: 500, y: 350 });
  const youngPrey = addTouchingPrey(successful, hunter, { generation: 1 });
  successful.step(1 / 60);
  assert.ok(!successful.cells.includes(youngPrey), 'the delay prevents killing, not being killed');
  assert.equal(hunter.eaten, 1);
});

test('a continuously touching newborn can attack once its delay expires, and delay edits use its existing age', () => {
  // Keep this timer/contact-latch fixture continuously touching; an escape
  // burst would correctly let the prey leave contact before eligibility.
  const sim = empty({ newbornMaturityPeriod: 0.1, combatFailChance: 0, downgradeChance: 0,
    baseSpeed: 5, speedDecay: 1, boundaryStrength: 0, memoryStrength: 0, accelerationEnabled: false });
  const newborn = sim.addCell({ level: 3, generation: 1, x: 500, y: 350, angle: 0 });
  const prey = addTouchingPrey(sim, newborn, { angle: 0 });
  sim.step(0.09);
  assert.equal(sim.canKill(newborn), false);
  assert.ok(sim.cells.includes(prey));
  assertSeparated(sim);
  sim.step(0.02);
  assert.equal(sim.canKill(newborn), true);
  assert.ok(!sim.cells.includes(prey), 'the protected encounter must not leave a stale latch after age eligibility changes');

  const edited = empty({ newbornMaturityPeriod: 5 });
  const young = edited.addCell({ generation: 1, x: 500, y: 350 });
  edited.step(1); edited.step(1);
  const bornAt = young.bornAt;
  assert.equal(edited.canKill(young), false);
  edited.applySettings({ ...edited.settings, newbornMaturityPeriod: 1 });
  assert.equal(young.bornAt, bornAt);
  assert.equal(edited.canKill(young), true);
  edited.applySettings({ ...edited.settings, newbornMaturityPeriod: 10 });
  assert.equal(edited.canKill(young), false);
  assert.equal(edited.canKill(edited.addCell({ generation: 0 })), true, 'settings changes never apply a newborn restriction to initial/debug cells');
});

test('inspecting lazy memory views cannot change cell behavior or history contents', () => {
  const settings = { initialCells: 20, maxCells: 40, memoryDuration: 1, maxMemory: 30, autoRestart: false };
  const control = new Simulation(800, 500, settings, random(6731));
  const inspected = new Simulation(800, 500, settings, random(6731));
  for (let i = 0; i < 600; i++) {
    control.step(1 / 60); inspected.step(1 / 60);
    for (const cell of inspected.cells) {
      void cell.memory.length;
      for (const mark of cell.memory) assert.ok(Number.isFinite(mark.strength));
    }
  }
  const snapshot = sim => sim.cells.map(cell => ({
    id: cell.id, x: cell.x, y: cell.y, level: cell.level, angle: cell.angle,
    cooldown: cell.cooldown, eaten: cell.eaten, state: cell.state,
    memory: cell.memory.map(mark => [mark.x, mark.y, mark.seenAt, mark.strength, mark.kind]),
    tail: cell.tail.map(point => [point.x, point.y]),
  }));
  assert.deepEqual(snapshot(inspected), snapshot(control));
  assert.deepEqual(inspected.stats, control.stats);
});

test('benchmark-style reset and reseeding clears stale founder contact work', () => {
  const sim = new Simulation(1000, 700, { initialCells: 2, birthChance: 0, autoRestart: false }, random());
  sim.step(1 / 60);
  sim.reset();
  const founders = [...sim.cells];
  sim.cells.length = 0;
  const first = sim.addCell({ x: 300, y: 300 });
  const second = sim.addCell({ x: 700, y: 300 });
  sim.step(1 / 60);
  assert.equal(sim.pendingContacts.length, 0);
  assert.equal(sim.byId.size, 2);
  assert.equal(sim.byId.get(first.id), first);
  assert.equal(sim.byId.get(second.id), second);
  for (const founder of founders) assert.notEqual(sim.byId.get(founder.id), founder);
  assert.equal(sim.stats.births, 0);
  assert.equal(sim.stats.fights, 0);
});

test('queued newborn eligibility refreshes corpse indexing before a new child observes', () => {
  const sim = empty({ birthChance: 1, upgradeChance: 0, newbornMaturityPeriod: 0.1,
    corpseDuration: 0.5, memorySampleInterval: 2, visionDistance: 1500, baseSpeed: 5 });
  const parent = sim.addCell({ x: 200, y: 350, angle: 0, generation: 1 });
  const partner = sim.addCell({ x: 700, y: 350, angle: Math.PI });
  const corpse = (id, diedAt) => ({ id, x: 500, y: 350, level: 1, radius: 7, diedAt });
  sim.corpses.push(corpse(-1, -0.45), corpse(-2, 0));
  // Both parents observe once. One corpse then expires and shifts the backing
  // array while neither parent is due another observation for two seconds.
  sim.step(0.09);
  assert.equal(sim.corpses.length, 1);
  assert.ok(parent.nextSense > sim.time && partner.nextSense > sim.time);
  parent.x = 500; parent.y = 350;
  partner.x = 500 + parent.radius + partner.radius; partner.y = 350;
  sim.step(0.02);
  const child = sim.cells.find(cell => cell.generation === 2);
  assert.ok(child, 'the newly eligible queued parent should reproduce on touch');
  assert.ok(child.memory.some(mark => mark.kind === 'corpse' && mark.sourceId === -2));
  assertSeparated(sim);
});
