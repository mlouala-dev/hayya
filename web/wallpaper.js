import { normalizePlaybackSpeed, DEFAULT_MOBILE_PLAYBACK_SPEED } from './playback.js';

export function normalizeWallpaperSpeed(value) {
  return typeof value === 'number' && Number.isFinite(value) ? normalizePlaybackSpeed(value) : DEFAULT_MOBILE_PLAYBACK_SPEED;
}

export function requiresWallpaperSpeedConfirmation(current, next) {
  const speed = normalizeWallpaperSpeed(next);
  return speed > 0.5 && speed > normalizeWallpaperSpeed(current);
}

/** Render pacing only: scene-time rules and the user's settings stay intact. */
export function normalizeWallpaperProfile(value = {}) {
  return {
    fps: Number.isFinite(value.fps) ? Math.max(1, Math.min(30, value.fps)) : 30,
    maxDpr: Number.isFinite(value.maxDpr) ? Math.max(0.25, Math.min(1, value.maxDpr)) : 1,
  };
}

export class WallpaperFramePacer {
  constructor(fps = 30) { this.fps = fps; this.reset(); }
  reset() { this.next = 0; }
  due(now) {
    const interval = 1000 / this.fps;
    if (this.next && now + 0.5 < this.next) return false;
    this.next = this.next && now - this.next < interval ? this.next + interval : now + interval;
    return true;
  }
}
