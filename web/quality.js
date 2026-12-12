export const QUALITY_PROFILES = Object.freeze({
  high: Object.freeze({
    name: "high",
    tailPoints: 24,
    opacityBands: 8,
    mindmapHz: 15,
    tailHz: 30,
    resolutionScale: 1,
  }),
  medium: Object.freeze({
    name: "medium",
    tailPoints: 16,
    opacityBands: 6,
    mindmapHz: 10,
    tailHz: 20,
    resolutionScale: 0.8,
  }),
  low: Object.freeze({
    name: "low",
    tailPoints: 10,
    opacityBands: 4,
    mindmapHz: 5,
    tailHz: 12,
    resolutionScale: 0.6,
  }),
});
const LEVELS = ["high", "medium", "low"];

/** Hysteresis uses real frame intervals, independently of scene time and physics. */
export class AdaptiveQuality {
  constructor(mode = "auto") {
    this.mode = "auto";
    this.level = 0;
    this.changes = [];
    this.setMode(mode);
    this.suspend();
  }
  get profile() {
    return QUALITY_PROFILES[LEVELS[this.level]];
  }
  setMode(mode) {
    const next = ["auto", ...LEVELS].includes(mode) ? mode : "auto";
    if (next === this.mode && this.initialized) return false;
    this.initialized = true;
    this.mode = next;
    this.level = next === "auto" ? 0 : LEVELS.indexOf(next);
    this.suspend();
    return true;
  }
  suspend() {
    this.windowMs = 0;
    this.windowFrames = 0;
    this.slowMs = 0;
    this.stableMs = 0;
    this.cpuFrames = 0;
    this.simulationTotal = 0;
    this.renderTotal = 0;
  }
  recordFrame(wallMs, nowMs, simulationMs, renderMs, targetFps = 60) {
    if (this.mode !== "auto" || !Number.isFinite(wallMs) || wallMs <= 0)
      return false;
    this.windowMs += wallMs;
    this.windowFrames++;
    if (Number.isFinite(simulationMs) && Number.isFinite(renderMs)) {
      this.cpuFrames++;
      this.simulationTotal += simulationMs;
      this.renderTotal += renderMs;
    }
    if (this.windowMs < 1000) return false;
    const elapsed = this.windowMs;
    targetFps = Number.isFinite(targetFps) ? Math.max(1, Math.min(60, targetFps)) : 60;
    const fps = (this.windowFrames * 1000) / elapsed;
    let promotionHasHeadroom = true;
    if (this.level > 0 && this.cpuFrames) {
      const candidate = QUALITY_PROFILES[LEVELS[this.level - 1]];
      const current = this.profile;
      const projectedRenderFactor = Math.max(
        (candidate.resolutionScale / current.resolutionScale) ** 2,
        candidate.tailHz / current.tailHz,
      );
      // Real frame pacing remains authoritative. This conservative CPU estimate
      // avoids repeatedly promoting a just-fast-enough profile into overload.
      promotionHasHeadroom =
        (this.simulationTotal + this.renderTotal * projectedRenderFactor) /
          this.cpuFrames <=
        720 / targetFps;
    }
    this.cpuFrames = this.simulationTotal = this.renderTotal = 0;
    this.windowMs = this.windowFrames = 0;
    if (fps < targetFps * 55 / 60) {
      this.slowMs += elapsed;
      this.stableMs = 0;
    } else if (fps >= targetFps * 58 / 60) {
      this.stableMs += elapsed;
      this.slowMs = 0;
    } else this.slowMs = this.stableMs = 0;
    let next = this.level;
    if (this.slowMs >= 2000 && next < 2) next++;
    else if (this.stableMs >= 15000 && next > 0 && promotionHasHeadroom) next--;
    if (next === this.level) return false;
    const previous = this.profile.name;
    this.level = next;
    this.changes.push({
      atMs: nowMs,
      from: previous,
      to: this.profile.name,
      fps,
    });
    if (this.changes.length > 120) this.changes.shift();
    this.suspend();
    return true;
  }
  effectiveDpr(deviceDpr, requestedScale) {
    return (
      Math.min(Math.max(deviceDpr || 1, 0.25), 2) *
      requestedScale *
      this.profile.resolutionScale
    );
  }
}

const percentile = (values, fraction) => {
  if (!values.length) return 0;
  const sorted = values.sort((a, b) => a - b);
  return sorted[
    Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))
  ];
};

/** Bounded rolling measurements; sorting/allocating happens only on explicit reads. */
export class FrameMetrics {
  constructor(capacity = 240) {
    this.capacity = capacity;
    this.wall = new Float64Array(capacity);
    this.simulation = new Float64Array(capacity);
    this.render = new Float64Array(capacity);
    this.scene = new Float64Array(capacity);
    this.clear();
  }
  clear() {
    this.length = 0;
    this.cursor = 0;
    this.wallTotal = 0;
    this.sceneTotal = 0;
  }
  push(wallMs, simulationMs, renderMs, sceneSeconds = 0) {
    if (!(wallMs > 0) || !Number.isFinite(wallMs)) return;
    const i = this.cursor;
    if (this.length === this.capacity) {
      this.wallTotal -= this.wall[i];
      this.sceneTotal -= this.scene[i];
    } else this.length++;
    this.wall[i] = wallMs;
    this.simulation[i] = simulationMs;
    this.render[i] = renderMs;
    this.scene[i] = sceneSeconds;
    this.wallTotal += wallMs;
    this.sceneTotal += sceneSeconds;
    this.cursor = (i + 1) % this.capacity;
  }
  get fps() {
    return this.wallTotal ? (this.length * 1000) / this.wallTotal : 0;
  }
  get achievedSpeed() {
    return this.wallTotal ? (this.sceneTotal * 1000) / this.wallTotal : 0;
  }
  snapshot() {
    const wall = Array.from(this.wall.subarray(0, this.length));
    const simulation = Array.from(this.simulation.subarray(0, this.length));
    const render = Array.from(this.render.subarray(0, this.length));
    return {
      frames: this.length,
      fps: this.fps,
      achievedSpeed: this.achievedSpeed,
      frameP50: percentile(wall, 0.5),
      frameP95: percentile(wall, 0.95),
      simulationP50: percentile(simulation, 0.5),
      simulationP95: percentile(simulation, 0.95),
      renderP50: percentile(render, 0.5),
      renderP95: percentile(render, 0.95),
    };
  }
}
