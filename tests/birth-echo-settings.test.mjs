import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SETTINGS,
  SETTING_GROUPS,
  normalizeSettings,
} from "../web/settings.js";

test("birth echo defaults and Appearance controls expose the requested visual ranges", () => {
  assert.equal(DEFAULT_SETTINGS.showBirthEchoes, true);
  assert.equal(DEFAULT_SETTINGS.birthEchoDuration, 5);
  assert.equal(DEFAULT_SETTINGS.birthEchoOpacity, 0.65);
  assert.equal(DEFAULT_SETTINGS.birthEchoSize, 5);
  const fields = SETTING_GROUPS.find(
    (group) => group.title === "Appearance",
  ).fields;
  assert.equal(
    fields.find((field) => field.key === "showBirthEchoes").type,
    "boolean",
  );
  for (const [key, expected] of [
    ["birthEchoDuration", [0.5, 20, 0.5]],
    ["birthEchoOpacity", [0, 1, 0.05]],
    ["birthEchoSize", [2, 10, 0.5]],
  ]) {
    const field = fields.find((field) => field.key === key);
    assert.deepEqual([field.min, field.max, field.step], expected);
  }
});

test("birth echo options survive serialization, including hidden and transparent echoes", () => {
  const expected = {
    showBirthEchoes: false,
    birthEchoDuration: 12.5,
    birthEchoOpacity: 0,
    birthEchoSize: 8.5,
  };
  const settings = normalizeSettings(JSON.parse(JSON.stringify(expected)));
  for (const [key, value] of Object.entries(expected))
    assert.equal(settings[key], value);
  assert.equal(
    settings.reproductionCooldown,
    DEFAULT_SETTINGS.reproductionCooldown,
  );
  assert.deepEqual(settings.levelColors, DEFAULT_SETTINGS.levelColors);
});

test("malformed birth echo options use defaults and finite values stay bounded", () => {
  const invalid = normalizeSettings({
    showBirthEchoes: "false",
    birthEchoDuration: NaN,
    birthEchoOpacity: Infinity,
    birthEchoSize: null,
  });
  for (const key of [
    "showBirthEchoes",
    "birthEchoDuration",
    "birthEchoOpacity",
    "birthEchoSize",
  ])
    assert.equal(invalid[key], DEFAULT_SETTINGS[key]);
  const low = normalizeSettings({
    birthEchoDuration: -1,
    birthEchoOpacity: -1,
    birthEchoSize: -1,
  });
  assert.deepEqual(
    [low.birthEchoDuration, low.birthEchoOpacity, low.birthEchoSize],
    [0.5, 0, 2],
  );
  const high = normalizeSettings({
    birthEchoDuration: 99,
    birthEchoOpacity: 99,
    birthEchoSize: 99,
  });
  assert.deepEqual(
    [high.birthEchoDuration, high.birthEchoOpacity, high.birthEchoSize],
    [20, 1, 10],
  );
});
