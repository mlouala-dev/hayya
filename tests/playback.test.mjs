import test from "node:test";
import assert from "node:assert/strict";
import {
  PLAYBACK_SPEEDS,
  PLAYBACK_MAPPING,
  normalizePlaybackSpeed,
  playbackRate,
  playbackSpeedFromRate,
  stepPlaybackSpeed,
  advancePlaybackFrame,
  accumulatePlaybackTime,
  PHYSICS_STEP_SECONDS,
  MAX_PHYSICS_STEPS,
} from "../web/playback.js";

test("playback preserves the requested slow labels and rebases normal pace to old 5x", () => {
  assert.deepEqual(PLAYBACK_SPEEDS.slice(0, 5), [0.1, 0.25, 0.5, 0.75, 1]);
  assert.deepEqual(
    PLAYBACK_SPEEDS.slice(0, 5).map(playbackRate),
    [1, 2, 3, 4, 5],
  );
  assert.equal(playbackRate(), 5);
  assert.equal(playbackRate(2), 6);
  assert.equal(playbackRate(3), 7);
  assert.equal(playbackRate(20), 24);
  assert.equal(PLAYBACK_MAPPING.fastSceneRateOffset, 4);
});

test("playback steps traverse slow presets, normal pace and integer fast speeds without skipping", () => {
  let speed = 1;
  const slower = [];
  for (let index = 0; index < 6; index++) {
    speed = stepPlaybackSpeed(speed, -1);
    slower.push(speed);
  }
  assert.deepEqual(slower, [0.75, 0.5, 0.25, 0.1, 0.1, 0.1]);
  const faster = [];
  for (let index = 0; index < 6; index++) {
    speed = stepPlaybackSpeed(speed, 1);
    faster.push(speed);
  }
  assert.deepEqual(faster, [0.25, 0.5, 0.75, 1, 2, 3]);
  assert.equal(stepPlaybackSpeed(20, 1), 20);
  assert.equal(stepPlaybackSpeed(1, 0), 1);
});

test("measured playback has a continuous inverse and retains overload below the slowest preset", () => {
  for (const speed of PLAYBACK_SPEEDS)
    assert.equal(playbackSpeedFromRate(playbackRate(speed)), speed);
  assert.equal(playbackSpeedFromRate(0), 0);
  assert.equal(playbackSpeedFromRate(0.5), 0.05);
  assert.equal(playbackSpeedFromRate(2.5), 0.375);
  assert.equal(playbackSpeedFromRate(4.5), 0.875);
  assert.equal(playbackSpeedFromRate(9), 5);
  assert.equal(
    playbackSpeedFromRate(30),
    26,
    "an actual speed above the UI ceiling is not concealed",
  );
  assert.equal(playbackSpeedFromRate(NaN), 0);
});

test("invalid and out-of-range playback requests normalize to supported presets", () => {
  assert.equal(normalizePlaybackSpeed(NaN), 1);
  assert.equal(normalizePlaybackSpeed(Infinity), 1);
  assert.equal(normalizePlaybackSpeed(-5), 0.1);
  assert.equal(normalizePlaybackSpeed(99), 20);
  assert.equal(normalizePlaybackSpeed(0.48), 0.5);
});

test("CPU display-frame advancement retains all fixed substeps at the new 20x pace", () => {
  for (const [speed, expectedSteps] of [
    [0.1, 1],
    [0.75, 4],
    [1, 5],
    [20, 24],
  ]) {
    const calls = [];
    advancePlaybackFrame({ step: (seconds) => calls.push(seconds) }, speed);
    assert.equal(calls.length, expectedSteps);
    assert.ok(calls.every((seconds) => seconds === 1 / 60));
    assert.ok(
      Math.abs(
        calls.reduce((total, seconds) => total + seconds, 0) -
          expectedSteps / 60,
      ) < 1e-12,
    );
  }
});

test("overloaded high playback cannot build a catch-up queue beyond the fixed-step budget", () => {
  const budget = PHYSICS_STEP_SECONDS * MAX_PHYSICS_STEPS;
  assert.equal(accumulatePlaybackTime(0, 100, 20), budget);
  assert.equal(accumulatePlaybackTime(budget, 1000, 20), budget);
  assert.ok(Math.abs(accumulatePlaybackTime(0, 1000 / 60, 1) - 5 / 60) < 1e-12);
  assert.ok(
    Math.abs(accumulatePlaybackTime(0, 1000 / 60, 0.1) - 1 / 60) < 1e-12,
  );
  assert.equal(accumulatePlaybackTime(NaN, NaN, 1), 0);
});
