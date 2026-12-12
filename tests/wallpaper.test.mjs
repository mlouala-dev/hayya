import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWallpaperProfile, WallpaperFramePacer, normalizeWallpaperSpeed, requiresWallpaperSpeedConfirmation } from '../web/wallpaper.js';
import { AdaptiveQuality } from '../web/quality.js';
import { playbackRate, defaultPlaybackSpeed } from '../web/playback.js';

test('wallpaper speed defaults independently and round-trips through existing playback presets', () => {
  for (const invalid of [undefined, null, NaN, Infinity, -Infinity, '1', {}, []])
    assert.equal(normalizeWallpaperSpeed(invalid), 0.5);
  for (const value of [0.1, 0.25, 0.5, 0.75, 1, 2, 20])
    assert.equal(normalizeWallpaperSpeed(JSON.parse(JSON.stringify(value))), value);
  assert.equal(normalizeWallpaperSpeed(-1), 0.1);
  assert.equal(normalizeWallpaperSpeed(99), 20);
  assert.equal(normalizeWallpaperSpeed(0.3), 0.25);
  assert.equal(playbackRate(normalizeWallpaperSpeed()), 3, 'default wallpaper pace is three scene seconds per wall second');
  assert.equal(playbackRate(defaultPlaybackSpeed(false)), 5, 'desktop keeps its existing pace');
});

test('mobile app and screensaver share the 0.5 playback default without changing desktop playback', () => {
  assert.equal(defaultPlaybackSpeed(), 1);
  assert.equal(defaultPlaybackSpeed(false), 1);
  assert.equal(defaultPlaybackSpeed(true), 0.5);
  assert.equal(playbackRate(defaultPlaybackSpeed(true)), 3);
  assert.equal(normalizeWallpaperSpeed(), defaultPlaybackSpeed(true));
  assert.equal(normalizeWallpaperSpeed(0.25), 0.25, 'a saved wallpaper choice remains explicit');
});

test('wallpaper battery confirmation applies to increases above 0.5 without trapping slower changes', () => {
  for (const current of [0.1, 0.25, 0.5]) for (const next of [0.75, 1, 2, 20])
    assert.equal(requiresWallpaperSpeedConfirmation(current, next), true);
  for (const [current, next] of [[0.1, 0.5], [0.25, 0.25], [1, 1], [2, 1], [1, 0.5], [20, 0.1]])
    assert.equal(requiresWallpaperSpeedConfirmation(current, next), false);
  assert.equal(requiresWallpaperSpeedConfirmation(1, 2), true, 'a later increase still needs confirmation');
});

test('native wallpaper profiles bound rendering resources without accepting malformed values', () => {
  assert.deepEqual(normalizeWallpaperProfile(), { fps: 30, maxDpr: 1 });
  assert.deepEqual(normalizeWallpaperProfile({ fps: Infinity, maxDpr: NaN }), { fps: 30, maxDpr: 1 });
  assert.deepEqual(normalizeWallpaperProfile({ fps: 200, maxDpr: 4 }), { fps: 30, maxDpr: 1 });
  assert.deepEqual(normalizeWallpaperProfile({ fps: -1, maxDpr: 0 }), { fps: 1, maxDpr: 0.25 });
});

test('wallpaper pacing stays at the requested rate on 60/90/120 Hz displays without catch-up bursts', () => {
  for (const hz of [60, 90, 120]) for (const fps of [15, 30]) {
    const pacer = new WallpaperFramePacer(fps);
    let rendered = 0;
    for (let i = 0; i < hz * 10; i++) if (pacer.due(1000 + i * 1000 / hz)) rendered++;
    assert.ok(Math.abs(rendered - fps * 10) <= 1, `${hz}Hz / ${fps}fps: ${rendered}`);
    assert.equal(pacer.due(30000), true);
    assert.equal(pacer.due(30001), false);
    pacer.reset(); assert.equal(pacer.due(30001), true);
  }
});

test('auto quality evaluates wallpaper pacing against its target rather than a 60fps display target', () => {
  for (const fps of [15, 30]) {
    const quality = new AdaptiveQuality();
    for (let i = 0; i < fps * 5; i++) quality.recordFrame(1000 / fps, i * 1000 / fps, 2, 3, fps);
    assert.equal(quality.profile.name, 'high');
    for (let i = 0; i < fps * 4; i++) quality.recordFrame(1500 / fps, 5000 + i * 1500 / fps, 2, 3, fps);
    assert.equal(quality.profile.name, 'low', 'actual pacing below the wallpaper target still reduces visual quality');
  }
});
