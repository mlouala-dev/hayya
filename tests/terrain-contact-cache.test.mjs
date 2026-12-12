import test from 'node:test';
import assert from 'node:assert/strict';
import { generateEnvironment } from '../web/environment.js';

const Environment = generateEnvironment(1000, 700, 100).constructor;
function shore() {
  return new Environment(1000, 700, [{ kind: 'border', points: [
    { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.2 }, { x: 0, y: 0.2 },
  ] }], 80);
}
function exact(environment, x, y) {
  return environment._exactSample(x, y, { distance: Infinity, clearance: Infinity, nx: 0, ny: 0 });
}

test('stable shore contacts reuse one independent record and avoid repeated exact geometry', () => {
  const environment = shore(), cell = { x: 500, y: 147, radius: 7 };
  const contact = environment.getMotionContact(cell, 1);
  assert.equal(contact.exact, true);
  assert.ok(Math.abs(contact.distance - 7) < 1e-9);
  assert.ok(Math.abs(contact.gap) < 1e-9);
  assert.ok(contact.ny > 0.999999);
  const queries = environment.diagnostics.polygonQueries;
  for (let i = 0; i < 100; i++) assert.equal(environment.getMotionContact(cell, 1), contact);
  assert.equal(environment.diagnostics.polygonQueries, queries);
  assert.equal(environment.diagnostics.motionContactAllocations, 1);
  assert.equal(environment.diagnostics.motionContactRefreshes, 1);
  assert.equal(environment.diagnostics.motionContactHits, 100);
  const other = { ...cell, x: 520 };
  assert.notEqual(environment.getMotionContact(other, 1), contact);
});

test('moved contact distances remain conservative and refresh outside the anchor neighborhood', () => {
  const environment = shore(), cell = { x: 500, y: 147, radius: 7 };
  const contact = environment.getMotionContact(cell, 1);
  const queries = environment.diagnostics.polygonQueries;
  cell.x += 0.1; cell.y += 0.1;
  assert.equal(environment.getMotionContact(cell, 1), contact);
  assert.equal(contact.exact, false);
  assert.ok(contact.distance <= exact(environment, cell.x, cell.y).distance + 1e-10);
  assert.equal(environment.diagnostics.polygonQueries, queries + 1, 'only the independent assertion queried exact geometry');
  cell.x += 1;
  environment.getMotionContact(cell, 1);
  assert.equal(contact.exact, true);
  assert.equal(environment.diagnostics.motionContactRefreshes, 2);
});

test('resize, radius edits and environment replacement invalidate contact geometry', () => {
  const environment = shore(), cell = { x: 500, y: 147, radius: 7 };
  const contact = environment.getMotionContact(cell, 1);
  cell.radius = 8;
  assert.equal(environment.getMotionContact(cell, 1), contact);
  assert.equal(environment.diagnostics.motionContactRefreshes, 2);
  environment.resize(1000, 710);
  environment.getMotionContact(cell, 1);
  assert.equal(environment.diagnostics.motionContactRefreshes, 3);
  assert.equal(contact.version, environment.version);
  assert.equal(environment.diagnostics.motionContactAllocations, 1, 'invalidation reuses the per-cell record');
  const replacement = shore();
  assert.notEqual(replacement.getMotionContact(cell, 1), contact);
});

test('open water uses conservative field clearance until a longer horizon needs exact contact geometry', () => {
  const environment = shore(), cell = { x: 500, y: 400, radius: 7 };
  const queries = environment.diagnostics.polygonQueries;
  const contact = environment.getMotionContact(cell, 1);
  assert.equal(contact.active, false);
  assert.equal(contact.exact, false);
  assert.equal(environment.diagnostics.polygonQueries, queries);
  cell.x += 50;
  environment.getMotionContact(cell, 1);
  assert.equal(environment.diagnostics.motionContactRefreshes, 1);
  assert.equal(environment.diagnostics.polygonQueries, queries);
  environment.getMotionContact(cell, 1000);
  assert.equal(contact.active, true);
  assert.equal(contact.exact, true);
  assert.equal(environment.diagnostics.motionContactRefreshes, 2);
});

test('cached normals never authorize a movement through a shoreline or change shared sampling objects', () => {
  const environment = shore(), cell = { x: 500, y: 147, radius: 7, angle: -Math.PI / 2 };
  const shared = environment.sample(cell.x, cell.y);
  const contact = environment.getMotionContact(cell, 10);
  assert.notEqual(contact, shared);
  assert.ok(environment.motionCapacity(cell.x, cell.y, cell.radius, 0, -10) < 1);
  cell.y -= 10;
  environment.constrain(cell, 500, 147);
  assert.equal(environment.isDiscFree(cell.x, cell.y, cell.radius), true);
  assert.equal(environment.sample(cell.x, cell.y), shared);
});

test('empty and invalid contact queries stay bounded without polygon work', () => {
  const environment = generateEnvironment(1000, 700, 100);
  const cell = { x: 500, y: 350, radius: 7 };
  const contact = environment.getMotionContact(cell, 1);
  assert.equal(contact.distance, Infinity);
  assert.equal(contact.active, false);
  assert.equal(environment.getMotionContact(cell, Infinity).active, false);
  for (let i = 0; i < 100; i++) { cell.x += 0.1; environment.getMotionContact(cell, 1); }
  assert.equal(environment.diagnostics.motionContactAllocations, 1);
  assert.equal(environment.diagnostics.polygonQueries, 0);
  cell.x = NaN;
  assert.equal(environment.getMotionContact(cell, 1).distance, -Infinity);
  assert.equal(contact.active, true);
  cell.x = 500;
  assert.equal(environment.getMotionContact(cell, 1).distance, Infinity);
  assert.equal(contact.active, false);
});

test('reused corner guidance remains a conservative bound across small directions and independent shared samples', () => {
  const environment = new Environment(1000, 700, [{ kind: 'border', points: [
    { x: 0.2, y: 0.2 }, { x: 0.8, y: 0.2 }, { x: 0.8, y: 0.6 },
    { x: 0.6, y: 0.6 }, { x: 0.6, y: 0.4 }, { x: 0.2, y: 0.4 },
  ] }], 80);
  const cell = { x: 595, y: 285, radius: 5 };
  const contact = environment.getMotionContact(cell, 3);
  const anchorX = cell.x, anchorY = cell.y;
  for (let i = 0; i < 64; i++) {
    const angle = i * Math.PI * 2 / 64;
    cell.x = anchorX + Math.cos(angle) * 0.1;
    cell.y = anchorY + Math.sin(angle) * 0.1;
    assert.equal(environment.getMotionContact(cell, 3), contact);
    assert.ok(contact.distance <= exact(environment, cell.x, cell.y).distance + 1e-10);
    const state = [contact.distance, contact.nx, contact.ny];
    environment.sample(900, 650);
    assert.deepEqual([contact.distance, contact.nx, contact.ny], state);
    assert.ok(Math.abs(Math.hypot(contact.nx, contact.ny) - 1) < 1e-10);
  }
  assert.equal(environment.diagnostics.motionContactRefreshes, 1);
});
