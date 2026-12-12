import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SETTINGS,
  SETTING_GROUPS,
  normalizeSettings,
  isMobileEnvironment,
} from "../web/settings.js";

test("environment defaults and editable ranges preserve the requested free area", () => {
  const fields = SETTING_GROUPS.find(
    (group) => group.title === "Environment",
  ).fields;
  for (const [key, value] of [
    ["minimumWalkableDesktop", 65],
    ["minimumWalkableMobile", 80],
    ["islandOpacity", 0.78],
    ["islandColor", "#302337"],
  ]) {
    assert.equal(DEFAULT_SETTINGS[key], value);
    assert.ok(fields.some((field) => field.key === key));
  }
  for (const key of ["minimumWalkableDesktop", "minimumWalkableMobile"]) {
    const field = fields.find((field) => field.key === key);
    assert.deepEqual([field.min, field.max, field.step], [50, 100, 1]);
  }
  const opacity = fields.find((field) => field.key === "islandOpacity");
  assert.deepEqual([opacity.min, opacity.max, opacity.step], [0.2, 1, 0.05]);
});

test("environment settings survive serialization and validate invalid imports", () => {
  const expected = {
    minimumWalkableDesktop: 72,
    minimumWalkableMobile: 95,
    islandOpacity: 0.55,
    islandColor: "#453456",
  };
  const normalized = normalizeSettings(expected);
  const persisted = normalizeSettings(JSON.parse(JSON.stringify(normalized)));
  for (const [key, value] of Object.entries(expected))
    assert.equal(persisted[key], value);
  const bounded = normalizeSettings({
    minimumWalkableDesktop: 1,
    minimumWalkableMobile: 999,
    islandOpacity: -2,
    islandColor: "bad",
  });
  assert.equal(bounded.minimumWalkableDesktop, 50);
  assert.equal(bounded.minimumWalkableMobile, 100);
  assert.equal(bounded.islandOpacity, 0.2);
  assert.equal(bounded.islandColor, DEFAULT_SETTINGS.islandColor);
  assert.equal(
    normalizeSettings({ minimumWalkableDesktop: 65.6 }).minimumWalkableDesktop,
    66,
  );
  const malformed = normalizeSettings({
    minimumWalkableDesktop: NaN,
    minimumWalkableMobile: "80",
    islandOpacity: Infinity,
  });
  assert.equal(malformed.minimumWalkableDesktop, 65);
  assert.equal(malformed.minimumWalkableMobile, 80);
  assert.equal(malformed.islandOpacity, 0.78);
});

test("mobile environment detection supports Android hosts, phones and touch tablets without using window width", () => {
  const desktop = {
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    maxTouchPoints: 0,
    coarsePointer: false,
  };
  assert.equal(isMobileEnvironment(desktop), false);
  assert.equal(isMobileEnvironment({ ...desktop, width: 320 }), false);
  assert.equal(
    isMobileEnvironment({ ...desktop, maxTouchPoints: 10 }),
    false,
    "a touch laptop with a precise primary pointer remains desktop",
  );
  assert.equal(isMobileEnvironment({ ...desktop, native: "android" }), true);
  assert.equal(
    isMobileEnvironment({ ...desktop, userAgentMobile: true }),
    true,
  );
  assert.equal(
    isMobileEnvironment({
      userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)",
    }),
    true,
  );
  assert.equal(
    isMobileEnvironment({
      userAgent: "Mozilla/5.0 (Linux; Android 15; Tablet)",
    }),
    true,
  );
  assert.equal(
    isMobileEnvironment({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)",
      maxTouchPoints: 5,
      coarsePointer: true,
    }),
    true,
    "iPad desktop UA is recognized through touch and coarse pointer",
  );
});
