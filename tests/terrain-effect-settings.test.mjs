import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SETTINGS, SETTING_GROUPS, normalizeSettings } from '../web/settings.js';
import { Simulation } from '../web/sim.js';

const defaults = {
  walkableInnerShadow: 0.2,
  terrainInnerShadow: 0.3,
  sceneGradient: 0.15,
  sceneGradientLightColor: '#fff1d6',
  sceneGradientDarkColor: '#182743',
};

test('terrain shading settings expose independent controls and compatible defaults', () => {
  const fields = SETTING_GROUPS.find(group => group.title === 'Environment').fields;
  const source = { baseSpeed: 63, islandOpacity: 0.55, backgroundColor: '#102030', lightIslandColor: '#c0b090' };
  const settings = normalizeSettings(source);
  for (const [key, value] of Object.entries(defaults)) {
    assert.equal(DEFAULT_SETTINGS[key], value);
    assert.equal(settings[key], value, 'older settings receive the new visual defaults');
    assert.equal(fields.filter(field => field.key === key).length, 1);
  }
  for (const key of ['walkableInnerShadow', 'terrainInnerShadow', 'sceneGradient']) {
    const field = fields.find(field => field.key === key);
    assert.deepEqual([field.type, field.min, field.max, field.step], ['number', 0, key === 'sceneGradient' ? 1 : 0.6, 0.01]);
  }
  for (const [key, value] of Object.entries(source)) assert.equal(settings[key], value);
  assert.deepEqual(source, { baseSpeed: 63, islandOpacity: 0.55, backgroundColor: '#102030', lightIslandColor: '#c0b090' });
});

test('terrain shading controls retain explicit zero, validate imports and survive JSON in both themes', () => {
  for (const colorMode of ['dark', 'light']) {
    const source = { colorMode, walkableInnerShadow: 0, terrainInnerShadow: 0.42, sceneGradient: 0,
      sceneGradientLightColor: '#edcbaa', sceneGradientDarkColor: '#123456' };
    const settings = normalizeSettings(source);
    assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(settings))), settings);
    for (const [key, value] of Object.entries(source)) assert.equal(settings[key], value);
  }
  const bounded = normalizeSettings({ walkableInnerShadow: -1, terrainInnerShadow: 5, sceneGradient: 2 });
  assert.deepEqual([bounded.walkableInnerShadow, bounded.terrainInnerShadow, bounded.sceneGradient], [0, 0.6, 1]);
  for (const bad of [null, '0.3', NaN, Infinity, -Infinity, {}, [], false]) {
    const settings = normalizeSettings(Object.fromEntries(Object.keys(defaults).map(key => [key, bad])));
    for (const [key, value] of Object.entries(defaults)) assert.equal(settings[key], value);
  }
});

function world(factionMode) {
  let seed = 2107, draws = 0;
  const random = () => { draws++; seed = Math.imul(seed, 1664525) + 1013904223 | 0; return (seed >>> 0) / 4294967296; };
  return { sim: new Simulation(1200, 800, { ...DEFAULT_SETTINGS, minimumWalkableDesktop: 100,
    minimumWalkableMobile: 100, factionMode, initialCells: 2, maxCells: 20, autoRestart: false }, random), draws: () => draws };
}

function physicalState(sim) {
  return {
    time: sim.time, radiusScale: sim.radiusScale, stats: { ...sim.stats }, contacts: [...sim.contacts.keys()],
    cells: sim.cells.map(cell => ({ id: cell.id, x: cell.x, y: cell.y, angle: cell.angle, level: cell.level,
      radius: cell.radius, naturalRadius: cell.naturalRadius, speed: cell.speed, vision: cell.vision,
      cooldown: cell.cooldown, bornAt: cell.bornAt, generation: cell.generation, eaten: cell.eaten,
      experience: cell.experience, state: cell.state, targetId: cell.targetId,
      tail: cell.tail.map(point => ({ x: point.x, y: point.y })),
      memory: cell.memory.map(mark => ({ x: mark.x, y: mark.y, level: mark.level, sourceId: mark.sourceId, seenAt: mark.seenAt })) })),
  };
}

test('terrain effect edits preserve normal and faction physics, environment and seeded future movement', () => {
  for (const factionMode of [false, true]) {
    const baseline = world(factionMode), changed = world(factionMode);
    for (let tick = 0; tick < 12; tick++) { baseline.sim.step(1 / 60); changed.sim.step(1 / 60); }
    const before = physicalState(changed.sim), environment = changed.sim.environment;
    const histories = changed.sim.cells.map(cell => [cell.tail, cell.memory]);
    const diagnostics = { ...changed.sim.diagnostics }, draws = changed.draws();
    for (const effects of [
      { walkableInnerShadow: 0, terrainInnerShadow: 0, sceneGradient: 0 },
      { walkableInnerShadow: 0.6, terrainInnerShadow: 0.6, sceneGradient: 1,
        sceneGradientLightColor: '#ffeedd', sceneGradientDarkColor: '#102030' },
    ]) {
      changed.sim.applySettings({ ...changed.sim.settings, ...effects });
      assert.deepEqual(physicalState(changed.sim), before);
      assert.equal(changed.sim.environment, environment);
      assert.deepEqual(changed.sim.cells.map(cell => [cell.tail, cell.memory]), histories);
      assert.deepEqual(changed.sim.diagnostics, diagnostics);
      assert.equal(changed.draws(), draws);
    }
    for (let tick = 0; tick < 90; tick++) {
      baseline.sim.step(1 / 60); changed.sim.step(1 / 60);
      assert.deepEqual(physicalState(changed.sim), physicalState(baseline.sim));
    }
    assert.equal(changed.draws(), baseline.draws());
  }
});
