import { cellColor } from "./factions.js";
import { resolveAppearanceSettings } from "./theme.js";
import { ModGraphics } from "./mod-renderer.js";
import { TerrainInteriorShading } from "./terrain-effects.js";

const TAU = Math.PI * 2;
const MEMORY_COLORS = Object.freeze({
  enemy: "#ff475b",
  prey: "#428bff",
  corpse: "#baa0c0",
  friend: "#ac75c7",
  ally: "#ac75c7",
});
const LIGHT_MEMORY_COLORS = Object.freeze({
  enemy: "#bd334c",
  prey: "#226ba9",
  corpse: "#807583",
  friend: "#8150a0",
  ally: "#8150a0",
});
const now = () => globalThis.performance?.now?.() ?? Date.now();
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const pointAt = (history, index) =>
  history.at ? history.at(index) : history[index];
// Legacy partial settings remain accepted by renderer/debug callers. Normalized
// settings use two independent controls; only radius changes halo geometry.
const getGlowRadius = (settings) => clamp(
  Number.isFinite(settings.glowRadius)
    ? settings.glowRadius
    : Number.isFinite(settings.glow) ? settings.glow : 0,
  0, 40,
);
const getGlowIntensity = (settings) =>
  Number.isFinite(settings.glowIntensity) ? clamp(settings.glowIntensity, 0, 1) : 1;

/** Reuse the smooth burst envelope, but relax when actual motion is blocked. */
export function cellAccelerationStretch(cell) {
  if (!(cell.speedMultiplier > 1) || !(cell.speed > 0)) return 0;
  const speed = Number.isFinite(cell.actualSpeed) ? cell.actualSpeed : cell.currentSpeed;
  if (!(speed > cell.speed)) return 0;
  return Math.min(0.22, (Math.min(cell.speedMultiplier, speed / cell.speed) - 1) * 0.16);
}

export const LIFE_ANIMATION_FRAMES = 6;
export const BIRTH_ANIMATION_POSES = Object.freeze([
  { scale: 0.14, x: 0.12, y: -0.08 },
  { scale: 0.35, x: -0.09, y: 0.065 },
  { scale: 0.59, x: 0.06, y: -0.04 },
  { scale: 0.8, x: -0.03, y: 0.025 },
  { scale: 0.95, x: 0.01, y: -0.005 },
  { scale: 1, x: 0, y: 0 },
].map(Object.freeze));
// Four seeded shapes give bursts uneven fragments without using gameplay RNG
// or baking a unique texture for every death. All pattern math runs once.
export const DEATH_FRAGMENT_PATTERNS = Object.freeze(Array.from({ length: 4 }, (_, variant) => {
  let seed = Math.imul(variant + 1, 0x9e3779b1) >>> 0;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const sizes = [0.14, 0.4, 0.23, 0.42, 0.18, 0.31];
  for (let i = sizes.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [sizes[i], sizes[j]] = [sizes[j], sizes[i]]; }
  return Object.freeze([-2.3, -1.05, -0.3, 0.35, 1.05, 2].map((angle, i) => {
    const direction = angle + (random() - 0.5) * 0.44, speed = 0.84 + random() * 0.3;
    return Object.freeze({ x: Math.cos(direction) * speed, y: Math.sin(direction) * speed, size: sizes[i] * (0.9 + random() * 0.2) });
  }));
}));
export function deathBurstVariant(event) {
  const id = Number.isFinite(event.id) ? event.id >>> 0 : 0;
  return ((Math.imul(id, 0x9e3779b1) ^ (id >>> 4)) >>> 0) % DEATH_FRAGMENT_PATTERNS.length;
}
const lifeDuration = (settings, key, fallback) => Number.isFinite(settings[key])
  ? clamp(settings[key], 0.1, 3) : fallback;

/** Fixed scene-time samples; drawing never changes birth age or collision size. */
export function birthAnimationFrame(cell, time, settings) {
  if (settings.showLifeAnimations === false || !Number.isFinite(cell.bornAt)) return -1;
  const age = time - cell.bornAt, duration = lifeDuration(settings, "birthAnimationDuration", 1);
  return age >= 0 && age < duration ? Math.min(5, Math.floor(age / duration * LIFE_ANIMATION_FRAMES)) : -1;
}

export function deathAnimationFrame(event, time, settings) {
  if (settings.showLifeAnimations === false || !Number.isFinite(event.diedAt)) return -1;
  const age = time - event.diedAt, duration = lifeDuration(settings, "deathAnimationDuration", 0.8);
  return age >= 0 && age < duration ? Math.min(5, Math.floor(age / duration * LIFE_ANIMATION_FRAMES)) : -1;
}

function rgba(hex, alpha) {
  return `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${alpha})`;
}

function tint(hex, target, amount) {
  let result = "#";
  for (let channel = 1; channel < 7; channel += 2)
    result += Math.round(
      parseInt(hex.slice(channel, channel + 2), 16) * (1 - amount) +
        parseInt(target.slice(channel, channel + 2), 16) * amount,
    )
      .toString(16)
      .padStart(2, "0");
  return result;
}

function polygonPath(ctx, points) {
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
  ctx.closePath();
}

function coastlinePath(ctx, points, width, height) {
  const interior = (point) =>
    point.x > 0 && point.x < width && point.y > 0 && point.y < height;
  ctx.beginPath();
  let connected = false;
  for (let i = 0; i < points.length; i++) {
    const start = points[i],
      end = points[(i + 1) % points.length];
    if (interior(start) && interior(end)) {
      if (!connected) ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      connected = true;
    } else connected = false;
  }
}

/** Reused polygon command storage: no new Path2D/native objects each frame. */
class PolygonBatch {
  constructor() {
    this.coordinates = new Float64Array(128);
    this.ends = new Uint32Array(16);
    this.points = 0;
    this.polygons = 0;
  }
  reset() {
    this.points = this.polygons = 0;
  }
  point(x, y) {
    const offset = this.points * 2;
    if (offset + 2 > this.coordinates.length) {
      const next = new Float64Array(this.coordinates.length * 2);
      next.set(this.coordinates);
      this.coordinates = next;
    }
    this.coordinates[offset] = x;
    this.coordinates[offset + 1] = y;
    this.points++;
  }
  close() {
    if (this.polygons === this.ends.length) {
      const next = new Uint32Array(this.ends.length * 2);
      next.set(this.ends);
      this.ends = next;
    }
    this.ends[this.polygons++] = this.points;
  }
  fill(ctx) {
    if (!this.polygons) return false;
    ctx.beginPath();
    let start = 0;
    for (let polygon = 0; polygon < this.polygons; polygon++) {
      const end = this.ends[polygon];
      ctx.moveTo(this.coordinates[start * 2], this.coordinates[start * 2 + 1]);
      for (let i = start + 1; i < end; i++)
        ctx.lineTo(this.coordinates[i * 2], this.coordinates[i * 2 + 1]);
      ctx.closePath();
      start = end;
    }
    ctx.fill();
    return true;
  }
}

/** Reusable distance-resampled centerline. Source history is never changed. */
export class TailGeometry {
  constructor() {
    this.sourceX = new Float64Array(512);
    this.sourceY = new Float64Array(512);
    this.sourceAge = new Float64Array(512);
    this.sourceHistoryIndex = new Uint32Array(512);
    this.distance = new Float64Array(512);
    this.x = new Float64Array(64);
    this.y = new Float64Array(64);
    this.age = new Float64Array(64);
    this.normalX = new Float64Array(64);
    this.normalY = new Float64Array(64);
    this.count = 0;
    this.sourceCount = 0;
    this.rootHistoryIndex = -1;
  }

  sample(cell, maximumPoints) {
    this.count = 0;
    this.sourceCount = 0;
    this.rootHistoryIndex = -1;
    const history = cell.tail;
    const length = history?.length ?? 0;
    if (length < 2 || maximumPoints < 2) return this;
    if (length + 1 > this.sourceX.length) {
      const capacity = 2 ** Math.ceil(Math.log2(length + 1));
      this.sourceX = new Float64Array(capacity);
      this.sourceY = new Float64Array(capacity);
      this.sourceAge = new Float64Array(capacity);
      this.sourceHistoryIndex = new Uint32Array(capacity);
      this.distance = new Float64Array(capacity);
    }
    const radius = Math.max(0, cell.radius * 0.98);
    const radiusSquared = radius * radius;
    let sourceCount;
    if (Number.isFinite(history.distanceLimit))
      sourceCount = this.limitedHistory(
        cell,
        history,
        length,
        Math.max(0, history.distanceLimit),
        radiusSquared,
      );
    else {
      let first = -1;
      for (let i = 0; i < length; i++) {
        const point = pointAt(history, i);
        if ((point.x - cell.x) ** 2 + (point.y - cell.y) ** 2 > radiusSquared) {
          first = i;
          break;
        }
      }
      if (first < 0) return this;
      this.rootHistoryIndex = first;
      sourceCount = 0;
      if (first > 0) {
        const previous = pointAt(history, first - 1),
          current = pointAt(history, first);
        const dx = current.x - previous.x,
          dy = current.y - previous.y;
        const px = previous.x - cell.x,
          py = previous.y - cell.y;
        const a = dx * dx + dy * dy;
        const b = 2 * (px * dx + py * dy);
        const c = px * px + py * py - radiusSquared;
        const t =
          a > 1e-12
            ? clamp(
                (-b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a),
                0,
                1,
              )
            : 0;
        this.sourceX[0] = previous.x + dx * t;
        this.sourceY[0] = previous.y + dy * t;
        this.sourceAge[0] = (first - 1 + t) / (length - 1);
        sourceCount = 1;
      }
      for (let i = first; i < length; i++) {
        const point = pointAt(history, i);
        if (
          sourceCount &&
          Math.abs(point.x - this.sourceX[sourceCount - 1]) +
            Math.abs(point.y - this.sourceY[sourceCount - 1]) <
            1e-8
        )
          continue;
        this.sourceX[sourceCount] = point.x;
        this.sourceY[sourceCount] = point.y;
        this.sourceAge[sourceCount] = i / (length - 1);
        sourceCount++;
      }
    }
    this.sourceCount = sourceCount;
    if (sourceCount < 2) return this;
    this.distance[0] = 0;
    for (let i = 1; i < sourceCount; i++)
      this.distance[i] =
        this.distance[i - 1] +
        Math.hypot(
          this.sourceX[i] - this.sourceX[i - 1],
          this.sourceY[i] - this.sourceY[i - 1],
        );
    const total = this.distance[sourceCount - 1];
    if (total < 1e-6) return this;
    this.count = Math.min(
      sourceCount,
      clamp(Math.floor(maximumPoints), 2, this.x.length),
    );
    let cursor = 1;
    for (let i = 0; i < this.count; i++) {
      if (i === 0 || i === this.count - 1) {
        const source = i === 0 ? 0 : sourceCount - 1;
        this.x[i] = this.sourceX[source];
        this.y[i] = this.sourceY[source];
        this.age[i] = this.sourceAge[source];
        continue;
      }
      const target = (total * i) / (this.count - 1);
      while (cursor < sourceCount - 1 && this.distance[cursor] < target)
        cursor++;
      const start = cursor - 1,
        span = this.distance[cursor] - this.distance[start];
      const fraction = span > 0 ? (target - this.distance[start]) / span : 0;
      this.x[i] =
        this.sourceX[start] +
        (this.sourceX[cursor] - this.sourceX[start]) * fraction;
      this.y[i] =
        this.sourceY[start] +
        (this.sourceY[cursor] - this.sourceY[start]) * fraction;
      this.age[i] =
        this.sourceAge[start] +
        (this.sourceAge[cursor] - this.sourceAge[start]) * fraction;
    }
    for (let i = 0; i < this.count; i++) {
      const before = Math.max(0, i - 1),
        after = Math.min(this.count - 1, i + 1);
      const dx = this.x[after] - this.x[before],
        dy = this.y[after] - this.y[before];
      const length = Math.hypot(dx, dy) || 1;
      this.normalX[i] = -dy / length;
      this.normalY[i] = dx / length;
    }
    return this;
  }

  /** Clip actual traveled arc before hiding the part covered by the head. */
  limitedHistory(cell, history, length, limit, radiusSquared) {
    if (limit <= 0) return 0;
    this.sourceX[0] = cell.x;
    this.sourceY[0] = cell.y;
    this.distance[0] = 0;
    let count = 1,
      total = 0;
    for (let i = 0; i < length; i++) {
      const point = pointAt(history, i),
        previous = count - 1;
      const dx = point.x - this.sourceX[previous],
        dy = point.y - this.sourceY[previous];
      const span = Math.hypot(dx, dy);
      if (span < 1e-8) continue;
      const step = Math.min(span, limit - total),
        fraction = step / span;
      this.sourceX[count] = this.sourceX[previous] + dx * fraction;
      this.sourceY[count] = this.sourceY[previous] + dy * fraction;
      this.sourceHistoryIndex[count] = i;
      total += step;
      this.distance[count++] = total;
      if (total >= limit) break;
    }
    if (total < 1e-6) return 0;
    let first = 1;
    while (
      first < count &&
      (this.sourceX[first] - cell.x) ** 2 +
        (this.sourceY[first] - cell.y) ** 2 <=
        radiusSquared
    )
      first++;
    if (first === count) return 0;
    this.rootHistoryIndex = this.sourceHistoryIndex[first];
    const previous = first - 1,
      dx = this.sourceX[first] - this.sourceX[previous],
      dy = this.sourceY[first] - this.sourceY[previous],
      px = this.sourceX[previous] - cell.x,
      py = this.sourceY[previous] - cell.y;
    const a = dx * dx + dy * dy,
      b = 2 * (px * dx + py * dy),
      c = px * px + py * py - radiusSquared;
    const fraction =
      a > 1e-12
        ? clamp(
            (-b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a),
            0,
            1,
          )
        : 0;
    this.sourceX[0] = this.sourceX[previous] + dx * fraction;
    this.sourceY[0] = this.sourceY[previous] + dy * fraction;
    this.sourceAge[0] =
      (this.distance[previous] +
        (this.distance[first] - this.distance[previous]) * fraction) /
      total;
    let visible = 1;
    for (let i = first; i < count; i++) {
      this.sourceX[visible] = this.sourceX[i];
      this.sourceY[visible] = this.sourceY[i];
      this.sourceAge[visible] = this.distance[i] / total;
      visible++;
    }
    return visible;
  }
}

/**
 * Local, analytic metaball bridges. A reused numeric grid replaces all-pairs
 * searches; bounded degree keeps dense groups to at most three bridges/cell.
 * No scalar field, pixel readback, live blur, Path2D or frame-sized surfaces.
 */
export class BlobMesh {
  constructor() {
    this.capacity = 0;
    this.heads = new Int32Array(0);
    this.next = new Int32Array(0);
    this.degree = new Uint8Array(0);
    this.pairA = new Uint32Array(0);
    this.pairB = new Uint32Array(0);
    this.pairNext = new Int32Array(0);
    this.levelHeads = new Int32Array(10);
    this.levelHeads.fill(-1);
    this.pairCount = this.candidateCount = this.allocationCount = 0;
  }

  build(cells, width, height, environment, factionMode = false) {
    this.cells = cells;
    this.pairCount = this.candidateCount = 0;
    this.levelHeads.fill(-1);
    const count = cells.length;
    if (count > this.capacity) {
      this.capacity = 2 ** Math.ceil(Math.log2(Math.max(16, count)));
      this.next = new Int32Array(this.capacity);
      this.degree = new Uint8Array(this.capacity);
      this.pairA = new Uint32Array(this.capacity * 3);
      this.pairB = new Uint32Array(this.capacity * 3);
      this.pairNext = new Int32Array(this.capacity * 3);
      this.allocationCount += 5;
    }
    this.degree.fill(0, 0, count);
    let maxRadius = 0;
    for (const cell of cells)
      if (this.valid(cell)) maxRadius = Math.max(maxRadius, cell.radius);
    if (!maxRadius || count < 2) return this;
    width = Math.max(1, width || 1);
    height = Math.max(1, height || 1);
    const pitch = Math.max(12, maxRadius * 3.6, Math.sqrt(width * height / 32768));
    const columns = Math.ceil(width / pitch), rows = Math.ceil(height / pitch);
    const buckets = columns * rows;
    if (buckets > this.heads.length) {
      this.heads = new Int32Array(2 ** Math.ceil(Math.log2(buckets)));
      this.allocationCount++;
    }
    this.heads.fill(-1, 0, buckets);
    for (let i = count - 1; i >= 0; i--) {
      const cell = cells[i];
      if (!this.valid(cell)) continue;
      const x = clamp(Math.floor(cell.x / pitch), 0, columns - 1);
      const y = clamp(Math.floor(cell.y / pitch), 0, rows - 1);
      const bucket = y * columns + x;
      this.next[i] = this.heads[bucket];
      this.heads[bucket] = i;
    }
    const terrain = environment?.polygons?.length && environment.isDiscFree;
    for (let i = 0; i < count; i++) {
      const a = cells[i];
      if (!this.valid(a)) continue;
      const x = clamp(Math.floor(a.x / pitch), 0, columns - 1);
      const y = clamp(Math.floor(a.y / pitch), 0, rows - 1);
      for (let by = Math.max(0, y - 1); by <= Math.min(rows - 1, y + 1); by++) {
        for (let bx = Math.max(0, x - 1); bx <= Math.min(columns - 1, x + 1); bx++) {
          for (let j = this.heads[by * columns + bx]; j >= 0; j = this.next[j]) {
            if (j <= i) continue;
            this.candidateCount++;
            const b = cells[j];
            if (a.level !== b.level || this.degree[i] >= 6 || this.degree[j] >= 6) continue;
            if (factionMode && (!Number.isInteger(a.factionId) || a.factionId < 0 || a.factionId > 7 || a.factionId !== b.factionId)) continue;
            const dx = b.x - a.x, dy = b.y - a.y;
            const squared = dx * dx + dy * dy;
            const reach = (a.radius + b.radius) * 1.8;
            if (squared >= reach * reach || squared <= Math.max(1e-12, (a.radius - b.radius) ** 2)) continue;
            if (terrain && !environment.isDiscFree((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, Math.min(a.radius, b.radius) * 0.8)) continue;
            const pair = this.pairCount++, level = a.level - 1;
            this.pairA[pair] = i;
            this.pairB[pair] = j;
            this.pairNext[pair] = this.levelHeads[level];
            this.levelHeads[level] = pair;
            this.degree[i]++; this.degree[j]++;
          }
        }
      }
    }
    return this;
  }

  valid(cell) {
    return cell.alive !== false && Number.isFinite(cell.x) && Number.isFinite(cell.y) && Number.isFinite(cell.radius) && cell.radius > 0 && Number.isInteger(cell.level) && cell.level >= 1 && cell.level <= 10;
  }

  append(ctx, pair, outer) {
    const a = this.cells[this.pairA[pair]], b = this.cells[this.pairB[pair]];
    const dx = b.x - a.x, dy = b.y - a.y, distance = Math.hypot(dx, dy);
    const ux = dx / distance, uy = dy / distance;
    const sum = a.radius + b.radius;
    const proximity = clamp((sum * 1.8 - distance) / (sum * 0.8), 0, 1);
    const smooth = proximity * proximity * (3 - 2 * proximity);
    // The mouth/neck vanishes continuously at the connection radius. Control
    // handles follow circle tangents; head sprites hide the closing chords.
    const sine = Math.min(0.98, 0.9 * Math.sqrt(smooth) * outer);
    const cosine = Math.sqrt(1 - sine * sine);
    const ax = a.radius * cosine, ay = a.radius * sine;
    const bx = distance - b.radius * cosine, by = b.radius * sine;
    const handle = Math.min(Math.max(0, bx - ax) * 0.55, Math.min(a.radius, b.radius) * 0.85);
    const tx = sine * handle, ty = cosine * handle;
    ctx.moveTo(a.x + ux * ax - uy * ay, a.y + uy * ax + ux * ay);
    ctx.bezierCurveTo(
      a.x + ux * (ax + tx) - uy * (ay - ty), a.y + uy * (ax + tx) + ux * (ay - ty),
      a.x + ux * (bx - tx) - uy * (by - ty), a.y + uy * (bx - tx) + ux * (by - ty),
      a.x + ux * bx - uy * by, a.y + uy * bx + ux * by,
    );
    ctx.lineTo(a.x + ux * bx + uy * by, a.y + uy * bx - ux * by);
    ctx.bezierCurveTo(
      a.x + ux * (bx - tx) + uy * (by - ty), a.y + uy * (bx - tx) - ux * (by - ty),
      a.x + ux * (ax + tx) + uy * (ay - ty), a.y + uy * (ax + tx) - ux * (ay - ty),
      a.x + ux * ax + uy * ay, a.y + uy * ax - ux * ay,
    );
    ctx.closePath();
  }

  draw(ctx, colors, opacity) {
    let draws = 0;
    for (let level = 0; level < 10; level++) {
      if (this.levelHeads[level] < 0) continue;
      ctx.fillStyle = colors[level];
      for (let band = 0; band < 2; band++) {
        ctx.globalAlpha = opacity * (band ? 0.78 : 0.12);
        ctx.beginPath();
        for (let pair = this.levelHeads[level]; pair >= 0; pair = this.pairNext[pair]) this.append(ctx, pair, band ? 1 : 1.14);
        ctx.fill();
        draws++;
      }
    }
    return draws;
  }
}

/** Canvas 2D renderer. No simulation state is mutated by quality or drawing. */
export class CanvasRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: false });
    this.width = 0;
    this.height = 0;
    this.dpr = 1;
    this.geometry = new TailGeometry();
    this.blobs = new BlobMesh();
    // Keep normal palette slots stable, with a separate set per faction/level.
    // All sets share the same entry/pixel budget and eviction policy.
    this.blobSpriteSets = Array(90).fill(null);
    this.blobSprites = new Set();
    this.blobSpritePixels = 0;
    this.maximumBlobPixels = 2 * 1024 * 1024;
    this.blobTileGeometry = new BlobMesh();
    this.blobTileGeometry.cells = [{ x: 2, y: 0, radius: 1 }, { x: 0, y: 0, radius: 1 }];
    this.blobTileGeometry.pairA = new Uint32Array([0]);
    this.blobTileGeometry.pairB = new Uint32Array([1]);
    this.blobAngleHeads = new Int32Array(64);
    this.blobAngleNext = new Int32Array(0);
    this.blobDistances = new Float64Array(0);
    this.blobCos = Float64Array.from({ length: 64 }, (_, i) => Math.cos(i * TAU / 64));
    this.blobSin = Float64Array.from({ length: 64 }, (_, i) => Math.sin(i * TAU / 64));
    this.halfWidths = new Float64Array(64);
    this.haloWidths = new Float64Array(64);
    this.tailBatches = Array.from({ length: 80 }, () => ({
      core: new PolygonBatch(),
      halo: new PolygonBatch(),
    }));
    this.boundaryStart = new Float64Array(6);
    this.boundaryEnd = new Float64Array(6);
    this.tailCache = new Map();
    // Live necks share 90 palette/level slots and the 36 possible bands across
    // band counts 1..8, including staggered transitions between quality modes.
    // Their bounded vector geometry joins moving heads to world-fixed tiles.
    this.tailNeckBatches = Array(90 * 36).fill(null);
    this.tailNeckActive = [];
    this.neckX = new Float64Array(64);
    this.neckY = new Float64Array(64);
    this.neckDistance = new Float64Array(64);
    this.neckNormalX = new Float64Array(64);
    this.neckNormalY = new Float64Array(64);
    this.neckWidth = new Float64Array(64);
    this.neckHaloWidth = new Float64Array(64);
    this.tailPixels = 0;
    this.maximumTailPixels = 8 * 1024 * 1024;
    this.frameSerial = 0;
    this.tailCacheAllocations = 0;
    this.cellSprites = new WeakMap();
    this.birthSprites = new WeakMap();
    this.sprites = new Map();
    this.spritePixels = 0;
    this.maximumSpritePixels = 8 * 1024 * 1024;
    this.maximumSpriteEntries = 128;
    this.lifeAtlases = new Map();
    this.lifeAtlasPixels = 0;
    this.maximumLifeAtlasPixels = 2 * 1024 * 1024;
    this.maximumLifeAtlasEntries = 192;
    this.birthAnimationSprites = new WeakMap();
    this.deathAnimationSprites = new WeakMap();
    this.lifeBlobCells = [];
    this.lifeSerial = 0;
    this.background = null;
    this.vignette = null;
    this.terrainShading = new TerrainInteriorShading(this.createSurface.bind(this));
    this.sceneGradient = null;
    this.sceneGradientKey = "";
    this.memoryLayer = null;
    this.backgroundKey = "";
    this.backgroundEnvironment = null;
    this.backgroundEnvironmentVersion = undefined;
    this.environmentPolygons = 0;
    this.vignetteKey = "";
    this.paletteKey = "";
    this.memoryCellId = null;
    this.memoryObserver = null;
    this.memorySource = null;
    this.memoryHistory = null;
    this.memoryHistoryVersion = undefined;
    this.memoryObserverLevel = undefined;
    this.memoryObserverFaction = undefined;
    this.memoryFactionMode = undefined;
    this.memoryBuiltAt = -Infinity;
    this.memorySceneTime = 0;
    this.memoryDirty = true;
    this.appearanceSource = null;
    this.visualSettings = null;
    this.modGraphics = null;
    this.modRevision = 0;
    this.memoryAppearanceKey = "";
    this.metrics = {
      drawCalls: 0,
      tailPoints: 0,
      memoryMarks: 0,
      overlayRefreshes: 0,
      cacheBuilds: 0,
      cacheEntries: 0,
      cacheBytes: 0,
      environmentBuilds: 0,
      terrainShadeBuilds: 0,
      sceneGradientBuilds: 0,
      sceneGradientDraws: 0,
      environmentPolygons: 0,
      birthEchoes: 0,
      blobPairs: 0,
      blobCandidates: 0,
      blobDrawCalls: 0,
      blobBuildMs: 0,
      renderSubmissionMs: 0,
      canvasPixels: 0,
    };
  }

  get diagnostics() {
    return this.metrics;
  }

  /** Prepared images are owned by the loader; only derived caches live here. */
  setMod(mod) {
    if (!mod && !this.modGraphics) return;
    if (this.modGraphics?.mod === mod) return;
    this.modGraphics?.dispose();
    this.modGraphics = mod ? new ModGraphics(mod, this.createSurface.bind(this)) : null;
    this.modRevision++;
    this.clearSprites(); this.clearTails();
    this.backgroundKey = this.vignetteKey = '';
    this.memoryDirty = true;
    if (this.visualSettings) this.modGraphics?.prepare(this.visualSettings);
  }

  createSurface(width, height, alpha = true, software = false) {
    const owner = this.canvas.ownerDocument ?? globalThis.document;
    const canvas = owner
      ? owner.createElement("canvas")
      : new OffscreenCanvas(width, height);
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", {
      alpha,
      ...(software ? { willReadFrequently: true } : {}),
    });
    return { canvas, ctx };
  }

  releaseSurface(surface) {
    if (surface?.canvas) {
      surface.canvas.width = 0;
      surface.canvas.height = 0;
    }
  }

  resize({ width, height, dpr }) {
    width = Math.max(1, width);
    height = Math.max(1, height);
    dpr = Math.max(0.1, dpr || 1);
    const pixelWidth = Math.max(1, Math.round(width * dpr)),
      pixelHeight = Math.max(1, Math.round(height * dpr));
    const changed =
      this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight;
    const densityChanged = this.dpr !== dpr;
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    if (changed) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (changed || densityChanged) {
      this.backgroundKey = "";
      this.vignetteKey = "";
      this.releaseSurface(this.memoryLayer);
      this.memoryLayer = null;
      this.memoryDirty = true;
      if (densityChanged) this.clearSprites();
    }
    return changed;
  }

  invalidateAppearance(settings) {
    this.appearanceSource = settings;
    settings = this.visualSettings = resolveAppearanceSettings(settings);
    this.modGraphics?.prepare(settings);
    const palette = `${settings.colorMode || "dark"};${settings.levelColors.join(",")};${settings.factionMode ? (settings.factionColors || []).join(",") : "normal"}`;
    if (palette !== this.paletteKey) {
      this.paletteKey = palette;
      this.clearSprites();
      this.memoryDirty = true;
    }
    const memoryAppearance = `${settings.colorMode || "dark"};${settings.memoryDuration};${settings.maxMemory}`;
    if (memoryAppearance !== this.memoryAppearanceKey) {
      this.memoryDirty = true;
      this.memoryAppearanceKey = memoryAppearance;
    }
    const background = this.backgroundAppearanceKey(
      settings,
      this.backgroundEnvironment,
    );
    if (this.backgroundKey !== background) this.backgroundKey = "";
    const vignette = this.vignetteAppearanceKey(settings);
    if (this.vignetteKey !== vignette) this.vignetteKey = "";
    const gradient = this.sceneGradientAppearanceKey(settings);
    if (this.sceneGradientKey !== gradient) this.sceneGradientKey = "";
  }

  invalidateMemory() {
    this.memoryDirty = true;
  }

  clearSprites() {
    for (const sprite of this.sprites.values()) this.releaseSurface(sprite);
    this.sprites.clear();
    this.spritePixels = 0;
    this.cellSprites = new WeakMap();
    this.birthSprites = new WeakMap();
    this.clearLifeAtlases();
    this.clearBlobSprites();
  }

  clearLifeAtlases() {
    for (const atlas of this.lifeAtlases.values()) this.releaseSurface(atlas);
    this.lifeAtlases.clear();
    this.lifeAtlasPixels = 0;
    this.birthAnimationSprites = new WeakMap();
    this.deathAnimationSprites = new WeakMap();
  }

  /** Protect the visible death styles before any new atlas can evict them. */
  prepareLifeAnimations(simulation, settings, profile) {
    this.lifeSerial++;
    this.lifeBlobCells.length = 0;
    for (const cell of simulation.cells) {
      const frame = birthAnimationFrame(cell, simulation.time, settings);
      if (frame < 0 || frame === LIFE_ANIMATION_FRAMES - 1) this.lifeBlobCells.push(cell);
    }
    const events = simulation.deathEvents;
    const maximum = profile.name === "low" ? 20 : profile.name === "medium" ? 32 : 48;
    if (events?.length && settings.showLifeAnimations !== false)
      for (let i = Math.max(0, events.length - maximum); i < events.length; i++) {
        const event = pointAt(events, i);
        if (deathAnimationFrame(event, simulation.time, settings) < 0) continue;
        const saved = this.deathAnimationSprites.get(event);
        if (saved?.atlas?.canvas.width && saved.radius === Math.max(0.25, Math.round(event.radius * 4) / 4) &&
          saved.color === cellColor(event, settings) && saved.glow === getGlowRadius(settings) &&
          saved.intensity === getGlowIntensity(settings) && saved.variant === deathBurstVariant(event) && saved.density === Math.min(2, this.dpr))
          saved.atlas.used = this.lifeSerial;
      }
  }

  makeLifeAtlasRoom(pixels, kind) {
    while (this.lifeAtlases.size >= this.maximumLifeAtlasEntries || this.lifeAtlasPixels + pixels > this.maximumLifeAtlasPixels) {
      let victim = null, victimKey = null;
      for (const [key, atlas] of this.lifeAtlases) {
        if (atlas.kind === "death" && atlas.used === this.lifeSerial) continue;
        if (kind === "birth" && atlas.kind === "birth" && atlas.used === this.lifeSerial) continue;
        if (!victim || (victim.kind === "death" && atlas.kind === "birth") ||
          (victim.kind === atlas.kind && atlas.used < victim.used)) {
          victim = atlas; victimKey = key;
        }
      }
      if (!victim) return false;
      this.releaseSurface(victim);
      this.lifeAtlasPixels -= victim.pixels;
      this.lifeAtlases.delete(victimKey);
    }
    return true;
  }

  lifeAtlas(kind, subject, settings) {
    const radius = Math.max(0.25, Math.round(subject.radius * 4) / 4);
    const variant = kind === "death" ? deathBurstVariant(subject) : 0;
    const color = cellColor(subject, settings), glow = getGlowRadius(settings), intensity = getGlowIntensity(settings);
    const densityCeiling = Math.min(2, this.dpr), memo = kind === "birth" ? this.birthAnimationSprites : this.deathAnimationSprites;
    const saved = memo.get(subject);
    if (saved && saved.radius === radius && saved.color === color && saved.glow === glow &&
      saved.intensity === intensity && saved.variant === variant && saved.density === densityCeiling) {
      if (saved.fallback) return null;
      if (saved.atlas?.canvas.width) { saved.atlas.used = this.lifeSerial; return saved.atlas; }
      // An evicted birth can use the same six poses with the ordinary cached
      // head instead of repeatedly trying to bake during a large event burst.
      if (kind === "birth") { saved.fallback = true; return null; }
    }
    const key = `${kind}:${radius}:${color}:${glow}:${intensity}:${densityCeiling}:${variant}`;
    let atlas = this.lifeAtlases.get(key);
    if (!atlas) {
      // Small cells need a readable burst, rather than subpixel dust. This is
      // visual scale only; the captured body radius and event remain unchanged.
      const burstRadius = Math.max(12, radius * 1.35);
      const extent = kind === "birth" ? radius + (glow > 0 ? glow * 1.8 + 2 : 1) + 1 : burstRadius * 3.65 + glow + 3;
      // At most 80px per frame keeps 48 distinct visible death appearances
      // within the dedicated 8MiB budget, even at high requested DPR.
      const density = Math.min(densityCeiling, 80 / (extent * 2));
      const side = Math.max(2, Math.min(80, Math.ceil(extent * 2 * density)));
      const pixels = side * side * LIFE_ANIMATION_FRAMES;
      if (!this.makeLifeAtlasRoom(pixels, kind)) {
        memo.set(subject, { radius, color, glow, intensity, variant, density: densityCeiling, fallback: true });
        return null;
      }
      const surface = this.createSurface(side * LIFE_ANIMATION_FRAMES, side);
      const ctx = surface.ctx, logicalSide = side / density, center = logicalSide / 2;
      ctx.setTransform(density, 0, 0, density, 0, 0);
      const head = this.sprite("head", radius, color, glow, intensity);
      const fragment = kind === "death" ? this.sprite("head", burstRadius * 0.42, color, glow * 0.4, intensity) : null;
      const pattern = DEATH_FRAGMENT_PATTERNS[variant];
      for (let frame = 0; frame < LIFE_ANIMATION_FRAMES; frame++) {
        const origin = frame * logicalSide;
        if (kind === "birth") {
          const pose = BIRTH_ANIMATION_POSES[frame];
          ctx.globalAlpha = 1;
          ctx.drawImage(head.canvas, origin + center + pose.x * radius - head.extent * pose.scale,
            center + pose.y * radius - head.extent * pose.scale, head.size * pose.scale, head.size * pose.scale);
          this.metrics.drawCalls++; this.metrics.cacheDrawCalls++;
        } else if (frame === 0) {
          ctx.globalAlpha = 1;
          ctx.drawImage(head.canvas, origin + center - head.extent, center - head.extent, head.size, head.size);
          this.metrics.drawCalls++; this.metrics.cacheDrawCalls++;
        } else if (frame < LIFE_ANIMATION_FRAMES - 1) {
          const progress = frame / (LIFE_ANIMATION_FRAMES - 1), fade = (1 - progress) ** 0.85;
          for (let part = 0; part < pattern.length; part++) {
            const particle = pattern[part];
            const distance = burstRadius * (0.25 + progress * 2.15);
            const x = origin + center + burstRadius * progress * 1.15 + particle.x * distance;
            const y = center + particle.y * distance;
            const size = burstRadius * particle.size * (1 - progress * 0.5), scale = size / fragment.radius;
            ctx.globalAlpha = fade;
            ctx.drawImage(fragment.canvas, x - fragment.extent * scale, y - fragment.extent * scale,
              fragment.size * scale, fragment.size * scale);
            ctx.globalAlpha = fade * 0.2;
            ctx.fillStyle = "#fff"; ctx.beginPath();
            ctx.arc(x + size * 0.3, y, size * 0.42, 0, TAU); ctx.fill();
            this.metrics.drawCalls += 2; this.metrics.cacheDrawCalls += 2;
          }
        }
      }
      ctx.globalAlpha = 1;
      atlas = { ...surface, kind, radius, variant, frameSide: side, logicalSide, extent: center,
        pixels, used: this.lifeSerial };
      this.lifeAtlases.set(key, atlas); this.lifeAtlasPixels += pixels;
      this.metrics.cacheBuilds++;
      this.metrics.lifeAtlasBuilds++;
    }
    atlas.used = this.lifeSerial;
    memo.set(subject, { radius, color, glow, intensity, variant, density: densityCeiling, atlas });
    return atlas;
  }

  drawDeathAnimations(simulation, settings, profile) {
    const events = simulation.deathEvents;
    if (!events?.length || settings.showLifeAnimations === false) return;
    const maximum = profile.name === "low" ? 20 : profile.name === "medium" ? 32 : 48;
    const ctx = this.ctx;
    for (let i = Math.max(0, events.length - maximum); i < events.length; i++) {
      const event = pointAt(events, i), frame = deathAnimationFrame(event, simulation.time, settings);
      if (frame < 0 || frame === LIFE_ANIMATION_FRAMES - 1) continue;
      const atlas = this.lifeAtlas("death", event, settings);
      if (!atlas) continue;
      const angle = Number.isFinite(event.angle) ? event.angle : 0, cosine = Math.cos(angle), sine = Math.sin(angle);
      const scale = event.radius / atlas.radius, extent = atlas.extent * scale;
      ctx.setTransform(this.dpr * cosine, this.dpr * sine, -this.dpr * sine, this.dpr * cosine,
        this.dpr * event.x, this.dpr * event.y);
      ctx.globalAlpha = settings.cellOpacity;
      ctx.drawImage(atlas.canvas, frame * atlas.frameSide, 0, atlas.frameSide, atlas.frameSide,
        -extent, -extent, atlas.logicalSide * scale, atlas.logicalSide * scale);
      this.metrics.drawCalls++; this.metrics.deathAnimations++;
    }
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); ctx.globalAlpha = 1;
  }

  clearBlobSprites() {
    for (const sprite of this.blobSprites) this.releaseSurface(sprite);
    this.blobSprites.clear();
    this.blobSpriteSets.fill(null);
    this.blobSpritePixels = 0;
  }

  blobSprite(level, a, b, distance, color) {
    const radiusA = Math.max(0.25, Math.round(a.radius * 4) / 4);
    const radiusB = Math.max(0.25, Math.round(b.radius * 4) / 4);
    const density = Math.min(2, this.dpr);
    let set = this.blobSpriteSets[level];
    if (!set || set.radiusA !== radiusA || set.radiusB !== radiusB || set.color !== color || set.density !== density) {
      if (set) for (const sprite of set.slots) if (sprite) {
        this.releaseSurface(sprite);
        this.blobSprites.delete(sprite);
        this.blobSpritePixels -= sprite.pixels;
      }
      set = { radiusA, radiusB, color, density, slots: Array(17).fill(null) };
      this.blobSpriteSets[level] = set;
    }
    const bin = clamp(Math.round((distance / (a.radius + b.radius) - 1) * 20), 0, 16);
    // The final bin is a zero-width neck: do not allocate/draw a blank tile.
    if (bin === 16) return null;
    let sprite = set.slots[bin];
    if (!sprite) {
      const span = (radiusA + radiusB) * (1 + bin * 0.05);
      const extent = Math.max(radiusA, radiusB) + 2;
      const logicalWidth = span + 4, logicalHeight = extent * 2;
      const pixelWidth = Math.max(1, Math.ceil(logicalWidth * density));
      const pixelHeight = Math.max(1, Math.ceil(logicalHeight * density));
      const pixels = pixelWidth * pixelHeight;
      while (this.blobSprites.size && (this.blobSprites.size >= 192 || this.blobSpritePixels + pixels > this.maximumBlobPixels)) {
        let oldest = null;
        for (const cached of this.blobSprites) if (!oldest || cached.used < oldest.used) oldest = cached;
        this.releaseSurface(oldest);
        this.blobSpritePixels -= oldest.pixels;
        oldest.owner.slots[oldest.bin] = null;
        this.blobSprites.delete(oldest);
      }
      const surface = this.createSurface(pixelWidth, pixelHeight);
      const ctx = surface.ctx;
      ctx.setTransform(density, 0, 0, density, 0, 0);
      ctx.fillStyle = color;
      const cells = this.blobTileGeometry.cells;
      cells[0].x = 2; cells[0].y = extent; cells[0].radius = radiusA;
      cells[1].x = 2 + span; cells[1].y = extent; cells[1].radius = radiusB;
      for (let band = 0; band < 2; band++) {
        ctx.globalAlpha = band ? 0.78 : 0.12;
        ctx.beginPath();
        this.blobTileGeometry.append(ctx, 0, band ? 1 : 1.14);
        ctx.fill();
        this.metrics.drawCalls++;
        this.metrics.cacheDrawCalls++;
      }
      sprite = { ...surface, span, extent, logicalWidth, logicalHeight, pixels, owner: set, bin, used: this.frameSerial };
      set.slots[bin] = sprite;
      this.blobSprites.add(sprite);
      this.blobSpritePixels += pixels;
      this.metrics.cacheBuilds++;
    }
    sprite.used = this.frameSerial;
    return sprite;
  }

  drawBlobSprites(settings) {
    const ctx = this.ctx, mesh = this.blobs, density = this.dpr;
    let draws = 0;
    ctx.globalAlpha = settings.cellOpacity;
    if (this.blobAngleNext.length < mesh.pairA.length) {
      this.blobAngleNext = new Int32Array(mesh.pairA.length);
      this.blobDistances = new Float64Array(mesh.pairA.length);
    }
    this.blobAngleHeads.fill(-1);
    for (let pair = 0; pair < mesh.pairCount; pair++) {
      const a = mesh.cells[mesh.pairA[pair]], b = mesh.cells[mesh.pairB[pair]];
      const dx = b.x - a.x, dy = b.y - a.y;
      const angle = Math.round(Math.atan2(dy, dx) * 64 / TAU) & 63;
      this.blobDistances[pair] = Math.hypot(dx, dy);
      this.blobAngleNext[pair] = this.blobAngleHeads[angle];
      this.blobAngleHeads[angle] = pair;
    }
    let transforms = 0;
    // Group by a 64-step bearing so the GPU can batch bitmap draws without a
    // transform flush per bridge. The <=2.8 degree error ends inside the heads.
    for (let angle = 0; angle < 64; angle++) {
      if (this.blobAngleHeads[angle] < 0) continue;
      const cosine = this.blobCos[angle], sine = this.blobSin[angle];
      ctx.setTransform(density * cosine, density * sine, -density * sine, density * cosine, 0, 0);
      transforms++;
      for (let pair = this.blobAngleHeads[angle]; pair >= 0; pair = this.blobAngleNext[pair]) {
        const a = mesh.cells[mesh.pairA[pair]], b = mesh.cells[mesh.pairB[pair]];
        const distance = this.blobDistances[pair];
        const level = clamp(a.level - 1, 0, 9);
        const group = settings.factionMode ? 10 + a.factionId * 10 + level : level;
        const sprite = this.blobSprite(group, a, b, distance, cellColor(a, settings));
        if (!sprite) continue;
        const sx = distance / sprite.span, sy = a.radius / sprite.owner.radiusA;
        const x = cosine * a.x + sine * a.y, y = -sine * a.x + cosine * a.y;
        ctx.drawImage(sprite.canvas, x - 2 * sx, y - sprite.extent * sy, sprite.logicalWidth * sx, sprite.logicalHeight * sy);
        draws++;
      }
    }
    ctx.setTransform(density, 0, 0, density, 0, 0);
    this.metrics.blobTransforms = transforms;
    return draws;
  }

  headSprite(cell, color, glow, intensity = 1) {
    const saved = this.cellSprites.get(cell);
    if (
      saved &&
      saved.radius === cell.radius &&
      saved.color === color &&
      saved.glow === glow &&
      saved.glowIntensity === intensity &&
      saved.dpr === this.dpr &&
      saved.sprite.canvas.width
    )
      return saved.sprite;
    const sprite = this.sprite("head", cell.radius, color, glow, intensity);
    this.cellSprites.set(cell, {
      radius: cell.radius,
      color,
      glow,
      glowIntensity: intensity,
      dpr: this.dpr,
      sprite,
      stretch: 0,
      cosine: 1,
      sine: 0,
    });
    return sprite;
  }

  sprite(kind, radius, color, glow, intensity = 1) {
    // Quantization is only a sprite-cache key; final draw scaling keeps the head's
    // visible body radius equal to the physical radius.
    const r = Math.max(0.1, Math.round(radius * 4) / 4);
    const density = Math.min(2, this.dpr);
    const key = `${kind}:${r}:${color}:${glow}:${intensity}:${density}`;
    let sprite = this.sprites.get(key);
    if (sprite) {
      this.sprites.delete(key);
      this.sprites.set(key, sprite);
      return sprite;
    }
    const padding = glow > 0 ? glow * 1.8 + 2 : 1;
    const extent = r + padding;
    const side = Math.max(2, Math.ceil(extent * 2 * density));
    const surface = this.createSurface(side, side);
    const ctx = surface.ctx;
    ctx.setTransform(density, 0, 0, density, 0, 0);
    if (glow > 0 && intensity > 0) {
      const gradient = ctx.createRadialGradient(
        extent,
        extent,
        r * 0.4,
        extent,
        extent,
        extent,
      );
      gradient.addColorStop(0, rgba(color, 0.7 * intensity));
      gradient.addColorStop(clamp(r / extent, 0.01, 0.85), rgba(color, 0.4 * intensity));
      gradient.addColorStop(
        Math.max(0.86, Math.min(0.96, (r + glow) / extent)),
        rgba(color, 0.055 * intensity),
      );
      gradient.addColorStop(1, rgba(color, 0));
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, extent * 2, extent * 2);
      this.metrics.drawCalls++;
      this.metrics.cacheDrawCalls++;
    }
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(extent, extent, r, 0, TAU);
    ctx.fill();
    this.metrics.drawCalls++;
    this.metrics.cacheDrawCalls++;
    sprite = {
      ...surface,
      extent,
      radius: r,
      size: side / density,
      pixels: side * side,
    };
    return this.storeSprite(key, sprite);
  }

  storeSprite(key, sprite) {
    while (
      this.sprites.size &&
      (this.sprites.size >= this.maximumSpriteEntries ||
        this.spritePixels + sprite.pixels > this.maximumSpritePixels)
    ) {
      const oldestKey = this.sprites.keys().next().value,
        oldest = this.sprites.get(oldestKey);
      this.sprites.delete(oldestKey);
      this.spritePixels -= oldest.pixels;
      this.releaseSurface(oldest);
    }
    this.sprites.set(key, sprite);
    this.spritePixels += sprite.pixels;
    this.metrics.cacheBuilds++;
    return sprite;
  }

  birthSprite(event, color, childColor) {
    const density = Math.min(2, this.dpr),
      saved = this.birthSprites.get(event);
    if (
      saved?.color === color &&
      saved.childColor === childColor &&
      saved.density === density &&
      saved.sprite.canvas.width
    )
      return saved.sprite;
    const key = `birth:${color}:${childColor}:${density}`;
    let sprite = this.sprites.get(key);
    if (sprite) {
      this.sprites.delete(key);
      this.sprites.set(key, sprite);
    } else {
      // One reusable annular image includes all three ripples and their soft
      // shoulders. A live echo only scales/composites this image.
      const extent = 64,
        side = Math.max(2, Math.ceil(extent * 2 * density)),
        surface = this.createSurface(side, side),
        ctx = surface.ctx;
      ctx.setTransform(density, 0, 0, density, 0, 0);
      const gradient = ctx.createRadialGradient(
        extent,
        extent,
        0,
        extent,
        extent,
        extent,
      );
      for (const [position, ringColor, alpha] of [
        [0, color, 0],
        [0.31, color, 0],
        [0.39, color, 0.04],
        [0.43, color, 0.22],
        [0.46, color, 0.025],
        [0.51, color, 0],
        [0.59, childColor, 0],
        [0.64, childColor, 0.12],
        [0.665, childColor, 0.48],
        [0.69, childColor, 0.07],
        [0.75, childColor, 0],
        [0.84, color, 0],
        [0.89, color, 0.08],
        [0.92, color, 0.72],
        [0.94, color, 0.17],
        [0.985, color, 0],
        [1, color, 0],
      ])
        gradient.addColorStop(position, rgba(ringColor, alpha));
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, extent * 2, extent * 2);
      this.metrics.drawCalls++;
      this.metrics.cacheDrawCalls++;
      sprite = this.storeSprite(key, {
        ...surface,
        extent,
        radius: extent,
        size: side / density,
        pixels: side * side,
      });
    }
    this.birthSprites.set(event, { color, childColor, density, sprite });
    return sprite;
  }

  drawBirthEchoes(simulation, settings, profile) {
    const events = simulation.birthEchoes;
    const duration = settings.birthEchoDuration ?? 5,
      opacity = clamp(settings.birthEchoOpacity ?? 0.65, 0, 1);
    if (
      settings.showBirthEchoes === false ||
      !events?.length ||
      !(duration > 0) ||
      !opacity
    )
      return;
    const maximum =
      profile.name === "low" ? 20 : profile.name === "medium" ? 32 : 48;
    const size = clamp(settings.birthEchoSize ?? 5, 1, 20),
      ctx = this.ctx;
    for (let i = Math.max(0, events.length - maximum); i < events.length; i++) {
      const event = pointAt(events, i),
        age = simulation.time - event.bornAt;
      if (!(age >= 0 && age < duration)) continue;
      const progress = age / duration,
        color = cellColor(event, settings),
        childColor = cellColor(event, settings, event.childLevel ?? event.level);
      const sprite = this.birthSprite(event, color, childColor),
        radius =
          Math.max(1, event.radius) * (0.9 + (size - 0.9) * progress ** 0.72),
        scale = radius / sprite.radius,
        extent = sprite.extent * scale;
      ctx.globalAlpha =
        opacity * Math.min(1, 0.2 + progress * 12) * (1 - progress) ** 1.8;
      ctx.drawImage(
        sprite.canvas,
        event.x - extent,
        event.y - extent,
        sprite.size * scale,
        sprite.size * scale,
      );
      this.metrics.drawCalls++;
      this.metrics.birthEchoes++;
    }
    ctx.globalAlpha = 1;
  }

  backgroundAppearanceKey(settings, environment) {
    const terrain = environment?.obstacles?.length
      ? `,${settings.islandColor ?? "#302337"},${settings.islandOpacity ?? 0.78}`
      : "";
    return `${this.canvas.width},${this.canvas.height},${this.width},${this.height},${this.dpr},${settings.colorMode || "dark"},${settings.backgroundColor},${settings.gridOpacity}${terrain},shade:${settings.walkableInnerShadow ?? 0},${settings.terrainInnerShadow ?? 0},mod:${this.modRevision}`;
  }

  vignetteAppearanceKey(settings) {
    return `${this.canvas.width},${this.canvas.height},${this.width},${this.height},${this.dpr},${settings.colorMode || "dark"},${settings.vignette}`;
  }

  sceneGradientAppearanceKey(settings) {
    // Strength is applied at composition time, so dragging its slider neither
    // rebuilds this image nor invalidates the terrain or cell caches.
    return `${this.width},${this.height},${(settings.sceneGradient ?? 0) > 0},${settings.sceneGradientLightColor ?? "#fff1d6"},${settings.sceneGradientDarkColor ?? "#182743"}`;
  }

  prepareSceneGradient(settings) {
    const key = this.sceneGradientAppearanceKey(settings);
    if (key === this.sceneGradientKey) return;
    this.releaseSurface(this.sceneGradient);
    this.sceneGradient = null;
    if (settings.sceneGradient > 0) {
      // An analytic linear gradient needs no full-resolution backing store.
      const scale = Math.min(1, 512 / Math.max(this.width, this.height));
      const width = Math.max(1, Math.round(this.width * scale));
      const height = Math.max(1, Math.round(this.height * scale));
      this.sceneGradient = this.createSurface(width, height);
      const ctx = this.sceneGradient.ctx;
      const gradient = ctx.createLinearGradient(0, 0, width, height);
      gradient.addColorStop(0, settings.sceneGradientLightColor ?? "#fff1d6");
      gradient.addColorStop(1, settings.sceneGradientDarkColor ?? "#182743");
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, width, height);
      this.metrics.cacheDrawCalls++;
      this.metrics.drawCalls++;
      this.metrics.cacheBuilds++;
      this.metrics.sceneGradientBuilds++;
    }
    this.sceneGradientKey = key;
  }

  drawEnvironment(ctx, settings, environment) {
    this.environmentPolygons = 0;
    const opacity = clamp(settings.islandOpacity ?? 0.78, 0, 1);
    if (!opacity || !environment?.obstacles?.length) return;
    const lightMode = settings.colorMode === "light";
    const color = settings.islandColor ?? "#302337",
      light = tint(color, lightMode ? "#fffaf1" : "#c3a5c9", lightMode ? 0.5 : 0.36),
      dusk = tint(color, lightMode ? "#857785" : "#0a0710", lightMode ? 0.3 : 0.65),
      shore = lightMode ? tint(color, "#665763", 0.45) : light;
    for (const obstacle of environment.obstacles) {
      const points = obstacle.points;
      if (
        !points ||
        points.length < 3 ||
        points.some((point) => !Number.isFinite(point.x + point.y))
      )
        continue;
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (const point of points) {
        minX = Math.min(minX, point.x);
        minY = Math.min(minY, point.y);
        maxX = Math.max(maxX, point.x);
        maxY = Math.max(maxY, point.y);
      }
      const width = maxX - minX,
        height = maxY - minY;
      if (!(width > 0 && height > 0)) continue;
      polygonPath(ctx, points);
      ctx.fillStyle = rgba(color, opacity);
      ctx.fill();
      this.metrics.drawCalls++;
      this.metrics.cacheDrawCalls++;
      ctx.save();
      ctx.clip();
      // Broad analytic gradients create cloudy stone/glass depth entirely
      // inside the coastline. No live blur, textures, or extra surfaces.
      const clouds = [
        [0.24, 0.18, 0.83, light, 0.22],
        [0.78, 0.72, 0.76, dusk, 0.4],
        [0.68, 0.23, 0.46, light, 0.1],
      ];
      const extent = Math.hypot(width, height);
      for (const [x, y, scale, cloudColor, alpha] of clouds) {
        const cx = minX + width * x,
          cy = minY + height * y;
        const gradient = ctx.createRadialGradient(
          cx,
          cy,
          0,
          cx,
          cy,
          Math.max(1, extent * scale),
        );
        gradient.addColorStop(0, rgba(cloudColor, opacity * alpha));
        gradient.addColorStop(0.42, rgba(cloudColor, opacity * alpha * 0.52));
        gradient.addColorStop(1, rgba(cloudColor, 0));
        ctx.fillStyle = gradient;
        ctx.fillRect(minX, minY, width, height);
        this.metrics.drawCalls++;
        this.metrics.cacheDrawCalls++;
      }
      // Keep both fine edge strokes clipped so light never bleeds into water.
      // Border partitions meet at viewport corners; only their interior coast
      // is visible, never the corner-to-coast partition seams.
      if (obstacle.kind === "border")
        coastlinePath(ctx, points, this.width, this.height);
      else polygonPath(ctx, points);
      ctx.lineJoin = "round";
      ctx.lineWidth = 2;
      ctx.strokeStyle = rgba(shore, opacity * (lightMode ? 0.27 : 0.13));
      ctx.stroke();
      ctx.lineWidth = 0.65;
      ctx.strokeStyle = rgba(shore, opacity * (lightMode ? 0.62 : 0.3));
      ctx.stroke();
      this.metrics.drawCalls += 2;
      this.metrics.cacheDrawCalls += 2;
      ctx.restore();
      this.environmentPolygons++;
    }
  }

  prepareTerrainTexture(settings, environment = null) {
    const key = this.backgroundAppearanceKey(settings, environment);
    const hasTerrain = environment?.obstacles?.length > 0;
    const environmentChanged =
      (hasTerrain || this.backgroundEnvironment?.obstacles?.length > 0) &&
      (this.backgroundEnvironment !== environment ||
        this.backgroundEnvironmentVersion !== environment?.version);
    if (this.backgroundKey !== key || environmentChanged) {
      this.releaseSurface(this.background);
      this.background = this.createSurface(
        this.canvas.width,
        this.canvas.height,
        false,
      );
      const ctx = this.background.ctx;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.fillStyle = settings.backgroundColor;
      ctx.fillRect(0, 0, this.width, this.height);
      this.metrics.drawCalls++;
      this.metrics.cacheDrawCalls++;
      if (this.modGraphics) {
        const draws = this.modGraphics.drawPlayground(ctx, this.width, this.height);
        this.metrics.drawCalls += draws; this.metrics.cacheDrawCalls += draws;
      }
      if (settings.gridOpacity > 0) {
        ctx.strokeStyle = settings.colorMode === "light"
          ? `rgba(108,91,110,${settings.gridOpacity})`
          : `rgba(182,126,184,${settings.gridOpacity})`;
        ctx.lineWidth = 0.6;
        ctx.beginPath();
        for (let x = (this.width / 2) % 48; x < this.width; x += 48) {
          ctx.moveTo(x, 0);
          ctx.lineTo(x, this.height);
        }
        for (let y = (this.height / 2) % 48; y < this.height; y += 48) {
          ctx.moveTo(0, y);
          ctx.lineTo(this.width, y);
        }
        ctx.stroke();
        this.metrics.drawCalls++;
        this.metrics.cacheDrawCalls++;
      }
      if (this.modGraphics?.mod.terrain.filler) {
        const draws = this.modGraphics.drawTerrain(ctx, environment, this.width, this.height, clamp(settings.islandOpacity ?? 0.78, 0, 1));
        this.metrics.drawCalls += draws; this.metrics.cacheDrawCalls += draws;
        this.environmentPolygons = environment?.obstacles?.length || 0;
      } else this.drawEnvironment(ctx, settings, environment);
      if (this.modGraphics) {
        const draws = this.modGraphics.drawBorders(ctx, environment, this.width, this.height, clamp(settings.islandOpacity ?? 0.78, 0, 1));
        this.metrics.drawCalls += draws; this.metrics.cacheDrawCalls += draws;
      }
      // This static, distance-based shade is shared by procedural terrain and
      // mod textures. Bake it into the existing background, never per cell.
      const builds = this.terrainShading.builds;
      const shade = this.terrainShading.prepare(environment, this.width, this.height,
        settings.walkableInnerShadow ?? 0, settings.terrainInnerShadow ?? 0);
      this.metrics.terrainShadeBuilds += this.terrainShading.builds - builds;
      if (shade) {
        ctx.drawImage(shade, 0, 0, this.width, this.height);
        this.metrics.drawCalls++;
        this.metrics.cacheDrawCalls++;
      }
      this.backgroundKey = key;
      this.backgroundEnvironment = environment;
      this.backgroundEnvironmentVersion = environment?.version;
      this.metrics.cacheBuilds++;
      this.metrics.environmentBuilds++;
    }
    return this.background.canvas;
  }

  prepareBackground(settings, environment) {
    this.prepareTerrainTexture(settings, environment);
    const vignetteKey = this.vignetteAppearanceKey(settings);
    if (this.vignetteKey !== vignetteKey) {
      this.releaseSurface(this.vignette);
      this.vignette = null;
      if (settings.vignette > 0) {
        this.vignette = this.createSurface(
          this.canvas.width,
          this.canvas.height,
        );
        const ctx = this.vignette.ctx;
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        const gradient = ctx.createRadialGradient(
          this.width * 0.5,
          this.height * 0.48,
          Math.min(this.width, this.height) * 0.2,
          this.width * 0.5,
          this.height * 0.5,
          Math.hypot(this.width, this.height) * 0.65,
        );
        gradient.addColorStop(0, "#0000");
        gradient.addColorStop(1, settings.colorMode === "light"
          ? `rgba(104,85,74,${settings.vignette * 0.18})`
          : `rgba(0,0,0,${settings.vignette})`);
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, this.width, this.height);
        this.metrics.drawCalls++;
        this.metrics.cacheDrawCalls++;
      }
      this.vignetteKey = vignetteKey;
      this.metrics.cacheBuilds++;
    }
    this.prepareSceneGradient(settings);
  }

  tailBoundary(segment, age, halfWidth, glow, output) {
    const geometry = this.geometry;
    const span = geometry.age[segment + 1] - geometry.age[segment];
    const t =
      span > 1e-12 ? clamp((age - geometry.age[segment]) / span, 0, 1) : 0;
    output[0] =
      geometry.x[segment] + (geometry.x[segment + 1] - geometry.x[segment]) * t;
    output[1] =
      geometry.y[segment] + (geometry.y[segment + 1] - geometry.y[segment]) * t;
    let nx =
      geometry.normalX[segment] +
      (geometry.normalX[segment + 1] - geometry.normalX[segment]) * t;
    let ny =
      geometry.normalY[segment] +
      (geometry.normalY[segment + 1] - geometry.normalY[segment]) * t;
    const normalLength = Math.hypot(nx, ny) || 1;
    output[2] = nx / normalLength;
    output[3] = ny / normalLength;
    const remaining = Math.max(0, 1 - age);
    output[4] = halfWidth * remaining ** 1.15;
    output[5] = output[4] + glow * 0.3 * Math.sqrt(remaining);
  }

  appendTailPoint(batch, x, y, nx, ny, width, haloWidth, side, halo) {
    batch.core.point(x + nx * width * side, y + ny * width * side);
    if (halo)
      batch.halo.point(x + nx * haloWidth * side, y + ny * haloWidth * side);
  }

  collectTail(cell, settings, profile) {
    const geometry = this.geometry.sample(cell, profile.tailPoints);
    if (geometry.count < 2 || settings.tailOpacity <= 0) return;
    const halfWidth = cell.radius * 0.75 * settings.tailWidth;
    const glow = getGlowRadius(settings);
    const halo = glow > 0;
    for (let i = 0; i < geometry.count; i++) {
      const remaining = Math.max(0, 1 - geometry.age[i]);
      this.halfWidths[i] = halfWidth * remaining ** 1.15;
      this.haloWidths[i] =
        this.halfWidths[i] + glow * 0.3 * Math.sqrt(remaining);
    }
    const bands = clamp(Math.floor(profile.opacityBands), 1, 8);
    const level = clamp(cell.level - 1, 0, 9);
    const lastPoint = geometry.count - 1;
    let firstSegment = 0,
      lastSegment = 0;
    for (let band = 0; band < bands; band++) {
      // Absolute history age makes all cells in a level/band share one alpha.
      const lower = Math.max(geometry.age[0], band / bands);
      const upper = Math.min(geometry.age[lastPoint], (band + 1) / bands);
      if (upper - lower <= 1e-10) continue;
      while (
        firstSegment < lastPoint - 1 &&
        geometry.age[firstSegment + 1] <= lower
      )
        firstSegment++;
      if (lastSegment < firstSegment) lastSegment = firstSegment;
      while (
        lastSegment < lastPoint - 1 &&
        geometry.age[lastSegment + 1] < upper
      )
        lastSegment++;
      const batch = this.tailBatches[level * 8 + band];
      this.tailBoundary(
        firstSegment,
        lower,
        halfWidth,
        glow,
        this.boundaryStart,
      );
      this.tailBoundary(
        lastSegment,
        upper,
        halfWidth,
        glow,
        this.boundaryEnd,
      );
      const start = this.boundaryStart,
        end = this.boundaryEnd;
      this.appendTailPoint(
        batch,
        start[0],
        start[1],
        start[2],
        start[3],
        start[4],
        start[5],
        1,
        halo,
      );
      for (let i = firstSegment + 1; i <= lastSegment; i++)
        this.appendTailPoint(
          batch,
          geometry.x[i],
          geometry.y[i],
          geometry.normalX[i],
          geometry.normalY[i],
          this.halfWidths[i],
          this.haloWidths[i],
          1,
          halo,
        );
      this.appendTailPoint(
        batch,
        end[0],
        end[1],
        end[2],
        end[3],
        end[4],
        end[5],
        1,
        halo,
      );
      this.appendTailPoint(
        batch,
        end[0],
        end[1],
        end[2],
        end[3],
        end[4],
        end[5],
        -1,
        halo,
      );
      for (let i = lastSegment; i > firstSegment; i--)
        this.appendTailPoint(
          batch,
          geometry.x[i],
          geometry.y[i],
          geometry.normalX[i],
          geometry.normalY[i],
          this.halfWidths[i],
          this.haloWidths[i],
          -1,
          halo,
        );
      this.appendTailPoint(
        batch,
        start[0],
        start[1],
        start[2],
        start[3],
        start[4],
        start[5],
        -1,
        halo,
      );
      batch.core.close();
      if (halo) batch.halo.close();
    }
  }

  removeTailEntry(cell) {
    const entry = this.tailCache.get(cell);
    if (!entry) return;
    this.tailPixels -= entry.pixels || 0;
    this.releaseSurface(entry);
    this.tailCache.delete(cell);
  }

  clearTails() {
    for (const cell of this.tailCache.keys()) this.removeTailEntry(cell);
    this.tailPixels = 0;
  }

  makeTailRoom(pixels, protectedEntry) {
    while (this.tailPixels + pixels > this.maximumTailPixels) {
      let victim = null;
      for (const entry of this.tailCache.values())
        if (
          entry !== protectedEntry &&
          entry.pixels &&
          (!victim || entry.lastSeen < victim.lastSeen)
        )
          victim = entry;
      if (!victim) break;
      this.removeTailEntry(victim.cell);
    }
  }

  tailRootIndex(entry, history) {
    const anchor = entry.rootAnchor;
    if (!anchor || anchor.x !== entry.rootAnchorX || anchor.y !== entry.rootAnchorY)
      return -1;
    // Circular histories keep anchors in stable slots until overwritten. Find
    // the cached root in O(1), independent of tail length or cells' movement.
    if (entry.rootSlot >= 0 && history.newestFirst && history.capacity) {
      const newest = (history.start + history.size - 1) % history.capacity;
      const index = (newest - entry.rootSlot + history.capacity) % history.capacity;
      return index < history.size && pointAt(history, index) === anchor ? index : -1;
    }
    // Manual/legacy histories have no slot metadata; keep fallback work bounded.
    for (let i = 0, count = Math.min(history.length, 512); i < count; i++)
      if (pointAt(history, i) === anchor) return i;
    return -1;
  }

  collectTailNeck(entry, cell, settings, profile) {
    if (
      !entry.canvas ||
      (cell.x === entry.x && cell.y === entry.y &&
        (cell.tail.version ?? 0) === entry.version)
    ) return;
    const root = this.tailRootIndex(entry, cell.tail);
    if (root < 0) return;
    const maximum = clamp(Math.floor(profile.tailPoints), 2, this.neckX.length);
    const middle = Math.min(root, maximum - 2);
    let count = 1;
    this.neckX[0] = cell.x;
    this.neckY[0] = cell.y;
    // Read a fixed number of real positional samples, never a heading-derived
    // curve. Even a long/looped history cannot increase this per-frame work.
    for (let i = 0; i < middle; i++) {
      const index = middle === root ? i : Math.floor((root - 1) * i / Math.max(1, middle - 1));
      const point = pointAt(cell.tail, index);
      if (Math.abs(point.x - this.neckX[count - 1]) + Math.abs(point.y - this.neckY[count - 1]) < 1e-8)
        continue;
      this.neckX[count] = point.x;
      this.neckY[count++] = point.y;
    }
    if (Math.abs(entry.rootX - this.neckX[count - 1]) + Math.abs(entry.rootY - this.neckY[count - 1]) > 1e-8) {
      this.neckX[count] = entry.rootX;
      this.neckY[count++] = entry.rootY;
    }
    if (count < 2) return;
    this.neckDistance[0] = 0;
    for (let i = 1; i < count; i++)
      this.neckDistance[i] = this.neckDistance[i - 1] + Math.hypot(this.neckX[i] - this.neckX[i - 1], this.neckY[i] - this.neckY[i - 1]);
    const total = this.neckDistance[count - 1];
    if (total < 1e-8) return;
    const halfWidth = cell.radius * 0.75 * settings.tailWidth;
    const glow = getGlowRadius(settings);
    for (let i = 0; i < count; i++) {
      if (i === count - 1) {
        this.neckNormalX[i] = entry.rootNormalX;
        this.neckNormalY[i] = entry.rootNormalY;
        this.neckWidth[i] = entry.rootWidth;
        this.neckHaloWidth[i] = entry.rootHaloWidth;
      } else {
        const before = Math.max(0, i - 1), after = i + 1;
        const dx = this.neckX[after] - this.neckX[before];
        const dy = this.neckY[after] - this.neckY[before];
        const span = Math.hypot(dx, dy) || 1;
        this.neckNormalX[i] = -dy / span;
        this.neckNormalY[i] = dx / span;
        const remaining = Math.max(0, 1 - entry.rootAge * this.neckDistance[i] / total);
        this.neckWidth[i] = halfWidth * remaining ** 1.15;
        this.neckHaloWidth[i] = this.neckWidth[i] + glow * 0.3 * Math.sqrt(remaining);
      }
    }
    const level = clamp(cell.level - 1, 0, 9);
    const palette = settings.factionMode && Number.isInteger(cell.factionId) && cell.factionId >= 0 && cell.factionId < 8
      ? (cell.factionId + 1) * 10 + level : level;
    const band = clamp(Math.floor(entry.rootAge * entry.opacityBands), 0, entry.opacityBands - 1);
    const slot = palette * 36 + entry.opacityBands * (entry.opacityBands - 1) / 2 + band;
    let batch = this.tailNeckBatches[slot];
    if (!batch) {
      batch = { core: new PolygonBatch(), halo: new PolygonBatch() };
      this.tailNeckBatches[slot] = batch;
    }
    if (!batch.core.polygons) this.tailNeckActive.push(batch);
    batch.color = entry.color;
    batch.opacity = settings.tailOpacity * (1 - (band + 0.5) / entry.opacityBands) ** 0.8;
    for (let side = 1; side >= -1; side -= 2) {
      for (let j = 0; j < count; j++) {
        const i = side === 1 ? j : count - 1 - j;
        const x = this.neckX[i], y = this.neckY[i];
        const nx = this.neckNormalX[i] * side, ny = this.neckNormalY[i] * side;
        batch.core.point(x + nx * this.neckWidth[i], y + ny * this.neckWidth[i]);
        if (glow > 0)
          batch.halo.point(x + nx * this.neckHaloWidth[i], y + ny * this.neckHaloWidth[i]);
      }
    }
    batch.core.close();
    if (glow > 0) batch.halo.close();
    this.metrics.tailNeckPoints += count;
  }

  rebuildTail(entry, cell, settings, profile, nowMs, population) {
    const started = now(),
      level = clamp(cell.level - 1, 0, 9);
    const glow = getGlowRadius(settings), intensity = getGlowIntensity(settings);
    const bands = clamp(Math.floor(profile.opacityBands), 1, 8);
    for (let i = 0; i < 8; i++) {
      this.tailBatches[level * 8 + i].core.reset();
      this.tailBatches[level * 8 + i].halo.reset();
    }
    this.collectTail(cell, settings, profile);
    const geometry = this.geometry,
      count = geometry.count;
    entry.pointCount = count;
    entry.rootAnchor = null;
    entry.rootSlot = -1;
    if (count < 2) {
      if (entry.canvas) {
        this.tailPixels -= entry.pixels;
        this.releaseSurface(entry);
        entry.canvas = null;
        entry.ctx = null;
        entry.pixels = 0;
      }
    } else {
      entry.rootX = geometry.x[0];
      entry.rootY = geometry.y[0];
      entry.rootAge = geometry.age[0];
      entry.rootNormalX = geometry.normalX[0];
      entry.rootNormalY = geometry.normalY[0];
      entry.rootWidth = this.halfWidths[0];
      entry.rootHaloWidth = this.haloWidths[0];
      entry.rootAnchor = pointAt(cell.tail, geometry.rootHistoryIndex);
      entry.rootAnchorX = entry.rootAnchor?.x;
      entry.rootAnchorY = entry.rootAnchor?.y;
      if (cell.tail.newestFirst && cell.tail.capacity)
        entry.rootSlot = (cell.tail.start + cell.tail.size - 1 - geometry.rootHistoryIndex + cell.tail.capacity) % cell.tail.capacity;
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (let i = 0; i < count; i++) {
        const width =
          glow > 0 ? this.haloWidths[i] : this.halfWidths[i];
        const dx = Math.abs(geometry.normalX[i] * width),
          dy = Math.abs(geometry.normalY[i] * width);
        minX = Math.min(minX, geometry.x[i] - dx);
        minY = Math.min(minY, geometry.y[i] - dy);
        maxX = Math.max(maxX, geometry.x[i] + dx);
        maxY = Math.max(maxY, geometry.y[i] + dy);
      }
      minX -= 2;
      minY -= 2;
      maxX += 2;
      maxY += 2;
      const width = Math.max(1, maxX - minX),
        height = Math.max(1, maxY - minY);
      const share = Math.max(
        1,
        Math.floor(this.maximumTailPixels / Math.max(1, population)),
      );
      let density = Math.min(
        this.dpr,
        512 / Math.max(width, height),
        Math.sqrt(share / (width * height)) * 0.9,
      );
      let pixelWidth = 1,
        pixelHeight = 1;
      for (let attempt = 0; attempt < 24; attempt++) {
        const quantum = share >= 256 && attempt < 12 ? 16 : 1;
        pixelWidth = Math.max(
          1,
          Math.ceil((width * density) / quantum) * quantum,
        );
        pixelHeight = Math.max(
          1,
          Math.ceil((height * density) / quantum) * quantum,
        );
        if (pixelWidth * pixelHeight <= share) break;
        density *= 0.8;
      }
      // Keep a little tile headroom so subpixel bounds do not repeatedly grow
      // and shrink a backing store. The budget is checked after quantization.
      if ((pixelWidth + 16) * (pixelHeight + 16) <= share) {
        pixelWidth += 16;
        pixelHeight += 16;
      }
      const fitsExisting =
        entry.canvas &&
        entry.pixels <= share &&
        entry.dpr === this.dpr &&
        entry.canvas.width >= Math.ceil(width * entry.density) &&
        entry.canvas.height >= Math.ceil(height * entry.density);
      if (fitsExisting) density = entry.density;
      else {
        if (entry.canvas && entry.pixels <= share && entry.dpr === this.dpr) {
          density = Math.min(density, entry.density);
          const requiredWidth = Math.ceil((width * density) / 16) * 16;
          const requiredHeight = Math.ceil((height * density) / 16) * 16;
          pixelWidth = Math.max(entry.canvas.width, requiredWidth + 16);
          pixelHeight = Math.max(entry.canvas.height, requiredHeight + 16);
          if (pixelWidth * pixelHeight > share) {
            // A long rotating tail can require both historical width and height
            // peaks. Fit that envelope once rather than evicting visible tails.
            const envelopeWidth = Math.max(
              width,
              entry.canvas.width / entry.density,
            );
            const envelopeHeight = Math.max(
              height,
              entry.canvas.height / entry.density,
            );
            density = Math.min(
              density,
              Math.sqrt(share / (envelopeWidth * envelopeHeight)) * 0.85,
            );
            if (density >= 1 / 16) density = Math.floor(density * 16) / 16;
            for (let attempt = 0; attempt < 24; attempt++) {
              const quantum = share >= 256 && attempt < 12 ? 16 : 1;
              pixelWidth = Math.max(
                1,
                Math.ceil((envelopeWidth * density) / quantum) * quantum,
              );
              pixelHeight = Math.max(
                1,
                Math.ceil((envelopeHeight * density) / quantum) * quantum,
              );
              if (pixelWidth * pixelHeight <= share) break;
              density *= 0.8;
            }
          }
        }
        // A density/origin change can leave the same physical dimensions. In
        // that case keep the actual canvas and context instead of recreating it.
        const sameCapacity =
          entry.canvas &&
          entry.canvas.width === pixelWidth &&
          entry.canvas.height === pixelHeight;
        if (!sameCapacity) {
          this.tailPixels -= entry.pixels || 0;
          if (entry.canvas) this.releaseSurface(entry);
          this.makeTailRoom(pixelWidth * pixelHeight, entry);
          const surface = this.createSurface(
            pixelWidth,
            pixelHeight,
            true,
            true,
          );
          entry.canvas = surface.canvas;
          entry.ctx = surface.ctx;
          entry.pixels = pixelWidth * pixelHeight;
          this.tailPixels += entry.pixels;
          this.tailCacheAllocations++;
          this.metrics.cacheBuilds++;
        }
      }
      entry.density = density;
      const ctx = entry.ctx;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, entry.canvas.width, entry.canvas.height);
      ctx.setTransform(
        density,
        0,
        0,
        density,
        -minX * density,
        -minY * density,
      );
      ctx.fillStyle = cellColor(cell, settings);
      let draws = 1;
      for (let band = 0; band < bands; band++) {
        const batch = this.tailBatches[level * 8 + band];
        if (!batch.core.polygons) continue;
        const opacity =
          settings.tailOpacity * (1 - (band + 0.5) / bands) ** 0.8;
        if (glow > 0 && intensity > 0) {
          ctx.globalAlpha = opacity * 0.12 * intensity;
          if (batch.halo.fill(ctx)) draws++;
        }
        ctx.globalAlpha = opacity;
        if (batch.core.fill(ctx)) draws++;
        this.metrics.tailBatchCount++;
      }
      ctx.globalAlpha = 1;
      this.metrics.drawCalls += draws;
      this.metrics.cacheDrawCalls += draws;
      entry.offsetX = minX - cell.x;
      entry.offsetY = minY - cell.y;
      entry.cssWidth = entry.canvas.width / density;
      entry.cssHeight = entry.canvas.height / density;
    }
    entry.history = cell.tail;
    entry.version = cell.tail.version ?? 0;
    entry.length = cell.tail.length;
    entry.capacity = cell.tail.capacity ?? entry.length;
    entry.distanceLimit = Number.isFinite(cell.tail.distanceLimit)
      ? Math.max(0, cell.tail.distanceLimit)
      : Infinity;
    entry.x = cell.x;
    entry.y = cell.y;
    entry.radius = cell.radius;
    entry.level = cell.level;
    entry.color = cellColor(cell, settings);
    entry.glowRadius = glow;
    entry.glowIntensity = intensity;
    entry.tailWidth = settings.tailWidth;
    entry.tailOpacity = settings.tailOpacity;
    entry.tailPoints = profile.tailPoints;
    entry.opacityBands = profile.opacityBands;
    entry.dpr = this.dpr;
    entry.sceneTime = this.currentSceneTime;
    const hz =
      profile.name === "low" || profile.tailPoints <= 10
        ? 12
        : profile.name === "medium" || profile.tailPoints <= 16
          ? 20
          : 30;
    const period = 1000 / hz,
      phase = ((cell.id * 0.61803398875) % 1) * period;
    entry.nextBuildAt =
      (Math.floor((nowMs - phase) / period) + 1) * period + phase;
    this.metrics.tailCacheRebuilds++;
    this.metrics.tailCacheRebuildMs += now() - started;
  }

  drawTails(simulation, settings, profile, nowMs) {
    const cells = simulation.cells;
    const glow = getGlowRadius(settings), intensity = getGlowIntensity(settings);
    this.ctx.globalAlpha = 1;
    if (
      this.tailSimulation !== simulation ||
      simulation.time < (this.tailSceneTime ?? -Infinity) ||
      (this.tailFirstCell &&
        cells[0] &&
        this.tailFirstCell.id === cells[0].id &&
        this.tailFirstCell !== cells[0])
    )
      this.clearTails();
    this.tailSimulation = simulation;
    this.tailSceneTime = simulation.time;
    this.tailFirstCell = cells[0];
    this.currentSceneTime = simulation.time;
    this.frameSerial++;
    for (const batch of this.tailNeckActive) {
      batch.core.reset();
      batch.halo.reset();
    }
    this.tailNeckActive.length = 0;
    for (const [cell] of this.tailCache)
      if (cell.alive === false) this.removeTailEntry(cell);
    if (settings.tailOpacity > 0)
      for (const cell of cells) {
        const birthFrame = birthAnimationFrame(cell, simulation.time, settings);
        if (birthFrame >= 0 && birthFrame < LIFE_ANIMATION_FRAMES - 1) continue;
        let entry = this.tailCache.get(cell);
        if (!entry) {
          entry = {
            cell,
            canvas: null,
            ctx: null,
            pixels: 0,
            version: -Infinity,
            nextBuildAt: -Infinity,
            pointCount: 0,
          };
          this.tailCache.set(cell, entry);
        }
        entry.lastSeen = this.frameSerial;
        const history = cell.tail,
          length = history.length,
          capacity = history.capacity ?? length,
          version = history.version ?? 0,
          distanceLimit = Number.isFinite(history.distanceLimit)
            ? Math.max(0, history.distanceLimit)
            : Infinity;
        const color = cellColor(cell, settings);
        const hardChange =
          entry.radius !== cell.radius ||
          entry.level !== cell.level ||
          entry.color !== color ||
          entry.glowRadius !== glow ||
          entry.glowIntensity !== intensity ||
          entry.tailWidth !== settings.tailWidth ||
          entry.tailOpacity !== settings.tailOpacity ||
          entry.history !== history ||
          entry.length !== length ||
          entry.capacity !== capacity ||
          entry.distanceLimit !== distanceLimit;
        const profileChange =
          entry.tailPoints !== profile.tailPoints ||
          entry.opacityBands !== profile.opacityBands ||
          entry.dpr !== this.dpr;
        const sourceChanged =
          version !== entry.version ||
          cell.x !== entry.x ||
          cell.y !== entry.y;
        if (
          hardChange ||
          (entry.canvas && this.tailRootIndex(entry, history) < 0) ||
          version - entry.version >= Math.max(1, capacity / 2) ||
          (profileChange &&
            (nowMs >= entry.nextBuildAt ||
              entry.sceneTime === simulation.time)) ||
          (sourceChanged && nowMs >= entry.nextBuildAt)
        )
          this.rebuildTail(entry, cell, settings, profile, nowMs, cells.length);
        this.metrics.tailPoints += entry.pointCount;
        if (entry.canvas && entry.canvas.width) {
          // History is in world coordinates: never pivot or drag old tail
          // positions with a new heading. Only the small neck follows motion.
          this.ctx.drawImage(
            entry.canvas,
            entry.x + entry.offsetX,
            entry.y + entry.offsetY,
            entry.cssWidth,
            entry.cssHeight,
          );
          this.metrics.drawCalls++;
          this.collectTailNeck(entry, cell, settings, profile);
        }
      }
    for (const batch of this.tailNeckActive) {
      this.ctx.fillStyle = batch.color;
      if (glow > 0 && intensity > 0) {
        this.ctx.globalAlpha = batch.opacity * 0.12 * intensity;
        if (batch.halo.fill(this.ctx)) {
          this.metrics.drawCalls++;
          this.metrics.tailNeckDrawCalls++;
        }
      }
      this.ctx.globalAlpha = batch.opacity;
      if (batch.core.fill(this.ctx)) {
        this.metrics.drawCalls++;
        this.metrics.tailNeckDrawCalls++;
      }
    }
    for (const [cell, entry] of this.tailCache)
      if (entry.lastSeen !== this.frameSerial) this.removeTailEntry(cell);
    this.ctx.globalAlpha = 1;
  }

  drawMemory(cell, simulation, settings, profile, nowMs) {
    const history = cell.memory;
    const changedObserver =
      (!history?._sharedMemory &&
        (this.memoryObserver !== cell || this.memoryCellId !== cell.id)) ||
      this.memorySource !== simulation ||
      this.memoryHistory !== history ||
      this.memoryObserverLevel !== cell.level ||
      this.memoryObserverFaction !== cell.factionId ||
      this.memoryFactionMode !== !!settings.factionMode;
    const pausedUpdate =
      this.memoryHistoryVersion !== history?.version &&
      simulation.time === this.memorySceneTime;
    const sceneReset = simulation.time < this.memorySceneTime;
    if (
      this.memoryDirty ||
      changedObserver ||
      pausedUpdate ||
      sceneReset ||
      nowMs - this.memoryBuiltAt >= 1000 / Math.max(1, profile.mindmapHz)
    ) {
      if (!this.memoryLayer)
        this.memoryLayer = this.createSurface(
          this.canvas.width,
          this.canvas.height,
        );
      const ctx = this.memoryLayer.ctx;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.metrics.drawCalls++;
      this.metrics.cacheDrawCalls++;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      let marks = 0;
      const colors = settings.colorMode === "light" ? LIGHT_MEMORY_COLORS : MEMORY_COLORS;
      for (const mark of history) {
        const strength = simulation.getMemoryStrength
          ? simulation.getMemoryStrength(mark)
          : mark.strength;
        if (!(strength > 0.02)) continue;
        const kind = simulation.getMemoryKind
          ? simulation.getMemoryKind(cell, mark)
          : mark.kind;
        const radius = Math.max(2, (mark.level || 1) * 1.8),
          color = colors[kind] || colors.friend;
        const sprite = this.sprite("memory", radius, color, 18);
        const scale = radius / sprite.radius,
          extent = sprite.extent * scale;
        ctx.globalAlpha = clamp(strength * 0.42, 0, 0.42);
        ctx.drawImage(
          sprite.canvas,
          mark.x - extent,
          mark.y - extent,
          sprite.size * scale,
          sprite.size * scale,
        );
        this.metrics.drawCalls++;
        this.metrics.cacheDrawCalls++;
        marks++;
      }
      ctx.globalAlpha = 1;
      this.memoryMarks = marks;
      this.memoryCellId = cell.id;
      this.memoryObserver = cell;
      this.memorySource = simulation;
      this.memoryHistory = history;
      this.memoryHistoryVersion = history?.version;
      this.memoryObserverLevel = cell.level;
      this.memoryObserverFaction = cell.factionId;
      this.memoryFactionMode = !!settings.factionMode;
      this.memorySceneTime = simulation.time;
      this.memoryBuiltAt = nowMs;
      this.memoryDirty = false;
      this.metrics.overlayRefreshes++;
    }
    const ctx = this.ctx;
    ctx.globalAlpha = Math.exp(
      (-3.5 * Math.max(0, simulation.time - this.memorySceneTime)) /
        Math.max(0.001, settings.memoryDuration),
    );
    ctx.drawImage(this.memoryLayer.canvas, 0, 0, this.width, this.height);
    this.metrics.drawCalls++;
    ctx.globalAlpha = 1;
    ctx.strokeStyle = settings.colorMode === "light" ? "#75637f55" : "#dac0e722";
    ctx.lineWidth = 0.7;
    ctx.setLineDash([3, 7]);
    ctx.beginPath();
    ctx.arc(cell.x, cell.y, cell.vision || settings.visionDistance, 0, TAU);
    ctx.stroke();
    this.metrics.drawCalls++;
    ctx.setLineDash([]);
    this.metrics.memoryMarks = this.memoryMarks || 0;
  }

  render({
    simulation,
    settings,
    profile,
    mindmap = false,
    axes = false,
    selectedId = null,
    nowMs = now(),
  }) {
    const started = now(),
      ctx = this.ctx,
      metrics = this.metrics;
    metrics.drawCalls = 0;
    metrics.tailPoints = 0;
    metrics.tailBatchCount = 0;
    metrics.memoryMarks = 0;
    metrics.overlayRefreshes = 0;
    metrics.cacheBuilds = 0;
    metrics.cacheDrawCalls = 0;
    metrics.tailCacheRebuilds = 0;
    metrics.tailCacheRebuildMs = 0;
    metrics.tailNeckPoints = 0;
    metrics.tailNeckDrawCalls = 0;
    metrics.environmentBuilds = 0;
    metrics.terrainShadeBuilds = 0;
    metrics.sceneGradientBuilds = 0;
    metrics.sceneGradientDraws = 0;
    metrics.birthEchoes = 0;
    metrics.birthAnimations = 0;
    metrics.deathAnimations = 0;
    metrics.lifeAnimationFallbacks = 0;
    metrics.lifeAtlasBuilds = 0;
    metrics.blobPairs = metrics.blobCandidates = metrics.blobDrawCalls = 0;
    metrics.blobTransforms = 0;
    metrics.blobBuildMs = 0;
    if (settings !== this.appearanceSource) this.invalidateAppearance(settings);
    settings = this.visualSettings;
    const mod = this.modGraphics;
    mod?.beginFrame();
    if (!mod) this.prepareLifeAnimations(simulation, settings, profile);
    this.prepareBackground(settings, simulation.environment);
    ctx.globalAlpha = 1;
    ctx.drawImage(this.background.canvas, 0, 0, this.width, this.height);
    metrics.drawCalls++;
    if (!mod || mod.options.birthEcho !== false) this.drawBirthEchoes(simulation, settings, profile);
    let selected = simulation.cells[0];
    if (selectedId !== null)
      for (const cell of simulation.cells)
        if (cell.id === selectedId) {
          selected = cell;
          break;
        }
    if (mindmap && selected)
      this.drawMemory(selected, simulation, settings, profile, nowMs);
    if (!mod) for (const corpse of simulation.corpses) {
      ctx.globalAlpha =
        (settings.showLifeAnimations === false ? 0.25 : 0.12) *
        clamp(
          1 -
            (simulation.time - corpse.diedAt) /
              Math.max(0.001, settings.corpseDuration),
          0,
          1,
        );
      ctx.fillStyle = cellColor(corpse, settings);
      ctx.beginPath();
      const residue = settings.showLifeAnimations === false ? corpse.radius || 5 : Math.max(1, (corpse.radius || 5) * 0.22);
      ctx.arc(corpse.x, corpse.y, residue, 0, TAU);
      ctx.fill();
      metrics.drawCalls++;
    }
    if (mod) mod.drawTails(ctx, simulation, settings, profile, nowMs, this.geometry, this.dpr);
    else this.drawTails(simulation, settings, profile, nowMs);
    if (!mod && settings.showCellBlobs !== false && this.lifeBlobCells.length > 1) {
      const blobStart = now();
      this.blobs.build(this.lifeBlobCells, this.width, this.height, simulation.environment, settings.factionMode);
      metrics.blobPairs = this.blobs.pairCount;
      metrics.blobCandidates = this.blobs.candidateCount;
      metrics.blobBuildMs = now() - blobStart;
      metrics.blobDrawCalls = this.drawBlobSprites(settings);
      metrics.drawCalls += metrics.blobDrawCalls;
    }
    metrics.blobAllocations = this.blobs.allocationCount;
    metrics.blobCacheEntries = this.blobSprites.size;
    metrics.blobCacheBytes = this.blobSpritePixels * 4;
    const glow = getGlowRadius(settings), glowIntensity = getGlowIntensity(settings);
    let headTransformed = false;
    if (mod) mod.drawHeads(ctx, simulation.cells, simulation.time, settings, this.width, this.dpr);
    else for (const cell of simulation.cells) {
      const color = cellColor(cell, settings);
      const sprite = this.headSprite(cell, color, glow, glowIntensity);
      const frame = birthAnimationFrame(cell, simulation.time, settings);
      const animated = frame >= 0 && frame < LIFE_ANIMATION_FRAMES - 1;
      const pose = animated ? BIRTH_ANIMATION_POSES[frame] : BIRTH_ANIMATION_POSES[LIFE_ANIMATION_FRAMES - 1];
      const atlas = animated ? this.lifeAtlas("birth", cell, settings) : null;
      const scale = cell.radius / sprite.radius * pose.scale,
        extent = sprite.extent * scale;
      const motion = this.cellSprites.get(cell);
      motion.stretch = animated ? 0 : cellAccelerationStretch(cell);
      if (headTransformed && motion.stretch === 0) {
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        headTransformed = false;
      }
      ctx.globalAlpha = settings.cellOpacity;
      if (atlas) {
        const ratio = cell.radius / atlas.radius, atlasExtent = atlas.extent * ratio;
        ctx.drawImage(atlas.canvas, frame * atlas.frameSide, 0, atlas.frameSide, atlas.frameSide,
          cell.x - atlasExtent, cell.y - atlasExtent, atlas.logicalSide * ratio, atlas.logicalSide * ratio);
      } else if (motion.stretch > 0) {
        const distanceSquared = cell._motionX * cell._motionX + cell._motionY * cell._motionY;
        if (distanceSquared > 1e-16 && Number.isFinite(distanceSquared)) {
          const inverseDistance = 1 / Math.sqrt(distanceSquared);
          motion.cosine = cell._motionX * inverseDistance;
          motion.sine = cell._motionY * inverseDistance;
        } else {
          motion.cosine = Math.cos(cell.angle);
          motion.sine = Math.sin(cell.angle);
        }
        const longitudinal = 1 + motion.stretch, transverse = 1 / longitudinal;
        // Keep the physical center and front edge stable; elongate behind it.
        // Reciprocal axes preserve area, reusing the same head/glow texture.
        const offset = -cell.radius * motion.stretch;
        // The texture is radial: a symmetric stretch makes the same ellipse
        // without rotating its padded square or enlarging raster bounds.
        const difference = longitudinal - transverse;
        const cross = this.dpr * motion.cosine * motion.sine * difference;
        ctx.setTransform(this.dpr * (transverse + motion.cosine * motion.cosine * difference), cross,
          cross, this.dpr * (transverse + motion.sine * motion.sine * difference),
          this.dpr * (cell.x + motion.cosine * offset), this.dpr * (cell.y + motion.sine * offset));
        ctx.drawImage(sprite.canvas, -extent, -extent, sprite.size * scale, sprite.size * scale);
        headTransformed = true;
      } else {
        ctx.drawImage(sprite.canvas, cell.x + pose.x * cell.radius - extent,
          cell.y + pose.y * cell.radius - extent, sprite.size * scale, sprite.size * scale);
        if (animated) metrics.lifeAnimationFallbacks++;
      }
      if (animated) metrics.birthAnimations++;
      metrics.drawCalls++;
    }
    if (headTransformed) ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (!mod && simulation.cells.length) {
      ctx.globalAlpha = settings.cellOpacity * 0.2;
      ctx.fillStyle = "#fff";
      ctx.beginPath();
      for (const cell of simulation.cells) {
        const frame = birthAnimationFrame(cell, simulation.time, settings);
        const pose = frame >= 0 ? BIRTH_ANIMATION_POSES[frame] : BIRTH_ANIMATION_POSES[LIFE_ANIMATION_FRAMES - 1];
        const motion = this.cellSprites.get(cell);
        if (motion.stretch > 0) {
          const longitudinal = 1 + motion.stretch, radius = cell.radius * 0.42;
          const offset = cell.radius * (0.3 * longitudinal - motion.stretch);
          const x = cell.x + motion.cosine * offset, y = cell.y + motion.sine * offset;
          ctx.moveTo(x + motion.cosine * radius * longitudinal, y + motion.sine * radius * longitudinal);
          ctx.ellipse(x, y, radius * longitudinal, radius / longitudinal,
            Math.atan2(motion.sine, motion.cosine), 0, TAU);
          continue;
        }
        const x = cell.x + pose.x * cell.radius + Math.cos(cell.angle) * cell.radius * pose.scale * 0.3;
        const y = cell.y + pose.y * cell.radius + Math.sin(cell.angle) * cell.radius * pose.scale * 0.3;
        const radius = cell.radius * pose.scale * 0.42;
        ctx.moveTo(x + radius, y);
        ctx.arc(x, y, radius, 0, TAU);
      }
      ctx.fill();
      metrics.drawCalls++;
    }
    if (mod) {
      mod.drawDeaths(ctx, simulation, settings, profile, this.dpr);
      metrics.drawCalls += mod.metrics.draws + mod.metrics.cacheDraws;
      metrics.cacheDrawCalls += mod.metrics.cacheDraws;
      metrics.birthAnimations = mod.metrics.birthAnimations;
      metrics.deathAnimations = mod.metrics.deathAnimations;
    } else this.drawDeathAnimations(simulation, settings, profile);
    ctx.globalAlpha = 1;
    if (settings.showNames || axes)
      for (const cell of simulation.cells) {
        if (settings.showNames) {
          ctx.font = "10px system-ui";
          ctx.textAlign = "center";
          ctx.fillStyle = settings.colorMode === "light"
            ? (settings.factionMode ? tint(cellColor(cell, settings), "#302a35", 0.38) : "#57455f")
            : (settings.factionMode ? tint(cellColor(cell, settings), "#ffffff", 0.38) : "#dcc4e4");
          ctx.fillText(
            `${cell.name} · ${cell.level} · XP ${cell.experience ?? 0}/50`,
            cell.x,
            cell.y + cell.radius + 15,
          );
          metrics.drawCalls++;
        }
        if (axes) {
          const dx = Math.cos(cell.angle),
            dy = Math.sin(cell.angle);
          ctx.strokeStyle = settings.colorMode === "light" ? "#377943" : "#c9ffb2";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(cell.x, cell.y);
          ctx.lineTo(
            cell.x + dx * (cell.radius + 32),
            cell.y + dy * (cell.radius + 32),
          );
          ctx.stroke();
          ctx.strokeStyle = settings.colorMode === "light" ? "#78509499" : "#b279ce55";
          ctx.beginPath();
          ctx.moveTo(cell.x - dy * 14, cell.y + dx * 14);
          ctx.lineTo(cell.x + dy * 14, cell.y - dx * 14);
          ctx.stroke();
          metrics.drawCalls += 2;
        }
      }
    ctx.globalAlpha = 1;
    if (this.sceneGradient) {
      // Soft light changes exposure and tint while retaining surface detail;
      // a normal translucent white layer would wash out the night palette.
      ctx.globalCompositeOperation = "soft-light";
      ctx.globalAlpha = clamp(settings.sceneGradient ?? 0, 0, 1);
      ctx.drawImage(this.sceneGradient.canvas, 0, 0, this.width, this.height);
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      metrics.drawCalls++;
      metrics.sceneGradientDraws++;
    }
    if (this.vignette) {
      ctx.drawImage(this.vignette.canvas, 0, 0, this.width, this.height);
      metrics.drawCalls++;
    }
    if (mindmap && selected) {
      ctx.strokeStyle = settings.colorMode === "light" ? "#6b478fcc" : "#efd6ff88";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(selected.x, selected.y, selected.radius + 7, 0, TAU);
      ctx.stroke();
      metrics.drawCalls++;
    }
    metrics.cacheEntries = this.sprites.size;
    metrics.surfaceBytes =
      ((this.background?.canvas.width || 0) *
        (this.background?.canvas.height || 0) +
        (this.vignette?.canvas.width || 0) *
          (this.vignette?.canvas.height || 0) +
        (this.memoryLayer?.canvas.width || 0) *
          (this.memoryLayer?.canvas.height || 0) +
        (this.sceneGradient?.canvas.width || 0) *
          (this.sceneGradient?.canvas.height || 0)) *
      4 + this.terrainShading.bytes;
    metrics.terrainShadeBytes = this.terrainShading.bytes;
    metrics.sceneGradientBytes = (this.sceneGradient?.canvas.width || 0) * (this.sceneGradient?.canvas.height || 0) * 4;
    metrics.tailCacheEntries = this.tailCache.size;
    metrics.tailCacheBytes = this.tailPixels * 4;
    metrics.tailCacheAllocations = this.tailCacheAllocations;
    metrics.lifeAtlasEntries = this.lifeAtlases.size;
    metrics.lifeAtlasBytes = this.lifeAtlasPixels * 4;
    metrics.cacheBytes =
      this.spritePixels * 4 + metrics.surfaceBytes + metrics.tailCacheBytes + metrics.blobCacheBytes + metrics.lifeAtlasBytes;
    metrics.modBytes = mod?.bytes || 0;
    metrics.modSpriteBuilds = mod?.metrics.spriteBuilds || 0;
    metrics.modSpriteBuildsTotal = mod?.totalSpriteBuilds || 0;
    metrics.modTailBuilds = mod?.metrics.tailBuilds || 0;
    metrics.modDrawCalls = mod?.metrics.draws || 0;
    metrics.modCacheDrawCalls = mod?.metrics.cacheDraws || 0;
    metrics.modBorderTriangles = mod?.metrics.borderTriangles || 0;
    metrics.cacheBytes += metrics.modBytes;
    metrics.mainDrawCalls = metrics.drawCalls - metrics.cacheDrawCalls;
    metrics.canvasPixels = this.canvas.width * this.canvas.height;
    metrics.environmentPolygons = this.environmentPolygons;
    metrics.renderSubmissionMs = now() - started;
    return metrics;
  }

  dispose() {
    this.modGraphics?.dispose(); this.modGraphics = null;
    this.clearSprites();
    this.clearTails();
    this.releaseSurface(this.background);
    this.releaseSurface(this.vignette);
    this.terrainShading.dispose();
    this.releaseSurface(this.sceneGradient);
    this.releaseSurface(this.memoryLayer);
    this.background = null;
    this.vignette = null;
    this.sceneGradient = null;
    this.sceneGradientKey = "";
    this.memoryLayer = null;
    this.backgroundEnvironment = null;
    this.backgroundEnvironmentVersion = undefined;
  }
}
