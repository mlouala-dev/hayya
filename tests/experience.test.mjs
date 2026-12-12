import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';

function world(settings = {}) {
  const sim = new Simulation(1000, 700, {
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    initialCells: 1, maxCells: 20, autoRestart: false,
    birthChance: 1, upgradeChance: 0, reproductionCooldown: 5,
    newbornMaturityPeriod: 5, combatFailChance: 0, downgradeChance: 0,
    accelerationEnabled: false, baseSpeed: 5,
    boundaryDistance: 0, boundaryStrength: 0, wanderStrength: 0,
    memoryStrength: 0, visionDistance: 1000, visionDecay: 1,
    ...settings,
  }, () => 0.5);
  sim.cells = [];
  sim.byId.clear();
  sim.contacts.clear();
  sim.pendingContacts = [];
  return sim;
}

function pair(sim, first = {}, second = {}) {
  const a = sim.addCell({ level: 3, x: 400, y: 350, angle: 0, ...first });
  const b = sim.addCell({ level: 1, x: 800, y: 350, angle: 0, ...second });
  b.x = a.x + a.radius + b.radius;
  b.y = a.y;
  return [a, b];
}

function separated(sim) {
  for (let i = 0; i < sim.cells.length; i++) {
    const a = sim.cells[i];
    assert.ok(sim.isPositionWalkable(a), `cell ${a.id} must fit the walls and islands`);
    for (let j = 0; j < i; j++) {
      const b = sim.cells[j];
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.radius + b.radius - 1e-7,
        `cells ${a.id} and ${b.id} must remain separated`);
    }
  }
}

test('founder experience is bounded, while natural newborns start at zero rather than inheriting parent experience', () => {
  const defaults = world();
  assert.equal(defaults.addCell().experience, 0);
  assert.equal(defaults.addCell({ experience: -10 }).experience, 0);
  assert.equal(defaults.addCell({ experience: 200 }).experience, 50);
  assert.equal(defaults.addCell({ experience: NaN }).experience, 0);
  assert.equal(defaults.addCell({ experience: 49, level: 2 }).level, 2, 'initial experience alone is not a victory');
  assert.equal(defaults.stats.promotions, 0);
  const sim = world();
  const [a, b] = pair(sim, { level: 3, experience: 49 }, { level: 3, experience: 49 });
  sim.random = () => 0.25;
  sim.resolveContacts();
  const child = sim.cells.find(cell => cell.generation === 1);
  assert.ok(child);
  assert.equal(child.experience, 0);
  assert.equal(child.kills, 0);
  assert.equal(a.experience, 49);
  assert.equal(b.experience, 49);
  assert.equal(sim.stats.promotions, 0);
});

test('an actual kill or downgrade awards exactly one point and a downgraded loser keeps its own experience', () => {
  for (const downgradeChance of [0, 1]) {
    const sim = world({ downgradeChance });
    const [winner, loser] = pair(sim, { level: 4 }, { level: 2, experience: 7 });
    const startingRadius = winner.radius;
    sim.random = () => 0.999;
    sim.resolveContacts();
    assert.equal(winner.experience, 1);
    assert.equal(winner.eaten, 1);
    assert.equal(sim.stats.meals, 1);
    assert.equal(sim.stats.promotions, 0);
    if (downgradeChance) {
      assert.equal(winner.kills, 0);
      assert.equal(winner.radius, startingRadius);
      assert.equal(loser.alive, true);
      assert.equal(loser.level, 1);
      assert.equal(loser.experience, 7);
      loser.x = winner.x + winner.radius + loser.radius;
      sim.resolveContacts();
      assert.equal(winner.experience, 1, 'repeated contact is not another victory');
    } else {
      assert.equal(winner.kills, 1);
      assert.ok(winner.radius > startingRadius);
      assert.equal(loser.alive, false);
      assert.equal(sim.corpses[0].experience, 7, 'corpse inspection retains the defeated cell history');
    }
  }
});

test('a successful lower-level counterkill earns one point through the ordinary combat path', () => {
  const sim = world({ combatFailChance: 1 });
  const [higher, lower] = pair(sim, { level: 4 }, { level: 2 });
  sim.random = () => 0;
  sim.resolveContacts();
  assert.equal(higher.alive, false);
  assert.equal(lower.experience, 1);
  assert.equal(lower.eaten, 1);
  assert.equal(lower.level, 2);
  assert.equal(sim.stats.meals, 1);
});

test('the fiftieth actual victory promotes once, resets experience and preserves maturity and reproduction recovery', () => {
  const sim = world({ combatFailChance: 0, visionDecay: 0.9 });
  const [winner] = pair(sim, { level: 2, experience: 49, generation: 1, cooldown: 17 });
  const before = { radius: winner.radius, speed: winner.speed, vision: winner.vision, turnRate: winner.turnRate, bornAt: winner.bornAt };
  sim.time = 4;
  sim.random = () => 0.999;
  sim.resolveContacts();
  assert.equal(winner.experience, 49, 'an immature blocked touch cannot supply the fiftieth point');
  assert.equal(sim.contacts.size, 0);
  sim.time = 5;
  sim.resolveContacts();
  assert.equal(winner.level, 3);
  assert.equal(winner.experience, 0);
  assert.equal(sim.stats.promotions, 1);
  assert.equal(winner.cooldown, 17);
  assert.equal(winner.bornAt, before.bornAt);
  assert.equal(sim.isMature(winner), true);
  assert.ok(winner.radius > before.radius);
  assert.ok(winner.speed < before.speed);
  assert.ok(winner.vision < before.vision);
  assert.ok(winner.turnRate < before.turnRate);
  separated(sim);
});

function islandPromotionSite(sim, winner, prey, neighbor) {
  for (const island of sim.environment.islands) for (let i = 0; i < island.points.length; i++) {
    const a = island.points[i], b = island.points[(i + 1) % island.points.length];
    const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
    const nx = dy / length, ny = -dx / length;
    for (const t of [0.25, 0.5, 0.75]) for (const side of [-1, 1]) {
      const x = a.x + dx * t + nx * (winner.radius + 1e-4);
      const y = a.y + dy * t + ny * (winner.radius + 1e-4);
      const candidates = [
        { cell: winner, x, y },
        { cell: prey, x: x + nx * (winner.radius + prey.radius), y: y + ny * (winner.radius + prey.radius) },
        { cell: neighbor, x: x - ny * side * (winner.radius + neighbor.radius + 0.05), y: y + nx * side * (winner.radius + neighbor.radius + 0.05) },
      ];
      if (candidates.every(({ cell, x: px, y: py }) => sim.environment.isDiscFree(px, py, cell.radius))) return candidates;
    }
  }
  assert.fail('the fixture needs a free near-island contact with a neighboring body');
}

test('growth after a kill fits the winner and a third body near walls and islands, with or without promotion', () => {
  for (const experience of [0, 49]) for (const terrain of [false, true]) {
    const sim = world({ minimumWalkableDesktop: terrain ? 50 : 100 });
    const winner = sim.addCell({ level: 2, experience, x: 200, y: 350 });
    const prey = sim.addCell({ level: 1, x: 500, y: 350 });
    const neighbor = sim.addCell({ level: 3, generation: 1, x: 800, y: 350 });
    let candidates;
    if (terrain) candidates = islandPromotionSite(sim, winner, prey, neighbor);
    else {
      const x = winner.radius, y = 350;
      candidates = [
        { cell: winner, x, y },
        { cell: prey, x, y: y + winner.radius + prey.radius },
        { cell: neighbor, x: x + winner.radius + neighbor.radius + 0.05, y },
      ];
    }
    for (const candidate of candidates) { candidate.cell.x = candidate.x; candidate.cell.y = candidate.y; }
    separated(sim);
    const originalRadius = winner.radius;
    sim.random = () => 0.999;
    sim.resolveContacts();
    const promoted = experience === 49;
    assert.equal(winner.level, promoted ? 3 : 2);
    assert.equal(winner.experience, promoted ? 0 : 1);
    assert.equal(sim.stats.promotions, Number(promoted));
    assert.equal(winner.kills, 1);
    assert.ok(winner.radius > originalRadius);
    assert.equal(prey.alive, false);
    assert.equal(neighbor.alive, true);
    assert.equal(sim.cells.length, 2);
    separated(sim);
  }
});

test('successive kills grow a cell by smaller amounts within its level range', () => {
  const sim = world();
  const winner = sim.addCell({ level: 10, x: 400, y: 350 });
  const maximum = sim.settings.baseRadius * sim.settings.radiusGrowth ** 9 * 1.5;
  let previousGrowth = Infinity;
  for (let kills = 1; kills <= 60; kills++) {
    const prey = sim.addCell({ level: 1, x: 800, y: 550 });
    prey.x = winner.x + winner.radius + prey.radius;
    prey.y = winner.y;
    const radiusBefore = winner.radius;
    sim.resolveContacts();
    const growth = winner.radius - radiusBefore;
    assert.equal(prey.alive, false);
    assert.equal(winner.kills, kills);
    assert.ok(growth > 0 && growth < previousGrowth && winner.radius <= maximum);
    previousGrowth = growth;
  }
  assert.equal(winner.level, 10);
});

test('underdog experience adds two percentage points per point using the pre-fight value and a 100% ceiling', () => {
  for (const [experience, roll, lowerWins] of [
    [0, 0.099, true], [0, 0.101, false],
    [5, 0.199, true], [5, 0.201, false],
    [4, 0.19, false], // XP gained from a hypothetical win cannot affect this coin.
    [50, 0.999999, true],
  ]) {
    const sim = world({ combatFailChance: 0.1 });
    const [higher, lower] = pair(sim, { level: 2 }, { level: 1, experience });
    sim.random = () => roll;
    sim.resolveContacts();
    assert.equal(lower.alive, lowerWins, `XP ${experience}, coin ${roll}`);
    assert.equal(higher.alive, !lowerWins);
    if (lowerWins && experience < 49) assert.equal(lower.experience, experience + 1);
    if (!lowerWins) assert.equal(lower.experience, experience, 'defeat cannot award a point');
  }
});

test('failed immature counterattacks award no experience or promotion to either cell', () => {
  const sim = world({ combatFailChance: 1 });
  const [adult, young] = pair(sim, { level: 2, experience: 49 }, { level: 1, generation: 1, experience: 49 });
  sim.random = () => 0;
  sim.resolveContacts();
  assert.equal(adult.alive && young.alive, true);
  assert.equal(adult.experience, 49);
  assert.equal(young.experience, 49);
  assert.equal(sim.stats.meals, 0);
  assert.equal(sim.stats.promotions, 0);
});

test('level ten experience banks at fifty and a downgraded bank promotes only after a new victory', () => {
  const sim = world({ downgradeChance: 0 });
  const [bank, first] = pair(sim, { level: 10, experience: 49 }, { level: 10 });
  sim.random = () => 0.25;
  sim.resolveContacts();
  assert.equal(first.alive, false);
  assert.equal(bank.level, 10);
  assert.equal(bank.experience, 50);
  assert.equal(bank.kills, 1);
  const second = sim.addCell({ level: 10, x: 800, y: 350 });
  second.x = bank.x + bank.radius + second.radius; second.y = bank.y;
  sim.resolveContacts();
  assert.equal(bank.experience, 50);
  assert.equal(bank.kills, 2);
  assert.equal(sim.stats.promotions, 0);
  const victor = sim.addCell({ level: 10, x: 800, y: 350 });
  victor.x = bank.x + bank.radius + victor.radius; victor.y = bank.y;
  sim.applySettings({ ...sim.settings, downgradeChance: 1 });
  const rolls = [0.75, 0];
  sim.random = () => rolls.shift() ?? 0;
  sim.resolveContacts();
  assert.equal(bank.alive, true);
  assert.equal(bank.level, 9);
  assert.equal(bank.experience, 50);
  assert.equal(bank.kills, 2);
  assert.equal(sim.stats.promotions, 0, 'a loss never promotes the defeated cell');
  victor.x = 800; victor.y = 100;
  sim.resolveContacts();
  const prey = sim.addCell({ level: 1, x: 800, y: 550 });
  prey.x = bank.x + bank.radius + prey.radius; prey.y = bank.y;
  sim.random = () => 0.999;
  sim.resolveContacts();
  assert.equal(prey.alive, false);
  assert.equal(bank.level, 10);
  assert.equal(bank.experience, 0);
  assert.equal(bank.kills, 3);
  assert.equal(sim.stats.promotions, 1);
});

test('level ten duels remain fair regardless of experience and a latched downgrade grants no repeat point', () => {
  for (const coin of [0.25, 0.75]) {
    const sim = world({ downgradeChance: 1 });
    const [a, b] = pair(sim, { level: 10, experience: 49 }, { level: 10 });
    sim.random = () => coin;
    sim.resolveContacts();
    const winner = coin < 0.5 ? a : b, loser = winner === a ? b : a;
    assert.equal(winner.level, 10);
    assert.equal(winner.experience, winner === a ? 50 : 1);
    assert.equal(loser.level, 9);
    assert.equal(loser.experience, loser === a ? 49 : 0);
    const earned = winner.experience;
    loser.x = winner.x + winner.radius + loser.radius; loser.y = winner.y;
    sim.resolveContacts();
    sim.resolveContacts();
    assert.equal(winner.experience, earned);
    assert.equal(sim.stats.fights, 1);
    assert.equal(sim.stats.promotions, 0);
  }
});

test('promotion invalidates stale target and memory guidance so both participants use their new level relationship', () => {
  const sim = world({ memoryStrength: 0.8 });
  const [winner] = pair(sim, { level: 2, experience: 49 });
  const formerFriend = sim.addCell({ level: 2, x: 650, y: 450 });
  winner.friend = formerFriend;
  formerFriend.friend = winner;
  sim.observe(winner, [formerFriend]);
  sim.selectMemoryGuide(winner);
  assert.equal(winner.memoryGuide.kind, 'friend');
  const previousLevelMemory = winner.memory;
  const sharedFact = previousLevelMemory.at(0);
  assert.equal(formerFriend.memory, previousLevelMemory);
  const retainedMark = winner.memoryGuide;
  winner.nextPerception = formerFriend.nextPerception = sim.time + 10;
  winner.nextSense = formerFriend.nextSense = sim.time + 10;
  sim.random = () => 0.999;
  sim.resolveContacts();
  assert.equal(winner.level, 3);
  assert.equal(retainedMark.kind, 'friend', 'a previously selected guide remains an immutable snapshot');
  assert.equal(winner.memoryGuide, null, 'promotion invalidates the previous level’s selected guide');
  assert.notEqual(winner.memory, previousLevelMemory, 'the promoted cell joins its new level’s shared history');
  assert.equal(formerFriend.memory, previousLevelMemory);
  assert.equal(sharedFact.kind, 'friend', 'changing one member’s level cannot rewrite the old group’s fact');
  assert.equal(sim.getMemoryKind(winner, sharedFact), 'prey', 'the promoted observer still interprets the known entity at its current level');
  sim.step(1 / 60);
  assert.equal(winner.friend, null);
  assert.equal(winner.prey, formerFriend);
  assert.equal(winner.state, 'chasing');
  assert.equal(formerFriend.friend, null);
  assert.equal(formerFriend.enemy, winner);
  assert.equal(formerFriend.state, 'fleeing');
  assert.ok([...winner.memory].some(mark => mark.sourceId === formerFriend.id && mark.kind === 'prey'),
    'fresh observation must record the new relationship rather than extending stale friend guidance');
});
