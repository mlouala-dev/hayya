import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, SETTING_GROUPS } from '../web/settings.js';

const initialDefaults = structuredClone(DEFAULT_SETTINGS);
const initialGroups = structuredClone(SETTING_GROUPS);
const { SETTINGS_CATEGORIES, SETTING_LABELS, SETTING_HINTS, getSettingField } =
  await import('../web/settings-layout.js');
const categoryKeys = category => [
  ...category.essential,
  ...category.sections.flatMap(section => section.keys),
];

test('presentation catalog covers all 69 user controls exactly once', () => {
  const expected = SETTING_GROUPS.flatMap(group => group.fields)
    .filter(field => !field.hidden || field.key === 'factionMode')
    .map(field => field.key);
  const actual = SETTINGS_CATEGORIES.flatMap(categoryKeys);
  assert.equal(expected.length, 69);
  assert.equal(actual.length, 69);
  assert.equal(new Set(actual).size, actual.length);
  assert.deepEqual([...actual].sort(), [...expected].sort());
  for (const key of actual) assert.ok(getSettingField(key), key);
});

test('categories are unique and essentials do not overlap advanced sections', () => {
  assert.equal(new Set(SETTINGS_CATEGORIES.map(category => category.id)).size, SETTINGS_CATEGORIES.length);
  assert.equal(SETTINGS_CATEGORIES[0].kind, 'overview');
  assert.equal(SETTINGS_CATEGORIES.at(-1).kind, 'mods');
  const expectedCounts = { population: 7, world: 11, motion: 10, life: 7, awareness: 6, style: 28 };
  for (const category of SETTINGS_CATEGORIES) {
    assert.ok(category.title && category.description && category.icon);
    const advanced = category.sections.flatMap(section => section.keys);
    assert.ok(category.essential.every(key => !advanced.includes(key)), category.id);
    for (const section of category.sections) assert.ok(section.title && section.keys.length);
    if (category.id in expectedCounts) assert.equal(categoryKeys(category).length, expectedCounts[category.id]);
  }
  assert.equal(SETTINGS_CATEGORIES.find(category => category.id === 'style').essential.length, 6);
  assert.equal(SETTINGS_CATEGORIES.find(category => category.id === 'life').essential.length, 3);
});

test('presentation exposes faction mode without exposing stored light palettes', () => {
  const original = SETTING_GROUPS.flatMap(group => group.fields).find(field => field.key === 'factionMode');
  const mode = getSettingField('factionMode');
  assert.equal(original.hidden, true);
  assert.equal(mode.hidden, false);
  assert.equal(mode.type, 'boolean');
  for (const key of ['lightBackgroundColor', 'lightIslandColor', 'lightLevelColors', 'lightFactionColors', 'wallpaperSpeed', 'unknown']) {
    assert.equal(getSettingField(key), undefined, key);
  }
  mode.label = 'Temporary caller label';
  assert.equal(getSettingField('factionMode').label, 'Faction mode');
});

test('labels and concise hints refer only to known controls and preserve descriptor help', () => {
  const keys = SETTINGS_CATEGORIES.flatMap(categoryKeys);
  assert.deepEqual(Object.keys(SETTING_LABELS).sort(), [...keys].sort());
  for (const [key, label] of Object.entries(SETTING_LABELS)) {
    assert.ok(typeof label === 'string' && label.trim());
    assert.equal(getSettingField(key).label, label);
  }
  for (const [key, hint] of Object.entries(SETTING_HINTS)) {
    assert.ok(keys.includes(key), key);
    assert.ok(typeof hint === 'string' && hint.trim());
  }
  const original = SETTING_GROUPS.flatMap(group => group.fields).find(field => field.key === 'combatFailChance');
  const presented = getSettingField(original.key);
  assert.equal(presented.label, 'Weaker cell win chance');
  assert.equal(presented.help, original.help);
  assert.equal(presented.min, original.min);
  assert.equal(presented.max, original.max);
});

test('loading and reading the catalog leave defaults and validation schema unchanged', () => {
  for (const category of SETTINGS_CATEGORIES) for (const key of categoryKeys(category)) getSettingField(key);
  assert.deepEqual(DEFAULT_SETTINGS, initialDefaults);
  assert.deepEqual(SETTING_GROUPS, initialGroups);
});
