import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';

function random(seed = 3917) {
  return () => { seed = Math.imul(seed, 1664525) + 1013904223 | 0; return (seed >>> 0) / 4294967296; };
}

function world(settings = {}, seed = 3917) {
  const sim = new Simulation(1000, 700, {
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    initialCells: 1, maxCells: 30, autoRestart: false, restartDelay: 1,
    factionCount: 2, birthChance: 1, upgradeChance: 0,
    reproductionCooldown: 5, newbornMaturityPeriod: 5,
    combatFailChance: 0, downgradeChance: 0, accelerationEnabled: false,
    baseSpeed: 5, speedDecay: 1, baseRadius: 7, radiusGrowth: 1,
    boundaryDistance: 0, boundaryStrength: 0, wanderStrength: 0,
    memoryStrength: 0, visionDistance: 1500, visionDecay: 1,
    ...settings,
  }, random(seed));
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
  return sim;
}

function pair(sim, first = {}, second = {}) {
  const a = sim.addCell({ level: 10, factionId: 0, x: 400, y: 350, angle: 0, ...first });
  const b = sim.addCell({ level: 10, factionId: 0, x: 800, y: 350, angle: Math.PI, ...second });
  b.x = a.x + a.radius + b.radius; b.y = a.y;
  return [a, b];
}

function assertBodies(sim) {
  for (const cell of sim.cells) {
    assert.ok(Number.isFinite(cell.x) && Number.isFinite(cell.y) && Number.isFinite(cell.angle));
    assert.ok(sim.isPositionWalkable(cell));
    for (const other of sim.cells) if (cell.id < other.id)
      assert.ok(Math.hypot(cell.x - other.x, cell.y - other.y) >= cell.radius + other.radius - 1e-5,
        `cells ${cell.id}/${other.id} must remain separate`);
  }
}

test('a final showdown starts only when multiple living cells all reach level ten and resets with the scene', () => {
  const sim = world({ factionMode: true });
  assert.equal(sim.finalShowdown, false);
  const [a, b] = pair(sim, {}, { level: 9 });
  sim.resolveContacts();
  assert.equal(sim.finalShowdown, false);
  assert.equal(sim.stats.fights, 0, 'ordinary mixed-level allies remain peaceful');
  assert.equal(sim.isPrey(a, b), false);
  b.level = 10; sim.updateTraits(b);
  b.x = 700;
  sim.resolveContacts();
  assert.equal(sim.finalShowdown, true);
  assert.equal(sim.stats.fights, 0, 'entering the phase does not fight distant bodies');
  sim.reset();
  assert.equal(sim.finalShowdown, false);
  const single = world(); single.addCell({ level: 10 });
  single.step(1 / 60);
  assert.equal(single.finalShowdown, false, 'one survivor needs no new showdown');
});

test('eliminating the last lower-level cell enters the showdown before an expired faction-renewal deadline', () => {
  const sim = world({ factionMode: true });
  const [a, b] = pair(sim);
  b.x = 700;
  const lower = sim.addCell({ level: 1, factionId: 1, x: 800, y: 350, angle: Math.PI });
  lower.x = a.x + a.radius + lower.radius;
  sim.time = 2; sim.lonelySince = 0;
  sim.pendingContacts.length = 0;
  sim.random = () => 0.5;
  sim.step(1 / 60);
  assert.equal(lower.alive, false);
  assert.equal(sim.stats.deaths, 1);
  assert.equal(sim.finalShowdown, true, 'the final fight must supersede the old team-renewal countdown');
  assert.deepEqual(sim.cells, [a, b]);
  assert.equal(sim.lonelySince, null);
  assert.ok(sim.time > 2);
});

test('a last level-nine combat promotion enters the showdown after contact resolution', () => {
  for (const factionMode of [false, true]) {
    const sim = world({ factionMode });
    const [winner, rival] = pair(sim, { level: 9, experience: 49 }, { factionId: 1 });
    const bystander = sim.addCell({ level: 10, factionId: 0, x: 700, y: 500 });
    sim.random = () => 0.25;
    sim.resolveContacts();
    assert.equal(rival.alive, false);
    assert.equal(winner.level, 10); assert.equal(winner.experience, 0);
    assert.equal(sim.stats.promotions, 1);
    assert.equal(sim.finalShowdown, true, 'the promoted survivor and existing level ten now contest the final');
    assert.deepEqual(sim.cells, [winner, bystander]);
    assert.equal(sim.isPrey(winner, bystander), true);
    assert.equal(sim.stats.births, 0);
    assertBodies(sim);
  }
});

test('former faction allies duel fairly in either traversal order once every survivor is level ten', () => {
  for (const coin of [0.25, 0.75]) for (const reverse of [false, true]) {
    const sim = world({ factionMode: true, combatFailChance: 1 });
    const [a, b] = pair(sim, { cooldown: 12 }, { cooldown: 18 });
    const winner = coin < 0.5 ? a : b, loser = winner === a ? b : a;
    sim.random = () => coin;
    sim.resolveContacts(sim.buildCollisionGrid(), reverse ? [b, a] : [a, b]);
    assert.equal(sim.finalShowdown, true);
    assert.equal(sim.stats.fights, 1); assert.equal(sim.stats.failedAttacks, 0);
    assert.equal(sim.stats.births, 0); assert.equal(sim.stats.meals, 1);
    assert.equal(loser.alive, false); assert.deepEqual(sim.cells, [winner]);
    assert.equal(winner.experience, 1); assert.equal(winner.eaten, 1);
    assert.deepEqual([a.cooldown, b.cooldown], [12, 18]);
    assertBodies(sim);
  }
});

test('a showdown stays hostile and sterile after downgrades while preserving real-separation combat latches', () => {
  for (const factionMode of [false, true]) {
    const sim = world({ factionMode, downgradeChance: 1 });
    const [a, b] = pair(sim);
    let draws = 0; sim.random = () => { draws++; return 0.25; };
    sim.resolveContacts();
    assert.equal(sim.finalShowdown, true);
    assert.equal(a.level, 10); assert.equal(b.level, 9);
    assert.equal(sim.stats.fights, 1); assert.equal(sim.stats.downgrades, 1);
    b.cooldown = 0;
    assert.equal(sim.canReproduce(b), false, 'a downgraded finalist cannot restart breeding');
    assert.equal(sim.isPrey(a, b), true);
    assert.equal(sim.isThreat(b, a), false, 'mature finalists keep fighting after a downgrade');
    assert.equal(sim.isPrey(b, a), true, 'the lower finalist still pursues its stronger opponent');
    sim.resolveContacts();
    assert.equal(sim.stats.fights, 1); assert.equal(draws, 2, 'continuous contact cannot farm fights');
    b.x = 800; sim.resolveContacts();
    assert.equal(sim.contacts.size, 0);
    a.level = 9; sim.updateTraits(a);
    a.cooldown = b.cooldown = 0;
    b.x = a.x + a.radius + b.radius;
    assert.equal(sim.memoryKind(a, b.level, b.factionId), 'enemy');
    assert.equal(sim.isPrey(a, b), true, 'equal downgraded finalists are still rivals');
    sim.resolveContacts();
    assert.equal(sim.finalShowdown, true);
    assert.equal(sim.stats.fights, 2); assert.equal(sim.stats.downgrades, 2);
    assert.equal(sim.stats.births, 0);
  }
});

test('finalists rediscovering an old latched rival turn away until the original combat separation clears', () => {
  const sim = world({ baseSpeed: 46, speedDecay: 0.87, radiusGrowth: 1.18,
    turnRate: 2.2, orientationDecay: 0.9, downgradeChance: 1 });
  const [a, b] = pair(sim);
  sim.random = () => 0.25;
  sim.resolveContacts();
  const [key, contact] = [...sim.contacts][0];
  // Other encounters can replace the departure target while both opponents
  // shrink. Reacquiring one another must still honor their earlier latch.
  a.level = b.level = 7; sim.updateTraits(a); sim.updateTraits(b);
  a.state = b.state = 'chasing'; a.targetId = b.id; b.targetId = a.id;
  a.prey = b; b.prey = a;
  a.angle = 0; b.angle = Math.PI;
  b.x = a.x + a.radius + b.radius; b.y = a.y;
  assert.ok(contact.separationDistance > a.radius + b.radius + 3);
  for (let tick = 0; tick < 1200 && sim.contacts.has(key); tick++) sim.step(1 / 60);
  assert.equal(sim.contacts.has(key), false, 'an old latch cannot pin two pursuing finalists forever');
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > contact.separationDistance);
  assert.equal(sim.stats.fights, 1, 'clearing the latch must involve movement rather than repeated combat');
  assertBodies(sim);
  for (let tick = 0; tick < 1200 && sim.stats.fights < 2; tick++) sim.step(1 / 60);
  assert.equal(sim.stats.fights, 2, 'after a real separation the same finalists can meet and fight again');
  assert.equal(sim.stats.downgrades, 2);
  assertBodies(sim);
});

test('showdown clears stale friendly targets and keeps shared rival memories usable', () => {
  const sim = world({ factionMode: true, memoryStrength: 1 });
  const [a, b] = pair(sim);
  b.x = 550;
  sim.observe(a, [b]);
  const mark = [...a.memory].find(entry => entry.sourceId === b.id);
  assert.equal(sim.getMemoryKind(a, mark), 'enemy');
  a.friend = b; b.friend = a;
  a.memoryGuide = { ...mark, kind: 'friend', _sharedObservation: false };
  a.nextMemoryGuide = Infinity;
  sim.step(1 / 60);
  assert.equal(sim.finalShowdown, true);
  assert.equal(a.friend, null); assert.equal(a.prey, b);
  assert.equal(b.friend, null); assert.equal(b.prey, a);
  assert.equal(a.state, 'chasing'); assert.equal(b.state, 'chasing');
  assert.equal(a.memoryGuide, null, 'phase entry clears a stale friendly memory guide');
  assert.equal(sim.getMemoryKind(a, mark), 'enemy');
  assert.equal(sim.canUseMemory(a, mark), true);
});

test('protected newborn finalists wait for maturity and then fight despite reproduction cooldowns', () => {
  const sim = world({ factionMode: true, newbornMaturityPeriod: 0.1 });
  const [a, b] = pair(sim, { generation: 1, cooldown: 60 }, { generation: 1, cooldown: 60 });
  sim.random = () => 0.25;
  sim.resolveContacts();
  assert.equal(sim.finalShowdown, true);
  assert.equal(sim.stats.fights, 0); assert.equal(sim.contacts.size, 0);
  sim.step(0.09);
  assert.equal(sim.stats.fights, 0); assert.ok(a.alive && b.alive);
  sim.step(0.02);
  assert.equal(sim.stats.fights, 1); assert.equal(sim.cells.length, 1);
  assert.equal(sim.stats.births, 0); assert.ok(a.cooldown > 59);
});

test('distant finalists find each other outside their ordinary vision and finish their duel', () => {
  for (const factionMode of [false, true]) {
    const sim = world({ factionMode, visionDistance: 20, baseSpeed: 100,
      turnRate: 8, orientationDecay: 1 });
    const [a, b] = pair(sim);
    b.x = 800;
    assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > Math.max(a.vision, b.vision));
    sim.step(1 / 60);
    assert.equal(a.prey, b); assert.equal(b.prey, a);
    assert.equal(a.state, 'chasing'); assert.equal(b.state, 'chasing');
    for (let tick = 0; tick < 600 && sim.cells.length > 1; tick++) sim.step(1 / 60);
    assert.equal(sim.cells.length, 1);
    assert.equal(sim.stats.fights, 1); assert.equal(sim.stats.births, 0);
    assertBodies(sim);
  }
});

test('faction renewal waits for a single finalist and then follows the auto-renew setting', () => {
  for (const autoRestart of [false, true]) {
    const sim = world({ factionMode: true, autoRestart });
    const [a, b] = pair(sim);
    b.x = 800;
    sim.step(1);
    sim.step(1);
    assert.equal(sim.finalShowdown, true);
    assert.equal(sim.cells.length, 2, 'the last surviving faction must finish its individual fight');
    assert.equal(sim.lonelySince, null);
    sim.kill(b); sim.resolveContacts();
    sim.step(0.01); sim.step(1); sim.step(0.05);
    if (autoRestart) {
      assert.equal(sim.finalShowdown, false);
      assert.ok(sim.cells.every(cell => cell.level === 1));
    } else {
      assert.equal(sim.finalShowdown, true);
      assert.deepEqual(sim.cells, [a]);
      assert.ok(sim.time > 3);
    }
  }
});

test('seeded crowded level-ten finals fight down to one survivor in normal and faction modes', () => {
  for (const factionMode of [false, true]) for (const seed of [3917, 8021]) {
    const sim = world({ factionMode, baseSpeed: 70, turnRate: 8, orientationDecay: 1,
      downgradeChance: 0.5, wanderStrength: 0.1 }, seed);
    for (let index = 0; index < 8; index++) {
      const angle = index * Math.PI / 4;
      assert.ok(sim.addCell({ level: 10, factionId: 0, x: 500 + Math.cos(angle) * 70,
        y: 350 + Math.sin(angle) * 70, angle: angle + Math.PI }));
    }
    for (let tick = 0; tick < 7200 && sim.cells.length > 1; tick++) {
      sim.step(1 / 60);
      if (tick % 60 === 0) assertBodies(sim);
    }
    assert.equal(sim.finalShowdown, true);
    assert.equal(sim.cells.length, 1, `seed ${seed}, factionMode=${factionMode}: final battle must finish`);
    assert.equal(sim.stats.births, 0);
    assert.equal(sim.stats.deaths, 7);
    assert.ok(sim.stats.fights >= 7);
    assertBodies(sim);
  }
});
