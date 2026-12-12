import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';

function random(seed = 713) {
  return () => { seed = Math.imul(seed, 1664525) + 1013904223 | 0; return (seed >>> 0) / 4294967296; };
}
function world(mode) {
  const sim = new Simulation(700, 500, { initialCells: 12, maxCells: 30, autoRestart: false, qualityMode: mode }, random());
  for (let i = 0; i < 240; i++) sim.step(1 / 60);
  return {
    time: sim.time, stats: sim.stats,
    birthEchoes: [...sim.birthEchoes].map(echo => ({ ...echo })),
    cells: sim.cells.map(c => ({
      id: c.id, name: c.name, level: c.level, x: c.x, y: c.y, angle: c.angle, radius: c.radius,
      speed: c.speed, vision: c.vision, cooldown: c.cooldown, bornAt: c.bornAt, eaten: c.eaten, experience: c.experience,
      speedMultiplier: c.speedMultiplier, currentSpeed: c.currentSpeed,
      accelerationStart: c.accelerationStart, accelerationEnd: c.accelerationEnd,
      accelerationPeak: c.accelerationPeak, accelerationCount: c.accelerationCount,
      accelerationKind: c.accelerationKind, randomAccelerationDelay: c.randomAccelerationDelay,
      tail: [...c.tail].map(p => [p.x, p.y]),
      memory: [...c.memory].map(m => [m.x, m.y, m.kind, m.seenAt, m.strength]),
    })),
  };
}

test('visual quality modes produce identical seeded physics, histories and life events', () => {
  const expected = world('high');
  for (const mode of ['auto', 'medium', 'low']) assert.deepEqual(world(mode), expected);
});

test('appearance and probability edits do not recompute physical traits or separate cells', () => {
  const sim = new Simulation(700, 500, { initialCells: 12, autoRestart: false }, random());
  let traitCalls = 0, separationCalls = 0;
  const traits = sim.updateTraits.bind(sim), separate = sim.separateCells.bind(sim);
  sim.updateTraits = c => { traitCalls++; return traits(c); };
  sim.separateCells = (...args) => { separationCalls++; return separate(...args); };
  const before = sim.cells.map(c => [c.x, c.y, c.radius, c.angle]);
  sim.applySettings({ ...sim.settings, birthChance: 0.5, glowRadius: 25, glowIntensity: 0.5, qualityMode: 'low', backgroundColor: '#112233' });
  assert.equal(traitCalls, 0);
  assert.equal(separationCalls, 0);
  assert.deepEqual(sim.cells.map(c => [c.x, c.y, c.radius, c.angle]), before);
});
