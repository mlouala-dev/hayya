import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SETTINGS, SETTING_GROUPS, normalizeSettings } from '../web/settings.js';
import { Simulation } from '../web/sim.js';

const invalidNumbers = [undefined, null, '12', NaN, Infinity, -Infinity, {}, [], false];

test('glow defaults and Appearance controls expose independent opacity and radius values', () => {
  assert.equal(DEFAULT_SETTINGS.glowIntensity, 0.15);
  assert.equal(DEFAULT_SETTINGS.glowRadius, 25);
  assert.equal(Object.hasOwn(DEFAULT_SETTINGS, 'glow'), false);
  const fields = SETTING_GROUPS.find(group => group.title === 'Appearance').fields;
  assert.equal(fields.some(field => field.key === 'glow'), false);
  for (const [key, label, min, max, step] of [
    ['glowIntensity', 'Glow intensity', 0, 1, 0.05],
    ['glowRadius', 'Glow radius', 0, 40, 1],
  ]) {
    const matching = fields.filter(field => field.key === key);
    assert.equal(matching.length, 1);
    assert.deepEqual([matching[0].label, matching[0].type, matching[0].min, matching[0].max, matching[0].step],
      [label, 'number', min, max, step]);
  }
});

test('legacy glow migrates to radius without changing its appearance or reviving a disabled halo', () => {
  for (const [legacy, expected] of [[0, 0], [2.5, 2.5], [12, 12], [39.75, 39.75], [-10, 0], [100, 40]]) {
    const settings = normalizeSettings({ glow: legacy });
    assert.equal(settings.glowRadius, expected);
    assert.equal(settings.glowIntensity, 1);
    assert.equal(Object.hasOwn(settings, 'glow'), false);
  }
});

test('a finite canonical radius wins over the legacy key, including zero and bounded values', () => {
  for (const [canonical, expected] of [[0, 0], [8.25, 8.25], [40, 40], [-5, 0], [80, 40]]) {
    const settings = normalizeSettings({ glowRadius: canonical, glowIntensity: 0.35, glow: 30 });
    assert.equal(settings.glowRadius, expected);
    assert.equal(settings.glowIntensity, 0.35);
    assert.equal(Object.hasOwn(settings, 'glow'), false);
  }
});

test('malformed canonical glow values fall back safely while finite legacy radius remains usable', () => {
  for (const invalid of invalidNumbers) {
    const source = { glowRadius: invalid, glowIntensity: invalid, glow: 7.5 };
    const settings = normalizeSettings(source);
    assert.equal(settings.glowRadius, 7.5);
    assert.equal(settings.glowIntensity, 1);
    assert.equal(source.glowRadius, invalid);
    assert.equal(source.glowIntensity, invalid);
    assert.equal(source.glow, 7.5);
    const fallback = normalizeSettings({ glowRadius: invalid, glowIntensity: invalid, glow: invalid });
    assert.equal(fallback.glowRadius, 25);
    assert.equal(fallback.glowIntensity, 0.15);
  }
  for (const source of [null, [], 'invalid', 42]) {
    const settings = normalizeSettings(source);
    assert.equal(settings.glowRadius, 25);
    assert.equal(settings.glowIntensity, 0.15);
  }
});

test('glow intensity and radius clamp independently and retain separate zero settings', () => {
  for (const [intensity, radius, expectedIntensity, expectedRadius] of [
    [0, 40, 0, 40], [1, 0, 1, 0], [0.45, 23.5, 0.45, 23.5],
    [-1, 18, 0, 18], [5, 18, 1, 18], [0.6, -1, 0.6, 0], [0.6, 80, 0.6, 40],
  ]) {
    const result = normalizeSettings({ glowIntensity: intensity, glowRadius: radius });
    assert.deepEqual([result.glowIntensity, result.glowRadius], [expectedIntensity, expectedRadius]);
  }
});

test('glow migration is idempotent through JSON export and preserves source and factory settings', () => {
  const source = { glow: 27.5, glowIntensity: 0, cellOpacity: 0.6, tailOpacity: 0.3, levelColors: ['#123456'] };
  const before = JSON.stringify(source);
  const normalized = normalizeSettings(source);
  const exported = JSON.parse(JSON.stringify(normalized));
  assert.equal(Object.hasOwn(exported, 'glow'), false);
  assert.deepEqual([exported.glowRadius, exported.glowIntensity, exported.cellOpacity, exported.tailOpacity], [27.5, 0, 0.6, 0.3]);
  assert.equal(exported.levelColors[0], '#123456');
  assert.deepEqual(normalizeSettings(exported), normalized);
  assert.deepEqual(normalizeSettings(normalized), normalized);
  assert.equal(JSON.stringify(source), before);
  const fresh = normalizeSettings();
  assert.deepEqual([fresh.glowRadius, fresh.glowIntensity], [25, 0.15]);
  assert.notEqual(fresh.levelColors, DEFAULT_SETTINGS.levelColors);
  assert.notEqual(fresh.factionColors, DEFAULT_SETTINGS.factionColors);
  fresh.levelColors[0] = '#ffffff';
  assert.equal(DEFAULT_SETTINGS.levelColors[0], '#ac53cc');
});

function world() {
  let seed = 42, draws = 0;
  const random = () => {
    draws++;
    seed = Math.imul(seed, 1664525) + 1013904223 | 0;
    return (seed >>> 0) / 4294967296;
  };
  const sim = new Simulation(1200, 800, {
    ...DEFAULT_SETTINGS, minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    initialCells: 2, maxCells: 20, autoRestart: false,
  }, random);
  return { sim, draws: () => draws };
}

function physicalState(sim) {
  return {
    time: sim.time,
    stats: { ...sim.stats },
    radiusScale: sim.radiusScale,
    contacts: [...sim.contacts.keys()],
    cells: sim.cells.map(cell => ({
      id: cell.id, x: cell.x, y: cell.y, angle: cell.angle, level: cell.level,
      radius: cell.radius, naturalRadius: cell.naturalRadius, speed: cell.speed, vision: cell.vision,
      cooldown: cell.cooldown, bornAt: cell.bornAt, generation: cell.generation,
      eaten: cell.eaten, experience: cell.experience, state: cell.state, targetId: cell.targetId,
      tail: cell.tail.map(point => ({ x: point.x, y: point.y })),
      memory: cell.memory.map(mark => ({ x: mark.x, y: mark.y, level: mark.level, sourceId: mark.sourceId, seenAt: mark.seenAt })),
    })),
  };
}

test('applying either glow control preserves current physics and future seeded trajectories', () => {
  const baseline = world(), variant = world();
  for (let tick = 0; tick < 12; tick++) { baseline.sim.step(1 / 60); variant.sim.step(1 / 60); }
  const before = physicalState(variant.sim), environment = variant.sim.environment;
  const histories = variant.sim.cells.map(cell => [cell.tail, cell.memory]);
  const diagnostics = { ...variant.sim.diagnostics }, draws = variant.draws();
  for (const [glowIntensity, glowRadius] of [[0, 40], [0.25, 0], [1, 12], [0.75, 28]]) {
    variant.sim.applySettings({ ...variant.sim.settings, glowIntensity, glowRadius });
    assert.deepEqual(physicalState(variant.sim), before);
    assert.equal(variant.sim.environment, environment);
    assert.deepEqual(variant.sim.cells.map(cell => [cell.tail, cell.memory]), histories);
    assert.deepEqual(variant.sim.diagnostics, diagnostics);
    assert.equal(variant.draws(), draws, 'appearance edits must consume no physics randomness');
  }
  for (let tick = 0; tick < 120; tick++) {
    baseline.sim.step(1 / 60); variant.sim.step(1 / 60);
    assert.deepEqual(physicalState(variant.sim), physicalState(baseline.sim));
  }
  assert.equal(variant.draws(), baseline.draws());
});
