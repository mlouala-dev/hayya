import { normalizeSettings, MAX_LIFE_ANIMATION_DURATION } from './settings.js';
import { HistoryBuffer } from './history.js';
import { generateEnvironment } from './environment.js';

const TAU = Math.PI * 2;
const CONTACT_EPSILON = 1e-5;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const normalizeExperience = value => clamp(Math.trunc(Number.isFinite(Number(value)) ? Number(value) : 0), 0, 50);
const distanceSquared = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const angleDifference = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
// Preserve the original level-one trail proportions, independently of speed.
export const tailSampleSpacing = radius => Math.max(1e-6, radius * 46 / (60 * 7));
const boundaryPressure = (distance, radius, range, strength) => {
  const pressure = clamp(1 - (distance - radius) / range, 0, 2);
  return pressure * pressure * strength;
};
const syllables = ['fo', 'ra', 'ti', 'sa', 'bo', 'ma', 'na', 'li', 'ka', 'no', 'lu', 'mi', 've', 'ya', 'zo', 'ne', 'su', 'ta', 'ri', 'mo', 'la', 'ni'];

/** One bounded trail history per social group, with per-interval sighting dedup. */
class SharedMemoryHistory extends HistoryBuffer {
  constructor(capacity, options, key) {
    super(capacity, options);
    this._sharedMemory = true; this._groupKey = key;
    this.observed = new Map(); this.observationEpoch = NaN;
  }
  reserve() {
    const mark = super.reserve();
    if (mark) mark._sharedObservation = false;
    return mark;
  }
  clear() { super.clear(); this.observed.clear(); this.observationEpoch = NaN; this._hasSharedObservations = false; }
  resize(capacity) {
    if (Math.max(0, Math.floor(capacity)) === this.capacity) return;
    super.resize(capacity); this.observed.clear(); this.observationEpoch = NaN;
  }
  truncate(length) {
    const before = this.size;
    super.truncate(length);
    if (before !== this.size) { this.observed.clear(); this.observationEpoch = NaN; }
  }
}

export function generateName(random = Math.random) {
  const length = 2 + Math.floor(random() * 3);
  let name = '';
  for (let i = 0; i < length; i++) name += syllables[Math.min(syllables.length - 1, Math.floor(random() * syllables.length))];
  return name[0].toUpperCase() + name.slice(1);
}

/** Level-gap base odds plus two percentage points per lower-cell XP. */
export function combatFailureChance(superiorLevel, inferiorLevel, baseChance = 0.1, inferiorExperience = 0) {
  const gap = clamp(superiorLevel - inferiorLevel, 1, 9);
  return clamp(clamp(baseChance, 0, 1) * 0.1 ** ((gap - 1) / 8) + normalizeExperience(inferiorExperience) * 0.02, 0, 1);
}

/** Level-one base odds lose five percentage points per level; level ten is sterile. */
export function birthChanceForLevel(level, baseChance = 0.5) {
  if (level >= 10) return 0;
  return clamp((clamp(baseChance, 0, 1) * 100 - (Math.max(1, level) - 1) * 5) / 100, 0, 1);
}

/** Equal-level encounters increasingly favor combat from level six onward. */
export function sameLevelFightChance(level) {
  return clamp((level - 5) / 5, 0, 1);
}

/**
 * Boundary fields return signed clearance and an inward normal. Positive distance
 * is navigable space. Additional fields (islands, curves) can implement sample()
 * and optional constrain(cell); the movement rules do not assume rectangles.
 */
export class RectangleBoundary {
  constructor(width, height) { this.resize(width, height); }
  resize(width, height) { this.width = width; this.height = height; }
  sample(x, y) {
    return [
      { distance: x, normal: { x: 1, y: 0 } },
      { distance: this.width - x, normal: { x: -1, y: 0 } },
      { distance: y, normal: { x: 0, y: 1 } },
      { distance: this.height - y, normal: { x: 0, y: -1 } },
    ];
  }
  constrain(cell) {
    const padding = Math.min(cell.radius, this.width / 2, this.height / 2);
    const x = clamp(cell.x, padding, this.width - padding);
    const y = clamp(cell.y, padding, this.height - padding);
    // Last-resort containment is only reached for extreme settings/resize events.
    if (x !== cell.x && ((cell.x < padding && Math.cos(cell.angle) < 0) || (cell.x > this.width - padding && Math.cos(cell.angle) > 0))) cell.angle = Math.PI - cell.angle;
    if (y !== cell.y && ((cell.y < padding && Math.sin(cell.angle) < 0) || (cell.y > this.height - padding && Math.sin(cell.angle) > 0))) cell.angle = -cell.angle;
    cell.x = x;
    cell.y = y;
  }
}

/** Reusable numeric bucket grid. Queries visit records directly without arrays. */
class SpatialIndex {
  constructor(diagnostics) {
    this.diagnostics = diagnostics; this.heads = new Int32Array(0);
    this.next = new Int32Array(0); this.previous = new Int32Array(0); this.bucket = new Int32Array(0);
    this.builtX = new Float64Array(0); this.builtY = new Float64Array(0); this.builtRadius = new Float64Array(0);
    this.members = []; this.objects = []; this.count = 0; this.buildSerial = 0; this.orderDirty = false;
  }
  ensureCapacity(count) {
    if (count <= this.next.length) return;
    const capacity = Math.max(16, 2 ** Math.ceil(Math.log2(count)));
    for (const key of ['next', 'previous', 'bucket']) { const array = new Int32Array(capacity); array.set(this[key]); this[key] = array; }
    for (const key of ['builtX', 'builtY', 'builtRadius']) { const array = new Float64Array(capacity); array.set(this[key]); this[key] = array; }
    this.members.length = capacity;
  }
  build(objects, width, height, size = 160) {
    this.width = width; this.height = height;
    this.size = Math.max(1e-5, size); this.columns = Math.max(1, Math.ceil(width / this.size)); this.rows = Math.max(1, Math.ceil(height / this.size));
    const length = this.columns * this.rows;
    if (this.heads.length !== length) this.heads = new Int32Array(length);
    for (let i = objects.length; i < this.count; i++) this.members[i] = null;
    this.heads.fill(-1); this.objects = objects; this.count = 0; this.orderDirty = false; this.buildSerial++;
    this.ensureCapacity(objects.length);
    for (let i = 0; i < objects.length; i++) this.insert(i);
    this.diagnostics.gridBuilds++;
    return this;
  }
  matches(objects, width, height, size) {
    if (this.objects !== objects || this.count !== objects.length || this.width !== width || this.height !== height || this.size !== size) return false;
    for (let i = 0; i < objects.length; i++) {
      const object = objects[i];
      if (this.members[i] !== object || this.builtRadius[i] !== object.radius || this.bucket[i] !== this.key(object.x, object.y)) return false;
    }
    return true;
  }
  canonicalize() {
    // A fresh build inserts indices at the head in ascending order. Preserve
    // that exact traversal order when reusing a grid after solver updates.
    if (this.orderDirty) {
      this.heads.fill(-1);
      for (let i = 0; i < this.count; i++) {
        const key = this.bucket[i], oldHead = this.heads[key];
        this.previous[i] = -1; this.next[i] = oldHead;
        if (oldHead >= 0) this.previous[oldHead] = i;
        this.heads[key] = i;
      }
      this.orderDirty = false;
    }
    for (let i = 0; i < this.count; i++) this.objects[i]._gridIndex = i;
  }
  geometryMatches(objects) {
    if (this.objects !== objects || this.count !== objects.length) return false;
    for (let i = 0; i < objects.length; i++) {
      const object = objects[i];
      if (this.members[i] !== object || this.builtX[i] !== object.x || this.builtY[i] !== object.y || this.builtRadius[i] !== object.radius) return false;
    }
    return true;
  }
  key(x, y) { return clamp(Math.floor(y / this.size), 0, this.rows - 1) * this.columns + clamp(Math.floor(x / this.size), 0, this.columns - 1); }
  insert(index) {
    this.ensureCapacity(index + 1);
    const object = this.objects[index], key = this.key(object.x, object.y), oldHead = this.heads[key];
    this.bucket[index] = key; this.previous[index] = -1; this.next[index] = oldHead;
    if (oldHead >= 0) this.previous[oldHead] = index;
    this.heads[key] = index; this.count = Math.max(this.count, index + 1); object._gridIndex = index;
    this.members[index] = object; this.builtX[index] = object.x; this.builtY[index] = object.y; this.builtRadius[index] = object.radius;
  }
  update(object) {
    const index = object._gridIndex, key = this.key(object.x, object.y);
    if (index === undefined || index >= this.count || key === this.bucket[index]) return;
    const before = this.previous[index], after = this.next[index];
    if (before >= 0) this.next[before] = after; else this.heads[this.bucket[index]] = after;
    if (after >= 0) this.previous[after] = before;
    const oldHead = this.heads[key]; this.bucket[index] = key; this.previous[index] = -1; this.next[index] = oldHead;
    if (oldHead > index) this.orderDirty = true;
    if (oldHead >= 0) this.previous[oldHead] = index;
    this.heads[key] = index;
  }
  visit(x, y, radius, callback, context) {
    this.diagnostics.gridQueries++;
    const minX = Math.max(0, Math.floor((x - radius) / this.size)), maxX = Math.min(this.columns - 1, Math.floor((x + radius) / this.size));
    const minY = Math.max(0, Math.floor((y - radius) / this.size)), maxY = Math.min(this.rows - 1, Math.floor((y + radius) / this.size));
    for (let iy = minY; iy <= maxY; iy++) for (let ix = minX; ix <= maxX; ix++) {
      for (let index = this.heads[iy * this.columns + ix]; index >= 0;) {
        const next = this.next[index]; this.diagnostics.gridVisits++;
        if (callback.call(context, this.objects[index]) === false) return false;
        index = next;
      }
    }
    return true;
  }
}

/**
 * Shared, DOM-free simulation. Call step(seconds); it integrates in <= 1/60 s
 * pieces, including accelerated playback. addCell({level,x,y,angle}) is optional.
 * Fields: cells, corpses, time, stats, settings, boundaries. All timers use scene
 * time, so pause/speed controls apply equally to cooldowns and memory decay.
 */
export class Simulation {
  constructor(width, height, settings = {}, random = Math.random, { mobile = false } = {}) {
    this.width = Math.max(1, Number.isFinite(width) ? width : 1);
    this.height = Math.max(1, Number.isFinite(height) ? height : 1);
    this.settings = normalizeSettings(settings, { mobile });
    this.random = random;
    this.mobileEnvironment = !!mobile;
    this.rectangle = new RectangleBoundary(this.width, this.height);
    this.boundaries = [this.rectangle];
    this.nextId = 1;
    this.radiusScale = 1;
    this.diagnostics = { gridBuilds: 0, gridQueries: 0, gridVisits: 0, collisionCandidates: 0, solverPasses: 0, solverFallbacks: 0, perceptionUpdates: 0, observations: 0, historyAllocations: 0, lastSolverPasses: 0, placementPrunes: 0, placementValidationsReused: 0 };
    this.collisionGrid = new SpatialIndex(this.diagnostics);
    this.visionGrid = new SpatialIndex(this.diagnostics);
    this.corpseGrid = new SpatialIndex(this.diagnostics);
    this.placementGrid = new SpatialIndex(this.diagnostics);
    this._placementCandidates = [];
    this.byId = new Map();
    this._newborns = [];
    this._combatResizes = new Set();
    this.birthEchoes = new HistoryBuffer(128, { onAllocate: () => this.diagnostics.historyAllocations++ });
    this.deathEvents = new HistoryBuffer(128, { onAllocate: () => this.diagnostics.historyAllocations++ });
    this._pairA = null;
    this._factionPopulations = new Uint16Array(0);
    this.reset();
  }

  reset() {
    this.sharedMemories = new Map();
    this.cells = [];
    this.corpses = [];
    this.time = 0;
    this.stats = { births: 0, deaths: 0, meals: 0, fights: 0, failedAttacks: 0, downgrades: 0, generations: 0, promotions: 0 };
    this.contacts = new Map();
    this.pendingContacts = [];
    this.birthEchoes.clear();
    this.deathEvents.clear();
    this._combatResizes.clear();
    this._contactBatchActive = false;
    this._motionCache?.clear();
    if (this._motionPairs) this._motionPairs.length = 0;
    this._motionMembers = null;
    this._motionHorizon = 0;
    this.byId.clear();
    this.lonelySince = null;
    this.finalShowdown = false;
    this.nextId = 1;
    this.radiusScale = 1;
    this.renewEnvironment();
    if (this.settings.factionMode) this.spawnFactions();
    else {
      for (let i = 0; i < this.settings.initialCells; i++) this.addCell({ level: this.settings.startLevel });
      if (this.settings.initialCells === 2) this.positionInitialPair();
    }
  }

  spawnFactions() {
    const count = this.settings.factionCount, starting = this.settings.initialCells;
    const rotation = this.random() * TAU;
    const pairs = [];
    for (let factionId = 0; factionId < count; factionId++) {
      const angle = rotation + factionId * TAU / count;
      const first = this.addCell({ level: this.settings.startLevel, factionId, fit: true,
        x: this.width * (0.5 + Math.cos(angle) * 0.3), y: this.height * (0.5 + Math.sin(angle) * 0.3) });
      if (starting === 1) continue;
      const offset = starting === 2
        ? Math.max(first.radius * 3, Math.min(first.vision * 0.45, Math.min(this.width, this.height) * 0.15))
        : Math.max(first.radius * 2 + 3, Math.min(first.vision * 0.3, Math.min(this.width, this.height) * 0.08));
      const second = this.addCell({ level: this.settings.startLevel, factionId, fit: true,
        x: first.x + Math.cos(angle + Math.PI / 2) * offset,
        y: first.y + Math.sin(angle + Math.PI / 2) * offset });
      pairs.push([first, second]);
      for (let index = 2; index < starting; index++) {
        const spacing = Math.max(first.radius * 2 + 3, Math.min(first.vision * 0.12, Math.min(this.width, this.height) * 0.035));
        const direction = angle + index * 2.399963229728653;
        const distance = spacing * Math.sqrt(index);
        this.addCell({ level: this.settings.startLevel, factionId, fit: true,
          x: first.x + Math.cos(direction) * distance, y: first.y + Math.sin(direction) * distance });
      }
    }
    // Later large founders may fit the whole population again. Repair each pair
    // only after everyone exists, so every endpoint respects the other groups.
    for (const [first, second] of pairs) this.positionInitialPair(first, second);
  }

  getFactionPopulations() {
    const count = this.settings.factionMode ? this.settings.factionCount : 0;
    if (this._factionPopulations.length !== count) this._factionPopulations = new Uint16Array(count);
    this._factionPopulations.fill(0);
    for (const cell of this.cells) if (cell.alive && Number.isInteger(cell.factionId) && cell.factionId >= 0 && cell.factionId < count) this._factionPopulations[cell.factionId]++;
    return this._factionPopulations;
  }

  addCellsForFactions() {
    if (!this.settings.factionMode || this.cells.length + this.settings.factionCount > this.settings.maxCells) return [];
    const added = [];
    for (let factionId = 0; factionId < this.settings.factionCount; factionId++) {
      const cell = this.addCell({ level: this.settings.startLevel, factionId, fit: true });
      if (cell) added.push(cell);
    }
    return added;
  }

  /** Give two founders a clear route to a partner inside both vision radii. */
  positionInitialPair(first = null, second = null) {
    if (!first || !second) {
      if (this.cells.length !== 2) return false;
      [first, second] = this.cells;
    }
    const range = Math.min(first.vision, second.vision);
    const sum = first.radius + second.radius;
    // Some edited traits make vision shorter than two nonoverlapping bodies.
    // Keep safe ordinary placement rather than changing those traits to fit.
    if (range <= sum + 1e-5) return false;
    const radius = Math.max(first.radius, second.radius);
    const minimum = sum + Math.min(Math.max(1, sum * 0.1), (range - sum) * 0.25);
    const current = Math.hypot(second.x - first.x, second.y - first.y);
    if (current >= minimum && current <= range * 0.9 && this.environment.isCorridorFree(first.x, first.y, second.x, second.y, radius)) return true;
    const preferred = Math.max(minimum, Math.min(range * (0.4 + this.random() * 0.2), Math.min(this.width, this.height) * 0.6));
    const distances = [preferred, (preferred + minimum) * 0.5, minimum];
    const place = (x, y, angle, distance, centered) => {
      const dx = Math.cos(angle) * distance, dy = Math.sin(angle) * distance;
      const ax = x - (centered ? dx * 0.5 : 0), ay = y - (centered ? dy * 0.5 : 0);
      const bx = ax + dx, by = ay + dy;
      if (!this.environment.isCorridorFree(ax, ay, bx, by, radius)) return false;
      for (const other of this.cells) {
        if (other === first || other === second || !other.alive) continue;
        if ((other.x - ax) ** 2 + (other.y - ay) ** 2 < (other.radius + first.radius) ** 2 ||
            (other.x - bx) ** 2 + (other.y - by) ** 2 < (other.radius + second.radius) ** 2) return false;
      }
      first.x = ax; first.y = ay; second.x = bx; second.y = by;
      return true;
    };
    // Retain the first random location when a nearby clear route is available.
    for (const distance of distances)
      for (let direction = 0; direction < 24; direction++)
        if (place(first.x, first.y, first.angle + direction * TAU / 24, distance, false)) return true;
    // A founder inside a narrow inlet may need the pair to move together.
    for (let attempt = 0; attempt < 64; attempt++) {
      const x = radius + this.random() * Math.max(0, this.width - radius * 2);
      const y = radius + this.random() * Math.max(0, this.height - radius * 2);
      const angle = first.angle + attempt * 2.399963229728653;
      for (const distance of distances) if (place(x, y, angle, distance, true)) return true;
    }
    // Bounded deterministic fallback also works with a constant test RNG.
    for (let row = 0; row < 16; row++) for (let column = 0; column < 24; column++)
      for (let direction = 0; direction < 4; direction++)
        if (place((column + 0.5) * this.width / 24, (row + 0.5) * this.height / 16, direction * Math.PI / 4, minimum, true)) return true;
    return false;
  }

  renewEnvironment() {
    const previous = this.environment;
    const minimum = this.settings[this.mobileEnvironment ? 'minimumWalkableMobile' : 'minimumWalkableDesktop'];
    this.environment = generateEnvironment(this.width, this.height, minimum, this.random, { mobile: this.mobileEnvironment });
    const index = this.boundaries.indexOf(previous);
    if (index >= 0) this.boundaries[index] = this.environment;
    else this.boundaries.push(this.environment);
  }

  applySettings(settings) {
    const before = this.settings;
    this.settings = normalizeSettings(settings, { mobile: this.mobileEnvironment });
    if (before.factionMode !== this.settings.factionMode || (this.settings.factionMode &&
        (before.factionCount !== this.settings.factionCount || before.initialCells !== this.settings.initialCells))) {
      this.reset();
      return;
    }
    const changedRadius = before.baseRadius !== this.settings.baseRadius || before.radiusGrowth !== this.settings.radiusGrowth ||
      before.radiusVariation !== this.settings.radiusVariation;
    const changedTraits = changedRadius || ['baseSpeed', 'speedDecay', 'visionDistance', 'visionDecay', 'orientationDecay', 'turnRate', 'wanderStrength']
      .some(key => before[key] !== this.settings[key]);
    const changedTail = before.tailLength !== this.settings.tailLength || before.maxTailLength !== this.settings.maxTailLength || before.tailPerMeal !== this.settings.tailPerMeal;
    const changedMemory = before.maxMemory !== this.settings.maxMemory || before.memoryDuration !== this.settings.memoryDuration;
    const changedCooldown = before.reproductionCooldown !== this.settings.reproductionCooldown;
    const environmentKey = this.mobileEnvironment ? 'minimumWalkableMobile' : 'minimumWalkableDesktop';
    const changedEnvironment = before[environmentKey] !== this.settings[environmentKey];
    if (changedEnvironment) this.renewEnvironment();
    if (changedRadius) this.radiusScale = 1;
    for (const cell of this.cells) {
      if (changedTraits) { this.updateTraits(cell); cell.nextPerception = this.time; }
      if (changedTail) {
        this.ensureHistories(cell).tail.resize(this.tailCapacity(cell));
        cell.tail.distanceLimit = Math.max(0, cell.tail.capacity - 1) * tailSampleSpacing(cell.radius);
      }
      if (changedMemory) {
        this.ensureHistories(cell);
        cell.memoryGuide = null; cell.memoryGuideVersion = -1; cell.nextMemoryGuide = this.time;
      }
      if (changedCooldown) cell.cooldown = Math.min(cell.cooldown, this.settings.reproductionCooldown);
      if (changedRadius || changedEnvironment) {
        const x = cell.x, y = cell.y;
        this.constrain(cell);
        if (cell.x !== x || cell.y !== y) cell.tail.clear();
      }
    }
    if (changedMemory) for (const history of this.sharedMemories.values()) {
      history.resize(this.settings.maxMemory); this.pruneMemory(history);
    }
    if (changedRadius || changedEnvironment) this.separateCells();
    if (changedEnvironment) {
      this.contacts.clear();
      for (const cell of this.cells) { cell.nextPerception = this.time; this.pendingContacts.push(cell); }
    }
    // Lowering a population cap does not kill existing life. It prevents births
    // and additions until population naturally falls below the new cap.
  }

  resize(width, height) {
    const nextWidth = Math.max(1, Number.isFinite(width) ? width : this.width);
    const nextHeight = Math.max(1, Number.isFinite(height) ? height : this.height);
    const sx = nextWidth / this.width;
    const sy = nextHeight / this.height;
    for (const echo of this.birthEchoes) { echo.x *= sx; echo.y *= sy; echo.radius *= Math.min(sx, sy); }
    for (const event of this.deathEvents) { event.x *= sx; event.y *= sy; event.radius *= Math.min(sx, sy); }
    this.width = nextWidth;
    this.height = nextHeight;
    this.rectangle.resize(nextWidth, nextHeight);
    this.environment.resize(nextWidth, nextHeight);
    this.radiusScale = 1;
    const memories = new Set(this.sharedMemories.values());
    for (const cell of [...this.cells, ...this.corpses]) {
      cell.x *= sx;
      cell.y *= sy;
      for (const point of cell.tail || []) { point.x *= sx; point.y *= sy; }
      if (cell.memory) memories.add(cell.memory);
      if (cell.tail?._spatialSampling) {
        cell.tail._headX *= sx; cell.tail._headY *= sy;
        cell.tail._spacing = undefined;
      }
      this.updateTraits(cell);
      this.constrain(cell);
    }
    for (const history of memories) {
      for (const point of history) { point.x *= sx; point.y *= sy; }
      if (history instanceof HistoryBuffer) history.version++;
    }
    for (const cell of this.cells) { cell.memoryGuide = null; cell.memoryGuideVersion = -1; cell.nextMemoryGuide = this.time; }
    this.separateCells();
  }

  updateTraits(cell) {
    this.updateLevelTraits(cell);
    this.updateRadius(cell);
  }

  updateLevelTraits(cell) {
    const s = this.settings;
    cell.level = clamp(Math.round(Number.isFinite(cell.level) ? cell.level : 1), 1, 10);
    cell.speed = s.baseSpeed * s.speedDecay ** (cell.level - 1);
    cell.vision = s.visionDistance * s.visionDecay ** (cell.level - 1);
    const agility = s.orientationDecay ** (cell.level - 1);
    cell.turnRate = s.turnRate * agility;
    cell.wanderStrength = s.wanderStrength * agility;
    if (cell.memory?._sharedMemory) this.attachSharedMemory(cell);
  }

  updateRadius(cell) {
    const s = this.settings;
    const viewportLimit = Math.min(this.width, this.height) * 0.22;
    const levelRadius = Math.min(s.baseRadius * s.radiusGrowth ** (cell.level - 1), viewportLimit);
    const roll = cell.sizeRoll ?? 0.5;
    const kills = cell.kills ?? 0;
    // Diminishing returns let kills add up to a quarter of the remaining range.
    const growth = (1 - roll) * 0.25 * (kills / (kills + 5));
    const multiplier = 1 + s.radiusVariation * (2 * (roll + growth) - 1);
    cell.naturalRadius = Math.min(levelRadius * multiplier, viewportLimit);
    cell.radius = cell.naturalRadius * this.radiusScale;
    if (cell.tail) {
      const capacity = Number.isFinite(cell.eaten) ? this.tailCapacity(cell) : cell.tail.length;
      cell.tail.distanceLimit = Math.max(0, capacity - 1) * tailSampleSpacing(cell.radius);
    }
  }

  addCell({ level = 1, x, y, angle, cooldown = 0, generation = 0, experience = 0, factionId = null, fit = false } = {}) {
    if (this.cells.length >= this.settings.maxCells) return null;
    if (this.settings.factionMode) {
      if (!Number.isInteger(factionId) || factionId < 0 || factionId >= this.settings.factionCount) {
        const populations = this.getFactionPopulations();
        factionId = 0;
        for (let i = 1; i < populations.length; i++) if (populations[i] < populations[factionId]) factionId = i;
      }
    } else factionId = null;
    const cell = {
      id: this.nextId++, name: generateName(this.random), level, experience: normalizeExperience(experience), factionId,
      x: Number.isFinite(x) ? x : this.width * (0.15 + this.random() * 0.7),
      y: Number.isFinite(y) ? y : this.height * (0.15 + this.random() * 0.7),
      angle: Number.isFinite(angle) ? angle : this.random() * TAU,
      radius: 0, speed: 0, vision: 0,
      cooldown: Math.max(0, cooldown), eaten: 0, kills: 0, state: 'wandering', targetId: null,
      phase: this.random() * TAU, phase2: this.random() * TAU,
      sizeRoll: this.random(),
      nextSense: this.time, nextPerception: this.time, generation, alive: true,
      bornAt: this.time,
      wasImmature: generation > 0 && this.settings.newbornMaturityPeriod > 0,
      friend: null, prey: null, enemy: null, memoryGuide: null,
      accelerationStart: 0, accelerationEnd: 0, accelerationPeak: 1,
      accelerationKind: null, accelerationCount: 0, randomAccelerationDelay: 0,
      speedMultiplier: 1, currentSpeed: 0,
      _stalledFor: 0, _escapeUntil: 0, _escapeAngle: 0, _escapeCount: 0,
      _avoidedTargetId: null, _avoidTargetUntil: 0,
    };
    cell.wanderAngle = cell.angle;
    this.updateTraits(cell);
    this.ensureHistories(cell);
    this.constrain(cell);
    const position = this.findFreePosition(cell, this.cells);
    // A large founder or newborn can exceed the clearance between shores even
    // when the geometric free-area budget is satisfied. Fit the population in
    // free space instead of silently dropping the new life.
    const fitPopulation = !position && (fit || this.environment.obstacles.length > 0);
    if (!position && !fitPopulation) return null;
    if (position) { cell.x = position.x; cell.y = position.y; }
    cell.currentSpeed = cell.speed;
    cell.randomAccelerationDelay = 2 + this.random() * 8;
    this.cells.push(cell);
    this.byId.set(cell.id, cell);
    if (fitPopulation) this.packCells();
    this.pendingContacts.push(cell);
    // New arrivals can change nearby target priorities. The next scheduled
    // sensing pass catches them, while immediate danger remains checked each tick.
    for (const other of this.cells) if (distanceSquared(cell, other) <= other.vision ** 2) other.nextPerception = this.time;
    this.stats.generations = Math.max(this.stats.generations, generation);
    return cell;
  }

  ensureHistories(cell) {
    if (!(cell.tail instanceof HistoryBuffer)) {
      const old = cell.tail || [];
      cell.tail = new HistoryBuffer(this.tailCapacity(cell), { newestFirst: true, onAllocate: () => this.diagnostics.historyAllocations++ });
      for (let i = old.length - 1; i >= 0; i--) cell.tail.push(old[i]);
    }
    cell.tail.distanceLimit = Math.max(0, this.tailCapacity(cell) - 1) * tailSampleSpacing(cell.radius);
    this.attachSharedMemory(cell);
    return cell;
  }

  attachSharedMemory(cell) {
    const current = cell.memory;
    if (current?._sharedMemory && current._groupKey === cell._memoryGroupKey &&
        cell._memoryViewLevel === cell.level && cell._memoryViewFaction === cell.factionId &&
        cell._memoryViewMode === this.settings.factionMode && this.sharedMemories.get(current._groupKey) === current) return current;
    const key = this.settings.factionMode ? `faction:${cell.factionId}` : `level:${cell.level}`;
    let history = this.sharedMemories.get(key);
    if (!history) {
      // Shared accessors avoid a pair of fresh closures for every memory slot.
      // A separate kind token invalidates negative results without changing the
      // existing buffer version / scheduled guide-refresh cadence.
      const descriptors = this._memoryRecordDescriptors || (this._memoryRecordDescriptors = {
        strength: { enumerable: true, get() { return this._simulation.getMemoryStrength(this); }, set(value) { this._strength = value; } },
        kind: { enumerable: true, get() { return this._kind; }, set(value) {
          if (this._kind !== value) { this._kind = value; this._memoryHistory._eligibilityVersion++; }
        } },
      });
      history = new SharedMemoryHistory(this.settings.maxMemory, {
        create: () => {
          const mark = { _simulation: this, _strength: 1 };
          Object.defineProperties(mark, {
            strength: descriptors.strength,
            kind: descriptors.kind,
            _kind: { value: undefined, writable: true },
            _memoryHistory: { value: history },
          });
          return mark;
        },
        prune: history => this.pruneMemory(history),
        onAllocate: () => this.diagnostics.historyAllocations++,
      }, key);
      history._versionedKinds = true;
      history._eligibilityVersion = 0;
      this.sharedMemories.set(key, history);
    }
    if (cell.memory !== history || cell._memoryViewLevel !== cell.level || cell._memoryViewFaction !== cell.factionId ||
        cell._memoryViewMode !== this.settings.factionMode) {
      const old = cell.memory;
      cell.memory = history;
      // Imported/manual records can enter the group once. A member changing
      // groups joins that group's knowledge without moving the old group's map.
      if (old && !old._sharedMemory) for (const mark of old) history.push(mark);
      cell.memoryGuide = null; cell.memoryGuideVersion = -1; cell.nextMemoryGuide = this.time;
      cell._emptyMemoryGuide = null;
      cell._memoryGroupKey = key;
      cell._memoryViewLevel = cell.level; cell._memoryViewFaction = cell.factionId; cell._memoryViewMode = this.settings.factionMode;
    }
    return history;
  }

  getMemoryStrength(mark) {
    return (mark._strength ?? mark.strength ?? 1) * Math.exp(-3.5 * Math.max(0, this.time - mark.seenAt) / this.settings.memoryDuration);
  }

  sharedMemoryDecay(history, seenAt, rate) {
    const cache = history._decays || (history._decays = new Map());
    if (history._decayTime !== this.time || history._decayRate !== rate) {
      cache.clear(); history._decayTime = this.time; history._decayRate = rate;
    }
    let value = cache.get(seenAt);
    if (value === undefined) { value = Math.exp(rate * Math.max(0, this.time - seenAt)); cache.set(seenAt, value); }
    return value;
  }

  pruneMemory(history) {
    const duration = this.settings.memoryDuration;
    while (history.size) {
      const mark = history.slots[history.start];
      // Repeated reads in the same observation interval need no new exponential.
      // Fingerprint mutable oldest-slot values as well as the buffer version.
      const tolerance = 1e-9 * Math.max(1, Math.abs(history._nextPruneAt || 0), duration);
      if (history._pruneVersion === history.version && history._pruneMark === mark &&
          history._pruneSeenAt === mark.seenAt && history._pruneStrength === mark._strength &&
          history._pruneDuration === duration && this.time < history._nextPruneAt - tolerance) return;
      if (this.time - mark.seenAt <= duration * 1.1 && this.getMemoryStrength(mark) >= 0.025) {
        if (mark._simulation === this && Number.isFinite(mark.seenAt) && Number.isFinite(mark._strength) && mark._strength >= 0.025) {
          history._pruneVersion = history.version; history._pruneMark = mark;
          history._pruneSeenAt = mark.seenAt; history._pruneStrength = mark._strength;
          history._pruneDuration = duration;
          history._nextPruneAt = mark.seenAt + Math.min(duration * 1.1, duration * Math.log(mark._strength / 0.025) / 3.5);
        } else history._pruneMark = null;
        return;
      }
      history.removeOldest();
    }
    history._pruneMark = null;
  }

  isMature(cell) {
    return cell.generation === 0 || this.time - cell.bornAt + 1e-9 >= this.settings.newbornMaturityPeriod;
  }

  canKill(cell) {
    return this.isMature(cell);
  }

  canReproduce(cell) {
    return !this.finalShowdown && cell.level < 10 && this.isMature(cell) && cell.cooldown <= 0 && this.hasReproductionRoom();
  }

  canChooseEncounter(cell) {
    return !this.finalShowdown && cell.level < 10 && this.isMature(cell) && cell.cooldown <= 0;
  }

  canSeekPartner(cell) {
    return this.canChooseEncounter(cell) && (this.hasReproductionRoom() || sameLevelFightChance(cell.level) > 0);
  }

  /** Once every survivor reaches ten, finish the round even after downgrades. */
  updateFinalShowdown() {
    if (this.finalShowdown || this.byId.size < 2) return;
    for (const cell of this.byId.values()) if (cell.level < 10) return;
    this.finalShowdown = true;
    this.lonelySince = null;
    for (const cell of this.cells) {
      cell.friend = cell.prey = cell.enemy = cell.immediateEnemy = null;
      cell.memoryGuide = null; cell.memoryGuideVersion = -1;
      cell._emptyMemoryGuide = null;
      cell.nextPerception = cell.nextSense = cell.nextMemoryGuide = this.time;
    }
  }

  hasReproductionRoom() {
    // byId contains living cells; contact traversal may not have compacted
    // recently killed cells out of the array yet. Reserve queued births only
    // during traversal: the queue retains its entries after they are spawned.
    return this.byId.size + (this._contactBatchActive ? this._newborns.length : 0) < this.settings.maxCells;
  }

  sameFaction(cell, other) {
    return this.settings.factionMode && cell.factionId === other.factionId;
  }

  canPartner(cell, other) {
    return (this.settings.factionMode ? this.sameFaction(cell, other) : cell.level === other.level) &&
      this.canChooseEncounter(cell) && this.canChooseEncounter(other) &&
      (this.hasReproductionRoom() || (cell.level === other.level && sameLevelFightChance(cell.level) > 0));
  }

  isThreat(cell, other) {
    if (this.finalShowdown) return !this.canKill(cell) && this.canKill(other);
    if (this.settings.factionMode) return (!this.sameFaction(cell, other) || (cell.level === 10 && other.level === 10)) && (other.level > cell.level || (other.level === cell.level && !this.canKill(cell) && this.canKill(other)));
    return other.level > cell.level || (cell.level === 10 && other.level === 10 && !this.canKill(cell) && this.canKill(other));
  }

  isPrey(cell, other) {
    if (this.finalShowdown) return this.canKill(cell);
    if (this.settings.factionMode) return (!this.sameFaction(cell, other) || (cell.level === 10 && other.level === 10)) && this.canKill(cell) && other.level <= cell.level;
    return this.canKill(cell) && (other.level < cell.level || (cell.level === 10 && other.level === 10));
  }

  canUseMemory(cell, mark) {
    if (!mark || (mark._sharedObservation && mark.sourceId === cell.id)) return false;
    if (this.isAvoidedTarget(cell, mark)) return false;
    const kind = this.getMemoryKind(cell, mark);
    return kind !== 'corpse' && kind !== 'ally' && (kind !== 'friend' || (this.canSeekPartner(cell) && (this.hasReproductionRoom() || mark.level === cell.level))) && (kind !== 'prey' || this.canKill(cell));
  }

  getMemoryKind(cell, mark) {
    if (!mark || mark.kind === 'corpse' || !mark._sharedObservation) return mark?.kind;
    return this.memoryKind(cell, mark.level, mark.factionId);
  }

  memoryKind(cell, level, factionId = null) {
    if (this.finalShowdown) return level >= cell.level ? 'enemy' : 'prey';
    if (this.settings.factionMode) {
      if (cell.factionId === factionId) return cell.level === 10 && level === 10 ? 'enemy' : cell.level < 10 && level < 10 ? 'friend' : 'ally';
      return level >= cell.level ? 'enemy' : 'prey';
    }
    return level > cell.level || (cell.level === 10 && level === 10) ? 'enemy' : level < cell.level ? 'prey' : 'friend';
  }

  /** Find the nearest free disc position, including tangent positions for touch. */
  findFreePosition(cell, others, existingGrid = null, existingMaxRadius = 0) {
    const origin = { x: cell.x, y: cell.y };
    // A clamped, exactly free candidate cannot be projected by the ordinary
    // boundaries. Custom fields and oversized/tolerance-edge bodies retain
    // the original validation path, where projection may change its distance.
    const simpleBounds = this.boundaries.length === 2 && this.boundaries[0] === this.rectangle && this.boundaries[1] === this.environment &&
      Number.isFinite(cell.radius) && cell.radius >= 0 && cell.radius <= Math.min(this.width, this.height) / 2 &&
      this.rectangle.width === this.width && this.rectangle.height === this.height &&
      this.environment.width === this.width && this.environment.height === this.height;
    let maxRadius = existingMaxRadius || 1;
    if (!existingGrid) for (const other of others) maxRadius = Math.max(maxRadius, other.radius);
    const grid = existingGrid || this.placementGrid.build(others, this.width, this.height, Math.max(8, maxRadius * 2));
    let bestX = 0, bestY = 0, bestDistance = Infinity;
    const point = { x: 0, y: 0, radius: cell.radius, angle: cell.angle };
    this._placementCell = cell;
    const consider = (x, y, project = false) => {
      point.x = clamp(x, cell.radius, this.width - cell.radius); point.y = clamp(y, cell.radius, this.height - cell.radius); point.angle = cell.angle;
      if (!project && simpleBounds && distanceSquared(point, origin) >= bestDistance) { this.diagnostics.placementPrunes++; return; }
      // Only the requested origin needs nearest-shore projection. During the
      // fallback search, reject blocked sites directly: projecting thousands
      // of impossible large discs through detailed bays repeats a global scan.
      if (!project && !this.environment.isDiscFree(point.x, point.y, cell.radius)) return;
      if (project || !simpleBounds) {
        this.constrain(point);
        if (!this.isPositionWalkable(point)) return;
      } else this.diagnostics.placementValidationsReused++;
      const d = distanceSquared(point, origin);
      if (d >= bestDistance) return;
      this._placementPoint = point;
      if (!grid.visit(point.x, point.y, cell.radius + maxRadius, this.positionIsFree, this)) return;
      bestX = point.x; bestY = point.y; bestDistance = d;
    };
    consider(origin.x, origin.y, true);
    if (bestDistance === 0) return { x: bestX, y: bestY };
    this._placementCandidates.length = 0;
    grid.visit(origin.x, origin.y, (cell.radius + maxRadius) * 3, this.collectPlacementCandidate, this);
    this._placementCandidates.sort((a, b) => distanceSquared(a, origin) - distanceSquared(b, origin));
    for (const other of this._placementCandidates) {
      if (other === cell || !other.alive) continue;
      const angle = Math.atan2(origin.y - other.y, origin.x - other.x);
      const distance = cell.radius + other.radius + CONTACT_EPSILON * 0.25;
      for (let i = 0; i < 24; i++) {
        const direction = angle + i * TAU / 24;
        consider(other.x + Math.cos(direction) * distance, other.y + Math.sin(direction) * distance);
      }
    }
    if (bestDistance < Infinity) return { x: bestX, y: bestY };
    // A bounded deterministic grid covers open space when a local cluster is full.
    const columns = Math.max(1, Math.min(80, Math.floor(this.width / (cell.radius * 2))));
    const rows = Math.max(1, Math.min(80, Math.floor(this.height / (cell.radius * 2))));
    for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
      consider((column + 0.5) * this.width / columns, (row + 0.5) * this.height / rows);
    }
    return bestDistance < Infinity ? { x: bestX, y: bestY } : null;
  }

  positionIsFree(other) {
    const cell = this._placementCell, point = this._placementPoint;
    if (other !== cell && other.alive && distanceSquared(point, other) < (cell.radius + other.radius) ** 2) return false;
  }

  collectPlacementCandidate(other) { this._placementCandidates.push(other); }

  isPositionWalkable(cell) {
    return cell.x >= cell.radius - 1e-7 && cell.x <= this.width - cell.radius + 1e-7 &&
      cell.y >= cell.radius - 1e-7 && cell.y <= this.height - cell.radius + 1e-7 &&
      this.environment.isDiscFree(cell.x, cell.y, cell.radius);
  }

  /** Position-based disc collisions; interaction rules run before separation. */
  separateCells(reuseGrid = false) {
    if (!reuseGrid) {
      let bodyArea = 0;
      for (const cell of this.cells) bodyArea += Math.PI * cell.radius * cell.radius;
      if (bodyArea > this.width * this.height * this.environment.walkableFraction + 1e-7) {
        // A resize or radius edit can make the current bodies mathematically
        // impossible to place. Fit immediately instead of spending solver
        // passes projecting oversized discs through every detailed inlet.
        this.packCells();
        return;
      }
    }
    if (this.cells.length < 2) {
      if (this.cells.length && !this.isPositionWalkable(this.cells[0])) this.packCells();
      return;
    }
    if (!reuseGrid) this.buildCollisionGrid();
    let invalidStart = false;
    // Forward integration already validates every moving disc. Standalone
    // separation is also used after direct edits, growth and resize.
    if (!reuseGrid) for (const cell of this.cells) {
      const rectangleFits = cell.x >= cell.radius && cell.y >= cell.radius && cell.x <= this.width - cell.radius && cell.y <= this.height - cell.radius;
      if (!rectangleFits || (this.environment.clearanceLowerBound(cell.x, cell.y) <= cell.radius + 1e-6 && !this.isPositionWalkable(cell))) { invalidStart = true; break; }
    }
    this._solverPairsA ??= []; this._solverPairsB ??= [];
    const sharedPairs = reuseGrid && this._contactPairsReady && this._contactPairGridSerial === this.collisionGrid.buildSerial && this.collisionGrid.geometryMatches(this.cells);
    this._contactPairsReady = false;
    if (sharedPairs) {
      for (const cell of this.cells) { cell._solverAnchorX = cell.x; cell._solverAnchorY = cell.y; }
      this.diagnostics.sharedContactPairs = (this.diagnostics.sharedContactPairs || 0) + 1;
    } else this.buildSolverPairs();
    for (let iteration = 0; iteration < 32; iteration++) {
      this._solverChanged = false;
      this._solverBlocked = false;
      this.diagnostics.solverPasses++; this.diagnostics.lastSolverPasses++;
      for (let i = 0; i < this._solverPairsA.length; i++) {
        this._solverCell = this._solverPairsA[i];
        this.solveOverlap(this._solverPairsB[i]);
      }
      if (!this._solverChanged) {
        if (invalidStart || this._solverBlocked) break;
        this.syncTailHeads(); return;
      }
      // A 3px neighbor-list skin safely covers every unlisted pair while each
      // disc stays within 1.5px of its anchor. Rebuild only when that bound is
      // exceeded, rather than making every solver pass repeat all grid queries.
      for (const cell of this.cells) {
        const dx = cell.x - cell._solverAnchorX, dy = cell.y - cell._solverAnchorY;
        if (dx * dx + dy * dy > 2.25) { this.buildSolverPairs(); break; }
      }
    }
    // Recheck the final configuration: the last pass can have completed a
    // correction even though it still reported movement. Preserve valid groups
    // instead of making an unrelated population repeat placement searches.
    this.buildSolverPairs();
    const count = this.cells.length;
    const canonical = this.boundaries.length === 2 && this.boundaries[0] === this.rectangle && this.boundaries[1] === this.environment;
    if (!this._recoveryParent || this._recoveryParent.length < count) {
      const capacity = Math.max(16, 2 ** Math.ceil(Math.log2(count)));
      this._recoveryParent = new Int32Array(capacity);
      this._recoveryDirty = new Uint8Array(capacity);
      this._recoveryRoots = new Uint8Array(capacity);
    }
    const parent = this._recoveryParent, dirty = this._recoveryDirty, roots = this._recoveryRoots;
    const indices = this._recoveryIndices || (this._recoveryIndices = new Map());
    indices.clear(); dirty.fill(0, 0, count); roots.fill(0, 0, count);
    for (let i = 0; i < count; i++) { parent[i] = i; indices.set(this.cells[i], i); }
    const rootOf = index => {
      let root = index;
      while (parent[root] !== root) root = parent[root];
      while (parent[index] !== index) { const next = parent[index]; parent[index] = root; index = next; }
      return root;
    };
    if (canonical) {
      for (let i = 0; i < this._solverPairsA.length; i++) {
        const a = this._solverPairsA[i], b = this._solverPairsB[i], sum = a.radius + b.radius;
        const squared = distanceSquared(a, b), ai = indices.get(a), bi = indices.get(b);
        if (squared <= (sum + 3) ** 2) parent[rootOf(bi)] = rootOf(ai);
        if (squared < (sum - 1e-9) ** 2) dirty[ai] = dirty[bi] = 1;
      }
      for (let i = 0; i < count; i++) {
        const cell = this.cells[i];
        const rectangleFits = cell.x >= cell.radius && cell.y >= cell.radius && cell.x <= this.width - cell.radius && cell.y <= this.height - cell.radius;
        if (!rectangleFits || (this.environment.clearanceLowerBound(cell.x, cell.y) <= cell.radius + 1e-6 && !this.isPositionWalkable(cell))) dirty[i] = 1;
      }
      for (let i = 0; i < count; i++) if (dirty[i]) roots[rootOf(i)] = 1;
      for (let i = 0; i < count; i++) dirty[i] = roots[rootOf(i)];
    } else dirty.fill(1, 0, count);
    let dirtyCount = 0;
    for (let i = 0; i < count; i++) dirtyCount += dirty[i];
    if (!dirtyCount) { this.syncTailHeads(); return; }
    this.diagnostics.solverFallbacks++;
    this.diagnostics.localizedRecoveryCells = (this.diagnostics.localizedRecoveryCells || 0) + dirtyCount;
    this.diagnostics.recoveryReservedCells = (this.diagnostics.recoveryReservedCells || 0) + count - dirtyCount;
    const placed = this._placedCells || (this._placedCells = []);
    placed.length = 0;
    for (let i = 0; i < count; i++) if (!dirty[i]) placed.push(this.cells[i]);
    const placement = this.placementGrid.build(placed, this.width, this.height, Math.max(8, this.maxRadius * 2));
    for (let i = 0; i < count; i++) {
      if (!dirty[i]) continue;
      const cell = this.cells[i];
      const position = this.findFreePosition(cell, placed, placement, this.maxRadius);
      if (!position) {
        this.diagnostics.recoveryGlobalPacks = (this.diagnostics.recoveryGlobalPacks || 0) + 1;
        this.packCells(); return;
      }
      cell.x = position.x; cell.y = position.y;
      placed.push(cell);
      placement.insert(placed.length - 1);
    }
    this.syncTailHeads();
  }

  solveOverlap(other) {
    const cell = this._solverCell;
    const dx = other.x - cell.x, dy = other.y - cell.y, squared = dx * dx + dy * dy, sum = cell.radius + other.radius;
    if (squared >= (sum - 1e-9) ** 2) return;
    const distance = Math.sqrt(squared);
    let nx, ny;
    if (distance > 1e-12) { nx = dx / distance; ny = dy / distance; }
    else { const angle = (cell.id * 2.399963 + other.id) % TAU; nx = Math.cos(angle); ny = Math.sin(angle); }
    const correction = sum - distance + CONTACT_EPSILON * 0.25, half = correction / 2;
    let moveCell = half, moveOther = half;
    const canonical = this.boundaries.length === 2 && this.boundaries[0] === this.rectangle && this.boundaries[1] === this.environment && typeof this.environment.motionCapacity === 'function';
    let certified = false;
    if (canonical) {
      const capacityCell = this.solverMotionCapacity(cell, -nx, -ny, correction);
      const capacityOther = this.solverMotionCapacity(other, nx, ny, correction);
      if (Number.isFinite(capacityCell) && Number.isFinite(capacityOther)) {
        moveCell = Math.min(half, capacityCell);
        moveOther = Math.min(correction - moveCell, capacityOther);
        moveCell = Math.min(correction - moveOther, capacityCell);
        certified = true;
        if (Math.abs(moveCell - half) > 1e-9 || Math.abs(moveOther - half) > 1e-9)
          this.diagnostics.constraintTransfers = (this.diagnostics.constraintTransfers || 0) + 1;
      }
    }
    cell.x -= nx * moveCell; cell.y -= ny * moveCell; other.x += nx * moveOther; other.y += ny * moveOther;
    if (certified) {
      // Exact directional sweeps already certify terrain containment. The
      // rectangle clamp handles final floating-point endpoint rounding.
      cell.x = clamp(cell.x, cell.radius, this.width - cell.radius); cell.y = clamp(cell.y, cell.radius, this.height - cell.radius);
      other.x = clamp(other.x, other.radius, this.width - other.radius); other.y = clamp(other.y, other.radius, this.height - other.radius);
    } else { this.constrain(cell); this.constrain(other); }
    this.collisionGrid.update(cell); this.collisionGrid.update(other);
    if (moveCell > 1e-12 || moveOther > 1e-12) this._solverChanged = true;
    else this._solverBlocked = true;
  }

  /** Persistent neighboring contacts, independent of gameplay encounter latches. */
  prepareMotionContacts(maxTravel, force = false) {
    const cells = this.cells, environment = this.environment;
    const pairs = this._motionPairs || (this._motionPairs = []);
    const geometryChanged = this._motionEnvironment !== environment || this._motionEnvironmentVersion !== environment.version ||
      this._motionWidth !== this.width || this._motionHeight !== this.height;
    let rebuild = force || !this._motionMembers || this._motionMembers.length !== cells.length ||
      this._motionEnvironment !== environment || this._motionEnvironmentVersion !== environment.version ||
      this._motionWidth !== this.width || this._motionHeight !== this.height || maxTravel > (this._motionHorizon ?? -1);
    if (!rebuild) for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      if (this._motionMembers[i] !== cell || cell.radius !== cell._motionAnchorRadius ||
          (cell.x - cell._motionAnchorX) ** 2 + (cell.y - cell._motionAnchorY) ** 2 > 2.25) { rebuild = true; break; }
    }
    if (!rebuild) {
      this.diagnostics.motionContactsReused = (this.diagnostics.motionContactsReused || 0) + pairs.length;
      return pairs;
    }
    const cache = this._motionCache || (this._motionCache = new Map());
    const pool = this._motionPool || (this._motionPool = []);
    const stamp = this._motionStamp = (this._motionStamp || 0) + 1;
    pairs.length = 0;
    const members = this._motionMembers || (this._motionMembers = []);
    members.length = cells.length;
    for (let i = 0; i < cells.length; i++) members[i] = cells[i];
    this._motionEnvironment = environment; this._motionEnvironmentVersion = environment.version;
    this._motionWidth = this.width; this._motionHeight = this.height;
    // Keep a displacement horizon until it grows; shrinking it each tick would
    // rebuild the neighbor list as arrival speeds and bursts vary slightly.
    this._motionHorizon = Math.max(Math.ceil(maxTravel * 4) / 4, this._motionHorizon || 0);
    this._motionSkin = this._motionHorizon * 2 + 3;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      cell._motionIndex = i; cell._motionAnchorX = cell.x; cell._motionAnchorY = cell.y; cell._motionAnchorRadius = cell.radius;
      (cell._motionLinks || (cell._motionLinks = [])).length = 0;
    }
    for (const cell of cells) {
      this._motionSource = cell;
      this.collisionGrid.visit(cell.x, cell.y, cell.radius + this.maxRadius + this._motionSkin, this.collectMotionContact, this);
    }
    if (geometryChanged) for (const pair of pairs) pair.lambda = 0;
    for (const [a, neighbors] of cache) {
      for (const [b, contact] of neighbors) if (contact.stamp !== stamp) {
        neighbors.delete(b); contact.a = contact.b = null; pool.push(contact);
      }
      if (!neighbors.size) cache.delete(a);
    }
    // Pool memory is bounded by the largest live broad phase, not births over time.
    if (pool.length > Math.max(16, pairs.length)) pool.length = Math.max(16, pairs.length);
    const capacity = Math.max(16, 2 ** Math.ceil(Math.log2(Math.max(1, cells.length))));
    if (!this._motionParent || this._motionParent.length < cells.length) {
      this._motionParent = new Int32Array(capacity); this._motionDirty = new Uint8Array(capacity);
      this._motionPreGuard = new Uint8Array(capacity);
    }
    const parent = this._motionParent;
    for (let i = 0; i < cells.length; i++) parent[i] = i;
    this.diagnostics.motionIslands = cells.length;
    this.diagnostics.motionGraphRebuilds = (this.diagnostics.motionGraphRebuilds || 0) + 1;
    return pairs;
  }

  collectMotionContact(other) {
    const a = this._motionSource;
    if (other.id <= a.id || distanceSquared(a, other) > (a.radius + other.radius + this._motionSkin) ** 2) return;
    let neighbors = this._motionCache.get(a);
    if (!neighbors) { neighbors = new Map(); this._motionCache.set(a, neighbors); }
    let pair = neighbors.get(other);
    if (!pair) {
      pair = this._motionPool.pop();
      if (!pair) { pair = {}; this.diagnostics.motionContactAllocations = (this.diagnostics.motionContactAllocations || 0) + 1; }
      pair.a = a; pair.b = other; pair.lambda = 0; pair.resting = false; pair.ax = NaN;
      neighbors.set(other, pair);
      this.diagnostics.motionContactsCreated = (this.diagnostics.motionContactsCreated || 0) + 1;
    } else this.diagnostics.motionContactsReused = (this.diagnostics.motionContactsReused || 0) + 1;
    pair.stamp = this._motionStamp;
    this._motionPairs.push(pair);
    a._motionLinks.push(pair); other._motionLinks.push(pair);
  }

  motionRoot(index) {
    const parent = this._motionParent;
    while (parent[index] !== index) { parent[index] = parent[parent[index]]; index = parent[index]; }
    return index;
  }

  joinMotion(first, second, flags) {
    let a = this.motionRoot(first), b = this.motionRoot(second);
    if (a === b) return a;
    if (a > b) { const swap = a; a = b; b = swap; }
    this._motionParent[b] = a;
    if (flags) { flags[a] |= flags[b]; flags[b] = 0; }
    return a;
  }

  /** Exact first impact of relative linear motion; safe for tangent starts. */
  motionImpact(px, py, dx, dy, radius) {
    const travelSquared = dx * dx + dy * dy, closing = -(px * dx + py * dy);
    if (travelSquared < 1e-24 || closing <= 1e-12) return 1;
    const gapSquared = Math.max(0, px * px + py * py - radius * radius);
    const discriminant = closing * closing - travelSquared * gapSquared;
    if (discriminant < 0) return 1;
    const time = gapSquared / (closing + Math.sqrt(discriminant));
    return time < 1 ? Math.max(0, time - Math.min(1e-3, 1e-7 / Math.sqrt(travelSquared))) : 1;
  }

  /** Closest feasible 2D displacement for already touching neighbors. */
  guardContactPlanes(cell, dx, dy, stamp) {
    const needed = cell._motionLinks.length + 5;
    if (!this._guardPlaneX || this._guardPlaneX.length < needed) {
      const capacity = 2 ** Math.ceil(Math.log2(Math.max(16, needed)));
      this._guardPlaneX = new Float64Array(capacity); this._guardPlaneY = new Float64Array(capacity);
      this._guardPlaneLimit = new Float64Array(capacity);
    }
    const px = this._guardPlaneX, py = this._guardPlaneY, limits = this._guardPlaneLimit;
    let count = 0;
    for (const pair of cell._motionLinks) {
      // New contacts use exact first-impact sweeps. At existing contacts the
      // supporting planes prevent a follower spending space which a tangential
      // escape will only open later in the tick.
      if (!pair.resting) continue;
      const first = pair.a === cell, other = first ? pair.b : pair.a;
      const nx = first ? pair.nx : -pair.nx, ny = first ? pair.ny : -pair.ny;
      const otherX = other._motionGuardStamp === stamp ? other._motionX : 0;
      const otherY = other._motionGuardStamp === stamp ? other._motionY : 0;
      px[count] = nx; py[count] = ny;
      limits[count++] = Math.max(0, pair.gap + nx * otherX + ny * otherY);
    }
    const shore = cell._motionShore;
    if (shore.active && Number.isFinite(shore.gap)) {
      px[count] = -shore.nx; py[count] = -shore.ny; limits[count++] = Math.max(0, shore.gap);
    }
    px[count] = -1; py[count] = 0; limits[count++] = Math.max(0, cell.x - cell.radius);
    px[count] = 1; py[count] = 0; limits[count++] = Math.max(0, this.width - cell.radius - cell.x);
    px[count] = 0; py[count] = -1; limits[count++] = Math.max(0, cell.y - cell.radius);
    px[count] = 0; py[count] = 1; limits[count++] = Math.max(0, this.height - cell.radius - cell.y);
    let x = dx, y = dy;
    // Incremental half-plane projection. Every plane contains zero, so a valid
    // solution exists; each violated boundary is clipped against earlier ones.
    for (let i = 0; i < count; i++) {
      if (px[i] * x + py[i] * y <= limits[i] + 1e-12) continue;
      const ox = px[i] * limits[i], oy = py[i] * limits[i], tx = -py[i], ty = px[i];
      let low = -Infinity, high = Infinity;
      for (let j = 0; j < i; j++) {
        const denominator = px[j] * tx + py[j] * ty;
        const remainder = limits[j] - px[j] * ox - py[j] * oy;
        if (denominator > 1e-12) high = Math.min(high, remainder / denominator);
        else if (denominator < -1e-12) low = Math.max(low, remainder / denominator);
        else if (remainder < -1e-9) { x = y = 0; low = 1; high = 0; break; }
      }
      if (low > high + 1e-9) { x = y = 0; break; }
      const along = clamp((dx - ox) * tx + (dy - oy) * ty, low, high);
      x = ox + tx * along; y = oy + ty * along;
    }
    // The convex projection contains zero and cannot increase preferred length.
    // Guard roundoff explicitly so the broad-phase displacement proof holds.
    const before = Math.hypot(dx, dy), after = Math.hypot(x, y);
    if (after > before && after > 0) { x *= before / after; y *= before / after; }
    cell._motionX = x; cell._motionY = y;
  }

  /** A continuous, local fallback retains escape/slide motion and real touches. */
  guardMotionIslands(dirty, dt, broad = false) {
    const pending = this._motionGuardCells || (this._motionGuardCells = []);
    pending.length = 0;
    for (const cell of this.cells) if (dirty[this.motionRoot(cell._motionIndex)]) pending.push(cell);
    // Advance leading cells first so a translating pack can open space for its
    // followers. Each member still has its own preferred direction and body.
    if (!this._motionMeanX || this._motionMeanX.length < this._motionParent.length) {
      this._motionMeanX = new Float64Array(this._motionParent.length);
      this._motionMeanY = new Float64Array(this._motionParent.length);
      this._motionFractions = new Float64Array(this._motionParent.length);
    }
    const meanX = this._motionMeanX, meanY = this._motionMeanY, fractions = this._motionFractions;
    meanX.fill(0, 0, this.cells.length); meanY.fill(0, 0, this.cells.length); fractions.fill(1, 0, this.cells.length);
    for (const cell of pending) {
      const root = this.motionRoot(cell._motionIndex);
      meanX[root] += cell._preferredDX; meanY[root] += cell._preferredDY;
    }
    for (const cell of pending) {
      const root = this.motionRoot(cell._motionIndex);
      cell._motionOrder = cell.x * meanX[root] + cell.y * meanY[root];
    }
    pending.sort((a, b) => b._motionOrder - a._motionOrder || a.id - b.id);
    const stamp = this._motionGuardStamp = (this._motionGuardStamp || 0) + 1;
    for (const cell of pending) {
      this.guardContactPlanes(cell, cell._preferredDX, cell._preferredDY, stamp);
      let dx = cell._motionX, dy = cell._motionY;
      let fraction = 1;
      for (const pair of cell._motionLinks) {
        const other = pair.a === cell ? pair.b : pair.a;
        fraction = Math.min(fraction, this.motionImpact(other.x - cell.x, other.y - cell.y, -dx, -dy, cell.radius + other.radius));
      }
      dx *= fraction; dy *= fraction;
      if (Math.abs(dx) + Math.abs(dy) > 1e-12 && !this.environment.empty) {
        const terrain = this.environment.motionCapacity(cell.x, cell.y, cell.radius, dx, dy);
        if (Number.isFinite(terrain)) { dx *= terrain; dy *= terrain; }
        else dx = dy = 0;
      }
      cell._motionX = dx; cell._motionY = dy;
      cell._motionGuardStamp = stamp;
      cell.x += dx; cell.y += dy;
    }
    // Positions above are temporary for the stationary-neighbor sweeps. The
    // common commit below applies every displacement once and records tails.
    for (const cell of pending) { cell.x = cell._motionStartX; cell.y = cell._motionStartY; }
    // Sequential construction keeps endpoints clear. Also validate the shared
    // time interval, shortening the island to its first impact if paths cross.
    for (const pair of this._motionPairs) {
      const root = this.motionRoot(pair.a._motionIndex);
      if (!dirty[root]) continue;
      const a = pair.a, b = pair.b;
      const px = b.x - a.x, py = b.y - a.y, dx = b._motionX - a._motionX, dy = b._motionY - a._motionY;
      const squared = dx * dx + dy * dy, time = squared > 1e-24 ? clamp(-(px * dx + py * dy) / squared, 0, 1) : 0;
      if ((px + dx * time) ** 2 + (py + dy * time) ** 2 < (a.radius + b.radius - 1e-9) ** 2)
        fractions[root] = Math.min(fractions[root], this.motionImpact(px, py, dx, dy, a.radius + b.radius));
    }
    let rejected = 0;
    for (let i = 0; i < this.cells.length; i++) if (dirty[i] && fractions[i] < 1e-12) rejected++;
    for (const cell of pending) {
      const fraction = fractions[this.motionRoot(cell._motionIndex)];
      cell._motionX *= fraction; cell._motionY *= fraction;
    }
    // Guard islands contain active constraints, while the neighbor list also
    // retains a wider safety skin. If changed paths activate a new cross-island
    // collision, conservatively expand only then and run the exact guard once
    // more. The broad retry cannot create unlisted interacting components.
    let crossIsland = false;
    for (const pair of this._motionPairs) {
      const a = pair.a, b = pair.b;
      if (this.motionRoot(a._motionIndex) === this.motionRoot(b._motionIndex)) continue;
      const px = b.x - a.x, py = b.y - a.y, dx = b._motionX - a._motionX, dy = b._motionY - a._motionY;
      const squared = dx * dx + dy * dy, time = squared > 1e-24 ? clamp(-(px * dx + py * dy) / squared, 0, 1) : 0;
      if ((px + dx * time) ** 2 + (py + dy * time) ** 2 < (a.radius + b.radius - 1e-9) ** 2) { crossIsland = true; break; }
    }
    if (crossIsland && !broad) {
      for (const pair of this._motionPairs) this.joinMotion(pair.a._motionIndex, pair.b._motionIndex, dirty);
      this.diagnostics.motionIslandExpansions = (this.diagnostics.motionIslandExpansions || 0) + 1;
      return this.guardMotionIslands(dirty, dt, true);
    }
    this.diagnostics.motionRollbacks = (this.diagnostics.motionRollbacks || 0) + rejected;
    this.diagnostics.motionGuardedCells = (this.diagnostics.motionGuardedCells || 0) + pending.length;
    pending.length = 0;
  }

  /** Project preferred displacement onto persistent hard contact constraints. */
  advanceConstrained(dt) {
    const cells = this.cells, environment = this.environment, diagnostics = this.diagnostics;
    let maxTravel = 0;
    for (const cell of cells) maxTravel = Math.max(maxTravel, Math.hypot(cell._preferredDX, cell._preferredDY));
    let pairs = this.prepareMotionContacts(maxTravel);
    let invalid = false;
    for (const pair of pairs) if (distanceSquared(pair.a, pair.b) < (pair.a.radius + pair.b.radius - 1e-9) ** 2) { invalid = true; break; }
    for (const cell of cells) {
      const certified = cell._motionValidX === cell.x && cell._motionValidY === cell.y && cell._motionValidRadius === cell.radius &&
        cell._motionValidEnvironment === environment && cell._motionValidVersion === environment.version &&
        cell._motionValidWidth === this.width && cell._motionValidHeight === this.height;
      if (!certified && !this.isPositionWalkable(cell)) invalid = true;
    }
    if (invalid) {
      // Edits, growth or an external caller can begin with invalid geometry.
      // Repair once through the established path; ordinary jams start valid.
      this.separateCells(false); this.buildCollisionGrid();
      pairs = this.prepareMotionContacts(maxTravel, true);
    }
    for (const cell of cells) {
      cell._motionStartX = cell.x; cell._motionStartY = cell.y;
      cell._motionX = cell._preferredDX; cell._motionY = cell._preferredDY;
      cell._motionShore = environment.getMotionContact(cell, maxTravel);
    }
    const preGuard = this._motionPreGuard; preGuard.fill(0, 0, cells.length);
    // Broad-phase skin pairs are candidates, not physical contacts. Build the
    // active graph anew from cheap cached geometry, without rebuilding the grid.
    for (let i = 0; i < cells.length; i++) { this._motionParent[i] = i; cells[i]._motionActive = false; }
    for (const pair of pairs) {
      const a = pair.a, b = pair.b;
      if (pair.ax !== a.x || pair.ay !== a.y || pair.bx !== b.x || pair.by !== b.y || pair.ra !== a.radius || pair.rb !== b.radius) {
        const dx = b.x - a.x, dy = b.y - a.y, distance = Math.hypot(dx, dy);
        const nx = distance > 1e-12 ? dx / distance : 1, ny = distance > 1e-12 ? dy / distance : 0;
        if (pair.ra !== a.radius || pair.rb !== b.radius || nx * pair.nx + ny * pair.ny < 0.95) pair.lambda = 0;
        pair.nx = nx; pair.ny = ny; pair.gap = Math.max(0, distance - a.radius - b.radius);
        pair.ax = a.x; pair.ay = a.y; pair.bx = b.x; pair.by = b.y; pair.ra = a.radius; pair.rb = b.radius;
      }
      pair.lambda = Math.max(0, (pair.lambda || 0) * (pair.dt ? dt / pair.dt : 1)); pair.dt = dt;
      // Retain a short-lived resting-contact support plane while bodies slide
      // apart. This is physics cache state only; gameplay still tests real touch.
      pair.resting = pair.gap <= CONTACT_EPSILON || (pair.resting && pair.gap <= 0.5);
      if (pair.gap > maxTravel * 2 + 1e-8) pair.lambda = 0;
      const impact = this.motionImpact(b.x - a.x, b.y - a.y, b._preferredDX - a._preferredDX, b._preferredDY - a._preferredDY,
        a.radius + b.radius) < 1;
      if (pair.resting || pair.lambda > 1e-12 || impact) {
        const root = this.joinMotion(a._motionIndex, b._motionIndex, preGuard);
        a._motionActive = b._motionActive = true;
        if (impact) preGuard[root] = 1;
      }
    }
    let unguarded = 0;
    for (const cell of cells) {
      const shore = cell._motionShore;
      if (cell._motionActive && ((shore.active && Number.isFinite(shore.gap) &&
          cell._preferredDX * shore.nx + cell._preferredDY * shore.ny < -Math.max(0, shore.gap)) ||
          cell.x + cell._preferredDX < cell.radius || cell.x + cell._preferredDX > this.width - cell.radius ||
          cell.y + cell._preferredDY < cell.radius || cell.y + cell._preferredDY > this.height - cell.radius))
        preGuard[this.motionRoot(cell._motionIndex)] = 1;
    }
    for (const cell of cells) if (!preGuard[this.motionRoot(cell._motionIndex)]) unguarded++;
    for (const pair of pairs) {
      const a = pair.a, b = pair.b;
      // An exact local contact solve is already required for these islands.
      // Avoid warming/iterating a candidate which would then be discarded.
      if (preGuard[this.motionRoot(a._motionIndex)]) { pair.lambda = 0; continue; }
      a._motionX -= pair.nx * pair.lambda; a._motionY -= pair.ny * pair.lambda;
      b._motionX += pair.nx * pair.lambda; b._motionY += pair.ny * pair.lambda;
    }
    // These passes do only scalar contact arithmetic. Exact polygon sweeps are
    // performed once per moved cell below, never inside the constraint loop.
    let passes = 0;
    for (; unguarded && passes < 24; passes++) {
      let change = 0;
      for (const pair of pairs) {
        const a = pair.a, b = pair.b;
        const separation = pair.gap + pair.nx * (b._motionX - a._motionX) + pair.ny * (b._motionY - a._motionY);
        if (preGuard[this.motionRoot(a._motionIndex)] || preGuard[this.motionRoot(b._motionIndex)]) {
          if (separation < -1e-10) this.joinMotion(a._motionIndex, b._motionIndex, preGuard);
          continue;
        }
        const lambda = Math.max(0, pair.lambda - separation * 0.5), delta = lambda - pair.lambda;
        if (lambda > 1e-12) this.joinMotion(a._motionIndex, b._motionIndex, preGuard);
        pair.lambda = lambda; change = Math.max(change, Math.abs(delta));
        a._motionX -= pair.nx * delta; a._motionY -= pair.ny * delta;
        b._motionX += pair.nx * delta; b._motionY += pair.ny * delta;
      }
      for (const cell of cells) {
        if (preGuard[this.motionRoot(cell._motionIndex)]) continue;
        const beforeX = cell._motionX, beforeY = cell._motionY, shore = cell._motionShore;
        if (shore.active && Number.isFinite(shore.gap)) {
          const violation = -Math.max(0, shore.gap) - (cell._motionX * shore.nx + cell._motionY * shore.ny);
          if (violation > 0) { cell._motionX += shore.nx * violation; cell._motionY += shore.ny * violation; }
        }
        // The global displacement bound certifies completeness of the broad phase.
        const travel = Math.hypot(cell._motionX, cell._motionY);
        if (travel > maxTravel && travel > 0) { cell._motionX *= maxTravel / travel; cell._motionY *= maxTravel / travel; }
        cell._motionX = clamp(cell._motionX, cell.radius - cell.x, this.width - cell.radius - cell.x);
        cell._motionY = clamp(cell._motionY, cell.radius - cell.y, this.height - cell.radius - cell.y);
        change = Math.max(change, Math.abs(cell._motionX - beforeX), Math.abs(cell._motionY - beforeY));
      }
      if (change < 1e-10) { passes++; break; }
    }
    diagnostics.motionLastPasses = passes;
    diagnostics.motionSolverPasses = (diagnostics.motionSolverPasses || 0) + passes;
    const dirty = this._motionDirty;
    for (let i = 0; i < cells.length; i++) dirty[i] = preGuard[i];
    for (const cell of cells) {
      if (preGuard[this.motionRoot(cell._motionIndex)]) continue;
      if (Math.abs(cell._motionX) + Math.abs(cell._motionY) > 1e-12 && !environment.empty) {
        const fraction = environment.motionCapacity(cell.x, cell.y, cell.radius, cell._motionX, cell._motionY);
        if (Number.isFinite(fraction)) { cell._motionX *= fraction; cell._motionY *= fraction; }
        else dirty[this.motionRoot(cell._motionIndex)] = 1;
      }
    }
    for (const pair of pairs) {
      const a = pair.a, b = pair.b;
      if (preGuard[this.motionRoot(a._motionIndex)] && this.motionRoot(a._motionIndex) === this.motionRoot(b._motionIndex)) continue;
      const px = b.x - a.x, py = b.y - a.y, dx = b._motionX - a._motionX, dy = b._motionY - a._motionY;
      const travelSquared = dx * dx + dy * dy;
      const time = travelSquared > 1e-24 ? clamp(-(px * dx + py * dy) / travelSquared, 0, 1) : 0;
      if ((px + dx * time) ** 2 + (py + dy * time) ** 2 < (a.radius + b.radius - 1e-9) ** 2)
        dirty[this.joinMotion(a._motionIndex, b._motionIndex, dirty)] = 1;
      // A conservative tangent plane can leave a small artificial gap. When
      // preferred paths would really touch, exact sweeps preserve touch-based
      // mating/combat instead of hovering indefinitely just outside contact.
      if (this.motionImpact(px, py, b._preferredDX - a._preferredDX, b._preferredDY - a._preferredDY, a.radius + b.radius) < 1)
        dirty[this.joinMotion(a._motionIndex, b._motionIndex, dirty)] = 1;
    }
    let blocked = 0, guarded = 0;
    for (let i = 0; i < cells.length; i++) if (dirty[i]) guarded++;
    if (guarded) this.guardMotionIslands(dirty, dt);
    for (const cell of cells) {
      cell.x += cell._motionX; cell.y += cell._motionY;
      cell.actualSpeed = Math.hypot(cell._motionX, cell._motionY) / dt;
      if (cell.actualSpeed < cell.currentSpeed * 0.95) blocked++;
      cell._motionValidX = cell.x; cell._motionValidY = cell.y; cell._motionValidRadius = cell.radius;
      cell._motionValidEnvironment = environment; cell._motionValidVersion = environment.version;
      cell._motionValidWidth = this.width; cell._motionValidHeight = this.height;
      this.recordTail(cell, cell._motionStartX, cell._motionStartY);
      this.recordMotionProgress(cell, dt, Math.hypot(cell._motionX, cell._motionY));
    }
    diagnostics.motionBlockedCells = blocked;
    diagnostics.motionGuardedIslands = (diagnostics.motionGuardedIslands || 0) + guarded;
    let islands = 0;
    for (let i = 0; i < cells.length; i++) if (this.motionRoot(i) === i) islands++;
    diagnostics.motionIslands = islands;
  }

  solverMotionCapacity(cell, ux, uy, requested) {
    const radius = cell.radius, x = cell.x, y = cell.y;
    if (!Number.isFinite(radius) || radius < 0 || radius > Math.min(this.width, this.height) / 2 ||
        !Number.isFinite(x) || !Number.isFinite(y) || x < radius || y < radius || x > this.width - radius || y > this.height - radius ||
        this.rectangle.width !== this.width || this.rectangle.height !== this.height || this.environment.width !== this.width || this.environment.height !== this.height) return NaN;
    let distance = requested;
    if (ux > 0) distance = Math.min(distance, (this.width - radius - x) / ux);
    else if (ux < 0) distance = Math.min(distance, (radius - x) / ux);
    if (uy > 0) distance = Math.min(distance, (this.height - radius - y) / uy);
    else if (uy < 0) distance = Math.min(distance, (radius - y) / uy);
    distance = Math.max(0, distance);
    if (this.environment.empty) return distance;
    const fraction = this.environment.motionCapacity(x, y, radius, ux * distance, uy * distance);
    return Number.isFinite(fraction) ? distance * fraction : NaN;
  }

  buildSolverPairs() {
    this._solverPairsA.length = this._solverPairsB.length = 0;
    for (const cell of this.cells) {
      cell._solverAnchorX = cell.x; cell._solverAnchorY = cell.y; this._solverCell = cell;
      this.collisionGrid.visit(cell.x, cell.y, cell.radius + this.maxRadius + 3, this.collectSolverPair, this);
    }
  }

  collectSolverPair(other) {
    const cell = this._solverCell;
    if (other.id <= cell.id) return;
    this.diagnostics.collisionCandidates++;
    if (distanceSquared(cell, other) <= (cell.radius + other.radius + 3) ** 2) {
      this._solverPairsA.push(cell); this._solverPairsB.push(other);
    }
  }

  buildCollisionGrid(reuse = false) {
    this.maxRadius = 1;
    for (const cell of this.cells) this.maxRadius = Math.max(this.maxRadius, cell.radius);
    const size = Math.max(8, this.maxRadius * 2 + 3);
    if (reuse && this.collisionGrid.matches(this.cells, this.width, this.height, size)) {
      this.collisionGrid.canonicalize();
      this.diagnostics.collisionGridReuses = (this.diagnostics.collisionGridReuses || 0) + 1;
    } else this.collisionGrid.build(this.cells, this.width, this.height, size);
    return this.collisionGrid;
  }

  packCells() {
    // On an extreme resize/trait edit there may be less area than the existing
    // bodies require. Fit the whole population proportionally instead of losing
    // life or leaving overlapping bodies. Normal scenes retain their full radii.
    const count = this.cells.length;
    if (this.environment.obstacles.length && count) {
      // Reserve nonoverlapping sites in free space before choosing a common
      // radius scale. This fallback must never pack a cell inside an island.
      const maxNatural = Math.max(...this.cells.map(cell => cell.naturalRadius));
      let columns = Math.max(1, Math.ceil(Math.sqrt(count * 1.8 * this.width / this.height)));
      for (let attempt = 0; attempt < 16; attempt++) {
        const rows = Math.max(1, Math.ceil(columns * this.height / this.width));
        const spacing = Math.min(this.width / columns, this.height / rows);
        const radius = Math.min(maxNatural, spacing * 0.47);
        const slots = [];
        for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
          const x = (column + 0.5) * this.width / columns, y = (row + 0.5) * this.height / rows;
          if (this.environment.isDiscFree(x, y, radius)) slots.push({ x, y });
        }
        if (slots.length >= count) {
          this.radiusScale = Math.min(1, radius / maxNatural);
          this.cells.forEach((cell, i) => {
            const slot = slots[Math.floor(i * slots.length / count)];
            this.updateTraits(cell); cell.x = slot.x; cell.y = slot.y;
          });
          this.syncTailHeads();
          return;
        }
        columns = Math.ceil(columns * 1.4) + 1;
      }
      throw new Error('Unable to reserve free playground space for the population.');
    }
    let columns = 1, spacing = 0;
    for (let candidate = 1; candidate <= count; candidate++) {
      const size = Math.min(this.width / candidate, this.height / Math.ceil(count / candidate));
      if (size > spacing) { spacing = size; columns = candidate; }
    }
    const rows = Math.ceil(count / columns);
    const maxNatural = Math.max(...this.cells.map(cell => cell.naturalRadius));
    this.radiusScale = Math.min(1, spacing * 0.48 / maxNatural);
    this.cells.forEach((cell, i) => {
      this.updateTraits(cell);
      cell.x = (i % columns + 0.5) * this.width / columns;
      cell.y = (Math.floor(i / columns) + 0.5) * this.height / rows;
      this.constrain(cell);
    });
    this.syncTailHeads();
  }

  syncTailHeads() {
    for (const cell of this.cells) if (cell.tail.length) {
      if (cell.tail._spatialSampling) this.recordTail(cell);
      else { const head = cell.tail.at(0); head.x = cell.x; head.y = cell.y; }
    }
  }

  tailCapacity(cell) {
    return Math.min(this.settings.maxTailLength, this.settings.tailLength + cell.eaten * this.settings.tailPerMeal);
  }

  /** Bounded distance samples plus a live head; no per-step point allocation. */
  recordTail(cell, previousX = cell.tail?._headX ?? cell.x, previousY = cell.tail?._headY ?? cell.y) {
    const tail = cell.tail, capacity = this.tailCapacity(cell);
    if (tail.capacity !== capacity) tail.resize(capacity);
    const spacing = tailSampleSpacing(cell.radius);
    tail.distanceLimit = Math.max(0, capacity - 1) * spacing;
    if (!capacity) {
      tail.clear(); tail._spatialSampling = false;
      return;
    }
    if (!tail._spatialSampling || !tail.length) {
      // Old/manual histories remain usable. Their newest point becomes the live
      // endpoint, while newly traveled segments use body-relative spacing.
      if (!tail.length) {
        const point = tail.reserve(); point.x = previousX; point.y = previousY;
      }
      tail._headX = previousX; tail._headY = previousY;
      tail._distanceSinceSample = 0; tail._headCommitted = true;
      tail._spatialSampling = true;
    }
    if (tail._spacing !== spacing) {
      tail._spacing = spacing; tail._distanceSinceSample = 0;
      tail._headCommitted = true;
    }
    const startX = tail._headX, startY = tail._headY;
    const dx = cell.x - startX, dy = cell.y - startY;
    const distance = Math.hypot(dx, dy);
    if (distance > 1e-12) {
      const version = tail.version;
      let traveled = 0, remainder = tail._distanceSinceSample;
      // Teleports/resize corrections must not iterate the discarded old path.
      if (distance / spacing > capacity + 1) {
        const crossings = Math.floor((remainder + distance) / spacing);
        traveled = Math.max(0, (crossings - capacity + 1) * spacing - remainder);
        tail.clear();
        const point = tail.reserve();
        point.x = startX + dx * traveled / distance; point.y = startY + dy * traveled / distance;
        remainder = 0; tail._headCommitted = true;
      }
      if (tail._headCommitted && capacity > 1) {
        const point = tail.reserve();
        point.x = startX + dx * traveled / distance; point.y = startY + dy * traveled / distance;
        tail._headCommitted = false;
      }
      while (distance - traveled + 1e-10 >= spacing - remainder) {
        traveled = Math.min(distance, traveled + spacing - remainder);
        const point = tail.at(0);
        point.x = startX + dx * traveled / distance; point.y = startY + dy * traveled / distance;
        remainder = 0; tail._headCommitted = true;
        if (distance - traveled <= 1e-10) break;
        if (capacity > 1) tail.reserve();
        tail._headCommitted = false;
      }
      const head = tail.at(0); head.x = cell.x; head.y = cell.y;
      remainder += distance - traveled;
      tail._distanceSinceSample = remainder;
      // reserve()/clear() already invalidate the geometry on sample commits.
      // A moving live endpoint needs one invalidation only when neither ran.
      if (tail.version === version) tail.version++;
    }
    tail._headX = cell.x; tail._headY = cell.y;
  }

  constrain(cell, previousX, previousY) {
    for (const boundary of this.boundaries) boundary.constrain?.(cell, previousX, previousY);
  }

  step(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    // Browser/native hosts may be suspended; do not catch up an entire sleep.
    const elapsed = Math.min(seconds, 1);
    const steps = Math.ceil(elapsed * 60);
    const dt = elapsed / steps;
    for (let i = 0; i < steps; i++) this.integrate(dt);
  }

  integrate(dt) {
    this.time += dt;
    const s = this.settings;
    const echoDuration = s.birthEchoDuration ?? 5;
    while (this.birthEchoes.size && this.time - this.birthEchoes.slots[this.birthEchoes.start].bornAt + 1e-9 >= echoDuration) this.birthEchoes.removeOldest();
    while (this.deathEvents.size && this.time - this.deathEvents.slots[this.deathEvents.start].diedAt + 1e-9 >= MAX_LIFE_ANIMATION_DURATION) this.deathEvents.removeOldest();
    this.diagnostics.lastSolverPasses = 0;
    if (this._knownCells !== this.cells || this._knownCount !== this.cells.length) {
      this.byId.clear(); for (const cell of this.cells) this.byId.set(cell.id, cell);
    }
    this.updateFinalShowdown();
    let needsVision = false, needsCorpses = false;
    for (const cell of this.cells) {
      this.ensureHistories(cell);
      const capacity = this.tailCapacity(cell);
      if (cell.tail.capacity !== capacity) cell.tail.resize(capacity);
      cell.cooldown = Math.max(0, cell.cooldown - dt);
      if (cell.cooldown < 1e-9) cell.cooldown = 0;
      const immature = !this.isMature(cell);
      if (cell.wasImmature && !immature) { this.pendingContacts.push(cell); cell.nextPerception = this.time; }
      cell.wasImmature = immature;
      if (this.time >= cell.nextPerception || this.time >= cell.nextSense) needsVision = true;
      if (this.time >= cell.nextSense) needsCorpses = true;
    }
    this.buildCollisionGrid(true);
    // Only new/timer-eligible cells need an extra pre-movement touch query.
    // Ordinary interactions share the post-movement grid with separation.
    if (this.pendingContacts.length) {
      this.resolveContacts(this.collisionGrid, this.pendingContacts);
      this.buildCollisionGrid();
      needsVision = true;
      needsCorpses = true;
    }
    if (needsVision) this.visionGrid.build(this.cells, this.width, this.height, 160);
    if (needsCorpses && this.corpses.length) this.corpseGrid.build(this.corpses, this.width, this.height, 160);
    const constrainedMotion = this.boundaries.length === 2 && this.boundaries[0] === this.rectangle && this.boundaries[1] === this.environment &&
      typeof this.environment.getMotionContact === 'function' && this.rectangle.width === this.width && this.rectangle.height === this.height &&
      this.environment.width === this.width && this.environment.height === this.height;
    for (const cell of this.cells) {
      if (this.time >= cell.nextPerception) {
        this.sense(cell);
        // Stagger the first recurrence so a large seeded scene does not have
        // every perception update hit the same displayed frame forever.
        const phase = cell._sensed ? 0 : (cell.id * 0.61803398875 % 1) * 0.1;
        cell.nextPerception = this.time + 0.1 + phase; cell._sensed = true;
      }
      if (this.time >= cell.nextSense) {
        this.observe(cell);
        const phase = cell._observed ? 0 : (cell.id * 0.38196601125 % 1) * s.memorySampleInterval;
        cell.nextSense = this.time + s.memorySampleInterval + phase; cell._observed = true;
      }
      this._dangerCell = cell; this._dangerEnemy = null; this._dangerDistance = Infinity;
      this.collisionGrid.visit(cell.x, cell.y, Math.min(cell.vision, cell.radius + this.maxRadius + Math.max(cell.speed, cell.currentSpeed) * 0.15 + 8), this.findImmediateThreat, this);
      cell.immediateEnemy = this._dangerEnemy;
      this.move(cell, null, dt, constrainedMotion);
    }
    if (constrainedMotion) this.advanceConstrained(dt);
    this.buildCollisionGrid();
    this.resolveContacts(this.collisionGrid);
    this.separateCells(true);
    let expired = 0;
    while (expired < this.corpses.length && this.time - this.corpses[expired].diedAt >= s.corpseDuration) expired++;
    if (expired) this.corpses.splice(0, expired);
    this._knownCells = this.cells; this._knownCount = this.cells.length;
    if (s.factionMode && !this.finalShowdown) {
      const populations = this.getFactionPopulations();
      let active = 0, viable = 0;
      for (const population of populations) { if (population) active++; if (population > 1) viable++; }
      const resolved = active <= 1 || viable === 1;
      if (resolved) {
        if (this.lonelySince === null) this.lonelySince = this.time;
        if (this.time - this.lonelySince + 1e-9 >= s.restartDelay) this.reset();
      } else this.lonelySince = null;
    } else if (this.cells.length < 2) {
      if (this.lonelySince === null) this.lonelySince = this.time;
      if (s.autoRestart && this.time - this.lonelySince >= s.restartDelay) this.reset();
    } else this.lonelySince = null;
  }

  sense(cell) {
    cell.friend = cell.prey = cell.enemy = null;
    this._senseCell = cell; this._friendDistance = this._preyDistance = this._enemyDistance = Infinity;
    this._senseCanReproduce = this.canSeekPartner(cell);
    this._senseReproductionRoom = this.hasReproductionRoom();
    this._senseCanKill = this.canKill(cell);
    this._senseFactionMode = !!this.settings.factionMode && !this.finalShowdown;
    this._senseFactionId = cell.factionId;
    this._senseLevel = cell.level;
    // Finalists must still find each other after a fight carries them beyond
    // ordinary vision; otherwise distant survivors can wander indefinitely.
    const range = this.finalShowdown ? Math.hypot(this.width, this.height) : cell.vision;
    this._senseVisionSquared = range * range;
    this.visionGrid.visit(cell.x, cell.y, range, this.selectVisibleTarget, this);
    this.diagnostics.perceptionUpdates++;
  }

  selectVisibleTarget(other) {
    const cell = this._senseCell;
    if (other === cell || !other.alive) return;
    const d = distanceSquared(cell, other);
    if (d > this._senseVisionSquared) return;
    const level = this._senseLevel, sameLevel = other.level === level;
    const allies = this._senseFactionMode && other.factionId === this._senseFactionId && !(sameLevel && level === 10);
    const equalRivals = sameLevel && (this._senseFactionMode ? !allies : level === 10);
    const threat = this.finalShowdown ? !this._senseCanKill && this.canKill(other)
      : !allies && (other.level > level || (equalRivals && !this._senseCanKill && this.canKill(other)));
    if (threat) {
      if (d < this._enemyDistance) { cell.enemy = other; this._enemyDistance = d; }
      return;
    }
    const prey = !allies && this._senseCanKill && (this.finalShowdown || other.level < level || equalRivals);
    if (this.isAvoidedTarget(cell, other)) return;
    if (prey) {
      if (d < this._preyDistance) { cell.prey = other; this._preyDistance = d; }
      return;
    }
    if (d < this._friendDistance && this._senseCanReproduce &&
        (this._senseFactionMode ? allies : sameLevel) &&
        (this._senseReproductionRoom || sameLevel) && this.canChooseEncounter(other)) {
      cell.friend = other; this._friendDistance = d;
    }
  }

  findImmediateThreat(other) {
    const cell = this._dangerCell;
    if (!other.alive || other === cell || !this.isThreat(cell, other)) return;
    const d = distanceSquared(cell, other);
    if (d <= cell.vision * cell.vision && d < this._dangerDistance) { this._dangerDistance = d; this._dangerEnemy = other; }
  }

  observe(cell, visible = null, corpseIndex = this.corpseGrid) {
    this.ensureHistories(cell);
    this.pruneMemory(cell.memory);
    this._observeCell = cell;
    if (visible) { for (const other of visible) this.rememberVisible(other); }
    else this.visionGrid.visit(cell.x, cell.y, cell.vision, this.rememberVisible, this);
    if (this.corpses.length && corpseIndex.count) corpseIndex.visit(cell.x, cell.y, cell.vision, this.rememberCorpse, this);
    cell.nextMemoryGuide = this.time;
    this.diagnostics.observations++;
  }

  reserveObservation(cell, source, corpse = false) {
    const history = cell.memory;
    if (!history.capacity) return null;
    // Dedup is independent of trail capacity: a group seeing more entities than
    // fit in its ring must not evict/rewrite the entire ring for every observer.
    const window = Math.min(this.settings.memorySampleInterval, this.settings.memoryDuration);
    const epoch = Math.floor((this.time + 1e-9) / window);
    if (history.observationEpoch !== epoch || history.observationWindow !== window) {
      history.observed.clear(); history.observationEpoch = epoch; history.observationWindow = window;
    }
    const signature = source.level + ((source.factionId ?? -1) + 1) * 16 + (corpse ? 256 : 0);
    if (history.observed.get(source.id) === signature) {
      this.diagnostics.sharedObservationsDeduplicated = (this.diagnostics.sharedObservationsDeduplicated || 0) + 1;
      return null;
    }
    const mark = history.reserve();
    if (!mark) return null;
    history.observed.set(source.id, signature);
    history._hasSharedObservations = mark._sharedObservation = true;
    this.diagnostics.sharedObservationsWritten = (this.diagnostics.sharedObservationsWritten || 0) + 1;
    return mark;
  }

  rememberVisible(other) {
    const cell = this._observeCell;
    if (other === cell || !other.alive || distanceSquared(cell, other) > cell.vision * cell.vision) return;
    const mark = this.reserveObservation(cell, other); if (!mark) return;
    mark.x = other.x; mark.y = other.y; mark.level = other.level; mark.sourceId = other.id;
    mark.kind = this.memoryKind(cell, other.level, other.factionId); mark._strength = 1; mark.seenAt = this.time;
    if (this.settings.factionMode) mark.factionId = other.factionId; else delete mark.factionId;
  }

  rememberCorpse(corpse) {
    const cell = this._observeCell;
    if (distanceSquared(cell, corpse) > cell.vision * cell.vision) return;
    const mark = this.reserveObservation(cell, corpse, true); if (!mark) return;
    mark.x = corpse.x; mark.y = corpse.y; mark.level = corpse.level; mark.sourceId = corpse.id;
    mark.kind = 'corpse'; mark._strength = 1; mark.seenAt = this.time;
    if (this.settings.factionMode) mark.factionId = corpse.factionId; else delete mark.factionId;
  }

  selectMemoryGuide(cell) {
    let best = null, score = 0, seenAt = NaN, decay = 0;
    const history = cell.memory;
    const ring = history instanceof HistoryBuffer;
    if (ring) history.prune?.(history);
    const canReproduce = this.canSeekPartner(cell), canKill = this.canKill(cell), reproductionRoom = this.hasReproductionRoom();
    const avoidedTargetId = this.time < cell._avoidTargetUntil ? cell._avoidedTargetId : null;
    cell.memoryGuideHistory = history;
    cell._memoryGuideCanReproduce = canReproduce; cell._memoryGuideCanKill = canKill;
    cell._memoryGuideHasReproductionRoom = reproductionRoom;
    const factionMode = !!this.settings.factionMode;
    const empty = cell._emptyMemoryGuide;
    if (ring && history._versionedKinds && empty && empty.history === history && empty.version === history.version && empty.kindVersion === history._eligibilityVersion &&
        empty.level === cell.level && empty.factionId === cell.factionId && empty.factionMode === factionMode &&
        empty.canReproduce === canReproduce && empty.canKill === canKill && empty.reproductionRoom === reproductionRoom && empty.avoidedTargetId === avoidedTargetId) {
      cell.memoryGuide = null; cell.nextMemoryGuide = this.time + 0.1; cell.memoryGuideVersion = history.version;
      this.diagnostics.memoryGuideCacheHits = (this.diagnostics.memoryGuideCacheHits || 0) + 1;
      return;
    }
    let eligible = false, visited = 0;
    const rate = -3.5 / this.settings.memoryDuration;
    if (ring || Array.isArray(history)) {
      const count = ring ? history.size : history.length;
      const reverse = ring && history.newestFirst;
      let slot = ring ? (reverse ? (history.start + count - 1) % history.capacity : history.start) : 0;
      for (let i = 0; i < count; i++) {
        const mark = ring ? history.slots[slot] : history[i];
        if (ring) { slot += reverse ? -1 : 1; if (slot === history.capacity) slot = 0; else if (slot < 0) slot = history.capacity - 1; }
        visited++;
        if (!mark || (mark._sharedObservation && mark.sourceId === cell.id)) continue;
        if (avoidedTargetId != null && mark.sourceId === avoidedTargetId) continue;
        const kind = this.getMemoryKind(cell, mark);
        if (kind === 'corpse' || kind === 'ally' || (kind === 'friend' && (!canReproduce || (!reproductionRoom && mark.level !== cell.level))) || (kind === 'prey' && !canKill)) continue;
        eligible = true;
        // Observation batches share their timestamp, so one exponential covers
        // adjacent records without changing chronological tie-breaking.
        if (mark.seenAt !== seenAt) {
          seenAt = mark.seenAt;
          decay = history._sharedMemory ? this.sharedMemoryDecay(history, seenAt, rate) : Math.exp(rate * Math.max(0, this.time - seenAt));
        }
        const nextScore = (mark._strength ?? 1) * decay / (30 + Math.sqrt(distanceSquared(cell, mark)));
        if (nextScore > score) { score = nextScore; best = mark; }
      }
    } else {
      // Retain compatibility with callers supplying an arbitrary iterable.
      for (const mark of history) {
        visited++;
        if (!mark || (mark._sharedObservation && mark.sourceId === cell.id)) continue;
        if (avoidedTargetId != null && mark.sourceId === avoidedTargetId) continue;
        const kind = this.getMemoryKind(cell, mark);
        if (kind === 'corpse' || kind === 'ally' || (kind === 'friend' && (!canReproduce || (!reproductionRoom && mark.level !== cell.level))) || (kind === 'prey' && !canKill)) continue;
        eligible = true;
        if (mark.seenAt !== seenAt) { seenAt = mark.seenAt; decay = Math.exp(rate * Math.max(0, this.time - seenAt)); }
        const nextScore = (mark._strength ?? 1) * decay / (30 + Math.sqrt(distanceSquared(cell, mark)));
        if (nextScore > score) { score = nextScore; best = mark; }
      }
    }
    this.diagnostics.memoryGuideScans = (this.diagnostics.memoryGuideScans || 0) + 1;
    this.diagnostics.memoryGuideMarks = (this.diagnostics.memoryGuideMarks || 0) + visited;
    if (ring && history._versionedKinds && !eligible) {
      const cached = empty || (cell._emptyMemoryGuide = {});
      cached.history = history; cached.version = history.version;
      cached.kindVersion = history._eligibilityVersion;
      cached.level = cell.level; cached.factionId = cell.factionId; cached.factionMode = factionMode;
      cached.canReproduce = canReproduce; cached.canKill = canKill;
      cached.reproductionRoom = reproductionRoom;
      cached.avoidedTargetId = avoidedTargetId;
    } else if (empty) empty.history = null;
    if (best?._sharedObservation) {
      // Shared rings can wrap between two decisions. Retain one reusable target
      // snapshot so another member's observation cannot mutate this decision.
      let target = cell._memoryGuideSnapshot;
      if (!target) {
        target = cell._memoryGuideSnapshot = { _simulation: this };
        Object.defineProperty(target, 'strength', this._memoryRecordDescriptors.strength);
      }
      target.x = best.x; target.y = best.y; target.level = best.level; target.factionId = best.factionId;
      target.sourceId = best.sourceId; target.seenAt = best.seenAt; target._strength = best._strength ?? 1;
      target.kind = this.getMemoryKind(cell, best); target._sharedObservation = true;
      cell.memoryGuide = target;
    } else cell.memoryGuide = best;
    cell.nextMemoryGuide = this.time + 0.1; cell.memoryGuideVersion = history.version;
  }

  isVisibleTarget(cell, other) {
    return other && other.alive && this.byId.get(other.id) === other && (this.finalShowdown || distanceSquared(cell, other) <= cell.vision * cell.vision);
  }

  isAvoidedTarget(cell, target) {
    return this.time < cell._avoidTargetUntil && cell._avoidedTargetId != null &&
      (target?.sourceId ?? target?.id) === cell._avoidedTargetId;
  }

  /** Feed committed movement back into steering, including non-targeted jams. */
  recordMotionProgress(cell, dt, distance) {
    if (!(dt > 0)) return;
    const requested = cell.currentSpeed * dt;
    cell.actualSpeed = distance / dt;
    if (!(requested > 1e-9)) { cell._stalledFor = 0; return; }
    cell._stalledFor = distance < requested * 0.08
      ? (cell._stalledFor || 0) + dt : Math.max(0, (cell._stalledFor || 0) - dt * 3);
  }

  /** A bounded, deterministic escape intent; hard geometry still owns motion. */
  beginMotionEscape(cell, threat = null) {
    this.buildCollisionGrid(true);
    const probe = Math.max(8, Math.min(120, cell.radius * 3 + cell.speed));
    this._escapeCell = cell; this._escapeProbe = probe;
    this._escapeAwayX = this._escapeAwayY = 0;
    const range = cell.radius + this.maxRadius + probe;
    this.collisionGrid.visit(cell.x, cell.y, range, this.collectEscapePressure, this);
    this._escapeAwayX += 2 * (clamp(1 - (cell.x - cell.radius) / probe, 0, 1) - clamp(1 - (this.width - cell.x - cell.radius) / probe, 0, 1));
    this._escapeAwayY += 2 * (clamp(1 - (cell.y - cell.radius) / probe, 0, 1) - clamp(1 - (this.height - cell.y - cell.radius) / probe, 0, 1));
    if (!this.environment.empty) {
      const shore = this.environment.sample(cell.x, cell.y);
      const pressure = 2 * clamp(1 - (shore.distance - cell.radius) / probe, 0, 1);
      this._escapeAwayX += shore.nx * pressure; this._escapeAwayY += shore.ny * pressure;
    }
    const attempt = (cell._escapeCount || 0) + 1;
    const away = Math.hypot(this._escapeAwayX, this._escapeAwayY) > 1e-6
      ? Math.atan2(this._escapeAwayY, this._escapeAwayX)
      : cell.angle + (cell.id % 2 ? 1 : -1) * Math.PI * (0.7 + 0.15 * (attempt % 3));
    const threatDX = threat ? threat.x - cell.x : 0, threatDY = threat ? threat.y - cell.y : 0;
    let bestAngle = away, bestScore = -Infinity;
    // Only stalled cells probe these rays, once per escape, not per tick.
    for (let index = 0; index < 16; index++) {
      const angle = away + index * TAU / 16, ux = Math.cos(angle), uy = Math.sin(angle);
      // A fleeing cell may slide along a wall, but must not escape toward its
      // attacker just because that side has more empty space.
      if (ux * threatDX + uy * threatDY > 1e-8) continue;
      const capacity = this.solverMotionCapacity(cell, ux, uy, probe);
      this._escapeFraction = Number.isFinite(capacity) ? capacity / probe : 0;
      this._escapeDX = ux * probe; this._escapeDY = uy * probe;
      this.collisionGrid.visit(cell.x, cell.y, range, this.limitEscapeProbe, this);
      const score = this._escapeFraction * 4 + Math.cos(angle - away) * 0.75 + Math.cos(angle - cell.angle) * 0.05;
      if (score > bestScore) { bestScore = score; bestAngle = angle; }
    }
    const duration = Math.max(3, Math.min(12, Math.PI / Math.max(0.05, cell.turnRate) + 1));
    cell._avoidedTargetId = cell.targetId ?? cell.memoryGuide?.sourceId ?? cell._avoidedTargetId;
    cell._escapeUntil = this.time + duration;
    cell._avoidTargetUntil = cell._escapeUntil + 3;
    cell._escapeAngle = bestAngle; cell._escapeCount = attempt; cell._stalledFor = 0;
    cell.friend = cell.prey = null;
    cell.memoryGuide = null; cell.memoryGuideVersion = -1; cell._emptyMemoryGuide = null;
    cell.nextPerception = cell.nextMemoryGuide = this.time;
    this.diagnostics.motionEscapes = (this.diagnostics.motionEscapes || 0) + 1;
    this._escapeCell = null;
  }

  collectEscapePressure(other) {
    const cell = this._escapeCell;
    if (other === cell || !other.alive) return;
    const dx = cell.x - other.x, dy = cell.y - other.y, distance = Math.hypot(dx, dy);
    if (distance < 1e-9) return;
    const pressure = clamp(1 - (distance - cell.radius - other.radius) / this._escapeProbe, 0, 1);
    this._escapeAwayX += dx / distance * pressure * pressure;
    this._escapeAwayY += dy / distance * pressure * pressure;
  }

  limitEscapeProbe(other) {
    const cell = this._escapeCell;
    if (other === cell || !other.alive) return;
    this._escapeFraction = Math.min(this._escapeFraction,
      this.motionImpact(other.x - cell.x, other.y - cell.y, -this._escapeDX, -this._escapeDY, cell.radius + other.radius));
  }

  /** Scene-time bursts share one cooldown, irrespective of the triggering behavior. */
  accelerationFactor(cell, trigger) {
    if (cell.accelerationCount > 0 && this.time < cell.accelerationEnd) {
      const progress = clamp((this.time - cell.accelerationStart) / (cell.accelerationEnd - cell.accelerationStart), 0, 1);
      const envelope = Math.sin(Math.PI * progress);
      cell.speedMultiplier = 1 + (cell.accelerationPeak - 1) * envelope * envelope;
      return cell.speedMultiplier;
    }
    cell.speedMultiplier = 1;
    const s = this.settings;
    if (!s.accelerationEnabled || s.accelerationMultiplier <= 1) return 1;
    const readyAt = cell.accelerationCount ? cell.accelerationEnd + s.accelerationCooldown : cell.bornAt;
    if (this.time + 1e-9 < readyAt) return 1;
    const spontaneous = (cell.state === 'wandering' || cell.state === 'remembering') && this.time >= readyAt + cell.randomAccelerationDelay;
    if (!trigger && !spontaneous) return 1;
    cell.accelerationStart = this.time;
    cell.accelerationEnd = this.time + s.accelerationDuration * (0.75 + this.random() * 0.5);
    cell.accelerationPeak = 1 + (s.accelerationMultiplier - 1) * (0.5 + this.random() * 0.5);
    cell.accelerationKind = trigger || 'wandering';
    cell.accelerationCount++;
    cell.randomAccelerationDelay = 2 + this.random() * 8;
    return 1;
  }

  move(cell, visible, dt, deferMotion = false) {
    const s = this.settings;
    if (cell._escapeUntil > 0 && this.time >= cell._escapeUntil) {
      cell._escapeUntil = 0; cell.nextPerception = cell.nextMemoryGuide = this.time;
    }
    let escaping = this.time < cell._escapeUntil;
    // Reuse the current movement target for an encounter's outward turn.
    // Once clear, ordinary steering resumes; no pair history or extra timer.
    let departure = cell.state === 'departing' ? this.byId.get(cell.targetId) : null;
    // A downgrade shrinks the loser, but the combat latch retains the original
    // body sizes. Keep turning away until that same latch can actually clear.
    const departurePair = departure && (cell.id < departure.id ? `${cell.id}:${departure.id}` : `${departure.id}:${cell.id}`);
    const departureDistance = departure ? Math.max(cell.radius + departure.radius + 3, this.contacts.get(departurePair)?.separationDistance ?? 0) : 0;
    if (departure && (departure === cell || !departure.alive ||
        (distanceSquared(cell, departure) > departureDistance ** 2 &&
         (cell.x - departure.x) * Math.cos(cell.angle) + (cell.y - departure.y) * Math.sin(cell.angle) > 0))) departure = null;
    let friend = null, prey = null, enemy = null;
    let friendDistance = Infinity, preyDistance = Infinity, enemyDistance = Infinity;
    if (visible) {
      // Public deterministic steering helper also accepts explicit targets.
      for (const other of visible) {
        const d = distanceSquared(cell, other);
        if (this.isThreat(cell, other) && d < enemyDistance) { enemy = other; enemyDistance = d; }
        else if (!this.isAvoidedTarget(cell, other) && this.isPrey(cell, other) && d < preyDistance) { prey = other; preyDistance = d; }
        else if (!this.isAvoidedTarget(cell, other) && this.canPartner(cell, other) && d < friendDistance) { friend = other; friendDistance = d; }
      }
    } else {
      if (this.isVisibleTarget(cell, cell.friend) && !this.isAvoidedTarget(cell, cell.friend) && this.canPartner(cell, cell.friend)) friend = cell.friend;
      if (this.isVisibleTarget(cell, cell.prey) && !this.isAvoidedTarget(cell, cell.prey) && this.isPrey(cell, cell.prey)) prey = cell.prey;
      if (this.isVisibleTarget(cell, cell.enemy) && this.isThreat(cell, cell.enemy)) enemy = cell.enemy;
      if (this.isVisibleTarget(cell, cell.immediateEnemy) && this.isThreat(cell, cell.immediateEnemy) && (!enemy || distanceSquared(cell, cell.immediateEnemy) < distanceSquared(cell, enemy))) enemy = cell.immediateEnemy;
      if (enemy) enemyDistance = distanceSquared(cell, enemy);
    }

    if (!escaping && cell._stalledFor >= 1.5) {
      this.beginMotionEscape(cell, enemy);
      escaping = true; friend = prey = null;
    }

    // A third encounter can replace the departure target in a crowd. Recover
    // it from the combat latch before pursuing that same opponent inward again.
    const encounterTarget = friend || prey;
    if (!departure && encounterTarget) {
      const pair = cell.id < encounterTarget.id ? `${cell.id}:${encounterTarget.id}` : `${encounterTarget.id}:${cell.id}`;
      const encounter = this.contacts.get(pair);
      if (encounter && distanceSquared(cell, encounterTarget) <= encounter.separationDistance ** 2) departure = encounterTarget;
    }

    // Apply the change of a bounded signal, rather than repeatedly adding its
    // value as a turning bias. Free increments telescope to a gentle heading
    // variation. Rebasing on the actual heading retains border/target turns.
    const response = Math.min(1, dt * cell.turnRate);
    let wanderTurn = 0;
    if (cell.wanderStrength > 0 && response > 0 && dt > 0) {
      const current = this.time * s.wanderFrequency, previous = (this.time - dt) * s.wanderFrequency;
      const increment = cell.wanderStrength * (
        Math.sin(current + cell.phase) - Math.sin(previous + cell.phase) +
        0.45 * (Math.sin(current * 0.37 + cell.phase2) - Math.sin(previous * 0.37 + cell.phase2)));
      wanderTurn = clamp(increment / response, -Math.PI, Math.PI);
    }
    cell.wanderAngle = cell.angle + wanderTurn;
    let desired = cell.wanderAngle;
    let arrivalDistance = 0;
    let accelerationTrigger = null;
    cell.state = 'wandering';
    cell.targetId = null;
    if (enemy && (this.finalShowdown || (cell.level === 10 && enemy.level === 10 && enemyDistance <= cell.vision ** 2) || enemyDistance < (cell.vision * 0.55 + cell.radius + enemy.radius) ** 2)) {
      desired = Math.atan2(cell.y - enemy.y, cell.x - enemy.x);
      if (escaping) {
        const dx = enemy.x - cell.x, dy = enemy.y - cell.y;
        if (Math.cos(cell._escapeAngle) * dx + Math.sin(cell._escapeAngle) * dy > Math.hypot(dx, dy) * 0.05) this.beginMotionEscape(cell, enemy);
        desired = cell._escapeAngle;
      }
      cell.state = 'fleeing';
      cell.targetId = enemy.id;
      accelerationTrigger = 'fleeing';
    } else if (escaping) {
      desired = cell._escapeAngle;
      cell.state = 'escaping';
    } else if (departure) {
      const dx = cell.x - departure.x, dy = cell.y - departure.y;
      if (dx || dy) desired = Math.atan2(dy, dx);
      else {
        const first = Math.min(cell.id, departure.id), second = Math.max(cell.id, departure.id);
        desired = (first * 2.399963 + second) % TAU + (cell.id === first ? Math.PI : 0);
      }
      cell.state = 'departing';
      cell.targetId = departure.id;
    } else if (friend) {
      desired = Math.atan2(friend.y - cell.y, friend.x - cell.x);
      cell.state = 'seeking';
      cell.targetId = friend.id;
      // Full-speed pursuit can lock two partners into an orbit outside contact.
      // Ease forward motion within their turning distance, so the unchanged
      // level-dependent heading response can catch the moving bearing. Using
      // centre distance (not the remaining gap) keeps motion positive at touch.
      arrivalDistance = Math.max(Math.hypot(friend.x - cell.x, friend.y - cell.y), cell.radius + friend.radius);
      if (arrivalDistance <= Math.max((cell.radius + friend.radius) * 4, cell.vision * 0.6)) accelerationTrigger = 'seeking';
    } else if (prey) {
      desired = Math.atan2(prey.y - cell.y, prey.x - cell.x);
      cell.state = 'chasing';
      cell.targetId = prey.id;
      accelerationTrigger = 'chasing';
      if (this.finalShowdown || cell.level === prey.level) arrivalDistance = Math.max(Math.hypot(prey.x - cell.x, prey.y - cell.y), cell.radius + prey.radius);
    } else if (s.memoryStrength > 0) {
      this.ensureHistories(cell);
      this.pruneMemory(cell.memory);
      const shared = cell.memory._sharedMemory && cell.memory._hasSharedObservations;
      if (this.time >= (cell.nextMemoryGuide ?? 0) || cell.memoryGuideHistory !== cell.memory ||
          (!shared && cell.memoryGuideVersion !== cell.memory.version) ||
          cell._memoryGuideCanReproduce !== this.canSeekPartner(cell) || cell._memoryGuideCanKill !== this.canKill(cell) ||
          cell._memoryGuideHasReproductionRoom !== this.hasReproductionRoom() ||
          this.isAvoidedTarget(cell, cell.memoryGuide) ||
          (cell.level === 10 && this.getMemoryKind(cell, cell.memoryGuide) === 'friend')) this.selectMemoryGuide(cell);
      const best = cell.memoryGuide;
      if (best) {
        let mx = best.x - cell.x, my = best.y - cell.y;
        if (this.getMemoryKind(cell, best) === 'enemy' && !((this.finalShowdown || (cell.level === best.level && (s.factionMode || cell.level === 10))) && this.canKill(cell))) { mx = -mx; my = -my; }
        const length = Math.hypot(mx, my);
        if (length > 1) {
          const influence = s.memoryStrength * this.getMemoryStrength(best);
          desired = Math.atan2(Math.sin(desired) * (1 - influence) + my / length * influence, Math.cos(desired) * (1 - influence) + mx / length * influence);
          cell.state = 'remembering';
        }
      }
    }

    const gain = this.accelerationFactor(cell, accelerationTrigger);
    // Do not exacerbate high-speed/tiny-body tunnelling. Keep burst movement
    // within one radius per substep whenever the existing base speed allows it.
    let travelSpeed = Math.min(cell.speed * gain, Math.max(cell.speed, cell.radius / dt));
    // Apply the burst before the arrival cap. Multiplying the capped speed
    // would restore the stable pursuit orbit that this braking rule prevents.
    if (arrivalDistance > 0) travelSpeed = Math.min(travelSpeed, arrivalDistance * cell.turnRate * 0.5);
    cell.currentSpeed = travelSpeed;

    let directionX = Math.cos(desired), directionY = Math.sin(desired);
    if (s.boundaryDistance > 0 && s.boundaryStrength > 0) {
      // Rectangle pressure is the common path; avoid four temporary sample
      // objects per cell per physics tick. Custom boundaries keep their API.
      for (const boundary of this.boundaries) {
        if (boundary === this.rectangle) {
          directionX += boundaryPressure(cell.x, cell.radius, s.boundaryDistance, s.boundaryStrength) - boundaryPressure(this.width - cell.x, cell.radius, s.boundaryDistance, s.boundaryStrength);
          directionY += boundaryPressure(cell.y, cell.radius, s.boundaryDistance, s.boundaryStrength) - boundaryPressure(this.height - cell.y, cell.radius, s.boundaryDistance, s.boundaryStrength);
          continue;
        }
        if (boundary === this.environment) {
          if (!boundary.obstacles.length) continue;
          const field = boundary.sample(cell.x, cell.y);
          const pressure = boundaryPressure(field.distance, cell.radius, s.boundaryDistance, s.boundaryStrength);
          directionX += field.nx * pressure;
          directionY += field.ny * pressure;
          continue;
        }
        const samples = boundary.sample(cell.x, cell.y);
        for (const field of Array.isArray(samples) ? samples : [samples]) {
          if (!field || !Number.isFinite(field.distance)) continue;
          const pressure = clamp(1 - (field.distance - cell.radius) / s.boundaryDistance, 0, 2);
          directionX += field.normal.x * pressure ** 2 * s.boundaryStrength;
          directionY += field.normal.y * pressure ** 2 * s.boundaryStrength;
        }
      }
    }
    desired = Math.atan2(directionY, directionX);
    const turn = angleDifference(cell.angle, desired);
    cell.angle += turn * response;
    if (deferMotion) {
      cell._preferredDX = Math.cos(cell.angle) * travelSpeed * dt;
      cell._preferredDY = Math.sin(cell.angle) * travelSpeed * dt;
      return;
    }
    const previousX = cell.x, previousY = cell.y;
    cell.x += Math.cos(cell.angle) * travelSpeed * dt;
    cell.y += Math.sin(cell.angle) * travelSpeed * dt;
    this.constrain(cell, previousX, previousY);

    this.recordTail(cell, previousX, previousY);
    this.recordMotionProgress(cell, dt, Math.hypot(cell.x - previousX, cell.y - previousY));
  }

  departAfterEncounter(cell, other) {
    if (!cell?.alive || !other?.alive) return;
    cell.state = other.state = 'departing';
    cell.targetId = other.id; other.targetId = cell.id;
    cell.friend = other.friend = null;
  }

  resolveContacts(index = null, pending = null) {
    this.updateFinalShowdown();
    if (!index) index = this.buildCollisionGrid();
    this._contactPairsReady = false;
    this._collectContactPairs = !pending && index === this.collisionGrid && index.geometryMatches(this.cells);
    this._contactPairGridSerial = index.buildSerial;
    if (this._collectContactPairs) {
      this._solverPairsA ??= []; this._solverPairsB ??= [];
      this._solverPairsA.length = this._solverPairsB.length = 0;
    }
    for (const [key, pair] of this.contacts) {
      // Legacy mating latches have no separationDistance. Only combat keeps
      // contact latches; reproduction is governed by each parent's cooldown.
      if (pair.separationDistance === undefined || !pair.a.alive || !pair.b.alive || this.byId.get(pair.a.id) !== pair.a || this.byId.get(pair.b.id) !== pair.b || distanceSquared(pair.a, pair.b) > pair.separationDistance ** 2) this.contacts.delete(key);
    }
    this._newborns.length = 0;
    this._contactBatchActive = true;
    this._contactPending = !!pending;
    const cells = pending || this.cells, count = cells.length;
    for (let i = 0; i < count; i++) {
      const cell = cells[i];
      if (!cell.alive || this.byId.get(cell.id) !== cell) continue;
      this._contactCell = cell;
      index.visit(cell.x, cell.y, cell.radius + this.maxRadius + 3, this.processContact, this);
    }
    this._contactBatchActive = false;
    const collected = this._collectContactPairs;
    this._collectContactPairs = false;
    if (pending) pending.splice(0, count);
    let write = 0;
    for (let i = 0; i < this.cells.length; i++) if (this.cells[i].alive) this.cells[write++] = this.cells[i];
    const changed = write !== this.cells.length;
    this.cells.length = write;
    const resized = this.flushCombatGeometry();
    for (const options of this._newborns) {
      const newborn = this.addCell(options);
      if (!newborn) { this.departAfterEncounter(options.parentA, options.parentB); continue; }
      this.stats.births++;
      const echo = this.birthEchoes.reserve();
      echo.id = newborn.id; echo.x = options.echoX; echo.y = options.echoY;
      echo.radius = options.echoRadius; echo.level = options.echoLevel;
      echo.childLevel = newborn.level; echo.bornAt = this.time;
      if (this.settings.factionMode) echo.factionId = newborn.factionId; else delete echo.factionId;
    }
    if ((changed && !resized) || this._newborns.length) this.buildCollisionGrid();
    // A death or promotion can remove the last lower-level cell in this batch.
    // Enter before the faction renewal check can end the round prematurely.
    this.updateFinalShowdown();
    this._contactPairsReady = collected && index === this.collisionGrid && this._contactPairGridSerial === index.buildSerial && index.geometryMatches(this.cells);
  }

  processContact(other) {
        const cell = this._contactCell;
        if (!cell.alive) return false;
        if (other === cell || (!this._contactPending && other.id <= cell.id) || !other.alive) return;
        this.diagnostics.collisionCandidates++;
        const sum = cell.radius + other.radius, distance = distanceSquared(cell, other);
        if (distance > (sum + 3) ** 2) return;
        if (this._collectContactPairs && distance <= (sum + 3) ** 2) {
          this._solverPairsA.push(cell); this._solverPairsB.push(other);
        }
        const allies = !this.finalShowdown && this.sameFaction(cell, other);
        if (allies && cell.level !== other.level && (cell.level === 10 || other.level === 10)) return;
        let rivals = cell.level === other.level && (this.finalShowdown || (this.settings.factionMode && !allies) || cell.level === 10);
        let mating = !rivals && (allies || cell.level === other.level);
        // A surviving battle can become a potential mating pair after a
        // downgrade. Its original combat latch still requires real separation.
        const pair = cell.id < other.id ? `${cell.id}:${other.id}` : `${other.id}:${cell.id}`;
        if (this.contacts.has(pair)) return;
        if (distance > (sum + CONTACT_EPSILON) ** 2) return;
        if (rivals) {
          // Two protected newborn rivals leave no latch, so maturity expiry
          // can reconsider their still-continuous contact immediately.
          if (!this.canKill(cell) && !this.canKill(other)) return;
        } else if (mating) {
          const fightChance = cell.level === other.level ? sameLevelFightChance(cell.level) : 0;
          if (fightChance > 0) {
            // Birth capacity must not suppress high-level combat. Both choices
            // share recovery so a blocked birth cannot reroll every tick.
            if (!this.canChooseEncounter(cell) || !this.canChooseEncounter(other)) return;
            cell.cooldown = other.cooldown = this.settings.reproductionCooldown;
            rivals = this.random() < fightChance;
            mating = !rivals;
          } else if (!this.canReproduce(cell) || !this.canReproduce(other)) return;
        } else if (!this.canKill(cell.level > other.level ? cell : other)) return;
        const contact = mating ? null : { a: cell, b: other, separationDistance: sum + 3 };
        if (contact) this.contacts.set(pair, contact);
        if (rivals) {
          this.stats.fights++;
          // A visual timestamp lets sprite sheets show the instantaneous
          // encounter after contact resolution, without changing its rules.
          if (this.canKill(cell)) cell.attackedAt = this.time;
          if (this.canKill(other)) other.attackedAt = this.time;
          // Canonical IDs make this fair choice independent of grid traversal,
          // pending-contact order and the unequal-level combat failure setting.
          const first = cell.id < other.id ? cell : other, second = first === cell ? other : cell;
          const winner = this.random() < 0.5 ? first : second, loser = winner === cell ? other : cell;
          if (!this.canKill(winner)) this.stats.failedAttacks++;
          else this.awardCombatWin(winner, loser);
        } else if (mating) {
          // This belongs to both parents, not the pair: every other partner
          // is blocked immediately, including later contacts in this pass.
          cell.cooldown = other.cooldown = this.settings.reproductionCooldown;
          const hasRoom = this.hasReproductionRoom();
          const mixed = cell.level !== other.level;
          let level = cell.level;
          if (hasRoom && mixed) {
            // Pick the prospective mixed offspring first: its own level sets
            // this attempt's odds. Half levels use a fair rounding coin.
            const midpoint = (cell.level + other.level) / 2;
            level = Math.floor(midpoint);
            if (midpoint !== level && this.random() >= 0.5) level++;
          }
          if (hasRoom && this.random() < birthChanceForLevel(level, this.settings.birthChance)) {
            // Equal parents retain their existing odds, followed by the
            // separate newborn upgrade roll (including promotion to ten).
            if (!mixed) level = Math.min(10, cell.level + (this.random() < this.settings.upgradeChance ? 1 : 0));
            const direction = cell.angle + (this.random() < 0.5 ? 1 : -1) * Math.PI / 2;
            const offset = sum * 0.6;
            cell.state = other.state = 'wandering';
            cell.targetId = other.targetId = null;
            this._newborns.push({ level, x: (cell.x + other.x) / 2 + Math.cos(direction) * offset,
              y: (cell.y + other.y) / 2 + Math.sin(direction) * offset,
              angle: direction, cooldown: this.settings.reproductionCooldown,
              generation: Math.max(cell.generation, other.generation) + 1,
              factionId: cell.factionId,
              parentA: cell, parentB: other,
              echoX: (cell.x + other.x) / 2, echoY: (cell.y + other.y) / 2,
              echoRadius: sum / 2, echoLevel: cell.level === other.level ? cell.level : level });
          } else this.departAfterEncounter(cell, other);
        } else {
          const superior = cell.level > other.level ? cell : other;
          const inferior = superior === cell ? other : cell;
          if (!this.canKill(superior)) return;
          this.stats.fights++;
          superior.attackedAt = this.time;
          // Snapshot the lower cell before the outcome. XP earned by this win
          // can affect a later fight, never the roll that awarded it.
          const inferiorExperience = normalizeExperience(inferior.experience);
          const failed = this.random() < combatFailureChance(superior.level, inferior.level, this.settings.combatFailChance, inferiorExperience);
          if (failed) this.stats.failedAttacks++;
          const winner = failed ? inferior : superior;
          const loser = failed ? superior : inferior;
          if (this.canKill(winner)) {
            winner.attackedAt = this.time;
            this.awardCombatWin(winner, loser);
          }
        }
        if (contact) {
          contact.separationDistance = Math.max(contact.separationDistance, cell.radius + other.radius + 3);
          // Combat stays latched until real separation. If both survive, stop
          // pressing the same opponent into a shore while that latch is active.
          // Reuse gradual departure; immediate threats still take priority.
          this.departAfterEncounter(cell, other);
        }
  }

  awardCombatWin(winner, loser) {
    winner.eaten++;
    this.ensureHistories(winner).tail.resize(this.tailCapacity(winner));
    winner.tail.distanceLimit = Math.max(0, winner.tail.capacity - 1) * tailSampleSpacing(winner.radius);
    this.stats.meals++;
    if (loser.level > 1 && this.random() < this.settings.downgradeChance) {
      loser.level--;
      loser.cooldown = this.settings.reproductionCooldown;
      this.updateLevelTraits(loser);
      if (!this._combatResizes.has(loser)) this.updateRadius(loser);
      if (this.settings.factionMode) {
        loser.friend = loser.prey = loser.enemy = loser.immediateEnemy = null;
        loser.targetId = null;
        loser.memoryGuide = null; loser.memoryGuideVersion = -1;
        loser.nextPerception = loser.nextSense = loser.nextMemoryGuide = this.time;
        for (const mark of loser.memory) if (!mark._sharedObservation && mark.kind !== 'corpse') mark.kind = this.memoryKind(loser, mark.level, mark.factionId);
      }
      this.stats.downgrades++;
    } else {
      this.kill(loser);
      winner.kills = (winner.kills ?? 0) + 1;
      if (this.settings.radiusVariation > 0) this._combatResizes.add(winner);
    }
    this.awardExperience(winner);
    if (!this._contactBatchActive) this.flushCombatGeometry();
  }

  awardExperience(cell) {
    cell.experience = Math.min(50, normalizeExperience(cell.experience) + 1);
    if (cell.experience < 50 || cell.level >= 10) return;
    cell.experience = 0;
    cell.level++;
    this.updateLevelTraits(cell);
    this.stats.promotions++;
    cell.friend = cell.prey = cell.enemy = cell.immediateEnemy = null;
    cell.targetId = null;
    cell.nextPerception = cell.nextSense = cell.nextMemoryGuide = this.time;
    cell.memoryGuide = null; cell.memoryGuideVersion = -1;
    for (const mark of cell.memory) if (!mark._sharedObservation && mark.kind !== 'corpse') mark.kind = this.memoryKind(cell, mark.level, mark.factionId);
    this.pendingContacts.push(cell);
    this._combatResizes.add(cell);
    if (!this._contactBatchActive) this.flushCombatGeometry();
  }

  flushCombatGeometry() {
    if (!this._combatResizes.size) return false;
    let resized = false, needsFit = false;
    // Do not grow bodies or rebuild the collision grid during contact traversal.
    for (const cell of this._combatResizes) {
      if (!cell.alive || this.byId.get(cell.id) !== cell) continue;
      const previousRadius = cell.radius;
      this.updateRadius(cell);
      if (cell.radius === previousRadius) continue;
      resized = true;
      this.constrain(cell);
      if (!this.isPositionWalkable(cell)) needsFit = true;
    }
    if (resized) for (const pair of this.contacts.values()) {
      if (pair.separationDistance !== undefined && pair.a.alive && pair.b.alive &&
          (this._combatResizes.has(pair.a) || this._combatResizes.has(pair.b))) {
        pair.separationDistance = Math.max(pair.separationDistance, pair.a.radius + pair.b.radius + 3);
      }
    }
    this._combatResizes.clear();
    for (const cell of this.cells) cell.nextPerception = this.time;
    if (!resized) return false;
    if (needsFit) this.packCells();
    else this.separateCells();
    this.syncTailHeads();
    this.buildCollisionGrid();
    return true;
  }

  kill(cell) {
    if (!cell.alive) return;
    cell.alive = false;
    this.byId.delete(cell.id);
    this.stats.deaths++;
    // Visual records are independent of logical corpses and never spawn cells
    // or consume simulation randomness. Reuse a bounded ring even when hidden.
    const event = this.deathEvents.reserve();
    event.id = cell.id; event.x = cell.x; event.y = cell.y;
    event.radius = cell.radius; event.angle = cell.angle; event.level = cell.level;
    event.diedAt = this.time;
    if (this.settings.factionMode) event.factionId = cell.factionId; else delete event.factionId;
    if (this.settings.corpseDuration > 0) {
      this.corpses.push({ id: cell.id, name: cell.name, level: cell.level, experience: cell.experience, radius: cell.radius,
        sizeRoll: cell.sizeRoll, kills: cell.kills,
        x: cell.x, y: cell.y, angle: cell.angle,
        tail: Object.assign(cell.tail.map(point => ({ ...point })), { distanceLimit: cell.tail.distanceLimit }),
        ...(this.settings.factionMode ? { factionId: cell.factionId } : {}),
        diedAt: this.time, state: 'dead' });
    }
  }
}
