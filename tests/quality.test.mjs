import test from 'node:test';
import assert from 'node:assert/strict';
import { AdaptiveQuality, FrameMetrics, QUALITY_PROFILES } from '../web/quality.js';
import { normalizeSettings } from '../web/settings.js';

test('automatic quality downgrades after sustained slow frames and upgrades with longer hysteresis', () => {
  const quality = new AdaptiveQuality();
  let now = 0;
  const feed = (count, dt) => { for (let i = 0; i < count; i++) quality.recordFrame(dt, now += dt); };
  feed(49, 40);
  assert.equal(quality.profile.name, 'high');
  feed(1, 40);
  assert.equal(quality.profile.name, 'medium');
  feed(50, 40);
  assert.equal(quality.profile.name, 'low');
  feed(899, 1000 / 60);
  assert.equal(quality.profile.name, 'low');
  feed(17, 1000 / 60);
  assert.equal(quality.profile.name, 'medium');
  assert.ok(quality.changes.length >= 3);
});

test('fixed quality, suspension and effective resolution do not affect simulation settings', () => {
  const quality = new AdaptiveQuality('high');
  for (let i = 0; i < 100; i++) quality.recordFrame(100, i * 100);
  assert.equal(quality.profile, QUALITY_PROFILES.high);
  quality.setMode('auto');
  for (let i = 0; i < 25; i++) quality.recordFrame(40, i * 40);
  quality.suspend();
  for (let i = 0; i < 25; i++) quality.recordFrame(40, i * 40);
  assert.equal(quality.profile.name, 'high');
  quality.setMode('low');
  assert.equal(quality.effectiveDpr(3, 1), 1.2);
  assert.equal(quality.effectiveDpr(1, 0.5), 0.3);
  assert.equal(normalizeSettings({ qualityMode: 'invalid' }).qualityMode, 'auto');
  assert.equal(normalizeSettings({ qualityMode: 'medium' }).qualityMode, 'medium');
});

test('frame metrics report real slow intervals without the old ten-FPS floor', () => {
  const metrics = new FrameMetrics(3);
  metrics.push(1000, 2, 4, 0.1);
  assert.equal(metrics.fps, 1);
  assert.equal(metrics.achievedSpeed, 0.1);
  metrics.push(20, 1, 3, 0.02);
  metrics.push(20, 1, 3, 0.02);
  assert.equal(metrics.snapshot().frameP95, 1000);
  metrics.push(20, 1, 3, 0.02);
  assert.equal(metrics.fps, 50);
  assert.equal(metrics.length, 3);
  assert.equal(metrics.snapshot().simulationP95, 1);
});

test('automatic promotion waits for CPU headroom instead of cycling into an overloaded profile', () => {
  const quality = new AdaptiveQuality();
  for (let i = 0; i < 100; i++) quality.recordFrame(40, i * 40, 4, 20);
  assert.equal(quality.profile.name, 'low');
  for (let i = 0; i < 1200; i++) quality.recordFrame(1000 / 60, 4000 + i * 1000 / 60, 4, 10);
  assert.equal(quality.profile.name, 'low');
  for (let i = 0; i < 120; i++) quality.recordFrame(1000 / 60, 24000 + i * 1000 / 60, 1, 2);
  assert.equal(quality.profile.name, 'medium');
});
