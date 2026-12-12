#!/usr/bin/env node
/** Validate the standalone Coral Drift sheets and render deterministic previews.
 * These are render-only content checks, not native or physics FPS acceptance. */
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

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argument = (name, fallback) => args.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const archivePath = resolve(root, argument('archive', 'release/mods/coral-drift.hymod'));
const output = resolve(root, argument('out', '.tmp/coral-sheet-check'));
const archive = await readFile(archivePath), parsed = parseModArchive(archive);
const beforePath = argument('before', null);
const beforeArchive = beforePath ? await readFile(resolve(root, beforePath)) : null;
const manifest = parsed.manifest;
assert.equal(manifest.id, 'coral-drift'); assert.equal(manifest.migratedFrom, 3);
assert.equal(manifest.assets.cells.length, 10); assert.equal(manifest.options.tileSize, 512);
assert.equal(manifest.options.borderWidth, 0); assert.equal(manifest.assets.terrain.border, null);
assert.equal(manifest.settings.baseRadius, 24);
assert.equal(manifest.options.spriteFit, 'cover');
assert.equal(manifest.options.spriteAnchor, 'front');
assert.deepEqual(manifest.assets.cells.map(cell => cell.level), Array.from({ length: 10 }, (_, index) => index + 1));
for (const cell of manifest.assets.cells) {
  assert.deepEqual([cell.frames, cell.columns, cell.rows], [3, 3, 1]);
  assert.equal(cell.tail, null, 'whole fish keep the caudal fin inside each movement frame');
  for (const state of ['chase', 'flee', 'attack']) {
    assert.equal(Object.hasOwn(cell, `${state}_line`), false); assert.equal(Object.hasOwn(cell, `${state}_frames`), false);
  }
  const info = parsed.imageMetadata.get(cell.image);
  assert.deepEqual([info.width, info.height], [1152, 384]);
}
for (const role of ['playground', 'filler']) {
  const surface = manifest.assets.terrain[role], info = parsed.imageMetadata.get(surface.image);
  assert.deepEqual([surface.columns, surface.rows], [2, 2]);
  assert.equal(surface.weights.length, 4); assert.ok(surface.weights.every(value => Number.isFinite(value) && value > 0));
  assert.deepEqual([info.width, info.height], [1024, 1024]);
}
await mkdir(output, { recursive: true });
const require = createRequire(import.meta.url);
let playwright;
for (const candidate of ['playwright', process.env.HAYYA_PLAYWRIGHT_PATH,
  resolve(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')].filter(Boolean)) {
  try { playwright = require(candidate); break; } catch { /* Try the optional bundled development runtime. */ }
}
if (!playwright) throw Error('Set HAYYA_PLAYWRIGHT_PATH or install Playwright to inspect the mod.');
const webRoot = resolve(root, 'web');
const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><title>Coral Drift content validation</title>'); return; }
    const path = resolve(webRoot, '.' + decodeURIComponent(pathname));
    if (!path.startsWith(webRoot + sep) || !(await stat(path)).isFile()) { response.writeHead(404); response.end(); return; }
    response.setHeader('Content-Type', extname(path) === '.js' ? 'text/javascript' : 'application/octet-stream');
    response.setHeader('Cache-Control', 'no-store'); response.end(await readFile(path));
  } catch { response.writeHead(404); response.end(); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const launch = { headless: true, timeout: 30000 };
if (process.env.HAYYA_CHROMIUM_PATH) launch.executablePath = process.env.HAYYA_CHROMIUM_PATH;
else {
  try {
    const cache = resolve(os.homedir(), 'AppData/Local/ms-playwright');
    const version = (await readdir(cache)).filter(name => /^chromium-\d+$/.test(name)).sort().at(-1);
    const folder = (await readdir(resolve(cache, version))).find(name => name.startsWith('chrome-win'));
    launch.executablePath = resolve(cache, version, folder, 'chrome.exe');
  } catch { /* Fall back to standard Playwright executable discovery. */ }
}
const report = { generatedAtUtc: new Date().toISOString(), ok: false, archive: {
  path: archivePath, bytes: archive.byteLength, sha256: createHash('sha256').update(archive).digest('hex'),
  formatVersion: manifest.migratedFrom, version: manifest.version,
}, scope: 'Deterministic rendered content and cache checks; no physics, device or native FPS measurement.' };
let browser;
try {
  browser = await playwright.chromium.launch(launch); report.browserVersion = browser.version();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const checked = await page.evaluate(async ({ base64, beforeBase64 }) => {
    const [{ prepareModArchive }, { ModGraphics }, { CanvasRenderer }, { normalizeSettings }, { QUALITY_PROFILES }, { generateEnvironment }] = await Promise.all([
      import('/mods.js'), import('/mod-renderer.js'), import('/renderer.js'), import('/settings.js'), import('/quality.js'), import('/environment.js')]);
    const mod = await prepareModArchive(Uint8Array.from(atob(base64), character => character.charCodeAt(0)));
    const surface = (width, height) => {
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true }) };
    };
    const pixels = image => {
      const target = surface(image.width, image.height); target.ctx.drawImage(image, 0, 0);
      const data = target.ctx.getImageData(0, 0, image.width, image.height).data;
      let hash = 2166136261, visible = 0, opaque = 0, solid = 0, maxAlpha = 0, minX = image.width, minY = image.height, maxX = -1, maxY = -1;
      for (let p = 0; p < data.length; p++) hash = Math.imul(hash ^ data[p], 16777619);
      for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
        const alpha = data[(y * image.width + x) * 4 + 3];
        if (alpha > 8) { visible++; minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
        if (alpha === 255) opaque++;
        if (alpha >= 240) solid++;
        maxAlpha = Math.max(maxAlpha, alpha);
      }
      return { width: image.width, height: image.height, hash: (hash >>> 0).toString(16), visible, opaque, solid, maxAlpha,
        bounds: [minX, minY, maxX, maxY], transparent: image.width * image.height - visible };
    };
    const fish = mod.levels.map((level, index) => ({ level: index + 1, clips: Object.keys(level.animation ?? {}),
      frames: level.animation?.movement.map(frame => pixels(frame.image)), separateTail: !!level.tail }));
    const tiles = Object.fromEntries(['playground', 'filler'].map(role => [role, mod.terrain[role].tiles.map(pixels)]));
    // Record every possible random neighbor's edge mismatch. This is evidence
    // for visual review, not a substitute for inspecting the rendered scene.
    const tileEdges = {};
    for (const role of ['playground', 'filler']) {
      const data = mod.terrain[role].tiles.map(image => {
        const target = surface(512, 512); target.ctx.drawImage(image, 0, 0);
        const pixels = target.ctx.getImageData(0, 0, 512, 512).data;
        target.canvas.width = target.canvas.height = 0; return pixels;
      });
      const matrix = vertical => data.map(first => data.map(second => {
        let error = 0;
        for (let i = 0; i < 512; i++) {
          const a = (vertical ? 511 * 512 + i : i * 512 + 511) * 4;
          const b = (vertical ? i : i * 512) * 4;
          for (let channel = 0; channel < 3; channel++) error += Math.abs(first[a + channel] - second[b + channel]);
        }
        return Math.round(error / (512 * 3) * 100) / 100;
      }));
      tileEdges[role] = { units: 'Mean absolute RGB difference at abutting edges,0–255; lower is smoother',
        horizontal: matrix(false), vertical: matrix(true) };
    }
    const graphics = new ModGraphics(mod, surface), distribution = {};
    for (const [role, seed] of [['playground', 0x706c6179], ['filler', 0x66696c6c]]) {
      const target = surface(4096, 4096), original = target.ctx.drawImage.bind(target.ctx), count = [0, 0, 0, 0];
      target.ctx.drawImage = (image, ...rest) => { count[mod.terrain[role].tiles.indexOf(image)]++; original(image, ...rest); };
      graphics.fillTile(target.ctx, mod.terrain[role], 4096, 4096, seed); distribution[role] = count;
      target.canvas.width = target.canvas.height = 0;
    }
    graphics.dispose();
    const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;
    const scene = (width, height, factionMode = false, population = null) => {
      const definitions = [
        { kind: 'border', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.08 }, { x: 0.78, y: 0.12 },
          { x: 0.55, y: 0.075 }, { x: 0.28, y: 0.11 }, { x: 0, y: 0.07 }] },
        { kind: 'border', points: [{ x: 0, y: 0.91 }, { x: 0.24, y: 0.87 }, { x: 0.5, y: 0.925 },
          { x: 0.72, y: 0.88 }, { x: 1, y: 0.92 }, { x: 1, y: 1 }, { x: 0, y: 1 }] },
        ...(!factionMode && width > 600 ? [{ kind: 'island', centerX: 0.5, centerY: 0.5, spanX: 0.24, spanY: 0.14,
          area: 0.022, physicalAspect: 0.24 * width / (0.14 * height), points: [
            { x: 0.38, y: 0.48 }, { x: 0.44, y: 0.435 }, { x: 0.5, y: 0.47 }, { x: 0.56, y: 0.43 },
            { x: 0.62, y: 0.5 }, { x: 0.565, y: 0.56 }, { x: 0.5, y: 0.535 }, { x: 0.44, y: 0.57 }] }] : []),
      ];
      const settings = normalizeSettings({ ...mod.manifest.settings, factionMode, factionCount: 2,
        showNames: false, showBirthEchoes: false, showLifeAnimations: false, showCellBlobs: false, vignette: 0 });
      const levels = width < 600 ? [1, 3, 5, 6, 8, 10] : Array.from({ length: factionMode ? 20 : 10 }, (_, index) => index % 10 + 1);
      const count = population ?? levels.length, columns = population ? 25 : width < 600 ? 2 : 5, rows = Math.ceil(count / columns);
      const cells = Array.from({ length: count }, (_, index) => {
        const level = population ? index % 10 + 1 : levels[index], angle = index % 2 ? Math.PI + 0.1 : -0.1;
        return { id: index + 1, level, radius: population ? 6 + level * 0.4 : settings.baseRadius * settings.radiusGrowth ** (level - 1),
          factionId: factionMode ? Math.floor(index / 10) % 2 : null, alive: true, state: 'wandering', bornAt: -100, eaten: 0,
          x: (index % columns + 0.55) / columns * width,
          y: height * (0.25 + Math.floor(index / columns) * (0.5 / Math.max(1, rows - 1))), angle, tail: [], memory: [] };
      });
      return { settings, simulation: { cells, time: 0, environment: new Environment(width, height, definitions, 80),
        corpses: [], deathEvents: [], birthEchoes: [] } };
    };
    const images = [], renderChecks = [];
    const contactSettings = normalizeSettings({ ...mod.manifest.settings, factionMode: false, showLifeAnimations: false, cellOpacity: 1 });
    const contactGraphics = new ModGraphics(mod, surface);
    contactGraphics.prepare(contactSettings);
    const contactFits = mod.levels.map((level, index) => {
      const fit = contactGraphics.normalLevels[index].fit;
      const spans = fish[index].frames.map(frame => ({
        width: (frame.bounds[2] - frame.bounds[0] + 1) / frame.width * fit.width,
        height: (frame.bounds[3] - frame.bounds[1] + 1) / frame.height * fit.height,
      }));
      return { level: index + 1, fit, spans, minimumFrameShortDiameter: Math.min(...spans.map(span => Math.min(span.width, span.height))) };
    });
    if (beforeBase64) {
      const previous = await prepareModArchive(Uint8Array.from(atob(beforeBase64), character => character.charCodeAt(0)));
      const previousGraphics = new ModGraphics(previous, surface);
      previousGraphics.prepare(contactSettings);
      const comparison = surface(1500, 850), ctx = comparison.ctx;
      ctx.fillStyle = '#071f30'; ctx.fillRect(0, 0, 1500, 850);
      ctx.fillStyle = '#edfaff'; ctx.font = 'bold 32px sans-serif'; ctx.fillText('Coral Drift - cropped sprites at contact distance', 35, 50);
      ctx.font = '18px sans-serif'; ctx.fillText('Same artwork, radii and cell centers. Proportions and animation scale are preserved.', 35, 83);
      const radius = 36, distance = radius * 2;
      for (let row = 0; row < 2; row++) {
        const graphics = row ? contactGraphics : previousGraphics, y = 260 + row * 360;
        ctx.fillStyle = '#c0dfed'; ctx.font = '20px sans-serif';
        ctx.fillText(row ? 'AFTER - tight crops / contact fit' : 'BEFORE - original frames / original fit', 35, y - 115);
        for (let column = 0; column < 4; column++) {
          const level = [1, 4, 7, 10][column], centerX = 190 + column * 365;
          const vertical = column % 2 === 1;
          const cells = [-1, 1].map((side, id) => ({ id: id + 1, level, radius, alive: true, bornAt: -100,
            state: 'wandering', angle: vertical ? (id ? -Math.PI / 2 : 0) : (id ? Math.PI : 0),
            x: centerX + (vertical ? 0 : side * distance / 2), y: y + (vertical ? side * distance / 2 : 0),
            tail: [], memory: [], factionId: null }));
          ctx.strokeStyle = '#7894a0'; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
          for (const cell of cells) { ctx.beginPath(); ctx.arc(cell.x, cell.y, radius, 0, Math.PI * 2); ctx.stroke(); }
          ctx.setLineDash([]); graphics.drawHeads(ctx, cells, 0, contactSettings, 1500, 1);
          ctx.fillStyle = '#d8edf6'; ctx.font = '17px sans-serif'; ctx.fillText('Level ' + level + ' / radius 36', centerX - 80, y + 180);
        }
      }
      images.push({ name: 'coral-contact-before-after.png', base64: comparison.canvas.toDataURL('image/png').split(',')[1] });
      previousGraphics.dispose(); previous.dispose();
    }
    contactGraphics.dispose();
    const renderScene = (name, width, height, factionMode, population = null, quality = 'high', capture = true) => {
      const target = surface(width, height), renderer = new CanvasRenderer(target.canvas);
      renderer.resize({ width, height, dpr: 1 }); renderer.setMod(mod);
      const { settings, simulation } = scene(width, height, factionMode, population);
      const draw = time => {
        simulation.time = time;
        return { ...renderer.render({ simulation, settings, profile: QUALITY_PROFILES[quality], nowMs: time * 1000 }),
          tailDraws: renderer.modGraphics.metrics.tailDraws };
      };
      draw(0); const warm = draw(0.125), frameImages = [];
      if (capture) for (let frame = 0; frame < 3; frame++) {
        draw(frame / 8); const base64 = target.canvas.toDataURL('image/png').split(',')[1];
        frameImages.push(base64);
        if (frame === 0) images.push({ name: `${name}.png`, base64 });
      }
      if (name === 'coral-desktop') frameImages.forEach((base64, index) => images.push({ name: `coral-loop-0${index}.png`, base64 }));
      renderChecks.push({ name, width, height, quality, factionMode, population: simulation.cells.length,
        warm: { modDrawCalls: warm.modDrawCalls, tailDraws: warm.tailDraws, spriteBuilds: warm.modSpriteBuilds,
          environmentBuilds: warm.environmentBuilds, modBytes: warm.modBytes } });
      renderer.dispose(); target.canvas.width = target.canvas.height = 0;
    };
    renderScene('coral-desktop', 1440, 900, false);
    renderScene('coral-factions', 1440, 900, true);
    renderScene('coral-mobile', 420, 900, false);
    for (const quality of ['high', 'low']) for (const count of [10, 300])
      renderScene(`coral-${quality}-${count}`, 1440, 900, false, count, quality, false);
    const sheet = surface(680, 1800); sheet.ctx.fillStyle = '#092e42'; sheet.ctx.fillRect(0, 0, 680, 1800);
    sheet.ctx.font = '18px sans-serif'; sheet.ctx.fillStyle = '#e6f6ff';
    mod.levels.forEach((level, index) => {
      sheet.ctx.fillText(`Level ${index + 1}`, 12, index * 180 + 95);
      level.animation.movement.forEach((frame, column) => sheet.ctx.drawImage(frame.image, 120 + column * 180, index * 180 + 10, 160, 160));
    });
    images.push({ name: 'coral-movement-contact.png', base64: sheet.canvas.toDataURL('image/png').split(',')[1] });
    const pixelBytes = mod.pixelBytes; mod.dispose();
    return { fish, tiles, tileEdges, distribution, renderChecks, contactFits, pixelBytes, images };
  }, { base64: archive.toString('base64'), beforeBase64: beforeArchive?.toString('base64') ?? null });
  const { images: capturedImages, ...measurements } = checked;
  Object.assign(report, measurements); report.images = [];
  for (const item of capturedImages) {
    const path = resolve(output, item.name), bytes = Buffer.from(item.base64, 'base64'); await writeFile(path, bytes);
    report.images.push({ path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  for (const fish of checked.fish) {
    assert.deepEqual(fish.clips, ['movement']); assert.equal(fish.separateTail, false);
    assert.equal(fish.frames.length, 3); assert.equal(new Set(fish.frames.map(frame => frame.hash)).size, 3, `level${fish.level} needs three distinct movement poses`);
    for (const frame of fish.frames) {
      assert.deepEqual([frame.width, frame.height], [192, 192]);
      assert.ok(frame.visible > 100 && frame.solid > 100 && frame.transparent > 100,
        `level${fish.level} needs near-opaque artwork and transparent surroundings: ${JSON.stringify(frame)}`);
    }
  }
  for (const role of ['playground', 'filler']) {
    assert.equal(checked.tiles[role].length, 4); assert.equal(new Set(checked.tiles[role].map(tile => tile.hash)).size, 4);
    assert.ok(checked.tiles[role].every(tile => tile.width === 512 && tile.height === 512));
    assert.ok(checked.distribution[role].every(count => count > 0));
    assert.equal(checked.distribution[role].reduce((sum, count) => sum + count, 0), 64);
  }
  for (const level of checked.contactFits) {
    assert.ok(level.fit && Number.isFinite(level.fit.width) && Number.isFinite(level.fit.height));
    assert.ok(Math.abs(level.minimumFrameShortDiameter - 2) < 1e-9, 'Each level must fill contact diameter without per-frame zoom.');
    assert.ok(level.spans.every(span => Math.min(span.width, span.height) >= 2 - 1e-9));
    assert.ok(Math.abs(level.fit.left + level.fit.visibleBounds[2] * level.fit.width - 1) < 1e-9,
      'Front-facing silhouette must stay at the physical leading edge while the tail overhangs behind.');
  }
  assert.ok(Number.isFinite(checked.pixelBytes) && checked.pixelBytes > 0 && checked.pixelBytes <= MOD_LIMITS.preparedPixelBytes);
  for (const scene of checked.renderChecks) {
    assert.equal(scene.warm.modDrawCalls, scene.population); assert.equal(scene.warm.tailDraws, 0);
    assert.equal(scene.warm.spriteBuilds, 0); assert.equal(scene.warm.environmentBuilds, 0);
    assert.ok(Number.isFinite(scene.warm.modBytes) && scene.warm.modBytes >= checked.pixelBytes);
  }
  const gifPath = resolve(output, 'coral-movement.gif');
  const ffmpeg = argument('ffmpeg', 'ffmpeg');
  await promisify(execFile)(ffmpeg, ['-y', '-v', 'error', '-framerate', '8', '-i', resolve(output, 'coral-loop-%02d.png'),
    '-filter_complex', 'split[a][b];[a]palettegen=stats_mode=full[p];[b][p]paletteuse=dither=sierra2_4a', '-loop', '0', gifPath], { windowsHide: true });
  report.animation = { path: gifPath, frames: 3, framesPerSecond: 8, bytes: (await stat(gifPath)).size };
  report.ok = true;
} catch (error) { report.error = error.stack ?? String(error); throw error; }
finally {
  await browser?.close(); await new Promise(done => server.close(done));
  await writeFile(resolve(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
console.log(JSON.stringify({ ok: report.ok, report: resolve(output, 'report.json'), previews: report.images.map(item => item.path), animation: report.animation }, null, 2));
