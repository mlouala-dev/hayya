import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, SETTING_GROUPS, normalizeSettings } from '../web/settings.js';
import { DEFAULT_FACTION_COLORS } from '../web/factions.js';

test('faction settings default to two teams and preserve normal mode for existing settings', () => {
  assert.equal(DEFAULT_SETTINGS.factionMode, false);
  assert.equal(DEFAULT_SETTINGS.factionCount, 2);
  assert.deepEqual(DEFAULT_SETTINGS.factionColors, DEFAULT_FACTION_COLORS);
  assert.equal(DEFAULT_SETTINGS.factionColors.length, 8);
  const legacy = normalizeSettings({ initialCells: 12, maxCells: 15, baseSpeed: 70 });
  assert.equal(legacy.factionMode, false);
  assert.equal(legacy.factionCount, 2);
  assert.equal(legacy.initialCells, 12);
  assert.equal(legacy.maxCells, 15);
  assert.equal(legacy.baseSpeed, 70);
  assert.notEqual(legacy.factionColors, DEFAULT_SETTINGS.factionColors);
});

test('faction count is editable from two through eight and malformed imports use defaults', () => {
  const fields = SETTING_GROUPS.flatMap(group => group.fields);
  const count = fields.find(field => field.key === 'factionCount');
  assert.deepEqual([count.min, count.max, count.step], [2, 8, 1]);
  assert.equal(count.label, 'Number of factions');
  assert.equal(fields.find(field => field.key === 'factionMode').hidden, true);
  assert.equal(fields.find(field => field.key === 'factionColors').type, 'colors');
  assert.equal(normalizeSettings({ factionCount: 1 }).factionCount, 2);
  assert.equal(normalizeSettings({ factionCount: 100 }).factionCount, 8);
  assert.equal(normalizeSettings({ factionCount: 3.6 }).factionCount, 4);
  for (const factionCount of [null, '4', NaN, Infinity])
    assert.equal(normalizeSettings({ factionCount }).factionCount, 2);
  for (const factionMode of [null, 'true', 1])
    assert.equal(normalizeSettings({ factionMode }).factionMode, false);
});

test('active factions reserve room for the configured founders per team while normal caps remain intact', () => {
  for (const factionCount of [2, 4, 8]) for (const initialCells of [1, 2, 7]) {
    const active = normalizeSettings({ factionMode: true, factionCount, initialCells, maxCells: 2 });
    assert.equal(active.initialCells, initialCells);
    assert.equal(active.maxCells, Math.max(2, factionCount * initialCells));
    assert.equal(normalizeSettings({ factionMode: false, factionCount, maxCells: 2 }).maxCells, 2);
  }
  assert.equal(normalizeSettings({ factionMode: true, factionCount: 8, maxCells: 99 }).maxCells, 99);
});

test('per-faction starting counts fit the absolute population ceiling and survive settings round trips', () => {
  for (const factionCount of [2, 3, 4, 5, 6, 7, 8]) {
    const source = { factionMode: true, factionCount, initialCells: 80, maxCells: 2 };
    const normalized = normalizeSettings(source);
    const expected = Math.min(80, Math.floor(400 / factionCount));
    assert.equal(normalized.initialCells, expected);
    assert.equal(normalized.maxCells, expected * factionCount);
    assert.ok(normalized.maxCells <= 400);
    assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(normalized))), normalized);
    assert.deepEqual(source, { factionMode: true, factionCount, initialCells: 80, maxCells: 2 });
  }
  const normal = normalizeSettings({ factionMode: false, factionCount: 8, initialCells: 80, maxCells: 20 });
  assert.equal(normal.initialCells, 20); assert.equal(normal.maxCells, 20);
});

test('faction mode, count and eight custom colors round-trip without mutating defaults or input', () => {
  const colors = ['#103050', '#a02030', '#305040', '#c08030', '#704080', '#40a0b0', '#b05080', '#909020'];
  const source = { factionMode: true, factionCount: 6, factionColors: colors, maxCells: 70 };
  const before = JSON.stringify(source);
  const normalized = normalizeSettings(source);
  assert.deepEqual(normalizeSettings(JSON.parse(JSON.stringify(normalized))), normalized);
  assert.deepEqual(normalized.factionColors, colors);
  normalized.factionColors[0] = '#ffffff';
  assert.equal(JSON.stringify(source), before);
  assert.deepEqual(DEFAULT_SETTINGS.factionColors, DEFAULT_FACTION_COLORS);
  assert.notEqual(DEFAULT_SETTINGS.factionColors[0], '#ffffff');
});

test('invalid faction colors fall back independently and ignore extra imported palette entries', () => {
  const normalized = normalizeSettings({ factionColors: ['#123456', 'invalid', null, '#abcdef', '#fff', 'red', 12, '#FEDCBA', '#000000'] });
  assert.equal(normalized.factionColors.length, 8);
  assert.equal(normalized.factionColors[0], '#123456');
  assert.equal(normalized.factionColors[3], '#abcdef');
  assert.equal(normalized.factionColors[7], '#FEDCBA');
  for (const index of [1, 2, 4, 5, 6])
    assert.equal(normalized.factionColors[index], DEFAULT_SETTINGS.factionColors[index]);
  assert.deepEqual(normalizeSettings({ factionColors: 'bad' }).factionColors, DEFAULT_SETTINGS.factionColors);
  assert.deepEqual(normalized.levelColors, DEFAULT_SETTINGS.levelColors);
});
