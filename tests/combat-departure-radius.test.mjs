import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';

function world(factionMode, downgradeChance) {
  const sim = new Simulation(1000, 700, {
    minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    initialCells: 1, maxCells: 12, autoRestart: false,
    factionMode, factionCount: 2, downgradeChance,
    accelerationEnabled: false, memoryStrength: 0, wanderStrength: 0,
    boundaryDistance: 0, boundaryStrength: 0,
    visionDistance: 1000, visionDecay: 1,
  }, () => 0.5);
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
  return sim;
}

test('a downgraded combat pair keeps departing until the original contact latch can clear', () => {
  for (const factionMode of [false, true]) for (const downgradeChance of [0.5, 1]) for (const winnerFirst of [false, true]) {
    const sim = world(factionMode, downgradeChance);
    const a = sim.addCell({ level: 10, factionId: 0, x: 400, y: 350, angle: 0 });
    const b = sim.addCell({ level: 10, factionId: 1, x: 800, y: 350, angle: Math.PI });
    // A lower-level survivor keeps this encounter outside the final showdown.
    sim.addCell({ level: 1, factionId: 0, x: 800, y: 100 });
    b.x = a.x + a.radius + b.radius; b.y = a.y;
    let draws = 0;
    sim.random = () => draws++ === 0 ? (winnerFirst ? 0.25 : 0.75) : 0.25;
    sim.resolveContacts();
    const winner = winnerFirst ? a : b, loser = winnerFirst ? b : a;
    const contactKey = `${Math.min(a.id, b.id)}:${Math.max(a.id, b.id)}`;
    const contact = sim.contacts.get(contactKey);
    assert.equal(loser.level, 9); assert.equal(loser.alive, true);
    assert.equal(sim.stats.fights, 1); assert.ok(!sim.finalShowdown);
    const distance = Math.hypot(winner.x - loser.x, winner.y - loser.y);
    assert.ok(distance > winner.radius + loser.radius + 3,
      'downgrade shrink already exceeds clearance computed from the current bodies');
    assert.ok(distance < contact.separationDistance,
      'the same encounter still requires separation based on its original body sizes');
    // Model the winner having completed its outward turn, before the pair has
    // actually cleared the retained encounter. It must not pursue again yet.
    const side = winner.x < loser.x ? 1 : -1;
    winner.angle = side === 1 ? Math.PI : 0;
    sim.move(winner, [loser], 1 / 60, true);
    assert.equal(winner.state, 'departing'); assert.equal(winner.targetId, loser.id);
    assert.equal(sim.contacts.has(contactKey), true);
    assert.equal(sim.stats.fights, 1, 'departure must not repeat a continuously latched fight');

    loser.x = winner.x + side * (contact.separationDistance + 1); loser.y = winner.y;
    sim.resolveContacts();
    assert.equal(sim.contacts.has(contactKey), false);
    sim.move(winner, [loser], 1 / 60, true);
    assert.equal(winner.state, 'chasing', 'ordinary pursuit resumes after genuine separation');
    assert.equal(winner.targetId, loser.id);
  }
});
