import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../web/sim.js';
import { DEFAULT_SETTINGS, normalizeSettings } from '../web/settings.js';
import { advancePlaybackFrame } from '../web/playback.js';

const phases = [[0, 0], [Math.PI / 2, 0], [0, Math.PI / 2],
  [Math.PI, Math.PI], [2, 4], [4, 2]];

function world(settings = {}, { width = 20000, height = 20000, x = width / 2, y = height / 2,
  angle = 0, phase = 0, phase2 = 0, level = 1 } = {}) {
  let seed = 7193;
  const rng = () => {
    rng.calls++;
    seed = Math.imul(seed, 1664525) + 1013904223 >>> 0;
    return seed / 4294967296;
  };
  rng.calls = 0;
  const sim = new Simulation(width, height, {
    initialCells: 1, autoRestart: false, minimumWalkableDesktop: 100,
    minimumWalkableMobile: 100, accelerationEnabled: false, memoryStrength: 0,
    boundaryDistance: 0, boundaryStrength: 0, ...settings,
  }, rng);
  const cell = sim.cells[0];
  cell.level = level; sim.updateTraits(cell);
  Object.assign(cell, { x, y, angle, phase, phase2 });
  return { sim, cell, rng };
}

function trace(sim, cell, seconds = 20, cornerSize = 200) {
  const startX = cell.x, startY = cell.y, startAngle = cell.angle;
  let path = 0, minimum = 0, maximum = 0, turn = 0, inCorner = 0, firstExit = Infinity;
  const ticks = Math.round(seconds * 60);
  for (let tick = 0; tick < ticks; tick++) {
    const x = cell.x, y = cell.y, angle = cell.angle;
    sim.step(1 / 60);
    path += Math.hypot(cell.x - x, cell.y - y);
    minimum = Math.min(minimum, cell.angle - startAngle);
    maximum = Math.max(maximum, cell.angle - startAngle);
    turn += Math.abs(cell.angle - angle);
    if (cell.x < cornerSize && cell.y < cornerSize) inCorner++;
    else firstExit = Math.min(firstExit, (tick + 1) / 60);
    assert.ok(Number.isFinite(cell.x) && Number.isFinite(cell.y) && Number.isFinite(cell.angle));
    assert.ok(cell.x >= cell.radius - 1e-7 && cell.x <= sim.width - cell.radius + 1e-7);
    assert.ok(cell.y >= cell.radius - 1e-7 && cell.y <= sim.height - cell.radius + 1e-7);
  }
  const displacement = Math.hypot(cell.x - startX, cell.y - startY);
  return { path, displacement, efficiency: displacement / path, width: maximum - minimum,
    turn, inCorner: inCorner / ticks, firstExit };
}

test('default free swimming makes gentle varied forward progress instead of closed loops', () => {
  for (const [phase, phase2] of phases) {
    const { sim, cell } = world({}, { phase, phase2 });
    const movement = trace(sim, cell);
    assert.ok(movement.efficiency >= 0.9, `phases ${phase}/${phase2} must retain forward progress`);
    assert.ok(movement.width <= 1, 'default heading variation must remain gentle over twenty scene seconds');
    assert.ok(movement.turn > 0.02, 'free swimming must retain visible orientation variation');
    assert.ok(Math.abs(movement.path - cell.speed * 20) < 1e-6, 'gentler wandering must not reduce swimming speed');
  }
});

test('default isolated cells leave a corner rather than orbiting in it for most of the scene', () => {
  for (const [phase, phase2] of phases) {
    const { sim, cell } = world({
      boundaryDistance: DEFAULT_SETTINGS.boundaryDistance,
      boundaryStrength: DEFAULT_SETTINGS.boundaryStrength,
    }, { width: 1000, height: 700, x: 20, y: 20, angle: Math.PI * 1.25, phase, phase2 });
    const movement = trace(sim, cell);
    assert.ok(movement.firstExit <= 8, `phases ${phase}/${phase2} should leave the initial corner promptly`);
    assert.ok(movement.inCorner <= 0.4, 'the corner must not trap an isolated cell for most of its movement');
    assert.ok(movement.displacement >= 350, 'the cell should continue exploring after leaving the corner');
  }
});

test('a nonzero default wander does not pull a cell back to its original outward wall bearing', () => {
  for (const [phase, phase2] of phases) {
    const { sim, cell } = world({ boundaryDistance: 150, boundaryStrength: 8 },
      { x: 50, y: 10000, angle: Math.PI, phase, phase2 });
    trace(sim, cell, 12);
    assert.ok(cell.x > 350, 'a completed border avoidance turn must persist during later free swimming');
  }
});

test('wandering frequency changes cadence without turning gentle default width into a large orbit', () => {
  for (const wanderFrequency of [0.1, 0.35, 1, 4]) {
    const { sim, cell } = world({ wanderFrequency }, { phase: 2, phase2: 4 });
    const movement = trace(sim, cell);
    assert.ok(movement.width <= 1, `frequency ${wanderFrequency} must keep the default angular width bounded`);
    assert.ok(movement.efficiency >= 0.9);
    assert.ok(movement.turn > 0.001);
  }
});

test('zero wandering remains exactly straight at every cell level and supported cadence', () => {
  for (const level of [1, 5, 10]) for (const wanderFrequency of [0.1, 4]) {
    const angle = 0.4, { sim, cell } = world({ wanderStrength: 0, wanderFrequency }, { level, angle });
    const x = cell.x, y = cell.y;
    trace(sim, cell, 10);
    assert.ok(Math.abs(cell.angle - angle) < 1e-12);
    assert.ok(Math.abs(cell.x - x - Math.cos(angle) * cell.speed * 10) < 1e-7);
    assert.ok(Math.abs(cell.y - y - Math.sin(angle) * cell.speed * 10) < 1e-7);
  }
});

test('higher-level free swimmers retain narrower variation without losing their directed turning traits', () => {
  const low = world({}, { level: 1 }), high = world({}, { level: 10 });
  const lowTrace = trace(low.sim, low.cell), highTrace = trace(high.sim, high.cell);
  assert.ok(low.cell.wanderStrength > high.cell.wanderStrength);
  assert.ok(low.cell.turnRate > high.cell.turnRate);
  assert.ok(lowTrace.width > highTrace.width * 2, 'level agility must affect the actual free path');
  assert.ok(highTrace.efficiency >= lowTrace.efficiency);
});

test('free variation uses scene time without new random draws or playback batch dependence', () => {
  const single = world(), batched = world(), playback = world();
  const before = [single, batched, playback].map(({ rng }) => rng.calls);
  for (let tick = 0; tick < 600; tick++) single.sim.step(1 / 60);
  for (let batch = 0; batch < 20; batch++) batched.sim.step(0.5);
  for (let frame = 0; frame < 120; frame++) advancePlaybackFrame(playback.sim, 1);
  const state = ({ sim, cell }) => ({ time: sim.time, x: cell.x, y: cell.y, angle: cell.angle,
    tail: cell.tail.map(point => [point.x, point.y]) });
  assert.deepEqual(state(single), state(batched));
  assert.deepEqual(state(single), state(playback));
  [single, batched, playback].forEach(({ rng }, index) => assert.equal(rng.calls, before[index]));
});

test('the old factory wander preset migrates once while custom and explicitly versioned presets remain editable', () => {
  assert.equal(DEFAULT_SETTINGS.wanderStrength, 0.15);
  assert.equal(DEFAULT_SETTINGS.wanderingVersion, 1);
  const migrated = normalizeSettings({ wanderStrength: 0.65 });
  assert.equal(migrated.wanderStrength, 0.15);
  assert.equal(migrated.wanderingVersion, 1);
  assert.equal(normalizeSettings(migrated).wanderStrength, 0.15);
  assert.equal(normalizeSettings({ wanderStrength: 0.65, wanderingVersion: 1 }).wanderStrength, 0.65);
  for (const wanderStrength of [0, 0.15, 0.3, 1, 3])
    assert.equal(normalizeSettings({ wanderStrength }).wanderStrength, wanderStrength);
});
