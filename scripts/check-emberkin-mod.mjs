#!/usr/bin/env node
/** Real-archive content, selective-tint and cached-render checks for Emberkin Caldera.
 * Exports deterministic scene-time previews; it does not measure native FPS. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import { parseModArchive, MOD_LIMITS } from '../web/mods.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), args = process.argv.slice(2);
const argument = (key, fallback) => args.find(value => value.startsWith(`--${key}=`))?.slice(key.length + 3) ?? fallback;
const output = resolve(root, argument('out', '.tmp/emberkin-check'));
const paths = { animated: resolve(root, argument('archive', 'release/mods/emberkin-caldera.hymod')),
  static: resolve(root, argument('static', 'release/mods/emberkin-caldera-static.hymod')) };
const bytes = Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([key, path]) => [key, await readFile(path)])));
const beforePath = resolve(root, argument('before', '.tmp/emberkin-before-tight-crop/emberkin-caldera.hymod'));
let beforeBytes = null;
try { beforeBytes = await readFile(beforePath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const archives = Object.fromEntries(Object.entries(bytes).map(([key, value]) => [key, parseModArchive(value)]));
for (const [kind, { manifest, imageMetadata }] of Object.entries(archives)) {
  assert.equal(manifest.migratedFrom, kind === 'animated' ? 3 : 2);
  assert.equal(manifest.options.orientation, 'full');
  assert.equal(manifest.settings.baseRadius, 24);
  assert.equal(manifest.settings.radiusGrowth, 1.1);
  assert.equal(manifest.version, '1.0.1');
  assert.equal(manifest.options.spriteFit, 'cover');
  assert.equal(manifest.options.spriteAnchor, 'front');
  if (kind === 'animated') assert.equal(manifest.id, 'emberkin-caldera');
  assert.equal(manifest.assets.cells.length, 10);
  assert.deepEqual(manifest.assets.cells.map(cell => cell.level), Array.from({ length: 10 }, (_, index) => index + 1));
  for (const cell of manifest.assets.cells) {
    assert.ok(cell.image && cell.mask && !cell.tail); assert.equal(cell.factionBaseHue ?? manifest.options.factionBaseHue, 280);
    for (const suffix of ['line', 'frames']) assert.equal(Object.hasOwn(cell, `flee_${suffix}`), false);
    if (kind === 'animated') {
      assert.deepEqual([cell.columns, cell.rows, cell.frames, cell.chase_line, cell.chase_frames, cell.attack_line, cell.attack_frames], [4, 3, 4, 1, 4, 2, 4]);
      for (const key of ['image', 'mask']) { const info = imageMetadata.get(cell[key]); assert.deepEqual([info.width, info.height], [768, 576]); }
    } else {
      for (const key of ['columns', 'rows', 'frames', 'chase_line', 'chase_frames', 'attack_line', 'attack_frames']) assert.equal(Object.hasOwn(cell, key), false);
      for (const key of ['image', 'mask']) { const info = imageMetadata.get(cell[key]); assert.deepEqual([info.width, info.height], [192, 192]); }
    }
  }
  for (const role of ['playground', 'filler', 'border']) {
    const resource = manifest.assets.terrain[role];
    if (kind === 'animated' && role === 'playground') {
      assert.deepEqual([resource.columns, resource.rows], [2, 2]);
      [0.6, 0.25, 0.1, 0.05].forEach((weight, index) => assert.ok(Math.abs(resource.weights[index] - weight) < 1e-12));
      const info = imageMetadata.get(resource.image); assert.deepEqual([info.width, info.height], [768, 768]);
    } else {
      assert.equal(typeof resource, 'string'); const info = imageMetadata.get(resource);
      assert.deepEqual([info.width, info.height], role === 'border' ? [512, 64] : [384, 384]);
    }
  }
  for (const role of ['birth', 'death']) assert.deepEqual([manifest.assets[role].frames, manifest.assets[role].columns, manifest.assets[role].rows], [4, 4, 1]);
}
await mkdir(output, { recursive: true });
const require = createRequire(import.meta.url); let playwright;
async function progressionPoster() {
  let sharp;
  for (const candidate of ['sharp', process.env.HAYYA_SHARP_PATH,
    resolve(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/sharp')].filter(Boolean)) {
    try { sharp = require(candidate); break; } catch { /* Try the optional bundled image runtime. */ }
  }
  if (!sharp) throw Error('Install Sharp or set HAYYA_SHARP_PATH to export the progression poster.');
  const namesPath = resolve(root, 'mods/emberkin-caldera/source/asset-index.json');
  const nameBytes = await readFile(namesPath), index = JSON.parse(nameBytes.toString('utf8'));
  const names = archives.static.manifest.assets.cells.map(cell => index.creatures.find(creature => creature.level === cell.level)?.name ?? `Level ${cell.level}`);
  const xml = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[character]));
  const panels = names.map((name, position) => {
    const x = 60 + position % 5 * 336, y = 176 + Math.floor(position / 5) * 430;
    return `<rect x="${x}" y="${y}" width="320" height="410" rx="20" fill="#383341" stroke="#55415d"/>
      <text x="${x + 160}" y="${y + 344}" text-anchor="middle" fill="#f5e9df" font-size="21" font-weight="600">${xml(name)}</text>
      <text x="${x + 160}" y="${y + 377}" text-anchor="middle" fill="#bca3ce" font-size="14" letter-spacing="2">LEVEL ${String(position + 1).padStart(2, '0')}</text>`;
  }).join('');
  const background = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1800" height="1100">
    <rect width="1800" height="1100" fill="#19171f"/>
    <g font-family="Segoe UI,Arial,sans-serif"><text x="60" y="82" fill="#ffc574" font-size="54" font-weight="700" letter-spacing="3">EMBERKIN CALDERA</text>
      <text x="62" y="124" fill="#c7b7c4" font-size="21">Ten stages of volcanic life</text>${panels}
      <text x="900" y="1062" text-anchor="middle" fill="#aa91b6" font-size="17">${xml(names[0])} to ${xml(names.at(-1))}</text></g></svg>`);
  const layers = await Promise.all(archives.static.manifest.assets.cells.map(async (cell, position) => ({
    input: await sharp(Buffer.from(archives.static.files.get(cell.image))).resize(256, 256).png().toBuffer(),
    left: 92 + position % 5 * 336, top: 218 + Math.floor(position / 5) * 430,
  })));
  const path = resolve(output, 'emberkin-progression.png'); await sharp(background).composite(layers).png().toFile(path);
  const imageBytes = await readFile(path);
  return { path, bytes: imageBytes.length, sha256: createHash('sha256').update(imageBytes).digest('hex'),
    names, namesSource: namesPath, namesSourceSha256: createHash('sha256').update(nameBytes).digest('hex'),
    sourceArchiveSha256: createHash('sha256').update(bytes.static).digest('hex') };
}
if (args.includes('--poster-only')) {
  const path = resolve(output, 'report.json'), previous = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(previous.ok, true, 'poster-only requires an already passing content report');
  for (const key of ['animated', 'static']) assert.equal(previous.archives[key].sha256, createHash('sha256').update(bytes[key]).digest('hex'));
  const poster = await progressionPoster(); previous.images = [...previous.images.filter(image => image.path !== poster.path), poster];
  await writeFile(path, JSON.stringify(previous, null, 2) + '\n'); console.log(JSON.stringify({ ok: true, poster, report: path }, null, 2)); process.exit(0);
}
for (const candidate of ['playwright', process.env.HAYYA_PLAYWRIGHT_PATH,
  resolve(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')].filter(Boolean)) {
  try { playwright = require(candidate); break; } catch { /* Try the bundled optional development runtime. */ }
}
if (!playwright) throw Error('Set HAYYA_PLAYWRIGHT_PATH or install Playwright.');
const webRoot = resolve(root, 'web'), server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><title>Emberkin Caldera validation</title><input id="mod-file" type="file">'); return; }
    const path = resolve(webRoot, '.' + decodeURIComponent(pathname));
    if (!path.startsWith(webRoot + sep) || !(await stat(path)).isFile()) { response.writeHead(404); response.end(); return; }
    response.setHeader('Content-Type', extname(path) === '.js' ? 'text/javascript' : 'application/octet-stream');
    response.setHeader('Cache-Control', 'no-store'); response.end(await readFile(path));
  } catch { response.writeHead(404); response.end(); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const launch = { headless: true, timeout: 30000 };
if (process.env.HAYYA_CHROMIUM_PATH) launch.executablePath = process.env.HAYYA_CHROMIUM_PATH;
else try {
  const cache = resolve(os.homedir(), 'AppData/Local/ms-playwright');
  const version = (await readdir(cache)).filter(name => /^chromium-\d+$/.test(name)).sort().at(-1);
  const folder = (await readdir(resolve(cache, version))).find(name => name.startsWith('chrome-win'));
  launch.executablePath = resolve(cache, version, folder, 'chrome.exe');
} catch { /* Use normal Playwright executable discovery. */ }
const report = { generatedAtUtc: new Date().toISOString(), ok: false,
  scope: 'Actual standalone archive, mask/tint, state selection and cached rendering; no physical-device or physics FPS claim.',
  contactBaseline: beforeBytes ? { path: beforePath, bytes: beforeBytes.length,
    sha256: createHash('sha256').update(beforeBytes).digest('hex'), kind: 'original-1.0.0-archive' } : { kind: 'current-crops-with-legacy-contain-fit' },
  archives: Object.fromEntries(Object.entries(bytes).map(([key, value]) => [key, { path: paths[key], bytes: value.length,
    sha256: createHash('sha256').update(value).digest('hex'), formatVersion: archives[key].manifest.migratedFrom,
    resources: Object.fromEntries([...archives[key].imageMetadata].map(([path, info]) => [path, { width: info.width, height: info.height,
      bytes: archives[key].files.get(path).length, sha256: createHash('sha256').update(archives[key].files.get(path)).digest('hex') }])) }])) };
let browser;
try {
  browser = await playwright.chromium.launch(launch); report.browserVersion = browser.version();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const checked = await page.evaluate(async encoded => {
    const [{ prepareModArchive, parseModArchive }, { ModGraphics }, { CanvasRenderer }, { normalizeSettings }, { QUALITY_PROFILES },
      { generateEnvironment }, { createModController }, { zipSync, strToU8 }, { Simulation }] = await Promise.all([
      import('/mods.js'), import('/mod-renderer.js'), import('/renderer.js'), import('/settings.js'), import('/quality.js'),
      import('/environment.js'), import('/mod-ui.js'), import('/vendor/fflate-0.8.2.js'), import('/sim.js')]);
    const decode = value => Uint8Array.from(atob(value), character => character.charCodeAt(0));
    const archive = decode(encoded.animated), staticArchive = decode(encoded.static);
    const parsed = parseModArchive(archive), mod = await prepareModArchive(archive), fallback = await prepareModArchive(staticArchive);
    const surface = (width, height) => {
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true }) };
    };
    const measuredPixels = new WeakMap();
    const raw = (image, width = image.width, height = image.height) => {
      let sizes = measuredPixels.get(image); const key = `${width}x${height}`;
      if (sizes?.has(key)) return sizes.get(key);
      const target = surface(width, height);
      if (width !== image.width || height !== image.height) {
        // Match tint's pixel roundtrip before measuring downsampled alpha/RGB.
        // GPU-backed prepared canvases and CPU ImageData canvases can use
        // different edge filters when resized directly in Chromium.
        const original = surface(image.width, image.height), pixels = original.ctx.createImageData(image.width, image.height);
        pixels.data.set(raw(image)); original.ctx.putImageData(pixels, 0, 0);
        target.ctx.drawImage(original.canvas, 0, 0, width, height); original.canvas.width = original.canvas.height = 0;
      } else target.ctx.drawImage(image, 0, 0, width, height);
      const data = target.ctx.getImageData(0, 0, width, height).data; target.canvas.width = target.canvas.height = 0;
      if (!sizes) { sizes = new Map(); measuredPixels.set(image, sizes); } sizes.set(key, data); return data;
    };
    const hash = data => { let value = 2166136261; for (const byte of data) value = Math.imul(value ^ byte, 16777619); return (value >>> 0).toString(16); };
    const hsv = (r, g, b) => {
      const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
      const hue = delta === 0 ? 0 : ((max === r ? (g - b) / delta : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4) * 60 + 360) % 360;
      return [hue, max ? delta / max : 0, max / 255];
    };
    const frames = [], bodies = new Set(), masks = new Set(), images = [], failures = [], staticComparisons = [];
    const check = (condition, message) => { if (!condition) failures.push(message); };
    const alphaIslands = (data, side) => {
      const seen = new Uint8Array(side * side), queue = new Int32Array(side * side), components = [];
      for (let start = 0; start < seen.length; start++) {
        if (seen[start] || data[start * 4 + 3] < 24) continue;
        let read = 0, write = 1, area = 0, minX = side, minY = side, maxX = -1, maxY = -1;
        queue[0] = start; seen[start] = 1;
        while (read < write) {
          const point = queue[read++], x = point % side, y = Math.floor(point / side); area++;
          minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy || x + dx < 0 || x + dx >= side || y + dy < 0 || y + dy >= side) continue;
            const next = (y + dy) * side + x + dx;
            if (!seen[next] && data[next * 4 + 3] >= 24) { seen[next] = 1; queue[write++] = next; }
          }
        }
        components.push({ area, bounds: [minX, minY, maxX, maxY] });
      }
      components.sort((a, b) => b.area - a.area);
      const limit = Math.max(8, Math.round(side * side * 0.0005));
      return { alphaThreshold: 24, side, limit, count: components.length, largestArea: components[0]?.area ?? 0,
        maximumSecondary: components[1]?.area ?? 0, nontrivialSecondary: components.slice(1).filter(component => component.area >= limit),
        secondary: components.slice(1).filter(component => component.area >= 4).slice(0, 8) };
    };
    const sourceFrames = async path => {
      const bitmap = await createImageBitmap(new Blob([parsed.files.get(path)], { type: 'image/png' }));
      const target = surface(bitmap.width, bitmap.height); target.ctx.drawImage(bitmap, 0, 0); bitmap.close();
      const cells = Array.from({ length: 12 }, (_, frame) => target.ctx.getImageData(frame % 4 * 192, Math.floor(frame / 4) * 192, 192, 192).data);
      target.canvas.width = target.canvas.height = 0; return cells;
    };
    for (let level = 0; level < 10; level++) {
      const source = mod.levels[level], fixed = fallback.levels[level];
      const design = mod.manifest.assets.cells[level], authoredBodies = await sourceFrames(design.image), authoredMasks = await sourceFrames(design.mask);
      check(!fixed.animation, `static level${level + 1} unexpectedly has a sheet`);
      for (const [state, sequence] of Object.entries(source.animation)) for (let frame = 0; frame < sequence.length; frame++) {
        const item = sequence[frame], pixels = raw(item.image), mask = raw(item.mask);
        const index = ({ movement: 0, chase: 1, attack: 2 }[state]) * 4 + frame, authored = authoredBodies[index], authoredMask = authoredMasks[index];
        bodies.add(item.image); masks.add(item.mask);
        const stats = { level: level + 1, state, frame, hash: hash(pixels), maskHash: hash(mask), visible: 0, solid: 0,
          tintable: 0, protected: 0, violetSamples: 0, violetMaskErrors: 0, paleSamples: 0, paleMaskErrors: 0,
          orangeSamples: 0, orangeMaskErrors: 0, blackSamples: 0, blackMaskErrors: 0, malformedMaskPixels: 0,
          authoredAlphaIslands: alphaIslands(authored, 192), preparedAlphaIslands: alphaIslands(pixels, 144) };
        for (let p = 0; p < pixels.length; p += 4) {
          if (mask[p] !== mask[p + 1] || mask[p] !== mask[p + 2] || mask[p + 3] !== 255) stats.malformedMaskPixels++;
          if (pixels[p + 3] <= 8) continue; stats.visible++;
          if (pixels[p + 3] >= 240) stats.solid++;
          if (mask[p] >= 240) stats.tintable++; if (mask[p] <= 1) stats.protected++;
        }
        // Audit authored192px material classes before the loader downsamples
        // masks and body edges together. Resampled boundary colors are blends.
        for (let p = 0; p < authored.length; p += 4) {
          if (authored[p + 3] < 240) continue;
          const [hue, saturation, value] = hsv(authored[p], authored[p + 1], authored[p + 2]);
          if (hue >= 272 && hue <= 288 && saturation >= 0.65 && value >= 0.4) {
            stats.violetSamples++; if (authoredMask[p] < 240) stats.violetMaskErrors++;
          }
          if (saturation <= 0.16 && value >= 0.6) { stats.paleSamples++; if (authoredMask[p] > 1) stats.paleMaskErrors++; }
          if (hue >= 5 && hue <= 65 && saturation >= 0.5 && value >= 0.3) {
            stats.orangeSamples++; if (authoredMask[p] > 1) stats.orangeMaskErrors++;
          }
          if (value <= 0.09) { stats.blackSamples++; if (authoredMask[p] > 1) stats.blackMaskErrors++; }
        }
        check(item.image.width === 144 && item.mask.width === 144 && item.image.height === 144 && item.mask.height === 144, 'adaptive prepared body/mask must be144square');
        check(stats.visible > 100 && stats.solid > 100 && stats.visible < 144 * 144 - 100, `level${level + 1}/${state}/${frame} needs visible, near-opaque art and transparent surroundings`);
        check(stats.tintable > 10 && stats.protected > 100, `level${level + 1}/${state}/${frame} needs both crystal and protected materials`);
        check(stats.authoredAlphaIslands.nontrivialSecondary.length === 0 && stats.preparedAlphaIslands.nontrivialSecondary.length === 0,
          `level${level + 1}/${state}/${frame} contains disconnected alpha fragments`);
        check(stats.malformedMaskPixels === 0 && stats.violetMaskErrors === 0 && stats.paleMaskErrors === 0 && stats.orangeMaskErrors === 0 && stats.blackMaskErrors === 0,
          `level${level + 1}/${state}/${frame} mask targets the wrong color/material`);
        if (state === 'movement' && frame === 0) {
          const fixedPixels = raw(fixed.image);
          let maxAlphaDifference = 0, maxPremultipliedRGBDifference = 0, alphaDifference = 0, premultipliedRGBDifference = 0;
          for (let p = 0; p < authored.length; p += 4) {
            const alpha = Math.abs(fixedPixels[p + 3] - authored[p + 3]);
            maxAlphaDifference = Math.max(maxAlphaDifference, alpha); alphaDifference += alpha;
            for (let channel = 0; channel < 3; channel++) {
              const difference = Math.abs(fixedPixels[p + channel] * fixedPixels[p + 3] / 255 - authored[p + channel] * authored[p + 3] / 255);
              maxPremultipliedRGBDifference = Math.max(maxPremultipliedRGBDifference, difference); premultipliedRGBDifference += difference;
            }
          }
          check(maxAlphaDifference <= 2 && maxPremultipliedRGBDifference <= 2,
            `static level${level + 1} differs from authored movement frame0 beyond two premultiplied byte levels`);
          check(hash(raw(fixed.mask)) === hash(authoredMask), `static level${level + 1} mask differs from authored movement frame0`);
          const target = surface(144, 144); target.ctx.imageSmoothingQuality = 'high'; target.ctx.drawImage(fixed.image, 0, 0, 144, 144);
          const resized = target.ctx.getImageData(0, 0, 144, 144).data; let alphaError = 0, rgbError = 0, rgbSamples = 0;
          for (let p = 0; p < pixels.length; p += 4) {
            alphaError += Math.abs(pixels[p + 3] - resized[p + 3]);
            if (pixels[p + 3] >= 240 && resized[p + 3] >= 240) for (let channel = 0; channel < 3; channel++) {
              rgbError += Math.abs(pixels[p + channel] - resized[p + channel]); rgbSamples++;
            }
          }
          const comparison = { level: level + 1, sourceHash: hash(authored), staticHash: hash(fixedPixels),
            maxAlphaDifference, maxPremultipliedRGBDifference, meanAuthoredAlphaError: alphaDifference / (192 * 192),
            meanAuthoredPremultipliedRGBError: premultipliedRGBDifference / (192 * 192 * 3),
            meanAlphaError: alphaError / (144 * 144), meanSolidRGBError: rgbError / Math.max(1, rgbSamples) };
          staticComparisons.push(comparison);
          check(comparison.meanAlphaError < 2 && comparison.meanSolidRGBError < 3, `static level${level + 1} differs after matching the144px animated size`);
        }
        frames.push(stats);
      }
    }
    check(bodies.size === 120 && masks.size === 120, 'all120 body and mask crops must be prepared');
    check(new Set(frames.map(frame => frame.hash)).size === 120, 'all120 movement/chase/attack poses must be distinct');
    // Keep every test hue away from the source violet hue so each faction must
    // produce a measurable color change, including the last six factions.
    const testPalette = ['#22cc66', '#3388dd', '#dd3333', '#ee9933', '#dddd22', '#88cc22', '#33cc33', '#22cccc'];
    const settingsFor = count => normalizeSettings({ ...mod.manifest.settings, factionMode: count > 0, factionCount: count || 2,
      factionColors: testPalette, lightFactionColors: testPalette,
      showLifeAnimations: false, showBirthEchoes: false, showNames: false, showCellBlobs: false });
    const graphics = new ModGraphics(mod, surface); graphics.prepare(settingsFor(0));
    const fitChecks = mod.levels.map((level, index) => {
      const fit = graphics.bodyFit(level), r = 32, bounds = fit?.bounds;
      const visibleWidth = bounds ? (bounds[2] - bounds[0]) * fit.width * r : 0;
      const visibleHeight = bounds ? (bounds[3] - bounds[1]) * fit.height * r : 0;
      const frameFits = Object.entries(level.animation).flatMap(([state, sequence]) => sequence.map((frame, frameIndex) => {
        const data = raw(frame.image), w = frame.image.width, h = frame.image.height;
        let left = w, top = h, right = 0, bottom = 0;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (data[(y * w + x) * 4 + 3] > 8) {
          left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
        }
        const drawnWidth = (right - left) / w * fit.width * r, drawnHeight = (bottom - top) / h * fit.height * r;
        return { state, frame: frameIndex, alphaBounds: [left, top, right, bottom], drawnWidth, drawnHeight,
          shorterAxis: Math.min(drawnWidth, drawnHeight) };
      }));
      const result = { level: index + 1, radius: r, contactDiameter: r * 2, visibleWidth, visibleHeight,
        shorterAxis: Math.min(visibleWidth, visibleHeight), minimumFrameShortAxis: Math.min(...frameFits.map(frame => frame.shorterAxis)),
        leadingEdge: fit?.visibleBounds ? fit.left + fit.visibleBounds[2] * fit.width : null, frameFits, fit };
      check(fit && result.shorterAxis >= r * 2 && frameFits.every(frame => frame.shorterAxis >= r * 2 - 1e-7)
        && Math.abs(result.minimumFrameShortAxis - r * 2) < 1e-7,
      `level${index + 1} does not fill the contact diameter in every animation pose`);
      check(graphics.normalLevels[index].fit === fit, `level${index + 1} does not reuse registered fit geometry`);
      check(Math.abs(result.leadingEdge - 1) < 1e-7, `level${index + 1} front edge is not anchored at the physical radius`);
      return result;
    });
    const priorManifest = JSON.parse(new TextDecoder().decode(parsed.files.get('mod.json')));
    priorManifest.options.spriteFit = 'contain';
    const priorArchive = encoded.before ? decode(encoded.before) : zipSync({ ...Object.fromEntries(parsed.files),
      'mod.json': strToU8(JSON.stringify(priorManifest)) }, { level: 0 });
    const priorMod = await prepareModArchive(priorArchive), priorGraphics = new ModGraphics(priorMod, surface);
    priorGraphics.prepare(settingsFor(0));
    const touching = surface(1200, 1040);
    touching.ctx.fillStyle = '#211d27'; touching.ctx.fillRect(0, 0, 1200, 1040);
    touching.ctx.fillStyle = '#ffe0b7'; touching.ctx.font = 'bold 28px sans-serif';
    touching.ctx.fillText('Emberkin Caldera · identical contact geometry', 36, 46);
    touching.ctx.fillStyle = '#d9c6d0'; touching.ctx.font = '20px sans-serif';
    touching.ctx.fillText('Before', 262, 88); touching.ctx.fillText('Cropped + diameter fit', 783, 88);
    const contactPairs = [];
    for (const [row, level] of [1, 5, 10].entries()) {
      const y = 230 + row * 280, radius = 32;
      touching.ctx.fillStyle = '#d9c6d0'; touching.ctx.font = '17px sans-serif';
      touching.ctx.fillText(`Level ${level} · radius32 · center distance64`, 36, y + 90);
      for (const [column, instance] of [[0, priorGraphics], [1, graphics]]) {
        const center = 300 + column * 600;
        const cells = [center - radius, center + radius].map((x, index) => ({
          id: index + 1, level, x, y, radius, angle: index ? Math.PI : 0, state: 'wandering', bornAt: -100,
        }));
        instance.drawHeads(touching.ctx, cells, 0, settingsFor(0), 1200, 1);
        touching.ctx.save(); touching.ctx.strokeStyle = '#fff8'; touching.ctx.lineWidth = 1; touching.ctx.setLineDash([4, 4]);
        for (const cell of cells) { touching.ctx.beginPath(); touching.ctx.arc(cell.x, cell.y, radius, 0, Math.PI * 2); touching.ctx.stroke(); }
        touching.ctx.restore();
        contactPairs.push({ level, version: column ? 'corrected' : 'before', radius,
          centerDistance: cells[1].x - cells[0].x, angles: cells.map(cell => cell.angle), time: 0 });
      }
    }
    images.push({ name: 'emberkin-contact-before-after.png', base64: touching.canvas.toDataURL().split(',')[1] });
    priorGraphics.dispose(); priorMod.dispose();
    const context = new Proxy({ images: [] }, { get: (target, key) => key === 'drawImage' ? (...args) => target.images.push(args) : target[key] ?? (() => {}) });
    let selectionChecks = 0;
    for (let level = 0; level < 10; level++) for (const state of ['wandering', 'chasing', 'attacking', 'fleeing']) for (let frame = 0; frame <= 4; frame++) {
      const cell = { id: 1, level: level + 1, state, x: 100, y: 100, angle: 0, radius: 30, bornAt: -100 };
      context.images.length = 0; graphics.drawHeads(context, [cell], frame / 8, settingsFor(0), 200, 1);
      const expected = mod.levels[level].animation[state === 'chasing' ? 'chase' : state === 'attacking' ? 'attack' : 'movement'][frame % 4].image;
      const atlas = graphics.atlasSprites.get(expected), actual = context.images[0];
      check(atlas ? actual[0] === atlas.canvas && actual[1] === atlas.sx && actual[2] === atlas.sy : actual[0] === expected,
        `level${level + 1}/${state}/frame${frame} selected the wrong row or fallback`); selectionChecks++;
    }
    const simulation = new Simulation(500, 400, { ...settingsFor(0), initialCells: 1, maxCells: 20,
      minimumWalkableDesktop: 100, minimumWalkableMobile: 100, combatFailChance: 0, downgradeChance: 1,
      newbornMaturityPeriod: 0, autoRestart: false }, () => 0.5);
    simulation.cells = []; simulation.byId.clear(); simulation.contacts.clear(); simulation.pendingContacts.length = 0;
    simulation.time = 10.1875;
    const attacker = simulation.addCell({ level: 4, x: 200, y: 200, angle: 0 }), opponent = simulation.addCell({ level: 2, x: 350, y: 200, angle: Math.PI });
    opponent.x = attacker.x + attacker.radius + opponent.radius; opponent.y = attacker.y;
    let combatRandomDraws = 0; simulation.random = () => { combatRandomDraws++; return 0.5; }; simulation.resolveContacts();
    check(attacker.attackedAt === simulation.time && simulation.stats.fights === 1 && combatRandomDraws === 2, 'real combat did not retain its timestamp and existing two rolls');
    attacker.state = 'chasing'; attacker.bornAt = -100;
    const snapshot = () => JSON.stringify(simulation.cells.map(cell => ({ id: cell.id, x: cell.x, y: cell.y, angle: cell.angle,
      level: cell.level, state: cell.state, attackedAt: cell.attackedAt, eaten: cell.eaten, cooldown: cell.cooldown })));
    const beforeDrawing = snapshot(), attackCueChecks = [];
    const moments = [{ time: simulation.time - 0.125, clip: 'chase' }, ...Array.from({ length: 4 }, (_, frame) => ({ time: simulation.time + frame / 8, clip: 'attack', frame })),
      { time: simulation.time + 0.5, clip: 'chase' }];
    for (const moment of moments) {
      context.images.length = 0; graphics.drawHeads(context, [attacker], moment.time, settingsFor(0), 500, 1);
      const frame = moment.frame ?? Math.floor(moment.time * 8) % 4, expected = mod.levels[attacker.level - 1].animation[moment.clip][frame].image;
      const atlas = graphics.atlasSprites.get(expected), actual = context.images[0];
      const correct = atlas ? actual[0] === atlas.canvas && actual[1] === atlas.sx && actual[2] === atlas.sy : actual[0] === expected;
      check(correct, `real attack cue at${moment.time} should select${moment.clip}/${frame}`);
      attackCueChecks.push({ time: moment.time, clip: moment.clip, frame, correct });
    }
    check(snapshot() === beforeDrawing && combatRandomDraws === 2, 'drawing changed combat state or consumed randomness');
    graphics.dispose();
    const factionChecks = []; let paletteGraphics;
    for (const count of [2, 8]) {
      const graphics = new ModGraphics(mod, surface), settings = settingsFor(count); graphics.prepare(settings);
      const result = { factions: count, checkedFrames: 0, sourceFallbacks: 0, protectedSamples: 0, protectedErrors: 0,
        crystalSamples: 0, crystalChanged: 0, alphaSamples: 0, alphaErrors: 0, sizes: {}, variantPixels: graphics.variantPixels,
        maximumVariantPixels: graphics.maximumVariantPixels, untintedFrames: [] };
      for (let faction = 0; faction < count; faction++) for (let level = 0; level < 10; level++) for (const state of ['movement', 'chase', 'attack']) for (let frame = 0; frame < 4; frame++) {
        const original = mod.levels[level].animation[state][frame], tinted = graphics.variants[faction][level].animation[state][frame].image;
        if (tinted === original.image) result.sourceFallbacks++;
        const width = tinted.width, height = tinted.height;
        check(width >= 64 && width <= 192 && height >= 64 && height <= 192, `${count}factions produced an invalid variant resolution`);
        result.sizes[`${width}x${height}`] = (result.sizes[`${width}x${height}`] || 0) + 1;
        const source = raw(original.image, width, height), mask = raw(original.mask, width, height), actual = raw(tinted);
        const brightness = 0.65 + level * 0.035;
        let frameCrystalSamples = 0, frameCrystalChanged = 0;
        for (let p = 0; p < source.length; p += 4) if (source[p + 3] >= 240 && mask[p] >= 250) {
          frameCrystalSamples++;
          if ([0, 1, 2].reduce((sum, channel) => sum + Math.abs(actual[p + channel] - source[p + channel] * brightness), 0) > 25) frameCrystalChanged++;
        }
        result.crystalSamples += frameCrystalSamples; result.crystalChanged += frameCrystalChanged;
        if (!frameCrystalSamples || frameCrystalChanged / frameCrystalSamples < 0.95)
          result.untintedFrames.push({ faction, level: level + 1, state, frame, samples: frameCrystalSamples, changed: frameCrystalChanged });
        for (let y = 2; y < height - 2; y += 3) for (let x = 2; x < width - 2; x += 3) {
          const p = (y * width + x) * 4;
          result.alphaSamples++; if (Math.abs(actual[p + 3] - source[p + 3]) > 3) result.alphaErrors++;
          if (source[p + 3] < 240) continue;
          const neighbors = [-2, 0, 2].flatMap(dy => [-2, 0, 2].map(dx => ((y + dy) * width + x + dx) * 4));
          if (neighbors.every(index => mask[index] <= 1)) {
            result.protectedSamples++;
            if ([0, 1, 2].some(channel => Math.abs(actual[p + channel] - source[p + channel] * brightness) > 8)) result.protectedErrors++;
          }
        }
        result.checkedFrames++;
      }
      check(result.checkedFrames === count * 120 && result.sourceFallbacks === 0, `${count}factions lost animated tint variants`);
      check(result.variantPixels <= result.maximumVariantPixels, `${count}factions exceeded the derived budget`);
      check(result.protectedSamples > 100 && result.protectedErrors / result.protectedSamples < 0.005, `${count}factions recolored protected materials`);
      check(result.crystalSamples > 100 && result.crystalChanged / result.crystalSamples > 0.95 && result.untintedFrames.length === 0,
        `${count}factions failed to recolor every crystal frame`);
      check(result.alphaErrors / Math.max(1, result.alphaSamples) < 0.005, `${count}factions changed body alpha`);
      factionChecks.push(result);
      if (count === 8) paletteGraphics = graphics; else graphics.dispose();
    }
    const lava = mod.terrain.playground, lavaPixels = lava.tiles.map(image => raw(image));
    check(lava.tiles.length === 4 && lava.tiles.every(image => image.width === 384 && image.height === 384), 'lava needs four prepared384px tiles');
    check(new Set(lavaPixels.map(hash)).size === 4, 'lava variations must be distinct');
    check(hash(raw(fallback.terrain.playground)) === hash(lavaPixels[0]), 'static fallback must use the exact quiet lava tile0');
    const edgeMatrix = vertical => lavaPixels.map(first => lavaPixels.map(second => {
      let error = 0;
      for (let index = 0; index < 384; index++) {
        const a = (vertical ? 383 * 384 + index : index * 384 + 383) * 4, b = (vertical ? index : index * 384) * 4;
        for (let channel = 0; channel < 3; channel++) error += Math.abs(first[a + channel] - second[b + channel]);
      }
      return Math.round(error / (384 * 3) * 100) / 100;
    }));
    const tileEdges = { units: 'Mean absolute RGB error,0–255; lower is smoother', horizontal: edgeMatrix(false), vertical: edgeMatrix(true) };
    check(Math.max(...tileEdges.horizontal.flat(), ...tileEdges.vertical.flat()) < 16, 'lava tile perimeter colors do not form quiet joins');
    const tileGraphics = new ModGraphics(mod, surface), tileSize = mod.manifest.options.tileSize;
    const placement = (columns, rows) => {
      const counts = [0, 0, 0, 0], positions = new Map(); let choiceHash = 2166136261;
      tileGraphics.drawPlayground({ drawImage(image, x, y, width, height) {
        const selected = lava.tiles.indexOf(image); counts[selected]++;
        positions.set(`${Math.round(x / width)},${Math.round(y / height)}`, selected);
        choiceHash = Math.imul(choiceHash ^ selected, 16777619);
      } }, columns * tileSize, rows * tileSize);
      return { counts, positions, choiceHash: (choiceHash >>> 0).toString(16) };
    };
    const firstTiles = placement(128, 128), repeatedTiles = placement(128, 128), resizedTiles = placement(129, 128);
    const tilePlacement = { samples: 16384, counts: firstTiles.counts, frequencies: firstTiles.counts.map(count => count / 16384),
      weights: [...lava.weights], choiceHash: firstTiles.choiceHash,
      repeatStable: firstTiles.choiceHash === repeatedTiles.choiceHash && [...firstTiles.positions].every(([key, value]) => repeatedTiles.positions.get(key) === value),
      resizeStable: [...firstTiles.positions].every(([key, value]) => resizedTiles.positions.get(key) === value) };
    check(firstTiles.positions.size === 16384 && firstTiles.counts.reduce((sum, count) => sum + count, 0) === 16384
      && resizedTiles.positions.size === 16512, 'lava did not cover every viewport tile');
    check(tilePlacement.frequencies.every((value, index) => Math.abs(value - tilePlacement.weights[index]) < 0.02)
      && tilePlacement.repeatStable && tilePlacement.resizeStable, 'lava weights or stable coordinate placement changed');
    tileGraphics.dispose();
    const materials = surface(1024, 640); materials.ctx.fillStyle = '#2c2933'; materials.ctx.fillRect(0, 0, 1024, 640);
    materials.ctx.fillStyle = '#f6e8e1'; materials.ctx.font = '18px sans-serif';
    lava.tiles.forEach((image, index) => {
      materials.ctx.fillText(`Lava${index + 1} / ${Math.round(lava.weights[index] * 100)}%`, index * 256 + 12, 24);
      materials.ctx.drawImage(image, index * 256, 40, 256, 256);
    });
    materials.ctx.fillText('Basalt terrain', 12, 332); materials.ctx.drawImage(mod.terrain.filler, 0, 348, 256, 256);
    materials.ctx.fillText('Coast rim', 300, 332); materials.ctx.drawImage(mod.terrain.border, 288, 370, 512, 64);
    images.push({ name: 'emberkin-materials.png', base64: materials.canvas.toDataURL().split(',')[1] });
    const effects = {};
    for (const role of ['birth', 'death']) {
      const effect = mod[role]; effects[role] = [];
      for (let frame = 0; frame < 4; frame++) {
        const target = surface(128, 128); target.ctx.drawImage(effect.canvas, frame * 128, 0, 128, 128, 0, 0, 128, 128);
        const data = target.ctx.getImageData(0, 0, 128, 128).data;
        effects[role].push({ frame, hash: hash(data), visible: data.filter((value, index) => index % 4 === 3 && value > 8).length });
      }
      check(new Set(effects[role].map(frame => frame.hash)).size === 4 && effects[role].every(frame => frame.visible > 10), `${role}needs four visible distinct frames`);
    }
    const effectSheet = surface(868, 384), effectGraphics = new ModGraphics(mod, surface);
    effectSheet.ctx.fillStyle = '#40313a'; effectSheet.ctx.fillRect(0, 0, 868, 384); effectSheet.ctx.fillStyle = '#f6e8e1'; effectSheet.ctx.font = '18px sans-serif';
    for (const [row, role] of ['birth', 'death'].entries()) {
      effectSheet.ctx.fillText(role, 12, row * 192 + 96);
      for (let frame = 0; frame < 4; frame++) effectGraphics.drawEffect(effectSheet.ctx, mod[role],
        { x: 196 + frame * 192, y: row * 192 + 96, angle: 0 }, frame / 4, 128, 1);
    }
    images.push({ name: 'emberkin-effects.png', base64: effectSheet.canvas.toDataURL().split(',')[1] }); effectGraphics.dispose();
    const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;
    const scene = (width, height, count = 10, factions = 0, state = 'wandering') => {
      const settings = settingsFor(factions), columns = count > 20 ? 20 : width < 600 ? 2 : 5, rows = Math.ceil(count / columns);
      const cells = Array.from({ length: count }, (_, index) => {
        const level = width < 600 && count === 6 ? [1, 3, 5, 6, 8, 10][index] : index % 10 + 1;
        return { id: index + 1, level, factionId: factions ? Math.floor(index / 10) % factions : null,
          state: state === 'attacking' ? 'chasing' : state, ...(state === 'attacking' ? { attackedAt: 0 } : {}),
          radius: count > 20 ? 8 + level * 0.5 : settings.baseRadius * settings.radiusGrowth ** (level - 1),
          x: (index % columns + 0.5) * width / columns, y: height * (0.25 + Math.floor(index / columns) * 0.5 / Math.max(1, rows - 1)),
          angle: index % 2 ? Math.PI : 0, bornAt: -100, tail: [], memory: [], alive: true, eaten: 0 };
      });
      const definitions = [{ kind: 'border', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.09 }, { x: 0.65, y: 0.12 }, { x: 0.3, y: 0.075 }, { x: 0, y: 0.11 }] },
        { kind: 'border', points: [{ x: 0, y: 0.91 }, { x: 0.35, y: 0.87 }, { x: 0.7, y: 0.925 }, { x: 1, y: 0.9 }, { x: 1, y: 1 }, { x: 0, y: 1 }] }];
      if (!factions && width > 600 && count === 10) definitions.push({ kind: 'island', centerX: 0.5, centerY: 0.5, spanX: 0.24, spanY: 0.14,
        area: 0.022, physicalAspect: 0.24 * width / (0.14 * height), points: [
          { x: 0.38, y: 0.48 }, { x: 0.44, y: 0.435 }, { x: 0.5, y: 0.47 }, { x: 0.56, y: 0.43 },
          { x: 0.62, y: 0.5 }, { x: 0.565, y: 0.56 }, { x: 0.5, y: 0.535 }, { x: 0.44, y: 0.57 }] });
      return { settings, simulation: { cells, time: 0, environment: new Environment(width, height, definitions, 80), corpses: [], deathEvents: [], birthEchoes: [] } };
    };
    const renderChecks = [];
    const render = (name, width, height, count, factions, state, quality = 'high', capture = true, shared = null) => {
      const target = shared ? { canvas: shared.canvas } : surface(width, height), renderer = shared ?? new CanvasRenderer(target.canvas);
      if (!shared) { renderer.resize({ width, height, dpr: 1 }); renderer.setMod(mod); }
      const { settings, simulation } = scene(width, height, count, factions, state);
      const draw = time => { simulation.time = time; return { ...renderer.render({ simulation, settings, profile: QUALITY_PROFILES[quality], nowMs: time * 1000 }) }; };
      draw(0); draw(0.125); let pixelReads = 0, allocations = 0;
      const prototypes = [globalThis.CanvasRenderingContext2D?.prototype, globalThis.OffscreenCanvasRenderingContext2D?.prototype].filter(Boolean);
      const originalReads = prototypes.map(prototype => prototype.getImageData), originalCreate = document.createElement;
      prototypes.forEach((prototype, index) => { prototype.getImageData = function(...args) { pixelReads++; return originalReads[index].apply(this, args); }; });
      document.createElement = function(tag, ...args) { if (String(tag).toLowerCase() === 'canvas') allocations++; return originalCreate.call(this, tag, ...args); };
      const OriginalOffscreenCanvas = globalThis.OffscreenCanvas;
      if (OriginalOffscreenCanvas) globalThis.OffscreenCanvas = new Proxy(OriginalOffscreenCanvas, {
        construct(target, args, newTarget) { allocations++; return Reflect.construct(target, args, newTarget); } });
      let warm;
      try { for (let frame = 0; frame < 8; frame++) warm = draw(frame / 8); }
      finally {
        prototypes.forEach((prototype, index) => { prototype.getImageData = originalReads[index]; });
        document.createElement = originalCreate; if (OriginalOffscreenCanvas) globalThis.OffscreenCanvas = OriginalOffscreenCanvas;
      }
      if (capture) for (let frame = 0; frame < 4; frame++) {
        draw(frame / 8); const base64 = target.canvas.toDataURL('image/png').split(',')[1];
        if (frame === 0) images.push({ name: `${name}.png`, base64 });
        if (['emberkin-movement', 'emberkin-chase', 'emberkin-attack'].includes(name)) images.push({ name: `${name}-0${frame}.png`, base64 });
      }
      renderChecks.push({ name, quality, population: count, factions, state, pixelReads, allocations,
        warm: { modDrawCalls: warm.modDrawCalls, spriteBuilds: warm.modSpriteBuilds, environmentBuilds: warm.environmentBuilds, modBytes: warm.modBytes } });
      check(warm.modDrawCalls === count && warm.modSpriteBuilds === 0 && warm.environmentBuilds === 0 && pixelReads === 0 && allocations === 0, `${name}warm cache/count regression`);
      if (!shared) renderer.dispose();
    };
    render('emberkin-movement', 1440, 900, 10, 0, 'wandering'); render('emberkin-chase', 1440, 900, 10, 0, 'chasing');
    render('emberkin-attack', 1440, 900, 10, 0, 'attacking');
    render('emberkin-population', 1440, 900, 20, 0, 'wandering');
    render('emberkin-mobile', 420, 900, 6, 0, 'wandering'); render('emberkin-factions', 1440, 900, 20, 2, 'wandering');
    const stressCanvas = surface(1440, 900), stressRenderer = new CanvasRenderer(stressCanvas.canvas);
    stressRenderer.resize({ width: 1440, height: 900, dpr: 1 }); stressRenderer.setMod(mod);
    for (const quality of ['high', 'low']) for (const count of [20, 100]) render(`emberkin-${quality}-${count}`, 1440, 900, count, 8, 'chasing', quality, false, stressRenderer);
    stressRenderer.dispose();
    const contact = surface(1664, 1500); contact.ctx.fillStyle = '#2c2933'; contact.ctx.fillRect(0, 0, contact.canvas.width, contact.canvas.height);
    contact.ctx.fillStyle = '#f6e8e1'; contact.ctx.font = '18px sans-serif';
    mod.levels.forEach((level, index) => {
      contact.ctx.fillText(`Level${index + 1}`, 8, index * 150 + 80);
      [...level.animation.movement, ...level.animation.chase, ...level.animation.attack].forEach((frame, column) => contact.ctx.drawImage(frame.image, 112 + column * 128, index * 150 + 10, 128, 128));
    });
    images.push({ name: 'emberkin-all-poses.png', base64: contact.canvas.toDataURL().split(',')[1] });
    const palette = paletteGraphics, paletteSettings = settingsFor(8);
    const sheet = surface(1320, 1200); sheet.ctx.fillStyle = '#2c2933'; sheet.ctx.fillRect(0, 0, 1320, 1200); sheet.ctx.font = '18px sans-serif';
    for (let faction = 0; faction < 8; faction++) {
      sheet.ctx.fillStyle = paletteSettings.factionColors[faction]; sheet.ctx.fillRect(8, faction * 150 + 55, 30, 30);
      for (let level = 0; level < 10; level++) sheet.ctx.drawImage(palette.variants[faction][level].animation.movement[0].image, 48 + level * 126, faction * 150 + 10, 126, 126);
    }
    images.push({ name: 'emberkin-eight-palettes.png', base64: sheet.canvas.toDataURL().split(',')[1] }); palette.dispose();
    let activeSettings = normalizeSettings({ backgroundColor: '#123456' }), current = null, commits = 0;
    const controller = createModController({ renderer: { setMod(value) { current = value; } }, getSettings: () => activeSettings,
      setSettings(value) { activeSettings = value; }, refresh() {}, notify() {}, committed() { commits++; } });
    const imported = await controller.load(archive, 'emberkin-caldera.hymod'), active = controller.active, baseline = JSON.stringify(activeSettings), committedBefore = commits;
    let restoredSettings = normalizeSettings({ ...activeSettings, baseSpeed: 81 }), restoredCurrent = null;
    const restoredController = createModController({ renderer: { setMod(value) { restoredCurrent = value; } }, getSettings: () => restoredSettings,
      setSettings(value) { restoredSettings = value; }, refresh() {}, notify() {} });
    const restored = await restoredController.restore();
    const reload = { restored, activeId: restoredController.active?.manifest.id, sameRendererMod: restoredCurrent === restoredController.active,
      editedBaseSpeed: restoredSettings.baseSpeed, bodySide: restoredController.active?.levels[0].image.width };
    check(restored && reload.activeId === mod.manifest.id && reload.sameRendererMod && reload.editedBaseSpeed === 81 && reload.bodySide === 144,
      'restoring a stored Emberkin session lost its graphics or later user edits');
    const files = Object.fromEntries(parseModArchive(archive).files), source = JSON.parse(new TextDecoder().decode(files['mod.json'])), rejected = [];
    for (const mutate of [value => { value.formatVersion = 99; }, value => { value.assets.cells[0].chase_line = 3; },
      value => { value.assets.cells[0].attack_line = 3; }, value => { value.assets.cells[0].attack_frames = 5; }]) {
      const invalid = structuredClone(source); mutate(invalid);
      const accepted = await controller.load(zipSync({ ...files, 'mod.json': strToU8(JSON.stringify(invalid)) }, { level: 0 }), 'invalid.hymod');
      rejected.push({ accepted, sameActive: controller.active === active && current === active,
        sameSettings: JSON.stringify(activeSettings) === baseline, status: controller.status });
    }
    const atomic = { imported, rejected, commitsBefore: committedBefore, commitsAfter: commits,
      staticImported: await controller.load(staticArchive, 'emberkin-caldera-static.hymod') };
    check(imported && rejected.every(item => !item.accepted && item.sameActive && item.sameSettings)
      && /newer|unsupported/.test(rejected[0].status) && rejected.slice(1).every(item => /zero-based/.test(item.status))
      && atomic.commitsBefore === atomic.commitsAfter && atomic.staticImported,
      'manual import invalid/future rejection changed the active mod/settings');
    await controller.unload(); await restoredController.unload();
    const pixelBytes = mod.pixelBytes, staticPixelBytes = fallback.pixelBytes; mod.dispose(); fallback.dispose();
    return { frames, bodyCrops: bodies.size, maskCrops: masks.size, staticComparisons, fitChecks, contactPairs, selectionChecks, attackCueChecks,
      combatRandomDraws, factionChecks, effects, tileEdges, tilePlacement, renderChecks, atomic, reload,
      pixelBytes, staticPixelBytes, failures, images };
  }, { ...Object.fromEntries(Object.entries(bytes).map(([key, value]) => [key, value.toString('base64')])) ,
    before: beforeBytes?.toString('base64') ?? null });
  const { images, ...measurements } = checked; Object.assign(report, measurements); report.images = [];
  for (const item of images) {
    const path = resolve(output, item.name), buffer = Buffer.from(item.base64, 'base64'); await writeFile(path, buffer);
    report.images.push({ path, bytes: buffer.length, sha256: createHash('sha256').update(buffer).digest('hex') });
  }
  assert.equal(checked.pixelBytes, 23511040); assert.equal(checked.staticPixelBytes, 4784128);
  assert.ok(checked.pixelBytes <= MOD_LIMITS.preparedPixelBytes);
  assert.equal(checked.failures.length, 0, checked.failures.join('\n'));
  report.images.push(await progressionPoster());
  report.animations = [];
  for (const state of ['movement', 'chase', 'attack']) {
    const path = resolve(output, `emberkin-${state}.gif`);
    await promisify(execFile)(argument('ffmpeg', 'ffmpeg'),
      ['-y', '-v', 'error', '-framerate', '8', '-i', resolve(output, `emberkin-${state}-%02d.png`), '-filter_complex',
        'split[a][b];[a]palettegen=stats_mode=full[p];[b][p]paletteuse=dither=sierra2_4a', '-frames:v', '4', '-loop', '0', path], { windowsHide: true });
    report.animations.push({ path, frames: 4, framesPerSecond: 8, bytes: (await stat(path)).size });
  }
  report.ok = true;
} catch (error) { report.error = error.stack ?? String(error); throw error; }
finally { await browser?.close(); await new Promise(done => server.close(done)); await writeFile(resolve(output, 'report.json'), JSON.stringify(report, null, 2) + '\n'); }
console.log(JSON.stringify({ ok: report.ok, report: resolve(output, 'report.json'), images: report.images.map(item => item.path), animations: report.animations }, null, 2));
