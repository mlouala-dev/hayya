import test from "node:test";
import assert from "node:assert/strict";
import { CanvasRenderer, TailGeometry } from "../web/renderer.js";
import { HistoryBuffer } from "../web/history.js";

const line = (count) =>
  Array.from({ length: count }, (_, i) => ({ x: -i, y: 0 }));

test("tail geometry is bounded by visual detail while preserving physical history", () => {
  const tail = line(180),
    cell = { x: 0, y: 0, radius: 7, tail };
  const before = JSON.stringify(tail),
    geometry = new TailGeometry();
  geometry.sample(cell, 10);
  assert.equal(geometry.count, 10);
  assert.equal(JSON.stringify(tail), before);
  assert.ok(Math.abs(geometry.x[0] + cell.radius * 0.98) < 1e-6);
  assert.equal(geometry.x[geometry.count - 1], -179);
  assert.equal(geometry.age[geometry.count - 1], 1);
  for (let i = 1; i < geometry.count; i++)
    assert.ok(geometry.age[i] > geometry.age[i - 1]);
  geometry.sample(cell, 24);
  assert.equal(geometry.count, 24);
});

test("history entirely covered by a head produces no tail geometry", () => {
  const geometry = new TailGeometry().sample(
    { x: 0, y: 0, radius: 30, tail: line(20) },
    24,
  );
  assert.equal(geometry.count, 0);
});

test("geometry reads circular history through at() without requiring indexed properties", () => {
  const values = line(50);
  const history = {
    length: values.length,
    at(index) {
      return values[index < 0 ? values.length + index : index];
    },
  };
  const geometry = new TailGeometry().sample(
    { x: 0, y: 0, radius: 3, tail: history },
    16,
  );
  assert.equal(geometry.count, 16);
  assert.equal(geometry.x[15], -49);
  for (let i = 0; i < geometry.count; i++)
    assert.ok(
      Number.isFinite(geometry.normalX[i]) &&
        Number.isFinite(geometry.normalY[i]),
    );
});

test("body-relative histories clip old geometry after a size shrink without changing the source", () => {
  const tail = line(180),
    cell = { x: 0, y: 0, radius: 14, tail },
    geometry = new TailGeometry(),
    before = JSON.stringify(tail);
  tail.distanceLimit = 80;
  geometry.sample(cell, 24);
  assert.equal(geometry.x[geometry.count - 1], -80);
  cell.radius = 7;
  tail.distanceLimit = 30.25;
  geometry.sample(cell, 24);
  assert.ok(Math.abs(geometry.x[0] + 7 * 0.98) < 1e-8);
  assert.equal(geometry.x[geometry.count - 1], -30.25);
  assert.equal(geometry.age[geometry.count - 1], 1);
  assert.equal(JSON.stringify(tail), before);
  assert.equal(tail.length, 180);
  assert.equal(tail.distanceLimit, 30.25);
});

test("body-relative clipping follows path arc and fades spatially through the clipped tip", () => {
  const tail = [
    { x: 0, y: 0 },
    { x: -2, y: 0 },
    { x: -2, y: 2 },
    { x: -10, y: 2 },
    { x: -10, y: 10 },
  ];
  tail.distanceLimit = 10;
  const geometry = new TailGeometry().sample(
    { x: 0, y: 0, radius: 1, tail },
    24,
  );
  const last = geometry.count - 1;
  assert.equal(geometry.x[last], -8);
  assert.equal(geometry.y[last], 2);
  assert.equal(geometry.age[last], 1);
  for (let i = 0; i < geometry.count; i++)
    assert.ok(
      Math.abs(geometry.age[i] - (0.98 + (10 - 0.98) * i / last) / 10) <
        1e-8,
      "fade age uses distance rather than history index",
    );
});

test("distance spent inside the head consumes the same physical tail budget", () => {
  const tail = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
    { x: 0, y: 0 },
    { x: -10, y: 0 },
  ];
  const cell = { x: 0, y: 0, radius: 3, tail },
    geometry = new TailGeometry();
  tail.distanceLimit = 6;
  assert.equal(geometry.sample(cell, 24).count, 0);
  tail.distanceLimit = 8;
  geometry.sample(cell, 24);
  assert.equal(geometry.x[geometry.count - 1], -4);
  assert.ok(Math.abs(geometry.age[0] - (4 + 3 * 0.98) / 8) < 1e-8);
  assert.equal(geometry.age[geometry.count - 1], 1);
});

test("zero or head-covered distance limits produce no tail and young histories still fade out", () => {
  const tail = line(20),
    cell = { x: 0, y: 0, radius: 3, tail },
    geometry = new TailGeometry();
  for (const limit of [0, -10, 2]) {
    tail.distanceLimit = limit;
    assert.equal(geometry.sample(cell, 24).count, 0);
  }
  tail.distanceLimit = 100;
  geometry.sample(cell, 24);
  assert.equal(geometry.x[geometry.count - 1], -19);
  assert.equal(geometry.age[geometry.count - 1], 1);
  assert.ok(Math.abs(geometry.age[0] - 3 * 0.98 / 19) < 1e-8);
});

test("limited circular histories retain bounded visual detail at every quality", () => {
  const values = line(360),
    before = JSON.stringify(values),
    history = {
      length: values.length,
      distanceLimit: 123.5,
      at(index) {
        return values[index];
      },
    },
    geometry = new TailGeometry();
  const buffers = [geometry.sourceX, geometry.sourceY, geometry.sourceAge];
  for (const points of [24, 16, 10]) {
    geometry.sample({ x: 0, y: 0, radius: 7, tail: history }, points);
    assert.equal(geometry.count, points);
    assert.equal(geometry.x[points - 1], -123.5);
    assert.equal(geometry.age[points - 1], 1);
    assert.equal(JSON.stringify(values), before);
  }
  for (const [index, buffer] of [
    geometry.sourceX,
    geometry.sourceY,
    geometry.sourceAge,
  ].entries())
    assert.equal(
      buffer,
      buffers[index],
      "bounded histories reuse source storage across detail changes",
    );
});

function fakeCanvas() {
  const calls = {
    widths: 0,
    heights: 0,
    blur: 0,
    image: 0,
    images: [],
    imageAlphas: [],
    transforms: [],
    radialGradients: 0,
    fills: 0,
    strokes: 0,
    clips: 0,
    filters: 0,
    arcs: 0,
    beziers: 0,
  };
  const context = new Proxy(
    {},
    {
      get(target, key) {
        if (key === "createRadialGradient")
          return () => {
            calls.radialGradients++;
            return { addColorStop() {} };
          };
        if (key === "fill") return () => calls.fills++;
        if (key === "stroke") return () => calls.strokes++;
        if (key === "clip") return () => calls.clips++;
        if (key === "arc") return () => calls.arcs++;
        if (key === "bezierCurveTo") return () => calls.beziers++;
        if (key === "drawImage")
          return (...args) => {
            calls.image++;
            calls.images.push(args);
            calls.imageAlphas.push(target.globalAlpha ?? 1);
          };
        if (key === "setTransform")
          return (...args) => calls.transforms.push(args);
        return target[key] || (() => {});
      },
      set(target, key, value) {
        if (key === "shadowBlur") calls.blur++;
        if (key === "filter" && value !== "none") calls.filters++;
        target[key] = value;
        return true;
      },
    },
  );
  let width = 300,
    height = 150;
  const canvas = {
    get width() {
      return width;
    },
    set width(value) {
      width = value;
      calls.widths++;
    },
    get height() {
      return height;
    },
    set height(value) {
      height = value;
      calls.heights++;
    },
    getContext() {
      return context;
    },
    calls,
  };
  canvas.ownerDocument = {
    createElement() {
      return fakeCanvas();
    },
  };
  return canvas;
}
const settings = {
  backgroundColor: "#150c19",
  gridOpacity: 0.055,
  vignette: 0.4,
  levelColors: Array(10).fill("#ac53cc"),
  glow: 12,
  tailWidth: 1,
  tailOpacity: 0.65,
  cellOpacity: 0.9,
  showNames: false,
  visionDistance: 300,
  memoryDuration: 12,
  corpseDuration: 8,
};
const profile = { tailPoints: 24, opacityBands: 8, mindmapHz: 10 };

test("changing a physical tail limit invalidates its cached texture immediately", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const tail = line(180).map((point) => ({ x: point.x + 400, y: 300 }));
  tail.distanceLimit = 90;
  const cell = {
    id: 1,
    x: 400,
    y: 300,
    radius: 7,
    angle: 0,
    level: 1,
    tail,
    memory: [],
  };
  const simulation = { cells: [cell], corpses: [], time: 1 };
  renderer.render({ simulation, settings, profile, nowMs: 0 });
  tail.distanceLimit = 40;
  assert.equal(
    renderer.render({ simulation, settings, profile, nowMs: 1 })
      .tailCacheRebuilds,
    1,
    "a smaller length budget takes effect before the next cache deadline",
  );
  assert.equal(renderer.geometry.x[renderer.geometry.count - 1], 360);
  tail.distanceLimit = 0;
  renderer.render({ simulation, settings, profile, nowMs: 2 });
  assert.equal(renderer.metrics.tailPoints, 0);
  assert.equal(renderer.tailCache.get(cell).pointCount, 0);
  renderer.dispose();
});

test("unchanged dimensions and appearance reuse backing surfaces and sprites", () => {
  const canvas = fakeCanvas(),
    renderer = new CanvasRenderer(canvas);
  assert.equal(renderer.resize({ width: 800, height: 600, dpr: 1 }), true);
  const assignments = canvas.calls.widths + canvas.calls.heights;
  assert.equal(renderer.resize({ width: 800, height: 600, dpr: 1 }), false);
  assert.equal(canvas.calls.widths + canvas.calls.heights, assignments);
  const cell = {
    id: 1,
    x: 100,
    y: 100,
    radius: 7,
    angle: 0,
    level: 1,
    tail: line(40).map((p) => ({ x: p.x + 100, y: 100 })),
    memory: [],
  };
  const simulation = { cells: [cell], corpses: [], time: 1 };
  assert.ok(
    renderer.render({ simulation, settings, profile, nowMs: 0 }).cacheBuilds >
      0,
  );
  assert.equal(
    renderer.render({ simulation, settings, profile, nowMs: 16 }).cacheBuilds,
    0,
  );
  assert.equal(canvas.calls.blur, 0, "no runtime shadowBlur operations");
  renderer.dispose();
});

test("glow intensity preserves geometry and draw counts while unrelated visual caches remain warm", () => {
  const canvas = fakeCanvas(), renderer = new CanvasRenderer(canvas);
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const cell = { id: 1, x: 400, y: 300, radius: 7, angle: 0, level: 1,
    tail: line(180).map(point => ({ x: 400 + point.x, y: 300 })),
    memory: [{ x: 100, y: 100, level: 2, kind: "enemy", strength: 1 }] };
  const simulation = { cells: [cell], corpses: [], time: 1 }, source = JSON.stringify(simulation);
  let appearance = { ...settings, glowRadius: 12, glowIntensity: 1 };
  const first = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 0, mindmap: true }) };
  const entry = renderer.tailCache.get(cell), tile = entry.canvas;
  const bounds = [entry.offsetX, entry.offsetY, entry.cssWidth, entry.cssHeight];
  const headExtent = renderer.cellSprites.get(cell).sprite.extent;
  const memoryLayer = renderer.memoryLayer, background = renderer.background;
  const memorySprite = [...renderer.sprites].find(([key]) => key.startsWith("memory:"))[1];
  for (const [i, intensity] of [0.25, 0, 1].entries()) {
    appearance = { ...appearance, glowIntensity: intensity };
    const frame = renderer.render({ simulation, settings: appearance, profile, nowMs: i + 1, mindmap: true });
    assert.equal(frame.mainDrawCalls, first.mainDrawCalls);
    assert.equal(frame.tailCacheRebuilds, 1);
    assert.equal(frame.environmentBuilds, 0); assert.equal(frame.overlayRefreshes, 0);
    assert.equal(renderer.tailCache.get(cell).canvas, tile);
    assert.deepEqual([entry.offsetX, entry.offsetY, entry.cssWidth, entry.cssHeight], bounds);
    assert.equal(renderer.cellSprites.get(cell).sprite.extent, headExtent);
    assert.equal(renderer.memoryLayer, memoryLayer); assert.equal(renderer.background, background);
    assert.ok([...renderer.sprites.values()].includes(memorySprite));
    assert.equal(JSON.stringify(simulation), source);
    assert.ok(renderer.spritePixels <= renderer.maximumSpritePixels);
    assert.ok(frame.tailCacheBytes <= renderer.maximumTailPixels * 4);
  }
  appearance = { ...appearance, glowRadius: 30 };
  renderer.render({ simulation, settings: appearance, profile, nowMs: 4, mindmap: true });
  assert.ok(renderer.cellSprites.get(cell).sprite.extent > headExtent);
  assert.equal(JSON.stringify(simulation), source);
  assert.equal(canvas.calls.blur, 0); assert.equal(canvas.calls.filters, 0);
  renderer.dispose();
});

test("memory marks refresh at bounded real-time cadence while vision can follow every frame", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const cell = {
    id: 1,
    x: 100,
    y: 100,
    radius: 7,
    angle: 0,
    level: 1,
    tail: [],
    memory: [{ x: 200, y: 200, level: 2, kind: "enemy", strength: 1 }],
  };
  const simulation = { cells: [cell], corpses: [], time: 1 };
  assert.equal(
    renderer.render({ simulation, settings, profile, mindmap: true, nowMs: 0 })
      .overlayRefreshes,
    1,
  );
  cell.x += 1;
  simulation.time += 0.016;
  assert.equal(
    renderer.render({ simulation, settings, profile, mindmap: true, nowMs: 16 })
      .overlayRefreshes,
    0,
  );
  assert.equal(
    renderer.render({
      simulation,
      settings,
      profile,
      mindmap: true,
      nowMs: 101,
    }).overlayRefreshes,
    1,
  );
  renderer.invalidateMemory();
  assert.equal(
    renderer.render({
      simulation,
      settings,
      profile,
      mindmap: true,
      nowMs: 110,
    }).overlayRefreshes,
    1,
  );
  renderer.dispose();
});

test("visual profile changes do not mutate cell history, memory, or physics", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const cell = {
    id: 1,
    x: 100,
    y: 100,
    radius: 7,
    angle: 0.3,
    level: 1,
    tail: line(180).map((p) => ({ x: p.x + 100, y: 100 })),
    memory: [{ x: 200, y: 200, level: 2, kind: "enemy", strength: 1 }],
  };
  const simulation = { cells: [cell], corpses: [], time: 1 };
  const before = JSON.stringify(simulation);
  renderer.render({ simulation, settings, profile, mindmap: true, nowMs: 0 });
  const highPoints = renderer.metrics.tailPoints;
  renderer.render({
    simulation,
    settings,
    profile: { tailPoints: 10, opacityBands: 4, mindmapHz: 5 },
    mindmap: true,
    nowMs: 100,
  });
  assert.ok(renderer.metrics.tailPoints < highPoints);
  assert.equal(JSON.stringify(simulation), before);
  renderer.dispose();
});

test("new observer objects and changed memory fading settings invalidate cached marks immediately", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const cell = {
    id: 1,
    x: 100,
    y: 100,
    radius: 7,
    angle: 0,
    level: 1,
    tail: [],
    memory: [],
  };
  const simulation = { cells: [cell], corpses: [], time: 0 };
  renderer.render({ simulation, settings, profile, mindmap: true, nowMs: 0 });
  simulation.cells[0] = {
    ...cell,
    memory: [{ x: 50, y: 50, level: 2, kind: "enemy", strength: 1 }],
  };
  assert.equal(
    renderer.render({ simulation, settings, profile, mindmap: true, nowMs: 1 })
      .overlayRefreshes,
    1,
  );
  assert.equal(
    renderer.render({
      simulation,
      settings: { ...settings, memoryDuration: 5 },
      profile,
      mindmap: true,
      nowMs: 2,
    }).overlayRefreshes,
    1,
  );
  renderer.dispose();
});

test("shared memory colors use the observer perspective without changing shared observations", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const mark = { x: 200, y: 200, level: 3, factionId: 1, kind: "enemy", strength: 1, _sharedObservation: true };
  const memory = Object.assign([mark], { _sharedMemory: true, version: 1 });
  const cell = { id: 1, x: 100, y: 100, radius: 7, angle: 0, level: 1, factionId: 0, tail: [], memory };
  const simulation = {
    cells: [cell], corpses: [], time: 1,
    getMemoryKind(observer, observation) {
      assert.equal(observation, mark);
      return observation.level >= observer.level ? "enemy" : "prey";
    },
  };
  const colors = [], sprite = renderer.sprite.bind(renderer);
  renderer.sprite = (type, radius, color, glow) => {
    if (type === "memory") colors.push(color);
    return sprite(type, radius, color, glow);
  };
  const snapshot = JSON.stringify(memory);
  renderer.render({ simulation, settings: { ...settings, factionMode: true }, profile, mindmap: true, nowMs: 0 });
  cell.level = 5;
  assert.equal(renderer.render({ simulation, settings: { ...settings, factionMode: true }, profile, mindmap: true, nowMs: 1 }).overlayRefreshes, 1,
    "a new level perspective refreshes before the display cadence");
  assert.deepEqual(colors, ["#ff475b", "#428bff"]);
  assert.equal(JSON.stringify(memory), snapshot, "drawing must not rewrite a contributor's shared facts or kind");
  renderer.dispose();
});

test("selecting another member of the same shared group reuses marks while group changes invalidate them", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const memory = Object.assign([{ x: 200, y: 200, level: 2, kind: "enemy", strength: 1 }], { _sharedMemory: true, version: 1 });
  const first = { id: 1, x: 100, y: 100, radius: 7, angle: 0, level: 1, factionId: 0, tail: [], memory };
  const second = { ...first, id: 2, x: 500, y: 400 };
  const simulation = { cells: [first, second], corpses: [], time: 1 };
  renderer.render({ simulation, settings, profile, selectedId: 1, mindmap: true, nowMs: 0 });
  const draws = renderer.canvas.calls.arcs;
  assert.equal(renderer.render({ simulation, settings, profile, selectedId: 2, mindmap: true, nowMs: 1 }).overlayRefreshes, 0,
    "identical shared history and perspective do not redraw all marks");
  assert.ok(renderer.canvas.calls.arcs > draws, "the selected cell's live vision ring still draws");
  second.memory = Object.assign([...memory], { _sharedMemory: true, version: 1 });
  assert.equal(renderer.render({ simulation, settings, profile, selectedId: 2, mindmap: true, nowMs: 2 }).overlayRefreshes, 1,
    "joining a different group invalidates even at the same version");
  second.factionId = 1;
  assert.equal(renderer.render({ simulation, settings, profile, selectedId: 2, mindmap: true, nowMs: 3 }).overlayRefreshes, 1);
  assert.equal(renderer.render({ simulation, settings: { ...settings, factionMode: true }, profile, selectedId: 2, mindmap: true, nowMs: 4 }).overlayRefreshes, 1);
  renderer.dispose();
});

test("shared memory observations retain bounded active refresh and update immediately at a paused scene time", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const memory = Object.assign([], { _sharedMemory: true, version: 0 });
  const cell = { id: 1, x: 100, y: 100, radius: 7, angle: 0, level: 1, tail: [], memory };
  const simulation = { cells: [cell], corpses: [], time: 1 };
  renderer.render({ simulation, settings, profile, mindmap: true, nowMs: 0 });
  memory.push({ x: 200, y: 200, level: 2, kind: "enemy", strength: 1 }); memory.version++;
  assert.equal(renderer.render({ simulation, settings, profile, mindmap: true, nowMs: 1 }).overlayRefreshes, 1);
  assert.equal(renderer.metrics.memoryMarks, 1);
  memory.push({ x: 210, y: 200, level: 2, kind: "enemy", strength: 1 }); memory.version++;
  simulation.time += 1 / 60;
  assert.equal(renderer.render({ simulation, settings, profile, mindmap: true, nowMs: 17 }).overlayRefreshes, 0,
    "active shared observations remain limited by profile refresh cadence");
  assert.equal(renderer.render({ simulation, settings, profile, mindmap: true, nowMs: 102 }).overlayRefreshes, 1);
  assert.equal(renderer.metrics.memoryMarks, 2);
  renderer.dispose();
});

test("maximum history still composites a tail in one main-canvas draw", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const cell = {
    id: 1,
    x: 400,
    y: 300,
    radius: 7,
    angle: 0,
    level: 1,
    memory: [],
    tail: line(28).map((p) => ({ x: p.x + 400, y: 300 })),
  };
  const simulation = { cells: [cell], corpses: [], time: 1 };
  renderer.render({ simulation, settings, profile, nowMs: 0 });
  const shortCalls = renderer.render({
    simulation,
    settings,
    profile,
    nowMs: 16,
  }).mainDrawCalls;
  cell.tail = line(360).map((p) => ({ x: p.x + 400, y: 300 }));
  const longCalls = renderer.render({
    simulation,
    settings,
    profile,
    nowMs: 32,
  }).mainDrawCalls;
  assert.equal(shortCalls, 5);
  assert.ok(
    longCalls === 5,
    "history length does not change main-canvas draw count",
  );
  assert.ok(renderer.metrics.tailPoints <= profile.tailPoints);
  assert.equal(
    renderer.memoryLayer,
    null,
    "hidden mindmap does not allocate an overlay",
  );
  renderer.dispose();
});

test("hundreds of tails use cached images rather than main-canvas polygon fills", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.resize({ width: 1920, height: 1080, dpr: 1 });
  const cells = Array.from({ length: 300 }, (_, i) => ({
    id: i + 1,
    x: 100 + (i % 20) * 80,
    y: 100 + Math.floor(i / 20) * 50,
    radius: 7,
    angle: 0,
    level: 1 + (i % 10),
    memory: [],
    tail: line(180).map((point) => ({
      x: 100 + (i % 20) * 80 + point.x,
      y: 100 + Math.floor(i / 20) * 50,
    })),
  }));
  const simulation = { cells, corpses: [], time: 1 };
  renderer.render({ simulation, settings, profile, nowMs: 0 });
  const result = renderer.render({ simulation, settings, profile, nowMs: 16 });
  assert.ok(
    result.mainDrawCalls <= cells.length * 2 + 3,
    `unexpected main draw count: ${result.mainDrawCalls}`,
  );
  assert.equal(result.tailCacheRebuilds, 0);
  assert.equal(result.tailCacheEntries, cells.length);
  assert.ok(result.tailPoints <= cells.length * profile.tailPoints);
  const low = renderer.render({
    simulation,
    settings,
    profile: { tailPoints: 10, opacityBands: 4, mindmapHz: 5 },
    nowMs: 32,
  });
  assert.ok(
    low.mainDrawCalls <= 603,
    `low profile must composite 300 cells in at most 603 main draws: ${low.mainDrawCalls}`,
  );
  assert.ok(low.cacheDrawCalls > 0);
  assert.ok(low.tailCacheBytes <= renderer.maximumTailPixels * 4);
  renderer.dispose();
});

test("movement leaves the cached tail in world space while a live neck follows the head", () => {
  const canvas = fakeCanvas(),
    renderer = new CanvasRenderer(canvas);
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const tail = line(80).map((point) => ({ x: point.x + 400, y: 300 }));
  tail.version = 1;
  const cell = {
    id: 1,
    x: 400,
    y: 300,
    radius: 7,
    level: 1,
    angle: 0,
    tail,
    memory: [],
  };
  const simulation = { cells: [cell], corpses: [], time: 1 };
  renderer.render({ simulation, settings, profile, nowMs: 0 });
  const entry = renderer.tailCache.get(cell),
    surface = entry.canvas;
  const allocated = renderer.metrics.tailCacheAllocations;
  const originX = entry.x + entry.offsetX, originY = entry.y + entry.offsetY;
  cell.x += 1;
  tail.unshift({ x: cell.x, y: cell.y });
  tail.pop();
  tail.version++;
  simulation.time += 1 / 60;
  const frame = renderer.render({ simulation, settings, profile, nowMs: 16 });
  assert.equal(frame.tailCacheRebuilds, 0);
  assert.equal(frame.tailCacheAllocations, allocated);
  assert.equal(renderer.tailCache.get(cell).canvas, surface);
  const drawing = canvas.calls.images
    .filter((args) => args[0] === surface)
    .at(-1);
  assert.equal(drawing[1], originX, "old path must not translate with the head");
  assert.equal(drawing[2], originY);
  const transforms = canvas.calls.transforms.length;
  cell.angle += 0.2;
  renderer.render({ simulation, settings, profile, nowMs: 18 });
  assert.equal(renderer.metrics.tailCacheRebuilds, 0);
  assert.ok(canvas.calls.transforms.slice(transforms).every(values => values[1] === 0 && values[2] === 0),
    "heading changes must not rotate the saved path");
  assert.deepEqual(canvas.calls.images.filter(args => args[0] === surface).at(-1), drawing);
  renderer.dispose();
});

test("turning in place leaves both curved tail anchors and cache pixels untouched at every quality", () => {
  for (const [name, tailPoints, opacityBands] of [["high", 24, 8], ["medium", 16, 6], ["low", 10, 4]]) {
    const canvas = fakeCanvas(), renderer = new CanvasRenderer(canvas);
    renderer.resize({ width: 800, height: 600, dpr: 2 });
    const tail = new HistoryBuffer(180, { newestFirst: true });
    for (let i = 179; i >= 0; i--) tail.push({ x: 400 - i, y: 300 + 16 * Math.sin(i / 35) });
    tail.distanceLimit = 140;
    const cell = { id: 1, x: 400, y: 300, radius: 7, level: 1, angle: 0, tail, memory: [] };
    const simulation = { cells: [cell], corpses: [], time: 1 }, quality = { name, tailPoints, opacityBands, mindmapHz: 10 };
    renderer.render({ simulation, settings, profile: quality, nowMs: 0 });
    const entry = renderer.tailCache.get(cell), surface = entry.canvas;
    const original = canvas.calls.images.find(args => args[0] === surface);
    const source = JSON.stringify(tail.map(point => ({ ...point })));
    const tileDraws = { ...surface.calls }, allocations = renderer.tailCacheAllocations;
    for (const [i, angle] of [Math.PI / 2, Math.PI, -Math.PI / 2, -Math.PI * 2, 0].entries()) {
      cell.angle = angle; simulation.time += 0.1;
      const firstTransform = canvas.calls.transforms.length;
      const frame = renderer.render({ simulation, settings, profile: quality, nowMs: 1000 + i * 100 });
      assert.equal(frame.tailCacheRebuilds, 0, `${name}: rotation is not a path edit, even after the refresh deadline`);
      assert.equal(frame.tailCacheAllocations, allocations);
      assert.equal(surface.calls.fills, tileDraws.fills);
      assert.deepEqual(canvas.calls.images.filter(args => args[0] === surface).at(-1), original);
      assert.ok(canvas.calls.transforms.slice(firstTransform).every(values => values[1] === 0 && values[2] === 0));
      assert.equal(JSON.stringify(tail.map(point => ({ ...point }))), source);
    }
    renderer.dispose();
  }
});

test("300 moving tails reuse cached images with bounded batched neck draws and no live blur", () => {
  const canvas = fakeCanvas(), renderer = new CanvasRenderer(canvas);
  renderer.resize({ width: 1920, height: 1080, dpr: 1 });
  const cells = Array.from({ length: 300 }, (_, i) => {
    const x = 200 + (i % 20) * 80, y = 100 + Math.floor(i / 20) * 50;
    const tail = new HistoryBuffer(360, { newestFirst: true });
    for (let p = 359; p >= 0; p--) tail.push({ x: x - p, y });
    tail.distanceLimit = 250;
    return { id: i + 1, x, y, radius: 7, angle: 0, level: 1 + i % 10, alive: true, tail, memory: [] };
  });
  const simulation = { cells, corpses: [], time: 1 };
  const quality = { name: "low", tailPoints: 10, opacityBands: 4, mindmapHz: 5 };
  const appearance = { ...settings, showCellBlobs: false };
  renderer.render({ simulation, settings: appearance, profile: quality, nowMs: 0 });
  const allocations = renderer.tailCacheAllocations;
  for (const cell of cells) {
    cell.x += 3; cell.y += 2; cell.angle = Math.PI / 2;
    cell.tail.push({ x: cell.x, y: cell.y });
  }
  simulation.time += 1 / 60;
  const versions = cells.map(cell => cell.tail.version);
  const result = renderer.render({ simulation, settings: appearance, profile: quality, nowMs: 0.001 });
  assert.equal(result.tailCacheRebuilds, 0);
  assert.equal(result.tailCacheAllocations, allocations);
  assert.ok(result.tailNeckPoints >= 600 && result.tailNeckPoints <= cells.length * quality.tailPoints);
  assert.ok(result.tailNeckDrawCalls > 0 && result.tailNeckDrawCalls <= 20);
  assert.ok(result.mainDrawCalls <= 623, `live necks must be batched, received ${result.mainDrawCalls} main draws`);
  assert.ok(result.tailCacheBytes <= renderer.maximumTailPixels * 4);
  assert.deepEqual(cells.map(cell => cell.tail.version), versions);
  assert.equal(canvas.calls.blur, 0); assert.equal(canvas.calls.filters, 0);
  renderer.dispose();
});

test("accelerated history replacement forces a fresh tail before its real-time cache deadline", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const tail = line(28).map((point) => ({ x: point.x + 400, y: 300 }));
  tail.version = 1;
  const cell = {
    id: 1,
    x: 400,
    y: 300,
    radius: 7,
    level: 1,
    angle: 0,
    tail,
    memory: [],
  };
  const simulation = { cells: [cell], corpses: [], time: 1 };
  renderer.render({
    simulation,
    settings,
    profile: { tailPoints: 10, opacityBands: 4, mindmapHz: 5 },
    nowMs: 0,
  });
  tail.version += 20;
  simulation.time += 20 / 60;
  assert.equal(
    renderer.render({
      simulation,
      settings,
      profile: { tailPoints: 10, opacityBands: 4, mindmapHz: 5 },
      nowMs: 1,
    }).tailCacheRebuilds,
    1,
  );
  cell.level = 2;
  assert.equal(
    renderer.render({ simulation, settings, profile, nowMs: 2 })
      .tailCacheRebuilds,
    1,
    "level changes refresh the tail immediately",
  );
  renderer.dispose();
});

test("tail textures obey their pixel budget and are released when cells disappear", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.maximumTailPixels = 16384;
  renderer.resize({ width: 800, height: 600, dpr: 2 });
  const cells = Array.from({ length: 12 }, (_, i) => ({
    id: i + 1,
    x: 500,
    y: 300,
    radius: 7,
    level: 1,
    angle: 0,
    memory: [],
    tail: line(360).map((point) => ({ x: point.x + 500, y: 300 })),
  }));
  const simulation = { cells, corpses: [], time: 1 };
  const result = renderer.render({ simulation, settings, profile, nowMs: 0 });
  assert.ok(result.tailCacheBytes <= renderer.maximumTailPixels * 4);
  assert.equal(result.tailCacheEntries, cells.length);
  const surfaces = [...renderer.tailCache.values()].map(
    (entry) => entry.canvas,
  );
  simulation.cells = [];
  assert.equal(
    renderer.render({ simulation, settings, profile, nowMs: 16 })
      .tailCacheEntries,
    0,
  );
  assert.equal(renderer.metrics.tailCacheBytes, 0);
  assert.ok(
    surfaces.every((canvas) => canvas.width === 0 && canvas.height === 0),
  );
  renderer.dispose();
});

test("subpixel tail bounds reuse grow-only physical canvas capacity after warmup", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.resize({ width: 800, height: 600, dpr: 1.2 });
  const tail = line(28);
  tail.version = 0;
  const cell = {
    id: 1,
    x: 400,
    y: 300,
    radius: 7,
    level: 1,
    angle: 0,
    tail,
    memory: [],
  };
  const simulation = { cells: [cell], corpses: [], time: 1 };
  const draw = (i) => {
    const angle = ((i % 36) * Math.PI) / 18;
    cell.angle = angle;
    for (let p = 0; p < tail.length; p++) {
      tail[p].x = cell.x - Math.cos(angle) * p * 0.8 + Math.sin(p) * 0.01;
      tail[p].y = cell.y - Math.sin(angle) * p * 0.8 + Math.cos(p) * 0.01;
    }
    tail.version++;
    simulation.time += 0.1;
    return renderer.render({ simulation, settings, profile, nowMs: i * 100 });
  };
  for (let i = 0; i < 36; i++) draw(i);
  const allocations = renderer.metrics.tailCacheAllocations,
    canvas = renderer.tailCache.get(cell).canvas;
  for (let i = 36; i < 216; i++) draw(i);
  assert.equal(
    renderer.metrics.tailCacheAllocations,
    allocations,
    "repeated bounds/heading changes must not reallocate identical backing sizes",
  );
  assert.equal(renderer.tailCache.get(cell).canvas, canvas);
  renderer.dispose();
});

test("300 long rotating body-relative tail caches remain within their pixel budget and plateau", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.resize({ width: 1920, height: 1080, dpr: 2 });
  const cells = Array.from({ length: 300 }, (_, i) => {
    const tail = line(i % 2 ? 180 : 360);
    tail.version = 0;
    tail.distanceLimit = (tail.length - 1) * 46 / 60;
    return {
      id: i + 1,
      x: 960,
      y: 540,
      radius: 7,
      level: 1,
      angle: 0,
      tail,
      memory: [],
    };
  });
  const simulation = { cells, corpses: [], time: 1 };
  const low = { name: "low", tailPoints: 10, opacityBands: 4, mindmapHz: 5 };
  const draw = (frame) => {
    for (const cell of cells) {
      const angle = (((frame % 12) + (cell.id % 12)) * Math.PI) / 6;
      cell.angle = angle;
      for (let p = 0; p < cell.tail.length; p++) {
        const bend = Math.sin(p * 0.04) * 2;
        cell.tail[p].x =
          cell.x - Math.cos(angle) * p * 0.8 - Math.sin(angle) * bend;
        cell.tail[p].y =
          cell.y - Math.sin(angle) * p * 0.8 + Math.cos(angle) * bend;
      }
      cell.tail.version++;
    }
    simulation.time += 0.1;
    const result = renderer.render({
      simulation,
      settings,
      profile: low,
      nowMs: frame * 100,
    });
    assert.ok(
      result.tailCacheBytes <= renderer.maximumTailPixels * 4,
      `allocated cache exceeded budget: ${result.tailCacheBytes}`,
    );
    assert.equal(
      result.tailCacheEntries,
      cells.length,
      "budget sizing must not evict active visible tail caches",
    );
    return result.tailCacheAllocations;
  };
  for (let i = 0; i < 24; i++) draw(i);
  const allocations = renderer.metrics.tailCacheAllocations;
  for (let i = 24; i < 36; i++) draw(i);
  assert.equal(
    renderer.metrics.tailCacheAllocations,
    allocations,
    "long-tail capacity should settle after rotational warmup",
  );
  renderer.dispose();
});

const environmentFixture = () => ({
  version: 1,
  obstacles: [
    {
      kind: "island",
      points: [
        { x: 300, y: 170 },
        { x: 450, y: 210 },
        { x: 420, y: 350 },
        { x: 320, y: 310 },
      ],
    },
    {
      kind: "border",
      points: [
        { x: 0, y: 0 },
        { x: 180, y: 0 },
        { x: 120, y: 90 },
        { x: 0, y: 140 },
      ],
    },
  ],
});

test("static islands and shores are textured once inside the existing background surface", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const environment = environmentFixture(),
    before = JSON.stringify(environment),
    simulation = { cells: [], corpses: [], time: 0, environment };
  const first = renderer.render({ simulation, settings, profile, nowMs: 0 });
  assert.equal(first.environmentPolygons, 2);
  assert.equal(first.environmentBuilds, 1);
  const background = renderer.background,
    cacheCalls = { ...background.canvas.calls };
  assert.equal(cacheCalls.clips, 2, "all texture stays inside its polygon");
  assert.equal(cacheCalls.radialGradients, 6);
  assert.equal(cacheCalls.fills, 2);
  assert.equal(
    cacheCalls.strokes,
    5,
    "one grid and two fine edges per polygon",
  );
  assert.equal(cacheCalls.blur, 0);
  assert.equal(cacheCalls.filters, 0);
  for (let i = 1; i < 12; i++) {
    const frame = renderer.render({
      simulation,
      settings,
      profile,
      nowMs: i * 16,
    });
    assert.equal(frame.environmentBuilds, 0);
    assert.equal(frame.cacheDrawCalls, 0);
    assert.equal(
      frame.mainDrawCalls,
      2,
      "only background and existing vignette",
    );
    assert.equal(renderer.background, background);
    assert.equal(background.canvas.calls.radialGradients, 6);
  }
  assert.equal(JSON.stringify(environment), before);
  renderer.dispose();
});

test("terrain cache invalidates only for scene, viewport, or relevant appearance changes", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const simulation = {
    cells: [],
    corpses: [],
    time: 0,
    environment: environmentFixture(),
  };
  let appearance = { ...settings, islandColor: "#302337", islandOpacity: 0.78 };
  let tick = 0;
  const render = () =>
    renderer.render({
      simulation,
      settings: appearance,
      profile,
      nowMs: tick++,
    });
  render();
  const original = renderer.background;
  appearance = { ...appearance, birthChance: 0.12, failChance: 0.04 };
  assert.equal(render().environmentBuilds, 0);
  assert.equal(renderer.background, original);
  appearance = { ...appearance, islandOpacity: 0.6 };
  assert.equal(render().environmentBuilds, 1);
  appearance = { ...appearance, islandColor: "#3a2940" };
  assert.equal(render().environmentBuilds, 1);
  appearance = { ...appearance, backgroundColor: "#100a15" };
  assert.equal(render().environmentBuilds, 1);
  simulation.environment.version++;
  assert.equal(render().environmentBuilds, 1);
  simulation.environment = environmentFixture();
  assert.equal(render().environmentBuilds, 1, "new scene with same version");
  renderer.resize({ width: 900, height: 600, dpr: 1 });
  assert.equal(render().environmentBuilds, 1);
  renderer.resize({ width: 900, height: 600, dpr: 1.5 });
  assert.equal(render().environmentBuilds, 1);
  assert.equal(render().environmentBuilds, 0);
  simulation.environment = { version: 3, obstacles: [] };
  assert.equal(render().environmentBuilds, 1);
  assert.equal(renderer.metrics.environmentPolygons, 0);
  renderer.dispose();
});

test("empty or absent terrain adds no artwork calls or surfaces", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const simulation = { cells: [], corpses: [], time: 0 };
  renderer.render({ simulation, settings, profile, nowMs: 0 });
  const background = renderer.background,
    surfaceBytes = renderer.metrics.surfaceBytes;
  assert.equal(background.canvas.calls.clips, 0);
  assert.equal(background.canvas.calls.fills, 0);
  assert.equal(background.canvas.calls.radialGradients, 0);
  simulation.environment = { version: 1, obstacles: [] };
  const frame = renderer.render({
    simulation,
    settings: { ...settings, islandOpacity: 0.1, islandColor: "#abcdef" },
    profile,
    nowMs: 16,
  });
  assert.equal(frame.environmentPolygons, 0);
  assert.equal(frame.environmentBuilds, 0);
  assert.equal(frame.mainDrawCalls, 2);
  assert.equal(frame.cacheDrawCalls, 0);
  assert.equal(frame.surfaceBytes, surfaceBytes);
  assert.equal(renderer.background, background);
  renderer.dispose();
});

const birthFixture = (overrides = {}) => ({
  id: 1,
  x: 250,
  y: 180,
  radius: 9,
  level: 1,
  childLevel: 2,
  bornAt: 0,
  ...overrides,
});

test("birth ripples reuse one cached annular image and freeze with scene time", () => {
  const canvas = fakeCanvas(),
    renderer = new CanvasRenderer(canvas),
    event = birthFixture(),
    simulation = { cells: [], corpses: [], time: 1, birthEchoes: [event] };
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const first = renderer.render({ simulation, settings, profile, nowMs: 0 });
  assert.equal(first.birthEchoes, 1);
  assert.equal(first.mainDrawCalls, 3, "one image beyond background/vignette");
  const sprite = renderer.birthSprites.get(event).sprite,
    draw = canvas.calls.images[1],
    alpha = canvas.calls.imageAlphas[1];
  assert.equal(sprite.canvas.calls.radialGradients, 1);
  assert.equal(sprite.canvas.calls.arcs, 0, "rings are baked radial stops");
  assert.equal(sprite.canvas.calls.blur, 0);
  assert.equal(sprite.canvas.calls.filters, 0);
  assert.equal(canvas.calls.arcs, 0, "no live ring geometry");
  const next = renderer.render({ simulation, settings, profile, nowMs: 10000 });
  assert.equal(next.cacheDrawCalls, 0);
  assert.equal(next.cacheBuilds, 0);
  assert.equal(next.mainDrawCalls, 3);
  assert.equal(renderer.birthSprites.get(event).sprite, sprite);
  assert.deepEqual(canvas.calls.images[4], draw);
  assert.equal(canvas.calls.imageAlphas[4], alpha);
  renderer.dispose();
});

test("birth ripples expand and fade around the fixed contact position", () => {
  const canvas = fakeCanvas(),
    renderer = new CanvasRenderer(canvas),
    event = birthFixture(),
    simulation = { cells: [], corpses: [], time: 1, birthEchoes: [event] };
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  renderer.render({ simulation, settings, profile, nowMs: 0 });
  const first = canvas.calls.images[1],
    firstAlpha = canvas.calls.imageAlphas[1];
  simulation.time = 3;
  renderer.render({ simulation, settings, profile, nowMs: 16 });
  const later = canvas.calls.images[4];
  assert.ok(later[3] > first[3]);
  assert.ok(canvas.calls.imageAlphas[4] < firstAlpha);
  for (const image of [first, later]) {
    assert.equal(image[1] + image[3] / 2, event.x);
    assert.equal(image[2] + image[4] / 2, event.y);
  }
  renderer.dispose();
});

test("disabled, expired, future, reset, or absent birth events draw nothing", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const event = birthFixture(),
    simulation = { cells: [], corpses: [], time: 1, birthEchoes: [event] };
  const draw = (appearance = settings) =>
    renderer.render({ simulation, settings: appearance, profile, nowMs: 0 });
  draw();
  for (const appearance of [
    { ...settings, showBirthEchoes: false },
    { ...settings, birthEchoOpacity: 0 },
    { ...settings, birthEchoDuration: 0 },
  ]) {
    assert.equal(draw(appearance).birthEchoes, 0);
    assert.equal(renderer.metrics.mainDrawCalls, 2);
  }
  simulation.time = 5;
  assert.equal(draw().birthEchoes, 0, "expired exactly at duration");
  simulation.time = -1;
  assert.equal(draw().birthEchoes, 0, "future events after a clock reset");
  simulation.time = 0;
  simulation.birthEchoes = [];
  assert.equal(
    draw().birthEchoes,
    0,
    "scene reset retains no visible instances",
  );
  delete simulation.birthEchoes;
  assert.equal(draw().birthEchoes, 0, "legacy simulation stubs remain valid");
  renderer.dispose();
});

test("birth appearance uses palette and DPR cache keys without rebuilding for opacity or size", () => {
  const renderer = new CanvasRenderer(fakeCanvas()),
    event = birthFixture(),
    simulation = { cells: [], corpses: [], time: 1, birthEchoes: [event] };
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  renderer.render({ simulation, settings, profile, nowMs: 0 });
  const original = renderer.birthSprites.get(event).sprite;
  let appearance = {
    ...settings,
    birthEchoOpacity: 0.4,
    birthEchoSize: 8,
    birthEchoDuration: 7,
  };
  assert.equal(
    renderer.render({ simulation, settings: appearance, profile, nowMs: 1 })
      .cacheBuilds,
    0,
  );
  assert.equal(renderer.birthSprites.get(event).sprite, original);
  appearance = { ...appearance, levelColors: [...settings.levelColors] };
  appearance.levelColors[1] = "#e5609c";
  renderer.render({ simulation, settings: appearance, profile, nowMs: 2 });
  const recolored = renderer.birthSprites.get(event).sprite;
  assert.notEqual(recolored, original);
  assert.equal(original.canvas.width, 0, "old palette assets are released");
  renderer.resize({ width: 800, height: 600, dpr: 1.5 });
  renderer.render({ simulation, settings: appearance, profile, nowMs: 3 });
  assert.notEqual(renderer.birthSprites.get(event).sprite, recolored);
  assert.equal(recolored.canvas.width, 0);
  renderer.dispose();
});

test("birth rendering bounds newest visible events by quality without changing physics or history", () => {
  const canvas = fakeCanvas(),
    renderer = new CanvasRenderer(canvas),
    values = Array.from({ length: 64 }, (_, i) =>
      birthFixture({ id: i + 1, x: 100 + i * 2 }),
    );
  const events = {
    length: values.length,
    at(index) {
      return values[index];
    },
  };
  const cell = {
    id: 1,
    x: 100,
    y: 100,
    radius: 7,
    angle: 0.4,
    level: 1,
    tail: [],
    memory: [],
  };
  const simulation = {
      cells: [cell],
      corpses: [],
      time: 1,
      birthEchoes: events,
    },
    before = JSON.stringify({ cell, values });
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  for (const [name, maximum] of [
    ["high", 48],
    ["medium", 32],
    ["low", 20],
  ]) {
    const start = canvas.calls.images.length;
    const frame = renderer.render({
      simulation,
      settings,
      profile: { ...profile, name },
      nowMs: 0,
    });
    assert.equal(frame.birthEchoes, maximum);
    const first = canvas.calls.images[start + 1];
    assert.equal(first[1] + first[3] / 2, values[64 - maximum].x);
  }
  assert.equal(JSON.stringify({ cell, values }), before);
  renderer.dispose();
});

test("annular birth assets stay inside the shared sprite entry and pixel budgets", () => {
  const renderer = new CanvasRenderer(fakeCanvas());
  renderer.maximumSpriteEntries = 3;
  renderer.resize({ width: 800, height: 600, dpr: 2 });
  const palette = Array.from(
    { length: 10 },
    (_, i) => `#${(0x803090 + i * 0x090501).toString(16)}`,
  );
  const events = Array.from({ length: 20 }, (_, i) =>
    birthFixture({
      id: i + 1,
      level: (i % 10) + 1,
      childLevel: ((i + 1) % 10) + 1,
    }),
  );
  renderer.render({
    simulation: { cells: [], corpses: [], time: 1, birthEchoes: events },
    settings: { ...settings, levelColors: palette },
    profile,
    nowMs: 0,
  });
  assert.ok(renderer.sprites.size <= renderer.maximumSpriteEntries);
  assert.ok(renderer.spritePixels <= renderer.maximumSpritePixels);
  assert.equal(renderer.metrics.mainDrawCalls, 22);
  renderer.dispose();
});

const blobCell = (id, x, y, level = 2, radius = 7) => ({
  id, x, y, level, radius, angle: 0, alive: true, tail: [], memory: [],
});

test("nearby cell membranes reuse cached bridge images while translating and rotating", () => {
  const canvas = fakeCanvas(), renderer = new CanvasRenderer(canvas);
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const appearance = { ...settings, showCellBlobs: true, vignette: 0 };
  const cells = [blobCell(1, 300, 250), blobCell(2, 318, 250)];
  const simulation = { cells, corpses: [], time: 1 };
  const first = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 0 }) };
  assert.equal(first.blobPairs, 1);
  assert.equal(first.blobDrawCalls, 1);
  assert.equal(first.blobCacheEntries, 1);
  const tile = [...renderer.blobSprites][0];
  assert.ok(tile.canvas.calls.beziers >= 4, "curves are rasterized only into the reusable tile");
  for (let frame = 1; frame <= 24; frame++) {
    const angle = frame * Math.PI / 12;
    cells[0].x = 300 + frame;
    cells[1].x = cells[0].x + Math.cos(angle) * 18;
    cells[1].y = cells[0].y + Math.sin(angle) * 18;
    const before = JSON.stringify(cells), images = canvas.calls.image, fills = canvas.calls.fills;
    const result = renderer.render({ simulation, settings: appearance, profile, nowMs: frame * 16 });
    assert.equal(result.cacheBuilds, 0, "rotation and translation must not regenerate bridge tiles");
    assert.equal(result.blobDrawCalls, 1);
    assert.equal(result.blobCacheEntries, 1);
    assert.equal([...renderer.blobSprites][0], tile);
    assert.equal(canvas.calls.image - images, 4, "one background, one bridge and two heads");
    assert.equal(canvas.calls.fills - fills, 1, "only the existing head-highlight batch is filled live");
    assert.equal(JSON.stringify(cells), before, "visual grouping must not alter cells or histories");
  }
  assert.equal(canvas.calls.beziers, 0, "the main canvas never submits bridge curves");
  assert.equal(canvas.calls.blur, 0);
  assert.equal(canvas.calls.filters, 0);
  renderer.dispose();
  assert.equal(tile.canvas.width, 0, "disposing releases the bridge surface");
});

test("bridge appearance toggles preserve life state and palette or density changes release stale tiles", () => {
  const canvas = fakeCanvas(), renderer = new CanvasRenderer(canvas);
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const cells = [blobCell(1, 300, 250), blobCell(2, 318, 250)];
  const simulation = { cells, corpses: [], time: 1 }, before = JSON.stringify(simulation);
  let appearance = { ...settings, showCellBlobs: true, vignette: 0 };
  renderer.render({ simulation, settings: appearance, profile, nowMs: 0 });
  const original = [...renderer.blobSprites][0];
  appearance = { ...appearance, cellOpacity: 0.35 };
  assert.equal(renderer.render({ simulation, settings: appearance, profile, nowMs: 16 }).cacheBuilds, 0);
  assert.equal([...renderer.blobSprites][0], original, "opacity is applied at composition time");
  appearance = { ...appearance, showCellBlobs: false };
  const images = canvas.calls.image;
  const disabled = renderer.render({ simulation, settings: appearance, profile, nowMs: 32 });
  assert.equal(disabled.blobPairs, 0);
  assert.equal(disabled.blobDrawCalls, 0);
  assert.equal(canvas.calls.image - images, 3, "disabled grouping draws only the background and two heads");
  assert.equal([...renderer.blobSprites][0], original, "toggling can retain the bounded warm cache");
  appearance = { ...appearance, showCellBlobs: true, levelColors: [...appearance.levelColors] };
  appearance.levelColors[1] = "#e5609c";
  renderer.render({ simulation, settings: appearance, profile, nowMs: 48 });
  const recolored = [...renderer.blobSprites][0];
  assert.notEqual(recolored, original);
  assert.equal(original.canvas.width, 0);
  assert.equal(renderer.blobSpriteSets[1].color, "#e5609c");
  renderer.resize({ width: 800, height: 600, dpr: 1.5 });
  renderer.render({ simulation, settings: appearance, profile, nowMs: 64 });
  assert.notEqual([...renderer.blobSprites][0], recolored);
  assert.equal(recolored.canvas.width, 0);
  assert.equal(renderer.blobSpriteSets[1].density, 1.5);
  assert.equal(JSON.stringify(simulation), before);
  renderer.dispose();
});

test("all ten level palettes and sixteen distance bins warm within the separate bridge-cache budget", () => {
  const canvas = fakeCanvas(), renderer = new CanvasRenderer(canvas);
  renderer.resize({ width: 4000, height: 2000, dpr: 2 });
  const cells = [];
  for (let level = 1; level <= 10; level++) {
    const radius = 7 * 1.18 ** (level - 1), y = 100 + (level - 1) * 180;
    for (let bin = 0; bin < 16; bin++) {
      const x = 100 + bin * 240, distance = radius * 2 * (1 + bin * 0.05);
      cells.push(blobCell(cells.length + 1, x, y, level, radius));
      cells.push(blobCell(cells.length + 1, x + distance, y, level, radius));
    }
  }
  const appearance = {
    ...settings,
    showCellBlobs: true,
    levelColors: Array.from({ length: 10 }, (_, i) => `#${(0x503060 + i * 0x080501).toString(16)}`),
  };
  const simulation = { cells, corpses: [], time: 1 };
  const first = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 0 }) };
  assert.equal(first.blobPairs, 160);
  assert.equal(first.blobDrawCalls, 160);
  assert.equal(first.blobCacheEntries, 160);
  assert.equal(first.blobTransforms, 1, "parallel bridges share one bearing transform");
  assert.ok(first.blobCacheEntries <= 192);
  assert.ok(first.blobCacheBytes <= 8 * 1024 * 1024);
  assert.ok(renderer.blobSpritePixels <= renderer.maximumBlobPixels);
  const originalTiles = [...renderer.blobSprites];
  for (let frame = 1; frame <= 5; frame++) {
    const result = renderer.render({ simulation, settings: appearance, profile, nowMs: frame * 16 });
    assert.equal(result.cacheBuilds, 0, "a warmed ten-level scene must not thrash distance-bin tiles");
    assert.equal(result.blobCacheEntries, 160);
    assert.equal(result.blobDrawCalls, 160);
    assert.equal(result.blobTransforms, 1, "transforms scale with occupied bearings rather than bridge count");
    assert.deepEqual([...renderer.blobSprites], originalTiles);
  }
  assert.equal(canvas.calls.beziers, 0);
  assert.equal(canvas.calls.blur, 0);
  renderer.dispose();
});
