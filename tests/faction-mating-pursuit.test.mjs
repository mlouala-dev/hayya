import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';
import { generateEnvironment } from '../web/environment.js';

const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;
const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius;

function seeded(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function world() {
  const sim = new Simulation(540, 1200, {
    factionMode: true, factionCount: 2, initialCells: 1, maxCells: 30,
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    autoRestart: false, restartDelay: 120,
  }, seeded(7));
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
  // A re-entrant shore like the one beside the pair in the reported scene.
  sim.environment = new Environment(sim.width, sim.height, [{ kind: 'border', points: [
    { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.3 },
    { x: 0.16, y: 0.3 }, { x: 0.16, y: 1 }, { x: 0, y: 1 },
  ] }], 50);
  sim.boundaries = [sim.rectangle, sim.environment];
  return sim;
}

function pair(sim, levels, reverse = false, angles = [Math.PI / 2, -Math.PI / 2]) {
  let a, b;
  const first = () => sim.addCell({ level: levels[0], factionId: 0, x: 125, y: 400, angle: angles[0] });
  const second = () => sim.addCell({ level: levels[1], factionId: 0, x: 400, y: 1000, angle: angles[1] });
  if (reverse) { b = second(); a = first(); } else { a = first(); b = second(); }
  assert.ok(a && b);
  b.x = a.x + a.radius + b.radius + 10; b.y = a.y;
  assert.ok(gap(a, b) > 9, 'parents start apart, rather than pre-positioned at a contact');
  return [a, b];
}

function assertSafe(sim, parents, previous = null) {
  const [a, b] = parents;
  for (const cell of parents) {
    assert.equal(cell.radius, cell.naturalRadius, 'arrival must retain the collision radius');
    assert.ok(sim.isPositionWalkable(cell), `cell ${cell.id} must remain outside the shore and viewport`);
    if (previous) {
      const start = previous.get(cell);
      assert.ok(sim.environment.isCorridorFree(start.x, start.y, cell.x, cell.y, cell.radius),
        'approach movement must not cut across terrain between safe endpoints');
    }
  }
  assert.ok(gap(a, b) >= -1e-7, 'reproduction must not require overlapping physical bodies');
}

function observeAttempts(sim, parents) {
  const [a, b] = parents, attempts = [];
  const processContact = sim.processContact;
  sim.processContact = function (other) {
    const cell = this._contactCell;
    const parentPair = (cell === a && other === b) || (cell === b && other === a);
    const cooldown = parentPair ? a.cooldown : 0;
    const contactGap = parentPair ? gap(a, b) : Infinity;
    const result = processContact.call(this, other);
    if (parentPair && a.cooldown > cooldown + 1e-9) {
      // Capture the physical contact before newborn placement can move parents.
      assert.ok(contactGap >= -1e-7 && contactGap <= 1e-5,
        `an attempt must occur at exact body contact, not at glow overlap: gap ${contactGap}`);
      assertSafe(this, parents);
      assert.equal(a.cooldown, this.settings.reproductionCooldown);
      assert.equal(b.cooldown, this.settings.reproductionCooldown);
      attempts.push({ time: this.time, gap: contactGap });
    }
    return result;
  };
  return attempts;
}

function advanceUntil(sim, parents, done, duration) {
  for (let tick = 0; tick < duration * 60 && !done(); tick++) {
    const previous = new Map(parents.map(cell => [cell, { x: cell.x, y: cell.y }]));
    assertSafe(sim, parents);
    sim.step(1 / 60);
    // Placement after a successful birth has its own regression coverage.
    if (!sim.stats.births) assertSafe(sim, parents, previous);
  }
}

for (const levels of [[1, 9], [3, 6], [8, 9]]) {
  test(`mixed faction levels ${levels.join('/')} reach real contact near a concave shore at default speed`, () => {
    for (const reverse of [false, true]) {
      for (const angles of [[Math.PI / 2, -Math.PI / 2], [Math.PI / 2, Math.PI / 2]]) {
        const sim = world(), parents = pair(sim, levels, reverse, angles);
        const attempts = observeAttempts(sim, parents);
        // Keep default speed, turning, acceleration and shared memory active;
        // isolate pursuit/contact from the intentional reproduction lottery.
        sim.random = () => 0;
        advanceUntil(sim, parents, () => sim.stats.births > 0, 10);
        assert.equal(attempts.length, 1, 'eligible parents must make a real attempt within ten scene seconds');
        assert.equal(sim.stats.births, 1);
        assert.ok(sim.time <= 10);
        const child = sim.cells.find(cell => cell.generation > 0);
        assert.equal(child?.factionId, 0);
        assert.equal(child?.level, Math.floor((levels[0] + levels[1]) / 2));
        assert.equal(sim.stats.fights, 0);
      }
    }
  });
}

test('failed mixed attempts can recur only after cooldown, then succeed without relaxing contact', () => {
  const sim = world(), parents = pair(sim, [8, 9]);
  const attempts = observeAttempts(sim, parents);
  sim.random = () => 0.999999;
  advanceUntil(sim, parents, () => attempts.length >= 3, 40);
  assert.ok(attempts.length >= 3, 'failed rolls must not leave a pair permanently orbiting or latched');
  assert.equal(sim.stats.births, 0);
  for (let i = 1; i < attempts.length; i++) {
    assert.ok(attempts[i].time - attempts[i - 1].time >= sim.settings.reproductionCooldown - 1e-8,
      'continuous contact must not bypass either parent\'s global cooldown');
  }
  const failedAt = attempts.at(-1).time, failedCount = attempts.length;
  sim.random = () => 0;
  advanceUntil(sim, parents, () => sim.stats.births > 0, 30);
  assert.equal(sim.stats.births, 1, 'the next successful roll must produce a child through ordinary movement');
  assert.equal(attempts.length, failedCount + 1);
  assert.ok(attempts.at(-1).time - failedAt >= sim.settings.reproductionCooldown - 1e-8);
  assert.equal(sim.stats.fights, 0);
});
