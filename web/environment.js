const EPSILON = 1e-6;
const TAU = Math.PI * 2;
let nextVersion = 1;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const finiteDimension = value => Math.max(1, Number.isFinite(value) ? value : 1);

function signedArea(points) {
  let area = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) area += points[j].x * points[i].y - points[i].x * points[j].y;
  return area * 0.5;
}
const polygonArea = points => Math.abs(signedArea(points));
const DESKTOP_FOOTPRINT = { area: 0.04, box: 0.07, width: 0.28, height: 0.30, span: 0.48 };
const MOBILE_FOOTPRINT = { area: 0.02, box: 0.05, width: 0.34, height: 0.22, span: 0.40 };

/** Static segment bounds; queries reuse the traversal and candidate buffers. */
function buildEdgeIndex(edges) {
  const count = edges.length / 8;
  if (count < 12) return null;
  for (let i = 0; i < edges.length; i++) if (!Number.isFinite(edges[i])) return null;
  const capacity = count * 2, ids = new Int32Array(count);
  const minX = new Float64Array(capacity), minY = new Float64Array(capacity);
  const maxX = new Float64Array(capacity), maxY = new Float64Array(capacity);
  const start = new Int32Array(capacity), end = new Int32Array(capacity);
  const left = new Int32Array(capacity), right = new Int32Array(capacity);
  for (let i = 0; i < count; i++) ids[i] = i;
  let nodes = 0;
  const build = (first, last) => {
    const node = nodes++;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = first; i < last; i++) {
      const offset = ids[i] * 8, ax = edges[offset], ay = edges[offset + 1];
      const bx = ax + edges[offset + 2], by = ay + edges[offset + 3];
      // Cover arithmetic rounding and the legacy sweep's 1e-9 segment slack.
      const pad = 32 * Number.EPSILON * Math.max(1, Math.abs(ax), Math.abs(ay), Math.abs(bx), Math.abs(by)) +
        1e-9 * Math.max(Math.abs(edges[offset + 2]), Math.abs(edges[offset + 3]));
      x0 = Math.min(x0, ax - pad, bx - pad); x1 = Math.max(x1, ax + pad, bx + pad);
      y0 = Math.min(y0, ay - pad, by - pad); y1 = Math.max(y1, ay + pad, by + pad);
    }
    minX[node] = x0; minY[node] = y0; maxX[node] = x1; maxY[node] = y1;
    start[node] = first; end[node] = last;
    if (last - first <= 6) { left[node] = right[node] = -1; return node; }
    const axis = x1 - x0 >= y1 - y0 ? 0 : 1;
    ids.subarray(first, last).sort((a, b) => {
      const ao = a * 8 + axis, bo = b * 8 + axis;
      return (edges[ao] + edges[ao + 2] * 0.5) - (edges[bo] + edges[bo + 2] * 0.5) || a - b;
    });
    const middle = (first + last) >>> 1;
    left[node] = build(first, middle); right[node] = build(middle, last);
    return node;
  };
  build(0, count);
  const stack = new Int32Array(capacity), candidates = new Int32Array(count);
  const byteLength = ids.byteLength + minX.byteLength + minY.byteLength + maxX.byteLength + maxY.byteLength +
    start.byteLength + end.byteLength + left.byteLength + right.byteLength + stack.byteLength + candidates.byteLength;
  return { ids, minX, minY, maxX, maxY, start, end, left, right, stack, candidates, nodes, byteLength };
}

function sortEdgeCandidates(ids, count) {
  // Local sweeps usually see only a handful of edges. Heap sort bounds the
  // larger-query case without allocating a temporary array or typed view.
  if (count <= 16) {
    for (let i = 1; i < count; i++) {
      const value = ids[i]; let j = i - 1;
      while (j >= 0 && ids[j] > value) { ids[j + 1] = ids[j]; j--; }
      ids[j + 1] = value;
    }
    return;
  }
  for (let first = (count >>> 1) - 1; first >= 0; first--) {
    let parent = first, value = ids[parent];
    for (let child = parent * 2 + 1; child < count; child = parent * 2 + 1) {
      if (child + 1 < count && ids[child] < ids[child + 1]) child++;
      if (value >= ids[child]) break;
      ids[parent] = ids[child]; parent = child;
    }
    ids[parent] = value;
  }
  for (let last = count - 1; last > 0; last--) {
    const value = ids[last]; ids[last] = ids[0]; let parent = 0;
    for (let child = 1; child < last; child = parent * 2 + 1) {
      if (child + 1 < last && ids[child] < ids[child + 1]) child++;
      if (value >= ids[child]) break;
      ids[parent] = ids[child]; parent = child;
    }
    ids[parent] = value;
  }
}

function footprintScale(width, height, area, spanX, spanY, limits) {
  return Math.min(1, Math.sqrt(limits.area * width * height / area), Math.sqrt(limits.box * width * height / (spanX * spanY)),
    limits.width * width / spanX, limits.height * height / spanY, limits.span * Math.min(width, height) / Math.max(spanX, spanY));
}

/** Static scene geometry; all hot-path result objects and edge data are reused. */
class Environment {
  constructor(width, height, definitions, minWalkablePercent, mobile = false) {
    this._definitions = definitions;
    this.minWalkablePercent = minWalkablePercent;
    this.mobile = mobile;
    this._footprint = mobile ? MOBILE_FOOTPRINT : DESKTOP_FOOTPRINT;
    this.obstacles = [];
    this.islands = [];
    this._sample = { distance: Infinity, clearance: Infinity, nx: 1, ny: 0 };
    this._exact = { distance: Infinity, clearance: Infinity, nx: 1, ny: 0 };
    this._polygon = { distance: Infinity, clearance: Infinity, nx: 1, ny: 0 };
    this._hit = { t: 1, nx: 0, ny: 0 };
    this._motionContacts = new WeakMap();
    this.diagnostics = { polygonQueries: 0, polygonEdgeTests: 0, sweepQueries: 0, sweepEdgeTests: 0,
      indexBuilds: 0, indexNodes: 0, indexBytes: 0,
      motionContactHits: 0, motionContactRefreshes: 0, motionContactAllocations: 0 };
    this.resize(width, height);
  }

  resize(width, height) {
    this.width = finiteDimension(width);
    this.height = finiteDimension(height);
    this.version = nextVersion++;
    this.obstacles.length = 0;
    this.islands.length = 0;
    this.diagnostics.indexBuilds++; this.diagnostics.indexNodes = this.diagnostics.indexBytes = 0;
    // Obstacles are temporarily omitted where even ordinary cells cannot fit.
    // Keep the normalized definitions, so resizing back restores this scene.
    if (Math.min(this.width, this.height) >= 96) {
      for (const definition of this._definitions) {
        let scaleX = 1, scaleY = 1;
        if (definition.kind === 'island') {
          const aspect = definition.spanX * this.width / (definition.spanY * this.height);
          // Preserve the original physical outline without growing outside its
          // normalized placement envelope. A resize back restores it exactly.
          if (aspect > definition.physicalAspect * (1 + 1e-12)) scaleX = definition.physicalAspect / aspect;
          else if (aspect < definition.physicalAspect * (1 - 1e-12)) scaleY = aspect / definition.physicalAspect;
          const spanX = definition.spanX * this.width * scaleX, spanY = definition.spanY * this.height * scaleY;
          const factor = footprintScale(this.width, this.height, definition.area * this.width * this.height * scaleX * scaleY, spanX, spanY, this._footprint);
          scaleX *= factor; scaleY *= factor;
        }
        const points = definition.points.map(point => definition.kind === 'island' ? {
          x: (definition.centerX + (point.x - definition.centerX) * scaleX) * this.width,
          y: (definition.centerY + (point.y - definition.centerY) * scaleY) * this.height,
        } : { x: point.x * this.width, y: point.y * this.height });
        const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
        const edges = new Float64Array(points.length * 8);
        for (let i = 0; i < points.length; i++) {
          const a = points[i], b = points[(i + 1) % points.length];
          bounds.minX = Math.min(bounds.minX, a.x); bounds.maxX = Math.max(bounds.maxX, a.x);
          bounds.minY = Math.min(bounds.minY, a.y); bounds.maxY = Math.max(bounds.maxY, a.y);
          const dx = b.x - a.x, dy = b.y - a.y, lengthSquared = dx * dx + dy * dy, length = Math.sqrt(lengthSquared);
          const offset = i * 8;
          edges[offset] = a.x; edges[offset + 1] = a.y; edges[offset + 2] = dx; edges[offset + 3] = dy;
          edges[offset + 4] = lengthSquared ? 1 / lengthSquared : 0;
          edges[offset + 5] = length ? dy / length : 1;
          edges[offset + 6] = length ? -dx / length : 0;
          edges[offset + 7] = length;
        }
        bounds.x = bounds.minX; bounds.y = bounds.minY;
        bounds.width = bounds.maxX - bounds.minX; bounds.height = bounds.maxY - bounds.minY;
        const edgeIndex = buildEdgeIndex(edges);
        if (edgeIndex) { this.diagnostics.indexNodes += edgeIndex.nodes; this.diagnostics.indexBytes += edgeIndex.byteLength; }
        const obstacle = { kind: definition.kind, points, bounds, area: polygonArea(points), _edges: edges, _edgeIndex: edgeIndex };
        this.obstacles.push(obstacle);
        if (obstacle.kind === 'island') this.islands.push(obstacle);
      }
    }
    this.empty = this.obstacles.length === 0;
    this.islandFraction = this.islands.reduce((area, island) => area + island.area, 0) / (this.width * this.height);
    this.walkableFraction = 1 - this.obstacles.reduce((area, obstacle) => area + obstacle.area, 0) / (this.width * this.height);
    this._buildField();
    return this;
  }

  _polygonSample(obstacle, x, y, result) {
    const edges = obstacle._edges;
    let inside = false, nearestSquared = Infinity, nearestX = 0, nearestY = 0, nearestNX = 1, nearestNY = 0;
    let visits = 0;
    const index = Number.isFinite(x) && Number.isFinite(y) ? obstacle._edgeIndex : null;
    if (index) {
      const { stack, minX, minY, maxX, maxY, left, right, start, end, ids } = index;
      let top = 1, nearestEdge = Infinity; stack[0] = 0;
      while (top) {
        const node = stack[--top];
        const bx = Math.max(minX[node] - x, 0, x - maxX[node]), by = Math.max(minY[node] - y, 0, y - maxY[node]);
        // Keep nodes needed by either the nearest segment or the exact
        // horizontal crossing test. Raster signs are never used here.
        const crossesRay = y >= minY[node] && y <= maxY[node] && maxX[node] >= x;
        if (!crossesRay && bx * bx + by * by > nearestSquared * (1 + 64 * Number.EPSILON)) continue;
        if (left[node] >= 0) {
          const a = left[node], b = right[node];
          const ax = Math.max(minX[a] - x, 0, x - maxX[a]), ay = Math.max(minY[a] - y, 0, y - maxY[a]);
          const cx = Math.max(minX[b] - x, 0, x - maxX[b]), cy = Math.max(minY[b] - y, 0, y - maxY[b]);
          if (ax * ax + ay * ay <= cx * cx + cy * cy) { stack[top++] = b; stack[top++] = a; }
          else { stack[top++] = a; stack[top++] = b; }
          continue;
        }
        for (let i = start[node]; i < end[node]; i++) {
          const edge = ids[i], offset = edge * 8;
          const ax = edges[offset], ay = edges[offset + 1], dx = edges[offset + 2], dy = edges[offset + 3];
          const by = ay + dy;
          if ((ay > y) !== (by > y) && x < ax + (y - ay) * dx / dy) inside = !inside;
          const t = clamp(((x - ax) * dx + (y - ay) * dy) * edges[offset + 4], 0, 1);
          const qx = ax + t * dx, qy = ay + t * dy, ex = x - qx, ey = y - qy, squared = ex * ex + ey * ey;
          visits++;
          // The full scan chooses the first original edge for exact ties.
          if (squared < nearestSquared || (nearestEdge !== Infinity && squared === nearestSquared && edge < nearestEdge)) {
            nearestSquared = squared; nearestX = ex; nearestY = ey; nearestEdge = edge;
            nearestNX = edges[offset + 5]; nearestNY = edges[offset + 6];
          }
        }
      }
    } else {
      for (let offset = 0; offset < edges.length; offset += 8) {
        const ax = edges[offset], ay = edges[offset + 1], dx = edges[offset + 2], dy = edges[offset + 3];
        const by = ay + dy;
        if ((ay > y) !== (by > y) && x < ax + (y - ay) * dx / dy) inside = !inside;
        const t = clamp(((x - ax) * dx + (y - ay) * dy) * edges[offset + 4], 0, 1);
        const qx = ax + t * dx, qy = ay + t * dy, ex = x - qx, ey = y - qy, squared = ex * ex + ey * ey;
        visits++;
        if (squared < nearestSquared) {
          nearestSquared = squared; nearestX = ex; nearestY = ey;
          nearestNX = edges[offset + 5]; nearestNY = edges[offset + 6];
        }
      }
    }
    this.diagnostics.polygonQueries++; this.diagnostics.polygonEdgeTests += visits;
    const distance = Math.sqrt(nearestSquared), sign = inside ? -1 : 1;
    result.distance = result.clearance = distance * sign;
    if (distance > 1e-10) { result.nx = sign * nearestX / distance; result.ny = sign * nearestY / distance; }
    else { result.nx = nearestNX; result.ny = nearestNY; }
    return result;
  }

  _exactSample(x, y, result) {
    result.distance = result.clearance = Infinity; result.nx = 1; result.ny = 0;
    for (let i = 0; i < this.obstacles.length; i++) {
      const obstacle = this.obstacles[i], bounds = obstacle.bounds;
      const bx = Math.max(bounds.minX - x, 0, x - bounds.maxX), by = Math.max(bounds.minY - y, 0, y - bounds.maxY);
      if (result.distance >= 0 && bx * bx + by * by > result.distance * result.distance) continue;
      const sample = this._polygonSample(obstacle, x, y, this._polygon);
      if (sample.distance < result.distance) {
        result.distance = result.clearance = sample.distance; result.nx = sample.nx; result.ny = sample.ny;
      }
    }
    return result;
  }

  _buildField() {
    if (this.empty) { this._fieldDistance = this._fieldNX = this._fieldNY = null; return; }
    const pitch = clamp(Math.min(this.width, this.height) / 64, 4, 24);
    this._columns = Math.min(257, Math.max(3, Math.ceil(this.width / pitch) + 1));
    this._rows = Math.min(257, Math.max(3, Math.ceil(this.height / pitch) + 1));
    this._dx = this.width / (this._columns - 1); this._dy = this.height / (this._rows - 1);
    this._fieldError = Math.hypot(this._dx, this._dy) + 1e-3;
    const count = this._columns * this._rows;
    this._fieldDistance = new Float32Array(count); this._fieldNX = new Float32Array(count); this._fieldNY = new Float32Array(count);
    for (let iy = 0; iy < this._rows; iy++) for (let ix = 0; ix < this._columns; ix++) {
      const index = iy * this._columns + ix, sample = this._exactSample(ix * this._dx, iy * this._dy, this._exact);
      this._fieldDistance[index] = sample.distance; this._fieldNX[index] = sample.nx; this._fieldNY[index] = sample.ny;
    }
  }

  sample(x, y) {
    const result = this._sample;
    if (this.empty) { result.distance = result.clearance = Infinity; result.nx = 1; result.ny = 0; return result; }
    if (x < 0 || y < 0 || x > this.width || y > this.height) return this._exactSample(x, y, result);
    const gx = x / this._dx, gy = y / this._dy;
    const ix = Math.min(this._columns - 2, Math.floor(gx)), iy = Math.min(this._rows - 2, Math.floor(gy));
    const tx = gx - ix, ty = gy - iy, index = iy * this._columns + ix;
    const a = (1 - tx) * (1 - ty), b = tx * (1 - ty), c = (1 - tx) * ty, d = tx * ty;
    const distance = this._fieldDistance[index] * a + this._fieldDistance[index + 1] * b + this._fieldDistance[index + this._columns] * c + this._fieldDistance[index + this._columns + 1] * d;
    // A signed-distance field is 1-Lipschitz. Refine its boundary band exactly;
    // distant steering can use the cached interpolation without polygon work.
    if (distance < 2 * this._fieldError) return this._exactSample(x, y, result);
    let nx = this._fieldNX[index] * a + this._fieldNX[index + 1] * b + this._fieldNX[index + this._columns] * c + this._fieldNX[index + this._columns + 1] * d;
    let ny = this._fieldNY[index] * a + this._fieldNY[index + 1] * b + this._fieldNY[index + this._columns] * c + this._fieldNY[index + this._columns + 1] * d;
    const length = Math.hypot(nx, ny);
    if (length < 1e-10) return this._exactSample(x, y, result);
    nx /= length; ny /= length;
    result.distance = result.clearance = distance; result.nx = nx; result.ny = ny;
    return result;
  }

  /** A lower bound only: never use the interpolated field as an exact shore. */
  clearanceLowerBound(x, y) {
    if (this.empty) return Infinity;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > this.width || y > this.height) return -Infinity;
    const gx = x / this._dx, gy = y / this._dy;
    const ix = Math.min(this._columns - 2, Math.floor(gx)), iy = Math.min(this._rows - 2, Math.floor(gy));
    const tx = gx - ix, ty = gy - iy, index = iy * this._columns + ix;
    const a = this._fieldDistance[index], b = this._fieldDistance[index + 1];
    const c = this._fieldDistance[index + this._columns], d = this._fieldDistance[index + this._columns + 1];
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || !Number.isFinite(d)) return -Infinity;
    const magnitude = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
    // Signed clearance is 1-Lipschitz, so a full grid-cell diagonal bounds
    // bilinear interpolation error. Float32 samples can round upward; one
    // relative ulp plus a subnormal ulp also covers that error conservatively.
    const rounding = magnitude * 2 ** -23 + 2 ** -149;
    const arithmetic = 16 * Number.EPSILON * Math.max(1, magnitude, this.width, this.height);
    const distance = a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + c * (1 - tx) * ty + d * tx * ty;
    return distance - this._fieldError - rounding - arithmetic;
  }

  /**
   * Reused per-body guidance for a velocity/contact solve. distance/clearance
   * bound centre-to-terrain distance; gap also subtracts the body's radius.
   * A nearby cached normal is guidance only: it must never replace an exact
   * swept-motion/endpoint validation, particularly around a concave corner.
   */
  getMotionContact(cell, maxDisplacement = 0) {
    let contact = this._motionContacts.get(cell);
    if (!contact) {
      contact = { environment: this, version: -1, anchorX: 0, anchorY: 0,
        anchorRadius: -1, anchorDistance: -Infinity, anchorExact: false,
        x: 0, y: 0, radius: 0, distance: -Infinity, clearance: -Infinity,
        gap: -Infinity, nx: 1, ny: 0, exact: false, active: true };
      this._motionContacts.set(cell, contact);
      this.diagnostics.motionContactAllocations++;
    }
    const x = cell.x, y = cell.y, radius = cell.radius;
    const horizon = Math.max(0, Number(maxDisplacement) || 0);
    const valid = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(radius) && radius >= 0;
    let moved = 0, distance = -Infinity, reusable = false;
    if (valid && contact.version === this.version && contact.anchorRadius === radius &&
        Number.isFinite(contact.anchorX) && Number.isFinite(contact.anchorY)) {
      moved = Math.hypot(x - contact.anchorX, y - contact.anchorY);
      // A signed-distance function is 1-Lipschitz. The anchor bound remains
      // conservative after motion; do not accumulate error over successive hits.
      const rounding = 64 * Number.EPSILON * Math.max(1, this.width, this.height,
        Math.abs(x), Math.abs(y), Math.abs(contact.anchorDistance), moved);
      distance = contact.anchorDistance - moved - (Number.isFinite(rounding) ? rounding : 0);
      const nearRadius = Math.min(0.5, Math.max(0.05, radius * 0.05));
      reusable = distance > radius + horizon || (contact.anchorExact && moved <= nearRadius) || this.empty;
    }
    if (reusable) this.diagnostics.motionContactHits++;
    else {
      this.diagnostics.motionContactRefreshes++;
      contact.version = this.version;
      contact.anchorX = x; contact.anchorY = y; contact.anchorRadius = radius;
      contact.nx = 1; contact.ny = 0; contact.anchorExact = false;
      if (!valid) distance = -Infinity;
      else if (this.empty) distance = Infinity;
      else {
        distance = this.clearanceLowerBound(x, y);
        if (distance <= radius + horizon) {
          this._exactSample(x, y, contact);
          distance = contact.distance;
          contact.anchorExact = true;
        }
      }
      contact.anchorDistance = distance;
      moved = 0;
    }
    contact.x = x; contact.y = y; contact.radius = radius;
    contact.distance = contact.clearance = distance;
    contact.gap = distance - radius;
    contact.exact = valid && contact.anchorExact && moved === 0;
    contact.active = !valid || (!this.empty && distance <= radius + horizon);
    return contact;
  }

  _isDiscFreeExact(x, y, radius) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < radius - EPSILON || y < radius - EPSILON || x > this.width - radius + EPSILON || y > this.height - radius + EPSILON) return false;
    for (let i = 0; i < this.obstacles.length; i++) {
      const obstacle = this.obstacles[i], bounds = obstacle.bounds;
      if (x < bounds.minX - radius || x > bounds.maxX + radius || y < bounds.minY - radius || y > bounds.maxY + radius) continue;
      if (this._polygonSample(obstacle, x, y, this._polygon).distance < radius - 1e-8) return false;
    }
    return true;
  }

  isDiscFree(x, y, radius = 0) {
    radius = Math.max(0, Number.isFinite(radius) ? radius : 0);
    return this._isDiscFreeExact(x, y, radius);
  }

  /** Exact clearance for a straight swimming route, including narrow islands. */
  isCorridorFree(x, y, endX, endY, radius = 0) {
    if (!this.isDiscFree(x, y, radius) || !this.isDiscFree(endX, endY, radius)) return false;
    return this._sweep(x, y, endX - x, endY - y, radius).t >= 1 - 1e-9;
  }

  _reflect(cell, nx, ny) {
    if (!Number.isFinite(cell.angle)) return;
    const vx = Math.cos(cell.angle), vy = Math.sin(cell.angle), dot = vx * nx + vy * ny;
    if (dot < 0) cell.angle = Math.atan2(vy - 2 * dot * ny, vx - 2 * dot * nx);
  }

  _recordHit(t, nx, ny, dx, dy) {
    if (t >= -1e-9 && t < this._hit.t && dx * nx + dy * ny < -1e-9) {
      this._hit.t = Math.max(0, t); this._hit.nx = nx; this._hit.ny = ny;
    }
  }

  _collectSweepEdges(index, minX, minY, maxX, maxY) {
    const { stack, candidates, left, right, start, end, ids } = index;
    let top = 1, count = 0; stack[0] = 0;
    while (top) {
      const node = stack[--top];
      if (maxX < index.minX[node] || minX > index.maxX[node] || maxY < index.minY[node] || minY > index.maxY[node]) continue;
      if (left[node] >= 0) { stack[top++] = right[node]; stack[top++] = left[node]; }
      else for (let i = start[node]; i < end[node]; i++) candidates[count++] = ids[i];
    }
    // Preserve the old obstacle/edge order when two impacts have equal time.
    sortEdgeCandidates(candidates, count);
    return count;
  }

  _sweep(x, y, dx, dy, radius) {
    const hit = this._hit; hit.t = 1; hit.nx = hit.ny = 0;
    const lengthSquared = dx * dx + dy * dy;
    this.diagnostics.sweepQueries++;
    if (lengthSquared < 1e-16) return hit;
    let visits = 0;
    const endX = x + dx, endY = y + dy;
    const finiteQuery = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(endX) && Number.isFinite(endY) && Number.isFinite(radius) && radius >= 0;
    // The old exact sweep permits a small negative impact time. Include that
    // interval and arithmetic rounding in the candidate bounding rectangle.
    const slack = 1e-9 * Math.max(Math.abs(dx), Math.abs(dy)) +
      64 * Number.EPSILON * Math.max(1, Math.abs(x), Math.abs(y), Math.abs(endX), Math.abs(endY), Math.abs(radius));
    const queryMinX = Math.min(x, endX) - radius - slack, queryMaxX = Math.max(x, endX) + radius + slack;
    const queryMinY = Math.min(y, endY) - radius - slack, queryMaxY = Math.max(y, endY) + radius + slack;
    for (let i = 0; i < this.obstacles.length; i++) {
      const obstacle = this.obstacles[i], bounds = obstacle.bounds;
      if (Math.max(x, x + dx) < bounds.minX - radius || Math.min(x, x + dx) > bounds.maxX + radius || Math.max(y, y + dy) < bounds.minY - radius || Math.min(y, y + dy) > bounds.maxY + radius) continue;
      const edges = obstacle._edges;
      const index = finiteQuery ? obstacle._edgeIndex : null;
      const count = index ? this._collectSweepEdges(index, queryMinX, queryMinY, queryMaxX, queryMaxY) : edges.length / 8;
      for (let candidate = 0; candidate < count; candidate++) {
        const offset = (index ? index.candidates[candidate] : candidate) * 8;
        visits++;
        const ax = edges[offset], ay = edges[offset + 1], ex = edges[offset + 2], ey = edges[offset + 3];
        const nx = edges[offset + 5], ny = edges[offset + 6], normalTravel = dx * nx + dy * ny;
        if (Math.abs(normalTravel) > 1e-12) {
          const startDistance = (x - ax) * nx + (y - ay) * ny;
          for (let side = -1; side <= 1; side += 2) {
            const t = (side * radius - startDistance) / normalTravel;
            if (t < -1e-9 || t >= hit.t) continue;
            const u = ((x + dx * t - ax) * ex + (y + dy * t - ay) * ey) * edges[offset + 4];
            if (u >= -1e-9 && u <= 1 + 1e-9) this._recordHit(t, nx * side, ny * side, dx, dy);
          }
        }
        const ox = x - ax, oy = y - ay, halfB = ox * dx + oy * dy, c = ox * ox + oy * oy - radius * radius;
        const discriminant = halfB * halfB - lengthSquared * c;
        if (discriminant >= 0) {
          const t = (-halfB - Math.sqrt(discriminant)) / lengthSquared;
          if (t >= -1e-9 && t < hit.t) {
            const hx = x + dx * t - ax, hy = y + dy * t - ay, length = Math.hypot(hx, hy);
            if (length > 1e-12) this._recordHit(t, hx / length, hy / length, dx, dy);
          }
        }
      }
    }
    this.diagnostics.sweepEdgeTests += visits;
    return hit;
  }

  /** Exact terrain-only fraction; NaN requests the original projection fallback. */
  motionCapacity(x, y, radius, dx, dy) {
    this._hit.t = 1; this._hit.nx = this._hit.ny = 0;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius) || radius < 0 ||
        !Number.isFinite(dx) || !Number.isFinite(dy) || x < radius || y < radius ||
        x > this.width - radius || y > this.height - radius) return NaN;
    const travel = Math.hypot(dx, dy);
    if (this.clearanceLowerBound(x, y) > radius + travel + EPSILON) return 1;
    if (!this._isDiscFreeExact(x, y, radius)) return NaN;
    if (travel === 0 || this.empty) return 1;
    const hit = this._sweep(x, y, dx, dy, radius);
    const fraction = hit.t < 1 ? Math.max(0, hit.t - EPSILON / Math.max(1, travel)) : 1;
    // The solver may omit its old projection only after this endpoint is
    // certified too. Degenerate numerical cases keep the original fallback.
    if (!this._isDiscFreeExact(x + dx * fraction, y + dy * fraction, radius)) return NaN;
    return fraction;
  }

  _considerFree(x, y, radius, originX, originY) {
    const squared = (x - originX) ** 2 + (y - originY) ** 2;
    if (squared >= this._bestSquared || !this._isDiscFreeExact(x, y, radius)) return;
    this._bestSquared = squared; this._bestX = x; this._bestY = y;
  }

  constrain(cell, previousX, previousY) {
    const originalX = cell.x, originalY = cell.y, radius = Math.max(0, Number.isFinite(cell.radius) ? cell.radius : 0);
    const padding = Math.min(radius, this.width / 2, this.height / 2);
    cell.x = clamp(cell.x, padding, this.width - padding); cell.y = clamp(cell.y, padding, this.height - padding);
    if (cell.x !== originalX) this._reflect(cell, originalX < padding ? 1 : -1, 0);
    if (cell.y !== originalY) this._reflect(cell, 0, originalY < padding ? 1 : -1);
    let changed = cell.x !== originalX || cell.y !== originalY;
    if (this.empty) return changed;
    const currentFits = cell.x >= radius && cell.y >= radius && cell.x <= this.width - radius && cell.y <= this.height - radius;
    if (currentFits) {
      if (Number.isFinite(previousX) && Number.isFinite(previousY)) {
        const previousFits = previousX >= radius && previousY >= radius && previousX <= this.width - radius && previousY <= this.height - radius;
        // Every point on the segment is at most `travel` from its start.
        // Rectangular containment is convex; positive terrain clearance here
        // proves both the whole swept disc and the endpoint free of obstacles.
        const travel = Math.hypot(cell.x - previousX, cell.y - previousY);
        if (previousFits && this.clearanceLowerBound(previousX, previousY) > radius + travel + EPSILON) return changed;
      } else if (this.clearanceLowerBound(cell.x, cell.y) > radius + EPSILON) return changed;
    }
    if (Number.isFinite(previousX) && Number.isFinite(previousY) && this._isDiscFreeExact(previousX, previousY, radius)) {
      const dx = cell.x - previousX, dy = cell.y - previousY;
      const hit = this._sweep(previousX, previousY, dx, dy, radius);
      if (hit.t < 1) {
        const t = Math.max(0, hit.t - EPSILON / Math.max(1, Math.hypot(dx, dy)));
        cell.x = previousX + dx * t; cell.y = previousY + dy * t;
        this._reflect(cell, hit.nx, hit.ny); changed = true;
      }
    }
    if (this._isDiscFreeExact(cell.x, cell.y, radius)) return changed;
    const originX = cell.x, originY = cell.y, sample = this._exactSample(originX, originY, this._exact);
    const nx = sample.nx, ny = sample.ny, correction = radius - sample.distance + 2 * EPSILON;
    const projectedX = originX + nx * correction, projectedY = originY + ny * correction;
    if (this._isDiscFreeExact(projectedX, projectedY, radius)) {
      cell.x = projectedX; cell.y = projectedY; this._reflect(cell, nx, ny); return true;
    }
    // Concave bays and shores near a viewport edge need a valid outward edge,
    // rather than repeatedly projecting against an inaccessible outer edge.
    this._bestSquared = Infinity; this._bestX = originX; this._bestY = originY;
    for (let i = 0; i < this.obstacles.length; i++) {
      const edges = this.obstacles[i]._edges;
      for (let offset = 0; offset < edges.length; offset += 8) {
        const ax = edges[offset], ay = edges[offset + 1], dx = edges[offset + 2], dy = edges[offset + 3];
        const t = clamp(((originX - ax) * dx + (originY - ay) * dy) * edges[offset + 4], 0, 1);
        this._considerFree(ax + dx * t + edges[offset + 5] * (radius + 2 * EPSILON), ay + dy * t + edges[offset + 6] * (radius + 2 * EPSILON), radius, originX, originY);
        const before = (offset + edges.length - 8) % edges.length;
        let bx = edges[before + 5] + edges[offset + 5], by = edges[before + 6] + edges[offset + 6];
        const length = Math.hypot(bx, by);
        if (length > 1e-10) {
          bx /= length; by /= length;
          const dot = bx * edges[offset + 5] + by * edges[offset + 6];
          if (dot > 0.1) this._considerFree(ax + bx * (radius + 2 * EPSILON) / dot, ay + by * (radius + 2 * EPSILON) / dot, radius, originX, originY);
        }
      }
    }
    if (!Number.isFinite(this._bestSquared)) {
      this._considerFree(this.width / 2, this.height / 2, radius, originX, originY);
      for (let iy = 0; iy < this._rows; iy++) for (let ix = 0; ix < this._columns; ix++) {
        const index = iy * this._columns + ix;
        if (this._fieldDistance[index] < radius - this._fieldError) continue;
        this._considerFree(clamp(ix * this._dx, padding, this.width - padding), clamp(iy * this._dy, padding, this.height - padding), radius, originX, originY);
      }
    }
    if (Number.isFinite(this._bestSquared)) {
      cell.x = this._bestX; cell.y = this._bestY;
      const dx = cell.x - originX, dy = cell.y - originY, length = Math.hypot(dx, dy);
      if (length > 1e-12) this._reflect(cell, dx / length, dy / length);
      return true;
    }
    // An oversized disc can have no feasible center. Retain wall containment;
    // population/radius fitting belongs to the simulation's packing fallback.
    return changed;
  }
}

function hashNoise(x, y, seed) {
  let value = Math.imul(x, 0x1f123bb5) ^ Math.imul(y, 0x5f356495) ^ seed;
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  return ((value ^ (value >>> 16)) >>> 0) / 2147483648 - 1;
}

function noise(x, y, seed) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hashNoise(ix, iy, seed), b = hashNoise(ix + 1, iy, seed);
  const c = hashNoise(ix, iy + 1, seed), d = hashNoise(ix + 1, iy + 1, seed);
  return a + (b - a) * sx + (c - a + (a - b - c + d) * sx) * sy;
}

function fbm(x, y, seed, octaves = 5) {
  let sum = 0, amplitude = 1, weight = 0;
  for (let octave = 0; octave < octaves; octave++) {
    sum += noise(x, y, seed + octave * 1013) * amplitude; weight += amplitude;
    x = x * 2.03 + 5.17; y = y * 2.03 - 3.71; amplitude *= 0.51;
  }
  return sum / weight;
}

function seededRandom(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let value = Math.imul(seed ^ (seed >>> 15), seed | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const GRID_WIDTH = 192, GRID_HEIGHT = 144;
function heightfield(seed) {
  const field = new Float32Array(GRID_WIDTH * GRID_HEIGHT);
  for (let y = 0; y < GRID_HEIGHT; y++) for (let x = 0; x < GRID_WIDTH; x++) {
    const u = x / (GRID_WIDTH - 1), v = y / (GRID_HEIGHT - 1);
    const warpX = fbm(u * 2.3, v * 2.3, seed ^ 0x495a, 3);
    const warpY = fbm(u * 2.3 + 19, v * 2.3 - 11, seed ^ 0x71cd, 3);
    const edgeX = Math.min(u + warpX * 0.025, 1 - u - warpX * 0.025), edgeY = Math.min(v + warpY * 0.025, 1 - v - warpY * 0.025);
    const edgePenalty = (Math.max(0, 1 - edgeX / 0.13) ** 2 + Math.max(0, 1 - edgeY / 0.13) ** 2) * 1.8;
    field[y * GRID_WIDTH + x] = fbm(u * 3.8 + warpX * 1.35, v * 3.8 + warpY * 1.35, seed, 5) - edgePenalty;
  }
  return field;
}

function componentsAt(field, cutoff) {
  const count = field.length, eroded = new Uint8Array(count), labels = new Int32Array(count), queue = new Int32Array(count), components = [];
  let mask = new Uint8Array(count), work = new Uint8Array(count);
  for (let y = 3; y < GRID_HEIGHT - 3; y++) for (let x = 3; x < GRID_WIDTH - 3; x++) {
    const index = y * GRID_WIDTH + x;
    if (field[index] > cutoff) mask[index] = 1;
  }
  // Seal very narrow water necks before filling holes. This removes tiny bays
  // that contain a disc but cannot let it back out through their raster neck.
  for (let pass = 0; pass < 6; pass++) {
    const dilate = pass < 3;
    work.fill(0);
    for (let y = 1; y < GRID_HEIGHT - 1; y++) for (let x = 1; x < GRID_WIDTH - 1; x++) {
      const index = y * GRID_WIDTH + x;
      work[index] = dilate ? (mask[index] | mask[index - 1] | mask[index + 1] | mask[index - GRID_WIDTH] | mask[index + GRID_WIDTH] | mask[index - GRID_WIDTH - 1] | mask[index - GRID_WIDTH + 1] | mask[index + GRID_WIDTH - 1] | mask[index + GRID_WIDTH + 1]) : (mask[index] & mask[index - 1] & mask[index + 1] & mask[index - GRID_WIDTH] & mask[index + GRID_WIDTH] & mask[index - GRID_WIDTH - 1] & mask[index - GRID_WIDTH + 1] & mask[index + GRID_WIDTH - 1] & mask[index + GRID_WIDTH + 1]);
    }
    const swap = mask; mask = work; work = swap;
  }
  // One raster-cell erosion opens navigable channels between distinct patches
  // and removes pinched diagonal contacts before contour extraction.
  for (let y = 3; y < GRID_HEIGHT - 3; y++) for (let x = 3; x < GRID_WIDTH - 3; x++) {
    const index = y * GRID_WIDTH + x;
    if (mask[index] && mask[index - 1] && mask[index + 1] && mask[index - GRID_WIDTH] && mask[index + GRID_WIDTH]) eroded[index] = 1;
  }
  for (let index = 0; index < count; index++) {
    if (!eroded[index] || labels[index]) continue;
    const id = components.length + 1, component = { id, count: 0, minX: GRID_WIDTH, minY: GRID_HEIGHT, maxX: 0, maxY: 0 };
    let head = 0, tail = 0; queue[tail++] = index; labels[index] = id;
    while (head < tail) {
      const current = queue[head++], x = current % GRID_WIDTH, y = Math.floor(current / GRID_WIDTH);
      component.count++;
      component.minX = Math.min(component.minX, x); component.maxX = Math.max(component.maxX, x);
      component.minY = Math.min(component.minY, y); component.maxY = Math.max(component.maxY, y);
      for (let direction = 0; direction < 4; direction++) {
        const next = current + (direction === 0 ? -1 : direction === 1 ? 1 : direction === 2 ? -GRID_WIDTH : GRID_WIDTH);
        if (next >= 0 && next < count && eroded[next] && !labels[next]) { labels[next] = id; queue[tail++] = next; }
      }
    }
    components.push(component);
  }
  components.sort((a, b) => b.count - a.count);
  return { labels, components };
}

function selectMap(seed, desired, targetArea) {
  let best = null, bestScore = Infinity;
  for (let attempt = 0; attempt < 3; attempt++) {
    const field = heightfield(seed + attempt * 0x17512e), sorted = field.slice().sort();
    for (const quantile of [0.52, 0.59, 0.66, 0.73, 0.8, 0.86]) {
      const cutoff = sorted[Math.floor(sorted.length * quantile)], candidate = componentsAt(field, cutoff);
      if (!candidate.components.length) continue;
      const largest = candidate.components[0].count;
      const chosen = candidate.components.filter(component => component.count >= Math.max(18, largest / 45)).slice(0, desired);
      const count = chosen.length, landArea = chosen.reduce((sum, component) => sum + component.count, 0) / field.length * 0.92 * 0.76;
      const ratio = count > 1 ? chosen[0].count / chosen[count - 1].count : 1;
      const areaPenalty = landArea < targetArea ? Math.min(4, targetArea / landArea - 1) : (landArea / targetArea - 1) * 0.15;
      const score = (desired - count) * 8 + areaPenalty + (count > 1 && ratio < 3 ? 3 - ratio : 0) * 0.8;
      if (score < bestScore) { bestScore = score; best = { field, cutoff, labels: candidate.labels, chosen }; }
    }
    if (best && best.chosen.length === desired && bestScore < 0.8) break;
  }
  return best;
}

function componentContour(map, component) {
  const width = component.maxX - component.minX + 5, height = component.maxY - component.minY + 5;
  const offsetX = component.minX - 2, offsetY = component.minY - 2, mask = new Uint8Array(width * height), outside = new Uint8Array(mask.length), queue = new Int32Array(mask.length);
  for (let y = 2; y < height - 2; y++) for (let x = 2; x < width - 2; x++) {
    if (map.labels[(y + offsetY) * GRID_WIDTH + x + offsetX] === component.id) mask[y * width + x] = 1;
  }
  // Fill every enclosed water hole. The resulting island has one outer coast
  // and cannot enclose a disconnected free-water pocket for cells to spawn in.
  let head = 0, tail = 0; queue[tail++] = 0; outside[0] = 1;
  while (head < tail) {
    const index = queue[head++], x = index % width, y = Math.floor(index / width);
    for (let direction = 0; direction < 4; direction++) {
      const next = direction === 0 ? (x ? index - 1 : -1) : direction === 1 ? (x + 1 < width ? index + 1 : -1) : direction === 2 ? (y ? index - width : -1) : (y + 1 < height ? index + width : -1);
      if (next >= 0 && !mask[next] && !outside[next]) { outside[next] = 1; queue[tail++] = next; }
    }
  }
  for (let i = 0; i < mask.length; i++) if (!outside[i]) mask[i] = 1;
  const horizontalCount = (width - 1) * height, vertexCount = horizontalCount + width * (height - 1);
  const ax = new Int32Array(vertexCount).fill(-1), bx = new Int32Array(vertexCount).fill(-1), px = new Float64Array(vertexCount).fill(NaN), py = new Float64Array(vertexCount), visited = new Uint8Array(vertexCount);
  const edgeVertex = (x, y, vertical) => {
    const index = vertical ? horizontalCount + y * width + x : y * (width - 1) + x;
    if (!Number.isNaN(px[index])) return index;
    const x2 = x + (vertical ? 0 : 1), y2 = y + (vertical ? 1 : 0), a = y * width + x, b = y2 * width + x2;
    const globalA = (y + offsetY) * GRID_WIDTH + x + offsetX, globalB = (y2 + offsetY) * GRID_WIDTH + x2 + offsetX;
    let valueA = map.field[globalA], valueB = map.field[globalB];
    valueA = mask[a] ? Math.max(map.cutoff + 0.015, valueA) : Math.min(map.cutoff - 0.015, valueA);
    valueB = mask[b] ? Math.max(map.cutoff + 0.015, valueB) : Math.min(map.cutoff - 0.015, valueB);
    const t = clamp((map.cutoff - valueA) / (valueB - valueA), 0.08, 0.92);
    px[index] = 0.04 + (x + offsetX + (vertical ? 0 : t)) / (GRID_WIDTH - 1) * 0.92;
    py[index] = 0.12 + (y + offsetY + (vertical ? t : 0)) / (GRID_HEIGHT - 1) * 0.76;
    return index;
  };
  const connect = (a, b) => { if (ax[a] < 0) ax[a] = b; else bx[a] = b; if (ax[b] < 0) ax[b] = a; else bx[b] = a; };
  for (let y = 0; y < height - 1; y++) for (let x = 0; x < width - 1; x++) {
    const index = y * width + x, code = mask[index] | mask[index + 1] << 1 | mask[index + width + 1] << 2 | mask[index + width] << 3;
    if (!code || code === 15) continue;
    const top = () => edgeVertex(x, y, false), right = () => edgeVertex(x + 1, y, true), bottom = () => edgeVertex(x, y + 1, false), left = () => edgeVertex(x, y, true);
    if (code === 1 || code === 14) connect(left(), top());
    else if (code === 2 || code === 13) connect(top(), right());
    else if (code === 3 || code === 12) connect(left(), right());
    else if (code === 4 || code === 11) connect(right(), bottom());
    else if (code === 6 || code === 9) connect(top(), bottom());
    else if (code === 7 || code === 8) connect(left(), bottom());
    else if (code === 5) { connect(left(), top()); connect(right(), bottom()); }
    else { connect(top(), right()); connect(bottom(), left()); }
  }
  let largest = [], largestArea = 0;
  for (let start = 0; start < vertexCount; start++) {
    if (ax[start] < 0 || visited[start]) continue;
    const points = []; let previous = -1, current = start;
    for (let guard = 0; guard < vertexCount; guard++) {
      if (current < 0 || visited[current]) break;
      visited[current] = 1; points.push({ x: px[current], y: py[current] });
      const next = ax[current] === previous ? bx[current] : ax[current]; previous = current; current = next;
    }
    const area = polygonArea(points);
    if (area > largestArea) { largestArea = area; largest = points; }
  }
  if (signedArea(largest) < 0) largest.reverse();
  return largest;
}

const turn = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
function segmentsCross(a, b, c, d) {
  return turn(a, b, c) * turn(a, b, d) < -1e-18 && turn(c, d, a) * turn(c, d, b) < -1e-18;
}
function pointInside(points, x, y) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[j], b = points[i];
    if ((a.y > y) !== (b.y > y) && x < a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y)) inside = !inside;
  }
  return inside;
}
function simplePolygon(points) {
  for (let i = 0; i < points.length; i++) for (let j = i + 2; j < points.length; j++) {
    if (i === 0 && j === points.length - 1) continue;
    if (segmentsCross(points[i], points[(i + 1) % points.length], points[j], points[(j + 1) % points.length])) return false;
  }
  return true;
}
function polygonsOverlap(a, b) {
  if (pointInside(a, b[0].x, b[0].y) || pointInside(b, a[0].x, a[0].y)) return true;
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) if (segmentsCross(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true;
  return false;
}

function simplifyContour(points, limit) {
  if (points.length <= limit) return points;
  const simplifyOpen = (path, epsilon) => {
    const keep = new Uint8Array(path.length); keep[0] = keep[path.length - 1] = 1;
    const stack = [0, path.length - 1], squaredEpsilon = epsilon * epsilon;
    while (stack.length) {
      const end = stack.pop(), start = stack.pop(), a = path[start], b = path[end], dx = b.x - a.x, dy = b.y - a.y, lengthSquared = dx * dx + dy * dy;
      let furthest = -1, maximum = squaredEpsilon;
      for (let i = start + 1; i < end; i++) {
        const p = path[i], t = lengthSquared ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared, 0, 1) : 0;
        const squared = (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2;
        if (squared > maximum) { maximum = squared; furthest = i; }
      }
      if (furthest >= 0) { keep[furthest] = 1; stack.push(start, furthest, furthest, end); }
    }
    return path.filter((point, i) => keep[i]);
  };
  let split = 1, furthest = 0;
  for (let i = 1; i < points.length; i++) { const squared = (points[i].x - points[0].x) ** 2 + (points[i].y - points[0].y) ** 2; if (squared > furthest) { furthest = squared; split = i; } }
  const a = points.slice(0, split + 1), b = [...points.slice(split), points[0]];
  let low = 0, high = 0.04, result = points;
  for (let iteration = 0; iteration < 18; iteration++) {
    const epsilon = (low + high) / 2, candidate = [...simplifyOpen(a, epsilon).slice(0, -1), ...simplifyOpen(b, epsilon).slice(0, -1)];
    if (candidate.length > limit) low = epsilon;
    else { high = epsilon; if (candidate.length >= 3 && simplePolygon(candidate)) result = candidate; }
  }
  // RDP normally preserves topology here because raster erosion reserves a
  // channel around each component. Rare pathological shortcuts are rejected.
  if (result.length > limit) {
    const candidate = [...simplifyOpen(a, high * 1.05).slice(0, -1), ...simplifyOpen(b, high * 1.05).slice(0, -1)];
    if (candidate.length >= 3 && simplePolygon(candidate)) result = candidate;
  }
  return result;
}

function contourBounds(points) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const point of points) { minX = Math.min(minX, point.x); minY = Math.min(minY, point.y); maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y); }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function closeNarrowWaterBays(points, width, height) {
  const neck = Math.max(16, Math.min(width, height) * 0.025), minimumBayArea = Math.PI * 25 / (width * height);
  for (let pass = 0; pass < 10; pass++) {
    const originalArea = signedArea(points);
    let best = null, smallestAddition = Infinity;
    for (let i = 0; i < points.length; i++) for (let j = i + 3; j < points.length; j++) {
      if (points.length - (j - i) < 3) continue;
      const a = points[i], b = points[j];
      if (Math.hypot((a.x - b.x) * width, (a.y - b.y) * height) > neck || pointInside(points, (a.x + b.x) / 2, (a.y + b.y) / 2)) continue;
      // A positive added area fills a water notch. Removing a land peninsula
      // would decrease area and is deliberately rejected.
      for (const candidate of [[...points.slice(0, i + 1), ...points.slice(j)], points.slice(i, j + 1)]) {
        const addition = signedArea(candidate) - originalArea;
        if (addition < minimumBayArea || addition >= smallestAddition || !simplePolygon(candidate)) continue;
        best = candidate; smallestAddition = addition;
      }
    }
    if (!best) break;
    points = best;
  }
  return points;
}

function compactContour(points, targetArea, width, height, limits) {
  const bounds = contourBounds(points), fill = polygonArea(points) / (bounds.width * bounds.height);
  const aspect = clamp(bounds.width / bounds.height, 0.85, 1.45);
  let spanX = Math.sqrt(targetArea * width * height * aspect / fill), spanY = spanX / aspect;
  const factor = footprintScale(width, height, targetArea * width * height, spanX, spanY, limits);
  spanX = spanX * factor / width; spanY = spanY * factor / height;
  const centerX = (bounds.minX + bounds.maxX) / 2, centerY = (bounds.minY + bounds.maxY) / 2;
  const local = closeNarrowWaterBays(points.map(point => ({ x: (point.x - centerX) / bounds.width * spanX, y: (point.y - centerY) / bounds.height * spanY })), width, height);
  const finalBounds = contourBounds(local), finalCenterX = (finalBounds.minX + finalBounds.maxX) / 2, finalCenterY = (finalBounds.minY + finalBounds.maxY) / 2;
  const finalFactor = footprintScale(width, height, polygonArea(local) * width * height, finalBounds.width * width, finalBounds.height * height, limits);
  for (const point of local) { point.x = (point.x - finalCenterX) * finalFactor; point.y = (point.y - finalCenterY) * finalFactor; }
  return { points: local, spanX: finalBounds.width * finalFactor, spanY: finalBounds.height * finalFactor, area: polygonArea(local) };
}

function shoreGeometry(profiles, factor) {
  const count = profiles[0].length - 1;
  const tl = { x: profiles[3][0] * factor, y: profiles[0][0] * factor };
  const tr = { x: 1 - profiles[1][0] * factor, y: profiles[0][count] * factor };
  const br = { x: 1 - profiles[1][count] * factor, y: 1 - profiles[2][count] * factor };
  const bl = { x: profiles[3][count] * factor, y: 1 - profiles[2][0] * factor };
  const top = [], right = [], bottom = [], left = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count, xTop = tl.x + (tr.x - tl.x) * t, xBottom = bl.x + (br.x - bl.x) * t;
    const yRight = tr.y + (br.y - tr.y) * t, yLeft = tl.y + (bl.y - tl.y) * t;
    // Adjacent edge sectors meet only along their shared corner diagonal.
    // Headlands cannot cross those sectors or overlap a neighboring shore.
    top.push(i === 0 ? tl : i === count ? tr : { x: xTop, y: Math.min(profiles[0][i] * factor, tl.y / tl.x * xTop, tr.y / (1 - tr.x) * (1 - xTop)) });
    right.push(i === 0 ? tr : i === count ? br : { x: 1 - Math.min(profiles[1][i] * factor, (1 - tr.x) / tr.y * yRight, (1 - br.x) / (1 - br.y) * (1 - yRight)), y: yRight });
    bottom.push(i === 0 ? bl : i === count ? br : { x: xBottom, y: 1 - Math.min(profiles[2][i] * factor, (1 - bl.y) / bl.x * xBottom, (1 - br.y) / (1 - br.x) * (1 - xBottom)) });
    left.push(i === 0 ? tl : i === count ? bl : { x: Math.min(profiles[3][i] * factor, tl.x / tl.y * yLeft, bl.x / (1 - bl.y) * (1 - yLeft)), y: yLeft });
  }
  return {
    definitions: [
      { kind: 'border', edge: 'top', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, ...top.slice().reverse()] },
      { kind: 'border', edge: 'right', points: [{ x: 1, y: 0 }, { x: 1, y: 1 }, ...right.slice().reverse()] },
      { kind: 'border', edge: 'bottom', points: [{ x: 1, y: 1 }, { x: 0, y: 1 }, ...bottom] },
      { kind: 'border', edge: 'left', points: [{ x: 0, y: 1 }, { x: 0, y: 0 }, ...left] },
    ],
    insets: { top: Math.max(...top.map(point => point.y)), right: Math.max(...right.map(point => 1 - point.x)), bottom: Math.max(...bottom.map(point => 1 - point.y)), left: Math.max(...left.map(point => point.x)) },
  };
}

function createShores(seed, targetArea) {
  const profiles = [], segments = 20;
  for (let side = 0; side < 4; side++) {
    const values = [];
    for (let i = 0; i <= segments; i++) {
      const x = i / segments;
      values.push(clamp(0.11 * (1 + fbm(x * 5.7 + side * 13, side + 1.7, seed ^ (0x7841 + side * 1013), 4) * 1.1 + noise(x * 17, side + 4, seed ^ 0x798f) * 0.22), 0.035, 0.19));
    }
    profiles.push(values);
  }
  let low = 0, high = 1, result;
  for (let iteration = 0; iteration < 25; iteration++) {
    const factor = (low + high) / 2, candidate = shoreGeometry(profiles, factor);
    if (candidate.definitions.reduce((sum, definition) => sum + polygonArea(definition.points), 0) <= targetArea) { low = factor; result = candidate; }
    else high = factor;
  }
  return result || shoreGeometry(profiles, high * 0.5);
}

function placeIslands(islands, shores, width, height, draw) {
  const placed = [], shortSide = Math.min(width, height), gap = shortSide * 0.055;
  const margin = { left: shores.insets.left + gap / width, right: shores.insets.right + gap / width, top: shores.insets.top + gap / height, bottom: shores.insets.bottom + gap / height };
  for (const island of islands) {
    const anchorX = 0.25 + draw() * 0.5, anchorY = 0.25 + draw() * 0.5;
    let chosenX = 0, chosenY = 0, found = false;
    for (let attempt = 0; attempt < 10 && !found; attempt++) {
      const halfX = island.spanX / 2, halfY = island.spanY / 2;
      const minX = margin.left + halfX, maxX = 1 - margin.right - halfX, minY = margin.top + halfY, maxY = 1 - margin.bottom - halfY;
      let best = -Infinity;
      for (let candidate = 0; candidate < 180; candidate++) {
        const x = minX + draw() * (maxX - minX), y = minY + draw() * (maxY - minY);
        if (minX > maxX || minY > maxY) continue;
        let distance = Infinity, valid = true;
        for (const other of placed) {
          const dx = Math.max(0, Math.abs(x - other.centerX) - halfX - other.spanX / 2) * width;
          const dy = Math.max(0, Math.abs(y - other.centerY) - halfY - other.spanY / 2) * height;
          const separation = Math.hypot(dx, dy);
          if (separation < gap || Math.hypot(x - other.centerX, y - other.centerY) < 0.18) { valid = false; break; }
          distance = Math.min(distance, separation / shortSide);
        }
        if (!valid) continue;
        const score = (placed.length ? distance : -Math.hypot((x - anchorX) * width, (y - anchorY) * height) / shortSide) + draw() * 0.025;
        if (score > best) { best = score; chosenX = x; chosenY = y; found = true; }
      }
      if (!found) {
        for (const point of island.points) { point.x *= 0.82; point.y *= 0.82; }
        island.spanX *= 0.82; island.spanY *= 0.82; island.area *= 0.82 ** 2;
      }
    }
    if (!found) continue;
    const points = island.points.map(point => ({ x: chosenX + point.x, y: chosenY + point.y }));
    const bounds = contourBounds(points);
    placed.push({ kind: 'island', points, centerX: chosenX, centerY: chosenY,
      spanX: bounds.width, spanY: bounds.height, area: polygonArea(points), physicalAspect: bounds.width * width / (bounds.height * height) });
  }
  return placed;
}

/** Thresholded fractal outlines compacted into separate, generously spaced islands. */
export function generateEnvironment(width, height, minWalkablePercent = 65, random = Math.random, { mobile = false } = {}) {
  const minimum = clamp(Number.isFinite(Number(minWalkablePercent)) ? Number(minWalkablePercent) : 65, 50, 100), budget = 1 - minimum / 100;
  // These hard caps use the whole viewport, independently of the adjustable
  // free-area minimum. Device class is explicit; a narrow laptop stays desktop.
  const islandBudget = Math.min(budget * 0.35, mobile ? 0.1 : 0.2);
  const sceneWidth = finiteDimension(width), sceneHeight = finiteDimension(height), limits = mobile ? MOBILE_FOOTPRINT : DESKTOP_FOOTPRINT;
  const definitions = [];
  if (budget > 1e-10) {
    const inputSeed = Math.floor(clamp(Number(random()) || 0, 0, 1 - Number.EPSILON) * 4294967296) >>> 0;
    const draw = seededRandom(inputSeed ^ 0x6195b1), desired = 1 + Math.floor(draw() * 5);
    const map = selectMap(inputSeed, desired, budget * 0.74);
    const raw = map.chosen.map(component => componentContour(map, component)).filter(points => points.length >= 3);
    const rawArea = raw.reduce((sum, points) => sum + polygonArea(points), 0);
    const accepted = [];
    for (const points of raw) {
      const limit = Math.min(96, Math.max(28, Math.round(25 + 65 * Math.sqrt(polygonArea(points) / rawArea))));
      const simplified = simplifyContour(points, limit);
      if (simplified.length <= 100 && simplePolygon(simplified) && !accepted.some(other => polygonsOverlap(simplified, other))) accepted.push(simplified);
    }
    accepted.sort((a, b) => polygonArea(b) - polygonArea(a));
    const compact = [], weights = [1, 0.32, 0.12, 0.065, 0.035];
    const primaryTarget = mobile ? 0.011 + draw() * 0.007 : 0.026 + draw() * 0.012;
    for (let i = 0; i < accepted.length; i++) compact.push(compactContour(accepted[i], i ? compact[0].area * weights[i] : primaryTarget, sceneWidth, sceneHeight, limits));
    const islandArea = compact.reduce((sum, island) => sum + island.area, 0), scale = Math.min(1, Math.sqrt(islandBudget / islandArea));
    for (const island of compact) {
      for (const point of island.points) { point.x *= scale; point.y *= scale; }
      island.spanX *= scale; island.spanY *= scale; island.area *= scale * scale;
    }
    const shoreTarget = mobile ? 0.08 + draw() * 0.04 : 0.14 + draw() * 0.06;
    const shores = createShores(inputSeed, Math.min(shoreTarget, budget * 0.96 - islandArea * scale * scale));
    definitions.push(...placeIslands(compact, shores, sceneWidth, sceneHeight, draw), ...shores.definitions);
    for (const definition of definitions) if (signedArea(definition.points) < 0) definition.points.reverse();
  }
  return new Environment(width, height, definitions, minimum, mobile);
}
