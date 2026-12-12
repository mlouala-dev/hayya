import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SETTINGS,
  SETTING_GROUPS,
  normalizeSavedSettings,
  normalizeSettings,
} from "../web/settings.js";

test("new and existing devices get the updated balance once", () => {
  const legacy = {
    baseRadius: 19, glowIntensity: 0.8, glowRadius: 9, maxCells: 240,
    tailLength: 8, tailPerMeal: 3, maxTailLength: 99, colorMode: "light",
  };
  for (const [mobile, baseRadius] of [[false, 5], [true, 3]]) {
    const expected = {
      baseRadius, glowIntensity: 0.15, glowRadius: 25, maxCells: 100,
      tailLength: 120, tailPerMeal: 20, maxTailLength: 360,
    };
    const migrated = normalizeSavedSettings(legacy, { mobile });
    for (const [key, value] of Object.entries(expected)) {
      assert.equal(normalizeSettings(undefined, { mobile })[key], value, key);
      assert.equal(migrated[key], value, key);
    }
    assert.equal(migrated.colorMode, "light");
    const edited = { ...migrated, ...legacy };
    assert.deepEqual(normalizeSavedSettings(JSON.parse(JSON.stringify(edited)), { mobile }), edited);
  }
  assert.equal(legacy.baseRadius, 19);
});

test("saved faction rounds fit their starting population within the migrated limit", () => {
  const saved = { factionMode: true, factionCount: 8, initialCells: 40, maxCells: 400 };
  const migrated = normalizeSavedSettings(saved);
  assert.equal(migrated.maxCells, 100);
  assert.equal(migrated.factionCount, 8);
  assert.equal(migrated.initialCells, 12);
  assert.deepEqual(normalizeSettings(migrated), migrated);
});

test("newborn maturity is canonical in defaults, controls and serialized settings", () => {
  assert.equal(DEFAULT_SETTINGS.newbornMaturityPeriod, 5);
  assert.equal(Object.hasOwn(DEFAULT_SETTINGS, "newbornKillDelay"), false);
  const field = SETTING_GROUPS.flatMap((group) => group.fields).find(
    (field) => field.key === "newbornMaturityPeriod",
  );
  assert.equal(field.label, "Newborn maturity period (s)");
  assert.equal(field.min, 0);
  assert.equal(field.max, 60);
  const migrated = normalizeSettings({ newbornKillDelay: 9 });
  assert.equal(migrated.newbornMaturityPeriod, 9);
  assert.equal(
    Object.hasOwn(JSON.parse(JSON.stringify(migrated)), "newbornKillDelay"),
    false,
  );
});

test("legacy newborn delay migrates only when the canonical value is absent or invalid", () => {
  for (const invalid of [
    undefined,
    null,
    "7",
    NaN,
    Infinity,
    -Infinity,
    {},
    [],
  ]) {
    const source = { newbornMaturityPeriod: invalid, newbornKillDelay: 7 };
    assert.equal(normalizeSettings(source).newbornMaturityPeriod, 7);
    assert.equal(source.newbornMaturityPeriod, invalid);
    assert.equal(source.newbornKillDelay, 7);
  }
  for (const valid of [0, 2.5, 10]) {
    assert.equal(
      normalizeSettings({ newbornMaturityPeriod: valid, newbornKillDelay: 40 })
        .newbornMaturityPeriod,
      valid,
    );
  }
});

test("maturity migration preserves numeric bounds and malformed-value defaults", () => {
  assert.equal(
    normalizeSettings({ newbornMaturityPeriod: -2, newbornKillDelay: 9 })
      .newbornMaturityPeriod,
    0,
  );
  assert.equal(
    normalizeSettings({ newbornMaturityPeriod: 100, newbornKillDelay: 9 })
      .newbornMaturityPeriod,
    60,
  );
  assert.equal(
    normalizeSettings({ newbornKillDelay: -2 }).newbornMaturityPeriod,
    0,
  );
  assert.equal(
    normalizeSettings({ newbornKillDelay: 100 }).newbornMaturityPeriod,
    60,
  );
  for (const source of [
    null,
    [],
    { newbornKillDelay: "9" },
    { newbornMaturityPeriod: NaN, newbornKillDelay: Infinity },
  ]) {
    assert.equal(normalizeSettings(source).newbornMaturityPeriod, 5);
  }
});
