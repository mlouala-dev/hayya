import test from 'node:test';
import assert from 'node:assert/strict';
import { generateEnvironment } from '../web/environment.js';

function seeded(seed) {
  return () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
}

function area(points) {
  let sum = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) sum += points[j].x * points[i].y - points[i].x * points[j].y;
  return Math.abs(sum) / 2;
}

function inside(points, x, y) {
  let result = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[j], b = points[i];
    if ((a.y > y) !== (b.y > y) && x < a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y)) result = !result;
  }
  return result;
}

function clearance(points, x, y) {
  let nearest = Infinity;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length], dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy)));
    nearest = Math.min(nearest, Math.hypot(x - a.x - dx * t, y - a.y - dy * t));
  }
  return inside(points, x, y) ? -nearest : nearest;
}

const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
function intersects(a, b, c, d) {
  return cross(a, b, c) * cross(a, b, d) < -1e-10 && cross(c, d, a) * cross(c, d, b) < -1e-10;
}

function assertSeparatedPolygons(a, b) {
  for (const point of a.points) assert.ok(!inside(b.points, point.x, point.y) || Math.abs(clearance(b.points, point.x, point.y)) < 1e-7);
  for (const point of b.points) assert.ok(!inside(a.points, point.x, point.y) || Math.abs(clearance(a.points, point.x, point.y)) < 1e-7);
  for (let i = 0; i < a.points.length; i++) for (let j = 0; j < b.points.length; j++) {
    assert.equal(intersects(a.points[i], a.points[(i + 1) % a.points.length], b.points[j], b.points[(j + 1) % b.points.length]), false);
  }
}

test('thresholded fractal coasts are simple, disjoint and respect exact walkable budgets', () => {
  const counts = new Set();
  for (let seed = 1; seed <= 24; seed++) for (const minimum of [50, 65, 80, 100]) {
    const environment = generateEnvironment(800, 600, minimum, seeded(seed * 7919));
    const blocked = environment.obstacles.reduce((sum, obstacle) => sum + area(obstacle.points), 0);
    assert.ok(environment.walkableFraction + 1e-12 >= minimum / 100);
    assert.ok(Math.abs(environment.walkableFraction - (1 - blocked / 480000)) < 1e-12);
    if (minimum === 100) { assert.equal(environment.empty, true); assert.equal(environment.islands.length, 0); continue; }
    counts.add(environment.islands.length);
    assert.ok(environment.islands.length >= 1 && environment.islands.length <= 5);
    assert.equal(environment.obstacles.filter(obstacle => obstacle.kind === 'border').length, 4);
    for (const obstacle of environment.obstacles) {
      assert.ok(Math.abs(obstacle.area - area(obstacle.points)) < 1e-9);
      for (const point of obstacle.points) assert.ok(point.x >= 0 && point.y >= 0 && point.x <= 800 && point.y <= 600);
      for (let i = 0; i < obstacle.points.length; i++) for (let j = i + 2; j < obstacle.points.length; j++) {
        if (i === 0 && j === obstacle.points.length - 1) continue;
        assert.equal(intersects(obstacle.points[i], obstacle.points[(i + 1) % obstacle.points.length], obstacle.points[j], obstacle.points[(j + 1) % obstacle.points.length]), false);
      }
      if (obstacle.kind === 'island') assert.ok(obstacle.points.length <= 100);
      else assert.ok(obstacle.points.some(point => point.x === 0 || point.x === 800 || point.y === 0 || point.y === 600));
    }
    for (let i = 0; i < environment.obstacles.length; i++) for (let j = i + 1; j < environment.obstacles.length; j++) assertSeparatedPolygons(environment.obstacles[i], environment.obstacles[j]);
  }
  assert.deepEqual([...counts].sort(), [1, 2, 3, 4, 5]);
});

test('constant random generators remain deterministic and leave connected generous channels', () => {
  for (const constant of [0, 0.5, 1]) {
    const environment = generateEnvironment(1000, 700, 50, () => constant);
    const repeat = generateEnvironment(1000, 700, 50, () => constant);
    assert.deepEqual(environment.obstacles.map(obstacle => obstacle.points), repeat.obstacles.map(obstacle => obstacle.points));
    const columns = 400, rows = 280, step = 2.5, free = new Uint8Array(columns * rows), visited = new Uint8Array(free.length), queue = new Int32Array(free.length);
    let start = -1, total = 0;
    for (let iy = 0; iy < rows; iy++) for (let ix = 0; ix < columns; ix++) {
      const index = iy * columns + ix;
      if (environment.isDiscFree((ix + 0.5) * step, (iy + 0.5) * step, 5)) { free[index] = 1; total++; start = index; }
    }
    let head = 0, tail = 0; queue[tail++] = start; visited[start] = 1;
    while (head < tail) {
      const index = queue[head++], ix = index % columns, iy = Math.floor(index / columns);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if ((!dx && !dy) || ix + dx < 0 || ix + dx >= columns || iy + dy < 0 || iy + dy >= rows) continue;
        const next = index + dx + dy * columns;
        if (free[next] && !visited[next] && environment.isDiscFree((ix + 0.5 + dx * 0.5) * step, (iy + 0.5 + dy * 0.5) * step, 5)) { visited[next] = 1; queue[tail++] = next; }
      }
    }
    assert.equal(tail, total, 'fine-grid disc channels connect, including diagonals checked at their midpoint');
    assert.ok(total > free.length / 2);
  }
});

test('sampling reuses its result and provides signed clearance with outward unit normals', () => {
  const environment = generateEnvironment(1000, 700, 65, seeded(41));
  const result = environment.sample(500, 350);
  assert.equal(environment.sample(100, 350), result);
  for (const obstacle of environment.obstacles) for (let i = 0; i < obstacle.points.length; i++) {
    const a = obstacle.points[i], b = obstacle.points[(i + 1) % obstacle.points.length];
    const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy), nx = dy / length, ny = -dx / length;
    const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
    const outsideX = x + nx * 0.1, outsideY = y + ny * 0.1;
    // Adjacent shores share an internal corner seam, not an exposed coast.
    if (environment.obstacles.some(other => other !== obstacle && inside(other.points, outsideX, outsideY))) continue;
    const outside = environment.sample(outsideX, outsideY);
    assert.ok(outside.distance > 0 && outside.nx * nx + outside.ny * ny > 0.999);
    assert.ok(Math.abs(Math.hypot(outside.nx, outside.ny) - 1) < 1e-10);
    assert.ok(environment.sample(x - nx * 0.1, y - ny * 0.1).distance < 0);
  }
  for (let y = 0; y <= 700; y += 23) for (let x = 0; x <= 1000; x += 29) {
    const exact = Math.min(...environment.obstacles.map(obstacle => clearance(obstacle.points, x, y)));
    const sampled = environment.sample(x, y);
    assert.equal(sampled.distance < -1e-7, exact < -1e-7);
    assert.ok(Math.abs(sampled.distance - exact) <= environment._fieldError + 1e-3);
  }
});

test('hard constraints exclude complete circles from concave islands, shores and viewport edges', () => {
  for (const constant of [0, 0.5, 1]) {
    const environment = generateEnvironment(900, 600, 50, () => constant);
    for (let y = -10; y <= 610; y += 31) for (let x = -10; x <= 910; x += 37) {
      const cell = { x, y, radius: 13, angle: Math.PI / 4 };
      environment.constrain(cell);
      assert.equal(environment.isDiscFree(cell.x, cell.y, cell.radius), true, `circle remains blocked at ${x},${y}`);
      assert.ok(cell.x >= 13 - 1e-6 && cell.x <= 887 + 1e-6 && cell.y >= 13 - 1e-6 && cell.y <= 587 + 1e-6);
      for (const obstacle of environment.obstacles) assert.ok(clearance(obstacle.points, cell.x, cell.y) >= cell.radius - 1e-7);
    }
  }
});

test('swept movement cannot tunnel through an island and reflects inward heading', () => {
  const environment = generateEnvironment(1000, 700, 50, () => 0);
  const island = environment.islands[0], y = (island.bounds.minY + island.bounds.maxY) / 2;
  let previousX, destinationX, encounteredLand = false;
  for (let x = 11; x < 990; x += 2) {
    if (environment.isDiscFree(x, y, 10)) {
      if (encounteredLand) { destinationX = x; break; }
      if (previousX === undefined) previousX = x;
    } else if (previousX !== undefined) encounteredLand = true;
  }
  assert.ok(Number.isFinite(previousX) && Number.isFinite(destinationX));
  const cell = { x: destinationX, y, radius: 10, angle: 0 };
  assert.equal(environment.isDiscFree(previousX, y, 10), true);
  assert.equal(environment.isDiscFree(destinationX, y, 10), true);
  assert.equal(environment.constrain(cell, previousX, y), true);
  assert.ok(cell.x < (island.bounds.minX + island.bounds.maxX) / 2);
  assert.equal(environment.isDiscFree(cell.x, cell.y, cell.radius), true);
  const normal = environment.sample(cell.x, cell.y);
  assert.ok(Math.cos(cell.angle) * normal.nx + Math.sin(cell.angle) * normal.ny >= -1e-7);
  // Starting exactly at the corrected contact must also block the next step.
  const contactX = cell.x, contactY = cell.y;
  cell.x = destinationX; cell.angle = 0;
  environment.constrain(cell, contactX, contactY);
  assert.ok(cell.x < (island.bounds.minX + island.bounds.maxX) / 2);
  assert.equal(environment.isDiscFree(cell.x, cell.y, cell.radius), true);
});

test('random fast paths stop on their first obstacle without allocating new sample objects', () => {
  const random = seeded(2026);
  for (let seed = 1; seed <= 8; seed++) {
    const environment = generateEnvironment(1000, 700, 50, seeded(seed));
    const shared = environment.sample(500, 350);
    for (let trial = 0; trial < 80; trial++) {
      const radius = 2 + random() * 20, x = radius + random() * (1000 - 2 * radius), y = radius + random() * (700 - 2 * radius);
      if (!environment.isDiscFree(x, y, radius)) continue;
      const targetX = radius + random() * (1000 - 2 * radius), targetY = radius + random() * (700 - 2 * radius);
      const cell = { x: targetX, y: targetY, radius, angle: Math.atan2(targetY - y, targetX - x) };
      environment.constrain(cell, x, y);
      assert.equal(environment.isDiscFree(cell.x, cell.y, radius), true);
      // Every prefix up to the returned point must be navigable, not merely
      // the final point on the far side of an obstacle.
      for (let step = 1; step <= 80; step++) assert.equal(environment.isDiscFree(x + (cell.x - x) * step / 80, y + (cell.y - y) * step / 80, radius), true);
      assert.equal(environment.sample(cell.x, cell.y), shared);
    }
  }
});

test('resize preserves physical island outlines and fixed centers, restores the scene and handles tiny viewports', () => {
  const environment = generateEnvironment(800, 600, 65, seeded(9));
  const original = environment.obstacles.map(obstacle => obstacle.points.map(point => ({ x: point.x / 800, y: point.y / 600 })));
  const fraction = environment.walkableFraction, version = environment.version;
  environment.resize(1200, 400);
  assert.notEqual(environment.version, version);
  assert.ok(environment.walkableFraction + 1e-12 >= fraction);
  for (let i = 0; i < original.length; i++) for (let j = 0; j < original[i].length; j++) {
    if (environment.obstacles[i].kind === 'border') {
      assert.ok(Math.abs(environment.obstacles[i].points[j].x / 1200 - original[i][j].x) < 1e-12);
      assert.ok(Math.abs(environment.obstacles[i].points[j].y / 400 - original[i][j].y) < 1e-12);
    }
  }
  for (let i = 0; i < environment.islands.length; i++) {
    const island = environment.obstacles[i], before = original[i];
    const minX = Math.min(...before.map(point => point.x)), maxX = Math.max(...before.map(point => point.x));
    const minY = Math.min(...before.map(point => point.y)), maxY = Math.max(...before.map(point => point.y));
    const centerX = (minX + maxX) / 2, centerY = (minY + maxY) / 2;
    const factor = island.bounds.width / ((maxX - minX) * 800);
    assert.ok(Math.abs(island.bounds.height - (maxY - minY) * 600 * factor) < 1e-9);
    assert.ok(Math.abs((island.bounds.minX + island.bounds.maxX) / 2400 - centerX) < 1e-12);
    assert.ok(Math.abs((island.bounds.minY + island.bounds.maxY) / 800 - centerY) < 1e-12);
    for (let j = 0; j < before.length; j++) {
      assert.ok(Math.abs(island.points[j].x - centerX * 1200 - (before[j].x - centerX) * 800 * factor) < 1e-9);
      assert.ok(Math.abs(island.points[j].y - centerY * 400 - (before[j].y - centerY) * 600 * factor) < 1e-9);
    }
  }
  environment.resize(1, 1);
  assert.equal(environment.empty, true); assert.equal(environment.walkableFraction, 1);
  const tiny = { x: -5, y: 7, radius: 0.1, angle: 0 };
  environment.constrain(tiny);
  assert.equal(environment.isDiscFree(tiny.x, tiny.y, tiny.radius), true);
  environment.resize(800, 600);
  assert.deepEqual(environment.obstacles.map(obstacle => obstacle.points.map(point => ({ x: point.x / 800, y: point.y / 600 }))), original);
  const empty = generateEnvironment(800, 600, 100, () => { throw Error('100% needs no randomness'); });
  assert.equal(empty.obstacles.length, 0); assert.equal(empty.islands.length, 0); assert.equal(empty.walkableFraction, 1);
  assert.equal(empty.sample(400, 300).distance, Infinity);
  assert.equal(empty.constrain({ x: 400, y: 300, radius: 20, angle: 0 }), false);
});
