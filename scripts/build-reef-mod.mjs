#!/usr/bin/env node
/** Prepare Coral Drift's whole-fish sheets, or rebuild its retained v1 artwork. */
import { readFile, writeFile, mkdir, copyFile, readdir, access } from 'node:fs/promises';
import { resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { packModFolder } from './pack-mod.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const modRoot = resolve(root, 'mods/coral-drift'), sourceRoot = resolve(modRoot, 'source');
const args = process.argv.slice(2), refresh = args.includes('--refresh-sources');
const raw = JSON.parse(await readFile(resolve(sourceRoot, 'asset-index.json'), 'utf8')), index = raw.assets ?? raw;
if (args.includes('--sheet-assets') && args.includes('--legacy-assets')) throw new Error('Choose --sheet-assets or --legacy-assets.');
const sheetMode = !args.includes('--legacy-assets') && (args.includes('--sheet-assets') || Boolean(index.sheetAssets));
const required = sheetMode ? [] : [...Array.from({ length: 10 }, (_, i) => `level-${i + 1}`), 'water', 'coral', 'border', 'birth', 'death'];
const missing = required.filter(key => !index[key]);
if (missing.length) throw new Error(`Coral Drift source art is incomplete: ${missing.join(', ')}.`);
await mkdir(sourceRoot, { recursive: true });
const require = createRequire(import.meta.url);
let playwright;
for (const candidate of ['playwright', process.env.HAYYA_PLAYWRIGHT_PATH,
  resolve(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')].filter(Boolean)) {
  try { playwright = require(candidate); break; } catch { /* Try the bundled runtime. */ }
}
if (!playwright) throw new Error('Set HAYYA_PLAYWRIGHT_PATH or install Playwright to prepare the generated artwork.');
const launch = { headless: true, timeout: 30000 };
if (process.env.HAYYA_CHROMIUM_PATH) launch.executablePath = process.env.HAYYA_CHROMIUM_PATH;
else {
  try {
    const cache = resolve(os.homedir(), 'AppData/Local/ms-playwright');
    const version = (await readdir(cache)).filter(name => /^chromium-\d+$/.test(name)).sort().at(-1);
    const folder = (await readdir(resolve(cache, version))).find(name => name.startsWith('chrome-win'));
    launch.executablePath = resolve(cache, version, folder, 'chrome.exe');
  } catch { /* Use Playwright's configured executable. */ }
}
const browser = await playwright.chromium.launch(launch), page = await browser.newPage();
const receipt = { builtAtUtc: new Date().toISOString(), browserVersion: browser.version(), assets: {},
  ...(sheetMode ? { sourceMode: 'whole-fish-sheets', formatVersion: 3 } : {
    tailRegistration: { rearAnchorRadii: 0.85, lengthRadii: 1.0119046, fullHeightRadii: 1.1,
      sourceOrientation: 'head-right, tail-left', tailTextureOrientation: 'root-left, tip-right' } }) };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function outputAsset(relative, image) {
  const path = resolve(modRoot, relative), bytes = Buffer.from(image.base64, 'base64');
  await mkdir(dirname(path), { recursive: true }); await writeFile(path, bytes);
  return { path: relative, width: image.width, height: image.height, bytes: bytes.length, sha256: hash(bytes), alpha: image.alpha };
}
async function buildSheetAssets() {
  const sheets = index.sheetAssets;
  if (!sheets?.fish?.path || !sheets.water?.path || !sheets.coral?.path) throw new Error('Sheet assets require fish, water and coral source paths.');
  const fishColumns = sheets.fish.columns ?? 3, fishRows = sheets.fish.rows ?? 10;
  if (fishColumns !== 3 || fishRows !== 10) throw new Error('The whole-fish atlas must have three movement columns and ten level rows.');
  const fishPath = resolve(sourceRoot, sheets.fish.path), fishBytes = await readFile(fishPath);
  const fish = await page.evaluate(async ({ base64, rowBounds, columnBounds, frameBounds }) => {
    const input = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
    const image = await createImageBitmap(new Blob([input]));
    const encode = (canvas, ctx) => {
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let transparent = 0, opaque = 0, translucent = 0, visible = 0, maxAlpha = 0;
      for (let p = 3; p < data.length; p += 4) {
        const alpha = data[p]; if (alpha === 0) transparent++; else if (alpha === 255) opaque++; else translucent++;
        if (alpha > 8) visible++; maxAlpha = Math.max(maxAlpha, alpha);
      }
      return { base64: canvas.toDataURL('image/png').split(',')[1], width: canvas.width, height: canvas.height,
        alpha: { transparent, opaque, translucent, visible, maxAlpha } };
    };
    try {
      if (image.width > 4096 || image.height > 4096 || image.width * image.height > 8 * 1024 * 1024 || image.width < 3 || image.height < 10) throw new Error('Fish atlas exceeds source limits or cannot contain its grid.');
      const gridBounds = (supplied, count, extent, name) => {
        if (supplied == null) return Array.from({ length: count }, (_, index) => [index * extent / count, (index + 1) * extent / count]);
        if (!Array.isArray(supplied) || supplied.length !== count || !supplied.every(range => Array.isArray(range) && range.length === 2 &&
          range.every(Number.isFinite) && range[0] >= 0 && range[1] <= extent && range[1] > range[0])) throw new Error(`Invalid fish ${name}: use ${count} pixel [start,end] ranges within the source image.`);
        return supplied;
      };
      const rowRanges = gridBounds(rowBounds, 10, image.height, 'rowBounds'), columnRanges = gridBounds(columnBounds, 3, image.width, 'columnBounds');
      if (frameBounds != null && (!Array.isArray(frameBounds) || frameBounds.length !== 10 || !frameBounds.every(row => Array.isArray(row) && row.length === 3 && row.every(rect =>
        Array.isArray(rect) && rect.length === 4 && rect.every(Number.isFinite) && rect[0] >= 0 && rect[1] >= 0 && rect[2] <= image.width && rect[3] <= image.height && rect[2] > rect[0] && rect[3] > rect[1])))) throw new Error('Fish frameBounds must provide ten rows of three pixel [left,top,right,bottom] rectangles.');
      const atlas = document.createElement('canvas'); atlas.width = image.width; atlas.height = image.height;
      const atlasContext = atlas.getContext('2d', { willReadFrequently: true }); atlasContext.drawImage(image, 0, 0);
      const atlasPixels = atlasContext.getImageData(0, 0, image.width, image.height).data;
      const frames = [], registrations = [], sourceRectangles = [];
      for (let level = 0; level < 10; level++) {
        const [rowTop, rowBottom] = rowRanges[level];
        const rectangles = frameBounds?.[level] ?? columnRanges.map(([left, right]) => [left, rowTop, right, rowBottom]);
        const anchors = rectangles.map(([left, top, right, bottom]) => {
          let ySum = 0, weight = 0;
          for (let y = Math.ceil(top); y < Math.floor(bottom); y++) for (let x = Math.ceil(left + (right - left) * 2 / 3); x < Math.floor(right); x++) {
            const alpha = atlasPixels[(y * image.width + x) * 4 + 3];
            if (alpha >= 240) { ySum += (y + 0.5) * alpha; weight += alpha; }
          }
          return { noseX: right, bodyCenterY: weight ? ySum / weight : (top + bottom) / 2 };
        });
        const minLeft = Math.min(...rectangles.map((rect, frame) => rect[0] - anchors[frame].noseX));
        const minTop = Math.min(...rectangles.map((rect, frame) => rect[1] - anchors[frame].bodyCenterY));
        const maxBottom = Math.max(...rectangles.map((rect, frame) => rect[3] - anchors[frame].bodyCenterY));
        const sourceWidth = Math.ceil(-minLeft), sourceHeight = Math.ceil(maxBottom - minTop);
        const poses = []; let minX = sourceWidth, minY = sourceHeight, maxX = -1, maxY = -1;
        for (let frame = 0; frame < 3; frame++) {
          const [left, top, right, bottom] = rectangles[frame], slotWidth = right - left, slotHeight = bottom - top;
          const canvas = document.createElement('canvas'); canvas.width = sourceWidth; canvas.height = sourceHeight;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(image, left, top, slotWidth, slotHeight, left - anchors[frame].noseX - minLeft, top - anchors[frame].bodyCenterY - minTop, slotWidth, slotHeight);
          const data = ctx.getImageData(0, 0, sourceWidth, sourceHeight).data; let count = 0;
          for (let y = 0; y < sourceHeight; y++) for (let x = 0; x < sourceWidth; x++) if (data[(y * sourceWidth + x) * 4 + 3] > 8) {
            minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); count++;
          }
          if (!count) throw new Error(`Level ${level + 1} movement frame ${frame + 1} has no artwork.`);
          poses.push(canvas);
        }
        const target = document.createElement('canvas'); target.width = 1152; target.height = 384;
        const ctx = target.getContext('2d', { willReadFrequently: true }); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
        // One tight registered union for every pose keeps the original fish
        // proportions and animation registration without a reserved border.
        minX = Math.max(0, minX - 1); minY = Math.max(0, minY - 1);
        maxX = Math.min(sourceWidth - 1, maxX + 1); maxY = Math.min(sourceHeight - 1, maxY + 1);
        const width = maxX - minX + 1, height = maxY - minY + 1, scale = Math.min(384 / width, 384 / height);
        const w = width * scale, h = height * scale;
        for (let frame = 0; frame < 3; frame++) ctx.drawImage(poses[frame], minX, minY, width, height,
          frame * 384 + (384 - w) / 2, (384 - h) / 2, w, h);
        frames.push({ ...encode(target, ctx), unionCrop: [minX, minY, width, height], scale });
        sourceRectangles.push(rectangles); registrations.push({ anchors, noseCanvasX: -minLeft, bodyCenterCanvasY: -minTop });
        for (const pose of poses) pose.width = pose.height = 0;
      }
      return { sourceWidth: image.width, sourceHeight: image.height, rowBounds: rowRanges, columnBounds: columnRanges, frameBounds: sourceRectangles, registrations, frames };
    } finally { image.close(); }
  }, { base64: fishBytes.toString('base64'), rowBounds: sheets.fish.rowBounds, columnBounds: sheets.fish.columnBounds, frameBounds: sheets.fish.frameBounds });
  receipt.sources = { fish: { path: `source/${sheets.fish.path.replaceAll('\\', '/')}`, sha256: hash(fishBytes),
    width: fish.sourceWidth, height: fish.sourceHeight, columns: 3, rows: 10, rowBounds: fish.rowBounds, columnBounds: fish.columnBounds, frameBounds: fish.frameBounds } };
  for (let level = 1; level <= 10; level++) {
    const image = fish.frames[level - 1], path = `assets/cells/level-${String(level).padStart(2, '0')}-swim.png`;
    receipt.assets[`level-${level}`] = { ...await outputAsset(path, image), frames: 3, columns: 3, rows: 1, unionCrop: image.unionCrop,
      scale: image.scale, registration: fish.registrations[level - 1],
      registrationMethod: 'Tight visible-alpha > 8 registered union with one source-pixel antialias guard; shared proportional scale across all three poses; no reserved border' };
    console.log(`level-${level}: three whole-fish movement frames → 1152×384`);
  }
  for (const key of ['water', 'coral', 'border']) {
    const specification = sheets[key]; if (!specification) continue;
    if (key === 'border' && specification.enabled === false) continue;
    if (typeof specification.path !== 'string') throw new Error(`Invalid sheet source ${key}.`);
    if (key !== 'border' && ((specification.columns ?? 2) !== 2 || (specification.rows ?? 2) !== 2)) throw new Error(`${key} source must use a two-by-two grid.`);
    const bytes = await readFile(resolve(sourceRoot, specification.path));
    const converted = await page.evaluate(async ({ base64, border }) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), character => character.charCodeAt(0))]));
      try {
        const width = image.width, height = image.height;
        if (width > 4096 || height > 4096 || width * height > 8 * 1024 * 1024) throw new Error('Terrain source exceeds mod image limits.');
        const source = document.createElement('canvas'); source.width = width; source.height = height;
        const sourceContext = source.getContext('2d', { willReadFrequently: true }); sourceContext.drawImage(image, 0, 0);
        let top = 0, bottom = height - 1;
        if (border) {
          const data = sourceContext.getImageData(0, 0, width, height).data; top = height; bottom = -1;
          for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 8) { top = Math.min(top, y); bottom = Math.max(bottom, y); }
          if (bottom < top) throw new Error('Border source contains no artwork.');
        }
        const scale = Math.min(1, 512 / width, 128 / (bottom - top + 1));
        const canvas = document.createElement('canvas'); canvas.width = border ? Math.max(1, Math.round(width * scale)) : 1024;
        canvas.height = border ? Math.max(1, Math.round((bottom - top + 1) * scale)) : 1024;
        const ctx = canvas.getContext('2d', { willReadFrequently: true }); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
        if (border) ctx.drawImage(source, 0, top, width, bottom - top + 1, 0, 0, canvas.width, canvas.height);
        else for (let row = 0; row < 2; row++) for (let column = 0; column < 2; column++)
          ctx.drawImage(source, column * width / 2, row * height / 2, width / 2, height / 2, column * 512, row * 512, 512, 512);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let transparent = 0, opaque = 0, translucent = 0, visible = 0, maxAlpha = 0;
        for (let p = 3; p < data.length; p += 4) {
          const alpha = data[p]; if (alpha === 0) transparent++; else if (alpha === 255) opaque++; else translucent++;
          if (alpha > 8) visible++; maxAlpha = Math.max(maxAlpha, alpha);
        }
        return { sourceWidth: width, sourceHeight: height, sourceRectangle: [0, top, width, bottom - top + 1],
          image: { base64: canvas.toDataURL('image/png').split(',')[1], width: canvas.width, height: canvas.height,
            alpha: { transparent, opaque, translucent, visible, maxAlpha } } };
      } finally { image.close(); }
    }, { base64: bytes.toString('base64'), border: key === 'border' });
    receipt.sources[key] = { path: `source/${specification.path.replaceAll('\\', '/')}`, sha256: hash(bytes), width: converted.sourceWidth, height: converted.sourceHeight };
    receipt.assets[key] = { ...await outputAsset(`assets/terrain/${key === 'border' ? 'border-v3' : `${key}-tiles`}.png`, converted.image),
      ...(key === 'border' ? { sourceRectangle: converted.sourceRectangle } : { columns: 2, rows: 2, weights: specification.weights }) };
    console.log(`${key}: ${converted.sourceWidth}×${converted.sourceHeight} → ${converted.image.width}×${converted.image.height}`);
  }
  const pictures = await Promise.all(Array.from({ length: 10 }, async (_, index) => ({ level: index + 1,
    base64: (await readFile(resolve(modRoot, receipt.assets[`level-${index + 1}`].path))).toString('base64') })));
  const terrain = await Promise.all(['water', 'coral'].map(async key => ({ key,
    base64: (await readFile(resolve(modRoot, receipt.assets[key].path))).toString('base64') })));
  const preview = await page.evaluate(async ({ pictures, terrain }) => {
    const canvas = document.createElement('canvas'); canvas.width = 1536; canvas.height = 1620;
    const ctx = canvas.getContext('2d'), loaded = [];
    const decode = async value => { const image = await createImageBitmap(new Blob([Uint8Array.from(atob(value), c => c.charCodeAt(0))])); loaded.push(image); return image; };
    try {
      ctx.fillStyle = '#064c77'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#e0fbff'; ctx.font = 'bold 42px system-ui'; ctx.fillText('Coral Drift · tropical reef', 40, 58);
      ctx.font = '20px system-ui'; ctx.fillText('Three whole-fish swimming poses per level · four weighted water and coral tiles', 40, 94);
      for (const picture of pictures) {
        const image = await decode(picture.base64), i = picture.level - 1, x = 32 + i % 2 * 752, y = 122 + Math.floor(i / 2) * 250;
        ctx.fillStyle = '#0875a3'; ctx.fillRect(x, y, 736, 234); ctx.fillStyle = '#e0fbff'; ctx.font = '18px system-ui'; ctx.fillText(`Level ${picture.level}`, x + 14, y + 27);
        for (let frame = 0; frame < 3; frame++) ctx.drawImage(image, frame * 384, 0, 384, 384, x + 34 + frame * 232, y + 38, 202, 202);
      }
      for (let i = 0; i < terrain.length; i++) {
        const image = await decode(terrain[i].base64), x = 32 + i * 752, y = 1410;
        ctx.fillStyle = '#e0fbff'; ctx.font = '23px system-ui'; ctx.fillText(`${terrain[i].key} · 2 × 2 tiles`, x + 4, y - 20);
        for (let tile = 0; tile < 4; tile++) ctx.drawImage(image, tile % 2 * 512, Math.floor(tile / 2) * 512, 512, 512,
          x + tile * 184, y, 168, 168);
      }
      return canvas.toDataURL('image/png').split(',')[1];
    } finally { for (const image of loaded) image.close(); }
  }, { pictures, terrain });
  await writeFile(resolve(modRoot, 'preview.png'), Buffer.from(preview, 'base64')); receipt.preview = 'mods/coral-drift/preview.png';
  const manifestPath = resolve(modRoot, 'mod.json'), manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.formatVersion = 3; manifest.version = '2.0.1';
  manifest.description = 'Brilliant tropical reef fish swim through luminous blue water above colorful coral gardens.';
  manifest.assets.cells = Array.from({ length: 10 }, (_, index) => ({ level: index + 1, image: receipt.assets[`level-${index + 1}`].path,
    frames: 3, columns: 3, rows: 1, factionBaseHue: sheets.fish.factionBaseHues?.[index] ?? manifest.assets.cells[index]?.factionBaseHue ?? 210 }));
  manifest.assets.terrain = {
    filler: { image: receipt.assets.coral.path, columns: 2, rows: 2, weights: sheets.coral.weights ?? [0.3, 0.25, 0.25, 0.2] },
    playground: { image: receipt.assets.water.path, columns: 2, rows: 2, weights: sheets.water.weights ?? [0.35, 0.3, 0.2, 0.15] },
    ...(receipt.assets.border ? { border: receipt.assets.border.path } : {}),
  };
  manifest.options = { ...manifest.options, tileSize: 512, borderWidth: receipt.assets.border ? 32 : 0, orientation: 'full', tailProfile: 'trail', spriteFit: 'cover', spriteAnchor: 'front' };
  // Whole-fish artwork needs the largest supported default body size. Keep
  // this canonical value explicit so stale manifests cannot restore 28, which
  // the app would silently clamp to its existing maximum of 24.
  manifest.settings = { ...manifest.settings, baseRadius: 24 };
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  const packed = await packModFolder(modRoot, { out: resolve(root, 'release/mods/coral-drift.hymod') });
  for (const key of ['birth', 'death']) if (manifest.assets[key]) {
    const effect = manifest.assets[key], bytes = await readFile(resolve(modRoot, effect.image));
    receipt.assets[key] = { path: effect.image, ...packed.resources[effect.image], bytes: bytes.length, sha256: hash(bytes),
      frames: effect.frames, columns: effect.columns, rows: effect.rows, retainedFrom: 'source/legacy-v2/mod.json' };
  }
  receipt.archive = { path: 'release/mods/coral-drift.hymod', releasePath: 'release/mods/coral-drift.hymod', bytes: packed.bytes.length,
    sha256: packed.sha256, entries: packed.entries, resources: packed.resources };
  await writeFile(resolve(sourceRoot, 'build-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify(receipt.archive, null, 2));
}
if (sheetMode) {
  try { await buildSheetAssets(); } finally { await browser.close(); }
} else {
try {
  for (const key of required) {
    const specification = typeof index[key] === 'string' ? { path: index[key] } : index[key];
    if (!specification || typeof specification.path !== 'string') throw new Error(`Invalid source entry ${key}.`);
    const external = resolve(sourceRoot, specification.path), extension = extname(external).toLowerCase() || '.png';
    const original = resolve(sourceRoot, `${key}.original${extension}`);
    let exists = true; try { await access(original); } catch { exists = false; }
    if ((!exists || refresh) && external !== original) await copyFile(external, original);
    const bytes = await readFile(original), fish = key.startsWith('level-'), animation = ['birth', 'death'].includes(key);
    const converted = await page.evaluate(async ({ base64, fish, animation, key, specification }) => {
      const input = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
      const image = await createImageBitmap(new Blob([input]));
      try {
        const width = image.width, height = image.height;
        if (width > 4096 || height > 4096 || width * height > 8 * 1024 * 1024) throw new Error('Source image exceeds the mod resource limits.');
        const source = document.createElement('canvas'); source.width = width; source.height = height;
        const sourceContext = source.getContext('2d', { willReadFrequently: true }); sourceContext.drawImage(image, 0, 0);
        const pixels = sourceContext.getImageData(0, 0, width, height).data;
        const bounds = (left = 0, right = width) => {
          let minX = width, minY = height, maxX = -1, maxY = -1;
          for (let y = 0; y < height; y++) for (let x = left; x < right; x++) if (pixels[(y * width + x) * 4 + 3] > 8) {
            minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
          }
          if (maxX < 0) throw new Error('Source has no visible artwork.');
          return { minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1 };
        };
        const surface = (w, h) => {
          const canvas = document.createElement('canvas'); canvas.width = Math.max(1, w); canvas.height = Math.max(1, h);
          const ctx = canvas.getContext('2d', { willReadFrequently: true }); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
          return { canvas, ctx };
        };
        const encoded = ({ canvas, ctx }, solid = false) => {
          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height), data = imageData.data;
          let transparent = 0, opaque = 0, translucent = 0, visible = 0, maxAlpha = 0;
          for (let p = 3; p < data.length; p += 4) {
            // Generated PNG interiors may be254 alpha. Keep painted interiors
            // solid while retaining the transparent outline and soft antialias.
            if (solid && data[p] >= 240) data[p] = 255;
            const alpha = data[p];
            if (alpha === 0) transparent++; else if (alpha === 255) opaque++; else translucent++;
            if (alpha > 8) visible++; maxAlpha = Math.max(maxAlpha, alpha);
          }
          if (solid) ctx.putImageData(imageData, 0, 0);
          return { base64: canvas.toDataURL('image/png').split(',')[1], width: canvas.width, height: canvas.height,
            alpha: { transparent, opaque, translucent, visible, maxAlpha } };
        };
        if (fish) {
          const whole = bounds();
          const column = x => {
            let first = height, last = -1, count = 0;
            for (let y = whole.minY; y <= whole.maxY; y++) if (pixels[(y * width + x) * 4 + 3] >= 96) {
              first = Math.min(first, y); last = y; count++;
            }
            return { first, last, count, span: last >= first ? last - first + 1 : Infinity };
          };
          let fraction = specification.splitFraction ?? 0.34;
          if (!Number.isFinite(fraction) || fraction < 0.2 || fraction > 0.48) throw new Error('splitFraction must be between .20 and .48.');
          let cut = Math.round(whole.minX + whole.width * fraction);
          if (specification.splitFraction == null) {
            let best = Infinity;
            for (let x = Math.round(whole.minX + whole.width * 0.25); x <= Math.round(whole.minX + whole.width * 0.43); x++) {
              const sample = column(x);
              if (sample.count < Math.max(3, whole.height * 0.005)) continue;
              const score = (sample.span + sample.count * 0.35) / whole.height + Math.abs((x - whole.minX) / whole.width - 0.34) * 0.6;
              if (score < best) { best = score; cut = x; }
            }
          }
          fraction = (cut - whole.minX) / whole.width;
          const neck = column(cut);
          if (!Number.isFinite(neck.span)) throw new Error('No connected caudal peduncle at the selected split.');
          const rootY = (neck.first + neck.last) / 2;
          const overlapFraction = specification.overlapFraction ?? 0.04;
          if (!Number.isFinite(overlapFraction) || overlapFraction < 0.01 || overlapFraction > 0.08) throw new Error('overlapFraction must be between .01 and .08.');
          const bodyStart = Math.max(whole.minX, cut - Math.round(whole.width * overlapFraction));
          const bodyBounds = bounds(bodyStart, whole.maxX + 1), tailBounds = bounds(whole.minX, cut);
          const body = surface(384, 384), anchor = { x: 384 * 0.075, y: 192 }, padding = 8;
          const bodyScale = Math.min((anchor.x - padding) / Math.max(1, cut - bodyStart),
            (384 - padding - anchor.x) / Math.max(1, whole.maxX + 1 - cut),
            (192 - padding) / Math.max(rootY - bodyBounds.minY, bodyBounds.maxY + 1 - rootY));
          const bodyRect = [bodyStart, bodyBounds.minY, whole.maxX + 1 - bodyStart, bodyBounds.height];
          body.ctx.drawImage(source, ...bodyRect,
            anchor.x - (cut - bodyStart) * bodyScale, anchor.y - (rootY - bodyBounds.minY) * bodyScale,
            bodyRect[2] * bodyScale, bodyRect[3] * bodyScale);
          const tailWidth = cut - whole.minX, tailHeight = 2 * Math.max(rootY - tailBounds.minY, tailBounds.maxY + 1 - rootY);
          const tailScale = Math.min(256 / tailWidth, 256 / tailHeight);
          const tailW = Math.max(1, Math.floor(tailWidth * tailScale)), actualScale = tailW / tailWidth;
          const tail = surface(tailW, Math.max(1, Math.min(256, Math.ceil(tailHeight * actualScale))));
          tail.ctx.translate(tail.canvas.width, 0); tail.ctx.scale(-1, 1);
          tail.ctx.drawImage(source, whole.minX, tailBounds.minY, tailWidth, tailBounds.height,
            0, tail.canvas.height / 2 - (rootY - tailBounds.minY) * actualScale,
            tail.canvas.width, tailBounds.height * actualScale);
          tail.ctx.setTransform(1, 0, 0, 1, 0, 0);
          const previewScale = Math.min(512 / whole.width, 384 / whole.height), preview = surface(Math.round(whole.width * previewScale), Math.round(whole.height * previewScale));
          preview.ctx.drawImage(source, whole.minX, whole.minY, whole.width, whole.height, 0, 0, preview.canvas.width, preview.canvas.height);
          return { sourceWidth: width, sourceHeight: height, body: encoded(body, true), tail: encoded(tail, true), whole: encoded(preview),
            registration: { sourceBounds: whole, splitFraction: fraction, overlapFraction, cutX: cut, peduncleY: rootY,
              neckHeight: neck.span, bodySourceRectangle: bodyRect, bodyScale, peduncleCanvasPoint: anchor,
              tailSourceRectangle: [whole.minX, tailBounds.minY, tailWidth, tailBounds.height], tailCanvasRoot: [0, tail.canvas.height / 2] } };
        }
        const frames = animation ? specification.frames ?? 6 : 1, columns = animation ? specification.columns ?? frames : 1,
          rows = animation ? specification.rows ?? Math.ceil(frames / columns) : 1;
        if (animation) {
          if (![frames, columns, rows].every(Number.isInteger) || frames < 1 || frames > 16 || columns * rows < frames) throw new Error('Invalid effect grid.');
          const target = surface(frames * 128, 128), w = width / columns, h = height / rows, scale = Math.min(128 / w, 128 / h);
          for (let frame = 0; frame < frames; frame++) target.ctx.drawImage(source,
            frame % columns * w, Math.floor(frame / columns) * h, w, h,
            frame * 128 + (128 - w * scale) / 2, (128 - h * scale) / 2, w * scale, h * scale);
          return { sourceWidth: width, sourceHeight: height, image: encoded(target), frames, columns: frames, rows: 1 };
        }
        const box = key === 'border' ? bounds() : { minX: 0, minY: 0, width, height };
        const rectangle = key === 'border' ? [0, box.minY, width, box.height] : [0, 0, width, height];
        const scale = Math.min(1, 512 / rectangle[2], (key === 'border' ? 128 : 512) / rectangle[3]);
        const target = surface(Math.max(1, Math.round(rectangle[2] * scale)), Math.max(1, Math.round(rectangle[3] * scale)));
        target.ctx.drawImage(source, ...rectangle, 0, 0, target.canvas.width, target.canvas.height);
        return { sourceWidth: width, sourceHeight: height, image: encoded(target), sourceRectangle: rectangle };
      } finally { image.close(); }
    }, { base64: bytes.toString('base64'), fish, animation, key, specification });
    const rank = fish ? key.slice(6).padStart(2, '0') : null;
    const common = { original: `source/${key}.original${extension}`, originalLocation: specification.path,
      originalSha256: hash(bytes), sourceWidth: converted.sourceWidth, sourceHeight: converted.sourceHeight };
    if (fish) {
      const body = await outputAsset(`assets/cells/level-${rank}.png`, converted.body);
      const tail = await outputAsset(`assets/tails/level-${rank}.png`, converted.tail);
      const whole = await outputAsset(`source/whole-level-${rank}.png`, converted.whole);
      receipt.assets[key] = { ...common, body, tail, whole, registration: converted.registration };
      console.log(`${key}: whole${converted.sourceWidth}×${converted.sourceHeight} → body384² / tail${tail.width}×${tail.height}, split${converted.registration.splitFraction.toFixed(3)}`);
    } else {
      const image = await outputAsset(`assets/${animation ? 'effects' : 'terrain'}/${key}.png`, converted.image);
      receipt.assets[key] = { ...common, ...image, ...(animation ? { frames: converted.frames, columns: converted.columns, rows: converted.rows } : { sourceRectangle: converted.sourceRectangle }) };
      console.log(`${key}: ${converted.sourceWidth}×${converted.sourceHeight} → ${image.width}×${image.height}`);
    }
  }
  const pictures = await Promise.all(Array.from({ length: 10 }, async (_, i) => {
    const asset = receipt.assets[`level-${i + 1}`];
    return { level: i + 1, body: (await readFile(resolve(modRoot, asset.body.path))).toString('base64'),
      tail: (await readFile(resolve(modRoot, asset.tail.path))).toString('base64'), whole: (await readFile(resolve(modRoot, asset.whole.path))).toString('base64') };
  }));
  const preview = await page.evaluate(async pictures => {
    const canvas = document.createElement('canvas'); canvas.width = 1500; canvas.height = 1100;
    const ctx = canvas.getContext('2d'), loaded = [];
    const decode = async value => { const image = await createImageBitmap(new Blob([Uint8Array.from(atob(value), c => c.charCodeAt(0))])); loaded.push(image); return image; };
    const composite = (body, tail, x, y, radius) => {
      ctx.save(); ctx.translate(x - radius * 0.85, y); ctx.scale(-1, 1);
      ctx.drawImage(tail, 0, -radius * 0.55, radius * 1.0119046, radius * 1.1); ctx.restore();
      ctx.drawImage(body, x - radius, y - radius, radius * 2, radius * 2);
    };
    try {
      ctx.fillStyle = '#092d44'; ctx.fillRect(0, 0, 1500, 1100);
      ctx.fillStyle = '#edf8f4'; ctx.font = '38px system-ui'; ctx.fillText('Coral Drift', 44, 58);
      ctx.fillStyle = '#9ed4df'; ctx.font = '16px system-ui'; ctx.fillText('Whole painted fish → registered body + opaque animated caudal fin', 44, 87);
      const sprites = [];
      for (const picture of pictures) {
        const whole = await decode(picture.whole), body = await decode(picture.body), tail = await decode(picture.tail);
        sprites.push({ body, tail });
        const i = picture.level - 1, x = 44 + i % 5 * 286, y = 110 + Math.floor(i / 5) * 388;
        ctx.fillStyle = '#13445d'; ctx.fillRect(x, y, 264, 376);
        ctx.fillStyle = '#e5f7f3'; ctx.font = '17px system-ui'; ctx.fillText(`Level ${picture.level}`, x + 16, y + 27);
        const scale = Math.min(224 / whole.width, 136 / whole.height), w = whole.width * scale, h = whole.height * scale;
        ctx.drawImage(whole, x + (264 - w) / 2, y + 48 + (136 - h) / 2, w, h);
        ctx.fillStyle = '#99ceda'; ctx.font = '11px system-ui'; ctx.fillText('WHOLE SOURCE', x + 16, y + 198);
        composite(body, tail, x + 166, y + 281, 60);
        ctx.fillStyle = '#99ceda'; ctx.fillText('REGISTERED RUNTIME COMPOSITE', x + 16, y + 359);
      }
      ctx.fillStyle = '#d8eee9'; ctx.font = '20px system-ui'; ctx.fillText('At default cell radii · fins extend beyond the unchanged collision body', 44, 932);
      ctx.fillStyle = '#164b63'; ctx.fillRect(44, 953, 1408, 115);
      for (let i = 0; i < sprites.length; i++) {
        const radius = 16 * 1.12 ** i, x = 113 + i * 140;
        composite(sprites[i].body, sprites[i].tail, x, 1010, radius);
        ctx.fillStyle = '#e4f6ef'; ctx.font = '12px system-ui'; ctx.fillText(`L${i + 1}`, x - 11, 1054);
      }
      return canvas.toDataURL('image/png').split(',')[1];
    } finally { for (const image of loaded) image.close(); }
  }, pictures);
  await writeFile(resolve(modRoot, 'preview.png'), Buffer.from(preview, 'base64'));
  receipt.preview = 'mods/coral-drift/preview.png';
} finally { await browser.close(); }
const manifestPath = resolve(modRoot, 'mod.json');
let manifest;
try { manifest = JSON.parse(await readFile(resolve(sourceRoot, 'legacy-v2/mod.json'), 'utf8')); }
catch (error) { if (error.code !== 'ENOENT') throw error; manifest = JSON.parse(await readFile(manifestPath, 'utf8')); }
for (const key of ['birth', 'death']) {
  const asset = receipt.assets[key]; manifest.assets[key] = { image: asset.path, frames: asset.frames, columns: asset.frames, rows: 1 };
}
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
const packed = await packModFolder(modRoot, { out: resolve(root, 'release/mods/coral-drift.hymod') });
receipt.archive = { path: 'release/mods/coral-drift.hymod', releasePath: 'release/mods/coral-drift.hymod', bytes: packed.bytes.length,
  sha256: packed.sha256, entries: packed.entries, resources: packed.resources };
await writeFile(resolve(sourceRoot, 'build-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
console.log(JSON.stringify(receipt.archive, null, 2));
}
