#!/usr/bin/env node
/** Prepare generated source artwork once, then make a standalone example .hymod. */
import { readFile, writeFile, mkdir, copyFile, readdir, access } from 'node:fs/promises';
import { resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { packModFolder } from './pack-mod.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const modRoot = resolve(root, 'mods/field-to-crown'), sourceRoot = resolve(modRoot, 'source');
const indexPath = resolve(sourceRoot, 'asset-index.json');
const args = process.argv.slice(2), refresh = args.includes('--refresh-sources');
const required = [...Array.from({ length: 10 }, (_, index) => `level-${index + 1}`), 'grass', 'earth', 'border', 'birth', 'death'];
const source = JSON.parse(await readFile(indexPath, 'utf8')), index = source.assets ?? source;
const missing = required.filter(key => !index[key]);
if (missing.length) throw new Error(`Source artwork is incomplete: ${missing.join(', ')}. Fill ${indexPath} before building.`);
await mkdir(sourceRoot, { recursive: true });
const require = createRequire(import.meta.url);
let playwright;
for (const candidate of ['playwright', process.env.HAYYA_PLAYWRIGHT_PATH,
  resolve(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')].filter(Boolean)) {
  try { playwright = require(candidate); break; } catch { /* Try the bundled development runtime. */ }
}
if (!playwright) throw new Error('Playwright is needed to prepare the example artwork. Set HAYYA_PLAYWRIGHT_PATH or install it as a development tool.');
const launch = { headless: true, timeout: 30000 };
if (process.env.HAYYA_CHROMIUM_PATH) launch.executablePath = process.env.HAYYA_CHROMIUM_PATH;
else {
  try {
    const cache = resolve(os.homedir(), 'AppData/Local/ms-playwright');
    const version = (await readdir(cache)).filter(name => /^chromium-\d+$/.test(name)).sort().at(-1);
    const folder = (await readdir(resolve(cache, version))).find(name => name.startsWith('chrome-win'));
    launch.executablePath = resolve(cache, version, folder, 'chrome.exe');
  } catch { /* Playwright can use its configured runtime. */ }
}
const browser = await playwright.chromium.launch(launch), page = await browser.newPage();
const receipt = { builtAtUtc: new Date().toISOString(), browserVersion: browser.version(), assets: {} };
try {
  for (const key of required) {
    const specification = typeof index[key] === 'string' ? { path: index[key] } : index[key];
    if (!specification || typeof specification.path !== 'string') throw new Error(`Invalid source index entry: ${key}`);
    const external = resolve(sourceRoot, specification.path), extension = extname(external).toLowerCase() || '.png';
    const original = resolve(sourceRoot, `${key}.original${extension}`);
    let exists = true; try { await access(original); } catch { exists = false; }
    if (!exists || refresh) {
      if (external !== original) await copyFile(external, original);
    }
    const bytes = await readFile(original), body = key.startsWith('level-');
    const animation = key === 'birth' || key === 'death';
    const type = body ? 'body' : animation ? 'animation' : key === 'border' ? 'border' : 'tile';
    const frames = animation ? specification.frames ?? 6 : 1;
    const columns = animation ? specification.columns ?? frames : 1;
    const rows = animation ? specification.rows ?? Math.ceil(frames / columns) : 1;
    const converted = await page.evaluate(async ({ base64, type, frames, columns, rows }) => {
      const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes]));
      try {
        const sourceWidth = image.width, sourceHeight = image.height;
        if (sourceWidth > 4096 || sourceHeight > 4096 || sourceWidth * sourceHeight > 8 * 1024 * 1024) throw new Error('Generated source exceeds the mod image limits.');
        const source = document.createElement('canvas'); source.width = sourceWidth; source.height = sourceHeight;
        const sourceContext = source.getContext('2d', { willReadFrequently: true }); sourceContext.drawImage(image, 0, 0);
        let rectangle = [0, 0, sourceWidth, sourceHeight];
        if (type === 'body' || type === 'border') {
          const pixels = sourceContext.getImageData(0, 0, sourceWidth, sourceHeight).data;
          let minX = sourceWidth, minY = sourceHeight, maxX = -1, maxY = -1;
          for (let y = 0; y < sourceHeight; y++) for (let x = 0; x < sourceWidth; x++) {
            if (pixels[(y * sourceWidth + x) * 4 + 3] > 8) {
              minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
            }
          }
          if (maxX < 0) throw new Error('Generated source is fully transparent.');
          // A border's horizontal seam is preserved; only empty vertical padding is removed.
          rectangle = type === 'border' ? [0, minY, sourceWidth, maxY - minY + 1] : [minX, minY, maxX - minX + 1, maxY - minY + 1];
        }
        const canvas = document.createElement('canvas');
        if (type === 'animation') { canvas.width = frames * 128; canvas.height = 128; }
        else if (type === 'body') { canvas.width = 384; canvas.height = 384; }
        else {
          const scale = Math.min(1, 512 / rectangle[2], (type === 'border' ? 128 : 512) / rectangle[3]);
          canvas.width = Math.max(1, Math.round(rectangle[2] * scale)); canvas.height = Math.max(1, Math.round(rectangle[3] * scale));
        }
        const ctx = canvas.getContext('2d'); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
        if (type === 'animation') {
          if (!Number.isInteger(frames) || frames < 1 || frames > 16 || !Number.isInteger(columns) || !Number.isInteger(rows) || columns * rows < frames) throw new Error('Invalid animation source grid.');
          const w = sourceWidth / columns, h = sourceHeight / rows, scale = Math.min(128 / w, 128 / h);
          for (let frame = 0; frame < frames; frame++) ctx.drawImage(source,
            frame % columns * w, Math.floor(frame / columns) * h, w, h,
            frame * 128 + (128 - w * scale) / 2, (128 - h * scale) / 2, w * scale, h * scale);
        } else if (type === 'body') {
          const scale = Math.min(368 / rectangle[2], 368 / rectangle[3]), w = rectangle[2] * scale, h = rectangle[3] * scale;
          ctx.drawImage(source, ...rectangle, (384 - w) / 2, (384 - h) / 2, w, h);
        } else ctx.drawImage(source, ...rectangle, 0, 0, canvas.width, canvas.height);
        const alphaPixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let transparent = 0, translucent = 0, opaque = 0;
        const frameVisiblePixels = type === 'animation' ? Array.from({ length: frames }, () => 0) : null;
        for (let offset = 3; offset < alphaPixels.length; offset += 4) {
          const alpha = alphaPixels[offset];
          if (alpha === 0) transparent++; else if (alpha === 255) opaque++; else translucent++;
          if (frameVisiblePixels && alpha > 8) frameVisiblePixels[Math.floor(((offset - 3) / 4 % canvas.width) / 128)]++;
        }
        const output = canvas.toDataURL('image/png').split(',')[1];
        return { base64: output, width: canvas.width, height: canvas.height, sourceWidth, sourceHeight, sourceRectangle: rectangle,
          alpha: { transparent, translucent, opaque, frameVisiblePixels } };
      } finally { image.close(); }
    }, { base64: bytes.toString('base64'), type, frames, columns, rows });
    const relative = body ? `assets/cells/level-${key.slice(6).padStart(2, '0')}.png` : `assets/${animation ? 'effects' : 'terrain'}/${key}.png`;
    const destination = resolve(modRoot, relative), output = Buffer.from(converted.base64, 'base64');
    await mkdir(dirname(destination), { recursive: true }); await writeFile(destination, output);
    receipt.assets[key] = { original: `source/${key}.original${extension}`, originalSha256: createHash('sha256').update(bytes).digest('hex'),
      originalLocation: specification.path, path: relative, width: converted.width, height: converted.height,
      sourceWidth: converted.sourceWidth, sourceHeight: converted.sourceHeight, sourceRectangle: converted.sourceRectangle,
      sha256: createHash('sha256').update(output).digest('hex'), bytes: output.length, alpha: converted.alpha, ...(animation ? { frames, columns: frames, rows: 1 } : {}) };
    console.log(`${key}: ${converted.sourceWidth}×${converted.sourceHeight} → ${converted.width}×${converted.height}`);
  }
  const pictures = await Promise.all(Array.from({ length: 10 }, async (_, i) => ({ level: i + 1,
    base64: (await readFile(resolve(modRoot, receipt.assets[`level-${i + 1}`].path))).toString('base64') })));
  const preview = await page.evaluate(async pictures => {
    const canvas = document.createElement('canvas'); canvas.width = 1440; canvas.height = 900;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#eee9df'; ctx.fillRect(0, 0, 1440, 900);
    ctx.fillStyle = '#3c3544'; ctx.font = '36px system-ui'; ctx.fillText('From Field to Crown', 44, 58);
    ctx.font = '16px system-ui'; ctx.fillStyle = '#726778'; ctx.fillText('Ten distinct designs · right-facing artwork · no tails or faction masks', 44, 89);
    const names = ['Peasant', 'Fieldhand', 'Militia', 'Footman', 'Guard', 'Sergeant', 'Knight', 'Veteran', 'Hero', 'Champion'];
    const images = [];
    try {
      for (const picture of pictures) images.push(await createImageBitmap(new Blob([Uint8Array.from(atob(picture.base64), character => character.charCodeAt(0))])));
      for (let i = 0; i < images.length; i++) {
        const x = 44 + i % 5 * 276, y = 120 + Math.floor(i / 5) * 260;
        ctx.fillStyle = '#e3dccf'; ctx.fillRect(x, y, 252, 238);
        ctx.drawImage(images[i], x + 38, y + 10, 176, 176);
        ctx.fillStyle = '#423749'; ctx.font = '16px system-ui'; ctx.fillText(`Level ${i + 1} · ${names[i]}`, x + 16, y + 218);
      }
      ctx.fillStyle = '#423749'; ctx.font = '21px system-ui'; ctx.fillText('Actual default cell diameters', 44, 697);
      ctx.fillStyle = '#5a7051'; ctx.fillRect(44, 722, 1356, 125);
      for (let i = 0; i < images.length; i++) {
        const diameter = 28 * 1.12 ** i, x = 108 + i * 135;
        ctx.drawImage(images[i], x - diameter / 2, 784 - diameter / 2, diameter, diameter);
        ctx.fillStyle = '#f7f4ea'; ctx.font = '12px system-ui'; ctx.fillText(`${i + 1} · ${diameter.toFixed(0)} px`, x - 25, 833);
      }
      return canvas.toDataURL('image/png').split(',')[1];
    } finally { for (const image of images) image.close(); }
  }, pictures);
  await writeFile(resolve(modRoot, 'preview.png'), Buffer.from(preview, 'base64'));
  receipt.preview = 'mods/field-to-crown/preview.png';
} finally { await browser.close(); }
const manifestPath = resolve(modRoot, 'mod.json'), manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
for (const key of ['birth', 'death']) {
  const asset = receipt.assets[key]; manifest.assets[key] = { image: asset.path, frames: asset.frames, columns: asset.frames, rows: 1 };
}
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
const releasePath = resolve(root, 'release/mods/field-to-crown.hymod');
const packed = await packModFolder(modRoot, { out: releasePath });
receipt.archive = { path: 'release/mods/field-to-crown.hymod', releasePath: 'release/mods/field-to-crown.hymod', bytes: packed.bytes.length,
  sha256: packed.sha256, entries: packed.entries, resources: packed.resources };
await writeFile(resolve(sourceRoot, 'build-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
console.log(JSON.stringify(receipt.archive, null, 2));
