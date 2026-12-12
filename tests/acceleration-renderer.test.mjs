import test from 'node:test';
import assert from 'node:assert/strict';
import { CanvasRenderer, cellAccelerationStretch } from '../web/renderer.js';
import { DEFAULT_SETTINGS } from '../web/settings.js';

function canvasFixture(shared = { creates: 0 }) {
  const calls = { images: [], arcs: [], ellipses: [], transforms: [], blur: 0, filters: 0 };
  let transform = [1, 0, 0, 1, 0, 0];
  const context = new Proxy({}, {
    get(target, key) {
      if (key === 'drawImage') return (...args) => calls.images.push({ args, transform: [...transform] });
      if (key === 'setTransform') return (...args) => { transform = args; calls.transforms.push(args); };
      if (key === 'arc') return (...args) => calls.arcs.push(args);
      if (key === 'ellipse') return (...args) => calls.ellipses.push(args);
      if (key === 'createRadialGradient') return () => ({ addColorStop() {} });
      return target[key] ?? (() => {});
    },
    set(target, key, value) {
      if (key === 'shadowBlur') calls.blur++;
      if (key === 'filter' && value !== 'none') calls.filters++;
      target[key] = value; return true;
    },
  });
  const canvas = { width: 300, height: 150, getContext: () => context, calls, shared };
  canvas.ownerDocument = { createElement() { shared.creates++; return canvasFixture(shared); } };
  return canvas;
}
const settings = { ...DEFAULT_SETTINGS, showLifeAnimations: true,
  vignette: 0, gridOpacity: 0, showCellBlobs: false,
  walkableInnerShadow: 0, terrainInnerShadow: 0, sceneGradient: 0 };
const profile = { name: 'high', tailPoints: 24, opacityBands: 8, mindmapHz: 15 };
const cell = (overrides = {}) => ({ id: 1, x: 400, y: 300, radius: 20, angle: 0,
  level: 1, bornAt: -10, alive: true, memory: [], tail: [],
  speed: 20, currentSpeed: 40, actualSpeed: 40, speedMultiplier: 2, ...overrides });
function fixture(value, dpr = 1) {
  const canvas = canvasFixture(), renderer = new CanvasRenderer(canvas);
  renderer.resize({ width: 800, height: 600, dpr });
  const simulation = { cells: Array.isArray(value) ? value : [value], deathEvents: [], corpses: [], time: 2 };
  const draw = (nowMs = 0) => ({ ...renderer.render({ simulation, settings, profile, nowMs }) });
  const head = () => canvas.calls.images.filter(({ args }) => args[0] === renderer.cellSprites.get(value).sprite.canvas).at(-1);
  return { canvas, renderer, simulation, draw, head };
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, `${a} != ${b}`);
function assertEllipseAxes(transform, ux, uy, longitudinal, transverse, dpr = 1) {
  const [a, b, c, d] = transform;
  // M M^T describes the visible ellipse independently of texture rotation.
  const xx = a * a + c * c, xy = a * b + c * d, yy = b * b + d * d;
  const longSquared = (dpr * longitudinal) ** 2, shortSquared = (dpr * transverse) ** 2;
  near(xx * ux + xy * uy, longSquared * ux);
  near(xy * ux + yy * uy, longSquared * uy);
  near(-xx * uy + xy * ux, -shortSquared * uy);
  near(-xy * uy + yy * ux, shortSquared * ux);
  near(Math.abs(a * d - b * c), dpr * dpr);
}

test('stretch follows the smooth burst envelope, caps gently, and relaxes when braking or blocked', () => {
  assert.equal(cellAccelerationStretch(cell({ speedMultiplier: 1 })), 0);
  assert.equal(cellAccelerationStretch(cell({ actualSpeed: 0 })), 0);
  assert.equal(cellAccelerationStretch(cell({ actualSpeed: 15 })), 0);
  assert.equal(cellAccelerationStretch({ radius: 7, angle: 0 }), 0);
  assert.equal(cellAccelerationStretch(cell({ speed: 0 })), 0);
  near(cellAccelerationStretch(cell({ speedMultiplier: 1.5 })), 0.08);
  near(cellAccelerationStretch(cell({ actualSpeed: 30 })), 0.08);
  near(cellAccelerationStretch(cell({ actualSpeed: undefined, currentSpeed: 40 })), 0.16);
  assert.equal(cellAccelerationStretch(cell({ speedMultiplier: 100, actualSpeed: 2000 })), 0.22);
  for (const value of [0, 0.1, 0.4, 0.7, 1]) {
    const gain = 1 + Math.sin(value * Math.PI) ** 2;
    near(cellAccelerationStretch(cell({ speedMultiplier: gain, actualSpeed: gain * 20 })),
      cellAccelerationStretch(cell({ speedMultiplier: 1 + Math.sin((1 - value) * Math.PI) ** 2,
        actualSpeed: (1 + Math.sin((1 - value) * Math.PI) ** 2) * 20 })));
  }
});

test('accelerated heads follow actual displacement rather than requested heading, preserve area and anchor the front', () => {
  const value = cell({ angle: 0, _motionX: 0, _motionY: -4 });
  const { canvas, renderer, simulation, draw, head } = fixture(value, 2);
  const before = JSON.stringify(simulation);
  draw();
  const [, , , , x, y] = head().transform;
  assertEllipseAxes(head().transform, 0, -1, 1.16, 1 / 1.16, 2);
  near(x, value.x * 2); near(y, (value.y + value.radius * 0.16) * 2);
  near(y / 2 - value.radius * 1.16, value.y - value.radius);
  const highlight = canvas.calls.ellipses.at(-1);
  near(highlight[2], value.radius * 0.42 * 1.16);
  near(highlight[3], value.radius * 0.42 / 1.16);
  near(highlight[4], -Math.PI / 2);
  assert.deepEqual(canvas.calls.transforms.at(-1), [2, 0, 0, 2, 0, 0]);
  assert.equal(JSON.stringify(simulation), before);
  renderer.dispose();
});

test('legacy heading fallback rotates the ellipse and unboosted or blocked cells keep ordinary round rendering', () => {
  for (const overrides of [{ angle: Math.PI / 4 }, { angle: Math.PI / 4, _motionX: 0, _motionY: 0 }]) {
    const value = cell(overrides), { renderer, draw, head } = fixture(value);
    draw();
    assertEllipseAxes(head().transform, Math.SQRT1_2, Math.SQRT1_2, 1.16, 1 / 1.16);
    renderer.dispose();
  }
  for (const overrides of [{ speedMultiplier: 1 }, { actualSpeed: 0 },
    { speedMultiplier: undefined, speed: undefined, currentSpeed: undefined, actualSpeed: undefined }]) {
    const value = cell(overrides), { canvas, renderer, draw, head } = fixture(value);
    draw();
    assert.deepEqual(head().transform, [1, 0, 0, 1, 0, 0]);
    assert.equal(canvas.calls.ellipses.length, 0);
    assert.equal(canvas.calls.arcs.at(-1)[2], value.radius * 0.42);
    renderer.dispose();
  }
});

test('paused frames and changing burst strengths reuse the same cached sprite without extra draws or surfaces', () => {
  const value = cell({ _motionX: 3, _motionY: 4 }), { canvas, renderer, simulation, draw, head } = fixture(value);
  draw();
  const warm = draw(), source = renderer.cellSprites.get(value).sprite.canvas;
  const creates = canvas.shared.creates, before = JSON.stringify(simulation), first = head();
  const paused = draw(100000);
  assert.deepEqual(head(), first);
  assert.equal(JSON.stringify(simulation), before);
  for (const gain of [1, 1.2, 1.5, 2, 3, 1]) {
    value.speedMultiplier = gain; value.actualSpeed = value.currentSpeed = gain * value.speed;
    const metrics = draw();
    assert.equal(renderer.cellSprites.get(value).sprite.canvas, source);
    assert.equal(metrics.mainDrawCalls, warm.mainDrawCalls);
    assert.equal(metrics.cacheBytes, warm.cacheBytes);
    assert.equal(metrics.cacheBuilds, 0);
    assert.equal(canvas.shared.creates, creates);
  }
  assert.equal(paused.cacheBytes, warm.cacheBytes);
  assert.equal(canvas.calls.blur, 0); assert.equal(canvas.calls.filters, 0);
  renderer.dispose();
});

test('newborn growth completes before acceleration reshapes its head or highlight', () => {
  const value = cell({ bornAt: 0 }), { canvas, renderer, simulation, draw } = fixture(value);
  simulation.time = 0.2;
  const newborn = draw();
  assert.equal(newborn.birthAnimations, 1);
  assert.equal(renderer.cellSprites.get(value).stretch, 0);
  assert.equal(canvas.calls.ellipses.length, 0);
  simulation.time = 2;
  const mature = draw();
  assert.equal(mature.birthAnimations, 0);
  assert.ok(canvas.calls.ellipses.length > 0);
  near(renderer.cellSprites.get(value).stretch, 0.16);
  renderer.dispose();
});

test('head transforms cannot leak into ordinary cells, newborns or the next rendering pass', () => {
  for (const allAccelerating of [false, true]) {
    const first = cell({ id: 1, x: 100, _motionX: 3, _motionY: 4 });
    const second = cell({ id: 2, x: 250, _motionX: -4, _motionY: 3 });
    const cells = [first, second];
    if (!allAccelerating) cells.push(cell({ id: 3, x: 400, speedMultiplier: 1 }), cell({ id: 4, x: 550, bornAt: 0 }));
    const { canvas, renderer, simulation, draw } = fixture(cells, 2);
    simulation.time = 0.2;
    const before = JSON.stringify(simulation);
    draw();
    const bodies = canvas.calls.images.filter(({ args }) => args[0] !== renderer.background.canvas);
    assert.equal(bodies.length, cells.length);
    assertEllipseAxes(bodies[0].transform, 3 / 5, 4 / 5, 1.16, 1 / 1.16, 2);
    assertEllipseAxes(bodies[1].transform, -4 / 5, 3 / 5, 1.16, 1 / 1.16, 2);
    for (const body of bodies.slice(2)) assert.deepEqual(body.transform, [2, 0, 0, 2, 0, 0]);
    assert.deepEqual(canvas.calls.transforms.at(-1), [2, 0, 0, 2, 0, 0]);
    assert.equal(JSON.stringify(simulation), before);
    renderer.dispose();
  }
});
