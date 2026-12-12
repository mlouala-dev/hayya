import test from 'node:test';
import assert from 'node:assert/strict';
import { Simulation, tailSampleSpacing } from '../web/sim.js';
import { DEFAULT_SETTINGS } from '../web/settings.js';

function world(settings = {}) {
  const sim = new Simulation(20000, 20000, {
    ...DEFAULT_SETTINGS, minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    autoRestart: false, accelerationEnabled: false, ...settings,
  }, () => 0.4);
  sim.cells = [];
  sim.byId.clear();
  return sim;
}

function founder(sim, level = 1) {
  const cell = sim.addCell({ level, x: 5000, y: 5000, angle: 0 });
  assert.ok(cell);
  sim.recordTail(cell, cell.x, cell.y);
  return cell;
}

function moveTo(sim, cell, x, y) {
  const previousX = cell.x, previousY = cell.y;
  cell.x = x; cell.y = y;
  sim.recordTail(cell, previousX, previousY);
}

function length(tail) {
  let total = 0;
  for (let i = 1; i < tail.length; i++) {
    const a = tail.at(i - 1), b = tail.at(i);
    total += Math.hypot(a.x - b.x, a.y - b.y);
  }
  return total;
}

function straight(sim, cell, distance, step) {
  const x = cell.x, y = cell.y, count = Math.ceil(distance / step);
  for (let i = 1; i <= count; i++) moveTo(sim, cell, x + distance * i / count, y);
}

test('starting tail length scales with actual radius across levels, body sizes and movement speeds', () => {
  for (const baseRadius of [3, 7, 14]) for (const level of [1, 5, 10]) for (const speed of [10, 46, 160]) {
    const sim = world({ baseRadius, baseSpeed: speed });
    const cell = founder(sim, level), pitch = tailSampleSpacing(cell.radius);
    straight(sim, cell, cell.radius * 20, speed / 60);
    const budget = (sim.tailCapacity(cell) - 1) * pitch;
    assert.ok(length(cell.tail) <= budget + 1e-6, `${baseRadius}/${level}/${speed}: too long`);
    assert.ok(length(cell.tail) >= budget - pitch - 1e-6, `${baseRadius}/${level}/${speed}: too short`);
    assert.ok(Math.abs(cell.tail.distanceLimit / cell.radius - 119 * 46 / (60 * 7)) < 1e-12);
    assert.equal(cell.tail.at(0).x, cell.x);
    assert.equal(cell.tail.at(0).y, cell.y);
    assert.equal(cell.tail.capacity, DEFAULT_SETTINGS.tailLength);
  }
});

test('spatial tails retain meal growth and maximum capacity without recurring record allocations', () => {
  const sim = world({ tailLength: 12, tailPerMeal: 7, maxTailLength: 30 });
  const cell = founder(sim), pitch = tailSampleSpacing(cell.radius);
  straight(sim, cell, pitch * 100, pitch * 0.4);
  assert.equal(cell.tail.length, 12);
  cell.eaten = 2;
  straight(sim, cell, pitch * 100, pitch * 0.4);
  assert.equal(cell.tail.capacity, 26);
  assert.equal(cell.tail.length, 26);
  cell.eaten = 100;
  straight(sim, cell, pitch * 100, pitch * 0.4);
  assert.equal(cell.tail.capacity, 30);
  assert.equal(cell.tail.length, 30);
  const allocations = sim.diagnostics.historyAllocations;
  const records = new Set(cell.tail);
  straight(sim, cell, pitch * 1000, pitch * 0.4);
  assert.equal(sim.diagnostics.historyAllocations, allocations);
  assert.ok([...cell.tail].every(point => records.has(point)));
  assert.ok(length(cell.tail) <= 29 * pitch + 1e-6);
});

test('stationary tails do not grow or consume records and zero/one-point settings remain bounded', () => {
  for (const capacity of [0, 1, 28]) {
    const sim = world({ tailLength: capacity, maxTailLength: capacity });
    const cell = founder(sim), initialLength = cell.tail.length;
    const allocations = sim.diagnostics.historyAllocations;
    for (let i = 0; i < 100; i++) sim.recordTail(cell, cell.x, cell.y);
    assert.equal(cell.tail.length, initialLength);
    assert.equal(sim.diagnostics.historyAllocations, allocations);
    straight(sim, cell, cell.radius * 10, tailSampleSpacing(cell.radius) * 0.3);
    assert.ok(cell.tail.length <= capacity);
    if (capacity === 0) assert.equal(cell.tail.length, 0);
    if (capacity === 1) assert.deepEqual(cell.tail.at(0), { x: cell.x, y: cell.y });
  }
});

test('exact-pitch movement records distinct spatial anchors rather than duplicate endpoints', () => {
  const sim = world(), cell = founder(sim), pitch = tailSampleSpacing(cell.radius);
  const x = cell.x, y = cell.y;
  for (let i = 1; i <= cell.tail.capacity + 1; i++) moveTo(sim, cell, x + i * pitch, y);
  assert.equal(cell.tail.length, cell.tail.capacity);
  for (let i = 1; i < cell.tail.length; i++) {
    assert.ok(cell.tail.at(i - 1).x > cell.tail.at(i).x, 'adjacent records must not duplicate endpoints');
  }
  assert.ok(Math.abs(length(cell.tail) - (cell.tail.capacity - 1) * pitch) < 1e-6);
});

test('each exact-pitch movement invalidates the tail cache once', () => {
  const sim = world(), cell = founder(sim), pitch = tailSampleSpacing(cell.radius);
  const x = cell.x, y = cell.y;
  for (let i = 1; i <= 80; i++) {
    const before = cell.tail.version;
    moveTo(sim, cell, x + i * pitch, y);
    assert.equal(cell.tail.version - before, 1, `movement ${i} should not double-count its committed sample`);
  }
});

test('sub-pitch turns accumulate traveled distance even when the cell repeatedly returns to its origin', () => {
  const sim = world(), cell = founder(sim), pitch = tailSampleSpacing(cell.radius);
  const x = cell.x, y = cell.y, side = pitch * 0.4;
  for (let i = 0; i < 100; i++) {
    moveTo(sim, cell, x + side, y);
    moveTo(sim, cell, x + side, y + side);
    moveTo(sim, cell, x, y + side);
    moveTo(sim, cell, x, y);
  }
  assert.equal(cell.tail.length, cell.tail.capacity, 'distance accumulation must not depend on displacement from the last anchor');
  assert.ok([...cell.tail].every(point => Number.isFinite(point.x) && Number.isFinite(point.y)));
  assert.equal(cell.tail.at(0).x, x);
  assert.equal(cell.tail.at(0).y, y);
});

test('tail budgets follow fitting radius and trait changes without stretching retained history', () => {
  const sim = world(), cell = founder(sim, 7);
  straight(sim, cell, cell.radius * 20, tailSampleSpacing(cell.radius) * 0.4);
  const oldPoints = cell.tail.map(point => ({ ...point }));
  sim.radiusScale = 0.4;
  sim.updateTraits(cell);
  sim.recordTail(cell, cell.x, cell.y);
  assert.ok(Math.abs(cell.tail.distanceLimit - (cell.tail.capacity - 1) * tailSampleSpacing(cell.radius)) < 1e-12);
  for (let i = 1; i < cell.tail.length; i++) assert.deepEqual(cell.tail.at(i), oldPoints[i]);
  const expected = cell.tail.distanceLimit;
  straight(sim, cell, cell.radius * 20, tailSampleSpacing(cell.radius) * 0.4);
  assert.ok(length(cell.tail) <= expected + 1e-6);
  assert.ok(length(cell.tail) >= expected - tailSampleSpacing(cell.radius) - 1e-6);
});

test('separation keeps the spatial tail head attached to the final collision position', () => {
  const sim = world(), first = founder(sim), second = sim.addCell({ x: 5100, y: 5000, angle: Math.PI });
  sim.recordTail(second, second.x, second.y);
  straight(sim, first, first.radius * 5, tailSampleSpacing(first.radius) * 0.4);
  second.x = first.x + first.radius;
  second.y = first.y;
  sim.recordTail(second, 5100, 5000);
  sim.separateCells();
  for (const cell of [first, second]) {
    assert.equal(cell.tail.at(0).x, cell.x);
    assert.equal(cell.tail.at(0).y, cell.y);
    assert.ok(cell.tail.length <= sim.tailCapacity(cell));
  }
  assert.ok(Math.hypot(first.x - second.x, first.y - second.y) >= first.radius + second.radius - 1e-6);
});

test('viewport resize scales existing tail coordinates once without fabricating a traveled segment', () => {
  const sim = world(), cell = founder(sim, 5);
  straight(sim, cell, cell.radius * 15, tailSampleSpacing(cell.radius) * 0.4);
  const before = cell.tail.map(point => ({ ...point }));
  const allocations = sim.diagnostics.historyAllocations;
  sim.resize(30000, 16000);
  assert.equal(cell.tail.length, before.length);
  assert.equal(sim.diagnostics.historyAllocations, allocations);
  for (let i = 0; i < before.length; i++) {
    assert.ok(Math.abs(cell.tail.at(i).x - before[i].x * 1.5) < 1e-9);
    assert.ok(Math.abs(cell.tail.at(i).y - before[i].y * 0.8) < 1e-9);
  }
  assert.equal(cell.tail.at(0).x, cell.x);
  assert.equal(cell.tail.at(0).y, cell.y);
  assert.equal(cell.tail._headX, cell.x);
  assert.equal(cell.tail._headY, cell.y);
  assert.ok(Math.abs(cell.tail.distanceLimit - (cell.tail.capacity - 1) * tailSampleSpacing(cell.radius)) < 1e-12);
});

test('very long displacement skips discarded samples and keeps only bounded recent history', () => {
  const sim = world(), cell = founder(sim), pitch = tailSampleSpacing(cell.radius);
  const beforeVersion = cell.tail.version;
  moveTo(sim, cell, cell.x + pitch * 10000000, cell.y);
  assert.equal(cell.tail.length, cell.tail.capacity);
  assert.ok(cell.tail.version - beforeVersion <= cell.tail.capacity + 3, 'work must scale with the retained history, not teleport distance');
  assert.ok(length(cell.tail) <= cell.tail.distanceLimit + 1e-6);
  assert.ok(length(cell.tail) >= cell.tail.distanceLimit - pitch - 1e-6);
  assert.equal(cell.tail.at(0).x, cell.x);
  assert.equal(cell.tail.at(0).y, cell.y);
});

test('disabling and restoring tails starts at the current location rather than recording hidden movement', () => {
  const sim = world(), cell = founder(sim), pitch = tailSampleSpacing(cell.radius);
  straight(sim, cell, pitch * 100, pitch * 0.4);
  sim.applySettings({ ...sim.settings, tailLength: 0, maxTailLength: 0 });
  moveTo(sim, cell, cell.x + pitch * 1000, cell.y);
  assert.equal(cell.tail.length, 0);
  sim.applySettings({ ...sim.settings, tailLength: 28, maxTailLength: 180 });
  const x = cell.x;
  moveTo(sim, cell, x + pitch * 0.25, cell.y);
  assert.ok(length(cell.tail) <= pitch * 0.25 + 1e-6);
  assert.ok([...cell.tail].every(point => point.x >= x - 1e-6));
});
