import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';
import { generateEnvironment } from '../web/environment.js';

const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius;
const angleChange = (a, b) => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));

function world(settings = {}) {
  const sim = new Simulation(540, 1200, {
    initialCells: 1, maxCells: 30, autoRestart: false, restartDelay: 120,
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    accelerationEnabled: false, wanderStrength: 0, memoryStrength: 0,
    combatFailChance: 0, downgradeChance: 1, ...settings,
  }, () => 0.5);
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
  sim.environment = new Environment(540, 1200, [{ kind: 'border', points: [
    { x: 0, y: 0.94 }, { x: 1, y: 0.94 }, { x: 1, y: 1 }, { x: 0, y: 1 },
  ] }], 50);
  sim.boundaries = [sim.rectangle, sim.environment];
  return sim;
}

function pair(sim, reverse = false, second = {}) {
  const spawnA = () => sim.addCell({ level: 10, factionId: 0, x: 270, y: 1040, angle: Math.PI / 2, cooldown: 7 });
  const spawnB = () => sim.addCell({ level: 2, factionId: 1, x: 270, y: 1080, angle: -Math.PI / 2, cooldown: 11, ...second });
  let a, b;
  if (reverse) { b = spawnB(); a = spawnA(); } else { a = spawnA(); b = spawnB(); }
  assert.ok(a && b);
  if (b.level === 10) a.y = 1000;
  b.x = a.x; b.y = a.y + a.radius + b.radius;
  return [a, b];
}

function assertSafe(sim, previous = null) {
  for (const cell of sim.cells) {
    assert.equal(cell.radius, cell.naturalRadius, 'separation must retain natural collision bodies');
    assert.ok(sim.isPositionWalkable(cell), `cell ${cell.id} penetrated shore or viewport`);
    if (previous?.has(cell)) {
      const start = previous.get(cell);
      assert.ok(sim.environment.isCorridorFree(start.x, start.y, cell.x, cell.y, cell.radius),
        `cell ${cell.id} crossed terrain between valid endpoints`);
      assert.ok(angleChange(start.angle, cell.angle) <= Math.PI * Math.max(start.turnRate, cell.turnRate) / 60 + 1e-8,
        'disengagement must retain gradual level-dependent turning');
    }
    for (const other of sim.cells) if (other.id > cell.id) {
      assert.ok(gap(cell, other) >= -1e-7, `cells ${cell.id}/${other.id} overlap`);
      if (previous?.has(cell) && previous.has(other)) {
        const a = previous.get(cell), b = previous.get(other);
        const px = b.x - a.x, py = b.y - a.y;
        const dx = other.x - b.x - (cell.x - a.x), dy = other.y - b.y - (cell.y - a.y);
        const squared = dx * dx + dy * dy;
        const t = squared > 1e-24 ? Math.max(0, Math.min(1, -(px * dx + py * dy) / squared)) : 0;
        assert.ok(Math.hypot(px + dx * t, py + dy * t) >= cell.radius + other.radius - 1e-7,
          'bodies must remain separated throughout the shared movement interval');
      }
    }
  }
}

test('a surviving shoreline fight disengages both cells without freezing an unrelated swimmer', () => {
  for (const factionMode of [false, true]) for (const reverse of [false, true]) {
    const sim = world({ factionMode }), [a, b] = pair(sim, reverse);
    const free = sim.addCell({ level: 3, factionId: 0, x: 100, y: 250, angle: 0, cooldown: 60 });
    const first = [a.x, a.y, b.x, b.y], freeStart = free.x;
    const contactKey = `${Math.min(a.id, b.id)}:${Math.max(a.id, b.id)}`;
    let cleared = false;
    for (let tick = 0; tick < 300; tick++) {
      const previous = new Map(sim.cells.map(cell => [cell, { x: cell.x, y: cell.y, angle: cell.angle, turnRate: cell.turnRate }]));
      sim.step(1 / 60); assertSafe(sim, previous);
      assert.equal(sim.stats.fights, 1, 'continuous contact cannot repeat a fight or farm XP');
      if (!sim.contacts.has(contactKey)) cleared = true;
    }
    assert.equal(a.alive, true); assert.equal(b.alive, true); assert.equal(b.level, 1);
    assert.ok(cleared, 'the combat latch must clear through actual separation within five scene seconds');
    assert.ok(Math.hypot(a.x - first[0], a.y - first[1]) > 5, 'predator must leave its frozen position');
    assert.ok(Math.hypot(b.x - first[2], b.y - first[3]) > 5, 'survivor must be able to escape');
    assert.ok(gap(a, b) > 3); assert.equal(a.experience, 1); assert.equal(sim.stats.meals, 1);
    assert.ok(Math.abs(free.x - freeStart - free.speed * 5) < 1e-7);
    assert.equal(free.y, 250, 'an unrelated swimmer must not join the blocked pair');
  }
});

test('surviving combat reuses departure state without extra rolls, timers or immediate heading changes', () => {
  for (const factionMode of [false, true]) for (const reverse of [false, true]) {
    const sim = world({ factionMode }), [a, b] = pair(sim, reverse);
    const angles = [a.angle, b.angle], bornAt = [a.bornAt, b.bornAt];
    let draws = 0; sim.random = () => { draws++; return 0.5; };
    sim.resolveContacts();
    assert.equal(draws, 2, 'only the existing combat and downgrade rolls are consumed');
    assert.deepEqual([a.state, b.state], ['departing', 'departing']);
    assert.deepEqual([a.targetId, b.targetId], [b.id, a.id]);
    assert.deepEqual([a.angle, b.angle], angles); assert.deepEqual([a.bornAt, b.bornAt], bornAt);
    assert.equal(a.cooldown, 7); assert.equal(b.cooldown, sim.settings.reproductionCooldown);
    assert.equal(sim.contacts.size, 1, 'combat remains latched while turning away');
    for (let i = 0; i < 20; i++) sim.resolveContacts();
    assert.equal(draws, 2); assert.equal(sim.stats.fights, 1); assert.equal(a.experience, 1);
    assert.equal(sim.stats.meals, 1); assertSafe(sim);
  }
});

test('a protected immature counterkill still disengages without changing combat or maturity rules', () => {
  for (const factionMode of [false, true]) for (const reverse of [false, true]) {
    const sim = world({ factionMode, combatFailChance: 1, newbornMaturityPeriod: 60 });
    const [a, b] = pair(sim, reverse, { level: 1, generation: 1 });
    const angles = [a.angle, b.angle], bornAt = b.bornAt;
    let draws = 0; sim.random = () => { draws++; return 0; };
    sim.resolveContacts();
    assert.equal(draws, 1); assert.equal(sim.stats.fights, 1); assert.equal(sim.stats.failedAttacks, 1);
    assert.equal(sim.stats.meals, 0); assert.equal(a.alive, true); assert.equal(b.alive, true);
    assert.deepEqual([a.level, b.level], [10, 1]); assert.deepEqual([a.experience, b.experience], [0, 0]);
    assert.deepEqual([a.state, b.state], ['departing', 'departing']); assert.deepEqual([a.angle, b.angle], angles);
    assert.deepEqual([a.cooldown, b.cooldown], [7, 11]); assert.equal(b.bornAt, bornAt); assert.equal(sim.isMature(b), false);
    for (let i = 0; i < 10; i++) sim.resolveContacts();
    assert.equal(draws, 1); assert.equal(sim.stats.fights, 1); assert.equal(sim.contacts.size, 1);
    assertSafe(sim);
  }
});

test('a protected rival winner leaves a fair duel latched and makes both surviving rivals depart', () => {
  for (const factionMode of [false, true]) for (const reverse of [false, true]) {
    const sim = world({ factionMode, newbornMaturityPeriod: 60 });
    const [a, b] = pair(sim, reverse, { level: 10, generation: 1 });
    const angles = [a.angle, b.angle];
    let draws = 0; sim.random = () => { draws++; return b.id < a.id ? 0.25 : 0.75; };
    sim.resolveContacts();
    assert.equal(draws, 1); assert.equal(sim.stats.fights, 1); assert.equal(sim.stats.failedAttacks, 1);
    assert.equal(sim.stats.meals, 0); assert.equal(a.alive, true); assert.equal(b.alive, true);
    assert.deepEqual([a.state, b.state], ['departing', 'departing']); assert.deepEqual([a.angle, b.angle], angles);
    assert.equal(sim.contacts.size, 1); assert.equal(sim.isMature(b), false);
    sim.resolveContacts(); assert.equal(draws, 1); assert.equal(sim.stats.fights, 1); assertSafe(sim);
  }
});

test('surviving level-ten rivals depart after the normal downgrade and victory credit', () => {
  for (const factionMode of [false, true]) for (const reverse of [false, true]) {
    const sim = world({ factionMode }), [a, b] = pair(sim, reverse, { level: 10 });
    const angles = [a.angle, b.angle];
    let draws = 0; sim.random = () => { draws++; return 0.25; };
    sim.resolveContacts();
    const winner = a.id < b.id ? a : b, loser = winner === a ? b : a;
    assert.equal(draws, 2); assert.equal(winner.level, 10); assert.equal(loser.level, 9);
    assert.equal(winner.experience, 1); assert.equal(winner.eaten, 1); assert.equal(sim.stats.meals, 1);
    assert.deepEqual([a.state, b.state], ['departing', 'departing']); assert.deepEqual([a.angle, b.angle], angles);
    assert.equal(sim.contacts.size, 1); assertSafe(sim);
  }
});

test('actual separation clears the existing combat latch and a later reunion can fight again', () => {
  for (const factionMode of [false, true]) {
    const sim = world({ factionMode }), [a, b] = pair(sim);
    sim.resolveContacts();
    const contact = [...sim.contacts.values()][0];
    b.y = a.y - contact.separationDistance - 1;
    sim.resolveContacts(); assert.equal(sim.contacts.size, 0); assert.equal(sim.stats.fights, 1);
    b.y = a.y - a.radius - b.radius;
    sim.resolveContacts();
    assert.equal(sim.stats.fights, 2); assert.equal(sim.stats.meals, 2); assert.equal(a.experience, 2);
    assert.equal(b.alive, false); assert.equal(sim.cells.includes(b), false); assertSafe(sim);
  }
});

test('ordinary lethal contact still reaches the exact touch threshold and does not invent departure', () => {
  for (const factionMode of [false, true]) for (const reverse of [false, true]) {
    const sim = world({ factionMode }), [a, b] = pair(sim, reverse, { level: 1 });
    b.y += 0.01; sim.pendingContacts.length = 0;
    for (let tick = 0; tick < 5 && b.alive; tick++) sim.step(1 / 60);
    assert.equal(sim.stats.fights, 1); assert.equal(sim.stats.meals, 1);
    assert.equal(b.alive, false); assert.notEqual(a.state, 'departing'); assertSafe(sim);
  }
});
