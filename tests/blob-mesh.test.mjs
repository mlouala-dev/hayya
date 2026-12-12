import test from "node:test";
import assert from "node:assert/strict";
import { BlobMesh } from "../web/renderer.js";

const colors = Array.from({ length: 10 }, (_, i) =>
  `#${(0x503060 + i * 0x080501).toString(16).padStart(6, "0")}`,
);
const cell = (id, x, y = 100, level = 2, radius = 10) => ({
  id, x, y, level, radius, alive: true,
});
const pairs = (mesh) => Array.from({ length: mesh.pairCount }, (_, i) =>
  [mesh.pairA[i], mesh.pairB[i]].sort((a, b) => a - b).join(":"),
);

function drawingContext() {
  const commands = [];
  let fills = 0;
  const record = (name) => (...coordinates) => {
    assert.ok(coordinates.every(Number.isFinite), `${name} coordinates must be finite`);
    commands.push({ name, coordinates });
  };
  const ctx = {
    beginPath: record("beginPath"),
    moveTo: record("moveTo"),
    lineTo: record("lineTo"),
    bezierCurveTo: record("bezierCurveTo"),
    closePath: record("closePath"),
    fill() { fills++; },
    getImageData() { assert.fail("blob drawing must not read canvas pixels"); },
    putImageData() { assert.fail("blob drawing must not upload pixel fields"); },
    drawImage() { assert.fail("analytic blob drawing needs no extra bitmap surface"); },
  };
  Object.defineProperty(ctx, "shadowBlur", {
    set() { assert.fail("blob drawing must not introduce live blur"); },
  });
  Object.defineProperty(ctx, "filter", {
    set(value) { assert.equal(value, "none", "blob drawing must not introduce canvas filters"); },
  });
  return { ctx, commands, get fills() { return fills; } };
}

test("blob links join only close living cells of the same level", () => {
  const cells = [
    cell(1, 100), cell(2, 125), cell(3, 150),
    cell(4, 125, 125, 3), { ...cell(5, 100, 120), alive: false },
    cell(6, 400),
  ];
  const mesh = new BlobMesh().build(cells, 1000, 700);
  assert.deepEqual(pairs(mesh).sort(), ["0:1", "1:2"]);
  assert.equal(new Set(pairs(mesh)).size, mesh.pairCount, "each unordered link occurs once");
});

test("blob reach has a strict smooth-disconnect boundary at 1.8 times the radii sum", () => {
  const mesh = new BlobMesh();
  for (const [distance, expected] of [[20, 1], [35.999, 1], [36, 0], [36.001, 0]]) {
    mesh.build([cell(1, 100), cell(2, 100 + distance)], 1000, 700);
    assert.equal(mesh.pairCount, expected, `distance ${distance}`);
  }
});

test("coincident, contained and malformed cell geometry cannot produce invalid meshes", () => {
  const mesh = new BlobMesh();
  const fixtures = [
    [cell(1, 100), cell(2, 100)],
    [cell(1, 100, 100, 2, 20), cell(2, 101, 100, 2, 5)],
    [cell(1, 100), { ...cell(2, 120), x: NaN }],
    [cell(1, 100), { ...cell(2, 120), y: Infinity }],
    [cell(1, 100), cell(2, 120, 100, 2, 0)],
    [cell(1, 100), cell(2, 120, 100, 2, -2)],
    [cell(1, 100, 100, 0), cell(2, 120, 100, 0)],
    [cell(1, 100, 100, 11), cell(2, 120, 100, 11)],
    [cell(1, 100, 100, 2.5), cell(2, 120, 100, 2.5)],
  ];
  for (const cells of fixtures) {
    mesh.build(cells, 1000, 700);
    assert.equal(mesh.pairCount, 0);
    const drawing = drawingContext();
    assert.equal(mesh.draw(drawing.ctx, colors, 0.9), 0);
    assert.equal(drawing.fills, 0);
  }
});

test("Bézier membranes stay finite for touching heads, rotated pairs and thin separating necks", () => {
  const mesh = new BlobMesh();
  for (const [dx, dy, radiusA, radiusB] of [
    [20, 0, 10, 10], [0, -20, 10, 10], [-20, 0, 10, 10],
    [15, 15, 10, 10], [35.999999, 0, 10, 10], [25, 0, 20, 5],
  ]) {
    mesh.build([
      cell(1, 300, 300, 4, radiusA),
      cell(2, 300 + dx, 300 + dy, 4, radiusB),
    ], 1000, 700);
    assert.equal(mesh.pairCount, 1);
    const drawing = drawingContext();
    assert.ok(mesh.draw(drawing.ctx, colors, 0.9) > 0);
    assert.ok(drawing.commands.filter(command => command.name === "bezierCurveTo").length >= 2);
  }
});

test("300-cell groups keep unique links and a maximum degree of six", () => {
  const cells = Array.from({ length: 300 }, (_, i) =>
    cell(i + 1, 100 + (i % 30) * 20, 100 + Math.floor(i / 30) * 20),
  );
  const mesh = new BlobMesh().build(cells, 1000, 700);
  assert.ok(mesh.pairCount > 100, "exercise an actively connected dense group");
  assert.ok(mesh.pairCount <= cells.length * 3, "six endpoints per cell bound total work");
  const degree = new Uint8Array(cells.length);
  for (let i = 0; i < mesh.pairCount; i++) {
    degree[mesh.pairA[i]]++;
    degree[mesh.pairB[i]]++;
  }
  assert.ok(degree.every(value => value <= 6));
  assert.equal(new Set(pairs(mesh)).size, mesh.pairCount);
});

test("stable populations reuse pair buffers instead of allocating geometry every frame", () => {
  const cells = Array.from({ length: 300 }, (_, i) =>
    cell(i + 1, 100 + (i % 30) * 20, 100 + Math.floor(i / 30) * 20),
  );
  const mesh = new BlobMesh().build(cells, 1000, 700);
  const allocations = mesh.allocationCount;
  const buffers = [mesh.pairA, mesh.pairB, mesh.pairNext, mesh.levelHeads];
  const initialPairs = pairs(mesh);
  for (let frame = 0; frame < 120; frame++) mesh.build(cells, 1000, 700);
  assert.equal(mesh.allocationCount, allocations);
  assert.deepEqual([mesh.pairA, mesh.pairB, mesh.pairNext, mesh.levelHeads], buffers);
  for (const [index, buffer] of [mesh.pairA, mesh.pairB, mesh.pairNext, mesh.levelHeads].entries())
    assert.equal(buffer, buffers[index]);
  assert.deepEqual(pairs(mesh), initialPairs);
});

test("mesh calculation and drawing do not modify simulation cells or histories", () => {
  const cells = Object.freeze([
    Object.freeze({ ...cell(1, 100), tail: Object.freeze([{ x: 90, y: 100 }]), cooldown: 3, experience: 7 }),
    Object.freeze({ ...cell(2, 125), tail: Object.freeze([{ x: 135, y: 100 }]), cooldown: 0, experience: 12 }),
  ]);
  const before = JSON.stringify(cells);
  const mesh = new BlobMesh().build(cells, 1000, 700);
  mesh.draw(drawingContext().ctx, colors, 0.9);
  assert.equal(mesh.pairCount, 1);
  assert.equal(JSON.stringify(cells), before);
});

test("blob paths batch to at most two fills per connected level", () => {
  const cells = [
    cell(1, 100, 100, 1), cell(2, 120, 100, 1), cell(3, 140, 100, 1),
    cell(4, 400, 100, 4), cell(5, 420, 100, 4),
    cell(6, 700, 100, 10), cell(7, 720, 100, 10),
  ];
  const mesh = new BlobMesh().build(cells, 1000, 700);
  const drawing = drawingContext();
  const count = mesh.draw(drawing.ctx, colors, 0.9);
  assert.ok(count > 0 && count <= 6);
  assert.equal(count, drawing.fills, "reported draws include all membrane fills");
  assert.ok(mesh.pairCount >= 4, "batch more links than levels");
});

test("terrain can reject a bridge whose middle would cross land", () => {
  const cells = [cell(1, 100), cell(2, 125)];
  let queries = 0;
  const environment = {
    polygons: [{}],
    isDiscFree(x, y, radius) {
      queries++;
      assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(radius));
      return false;
    },
  };
  const mesh = new BlobMesh().build(cells, 1000, 700, environment);
  assert.equal(mesh.pairCount, 0);
  assert.ok(queries > 0);
  environment.isDiscFree = () => true;
  mesh.build(cells, 1000, 700, environment);
  assert.equal(mesh.pairCount, 1);
});
