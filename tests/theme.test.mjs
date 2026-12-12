import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, normalizeSettings, SETTING_GROUPS } from '../web/settings.js';
import { LIGHT_PALETTE, appearanceSettingKey, resolveAppearanceSettings } from '../web/theme.js';
import { cellColor, factionBaseColor, factionLevelColor } from '../web/factions.js';
import { Simulation } from '../web/sim.js';

test('legacy settings keep their dark palette and gain an independent light palette', () => {
  const old = { backgroundColor: '#100020', islandColor: '#453456', levelColors: ['#123456'], factionColors: ['#456789'] };
  const settings = normalizeSettings(old);
  assert.equal(settings.colorMode, 'dark');
  assert.equal(settings.backgroundColor, old.backgroundColor);
  assert.equal(settings.islandColor, old.islandColor);
  assert.equal(settings.levelColors[0], '#123456');
  assert.equal(settings.factionColors[0], '#456789');
  assert.equal(settings.lightBackgroundColor, LIGHT_PALETTE.backgroundColor);
  assert.equal(settings.lightIslandColor, LIGHT_PALETTE.islandColor);
  assert.deepEqual(settings.lightLevelColors, LIGHT_PALETTE.levelColors);
  assert.deepEqual(settings.lightFactionColors, LIGHT_PALETTE.factionColors);
  settings.lightLevelColors[0] = '#ffffff';
  assert.equal(DEFAULT_SETTINGS.lightLevelColors[0], LIGHT_PALETTE.levelColors[0]);
  assert.notEqual(normalizeSettings().lightLevelColors[0], '#ffffff');
  const selector = SETTING_GROUPS.flatMap(group => group.fields).find(field => field.key === 'colorMode');
  assert.deepEqual(selector.options.map(option => option.value), ['dark', 'light']);
});

test('both theme palettes survive JSON round trips and invalid light colors fall back individually', () => {
  const settings = normalizeSettings({ colorMode: 'light', backgroundColor: '#120a18', lightBackgroundColor: '#faf4e5',
    lightIslandColor: '#bcaea0', lightLevelColors: ['#234567', null, 'red', '#12345678'], lightFactionColors: ['#782345'] });
  assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(settings))), settings);
  assert.equal(settings.backgroundColor, '#120a18');
  assert.equal(settings.lightBackgroundColor, '#faf4e5');
  assert.equal(settings.lightIslandColor, '#bcaea0');
  assert.equal(settings.lightLevelColors[0], '#234567');
  assert.deepEqual(settings.lightLevelColors.slice(1), LIGHT_PALETTE.levelColors.slice(1));
  assert.equal(settings.lightFactionColors[0], '#782345');
  for (const value of [null, true, 'system', {}, [], 1]) {
    const invalid = normalizeSettings({ colorMode: value, lightBackgroundColor: value, lightIslandColor: value });
    assert.equal(invalid.colorMode, 'dark');
    assert.equal(invalid.lightBackgroundColor, LIGHT_PALETTE.backgroundColor);
    assert.equal(invalid.lightIslandColor, LIGHT_PALETTE.islandColor);
  }
});

test('active appearance resolution and color helpers use the same palette without changing saved values', () => {
  const settings = normalizeSettings({ colorMode: 'light', lightBackgroundColor: '#fff4e4', lightIslandColor: '#b7a99d',
    lightLevelColors: ['#234567'], lightFactionColors: ['#782345'] });
  const before = JSON.stringify(settings), visual = resolveAppearanceSettings(settings);
  assert.equal(visual.backgroundColor, '#fff4e4');
  assert.equal(visual.islandColor, '#b7a99d');
  assert.equal(visual.levelColors, settings.lightLevelColors);
  assert.equal(visual.factionColors, settings.lightFactionColors);
  for (const key of ['backgroundColor', 'islandColor', 'levelColors', 'factionColors'])
    assert.equal(appearanceSettingKey(key, settings), `light${key[0].toUpperCase()}${key.slice(1)}`);
  assert.equal(appearanceSettingKey('glowRadius', settings), 'glowRadius');
  assert.equal(cellColor({ level: 1 }, settings), '#234567');
  assert.equal(factionBaseColor(0, settings), '#782345');
  assert.equal(factionLevelColor(0, 10, settings), '#782345');
  assert.equal(cellColor({ level: 10, factionId: 0 }, { ...settings, factionMode: true }), '#782345');
  assert.equal(JSON.stringify(settings), before);
  const dark = normalizeSettings({ ...settings, colorMode: 'dark' });
  assert.equal(resolveAppearanceSettings(dark), dark);
  assert.equal(appearanceSettingKey('levelColors', dark), 'levelColors');
  assert.equal(cellColor({ level: 1 }, dark), DEFAULT_SETTINGS.levelColors[0]);
});

const rgb = hex => [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16));
const luminance = channels => channels.map(channel => {
  const v = channel / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);

test('default daylight core colors remain distinct from ivory at normal opacity across all levels and factions', () => {
  const settings = normalizeSettings({ colorMode: 'light' }), background = rgb(settings.lightBackgroundColor);
  const bg = luminance(background);
  const contrast = color => {
    const fg = luminance(rgb(color).map((channel, i) => channel * settings.cellOpacity + background[i] * (1 - settings.cellOpacity)));
    return (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05);
  };
  assert.equal(new Set(settings.lightLevelColors).size, 10);
  assert.equal(new Set(settings.lightFactionColors).size, 8);
  for (let level = 1; level <= 10; level++) {
    assert.ok(contrast(cellColor({ level }, settings)) >= 3, `level ${level} core must be visible`);
    for (let factionId = 0; factionId < 8; factionId++) {
      const color = factionLevelColor(factionId, level, settings);
      assert.ok(contrast(color) >= 3, `faction ${factionId}, level ${level} core must be visible`);
      if (level > 1) assert.ok(luminance(rgb(color)) > luminance(rgb(factionLevelColor(factionId, level - 1, settings))),
        'higher levels must retain the faction brightness progression');
    }
  }
});

function physicalState(sim) {
  return {
    time: sim.time, stats: { ...sim.stats }, contacts: [...sim.contacts.keys()],
    cells: sim.cells.map(cell => ({ id: cell.id, factionId: cell.factionId, level: cell.level,
      x: cell.x, y: cell.y, angle: cell.angle, radius: cell.radius, speed: cell.speed, vision: cell.vision,
      cooldown: cell.cooldown, bornAt: cell.bornAt, generation: cell.generation, state: cell.state, targetId: cell.targetId,
      eaten: cell.eaten, experience: cell.experience, accelerationStart: cell.accelerationStart, accelerationEnd: cell.accelerationEnd,
      tail: cell.tail.map(point => ({ x: point.x, y: point.y })),
      memory: cell.memory.map(mark => ({ x: mark.x, y: mark.y, sourceId: mark.sourceId, seenAt: mark.seenAt })),
    })),
    deaths: sim.deathEvents.map(event => ({ ...event })),
    echoes: sim.birthEchoes.map(event => ({ ...event })),
  };
}

for (const factionMode of [false, true]) test(`theme edits preserve ${factionMode ? 'faction' : 'normal'} physics, terrain and seeded randomness`, () => {
  function world() {
    let seed = 42, draws = 0;
    const random = () => { draws++; seed = Math.imul(seed, 1664525) + 1013904223 | 0; return (seed >>> 0) / 4294967296; };
    const sim = new Simulation(1000, 700, { initialCells: 4, maxCells: 40, factionMode, restartDelay: 120 }, random);
    return { sim, draws: () => draws };
  }
  const baseline = world(), variant = world();
  const before = physicalState(variant.sim), environment = variant.sim.environment, diagnostics = { ...variant.sim.diagnostics };
  const draws = variant.draws();
  for (const colorMode of ['light', 'dark', 'light']) {
    variant.sim.applySettings({ ...variant.sim.settings, colorMode, lightBackgroundColor: '#fff6ec',
      lightIslandColor: '#b9aca1', lightLevelColors: ['#883366'], lightFactionColors: ['#336688'] });
    assert.deepEqual(physicalState(variant.sim), before);
    assert.equal(variant.sim.environment, environment);
    assert.deepEqual(variant.sim.diagnostics, diagnostics);
    assert.equal(variant.draws(), draws);
  }
  for (let tick = 0; tick < 180; tick++) {
    baseline.sim.step(1 / 60); variant.sim.step(1 / 60);
    assert.deepEqual(physicalState(variant.sim), physicalState(baseline.sim));
  }
  assert.equal(variant.draws(), baseline.draws());
});
