// Static, art-independent interior shading. All geometry and pixel work runs
// on cache invalidation; the renderer can bake this small image into its
// existing background and keep the ordinary frame's draw count unchanged.
export const INTERIOR_SHADE_MAX_SIDE = 512;

const clampOpacity = value => Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
const dimension = value => Math.max(1, Number.isFinite(value) ? value : 1);

/** Scan-convert the union of polygon obstacles without querying physics. */
function obstacleMask(width, height, columns, rows, obstacles) {
  const mask = new Uint8Array(columns * rows);
  const stepX = width / columns, stepY = height / rows;
  const intersections = [];
  for (const obstacle of obstacles || []) {
    const points = obstacle?.points;
    if (!points || points.length < 3) continue;
    let minimumY = Infinity, maximumY = -Infinity, valid = true;
    for (const point of points) {
      if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) { valid = false; break; }
      minimumY = Math.min(minimumY, point.y); maximumY = Math.max(maximumY, point.y);
    }
    if (!valid) continue;
    const first = Math.max(0, Math.ceil(minimumY / stepY - 0.5));
    const last = Math.min(rows - 1, Math.ceil(maximumY / stepY - 0.5) - 1);
    for (let row = first; row <= last; row++) {
      const y = (row + 0.5) * stepY;
      intersections.length = 0;
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const a = points[j], b = points[i];
        if ((a.y > y) === (b.y > y)) continue;
        intersections.push(a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y));
      }
      intersections.sort((a, b) => a - b);
      for (let i = 0; i + 1 < intersections.length; i += 2) {
        const left = Math.max(0, Math.ceil(intersections[i] / stepX - 0.5));
        const right = Math.min(columns, Math.ceil(intersections[i + 1] / stepX - 0.5));
        if (right > left) mask.fill(1, row * columns + left, row * columns + right);
      }
    }
  }
  return mask;
}

/** A bounded 8-neighbor distance transform, seeded at shore and screen edges. */
function interiorDistances(mask, columns, rows, stepX, stepY) {
  const distances = new Float32Array(mask.length);
  const far = columns * stepX + rows * stepY;
  const diagonal = Math.hypot(stepX, stepY);
  for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
    const p = y * columns + x, value = mask[p];
    distances[p] = x === 0 || y === 0 || x === columns - 1 || y === rows - 1 ||
      mask[p - 1] !== value || mask[p + 1] !== value ||
      mask[p - columns] !== value || mask[p + columns] !== value ? 0 : far;
  }
  for (let y = 1; y < rows; y++) for (let x = 0; x < columns; x++) {
    const p = y * columns + x;
    let value = Math.min(distances[p], distances[p - columns] + stepY);
    if (x > 0) value = Math.min(value, distances[p - 1] + stepX, distances[p - columns - 1] + diagonal);
    if (x + 1 < columns) value = Math.min(value, distances[p - columns + 1] + diagonal);
    distances[p] = value;
  }
  for (let y = rows - 2; y >= 0; y--) for (let x = columns - 1; x >= 0; x--) {
    const p = y * columns + x;
    let value = Math.min(distances[p], distances[p + columns] + stepY);
    if (x + 1 < columns) value = Math.min(value, distances[p + 1] + stepX, distances[p + columns + 1] + diagonal);
    if (x > 0) value = Math.min(value, distances[p + columns - 1] + diagonal);
    distances[p] = value;
  }
  return distances;
}

/** Build normalized depth: clear at shores, strongest in each region's center.
 * Connected-region normalization gives small islands the same maximum as
 * large ones. The eased profile does not create a dark outline at any coast.
 * The field is at most 512 squared, independent of viewport DPR. */
function buildInteriorShadeField(width, height, obstacles = [], maximumSide = INTERIOR_SHADE_MAX_SIDE) {
  width = dimension(width); height = dimension(height);
  maximumSide = Math.max(1, Math.min(INTERIOR_SHADE_MAX_SIDE, Math.floor(maximumSide) || INTERIOR_SHADE_MAX_SIDE));
  const scale = Math.min(1, maximumSide / Math.max(width, height));
  const columns = Math.max(1, Math.ceil(width * scale)), rows = Math.max(1, Math.ceil(height * scale));
  const mask = obstacleMask(width, height, columns, rows, obstacles);
  const distances = interiorDistances(mask, columns, rows, width / columns, height / rows);
  const visited = new Uint8Array(mask.length), queue = new Uint32Array(mask.length);
  const weights = new Uint16Array(mask.length);
  let components = 0, terrainPixels = 0, walkableInterior = false, terrainInterior = false;
  for (let first = 0; first < mask.length; first++) {
    if (visited[first]) continue;
    const region = mask[first];
    let head = 0, tail = 1, maximum = 0;
    queue[0] = first; visited[first] = 1;
    while (head < tail) {
      const p = queue[head++], x = p % columns;
      maximum = Math.max(maximum, distances[p]);
      if (x > 0 && !visited[p - 1] && mask[p - 1] === region) { visited[p - 1] = 1; queue[tail++] = p - 1; }
      if (x + 1 < columns && !visited[p + 1] && mask[p + 1] === region) { visited[p + 1] = 1; queue[tail++] = p + 1; }
      if (p >= columns && !visited[p - columns] && mask[p - columns] === region) { visited[p - columns] = 1; queue[tail++] = p - columns; }
      if (p + columns < mask.length && !visited[p + columns] && mask[p + columns] === region) { visited[p + columns] = 1; queue[tail++] = p + columns; }
    }
    components++;
    if (region) terrainPixels += tail;
    if (!(maximum > 0)) continue;
    if (region) terrainInterior = true; else walkableInterior = true;
    for (let i = 0; i < tail; i++) {
      const p = queue[i], t = distances[p] / maximum;
      weights[p] = Math.round(65535 * t * t * (3 - 2 * t));
    }
  }
  return { width: columns, height: rows, weights, regions: mask, components, terrainPixels, walkableInterior, terrainInterior };
}

function applyStrengths(field, data, walkableOpacity, terrainOpacity) {
  const walkable = clampOpacity(walkableOpacity) * 255 / 65535;
  const terrain = clampOpacity(terrainOpacity) * 255 / 65535;
  for (let p = 0; p < field.weights.length; p++)
    data[p * 4 + 3] = Math.round(field.weights[p] * (field.regions[p] ? terrain : walkable));
}

export function buildInteriorShadeRaster(width, height, obstacles = [], walkableOpacity = 0.2, terrainOpacity = 0.3,
  maximumSide = INTERIOR_SHADE_MAX_SIDE) {
  const field = buildInteriorShadeField(width, height, obstacles, maximumSide);
  const data = new Uint8ClampedArray(field.weights.length * 4);
  applyStrengths(field, data, walkableOpacity, terrainOpacity);
  return { width: field.width, height: field.height, data, components: field.components, terrainPixels: field.terrainPixels };
}

/** One reusable shading image; geometry and appearance are the entire key. */
export class TerrainInteriorShading {
  constructor(createSurface) {
    this.createSurface = createSurface;
    this.surface = null;
    this.field = null;
    this.pixels = null;
    this.builds = 0;
    this.geometryBuilds = 0;
    this.environment = undefined;
    this.environmentVersion = undefined;
  }

  get canvas() { return this.surface?.canvas || null; }
  get bytes() {
    return (this.canvas ? this.canvas.width * this.canvas.height * 4 : 0) +
      (this.pixels?.data.byteLength || 0) + (this.field ? this.field.weights.byteLength + this.field.regions.byteLength : 0);
  }

  prepare(environment, width, height, walkableOpacity = 0.2, terrainOpacity = 0.3) {
    walkableOpacity = clampOpacity(walkableOpacity); terrainOpacity = clampOpacity(terrainOpacity);
    width = dimension(width); height = dimension(height);
    if (!(walkableOpacity > 0 || terrainOpacity > 0)) { this.invalidate(); return null; }
    const geometryCurrent = this.field && this.width === width && this.height === height &&
      this.environment === environment && this.environmentVersion === environment?.version;
    if (!geometryCurrent) {
      this.invalidate();
      this.environment = environment; this.environmentVersion = environment?.version;
      this.width = width; this.height = height;
      this.field = buildInteriorShadeField(width, height, environment?.obstacles);
      this.geometryBuilds++;
    } else if (this.walkableOpacity === walkableOpacity && this.terrainOpacity === terrainOpacity) return this.canvas;
    this.walkableOpacity = walkableOpacity; this.terrainOpacity = terrainOpacity;
    const field = this.field;
    if (!(field.walkableInterior && walkableOpacity > 0 || field.terrainInterior && terrainOpacity > 0)) {
      if (this.canvas) this.canvas.width = this.canvas.height = 0;
      this.surface = null; this.pixels = null;
      return null;
    }
    if (!this.surface) {
      this.surface = this.createSurface(field.width, field.height);
      this.pixels = this.surface.ctx.createImageData(field.width, field.height);
    }
    applyStrengths(field, this.pixels.data, walkableOpacity, terrainOpacity);
    this.surface.ctx.putImageData(this.pixels, 0, 0);
    this.builds++;
    return this.canvas;
  }

  invalidate() {
    if (this.canvas) this.canvas.width = this.canvas.height = 0;
    this.surface = null; this.field = null; this.pixels = null;
    this.width = this.height = this.walkableOpacity = this.terrainOpacity = undefined;
    this.environment = undefined; this.environmentVersion = undefined;
  }

  dispose() { this.invalidate(); }
}
