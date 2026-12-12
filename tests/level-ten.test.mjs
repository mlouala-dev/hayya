import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';

function world(settings = {}) {
  const sim = new Simulation(1000, 700, {
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    initialCells: 1, maxCells: 12, autoRestart: false,
    birthChance: 1, upgradeChance: 0, reproductionCooldown: 5,
    newbornMaturityPeriod: 5, combatFailChance: 0, downgradeChance: 0,
    accelerationEnabled: false, baseSpeed: 5, speedDecay: 1,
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
  const a = sim.addCell({ level: 10, x: 400, y: 350, angle: 0, ...first });
  const b = sim.addCell({ level: 10, x: 800, y: 350, angle: 0, ...second });
  b.x = a.x + a.radius + b.radius;
  b.y = a.y;
  return [a, b];
}

test('both fair duel branches select either canonical ID regardless of contact traversal or ordinary failure probability', () => {
  for (const coin of [0.25, 0.75]) for (const reverse of [false, true]) for (const combatFailChance of [0, 1]) {
    const sim = world({ combatFailChance });
    const [a, b] = pair(sim);
    for (const cell of [a, b]) cell.tail.push({ x: cell.x, y: cell.y });
    const expectedWinner = coin < 0.5 ? a : b, expectedLoser = expectedWinner === a ? b : a;
    const capacity = expectedWinner.tail.capacity;
    // Randomness is installed after generation/name/position construction.
    sim.random = () => coin;
    sim.resolveContacts(sim.buildCollisionGrid(), reverse ? [b, a] : [a, b]);
    assert.equal(sim.stats.fights, 1);
    assert.equal(sim.stats.births, 0);
    assert.equal(sim.stats.meals, 1);
    assert.equal(sim.stats.deaths, 1);
    assert.equal(sim.stats.failedAttacks, 0, 'a fair mature duel has no superior attacker whose win can fail');
    assert.equal(sim.cells[0], expectedWinner);
    assert.equal(expectedWinner.eaten, 1);
    assert.equal(expectedWinner.level, 10);
    assert.ok(expectedWinner.tail.capacity > capacity, 'the ordinary meal reward grows the winning tail');
    assert.equal(expectedLoser.alive, false);
    assert.equal(sim.corpses[0].id, expectedLoser.id);
    assert.equal(sim.corpses[0].level, 10);
    assert.equal(sim.corpses[0].tail.length, 1);
    assert.equal(a.cooldown, 0, 'a duel must not start a reproduction cooldown');
    assert.equal(b.cooldown, 0);
  }
});

test('level ten never reproduces and ordinary parent recovery does not block a mature duel', () => {
  const sim = world({ birthChance: 1, upgradeChance: 1 });
  const [a, b] = pair(sim, { cooldown: 12 }, { cooldown: 18 });
  assert.equal(sim.canReproduce(a), false);
  assert.equal(sim.canReproduce(b), false);
  sim.random = () => 0.25;
  sim.resolveContacts();
  assert.equal(sim.stats.fights, 1);
  assert.equal(sim.stats.births, 0);
  assert.equal(sim.cells.length, 1);
  assert.equal(a.cooldown, 12);
  assert.equal(b.cooldown, 18);
});

test('two immature level tens leave their touch unlatched and duel when maturity expires despite long parent cooldowns', () => {
  const sim = world({ newbornMaturityPeriod: 0.1 });
  const [a, b] = pair(sim, { generation: 1, cooldown: 60 }, { generation: 1, cooldown: 60 });
  sim.random = () => 0.25;
  sim.resolveContacts();
  assert.equal(sim.contacts.size, 0);
  assert.equal(sim.stats.fights, 0);
  sim.step(0.09);
  assert.equal(sim.stats.fights, 0);
  assert.equal(sim.contacts.size, 0);
  assert.equal(a.alive && b.alive, true);
  sim.step(0.02);
  assert.equal(sim.stats.fights, 1);
  assert.equal(sim.stats.births, 0);
  assert.equal(sim.cells.length, 1);
  assert.ok(a.cooldown > 59, 'dueling maturity is independent of reproduction cooldown');
});

test('an immature level ten cannot counterkill, but remains vulnerable to the mature rival in either ID order', () => {
  for (const youngFirst of [false, true]) for (const youngWinsCoin of [false, true]) {
    const sim = world();
    const [a, b] = pair(sim, { generation: youngFirst ? 1 : 0 }, { generation: youngFirst ? 0 : 1 });
    const young = youngFirst ? a : b, adult = youngFirst ? b : a;
    const selectedWinner = youngWinsCoin ? young : adult;
    sim.random = () => selectedWinner === a ? 0.25 : 0.75;
    sim.resolveContacts();
    assert.equal(sim.stats.fights, 1);
    assert.equal(sim.stats.births, 0);
    if (youngWinsCoin) {
      assert.equal(a.alive && b.alive, true);
      assert.equal(sim.stats.failedAttacks, 1);
      assert.equal(sim.stats.meals, 0);
      assert.equal(young.eaten, 0);
      assert.equal(sim.contacts.size, 1, 'a failed attempted duel remains latched until separation');
      sim.resolveContacts();
      assert.equal(sim.stats.fights, 1);
    } else {
      assert.equal(adult.alive, true);
      assert.equal(young.alive, false);
      assert.equal(adult.eaten, 1);
      assert.equal(sim.stats.failedAttacks, 0);
    }
  }
});

test('a duel downgrade uses ordinary loss rules and continuous contact cannot immediately farm the level nine loser', () => {
  const sim = world({ downgradeChance: 1 });
  const [winner, loser] = pair(sim);
  sim.random = () => 0.25;
  sim.resolveContacts();
  assert.equal(loser.level, 9);
  assert.equal(loser.alive, true);
  assert.equal(loser.cooldown, sim.settings.reproductionCooldown);
  assert.equal(sim.stats.downgrades, 1);
  assert.equal(sim.stats.deaths, 0);
  assert.equal(winner.eaten, 1);
  assert.ok(Math.hypot(winner.x - loser.x, winner.y - loser.y) > winner.radius + loser.radius + 3,
    'body shrink alone opens more than the ordinary touch hysteresis');
  sim.resolveContacts();
  assert.equal(sim.contacts.size, 1, 'a duel latch must remember original body sizes rather than treating downgrade shrink as separation');
  // Preserve physical touch after the loser's body shrinks.
  loser.x = winner.x + winner.radius + loser.radius;
  for (let pass = 0; pass < 3; pass++) sim.resolveContacts();
  assert.equal(sim.stats.fights, 1);
  assert.equal(winner.eaten, 1);
  loser.x = 800; loser.y = 100;
  sim.resolveContacts();
  assert.equal(sim.contacts.size, 0);
  loser.x = winner.x + winner.radius + loser.radius; loser.y = winner.y;
  sim.resolveContacts();
  assert.equal(sim.stats.fights, 2, 'a genuinely separated and renewed encounter remains possible');
  assert.equal(loser.level, 8);
  assert.equal(winner.eaten, 2);
});

test('level nine parents may still produce an upgraded level ten child which cannot reproduce at maturity', () => {
  const sim = world({ upgradeChance: 1 });
  const [a, b] = pair(sim, { level: 9 }, { level: 9 });
  let chooseEncounter = true;
  sim.random = () => {
    if (chooseEncounter) { chooseEncounter = false; return 0.99; }
    return 0.25;
  };
  sim.resolveContacts();
  assert.equal(sim.stats.births, 1);
  assert.equal(sim.stats.fights, 0);
  const child = sim.cells.find(cell => cell.generation === 1);
  assert.equal(child.level, 10);
  assert.equal(a.cooldown, 5);
  assert.equal(b.cooldown, 5);
  child.bornAt = sim.time - 10;
  child.cooldown = 0;
  assert.equal(sim.isMature(child), true);
  assert.equal(sim.canReproduce(child), false);
});

test('direct, cached and perceived level ten rivals approach as combat targets instead of seeking reproduction', () => {
  const sim = world();
  const a = sim.addCell({ level: 10, x: 400, y: 350, angle: Math.PI / 2 });
  const b = sim.addCell({ level: 10, x: 550, y: 350, angle: -Math.PI / 2 });
  for (const [cell, other] of [[a, b], [b, a]]) {
    sim.move(cell, [other], 1 / 60);
    assert.equal(cell.state, 'chasing');
    assert.equal(cell.targetId, other.id);
    cell.prey = other;
    sim.move(cell, null, 1 / 60);
    assert.equal(cell.state, 'chasing');
    assert.equal(cell.targetId, other.id);
    cell.prey = null; cell.friend = other;
    sim.move(cell, null, 1 / 60);
    assert.notEqual(cell.state, 'seeking', 'a stale friend cache cannot restore level ten mating');
  }
  sim.step(1 / 60);
  assert.equal(a.prey, b);
  assert.equal(b.prey, a);
  assert.equal(a.friend, null);
  assert.equal(b.friend, null);
  assert.equal(a.state, 'chasing');
  assert.equal(b.state, 'chasing');
});

test('level ten rival memory is red enemy memory, approached by mature observers and avoided by immature ones', () => {
  for (const generation of [0, 1]) {
    const sim = world({ memoryStrength: 1, turnRate: 8, orientationDecay: 1 });
    const observer = sim.addCell({ level: 10, generation, x: 400, y: 350, angle: Math.PI / 2 });
    const rival = sim.addCell({ level: 10, x: 550, y: 350 });
    sim.observe(observer, [rival]);
    const mark = observer.memory.at(0);
    assert.equal(mark.kind, 'enemy', 'the renderer uses the existing red enemy-memory category');
    assert.equal(mark.level, 10);
    sim.move(observer, [], 0.05);
    assert.equal(observer.state, 'remembering');
    assert.ok(generation === 0 ? Math.cos(observer.angle) > 0 : Math.cos(observer.angle) < 0,
      generation === 0 ? 'a mature observer must turn toward the remembered rival' : 'an immature observer must turn away from the remembered rival');
    sim.move(observer, [rival], 1 / 60);
    assert.equal(observer.state, generation === 0 ? 'chasing' : 'fleeing');
  }
});

test('fast tangential level ten rivals converge to a duel without heading flips or a persistent pursuit orbit', () => {
  for (const bearing of [0, Math.PI / 2]) for (const clockwise of [-1, 1]) {
    const sim = world({ baseSpeed: 200, baseRadius: 7, radiusGrowth: 1,
      turnRate: 0.3, orientationDecay: 1, accelerationEnabled: true,
      accelerationMultiplier: 3, accelerationCooldown: 0, accelerationDuration: 1 });
    const dx = Math.cos(bearing) * 20, dy = Math.sin(bearing) * 20;
    const a = sim.addCell({ level: 10, x: 500 - dx, y: 350 - dy, angle: bearing - clockwise * Math.PI / 2 });
    const b = sim.addCell({ level: 10, x: 500 + dx, y: 350 + dy, angle: bearing + clockwise * Math.PI / 2 });
    sim.random = () => 0.25;
    for (let step = 0; step < 1200 && sim.stats.fights === 0; step++) {
      const previousA = a.angle, previousB = b.angle;
      sim.step(1 / 60);
      assert.ok(Math.abs(a.angle - previousA) <= Math.PI * a.turnRate / 60 + 1e-9);
      assert.ok(Math.abs(b.angle - previousB) <= Math.PI * b.turnRate / 60 + 1e-9);
      if (a.alive && b.alive) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.radius + b.radius - 1e-7);
    }
    assert.equal(sim.stats.fights, 1, 'tangential rivals must reach touch at maximum speed and a slow turning response');
    assert.equal(sim.stats.births, 0);
    assert.equal(sim.cells.length, 1);
    assert.equal(a.speed, 200);
    assert.equal(b.speed, 200);
  }
});
