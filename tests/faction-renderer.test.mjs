import test from "node:test";
import assert from "node:assert/strict";
import { BlobMesh, CanvasRenderer } from "../web/renderer.js";
import { DEFAULT_SETTINGS } from "../web/settings.js";
import { DEFAULT_FACTION_COLORS, cellColor } from "../web/factions.js";

function fakeCanvas() {
  const calls = { fills: [], labels: [], images: [], beziers: 0, blur: 0, filters: 0 };
  const context = new Proxy({}, {
    get(target, key) {
      if (key === "fill") return () => calls.fills.push(target.fillStyle);
      if (key === "fillText") return text => calls.labels.push({ text, color: target.fillStyle });
      if (key === "drawImage") return (...args) => calls.images.push(args);
      if (key === "bezierCurveTo") return () => calls.beziers++;
      if (key === "createRadialGradient") return () => ({ addColorStop() {} });
      return target[key] ?? (() => {});
    },
    set(target, key, value) {
      if (key === "shadowBlur") calls.blur++;
      if (key === "filter" && value !== "none") calls.filters++;
      target[key] = value;
      return true;
    },
  });
  const canvas = { width: 300, height: 150, calls, getContext: () => context };
  canvas.ownerDocument = { createElement: () => fakeCanvas() };
  return canvas;
}

const appearance = (overrides = {}) => ({
  ...DEFAULT_SETTINGS, levelColors: [...DEFAULT_SETTINGS.levelColors],
  factionMode: true, factionColors: [...DEFAULT_FACTION_COLORS],
  gridOpacity: 0, vignette: 0, glowRadius: 0, glowIntensity: 1,
  walkableInnerShadow: 0, terrainInnerShadow: 0, sceneGradient: 0, ...overrides,
});
const profile = { name: "high", tailPoints: 24, opacityBands: 8, mindmapHz: 15 };
const cell = (id, x, y, factionId = 0, level = 2, radius = 7) => ({
  id, x, y, factionId, level, radius, angle: 0, name: `Cell ${id}`,
  alive: true, memory: [], tail: [],
});

test("faction blobs join allies of equal level and never bridge enemy factions", () => {
  const a = cell(1, 100, 100, 0), b = cell(2, 118, 100, 1);
  const mesh = new BlobMesh();
  assert.equal(mesh.build([a, b], 800, 600, null, true).pairCount, 0);
  assert.equal(mesh.build([a, b], 800, 600, null, false).pairCount, 1, "ordinary mode keeps the original level grouping");
  b.factionId = 0;
  assert.equal(mesh.build([a, b], 800, 600, null, true).pairCount, 1);
  b.level = 3;
  assert.equal(mesh.build([a, b], 800, 600, null, true).pairCount, 0);
  b.level = 2; b.factionId = null;
  assert.equal(mesh.build([a, b], 800, 600, null, true).pairCount, 0);
});

test("faction hue and level brightness reach heads, tail tiles, corpses and birth echoes", () => {
  const canvas = fakeCanvas(), renderer = new CanvasRenderer(canvas), settings = appearance({ showNames: true });
  renderer.resize({ width: 1000, height: 700, dpr: 1 });
  const cells = [cell(1, 200, 200, 0, 2), cell(2, 500, 400, 1, 7)];
  for (const value of cells) value.tail = Array.from({ length: 28 }, (_, i) => ({ x: value.x - i * 3, y: value.y }));
  const corpse = { id: 3, x: 700, y: 200, radius: 8, level: 4, factionId: 1, diedAt: 0 };
  const event = { id: 1, x: 300, y: 500, radius: 7, level: 2, childLevel: 3, factionId: 0, bornAt: 0 };
  const simulation = { cells, corpses: [corpse], birthEchoes: [event], time: 1 };
  const before = JSON.stringify(simulation);
  const frame = renderer.render({ simulation, settings, profile, nowMs: 0 });
  for (const value of cells) {
    assert.equal(renderer.cellSprites.get(value).color, cellColor(value, settings));
    assert.equal(renderer.tailCache.get(value).color, cellColor(value, settings));
  }
  assert.ok(canvas.calls.fills.includes(cellColor(corpse, settings)), "corpse uses its recorded faction and level");
  const echo = renderer.birthSprites.get(event);
  assert.equal(echo.color, cellColor(event, settings));
  assert.equal(echo.childColor, cellColor(event, settings, 3));
  assert.notEqual(echo.color, echo.childColor, "an upgraded child is visibly brighter within its faction");
  assert.equal(frame.birthEchoes, 1);
  assert.equal(canvas.calls.labels.length, 2);
  assert.notEqual(canvas.calls.labels[0].color, canvas.calls.labels[1].color);
  assert.equal(JSON.stringify(simulation), before);
  assert.equal(canvas.calls.blur, 0); assert.equal(canvas.calls.filters, 0);
  renderer.dispose();
});

test("same-level factions keep separate warm bridge tiles without palette thrashing", () => {
  const canvas = fakeCanvas(), renderer = new CanvasRenderer(canvas), settings = appearance();
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const cells = [cell(1, 200, 200, 0), cell(2, 218, 200, 0), cell(3, 500, 400, 1), cell(4, 518, 400, 1)];
  const simulation = { cells, corpses: [], time: 1 };
  const first = { ...renderer.render({ simulation, settings, profile, nowMs: 0 }) };
  assert.equal(first.blobPairs, 2); assert.equal(first.blobDrawCalls, 2);
  assert.equal(first.blobCacheEntries, 2);
  const tiles = [...renderer.blobSprites];
  assert.notEqual(renderer.blobSpriteSets[11].color, renderer.blobSpriteSets[21].color);
  for (let frame = 1; frame <= 12; frame++) {
    const angle = frame * Math.PI / 12;
    for (let i = 0; i < cells.length; i += 2) {
      cells[i + 1].x = cells[i].x + Math.cos(angle) * 18;
      cells[i + 1].y = cells[i].y + Math.sin(angle) * 18;
    }
    const result = renderer.render({ simulation, settings, profile, nowMs: frame * 16 });
    assert.equal(result.cacheBuilds, 0);
    assert.equal(result.blobCacheEntries, 2);
    assert.deepEqual([...renderer.blobSprites], tiles);
  }
  assert.equal(canvas.calls.beziers, 0, "the main canvas composites cached membranes only");
  renderer.dispose();
});

test("eight factions across ten levels share bounded caches and reuse warm variants", () => {
  const canvas = fakeCanvas(), renderer = new CanvasRenderer(canvas), settings = appearance();
  renderer.resize({ width: 3000, height: 2200, dpr: 2 });
  const cells = [];
  for (let factionId = 0; factionId < 8; factionId++) for (let level = 1; level <= 10; level++) {
    const radius = 7 * 1.18 ** (level - 1), x = 100 + (level - 1) * 250, y = 100 + factionId * 250;
    cells.push(cell(cells.length + 1, x, y, factionId, level, radius));
    cells.push(cell(cells.length + 1, x + radius * 2.2, y, factionId, level, radius));
  }
  const simulation = { cells, corpses: [], time: 1 };
  const first = { ...renderer.render({ simulation, settings, profile, nowMs: 0 }) };
  assert.equal(first.blobPairs, 80); assert.equal(first.blobCacheEntries, 80);
  assert.equal(renderer.blobSpriteSets.length, 90);
  assert.ok(first.blobCacheEntries <= 192);
  assert.ok(first.blobCacheBytes <= 8 * 1024 * 1024);
  assert.ok(renderer.spritePixels <= renderer.maximumSpritePixels);
  for (let frame = 1; frame <= 3; frame++) {
    const result = renderer.render({ simulation, settings, profile, nowMs: frame * 16 });
    assert.equal(result.cacheBuilds, 0);
    assert.equal(result.blobCacheEntries, 80);
    assert.equal(result.blobTransforms, 1);
  }
  renderer.dispose();
});

test("faction palette edits release stale bridge sprites and normal mode restores level colors", () => {
  const canvas = fakeCanvas(), renderer = new CanvasRenderer(canvas);
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const cells = [cell(1, 200, 200, 0), cell(2, 218, 200, 0)];
  const simulation = { cells, corpses: [], time: 1 }, before = JSON.stringify(simulation);
  let settings = appearance();
  renderer.render({ simulation, settings, profile, nowMs: 0 });
  const original = [...renderer.blobSprites][0];
  settings = { ...settings, factionColors: [...settings.factionColors] };
  settings.factionColors[0] = "#63eb8c";
  renderer.render({ simulation, settings, profile, nowMs: 16 });
  assert.equal(original.canvas.width, 0);
  assert.equal(renderer.cellSprites.get(cells[0]).color, cellColor(cells[0], settings));
  const recolored = [...renderer.blobSprites][0];
  settings = { ...settings, factionMode: false };
  cells[1].factionId = 1;
  const normal = renderer.render({ simulation, settings, profile, nowMs: 32 });
  assert.equal(recolored.canvas.width, 0);
  assert.equal(normal.blobPairs, 1, "ordinary grouping ignores faction identity");
  assert.equal(renderer.cellSprites.get(cells[0]).color, settings.levelColors[1]);
  cells[1].factionId = 0;
  assert.equal(JSON.stringify(simulation), before);
  renderer.dispose();
});

test("mindmaps keep semantic threat and prey colors while allies use a neutral marker", () => {
  const canvas = fakeCanvas(), renderer = new CanvasRenderer(canvas), settings = appearance();
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const observer = cell(1, 200, 200, 0);
  observer.vision = 300;
  observer.memory = ["ally", "enemy", "prey"].map((kind, index) => ({
    kind, x: 300 + index * 30, y: 200, level: 2, strength: 1, factionId: index % 2,
  }));
  const frame = renderer.render({ simulation: { cells: [observer], corpses: [], time: 1 }, settings, profile, mindmap: true, nowMs: 0 });
  assert.equal(frame.memoryMarks, 3);
  const keys = [...renderer.sprites.keys()];
  for (const color of ["#ac75c7", "#ff475b", "#428bff"])
    assert.ok(keys.some(key => key.startsWith("memory:") && key.includes(color)), `${color} semantic marker remains available`);
  renderer.dispose();
});
