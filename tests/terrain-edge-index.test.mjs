import test from 'node:test';
import assert from 'node:assert/strict';
import { generateEnvironment } from '../web/environment.js';

const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const random = (seed = 20261025) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);

function outline(count = 128) {
  return Array.from({ length: count }, (_, i) => {
    const angle = i * Math.PI * 2 / count;
    const radius = 0.2 * (1 + 0.24 * Math.cos(angle * 7) + 0.08 * Math.sin(angle * 13));
    return { x: 0.43 + Math.cos(angle) * radius, y: 0.49 + Math.sin(angle) * radius };
  });
}

function rectangle(left, top, right, bottom, subdivisions = 8) {
  const corners = [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
  return corners.flatMap((a, i) => {
    const b = corners[(i + 1) % 4];
    return Array.from({ length: subdivisions }, (_, j) => ({ x: a.x + (b.x - a.x) * j / subdivisions, y: a.y + (b.y - a.y) * j / subdivisions }));
  });
}

const shapes = [outline(), rectangle(0.75, 0.05, 0.751, 0.95)];
function environment(polygons = shapes, width = 1000, height = 600) {
  return new Environment(width, height, polygons.map(points => ({ kind: 'border', points })), 50);
}

// Independent full-scan oracle retained from the pre-index exact geometry.
function linearPolygon(obstacle, x, y, result) {
  const edges = obstacle._edges;
  let inside = false, nearestSquared = Infinity, nearestX = 0, nearestY = 0, nearestNX = 1, nearestNY = 0;
  for (let offset = 0; offset < edges.length; offset += 8) {
    const ax = edges[offset], ay = edges[offset + 1], dx = edges[offset + 2], dy = edges[offset + 3];
    const by = ay + dy;
    if ((ay > y) !== (by > y) && x < ax + (y - ay) * dx / dy) inside = !inside;
    const t = clamp(((x - ax) * dx + (y - ay) * dy) * edges[offset + 4], 0, 1);
    const qx = ax + t * dx, qy = ay + t * dy, ex = x - qx, ey = y - qy, squared = ex * ex + ey * ey;
    if (squared < nearestSquared) {
      nearestSquared = squared; nearestX = ex; nearestY = ey;
      nearestNX = edges[offset + 5]; nearestNY = edges[offset + 6];
    }
  }
  const distance = Math.sqrt(nearestSquared), sign = inside ? -1 : 1;
  result.distance = result.clearance = distance * sign;
  if (distance > 1e-10) { result.nx = sign * nearestX / distance; result.ny = sign * nearestY / distance; }
  else { result.nx = nearestNX; result.ny = nearestNY; }
  return result;
}

function linearSweep(x, y, dx, dy, radius) {
  const hit = this._hit; hit.t = 1; hit.nx = hit.ny = 0;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared < 1e-16) return hit;
  for (const obstacle of this.obstacles) {
    const bounds = obstacle.bounds, edges = obstacle._edges;
    if (Math.max(x, x + dx) < bounds.minX - radius || Math.min(x, x + dx) > bounds.maxX + radius || Math.max(y, y + dy) < bounds.minY - radius || Math.min(y, y + dy) > bounds.maxY + radius) continue;
    for (let offset = 0; offset < edges.length; offset += 8) {
      const ax = edges[offset], ay = edges[offset + 1], ex = edges[offset + 2], ey = edges[offset + 3];
      const nx = edges[offset + 5], ny = edges[offset + 6], normalTravel = dx * nx + dy * ny;
      if (Math.abs(normalTravel) > 1e-12) {
        const startDistance = (x - ax) * nx + (y - ay) * ny;
        for (let side = -1; side <= 1; side += 2) {
          const t = (side * radius - startDistance) / normalTravel;
          if (t < -1e-9 || t >= hit.t) continue;
          const u = ((x + dx * t - ax) * ex + (y + dy * t - ay) * ey) * edges[offset + 4];
          if (u >= -1e-9 && u <= 1 + 1e-9) this._recordHit(t, nx * side, ny * side, dx, dy);
        }
      }
      const ox = x - ax, oy = y - ay, halfB = ox * dx + oy * dy, c = ox * ox + oy * oy - radius * radius;
      const discriminant = halfB * halfB - lengthSquared * c;
      if (discriminant >= 0) {
        const t = (-halfB - Math.sqrt(discriminant)) / lengthSquared;
        if (t >= -1e-9 && t < hit.t) {
          const hx = x + dx * t - ax, hy = y + dy * t - ay, length = Math.hypot(hx, hy);
          if (length > 1e-12) this._recordHit(t, hx / length, hy / length, dx, dy);
        }
      }
    }
  }
  return hit;
}

function reference(polygons = shapes, width = 1000, height = 600) {
  const result = environment(polygons, width, height);
  result._polygonSample = linearPolygon;
  result._sweep = linearSweep;
  result._buildField();
  return result;
}

test('indexed nearest clearance and exact polygon signs match the full scan in detailed concave terrain', () => {
  const actual = environment(), expected = reference(), draw = random();
  for (let i = 0; i < 3000; i++) {
    const x = -100 + draw() * 1200, y = -100 + draw() * 800;
    assert.deepEqual({ ...actual._exactSample(x, y, actual._exact) }, { ...expected._exactSample(x, y, expected._exact) });
  }
});

test('edge and vertex ties preserve the original normal including duplicate and collinear segments', () => {
  const polygon = rectangle(0.2, 0.2, 0.8, 0.8, 16);
  polygon.splice(9, 0, { ...polygon[8] });
  const actual = environment([polygon]), expected = reference([polygon]);
  for (const point of actual.obstacles[0].points) for (const epsilon of [-1e-7, 0, 1e-7]) {
    const x = point.x + epsilon, y = point.y - epsilon;
    assert.deepEqual({ ...actual._exactSample(x, y, actual._exact) }, { ...expected._exactSample(x, y, expected._exact) });
  }
  assert.deepEqual({ ...actual._exactSample(500, 300, actual._exact) }, { ...expected._exactSample(500, 300, expected._exact) });
});

test('indexed sweeps retain exact impact times and normals for thin islands and long or local motions', () => {
  const actual = environment(), expected = reference(), draw = random(1087), radii = [0, 1, 7, 40, 350];
  for (let i = 0; i < 2200; i++) {
    const x = -100 + draw() * 1200, y = -100 + draw() * 800;
    const scale = i % 3 ? 12 : 1600, dx = (draw() - 0.5) * scale, dy = (draw() - 0.5) * scale;
    const radius = radii[i % radii.length];
    assert.deepEqual({ ...actual._sweep(x, y, dx, dy, radius) }, { ...expected._sweep(x, y, dx, dy, radius) });
  }
  assert.ok(actual._sweep(700, 300, 100, 0, 7).t < 1, 'a thin polygon between free endpoints must still stop the swept disc');
});

test('sweep sorting preserves corner ties, tangency and the original shared hit result', () => {
  const polygons = [rectangle(0.4, 0.3, 0.6, 0.7, 16)];
  const actual = environment(polygons), expected = reference(polygons);
  const fixtures = [[300, 80, 200, 200, 7], [300, 173, 400, 0, 7], [400, 180, 0, 0, 0],
    [399.9999999995, 300, 1, 0, 0], [500, 300, 1e-9, 0, 7], [200, 100, 800, 400, 70]];
  const shared = actual._hit;
  for (const args of fixtures) {
    assert.equal(actual._sweep(...args), shared);
    assert.deepEqual({ ...shared }, { ...expected._sweep(...args) });
  }
});

test('indexed constraints retain the exact projection and reflection fallback for diverse bodies', () => {
  const actual = environment(), expected = reference(), draw = random(32), radii = [0, 7, 30, 400, 700];
  for (let i = 0; i < 600; i++) {
    const radius = radii[i % radii.length], x = -40 + draw() * 1080, y = -40 + draw() * 680;
    const cell = { x: x + (draw() - 0.5) * (i % 3 ? 20 : 900), y: y + (draw() - 0.5) * 500, radius, angle: (draw() - 0.5) * Math.PI * 4 };
    const a = { ...cell }, b = { ...cell };
    assert.equal(actual.constrain(a, i % 5 ? x : undefined, i % 5 ? y : undefined), expected.constrain(b, i % 5 ? x : undefined, i % 5 ? y : undefined));
    assert.deepEqual(a, b);
  }
});

test('resize replaces static indexes and hot geometry queries reuse bounded scratch buffers', () => {
  const actual = environment(), first = actual.obstacles[0]._edgeIndex, version = actual.version;
  const buffers = [first.stack, first.candidates, first.ids];
  for (let i = 0; i < 400; i++) { actual._exactSample(180 + i, 180, actual._exact); actual._sweep(170, 180, i % 12, 1, 7); }
  assert.deepEqual([first.stack, first.candidates, first.ids], buffers);
  const edgeCount = actual.obstacles.reduce((sum, obstacle) => sum + obstacle._edges.length / 8, 0);
  assert.ok(actual.diagnostics.indexBytes <= edgeCount * 128);
  actual.resize(600, 1000);
  assert.ok(actual.version > version); assert.notEqual(actual.obstacles[0]._edgeIndex, first);
  actual.resize(80, 60); assert.equal(actual.empty, true); assert.equal(actual.diagnostics.indexNodes, 0); assert.equal(actual.diagnostics.indexBytes, 0);
  actual.resize(1000, 600); assert.ok(actual.obstacles[0]._edgeIndex); assert.ok(actual.diagnostics.indexNodes > 0);
});

test('motion capacity certifies clear starts, zero motion and the whole prefix before a thin obstacle', () => {
  const actual = environment([rectangle(0.499, 0.1, 0.501, 0.9, 16)]);
  assert.equal(actual.motionCapacity(200, 300, 7, 0, 0), 1);
  assert.ok(Number.isNaN(actual.motionCapacity(500, 300, 7, 1, 0)), 'blocked starts must retain projection');
  assert.ok(Number.isNaN(actual.motionCapacity(200, 300, 700, 1, 0)));
  assert.ok(Number.isNaN(actual.motionCapacity(NaN, 300, 7, 1, 0)));
  const fraction = actual.motionCapacity(200, 300, 7, 600, 0);
  assert.ok(fraction > 0 && fraction < 1);
  for (let i = 0; i <= 100; i++) assert.ok(actual.isDiscFree(200 + 600 * fraction * i / 100, 300, 7));
  assert.ok(actual._hit.nx < 0, 'the collision normal points back into free water');
});

test('local indexed queries perform substantially fewer exact edge tests without pixel approximations', () => {
  const actual = environment([outline(512)]), polygon = actual.obstacles[0];
  const before = { ...actual.diagnostics };
  for (let i = 0; i < 500; i++) {
    const edge = i % polygon.points.length, point = polygon.points[edge];
    actual._polygonSample(polygon, point.x + 1, point.y + 1, actual._polygon);
    actual._sweep(point.x - 2, point.y - 2, 4, 4, 1);
  }
  const nearest = actual.diagnostics.polygonEdgeTests - before.polygonEdgeTests;
  const sweeps = actual.diagnostics.sweepEdgeTests - before.sweepEdgeTests;
  assert.ok(nearest < 500 * 512 * 0.35, `nearest queries visited ${nearest} edges`);
  assert.ok(sweeps < 500 * 512 * 0.15, `sweeps visited ${sweeps} edges`);
  assert.equal(actual.diagnostics.polygonQueries - before.polygonQueries, 500);
});
