import { factionBaseColor } from './factions.js';

const TAU = Math.PI * 2;
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const levelIndex = level => clamp(Math.round(level || 1) - 1, 0, 9);
const GROWTH = [0.14, 0.35, 0.59, 0.8, 0.95, 1];
const JITTER_X = [0.12, -0.09, 0.06, -0.03, 0.01, 0];
const JITTER_Y = [-0.08, 0.065, -0.04, 0.025, -0.005, 0];
const SPRITE_FPS = 8;
const MAX_SURFACE_TILES = 32768;

// Coordinate hashing keeps visual variation stable across cache rebuilds and
// viewport changes without consuming the simulation's random stream.
function tileRandom(column, row, seed) {
  let value = Math.imul(column + 1, 0x9e3779b1) ^ Math.imul(row + 1, 0x85ebca77) ^ seed;
  value = Math.imul(value ^ value >>> 16, 0x7feb352d);
  value = Math.imul(value ^ value >>> 15, 0x846ca68b);
  return ((value ^ value >>> 16) >>> 0) / 4294967296;
}

function bodyFrame(level, cell, time) {
  const animation = level.animation;
  if (!animation) return level;
  const age = time - cell.attackedAt;
  if (animation.attack && age >= 0 && age < animation.attack.length / SPRITE_FPS)
    return animation.attack[Math.min(animation.attack.length - 1, Math.floor(age * SPRITE_FPS))];
  const state = cell.state === 'attacking' ? 'attack' : cell.state === 'fleeing' ? 'flee' : cell.state === 'chasing' ? 'chase' : 'movement';
  const frames = animation[state] || animation.movement;
  return frames[((Math.floor(time * SPRITE_FPS) % frames.length) + frames.length) % frames.length];
}

export function colorHue(hex) {
  const r = parseInt(hex.slice(1, 3), 16) / 255, g = parseInt(hex.slice(3, 5), 16) / 255, b = parseInt(hex.slice(5, 7), 16) / 255;
  const hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo;
  if (!d) return 0;
  return ((hi === r ? (g - b) / d : hi === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 + 360) % 360;
}

/** CSS hue-rotation matrix, blended through an optional grayscale mask. */
export function hueRotatePixels(source, mask, degrees, brightness = 1) {
  const output = new Uint8ClampedArray(source.length);
  const c = Math.cos(degrees * Math.PI / 180), s = Math.sin(degrees * Math.PI / 180);
  const m = [0.213 + 0.787 * c - 0.213 * s, 0.715 - 0.715 * c - 0.715 * s, 0.072 - 0.072 * c + 0.928 * s,
    0.213 - 0.213 * c + 0.143 * s, 0.715 + 0.285 * c + 0.140 * s, 0.072 - 0.072 * c - 0.283 * s,
    0.213 - 0.213 * c - 0.787 * s, 0.715 - 0.715 * c + 0.715 * s, 0.072 + 0.928 * c + 0.072 * s];
  for (let p = 0; p < source.length; p += 4) {
    const weight = mask ? (mask[p] * 0.2126 + mask[p + 1] * 0.7152 + mask[p + 2] * 0.0722) / 255 * mask[p + 3] / 255 : 1;
    const r = source[p], g = source[p + 1], b = source[p + 2];
    output[p] = (r * (1 - weight) + (m[0] * r + m[1] * g + m[2] * b) * weight) * brightness;
    output[p + 1] = (g * (1 - weight) + (m[3] * r + m[4] * g + m[5] * b) * weight) * brightness;
    output[p + 2] = (b * (1 - weight) + (m[6] * r + m[7] * g + m[8] * b) * weight) * brightness;
    output[p + 3] = source[p + 3];
  }
  return output;
}

function animationFrame(cell, time, settings) {
  if (settings.showLifeAnimations === false || !Number.isFinite(cell.bornAt)) return -1;
  const age = time - cell.bornAt, duration = Math.max(0.1, settings.birthAnimationDuration || 1);
  return age >= 0 && age < duration ? Math.min(5, Math.floor(age / duration * 6)) : -1;
}

function imageSize(image) { return [image.width || 1, image.height || 1]; }

function triangle(ctx, image, u0, u1, v1, ax, ay, bx, by, cx, cy, second) {
  const span = u1 - u0;
  if (!(span > 1e-6 && v1 > 0)) return false;
  const a = (second ? bx - cx : bx - ax) / span;
  const b = (second ? by - cy : by - ay) / span;
  const c = (second ? cx - ax : cx - bx) / v1;
  const d = (second ? cy - ay : cy - by) / v1;
  ctx.save();
  ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.lineTo(cx, cy); ctx.closePath(); ctx.clip();
  ctx.transform(a, b, c, d, ax - a * u0, ay - b * u0);
  ctx.drawImage(image, 0, 0);
  ctx.restore();
  return true;
}

/** Bends one source rectangle onto a world-space quad, with continuous U. */
export function texturedQuad(ctx, image, u0, u1, ax, ay, bx, by, cx, cy, dx, dy) {
  const height = image.height;
  triangle(ctx, image, u0, u1, height, ax, ay, bx, by, cx, cy, false);
  triangle(ctx, image, u0, u1, height, ax, ay, cx, cy, dx, dy, true);
  return 2;
}

/** Cached mod graphics. Pixel reads and faction tinting happen on appearance changes. */
export class ModGraphics {
  constructor(mod, createSurface) {
    this.mod = mod; this.createSurface = createSurface;
    this.options = mod.manifest.options;
    this.variants = [];
    this.variantSurfaces = [];
    this.variantPixels = 0;
    this.variantKey = '';
    this.pendingSpriteBuilds = 0;
    this.totalSpriteBuilds = 0;
    this.pixelSources = new WeakMap();
    this.bodyFits = new WeakMap();
    this.sourcePixelBytes = 0;
    this.normalLevels = [];
    this.atlasSprites = new WeakMap(); this.atlasPages = []; this.atlasPixels = 0;
    this.maximumAtlasPixels = 8 * 1024 * 1024; this.totalAtlasBuilds = 0;
    this.tailCache = new Map(); this.tailPixels = 0;
    this.maximumTailPixels = 4 * 1024 * 1024;
    this.maximumVariantPixels = 6 * 1024 * 1024;
    this.tileWeights = new WeakMap();
    this.tileSeed = 2166136261;
    for (const character of mod.manifest.id || '') this.tileSeed = Math.imul(this.tileSeed ^ character.charCodeAt(0), 16777619);
    this.tailSerial = 0;
    this.metrics = { draws: 0, cacheDraws: 0, spriteBuilds: 0, tailBuilds: 0, tailDraws: 0, birthAnimations: 0, deathAnimations: 0, borderTriangles: 0 };
  }

  beginFrame() {
    const m = this.metrics;
    m.draws = m.cacheDraws = m.tailBuilds = m.tailDraws = m.birthAnimations = m.deathAnimations = m.borderTriangles = 0;
    m.spriteBuilds = this.pendingSpriteBuilds; this.pendingSpriteBuilds = 0;
  }

  clearVariants() {
    this.clearAtlases();
    for (const surface of this.variantSurfaces) { surface.canvas.width = surface.canvas.height = 0; }
    this.variantSurfaces.length = 0; this.variants.length = 0; this.variantPixels = 0;
    this.normalLevels.length = 0;
    this.clearTails();
  }

  clearAtlases() {
    for (const page of this.atlasPages) {
      if (page.surface) page.surface.canvas.width = page.surface.canvas.height = 0;
      else page.image.close?.();
    }
    this.atlasPages.length = 0; this.atlasPixels = 0; this.atlasSprites = new WeakMap();
  }

  /** Anatomical sprites share a few immutable texture sources, rather than
   * forcing the GPU to snapshot a separate mutable canvas for every design. */
  prepareAtlases() {
    if (this.options.tailProfile !== 'anatomical') return;
    const unique = new Set();
    for (const levels of [this.normalLevels, ...this.variants])
      for (const level of levels) {
        for (const image of [level.image, level.tail]) if (image) unique.add(image);
        if (level.animation) for (const frames of Object.values(level.animation))
          for (const frame of frames) unique.add(frame.image);
      }
    const sprites = [...unique].map(image => ({ image, width: image.width, height: image.height }));
    sprites.sort((a, b) => b.height - a.height || b.width - a.width);
    const area = sprites.reduce((sum, sprite) => sum + (sprite.width + 2) * (sprite.height + 2), 0);
    let width = 256;
    while (width < 2048 && width < Math.max(Math.sqrt(area), ...sprites.map(sprite => sprite.width + 2))) width *= 2;
    const pages = []; let page = { sprites: [], x: 0, y: 0, rowHeight: 0, height: 0 };
    for (const sprite of sprites) {
      const w = sprite.width + 2, h = sprite.height + 2;
      if (!sprite.width || !sprite.height || w > width || h > 2048) continue;
      if (page.x + w > width) { page.y += page.rowHeight; page.x = 0; page.rowHeight = 0; }
      if (page.y + h > 2048) { pages.push(page); page = { sprites: [], x: 0, y: 0, rowHeight: 0, height: 0 }; }
      sprite.x = page.x + 1; sprite.y = page.y + 1; page.sprites.push(sprite);
      page.x += w; page.rowHeight = Math.max(page.rowHeight, h); page.height = page.y + page.rowHeight;
    }
    if (page.sprites.length) pages.push(page);
    for (const layout of pages) {
      if (this.atlasPixels + width * layout.height > this.maximumAtlasPixels) continue;
      let surface;
      if (typeof OffscreenCanvas === 'function') {
        try {
          const canvas = new OffscreenCanvas(width, layout.height), ctx = canvas.getContext('2d', { alpha: true });
          if (ctx) surface = { canvas, ctx };
        } catch { /* A shared regular canvas remains valid on older WebViews. */ }
      }
      surface ??= this.createSurface(width, layout.height);
      for (const sprite of layout.sprites) surface.ctx.drawImage(sprite.image, sprite.x, sprite.y);
      let image = surface.canvas, retained = surface;
      if (typeof surface.canvas.transferToImageBitmap === 'function') {
        try {
          image = surface.canvas.transferToImageBitmap(); retained = null;
          surface.canvas.width = surface.canvas.height = 0;
        } catch { /* Keep the shared canvas if immutable transfer is unavailable. */ }
      }
      this.atlasPages.push({ image, surface: retained }); this.atlasPixels += width * layout.height; this.totalAtlasBuilds++;
      for (const sprite of layout.sprites) this.atlasSprites.set(sprite.image,
        { canvas: image, sx: sprite.x, sy: sprite.y, sw: sprite.width, sh: sprite.height });
    }
    // Palette canvases have been copied at their original resolution. Keep
    // their logical identities as weak lookup keys, without duplicate buffers.
    this.variantSurfaces = this.variantSurfaces.filter(surface => {
      if (!this.atlasSprites.has(surface.canvas)) return true;
      this.variantPixels -= surface.canvas.width * surface.canvas.height;
      surface.canvas.width = surface.canvas.height = 0; return false;
    });
  }

  clearTails() {
    for (const entry of this.tailCache.values()) if (entry.surface) entry.surface.canvas.width = entry.surface.canvas.height = 0;
    this.tailCache.clear(); this.tailPixels = 0; this.tailSimulation = null;
  }

  sourcePixels(image, retain = true) {
    let source = this.pixelSources.get(image);
    if (!source) {
      const [width, height] = imageSize(image);
      const surface = this.createSurface(width, height, true, true);
      surface.ctx.drawImage(image, 0, 0);
      source = surface.ctx.getImageData(0, 0, width, height);
      surface.canvas.width = surface.canvas.height = 0;
      if (retain) {
        this.pixelSources.set(image, source);
        this.sourcePixelBytes += source.data.byteLength;
      }
    }
    return source;
  }

  /** One registered visible union for the entire design, including every state.
   * Its smallest pose's short axis sets one uniform scale, so no pose is smaller
   * than the contact diameter. Larger poses and tails may extend beyond it.
   * Store geometry only: normal-mode scans
   * do not retain another RGBA copy, while palettes reuse their tinting cache. */
  bodyFit(level) {
    if (this.options.spriteFit !== 'cover') return null;
    let fit = this.bodyFits.get(level);
    if (fit) return fit;
    const images = new Set([level.image]);
    if (level.animation) for (const frames of Object.values(level.animation))
      for (const frame of frames) images.add(frame.image);
    const [width, height] = imageSize(level.image);
    let left = 1, top = 1, right = 0, bottom = 0, minFrameShortSide = Infinity;
    let visibleLeft = 1, visibleTop = 1, visibleRight = 0, visibleBottom = 0;
    for (const image of images) {
      // Existing cached tint pixels are reused; a normal-only scan is ephemeral.
      const source = this.sourcePixels(image, false), w = source.width, h = source.height;
      let minX = w, minY = h, maxX = -1, maxY = -1;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (source.data[(y * w + x) * 4 + 3] > 8) {
        minX = Math.min(minX, x); minY = Math.min(minY, y);
        maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      }
      if (maxX < 0) continue;
      minFrameShortSide = Math.min(minFrameShortSide,
        (maxX - minX + 1) / w * width, (maxY - minY + 1) / h * height);
      visibleLeft = Math.min(visibleLeft, minX / w); visibleTop = Math.min(visibleTop, minY / h);
      visibleRight = Math.max(visibleRight, (maxX + 1) / w); visibleBottom = Math.max(visibleBottom, (maxY + 1) / h);
      // At most one source pixel protects the antialiased silhouette.
      left = Math.min(left, Math.max(0, minX - 1) / w);
      top = Math.min(top, Math.max(0, minY - 1) / h);
      right = Math.max(right, Math.min(w, maxX + 2) / w);
      bottom = Math.max(bottom, Math.min(h, maxY + 2) / h);
    }
    if (!(right > left && bottom > top)) {
      left = top = visibleLeft = visibleTop = 0; right = bottom = visibleRight = visibleBottom = 1;
    }
    const x0 = left * width, y0 = top * height, x1 = right * width, y1 = bottom * height;
    const unionShortSide = Math.min(x1 - x0, y1 - y0);
    if (!Number.isFinite(minFrameShortSide)) minFrameShortSide = unionShortSide;
    const scale = 2 / minFrameShortSide;
    fit = Object.freeze({ left: this.options.spriteAnchor === 'front' ? 1 - visibleRight * width * scale : -(x0 + x1) * scale / 2,
      top: -(y0 + y1) * scale / 2, width: width * scale, height: height * scale,
      minFrameShortSide, unionShortSide,
      bounds: Object.freeze([left, top, right, bottom]),
      visibleBounds: Object.freeze([visibleLeft, visibleTop, visibleRight, visibleBottom]) });
    this.bodyFits.set(level, fit);
    return fit;
  }

  /** Keep every animated frame recolorable within the shared variant budget.
   * Static bodies and tails retain their existing resolution and allocation. */
  animationVariantSide(count) {
    if (!count) return 192;
    const pixels = (image, side) => {
      const [width, height] = imageSize(image);
      const scale = Math.min(1, side / Math.max(width, height));
      return Math.max(1, Math.round(width * scale)) * Math.max(1, Math.round(height * scale));
    };
    const animated = [], rotatedTails = new Set();
    let reserved = 0;
    for (const level of this.mod.levels) {
      if (level.animation) {
        const unique = new Set(Object.values(level.animation).flat().map(frame => frame.image));
        animated.push(...unique);
      } else reserved += count * pixels(level.image, 192);
      if (level.tail) {
        reserved += count * pixels(level.tail, 128);
        if (this.options.tailDirection === 'top-bottom') rotatedTails.add(level.tail);
      }
    }
    if (!animated.length) return 192;
    for (const tail of rotatedTails) reserved += pixels(tail, 128);
    const fits = side => reserved + count * animated.reduce((sum, image) => sum + pixels(image, side), 0) <= this.maximumVariantPixels;
    let low = 1, high = 192;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (fits(middle)) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  tint(image, mask, rotation, brightness, tail = false, maxSide = 192) {
    if (!image) return null;
    const [width, height] = imageSize(image);
    const factor = Math.min(1, (tail ? 128 : maxSide) / Math.max(width, height));
    const w = Math.max(1, Math.round(width * factor)), h = Math.max(1, Math.round(height * factor));
    if (this.variantPixels + w * h > this.maximumVariantPixels) return image;
    const source = this.sourcePixels(image);
    let maskData = null;
    if (mask && mask.width === width && mask.height === height) maskData = this.sourcePixels(mask).data;
    else if (mask) {
      const surface = this.createSurface(width, height, true, true);
      surface.ctx.drawImage(mask, 0, 0, width, height);
      maskData = surface.ctx.getImageData(0, 0, width, height).data;
      surface.canvas.width = surface.canvas.height = 0;
    }
    const intermediate = this.createSurface(width, height, true, true);
    const data = intermediate.ctx.createImageData(width, height);
    data.data.set(hueRotatePixels(source.data, maskData, rotation, brightness));
    intermediate.ctx.putImageData(data, 0, 0);
    const vertical = tail && this.options.tailDirection === 'top-bottom';
    const surface = this.createSurface(vertical ? h : w, vertical ? w : h);
    if (vertical) { surface.ctx.translate(0, w); surface.ctx.rotate(-Math.PI / 2); }
    surface.ctx.drawImage(intermediate.canvas, 0, 0, w, h);
    intermediate.canvas.width = intermediate.canvas.height = 0;
    this.variantSurfaces.push(surface); this.variantPixels += w * h;
    this.pendingSpriteBuilds++; this.totalSpriteBuilds++;
    return surface.canvas;
  }

  prepare(settings) {
    const count = settings.factionMode ? clamp(settings.factionCount || 2, 2, 8) : 0;
    const key = count ? `${count}:${Array.from({ length: count }, (_, id) => factionBaseColor(id, settings)).join(',')}` : 'normal';
    if (key === this.variantKey) return;
    this.clearVariants(); this.variantKey = key;
    const animatedSide = this.animationVariantSide(count);
    const rotated = new WeakMap();
    for (const source of this.mod.levels) {
      let tail = source.tail;
      if (tail && this.options.tailDirection === 'top-bottom') {
        let normalized = rotated.get(tail);
        if (!normalized) { normalized = this.tint(tail, null, 0, 1, true); rotated.set(tail, normalized); }
        tail = normalized;
      }
      this.normalLevels.push({ image: source.image, mask: source.mask, tail, animation: source.animation });
    }
    for (let faction = 0; faction < count; faction++) {
      const hue = colorHue(factionBaseColor(faction, settings));
      const levels = [];
      for (let level = 0; level < 10; level++) {
        const source = this.mod.levels[level];
        const rotation = hue - (source.factionBaseHue ?? this.options.factionBaseHue ?? 210);
        const brightness = 0.65 + level * 0.035;
        // Shared frame identities (including a reused movement/state row) are
        // tinted once for this level/faction; drawing never creates variants.
        let animation;
        if (source.animation) {
          animation = {}; const tinted = new Map();
          for (const [state, frames] of Object.entries(source.animation)) animation[state] = frames.map(frame => {
            let result = tinted.get(frame.image);
            if (!result) {
              result = { image: this.tint(frame.image, frame.mask, rotation, brightness, false, animatedSide) };
              tinted.set(frame.image, result);
            }
            return result;
          });
        }
        levels.push({ image: animation ? animation.movement[0].image : this.tint(source.image, source.mask, rotation, brightness),
          animation, tail: this.tint(source.tail, null, rotation, brightness, true) });
      }
      this.variants.push(levels);
    }
    for (let index = 0; index < this.mod.levels.length; index++) {
      const fit = this.bodyFit(this.mod.levels[index]);
      this.normalLevels[index].fit = fit;
      for (const levels of this.variants) levels[index].fit = fit;
    }
    this.prepareAtlases();
  }

  level(cell, settings) {
    const index = levelIndex(cell.level);
    if (settings.factionMode && Number.isInteger(cell.factionId))
      return this.variants[cell.factionId]?.[index] || this.normalLevels[index];
    return this.normalLevels[index];
  }

  drawPlayground(ctx, width, height) {
    const image = this.mod.terrain.playground;
    if (!image) return 0;
    return this.fillTile(ctx, image, width, height, 0x706c6179);
  }

  fillTile(ctx, image, width, height, salt = 0, bounds = null) {
    if (image.tiles) {
      const tiles = image.tiles;
      let tileWidth = Math.max(1, this.options.tileSize || 128);
      let tileHeight = tileWidth * tiles[0].height / tiles[0].width;
      // Extremely thin frames can otherwise require millions of cold draws.
      // Enlarge both axes together so the source aspect and complete coverage
      // survive, with one consistent grid for every polygon in the viewport.
      let placements = Math.ceil(width / tileWidth) * Math.ceil(height / tileHeight);
      while (placements > MAX_SURFACE_TILES) {
        const scale = Math.max(1.01, Math.sqrt(placements / MAX_SURFACE_TILES));
        tileWidth *= scale; tileHeight *= scale;
        placements = Math.ceil(width / tileWidth) * Math.ceil(height / tileHeight);
      }
      let cumulative = this.tileWeights.get(image);
      if (!cumulative) {
        let sum = 0;
        cumulative = image.weights.map(weight => sum += weight);
        cumulative = cumulative.map(weight => weight / sum);
        this.tileWeights.set(image, cumulative);
      }
      const firstColumn = Math.floor(Math.max(0, bounds?.minX ?? 0) / tileWidth);
      const firstRow = Math.floor(Math.max(0, bounds?.minY ?? 0) / tileHeight);
      const endColumn = Math.ceil(Math.min(width, bounds?.maxX ?? width) / tileWidth);
      const endRow = Math.ceil(Math.min(height, bounds?.maxY ?? height) / tileHeight);
      let draws = 0;
      for (let row = firstRow; row < endRow; row++) for (let column = firstColumn; column < endColumn; column++) {
        const sample = tileRandom(column, row, this.tileSeed ^ salt);
        let index = 0;
        while (index < tiles.length - 1 && sample >= cumulative[index]) index++;
        ctx.drawImage(tiles[index], column * tileWidth, row * tileHeight, tileWidth, tileHeight); draws++;
      }
      return draws;
    }
    const scale = Math.max(1, this.options.tileSize || 128) / image.width;
    const pattern = ctx.createPattern(image, 'repeat');
    if (!pattern) return 0;
    ctx.save(); ctx.scale(scale, scale); ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, width / scale, height / scale); ctx.restore();
    return 1;
  }

  drawTerrain(ctx, environment, width, height, opacity = 1) {
    const image = this.mod.terrain.filler;
    if (!image) return 0;
    let draws = 0;
    for (const obstacle of environment?.obstacles || []) {
      const points = obstacle.points;
      if (!points || points.length < 3) continue;
      const bounds = image.tiles ? { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity } : null;
      if (bounds) for (const point of points) {
        bounds.minX = Math.min(bounds.minX, point.x); bounds.minY = Math.min(bounds.minY, point.y);
        bounds.maxX = Math.max(bounds.maxX, point.x); bounds.maxY = Math.max(bounds.maxY, point.y);
      }
      ctx.save(); ctx.globalAlpha = opacity; ctx.beginPath(); ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
      ctx.closePath(); ctx.clip(); draws += this.fillTile(ctx, image, width, height, 0x6c616e64, bounds); ctx.restore();
    }
    return draws;
  }

  drawBorders(ctx, environment, width, height, opacity = 1) {
    const image = this.mod.terrain.border, border = this.options.borderWidth || 0;
    if (!image || !border) return 0;
    let draws = 0;
    ctx.save(); ctx.globalAlpha = opacity;
    const repeat = Math.max(1, border * image.width / image.height);
    const half = border / 2;
    for (const obstacle of environment?.obstacles || []) {
      const points = obstacle.points, count = points?.length || 0;
      if (count < 3) continue;
      const normals = new Float64Array(count * 2), miters = new Float64Array(count * 2);
      let area = 0;
      for (let i = 0; i < count; i++) {
        const a = points[i], b = points[(i + 1) % count]; area += a.x * b.y - b.x * a.y;
      }
      const sign = area >= 0 ? 1 : -1;
      for (let i = 0; i < count; i++) {
        const a = points[i], b = points[(i + 1) % count], length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        normals[i * 2] = -(b.y - a.y) / length * sign;
        normals[i * 2 + 1] = (b.x - a.x) / length * sign;
      }
      for (let i = 0; i < count; i++) {
        const before = (i + count - 1) % count;
        let x = normals[before * 2] + normals[i * 2], y = normals[before * 2 + 1] + normals[i * 2 + 1];
        const length = Math.hypot(x, y) || 1; x /= length; y /= length;
        const extent = Math.min(half * 2, half / Math.max(0.25, x * normals[i * 2] + y * normals[i * 2 + 1]));
        miters[i * 2] = x * extent; miters[i * 2 + 1] = y * extent;
      }
      let arc = 0;
      for (let i = 0; i < count && draws < 8192; i++) {
        const j = (i + 1) % count, a = points[i], b = points[j];
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        if (!length) continue;
        // Shores can meet the viewport edge. Omit only the outer perimeter,
        // leaving those shore segments to the canvas's ordinary clipping.
        const outside = a.x <= 0 && b.x <= 0 || a.x >= width && b.x >= width ||
          a.y <= 0 && b.y <= 0 || a.y >= height && b.y >= height;
        if (obstacle.kind === 'border' && outside) { arc += length; continue; }
        let distance = 0;
        while (distance < length - 1e-7 && draws < 8192) {
          const phase = ((arc + distance) % repeat + repeat) % repeat;
          const span = Math.min(length - distance, repeat - phase, 32);
          if (span < 1e-7) { distance += 1e-6; continue; }
          const t0 = distance / length, t1 = (distance + span) / length;
          const x0 = a.x + (b.x - a.x) * t0, y0 = a.y + (b.y - a.y) * t0;
          const x1 = a.x + (b.x - a.x) * t1, y1 = a.y + (b.y - a.y) * t1;
          const n0x = miters[i * 2] + (miters[j * 2] - miters[i * 2]) * t0;
          const n0y = miters[i * 2 + 1] + (miters[j * 2 + 1] - miters[i * 2 + 1]) * t0;
          const n1x = miters[i * 2] + (miters[j * 2] - miters[i * 2]) * t1;
          const n1y = miters[i * 2 + 1] + (miters[j * 2 + 1] - miters[i * 2 + 1]) * t1;
          draws += texturedQuad(ctx, image, phase / repeat * image.width, (phase + span) / repeat * image.width,
            x0 + n0x, y0 + n0y, x1 + n1x, y1 + n1y, x1 - n1x, y1 - n1y, x0 - n0x, y0 - n0y);
          distance += span;
        }
        arc += length;
      }
    }
    this.metrics.borderTriangles += draws;
    ctx.restore();
    return draws;
  }

  drawHeads(ctx, cells, time, settings, width, dpr) {
    const horizontal = this.options.orientation === 'left-right';
    const passes = horizontal ? 2 : 1;
    ctx.globalAlpha = settings.cellOpacity;
    for (let pass = 0; pass < passes; pass++) {
      if (horizontal) ctx.setTransform(pass ? -dpr : dpr, 0, 0, dpr, pass ? width * dpr : 0, 0);
      for (const cell of cells) {
        if (horizontal && (Math.cos(cell.angle) < 0 ? 1 : 0) !== pass) continue;
        const level = this.level(cell, settings), image = bodyFrame(level, cell, time).image;
        const frame = animationFrame(cell, time, settings), scale = frame < 0 ? 1 : GROWTH[frame];
        const radius = cell.radius * scale;
        const fit = level.fit, leftOffset = fit ? fit.left * radius : -radius;
        const topOffset = fit ? fit.top * radius : -radius;
        const bodyWidth = fit ? fit.width * radius : radius * 2;
        const bodyHeight = fit ? fit.height * radius : radius * 2;
        const x = cell.x + (frame < 0 ? 0 : JITTER_X[frame] * cell.radius);
        const y = cell.y + (frame < 0 ? 0 : JITTER_Y[frame] * cell.radius);
        const atlas = this.options.tailProfile === 'anatomical' ? this.atlasSprites.get(image) : null;
        if (horizontal) {
          const left = (pass ? width - x : x) + leftOffset;
          if (atlas) ctx.drawImage(atlas.canvas, atlas.sx, atlas.sy, atlas.sw, atlas.sh, left, y + topOffset, bodyWidth, bodyHeight);
          else ctx.drawImage(image, left, y + topOffset, bodyWidth, bodyHeight);
        }
        else {
          const c = Math.cos(cell.angle), s = Math.sin(cell.angle);
          ctx.setTransform(c * dpr, s * dpr, -s * dpr, c * dpr, x * dpr, y * dpr);
          if (atlas) ctx.drawImage(atlas.canvas, atlas.sx, atlas.sy, atlas.sw, atlas.sh, leftOffset, topOffset, bodyWidth, bodyHeight);
          else ctx.drawImage(image, leftOffset, topOffset, bodyWidth, bodyHeight);
        }
        this.metrics.draws++;
        if (frame >= 0) this.metrics.birthAnimations++;
      }
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.globalAlpha = 1;
    if (this.mod.birth && settings.showLifeAnimations !== false) {
      for (const cell of cells) {
        const age = time - cell.bornAt, duration = Math.max(0.1, settings.birthAnimationDuration || 1);
        if (age >= 0 && age < duration)
          this.drawEffect(ctx, this.mod.birth, cell, age / duration, cell.radius * 2.5, dpr);
      }
    }
  }

  drawEffect(ctx, animation, cell, progress, diameter, dpr) {
    const frame = Math.min(animation.frames - 1, Math.floor(progress * animation.frames));
    const horizontal = this.options.orientation === 'left-right';
    const flip = horizontal && Math.cos(cell.angle) < 0 ? -1 : 1;
    const c = horizontal ? flip : Math.cos(cell.angle), s = horizontal ? 0 : Math.sin(cell.angle);
    ctx.setTransform(c * dpr, s * dpr, -s * dpr, horizontal ? dpr : c * dpr, cell.x * dpr, cell.y * dpr);
    ctx.globalAlpha = 1 - progress;
    ctx.drawImage(animation.canvas, frame * animation.frameWidth, 0, animation.frameWidth, animation.frameHeight,
      -diameter / 2, -diameter / 2, diameter, diameter);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.globalAlpha = 1;
    this.metrics.draws++;
  }

  drawDeaths(ctx, simulation, settings, profile, dpr) {
    if (!this.mod.death || this.options.explosion === false || settings.showLifeAnimations === false) return;
    const events = simulation.deathEvents, count = events?.length || 0;
    const max = profile.name === 'low' ? 20 : profile.name === 'medium' ? 32 : 48;
    const duration = Math.max(0.1, settings.deathAnimationDuration || 0.8);
    for (let i = count - 1; i >= Math.max(0, count - max); i--) {
      const event = events.at(i), age = simulation.time - event.diedAt;
      if (age >= duration) break;
      if (age < 0) continue;
      this.drawEffect(ctx, this.mod.death, event, age / duration, event.radius * 3, dpr);
      this.metrics.deathAnimations++;
    }
  }

  rebuildTail(entry, cell, image, geometry, settings, profile, dpr, population, nowMs) {
    const count = geometry.sample(cell, profile.name === 'low' ? 4 : profile.name === 'medium' ? 5 : 7).count;
    if (count < 2) { entry.empty = true; return; }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const half = cell.radius * settings.tailWidth;
    for (let i = 0; i < count; i++) {
      minX = Math.min(minX, geometry.x[i] - half); minY = Math.min(minY, geometry.y[i] - half);
      maxX = Math.max(maxX, geometry.x[i] + half); maxY = Math.max(maxY, geometry.y[i] + half);
    }
    const logicalWidth = Math.max(1, maxX - minX), logicalHeight = Math.max(1, maxY - minY);
    const budget = Math.max(1, Math.floor(this.maximumTailPixels / Math.max(1, population)));
    const scale = Math.min(dpr, Math.sqrt(budget / (logicalWidth * logicalHeight)), 1024 / Math.max(logicalWidth, logicalHeight));
    const w = Math.max(1, Math.floor(logicalWidth * scale)), h = Math.max(1, Math.floor(logicalHeight * scale));
    if (entry.surface) this.tailPixels -= entry.surface.canvas.width * entry.surface.canvas.height;
    for (const [cachedCell, other] of this.tailCache) {
      if (this.tailPixels + w * h <= this.maximumTailPixels) break;
      if (other === entry || !other.surface) continue;
      this.tailPixels -= other.surface.canvas.width * other.surface.canvas.height;
      other.surface.canvas.width = other.surface.canvas.height = 0;
      this.tailCache.delete(cachedCell);
    }
    if (!entry.surface) entry.surface = this.createSurface(w, h);
    const surface = entry.surface; surface.canvas.width = w; surface.canvas.height = h; this.tailPixels += w * h;
    surface.ctx.setTransform(w / logicalWidth, 0, 0, h / logicalHeight, -minX * w / logicalWidth, -minY * h / logicalHeight);
    surface.ctx.globalAlpha = 1;
    for (let i = 0; i < count - 1; i++) {
      const a = clamp(geometry.age[i], 0, 1), b = clamp(geometry.age[i + 1], 0, 1);
      const wa = half * (1 - a), wb = half * (1 - b);
      this.metrics.cacheDraws += texturedQuad(surface.ctx, image, a * image.width, Math.max(a * image.width + 1e-5, b * image.width),
        geometry.x[i] + geometry.normalX[i] * wa, geometry.y[i] + geometry.normalY[i] * wa,
        geometry.x[i + 1] + geometry.normalX[i + 1] * wb, geometry.y[i + 1] + geometry.normalY[i + 1] * wb,
        geometry.x[i + 1] - geometry.normalX[i + 1] * wb, geometry.y[i + 1] - geometry.normalY[i + 1] * wb,
        geometry.x[i] - geometry.normalX[i] * wa, geometry.y[i] - geometry.normalY[i] * wa);
    }
    entry.minX = minX; entry.minY = minY; entry.width = logicalWidth; entry.height = logicalHeight;
    entry.rootX = geometry.x[0]; entry.rootY = geometry.y[0]; entry.age = geometry.age[0];
    entry.x = cell.x; entry.y = cell.y; entry.version = cell.tail.version; entry.history = cell.tail;
    entry.image = image; entry.radius = cell.radius; entry.tailWidth = settings.tailWidth; entry.profile = profile.name;
    entry.dpr = dpr; entry.distanceLimit = cell.tail.distanceLimit;
    entry.nextBuildAt = nowMs + (profile.name === 'low' ? 200 : profile.name === 'medium' ? 100 : 67);
    entry.empty = false; this.metrics.tailBuilds++;
  }

  tailImage(cell, settings) {
    return this.level(cell, settings).tail;
  }

  /** Two arc-distance samples, with a render-only suffix before history fills. */
  anatomicalPath(cell, entry, near, far) {
    let x = cell.x, y = cell.y, distance = 0;
    let backX = entry.seedBackX, backY = entry.seedBackY, foundNear = false;
    const history = cell.tail, count = history?.length || 0;
    for (let i = 0; i < count; i++) {
      const point = history.at ? history.at(i) : history[i];
      if (!point || !Number.isFinite(point.x + point.y)) continue;
      const dx = point.x - x, dy = point.y - y, span = Math.hypot(dx, dy);
      if (span < 1e-8) continue;
      backX = dx / span; backY = dy / span;
      if (!foundNear && near <= distance + span) {
        const fraction = Math.max(0, near - distance) / span;
        entry.finRootX = x + dx * fraction; entry.finRootY = y + dy * fraction; foundNear = true;
      }
      if (far <= distance + span) {
        const fraction = Math.max(0, far - distance) / span;
        entry.tipX = x + dx * fraction; entry.tipY = y + dy * fraction;
        return;
      }
      distance += span; x = point.x; y = point.y;
    }
    // Newborns and blocked swimmers still have their complete fin. Actual
    // traveled samples replace this suffix without consuming simulation RNG.
    if (!foundNear) {
      entry.finRootX = x + backX * (near - distance);
      entry.finRootY = y + backY * (near - distance);
    }
    entry.tipX = x + backX * Math.max(0, far - distance);
    entry.tipY = y + backY * Math.max(0, far - distance);
  }

  anatomicalSpan(ctx, image, from, to, x, y, endX, endY, halfWidth, dpr, handedness) {
    const dx = endX - x, dy = endY - y, length = Math.hypot(dx, dy);
    if (length < 1e-7 || !(halfWidth > 0)) return;
    const c = dx / length, s = dy / length;
    // Anatomical sources are mirrored horizontally from head-right artwork:
    // U points rearward, while V keeps the original dorsal/ventral direction.
    ctx.setTransform(c * dpr, s * dpr, s * handedness * dpr, -c * handedness * dpr, x * dpr, y * dpr);
    const atlas = this.atlasSprites.get(image);
    if (atlas) ctx.drawImage(atlas.canvas, atlas.sx + from * atlas.sw, atlas.sy, (to - from) * atlas.sw, atlas.sh,
      0, -halfWidth, length, halfWidth * 2);
    else ctx.drawImage(image, from * image.width, 0, (to - from) * image.width, image.height,
      0, -halfWidth, length, halfWidth * 2);
    this.metrics.draws++; this.metrics.tailDraws++;
  }

  drawAnatomicalTail(ctx, cell, image, entry, time, settings, dpr) {
    const radius = cell.radius, rootOffset = radius * 0.85;
    const limit = Number.isFinite(cell.tail?.distanceLimit) ? cell.tail.distanceLimit
      : Math.max(0, Math.min(settings.maxTailLength, settings.tailLength + (cell.eaten || 0) * settings.tailPerMeal) - 1) * radius * 46 / (60 * 7);
    const length = Math.max(0, limit - rootOffset);
    if (!(length > 1e-6 && settings.tailWidth > 0)) return;
    const horizontal = this.options.orientation === 'left-right';
    const c = horizontal ? (Math.cos(cell.angle) < 0 ? -1 : 1) : Math.cos(cell.angle);
    const s = horizontal ? 0 : Math.sin(cell.angle), handedness = horizontal ? c : 1;
    if (entry.anatomicalHistory !== cell.tail || entry.radius !== radius) {
      entry.anatomicalHistory = cell.tail; entry.radius = radius;
      entry.seedBackX = -c; entry.seedBackY = -s;
    }
    this.anatomicalPath(cell, entry, rootOffset + length * 0.25, rootOffset + length);
    const frame = animationFrame(cell, time, settings), growth = frame < 0 ? 1 : GROWTH[frame];
    const jitterX = frame < 0 ? 0 : JITTER_X[frame] * radius;
    const jitterY = frame < 0 ? 0 : JITTER_Y[frame] * radius;
    const x = cell.x + jitterX, y = cell.y + jitterY, halfWidth = radius * settings.tailWidth * growth;
    const rootX = x - c * rootOffset * growth, rootY = y - s * rootOffset * growth;
    const finX = x + (entry.finRootX - cell.x) * growth, finY = y + (entry.finRootY - cell.y) * growth;
    const tipX = x + (entry.tipX - cell.x) * growth, tipY = y + (entry.tipY - cell.y) * growth;
    ctx.globalAlpha = settings.tailOpacity;
    // The terminal fan follows traveled positions, independent of head-only
    // rotation. A narrow source stem joins the current body rear to that fan.
    // Source alpha supplies the outline: no taper, age fade, mesh or live bake.
    this.anatomicalSpan(ctx, image, 0.25, 1, finX, finY, tipX, tipY, halfWidth, dpr, handedness);
    this.anatomicalSpan(ctx, image, 0, 0.25, rootX, rootY, finX, finY, halfWidth, dpr, handedness);
  }

  drawTails(ctx, simulation, settings, profile, nowMs, geometry, dpr) {
    if (!(settings.tailOpacity > 0)) return;
    const anatomical = this.options.tailProfile === 'anatomical';
    if (this.tailSimulation !== simulation || simulation.time < (this.tailTime ?? -Infinity)) this.clearTails();
    this.tailSimulation = simulation; this.tailTime = simulation.time; this.tailSerial++;
    for (const cell of simulation.cells) {
      const image = this.tailImage(cell, settings);
      if (!image || (!anatomical && animationFrame(cell, simulation.time, settings) >= 0)) continue;
      let entry = this.tailCache.get(cell);
      if (!entry) { entry = {}; this.tailCache.set(cell, entry); }
      entry.serial = this.tailSerial;
      if (anatomical) {
        this.drawAnatomicalTail(ctx, cell, image, entry, simulation.time, settings, dpr);
        continue;
      }
      const changed = entry.history !== cell.tail || entry.image !== image || entry.radius !== cell.radius || entry.tailWidth !== settings.tailWidth || entry.profile !== profile.name || entry.dpr !== dpr || entry.distanceLimit !== cell.tail.distanceLimit;
      const moved = entry.version !== cell.tail.version || entry.x !== cell.x || entry.y !== cell.y;
      if (changed || (moved && nowMs >= (entry.nextBuildAt || 0)))
        this.rebuildTail(entry, cell, image, geometry, settings, profile, dpr, simulation.cells.length, nowMs);
      if (entry.empty || !entry.surface) continue;
      ctx.globalAlpha = settings.tailOpacity;
      ctx.drawImage(entry.surface.canvas, entry.minX, entry.minY, entry.width, entry.height);
      this.metrics.draws++; this.metrics.tailDraws++;
      const dx = cell.x - entry.rootX, dy = cell.y - entry.rootY, length = Math.hypot(dx, dy);
      if (length > cell.radius && entry.age > 0) {
        const x = cell.x - dx / length * cell.radius, y = cell.y - dy / length * cell.radius;
        const nx = -dy / length * cell.radius * settings.tailWidth, ny = dx / length * cell.radius * settings.tailWidth;
        texturedQuad(ctx, image, 0, Math.max(1e-5, entry.age * image.width),
          x + nx, y + ny, entry.rootX + nx * (1 - entry.age), entry.rootY + ny * (1 - entry.age),
          entry.rootX - nx * (1 - entry.age), entry.rootY - ny * (1 - entry.age), x - nx, y - ny);
        this.metrics.draws += 2; this.metrics.tailDraws += 2;
      }
    }
    for (const [cell, entry] of this.tailCache) if (entry.serial !== this.tailSerial) {
      if (entry.surface) { this.tailPixels -= entry.surface.canvas.width * entry.surface.canvas.height; entry.surface.canvas.width = entry.surface.canvas.height = 0; }
      this.tailCache.delete(cell);
    }
    if (anatomical) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
  }

  get bytes() { return (this.mod.pixelBytes || 0) + this.sourcePixelBytes + (this.variantPixels + this.tailPixels + this.atlasPixels) * 4; }

  dispose() { this.clearVariants(); this.pixelSources = new WeakMap(); this.bodyFits = new WeakMap(); this.sourcePixelBytes = 0; }
}
