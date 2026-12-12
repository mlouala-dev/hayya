#!/usr/bin/env node
/** Real-archive content, selective-tint and cached-render checks for Sugarwild.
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
const output = resolve(root, argument('out', '.tmp/sugarwild-check'));
const paths = { animated: resolve(root, argument('archive', 'release/mods/sugarwild.hymod')),
  static: resolve(root, argument('static', 'release/mods/sugarwild-static.hymod')) };
const beforePath = argument('before', null);
const beforeBytes = beforePath ? await readFile(resolve(root, beforePath)) : null;
const bytes = Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([key, path]) => [key, await readFile(path)])));
const archives = Object.fromEntries(Object.entries(bytes).map(([key, value]) => [key, parseModArchive(value)]));
for (const [kind, { manifest, imageMetadata }] of Object.entries(archives)) {
  assert.equal(manifest.migratedFrom, kind === 'animated' ? 3 : 2);
  assert.equal(manifest.options.orientation, 'left-right');
  assert.equal(manifest.options.spriteFit, 'cover');
  assert.equal(manifest.options.spriteAnchor, 'front');
  assert.equal(manifest.version, '1.0.1');
  assert.equal(manifest.settings.baseRadius, 24);
  assert.equal(manifest.assets.cells.length, 10);
  assert.deepEqual(manifest.assets.cells.map(cell => cell.level), Array.from({ length: 10 }, (_, index) => index + 1));
  for (const cell of manifest.assets.cells) {
    assert.ok(cell.image && cell.mask && !cell.tail); assert.equal(cell.factionBaseHue ?? manifest.options.factionBaseHue, 330);
    for (const state of ['chase', 'attack']) for (const suffix of ['line', 'frames']) assert.equal(Object.hasOwn(cell, `${state}_${suffix}`), false);
    if (kind === 'animated') {
      assert.deepEqual([cell.columns, cell.rows, cell.frames, cell.flee_line, cell.flee_frames], [4, 2, 4, 1, 4]);
      for (const key of ['image', 'mask']) { const info = imageMetadata.get(cell[key]); assert.deepEqual([info.width, info.height], [768, 384]); }
    } else {
      for (const key of ['columns', 'rows', 'frames', 'flee_line', 'flee_frames']) assert.equal(Object.hasOwn(cell, key), false);
      for (const key of ['image', 'mask']) { const info = imageMetadata.get(cell[key]); assert.deepEqual([info.width, info.height], [192, 192]); }
    }
  }
  for (const role of ['playground', 'filler', 'border']) {
    const resource = manifest.assets.terrain[role]; assert.equal(typeof resource, 'string');
    const info = imageMetadata.get(resource); assert.deepEqual([info.width, info.height], role === 'border' ? [512, 64] : [320, 320]);
  }
  for (const role of ['birth', 'death']) assert.deepEqual([manifest.assets[role].frames, manifest.assets[role].columns, manifest.assets[role].rows], [4, 4, 1]);
}
await mkdir(output, { recursive: true });
const require = createRequire(import.meta.url); let playwright;
for (const candidate of ['playwright', process.env.HAYYA_PLAYWRIGHT_PATH,
  resolve(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')].filter(Boolean)) {
  try { playwright = require(candidate); break; } catch { /* Try the bundled optional development runtime. */ }
}
if (!playwright) throw Error('Set HAYYA_PLAYWRIGHT_PATH or install Playwright.');
const webRoot = resolve(root, 'web'), server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><title>Sugarwild validation</title><input id="mod-file" type="file">'); return; }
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
  archives: Object.fromEntries(Object.entries(bytes).map(([key, value]) => [key, { path: paths[key], bytes: value.length,
    sha256: createHash('sha256').update(value).digest('hex'), formatVersion: archives[key].manifest.migratedFrom }])) };
let browser;
try {
  browser = await playwright.chromium.launch(launch); report.browserVersion = browser.version();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const checked = await page.evaluate(async encoded => {
    const [{ prepareModArchive, parseModArchive }, { ModGraphics }, { CanvasRenderer }, { normalizeSettings }, { QUALITY_PROFILES },
      { generateEnvironment }, { createModController }, { zipSync, strToU8 }] = await Promise.all([
      import('/mods.js'), import('/mod-renderer.js'), import('/renderer.js'), import('/settings.js'), import('/quality.js'),
      import('/environment.js'), import('/mod-ui.js'), import('/vendor/fflate-0.8.2.js')]);
    const decode = value => Uint8Array.from(atob(value), character => character.charCodeAt(0));
    const archive = decode(encoded.animated), staticArchive = decode(encoded.static);
    const mod = await prepareModArchive(archive), fallback = await prepareModArchive(staticArchive);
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
    for (let level = 0; level < 10; level++) {
      const source = mod.levels[level], fixed = fallback.levels[level];
      check(!fixed.animation, `static level${level + 1} unexpectedly has a sheet`);
      for (const [state, sequence] of Object.entries(source.animation)) for (let frame = 0; frame < sequence.length; frame++) {
        const item = sequence[frame], pixels = raw(item.image), mask = raw(item.mask);
        bodies.add(item.image); masks.add(item.mask);
        const stats = { level: level + 1, state, frame, hash: hash(pixels), maskHash: hash(mask), visible: 0, solid: 0,
          tintable: 0, protected: 0, berrySamples: 0, berryMaskErrors: 0, ivorySamples: 0, ivoryMaskErrors: 0,
          otherMaterialSamples: 0, otherMaterialMaskErrors: 0, malformedMaskPixels: 0 };
        for (let p = 0; p < pixels.length; p += 4) {
          if (mask[p] !== mask[p + 1] || mask[p] !== mask[p + 2] || mask[p + 3] !== 255) stats.malformedMaskPixels++;
          if (pixels[p + 3] <= 8) continue; stats.visible++;
          if (pixels[p + 3] >= 240) stats.solid++;
          if (mask[p] >= 240) stats.tintable++; if (mask[p] <= 1) stats.protected++;
          if (pixels[p + 3] < 240) continue;
          const [hue, saturation, value] = hsv(pixels[p], pixels[p + 1], pixels[p + 2]);
          if (hue >= 322 && hue <= 338 && saturation >= 0.65 && value >= 0.4) {
            stats.berrySamples++; if (mask[p] < 240) stats.berryMaskErrors++;
          }
          if (saturation <= 0.16 && value >= 0.6) { stats.ivorySamples++; if (mask[p] > 1) stats.ivoryMaskErrors++; }
          if (hue >= 15 && hue <= 230 && saturation >= 0.2 && value >= 0.18) {
            stats.otherMaterialSamples++; if (mask[p] > 1) stats.otherMaterialMaskErrors++;
          }
        }
        check(item.image.width === 192 && item.mask.width === 192 && item.image.height === 192 && item.mask.height === 192, 'prepared body/mask must be192square');
        check(stats.visible > 100 && stats.solid > 100 && stats.visible < 192 * 192 - 100, `level${level + 1}/${state}/${frame} needs visible, near-opaque art and transparent surroundings`);
        check(stats.tintable > 10 && stats.protected > 100, `level${level + 1}/${state}/${frame} needs both jelly and protected materials`);
        check(stats.malformedMaskPixels === 0 && stats.berryMaskErrors === 0 && stats.ivoryMaskErrors === 0 && stats.otherMaterialMaskErrors === 0,
          `level${level + 1}/${state}/${frame} mask targets the wrong color/material`);
        if (state === 'movement' && frame === 0) {
          const fixedPixels = raw(fixed.image); let maxAlphaDifference = 0, maxPremultipliedRGBDifference = 0;
          for (let p = 0; p < pixels.length; p += 4) {
            maxAlphaDifference = Math.max(maxAlphaDifference, Math.abs(pixels[p + 3] - fixedPixels[p + 3]));
            for (let channel = 0; channel < 3; channel++) maxPremultipliedRGBDifference = Math.max(maxPremultipliedRGBDifference,
              Math.abs(pixels[p + channel] * pixels[p + 3] / 255 - fixedPixels[p + channel] * fixedPixels[p + 3] / 255));
          }
          staticComparisons.push({ level: level + 1, maxAlphaDifference, maxPremultipliedRGBDifference });
          check(maxAlphaDifference <= 1 && maxPremultipliedRGBDifference <= 1, `static level${level + 1} differs from movement frame0 beyond Canvas quantization`);
          check(hash(raw(fixed.mask)) === stats.maskHash, `static level${level + 1} mask differs from movement frame0`);
        }
        frames.push(stats);
      }
    }
    check(bodies.size === 80 && masks.size === 80, 'all80 body and mask crops must be prepared');
    check(new Set(frames.map(frame => frame.hash)).size === 80, 'all80 movement/flee poses must be distinct');
    // Keep every test hue away from the source berry hue so each faction must
    // produce a measurable color change, including the last six factions.
    const testPalette = ['#22cc66', '#4488ff', '#ffcc33', '#7733ff', '#aacc22', '#22cccc', '#66aa22', '#22ccaa'];
    const settingsFor = count => normalizeSettings({ ...mod.manifest.settings, factionMode: count > 0, factionCount: count || 2,
      factionColors: testPalette, lightFactionColors: testPalette,
      showLifeAnimations: false, showBirthEchoes: false, showNames: false, showCellBlobs: false });
    const graphics = new ModGraphics(mod, surface); graphics.prepare(settingsFor(0));
    const cropFits = [];
    for (const [index, level] of graphics.normalLevels.entries()) {
      const fit = level.fit, [left, top, right, bottom] = fit.bounds;
      const visibleWidth = (right - left) * fit.width, visibleHeight = (bottom - top) * fit.height;
      const entry = { level: index + 1, bounds: fit.bounds, frameWidthInRadii: fit.width, frameHeightInRadii: fit.height,
        visibleWidthInRadii: visibleWidth, visibleHeightInRadii: visibleHeight };
      cropFits.push(entry);
      check(Math.min(visibleWidth, visibleHeight) >= 2 - 1e-10, `level${index + 1} does not fill the contact diameter`);
      check(Math.abs(fit.width / fit.height - 1) < 1e-10, `level${index + 1} was stretched`);
      check(Math.abs(fit.left + fit.visibleBounds[2] * fit.width - 1) < 1e-10,
        `level${index + 1} does not keep its visible front at the original contact radius`);
      check(Math.max(right - left, bottom - top) > 0.97, `level${index + 1} retained a padded longest axis`);
      entry.poses = [];
      for (const [state, sequence] of Object.entries(mod.levels[index].animation)) for (const [frame, pose] of sequence.entries()) {
        const pixels = raw(pose.image), side = pose.image.width; let minX = side, minY = side, maxX = -1, maxY = -1;
        for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) if (pixels[(y * side + x) * 4 + 3] > 8) {
          minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
        }
        const width = (maxX - minX + 1) / side * fit.width;
        const height = (maxY - minY + 1) / side * fit.height;
        entry.poses.push({ state, frame, widthInRadii: width, heightInRadii: height });
        check(Math.min(width, height) >= 2 - 1e-10, `level${index + 1}/${state}/${frame} does not fill its contact diameter`);
      }
      check(Math.abs(Math.min(...entry.poses.map(pose => Math.min(pose.widthInRadii, pose.heightInRadii))) - 2) < 1e-10,
        `level${index + 1} does not use one stable limiting-pose fit`);
    }
    const context = new Proxy({ images: [] }, { get: (target, key) => key === 'drawImage' ? (...args) => target.images.push(args) : target[key] ?? (() => {}) });
    let selectionChecks = 0;
    for (let level = 0; level < 10; level++) for (const state of ['wandering', 'chasing', 'attacking', 'fleeing']) for (let frame = 0; frame <= 4; frame++) {
      const cell = { id: 1, level: level + 1, state, x: 100, y: 100, angle: 0, radius: 30, bornAt: -100, attackedAt: 0 };
      context.images.length = 0; graphics.drawHeads(context, [cell], frame / 8, settingsFor(0), 200, 1);
      const expected = mod.levels[level].animation[state === 'fleeing' ? 'flee' : 'movement'][frame % 4].image;
      const atlas = graphics.atlasSprites.get(expected), actual = context.images[0];
      check(atlas ? actual[0] === atlas.canvas && actual[1] === atlas.sx && actual[2] === atlas.sy : actual[0] === expected,
        `level${level + 1}/${state}/frame${frame} selected the wrong row or fallback`); selectionChecks++;
    }
    graphics.dispose();
    const beforeMod = encoded.before ? await prepareModArchive(decode(encoded.before)) : null;
    const pairPreview = surface(1200, 1640), pairChecks = [];
    pairPreview.ctx.fillStyle = '#f4e6ce'; pairPreview.ctx.fillRect(0, 0, 1200, 1640);
    pairPreview.ctx.fillStyle = '#56342d'; pairPreview.ctx.font = 'bold 28px sans-serif';
    pairPreview.ctx.fillText('Sugarwild · same contact radius, cropped artwork', 28, 42);
    pairPreview.ctx.font = '19px sans-serif'; pairPreview.ctx.fillText('Before', 240, 82); pairPreview.ctx.fillText('After', 800, 82);
    const oldGraphics = beforeMod ? new ModGraphics(beforeMod, surface) : null, newGraphics = new ModGraphics(mod, surface);
    const pairSettings = settingsFor(0); oldGraphics?.prepare(pairSettings); newGraphics.prepare(pairSettings);
    for (let level = 1; level <= 10; level++) {
      const y = 160 + (level - 1) * 148, radius = 34;
      pairPreview.ctx.fillStyle = '#56342d'; pairPreview.ctx.font = '18px sans-serif'; pairPreview.ctx.fillText(`Level ${level}`, 25, y + 7);
      for (const [label, art, center] of [['before', oldGraphics, 290], ['after', newGraphics, 850]]) {
        if (!art) continue;
        const cells = [{ id: 1, level, state: 'wandering', x: center - radius, y, angle: 0, radius, bornAt: -100 },
          { id: 2, level, state: 'wandering', x: center + radius, y, angle: Math.PI, radius, bornAt: -100 }];
        pairPreview.ctx.save(); pairPreview.ctx.strokeStyle = '#c4ad91'; pairPreview.ctx.lineWidth = 1;
        for (const cell of cells) { pairPreview.ctx.beginPath(); pairPreview.ctx.arc(cell.x, cell.y, cell.radius, 0, Math.PI * 2); pairPreview.ctx.stroke(); }
        art.drawHeads(pairPreview.ctx, cells, 0, pairSettings, 1200, 1); pairPreview.ctx.restore();
        const distance = Math.hypot(cells[0].x - cells[1].x, cells[0].y - cells[1].y);
        check(cells.every(cell => cell.radius === radius) && distance === radius * 2, `level${level}/${label} changed true contact geometry`);
        pairChecks.push({ level, label, radius, centerDistance: distance, fit: art.normalLevels[level - 1].fit ?? null });
      }
    }
    images.push({ name: 'sugarwild-contact-before-after.png', base64: pairPreview.canvas.toDataURL().split(',')[1] });
    oldGraphics?.dispose(); newGraphics.dispose(); beforeMod?.dispose();
    const factionChecks = []; let paletteGraphics;
    for (const count of [2, 8]) {
      const graphics = new ModGraphics(mod, surface), settings = settingsFor(count); graphics.prepare(settings);
      check(graphics.variants.every(levels => levels.every((level, index) => level.fit === graphics.normalLevels[index].fit)),
        `${count}faction tinting changed the stable silhouette fit`);
      const result = { factions: count, checkedFrames: 0, sourceFallbacks: 0, protectedSamples: 0, protectedErrors: 0,
        jellySamples: 0, jellyChanged: 0, alphaSamples: 0, alphaErrors: 0, sizes: {}, variantPixels: graphics.variantPixels,
        maximumVariantPixels: graphics.maximumVariantPixels, untintedFrames: [] };
      for (let faction = 0; faction < count; faction++) for (let level = 0; level < 10; level++) for (const state of ['movement', 'flee']) for (let frame = 0; frame < 4; frame++) {
        const original = mod.levels[level].animation[state][frame], tinted = graphics.variants[faction][level].animation[state][frame].image;
        if (tinted === original.image) result.sourceFallbacks++;
        const width = tinted.width, height = tinted.height;
        check(width >= 64 && width <= 192 && height >= 64 && height <= 192, `${count}factions produced an invalid variant resolution`);
        result.sizes[`${width}x${height}`] = (result.sizes[`${width}x${height}`] || 0) + 1;
        const source = raw(original.image, width, height), mask = raw(original.mask, width, height), actual = raw(tinted);
        const brightness = 0.65 + level * 0.035;
        let frameJellySamples = 0, frameJellyChanged = 0;
        for (let p = 0; p < source.length; p += 4) if (source[p + 3] >= 240 && mask[p] >= 250) {
          frameJellySamples++;
          if ([0, 1, 2].reduce((sum, channel) => sum + Math.abs(actual[p + channel] - source[p + channel] * brightness), 0) > 25) frameJellyChanged++;
        }
        result.jellySamples += frameJellySamples; result.jellyChanged += frameJellyChanged;
        if (!frameJellySamples || frameJellyChanged / frameJellySamples < 0.95)
          result.untintedFrames.push({ faction, level: level + 1, state, frame, samples: frameJellySamples, changed: frameJellyChanged });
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
      check(result.checkedFrames === count * 80 && result.sourceFallbacks === 0, `${count}factions lost animated tint variants`);
      check(result.variantPixels <= result.maximumVariantPixels, `${count}factions exceeded the derived budget`);
      check(result.protectedSamples > 100 && result.protectedErrors / result.protectedSamples < 0.005, `${count}factions recolored protected materials`);
      check(result.jellySamples > 100 && result.jellyChanged / result.jellySamples > 0.95 && result.untintedFrames.length === 0,
        `${count}factions failed to recolor every jelly frame`);
      check(result.alphaErrors / Math.max(1, result.alphaSamples) < 0.005, `${count}factions changed body alpha`);
      factionChecks.push(result);
      if (count === 8) paletteGraphics = graphics; else graphics.dispose();
    }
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
    effectSheet.ctx.fillStyle = '#cfad8d'; effectSheet.ctx.fillRect(0, 0, 868, 384); effectSheet.ctx.fillStyle = '#56342d'; effectSheet.ctx.font = '18px sans-serif';
    for (const [row, role] of ['birth', 'death'].entries()) {
      effectSheet.ctx.fillText(role, 12, row * 192 + 96);
      for (let frame = 0; frame < 4; frame++) effectGraphics.drawEffect(effectSheet.ctx, mod[role],
        { x: 196 + frame * 192, y: row * 192 + 96, angle: 0 }, frame / 4, 128, 1);
    }
    images.push({ name: 'sugarwild-effects.png', base64: effectSheet.canvas.toDataURL().split(',')[1] }); effectGraphics.dispose();
    const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;
    const scene = (width, height, count = 10, factions = 0, state = 'wandering') => {
      const settings = settingsFor(factions), columns = count > 20 ? 20 : width < 600 ? 2 : 5, rows = Math.ceil(count / columns);
      const cells = Array.from({ length: count }, (_, index) => {
        const level = index % 10 + 1;
        return { id: index + 1, level, factionId: factions ? Math.floor(index / 10) % factions : null, state,
          radius: count > 20 ? 8 + level * 0.5 : settings.baseRadius * settings.radiusGrowth ** (level - 1),
          x: (index % columns + 0.5) * width / columns, y: height * (0.25 + Math.floor(index / columns) * 0.5 / Math.max(1, rows - 1)),
          angle: index % 2 ? Math.PI : 0, bornAt: -100, tail: [], memory: [], alive: true, eaten: 0 };
      });
      const definitions = [{ kind: 'border', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.09 }, { x: 0.65, y: 0.12 }, { x: 0.3, y: 0.075 }, { x: 0, y: 0.11 }] },
        { kind: 'border', points: [{ x: 0, y: 0.91 }, { x: 0.35, y: 0.87 }, { x: 0.7, y: 0.925 }, { x: 1, y: 0.9 }, { x: 1, y: 1 }, { x: 0, y: 1 }] }];
      return { settings, simulation: { cells, time: 0, environment: new Environment(width, height, definitions, 80), corpses: [], deathEvents: [], birthEchoes: [] } };
    };
    const renderChecks = [];
    const render = (name, width, height, count, factions, state, quality = 'high', capture = true, shared = null) => {
      const target = shared ? { canvas: shared.canvas } : surface(width, height), renderer = shared ?? new CanvasRenderer(target.canvas);
      if (!shared) { renderer.resize({ width, height, dpr: 1 }); renderer.setMod(mod); }
      const { settings, simulation } = scene(width, height, count, factions, state);
      const draw = time => { simulation.time = time; return { ...renderer.render({ simulation, settings, profile: QUALITY_PROFILES[quality], nowMs: time * 1000 }) }; };
      draw(0); draw(0.125); let pixelReads = 0, allocations = 0;
      const originalRead = CanvasRenderingContext2D.prototype.getImageData, originalCreate = document.createElement;
      CanvasRenderingContext2D.prototype.getImageData = function(...args) { pixelReads++; return originalRead.apply(this, args); };
      document.createElement = function(tag, ...args) { if (String(tag).toLowerCase() === 'canvas') allocations++; return originalCreate.call(this, tag, ...args); };
      let warm;
      try { for (let frame = 0; frame < 8; frame++) warm = draw(frame / 8); }
      finally { CanvasRenderingContext2D.prototype.getImageData = originalRead; document.createElement = originalCreate; }
      if (capture) for (let frame = 0; frame < 4; frame++) {
        draw(frame / 8); const base64 = target.canvas.toDataURL('image/png').split(',')[1];
        if (frame === 0) images.push({ name: `${name}.png`, base64 });
        if (name === 'sugarwild-movement' || name === 'sugarwild-flee') images.push({ name: `${name}-0${frame}.png`, base64 });
      }
      renderChecks.push({ name, quality, population: count, factions, state, pixelReads, allocations,
        warm: { modDrawCalls: warm.modDrawCalls, spriteBuilds: warm.modSpriteBuilds, environmentBuilds: warm.environmentBuilds, modBytes: warm.modBytes } });
      check(warm.modDrawCalls === count && warm.modSpriteBuilds === 0 && warm.environmentBuilds === 0 && pixelReads === 0 && allocations === 0, `${name}warm cache/count regression`);
      if (!shared) renderer.dispose();
    };
    render('sugarwild-movement', 1440, 900, 10, 0, 'wandering'); render('sugarwild-flee', 1440, 900, 10, 0, 'fleeing');
    render('sugarwild-mobile', 420, 900, 6, 0, 'wandering'); render('sugarwild-factions', 1440, 900, 20, 2, 'wandering');
    const stressCanvas = surface(1440, 900), stressRenderer = new CanvasRenderer(stressCanvas.canvas);
    stressRenderer.resize({ width: 1440, height: 900, dpr: 1 }); stressRenderer.setMod(mod);
    for (const quality of ['high', 'low']) for (const count of [20, 100]) render(`sugarwild-${quality}-${count}`, 1440, 900, count, 8, 'fleeing', quality, false, stressRenderer);
    stressRenderer.dispose();
    const contact = surface(1152, 1500); contact.ctx.fillStyle = '#f4e6ce'; contact.ctx.fillRect(0, 0, contact.canvas.width, contact.canvas.height);
    contact.ctx.fillStyle = '#56342d'; contact.ctx.font = '18px sans-serif';
    mod.levels.forEach((level, index) => {
      contact.ctx.fillText(`Level${index + 1}`, 8, index * 150 + 80);
      [...level.animation.movement, ...level.animation.flee].forEach((frame, column) => contact.ctx.drawImage(frame.image, 112 + column * 128, index * 150 + 10, 128, 128));
    });
    images.push({ name: 'sugarwild-all-poses.png', base64: contact.canvas.toDataURL().split(',')[1] });
    const palette = paletteGraphics, paletteSettings = settingsFor(8);
    const sheet = surface(1320, 1200); sheet.ctx.fillStyle = '#f4e6ce'; sheet.ctx.fillRect(0, 0, 1320, 1200); sheet.ctx.font = '18px sans-serif';
    for (let faction = 0; faction < 8; faction++) {
      sheet.ctx.fillStyle = paletteSettings.factionColors[faction]; sheet.ctx.fillRect(8, faction * 150 + 55, 30, 30);
      for (let level = 0; level < 10; level++) sheet.ctx.drawImage(palette.variants[faction][level].animation.movement[0].image, 48 + level * 126, faction * 150 + 10, 126, 126);
    }
    images.push({ name: 'sugarwild-eight-palettes.png', base64: sheet.canvas.toDataURL().split(',')[1] }); palette.dispose();
    let activeSettings = normalizeSettings({ backgroundColor: '#123456' }), current = null, commits = 0;
    const controller = createModController({ renderer: { setMod(value) { current = value; } }, getSettings: () => activeSettings,
      setSettings(value) { activeSettings = value; }, refresh() {}, notify() {}, committed() { commits++; } });
    const imported = await controller.load(archive, 'sugarwild.hymod'), active = controller.active, baseline = JSON.stringify(activeSettings), committedBefore = commits;
    const files = Object.fromEntries(parseModArchive(archive).files), source = JSON.parse(new TextDecoder().decode(files['mod.json'])), rejected = [];
    for (const mutate of [value => { value.formatVersion = 99; }, value => { value.assets.cells[0].flee_line = 2; }, value => { value.assets.cells[0].flee_frames = 5; }]) {
      const invalid = structuredClone(source); mutate(invalid);
      const accepted = await controller.load(zipSync({ ...files, 'mod.json': strToU8(JSON.stringify(invalid)) }, { level: 0 }), 'invalid.hymod');
      rejected.push({ accepted, sameActive: controller.active === active && current === active,
        sameSettings: JSON.stringify(activeSettings) === baseline, status: controller.status });
    }
    const atomic = { imported, rejected, commitsBefore: committedBefore, commitsAfter: commits,
      staticImported: await controller.load(staticArchive, 'sugarwild-static.hymod') };
    check(imported && rejected.every(item => !item.accepted && item.sameActive && item.sameSettings)
      && /newer|unsupported/.test(rejected[0].status) && rejected.slice(1).every(item => /zero-based/.test(item.status))
      && atomic.commitsBefore === atomic.commitsAfter && atomic.staticImported,
      'manual import invalid/future rejection changed the active mod/settings');
    await controller.unload();
    const pixelBytes = mod.pixelBytes, staticPixelBytes = fallback.pixelBytes; mod.dispose(); fallback.dispose();
    return { frames, bodyCrops: bodies.size, maskCrops: masks.size, selectionChecks, factionChecks, effects, renderChecks, atomic,
      staticComparisons, cropFits, pairChecks,
      pixelBytes, staticPixelBytes, failures, images };
  }, { ...Object.fromEntries(Object.entries(bytes).map(([key, value]) => [key, value.toString('base64')])), before: beforeBytes?.toString('base64') ?? null });
  const { images, ...measurements } = checked; Object.assign(report, measurements); report.images = [];
  for (const item of images) {
    const path = resolve(output, item.name), buffer = Buffer.from(item.base64, 'base64'); await writeFile(path, buffer);
    report.images.push({ path, bytes: buffer.length, sha256: createHash('sha256').update(buffer).digest('hex') });
  }
  assert.equal(checked.pixelBytes, 25067520); assert.ok(checked.pixelBytes <= MOD_LIMITS.preparedPixelBytes);
  assert.equal(checked.failures.length, 0, checked.failures.join('\n'));
  report.animations = [];
  for (const state of ['movement', 'flee']) {
    const path = resolve(output, `sugarwild-${state}.gif`);
    await promisify(execFile)(argument('ffmpeg', 'ffmpeg'),
      ['-y', '-v', 'error', '-framerate', '8', '-i', resolve(output, `sugarwild-${state}-%02d.png`), '-filter_complex',
        'split[a][b];[a]palettegen=stats_mode=full[p];[b][p]paletteuse=dither=sierra2_4a', '-frames:v', '4', '-loop', '0', path], { windowsHide: true });
    report.animations.push({ path, frames: 4, framesPerSecond: 8, bytes: (await stat(path)).size });
  }
  report.ok = true;
} catch (error) { report.error = error.stack ?? String(error); throw error; }
finally { await browser?.close(); await new Promise(done => server.close(done)); await writeFile(resolve(output, 'report.json'), JSON.stringify(report, null, 2) + '\n'); }
console.log(JSON.stringify({ ok: report.ok, report: resolve(output, 'report.json'), images: report.images.map(item => item.path), animations: report.animations }, null, 2));
