import test from 'node:test';
import assert from 'node:assert/strict';
import { CanvasRenderer } from '../web/renderer.js';
import { normalizeSettings } from '../web/settings.js';

function fixture(shared = { creates: 0 }) {
  const draws = [], state = { globalAlpha: 1, globalCompositeOperation: 'source-over' };
  const ctx = new Proxy(state, { get(target, key) {
    if (key === 'drawImage') return (...args) => draws.push({ args, alpha: target.globalAlpha, blend: target.globalCompositeOperation });
    if (key === 'createRadialGradient' || key === 'createLinearGradient') return () => ({ addColorStop() {} });
    if (key === 'createImageData') return (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });
    if (key === 'createPattern') return () => ({});
    return target[key] ?? (() => {});
  } });
  const canvas = { width: 1, height: 1, draws, getContext: () => ctx, shared };
  canvas.ownerDocument = { createElement() { shared.creates++; return fixture(shared); } };
  return canvas;
}
const profile = { name: 'high', tailPoints: 24, opacityBands: 8, mindmapHz: 15 };
const environment = () => ({ version: 1, obstacles: [{ kind: 'island', points: [
  { x: 250, y: 150 }, { x: 550, y: 150 }, { x: 550, y: 450 }, { x: 250, y: 450 },
] }] });
const settings = edits => normalizeSettings({ gridOpacity: 0, vignette: 0, ...edits });
const world = () => ({ cells: [], corpses: [], birthEchoes: [], deathEvents: [], time: 100, environment: environment() });

test('static interior shading is baked once for both procedural terrain and mod textures', () => {
  for (const useMod of [false, true]) {
    const canvas = fixture(), renderer = new CanvasRenderer(canvas), simulation = world(), appearance = settings();
    renderer.resize({ width: 800, height: 600, dpr: 1 });
    if (useMod) {
      const image = fixture(); image.width = image.height = 8;
      renderer.setMod({ manifest: { options: { tileSize: 64, borderWidth: 0, orientation: 'full', tailDirection: 'left-right' } },
        levels: Array.from({ length: 10 }, () => ({ image, mask: null, tail: null })),
        terrain: { filler: image, playground: image, border: null }, pixelBytes: 256 });
    }
    const before = JSON.stringify(simulation);
    const first = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: 0 }) };
    assert.equal(first.terrainShadeBuilds, 1);
    assert.equal(first.sceneGradientBuilds, 1);
    assert.equal(first.mainDrawCalls, 2, 'background plus one scene-wide gradient');
    assert.ok(first.terrainShadeBytes > 0 && first.sceneGradientBytes > 0);
    const creates = canvas.shared.creates, background = renderer.background.canvas, shade = renderer.terrainShading.canvas;
    for (let frame = 1; frame <= 10; frame++) {
      const warm = renderer.render({ simulation, settings: appearance, profile, nowMs: frame * 16 });
      assert.equal(warm.environmentBuilds, 0);
      assert.equal(warm.terrainShadeBuilds, 0);
      assert.equal(warm.sceneGradientBuilds, 0);
      assert.equal(warm.cacheDrawCalls, 0);
      assert.equal(warm.mainDrawCalls, 2);
      assert.equal(warm.cacheBytes, first.cacheBytes);
    }
    assert.equal(canvas.shared.creates, creates);
    assert.equal(renderer.background.canvas, background);
    assert.equal(renderer.terrainShading.canvas, shade);
    assert.equal(canvas.draws.at(-1).blend, 'soft-light');
    assert.equal(canvas.draws.at(-1).alpha, 0.15);
    assert.equal(JSON.stringify(simulation), before);
    renderer.dispose();
    assert.equal(shade.width, 0);
    assert.equal(renderer.terrainShading.bytes, 0);
    assert.equal(renderer.sceneGradient, null);
  }
});

test('strength, tint and DPR edits invalidate only their visual resources and disabling releases effects', () => {
  const canvas = fixture(), renderer = new CanvasRenderer(canvas), simulation = world();
  let appearance = settings();
  renderer.resize({ width: 800, height: 600, dpr: 1 });
  const draw = () => ({ ...renderer.render({ simulation, settings: appearance, profile, nowMs: 0 }) });
  draw();
  const geometryBuilds = renderer.terrainShading.geometryBuilds;
  const shade = renderer.terrainShading.canvas, background = renderer.background.canvas;
  const gradient = renderer.sceneGradient.canvas, physicalBefore = JSON.stringify(simulation);
  appearance = settings({ sceneGradient: 0.45 });
  const strength = draw();
  assert.equal(strength.environmentBuilds, 0);
  assert.equal(strength.sceneGradientBuilds, 0);
  assert.equal(renderer.background.canvas, background);
  assert.equal(renderer.sceneGradient.canvas, gradient);
  assert.equal(canvas.draws.at(-1).alpha, 0.45);
  appearance = settings({ sceneGradient: 0.45, sceneGradientLightColor: '#d5ecff' });
  assert.equal(draw().sceneGradientBuilds, 1);
  assert.equal(renderer.background.canvas, background);
  appearance = settings({ walkableInnerShadow: 0.4, terrainInnerShadow: 0.5 });
  const shadows = draw();
  assert.equal(shadows.terrainShadeBuilds, 1);
  assert.equal(renderer.terrainShading.canvas, shade);
  assert.equal(renderer.terrainShading.geometryBuilds, geometryBuilds, 'opacity changes reuse geometry');
  renderer.resize({ width: 800, height: 600, dpr: 2 });
  const density = draw();
  assert.equal(density.terrainShadeBuilds, 0, 'DPR changes reuse the logical shading mask');
  assert.equal(density.sceneGradientBuilds, 0);
  assert.equal(renderer.terrainShading.geometryBuilds, geometryBuilds);
  assert.equal(JSON.stringify(simulation), physicalBefore);
  appearance = settings({ walkableInnerShadow: 0, terrainInnerShadow: 0, sceneGradient: 0 });
  const disabled = draw();
  assert.equal(disabled.mainDrawCalls, 1);
  assert.equal(disabled.terrainShadeBytes, 0);
  assert.equal(disabled.sceneGradientBytes, 0);
  assert.equal(renderer.sceneGradient, null);
  renderer.dispose();
});
