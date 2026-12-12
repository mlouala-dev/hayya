#!/usr/bin/env node
/** Prepare retained candy artwork, selective masks and two standalone Sugarwild archives. */
import { readFile, writeFile, mkdir, copyFile, readdir, access, rm } from 'node:fs/promises';
import { resolve, dirname, sep, extname } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { packModFolder } from './pack-mod.mjs';
import { MOD_LIMITS, normalizeModManifest } from '../web/mods.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const modRoot = resolve(root, 'mods/sugarwild'), sourceRoot = resolve(modRoot, 'source');
const rank = level => String(level).padStart(2, '0');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const SUGARWILD_NAMES = ['Mallowdrop', 'Jellybud', 'Waferpip', 'Licorice Scout', 'Shellbun', 'Sugarbell', 'Licorice Loper', 'Waferdrake', 'Sugar Regent', 'Candy Sovereign'];
export const SUGARWILD_BUDGET = Object.freeze({
  bodiesAndMasks: 10 * 8 * 192 * 192 * 4 * 2,
  terrain: 2 * 320 * 320 * 4,
  icing: 512 * 64 * 4,
  effects: 2 * 4 * 128 * 128 * 4,
  animatedTotal: 25067520,
  staticTotal: 4423680,
  maximum: MOD_LIMITS.preparedPixelBytes,
});

export function createSugarwildIndex() {
  return {
    creatures: Array.from({ length: 10 }, (_, index) => ({ level: index + 1, name: SUGARWILD_NAMES[index], path: `level-${rank(index + 1)}-sheet.png`, columns: 4, rows: 2 })),
    terrain: { biscuit: { path: 'biscuit.png' }, chocolate: { path: 'chocolate.png' }, icing: { path: 'icing-strip.png' } },
    effects: { birth: { path: 'birth.png', frames: 4, columns: 4, rows: 1 }, death: { path: 'death.png', frames: 4, columns: 4, rows: 1 } },
    mask: { baseHue: 330, innerHueDistance: 14, outerHueDistance: 28, saturationStart: 0.25, saturationFull: 0.55, valueStart: 0.1, valueFull: 0.24 },
  };
}

export function createSugarwildManifests() {
  const common = {
    format: 'hayya-mod', version: '1.0.1', author: 'Hayya',
    description: 'Jelly-hearted candy creatures explore a quiet biscuit field between chocolate islands edged with ivory icing.',
    assets: {
      terrain: { filler: 'assets/terrain/chocolate.png', border: 'assets/terrain/icing.png', playground: 'assets/terrain/biscuit.png' },
      cells: [],
      birth: { image: 'assets/effects/birth.png', frames: 4, columns: 4, rows: 1 },
      death: { image: 'assets/effects/death.png', frames: 4, columns: 4, rows: 1 },
    },
    options: { spriteFit: 'cover', spriteAnchor: 'front', tileSize: 512, borderWidth: 12, orientation: 'left-right', tailProfile: 'trail', tailDirection: 'left-right',
      factionBaseHue: 330, explosion: true, birthEcho: false },
    settings: { colorMode: 'dark', backgroundColor: '#ead6ac', lightBackgroundColor: '#f3e2bc',
      baseRadius: 24, radiusGrowth: 1.1, cellOpacity: 1, tailOpacity: 0, glowRadius: 0, glowIntensity: 0,
      gridOpacity: 0, vignette: 0.06, islandOpacity: 1, showCellBlobs: false, showBirthEchoes: false,
      walkableInnerShadow: 0.08, terrainInnerShadow: 0.12, sceneGradient: 0.04,
      sceneGradientLightColor: '#fff5d8', sceneGradientDarkColor: '#4a2f27',
      birthAnimationDuration: 0.8, deathAnimationDuration: 0.7 },
  };
  const animated = { ...structuredClone(common), formatVersion: 3, id: 'sugarwild', name: 'Sugarwild' };
  animated.assets.cells = Array.from({ length: 10 }, (_, index) => ({ level: index + 1,
    image: `assets/cells/level-${rank(index + 1)}-sheet.png`, mask: `assets/cells/level-${rank(index + 1)}-mask.png`,
    frames: 4, columns: 4, rows: 2, flee_line: 1, flee_frames: 4, factionBaseHue: 330 }));
  const fixed = { ...structuredClone(common), formatVersion: 2, id: 'sugarwild-static', name: 'Sugarwild · static' };
  fixed.description = `${common.description} Fixed-sprite fallback for format-2 loaders.`;
  fixed.assets.cells = Array.from({ length: 10 }, (_, index) => ({ level: index + 1,
    image: `assets/static/level-${rank(index + 1)}.png`, mask: `assets/static/level-${rank(index + 1)}-mask.png`, factionBaseHue: 330 }));
  return { animated, fixed };
}

async function saveManifests() {
  await mkdir(sourceRoot, { recursive: true });
  const manifests = createSugarwildManifests();
  for (const [name, manifest] of [['mod.json', manifests.animated], ['mod-static.json', manifests.fixed]]) {
    normalizeModManifest(manifest);
    await writeFile(resolve(modRoot, name), JSON.stringify(manifest, null, 2) + '\n');
  }
  const indexPath = resolve(sourceRoot, 'asset-index.json');
  try { await access(indexPath); } catch { await writeFile(indexPath, JSON.stringify(createSugarwildIndex(), null, 2) + '\n'); }
  return manifests;
}

async function launchBrowser() {
  const require = createRequire(import.meta.url); let playwright;
  for (const candidate of ['playwright', process.env.HAYYA_PLAYWRIGHT_PATH,
    resolve(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')].filter(Boolean)) {
    try { playwright = require(candidate); break; } catch { /* Try the bundled development runtime. */ }
  }
  if (!playwright) throw Error('Set HAYYA_PLAYWRIGHT_PATH or install Playwright for offline Canvas preparation.');
  const launch = { headless: true, timeout: 30000 };
  if (process.env.HAYYA_CHROMIUM_PATH) launch.executablePath = process.env.HAYYA_CHROMIUM_PATH;
  else {
    try {
      const cache = resolve(os.homedir(), 'AppData/Local/ms-playwright');
      const version = (await readdir(cache)).filter(name => /^chromium-\d+$/.test(name)).sort().at(-1);
      const directory = (await readdir(resolve(cache, version))).find(name => name.startsWith('chrome-win'));
      launch.executablePath = resolve(cache, version, directory, 'chrome.exe');
    } catch { /* Use Playwright's configured browser. */ }
  }
  return playwright.chromium.launch(launch);
}

async function output(relative, image) {
  const path = resolve(modRoot, relative), bytes = Buffer.from(image.base64, 'base64');
  await mkdir(dirname(path), { recursive: true }); await writeFile(path, bytes);
  return { path: relative, width: image.width, height: image.height, bytes: bytes.length, sha256: sha(bytes), alpha: image.alpha };
}

async function prepareCreature(page, bytes, specification, maskOptions) {
  return page.evaluate(async ({ base64, specification, maskOptions }) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))]));
    const surface = (width, height) => {
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true }); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      return { canvas, ctx };
    };
    const encode = ({ canvas, ctx }) => {
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let transparent = 0, opaque = 0, translucent = 0;
      for (let p = 3; p < data.length; p += 4) { if (!data[p]) transparent++; else if (data[p] === 255) opaque++; else translucent++; }
      return { base64: canvas.toDataURL('image/png').split(',')[1], width: canvas.width, height: canvas.height, alpha: { transparent, opaque, translucent } };
    };
    const hsv = (r, g, b) => {
      const hi = Math.max(r, g, b), lo = Math.min(r, g, b), delta = hi - lo;
      const hue = !delta ? 0 : (((hi === r ? (g - b) / delta : hi === g ? (b - r) / delta + 2 : (r - g) / delta + 4) * 60 + 360) % 360);
      return { hue, saturation: hi ? delta / hi : 0, value: hi / 255 };
    };
    const smooth = (start, end, value) => { const x = Math.max(0, Math.min(1, (value - start) / (end - start))); return x * x * (3 - 2 * x); };
    const maskWeight = (r, g, b) => {
      const color = hsv(r, g, b), delta = Math.abs(((color.hue - maskOptions.baseHue + 540) % 360) - 180);
      return (1 - smooth(maskOptions.innerHueDistance, maskOptions.outerHueDistance, delta)) *
        smooth(maskOptions.saturationStart, maskOptions.saturationFull, color.saturation) *
        smooth(maskOptions.valueStart, maskOptions.valueFull, color.value);
    };
    try {
      const width = image.width, height = image.height;
      if (width > 4096 || height > 4096 || width * height > 8 * 1024 * 1024) throw Error('Creature source exceeds mod raster limits.');
      const source = surface(width, height); source.ctx.drawImage(image, 0, 0);
      const data = source.ctx.getImageData(0, 0, width, height).data;
      let rectangles = specification.frameBounds, components = [], serial = 0;
      const labels = new Int32Array(width * height), queue = new Int32Array(width * height);
      const neighbors = (point, visit) => {
        const x = point % width, y = Math.floor(point / width);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if ((!dx && !dy) || x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
          visit(point + dy * width + dx);
        }
      };
      for (let start = 0; start < labels.length; start++) {
        if (labels[start] || data[start * 4 + 3] <= 128) continue;
        const id = ++serial;
        let read = 0, written = 1, count = 0, minX = width, minY = height, maxX = -1, maxY = -1;
        queue[0] = start; labels[start] = id;
        const push = next => { if (!labels[next] && data[next * 4 + 3] > 128) { labels[next] = id; queue[written++] = next; } };
        while (read < written) {
          const point = queue[read++], x = point % width, y = Math.floor(point / width); count++;
          minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
          neighbors(point, push);
        }
        if (count >= Math.max(128, width * height / 2000)) components.push({ id, count, bounds: [minX, minY, maxX + 1, maxY + 1] });
      }
      components.sort((a, b) => b.count - a.count);
      let frameComponents;
      if (rectangles == null) {
        if (components.length < 8) throw Error(`Expected eight separate creature poses, found ${components.length}. Supply frameBounds for an irregular source.`);
        const selected = components.slice(0, 8).sort((a, b) => (a.bounds[1] + a.bounds[3]) - (b.bounds[1] + b.bounds[3]));
        frameComponents = [selected.slice(0, 4), selected.slice(4, 8)].flatMap(row => row.sort((a, b) => a.bounds[0] - b.bounds[0]).map(component => component.id));
      } else {
        if (!Array.isArray(rectangles) || rectangles.length !== 8) throw Error('frameBounds must contain eight rectangles.');
        frameComponents = rectangles.map(([left, top, right, bottom]) => {
          const counts = new Map();
          for (let y = Math.ceil(top); y < Math.floor(bottom); y++) for (let x = Math.ceil(left); x < Math.floor(right); x++) {
            const label = labels[y * width + x]; if (label) counts.set(label, (counts.get(label) ?? 0) + 1);
          }
          const primary = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
          if (!primary) throw Error('A frameBounds rectangle contains no solid silhouette.');
          return primary;
        });
      }
      // Keep ownership separate from rectangular bounds: another pose's tail
      // can enter this pose's rectangle while remaining a different silhouette.
      // Multi-source growth retains connected antialias pixels without ever
      // assigning another solid component to the selected creature.
      const selectedLabels = new Set(frameComponents), ownership = new Int32Array(labels.length);
      let read = 0, written = 0;
      for (let point = 0; point < labels.length; point++) if (selectedLabels.has(labels[point])) {
        ownership[point] = labels[point]; queue[written++] = point;
      }
      while (read < written) {
        const point = queue[read++], label = ownership[point];
        neighbors(point, next => {
          if (!ownership[next] && !labels[next] && data[next * 4 + 3] > 0) { ownership[next] = label; queue[written++] = next; }
        });
      }
      if (rectangles == null) {
        const bounds = new Map(frameComponents.map(id => [id, [width, height, -1, -1]]));
        for (let point = 0; point < ownership.length; point++) if (ownership[point] && data[point * 4 + 3] > 8) {
          const box = bounds.get(ownership[point]), x = point % width, y = Math.floor(point / width);
          box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x + 1); box[3] = Math.max(box[3], y + 1);
        }
        rectangles = frameComponents.map(id => { const box = bounds.get(id); return [Math.max(0, box[0] - 1), Math.max(0, box[1] - 1), Math.min(width, box[2] + 1), Math.min(height, box[3] + 1)]; });
      }
      if (!Array.isArray(rectangles) || rectangles.length !== 8 || !rectangles.every(rect => Array.isArray(rect) && rect.length === 4 && rect.every(Number.isFinite) &&
        rect[0] >= 0 && rect[1] >= 0 && rect[2] <= width && rect[3] <= height && rect[2] > rect[0] && rect[3] > rect[1])) throw Error('frameBounds must contain eight [left,top,right,bottom] pixel rectangles.');
      const anchors = rectangles.map(([left, top, right, bottom], frame) => {
        let sumX = 0, sumY = 0, weight = 0;
        for (let y = Math.ceil(top); y < Math.floor(bottom); y++) for (let x = Math.ceil(left); x < Math.floor(right); x++) {
          const p = (y * width + x) * 4, alpha = data[p + 3] / 255;
          // Register the whole solid creature, including its painted tail.
          // Squared alpha reduces the influence of fine translucent ornaments.
          const amount = ownership[y * width + x] === frameComponents[frame] && data[p + 3] >= 128 ? alpha * alpha : 0;
          sumX += (x + 0.5) * amount; sumY += (y + 0.5) * amount; weight += amount;
        }
        return { x: weight ? sumX / weight : (left + right) / 2, y: weight ? sumY / weight : (top + bottom) / 2 };
      });
      // Crop one union in registered coordinates, rather than reserving a
      // symmetric square around an off-center body centroid. Every pose keeps
      // the same scale and anchor, including the complete moving tail.
      const registeredBounds = [
        Math.min(...rectangles.map((rect, i) => rect[0] - anchors[i].x)),
        Math.min(...rectangles.map((rect, i) => rect[1] - anchors[i].y)),
        Math.max(...rectangles.map((rect, i) => rect[2] - anchors[i].x)),
        Math.max(...rectangles.map((rect, i) => rect[3] - anchors[i].y)),
      ];
      const unionWidth = registeredBounds[2] - registeredBounds[0], unionHeight = registeredBounds[3] - registeredBounds[1];
      const guard = 0, scale = (192 - guard * 2) / Math.max(unionWidth, unionHeight);
      const targetAnchor = {
        x: (192 - unionWidth * scale) / 2 - registeredBounds[0] * scale,
        y: (192 - unionHeight * scale) / 2 - registeredBounds[1] * scale,
      };
      const crop = { policy: 'tight-registered-union', registeredBounds, width: unionWidth, height: unionHeight,
        guardPixels: guard, sourceAntialiasGuard: 1, visibilityAlphaThreshold: 8,
        targetAnchor, uniformScale: scale, frameSide: 192 };
      const body = surface(768, 384), mask = surface(768, 384);
      const isolation = [];
      for (let frame = 0; frame < 8; frame++) {
        const [left, top, right, bottom] = rectangles[frame], anchor = anchors[frame];
        const ix = Math.floor(left), iy = Math.floor(top), w = Math.ceil(right) - ix, h = Math.ceil(bottom) - iy;
        const isolated = surface(w, h), pixels = isolated.ctx.createImageData(w, h);
        let keptPixels = 0, excludedPixels = 0;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const point = (iy + y) * width + ix + x, sourcePixel = point * 4, targetPixel = (y * w + x) * 4;
          if (ownership[point] === frameComponents[frame]) {
            pixels.data[targetPixel] = data[sourcePixel]; pixels.data[targetPixel + 1] = data[sourcePixel + 1];
            pixels.data[targetPixel + 2] = data[sourcePixel + 2]; pixels.data[targetPixel + 3] = data[sourcePixel + 3];
            keptPixels += Number(data[sourcePixel + 3] > 0);
          } else excludedPixels += Number(data[sourcePixel + 3] > 0);
        }
        isolated.ctx.putImageData(pixels, 0, 0);
        body.ctx.drawImage(isolated.canvas, left - ix, top - iy, right - left, bottom - top,
          frame % 4 * 192 + targetAnchor.x + (left - anchor.x) * scale, Math.floor(frame / 4) * 192 + targetAnchor.y + (top - anchor.y) * scale,
          (right - left) * scale, (bottom - top) * scale);
        isolation.push({ componentId: frameComponents[frame], keptPixels, excludedPixels });
        isolated.canvas.width = isolated.canvas.height = 0;
      }
      const bodyPixels = body.ctx.getImageData(0, 0, 768, 384), maskPixels = mask.ctx.createImageData(768, 384);
      const frames = Array.from({ length: 8 }, () => ({ visible: 0, tinted: 0, protected: 0,
        white240: 0, white250: 0, maxMaskWeight: 0, tintedSample: null, protectedSample: null,
        alphaBounds: [192, 192, 0, 0], solidBounds: [192, 192, 0, 0] }));
      for (let y = 0; y < 384; y++) for (let x = 0; x < 768; x++) {
        const p = (y * 768 + x) * 4, r = bodyPixels.data[p], g = bodyPixels.data[p + 1], b = bodyPixels.data[p + 2], alpha = bodyPixels.data[p + 3];
        const value = alpha ? Math.round(maskWeight(r, g, b) * 255) : 0;
        maskPixels.data[p] = maskPixels.data[p + 1] = maskPixels.data[p + 2] = value; maskPixels.data[p + 3] = 255;
        const metrics = frames[Math.floor(y / 192) * 4 + Math.floor(x / 192)];
        const localX = x % 192, localY = y % 192;
        for (const [threshold, key] of [[1, 'alphaBounds'], [24, 'solidBounds']]) if (alpha >= threshold) {
          const bounds = metrics[key]; bounds[0] = Math.min(bounds[0], localX); bounds[1] = Math.min(bounds[1], localY);
          bounds[2] = Math.max(bounds[2], localX + 1); bounds[3] = Math.max(bounds[3], localY + 1);
        }
        if (alpha >= 128) {
          metrics.visible++;
          metrics.white240 += Number(value >= 240); metrics.white250 += Number(value >= 250); metrics.maxMaskWeight = Math.max(metrics.maxMaskWeight, value);
          const sample = { x: x % 192, y: y % 192, rgb: [r, g, b], alpha, weight: value };
          if (value >= 200) {
            metrics.tinted++;
            if (!metrics.tintedSample || (metrics.tintedSample.alpha < 240 && alpha >= 240)) metrics.tintedSample = sample;
          }
          if (value <= 8) {
            metrics.protected++;
            if (!metrics.protectedSample || (metrics.protectedSample.alpha < 240 && alpha >= 240)) metrics.protectedSample = sample;
          }
        }
      }
      if (frames.some(frame => !frame.tinted || !frame.protected)) throw Error('Every creature pose must contain both berry tint regions and protected candy materials.');
      mask.ctx.putImageData(maskPixels, 0, 0);
      const fixedBody = surface(192, 192), fixedMask = surface(192, 192);
      fixedBody.ctx.drawImage(body.canvas, 0, 0, 192, 192, 0, 0, 192, 192); fixedMask.ctx.drawImage(mask.canvas, 0, 0, 192, 192, 0, 0, 192, 192);
      return { sourceWidth: width, sourceHeight: height, frameBounds: rectangles, anchors, scale, crop, frameMetrics: frames, isolation,
        components: components.map(component => ({ id: component.id, pixels: component.count, bounds: component.bounds })),
        body: encode(body), mask: encode(mask), fixedBody: encode(fixedBody), fixedMask: encode(fixedMask) };
    } finally { image.close(); }
  }, { base64: bytes.toString('base64'), specification, maskOptions });
}

async function prepareLandscape(page, bytes, kind, specification) {
  return page.evaluate(async ({ base64, kind, specification }) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))]));
    try {
      const width = image.width, height = image.height;
      if (width > 4096 || height > 4096 || width * height > 8 * 1024 * 1024) throw Error('Landscape/effect source exceeds mod raster limits.');
      const canvas = document.createElement('canvas'), effect = kind === 'birth' || kind === 'death';
      canvas.width = kind === 'icing' || effect ? 512 : 320; canvas.height = effect ? 128 : kind === 'icing' ? 64 : 320;
      const ctx = canvas.getContext('2d', { willReadFrequently: true }); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      if (effect) {
        const columns = specification.columns ?? 4, rows = specification.rows ?? 1;
        if (![columns, rows].every(Number.isInteger) || columns < 1 || rows < 1 || columns * rows < 4) throw Error('Effect sheets need four valid source grid slots.');
        const w = width / columns, h = height / rows, scale = Math.min(128 / w, 128 / h);
        for (let frame = 0; frame < 4; frame++) ctx.drawImage(image, frame % columns * w, Math.floor(frame / columns) * h, w, h,
          frame * 128 + (128 - w * scale) / 2, (128 - h * scale) / 2, w * scale, h * scale);
      } else if (kind === 'icing') {
        const source = document.createElement('canvas'); source.width = width; source.height = height;
        const sourceContext = source.getContext('2d', { willReadFrequently: true }); sourceContext.drawImage(image, 0, 0);
        const data = sourceContext.getImageData(0, 0, width, height).data; let minY = height, maxY = -1;
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 8) { minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
        if (maxY < minY) throw Error('Icing source is empty.');
        ctx.drawImage(image, 0, minY, width, maxY - minY + 1, 0, 0, 512, 64);
      } else ctx.drawImage(image, 0, 0, width, height, 0, 0, 320, 320);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data; let transparent = 0, opaque = 0, translucent = 0;
      for (let p = 3; p < data.length; p += 4) { if (!data[p]) transparent++; else if (data[p] === 255) opaque++; else translucent++; }
      return { sourceWidth: width, sourceHeight: height, image: { base64: canvas.toDataURL('image/png').split(',')[1],
        width: canvas.width, height: canvas.height, alpha: { transparent, opaque, translucent } } };
    } finally { image.close(); }
  }, { base64: bytes.toString('base64'), kind, specification });
}

async function packStatic(manifest) {
  const temporaryRoot = resolve(root, '.tmp'), staging = resolve(temporaryRoot, `sugarwild-static-pack-${process.pid}`);
  if (!staging.startsWith(temporaryRoot + sep)) throw Error('Unexpected Sugarwild staging path.');
  await mkdir(staging, { recursive: true });
  try {
    await writeFile(resolve(staging, 'mod.json'), JSON.stringify(manifest, null, 2) + '\n');
    await copyFile(resolve(modRoot, 'README.md'), resolve(staging, 'README.md'));
    const paths = new Set([...Object.values(manifest.assets.terrain), ...manifest.assets.cells.flatMap(cell => [cell.image, cell.mask]), manifest.assets.birth.image, manifest.assets.death.image]);
    for (const path of paths) { const target = resolve(staging, path); await mkdir(dirname(target), { recursive: true }); await copyFile(resolve(modRoot, path), target); }
    return await packModFolder(staging, { out: resolve(root, 'release/mods/sugarwild-static.hymod') });
  } finally {
    try { await rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
    catch (error) { console.warn(`Temporary Sugarwild staging retained: ${staging} (${error.code ?? error.message})`); }
  }
}

async function writePreview(page, receipt, outputPath = 'preview.png') {
  const pictures = await Promise.all(receipt.creatures.map(async creature => ({ level: creature.level, name: creature.name,
    body: (await readFile(resolve(modRoot, creature.body.path))).toString('base64') })));
  const terrain = await Promise.all(['biscuit', 'chocolate'].filter(key => receipt.assets[key]).map(async key => ({ key,
    base64: (await readFile(resolve(modRoot, receipt.assets[key].path))).toString('base64') })));
  const encoded = await page.evaluate(async ({ pictures, terrain }) => {
    const rows = Math.ceil(pictures.length / 2), terrainTop = 120 + rows * 350 + 50;
    const canvas = document.createElement('canvas'); canvas.width = pictures.length === 1 ? 768 : 1536; canvas.height = terrainTop + (terrain.length ? 200 : 0);
    const ctx = canvas.getContext('2d'), loaded = [];
    const decode = async value => { const image = await createImageBitmap(new Blob([Uint8Array.from(atob(value), c => c.charCodeAt(0))])); loaded.push(image); return image; };
    try {
      ctx.fillStyle = '#f4e5c9'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#50362d'; ctx.font = 'bold 42px system-ui'; ctx.fillText('Sugarwild', 36, 58);
      ctx.font = `${pictures.length === 1 ? 17 : 20}px system-ui`;
      ctx.fillText(pictures.length === 1 ? 'Movement row 0 · Fleeing row 1 · selective berry mask' :
        'Four movement poses + four fleeing poses · berry jelly and stripes support selective faction color', 36, 94);
      for (let i = 0; i < pictures.length; i++) {
        const picture = pictures[i], x = 28 + i % 2 * 756, y = 120 + Math.floor(i / 2) * 350;
        ctx.fillStyle = '#ead7b0'; ctx.fillRect(x, y, 740, 334); ctx.fillStyle = '#50362d'; ctx.font = '17px system-ui'; ctx.fillText(`L${picture.level} · ${picture.name} · move / flee`, x + 12, y + 25);
        const image = await decode(picture.body);
        for (let frame = 0; frame < 8; frame++) ctx.drawImage(image, frame % 4 * 192, Math.floor(frame / 4) * 192, 192, 192,
          x + 20 + frame % 4 * 178, y + 32 + Math.floor(frame / 4) * 146, 140, 140);
      }
      for (let i = 0; i < terrain.length; i++) {
        const image = await decode(terrain[i].base64), x = 28 + i * 756;
        ctx.fillStyle = '#50362d'; ctx.font = '22px system-ui'; ctx.fillText(terrain[i].key, x + 4, terrainTop);
        for (let repeat = 0; repeat < 4; repeat++) ctx.drawImage(image, x + repeat * 180, terrainTop + 14, 170, 170);
      }
      return canvas.toDataURL('image/png').split(',')[1];
    } finally { for (const image of loaded) image.close(); }
  }, { pictures, terrain });
  await mkdir(dirname(resolve(modRoot, outputPath)), { recursive: true });
  await writeFile(resolve(modRoot, outputPath), Buffer.from(encoded, 'base64'));
}

async function verifyPreparedArchives(page, animated, fixed) {
  const webRoot = resolve(root, 'web'), archives = { '/animated.hymod': animated.bytes, '/static.hymod': fixed.bytes };
  const server = createServer(async (request, response) => {
    try {
      const path = new URL(request.url, 'http://localhost').pathname;
      if (path === '/') { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<!doctype html><title>Sugarwild preparation check</title>'); return; }
      if (archives[path]) { response.writeHead(200, { 'Content-Type': 'application/zip' }); response.end(archives[path]); return; }
      const file = resolve(webRoot, '.' + decodeURIComponent(path));
      if (!file.startsWith(webRoot + sep)) { response.writeHead(403); response.end(); return; }
      const contents = await readFile(file);
      response.writeHead(200, { 'Content-Type': extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream', 'Cache-Control': 'no-store' });
      response.end(contents);
    } catch { if (!response.headersSent) response.writeHead(404); response.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    return await page.evaluate(async expected => {
      const { prepareModArchive } = await import('/mods.js'), reports = {};
      for (const [name, filename] of [['animated', '/animated.hymod'], ['fixed', '/static.hymod']]) {
        const mod = await prepareModArchive(await (await fetch(filename)).arrayBuffer());
        try {
          if (mod.pixelBytes !== expected[name] || mod.pixelBytes > expected.maximum) throw Error(`${name} decoded budget differs: ${mod.pixelBytes}.`);
          const layouts = mod.levels.map(level => ({ body: [level.image.width, level.image.height], mask: [level.mask.width, level.mask.height],
            movement: level.animation?.movement.length ?? 1, flee: level.animation?.flee?.length ?? 0 }));
          if (layouts.some(layout => layout.body[0] !== 192 || layout.body[1] !== 192 || layout.mask[0] !== 192 || layout.mask[1] !== 192 ||
            layout.movement !== (name === 'animated' ? 4 : 1) || layout.flee !== (name === 'animated' ? 4 : 0))) throw Error('Decoded body/mask frame layout differs.');
          reports[name] = { ok: true, sourceFormatVersion: mod.manifest.migratedFrom, preparedPixelBytes: mod.pixelBytes,
            preparedMiB: mod.pixelBytes / 1048576, layouts, terrain: Object.fromEntries(Object.entries(mod.terrain).map(([key, image]) => [key, [image.width, image.height]])),
            orientation: mod.manifest.options.orientation, imagesDecoded: true };
        } finally { mod.dispose(); }
      }
      return reports;
    }, { animated: SUGARWILD_BUDGET.animatedTotal, fixed: SUGARWILD_BUDGET.staticTotal, maximum: SUGARWILD_BUDGET.maximum });
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

export async function buildSugarwild({ manifestsOnly = false, prepareLevel = null } = {}) {
  if (SUGARWILD_BUDGET.animatedTotal > SUGARWILD_BUDGET.maximum) throw Error('Sugarwild exceeds the prepared graphics budget.');
  const manifests = await saveManifests(); if (manifestsOnly) return manifests;
  const index = JSON.parse(await readFile(resolve(sourceRoot, 'asset-index.json'), 'utf8'));
  if (!Array.isArray(index.creatures) || index.creatures.length !== 10) throw Error('Provide ten Sugarwild creature source entries.');
  const creatures = [...index.creatures].sort((a, b) => a.level - b.level);
  if (!creatures.every((creature, index) => creature.level === index + 1)) throw Error('Sugarwild creature levels must be exactly the unique integers 1 through 10.');
  if (prepareLevel != null && (!Number.isInteger(prepareLevel) || prepareLevel < 1 || prepareLevel > 10)) throw Error('--prepare-level must be an integer from 1 through 10.');
  const browser = await launchBrowser(), page = await browser.newPage();
  const receipt = { builtAtUtc: new Date().toISOString(), browserVersion: browser.version(), sourceMode: 'candy-creature-sheets',
    maskMethod: index.mask, budget: SUGARWILD_BUDGET, creatures: [], assets: {} };
  try {
    for (const specification of creatures.filter(creature => prepareLevel == null || creature.level === prepareLevel)) {
      if (specification.columns !== 4 || specification.rows !== 2) throw Error('Creature source declarations must use four columns and two rows.');
      const bytes = await readFile(resolve(sourceRoot, specification.path)), converted = await prepareCreature(page, bytes, specification, index.mask);
      const prefix = `level-${rank(specification.level)}`;
      receipt.creatures.push({ level: specification.level, name: specification.name ?? SUGARWILD_NAMES[specification.level - 1], source: { path: `source/${specification.path}`, width: converted.sourceWidth,
        height: converted.sourceHeight, sha256: sha(bytes) }, frameBounds: converted.frameBounds, anchors: converted.anchors, scale: converted.scale,
        registrationMethod: 'Owned alpha-squared registration, one tight geometrically centered eight-pose visible-alpha union, uniform scale and one source-pixel antialias guard',
        crop: converted.crop, spriteIsolation: converted.isolation,
        frameMetrics: converted.frameMetrics, components: converted.components,
        body: await output(`assets/cells/${prefix}-sheet.png`, converted.body), mask: await output(`assets/cells/${prefix}-mask.png`, converted.mask),
        fixedBody: await output(`assets/static/${prefix}.png`, converted.fixedBody), fixedMask: await output(`assets/static/${prefix}-mask.png`, converted.fixedMask) });
      console.log(`${prefix}: ${converted.sourceWidth}×${converted.sourceHeight} → eight 192² bodies + aligned masks`);
    }
    for (const key of ['biscuit', 'chocolate', 'icing', 'birth', 'death']) {
      const specification = index.terrain[key] ?? index.effects[key];
      if (prepareLevel != null) {
        try { await access(resolve(sourceRoot, specification.path)); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      }
      const bytes = await readFile(resolve(sourceRoot, specification.path));
      const converted = await prepareLandscape(page, bytes, key, specification);
      receipt.assets[key] = { ...await output(`assets/${['birth', 'death'].includes(key) ? 'effects' : 'terrain'}/${key}.png`, converted.image),
        source: { path: `source/${specification.path}`, width: converted.sourceWidth, height: converted.sourceHeight, sha256: sha(bytes) } };
      console.log(`${key}: ${converted.image.width}×${converted.image.height}`);
    }
    await writePreview(page, receipt, prepareLevel == null ? 'preview.png' : `source/previews/level-${rank(prepareLevel)}.png`);
  if (prepareLevel != null) {
    await writeFile(resolve(sourceRoot, `prepare-level-${rank(prepareLevel)}.json`), JSON.stringify(receipt, null, 2) + '\n');
    console.log(JSON.stringify({ level: prepareLevel, metrics: receipt.creatures[0].frameMetrics,
      preview: `mods/sugarwild/source/previews/level-${rank(prepareLevel)}.png` }, null, 2));
    return receipt;
  }
  const animated = await packModFolder(modRoot, { out: resolve(root, 'release/mods/sugarwild.hymod') });
  const fixed = await packStatic(manifests.fixed);
  receipt.validation = await verifyPreparedArchives(page, animated, fixed);
  const archive = result => ({ path: `release/mods/${result.manifest.id}.hymod`, bytes: result.bytes.length,
    sha256: result.sha256, entries: result.entries, resources: result.resources });
  receipt.archives = { animated: archive(animated), fixed: archive(fixed) }; receipt.preview = 'mods/sugarwild/preview.png';
  await writeFile(resolve(sourceRoot, 'build-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify({ archives: receipt.archives, budget: receipt.budget }, null, 2));
  return receipt;
  } finally { await browser.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const level = process.argv.find(arg => arg.startsWith('--prepare-level='))?.slice(16);
  await buildSugarwild({ manifestsOnly: process.argv.includes('--manifest-only'), prepareLevel: level == null ? null : Number(level) });
}
