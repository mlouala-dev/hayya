#!/usr/bin/env node
/** Short matched rendering comparison. This never measures native/physics FPS. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFile, writeFile, readdir, stat, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const option = (key, fallback) => process.argv.slice(2).find(arg => arg.startsWith(`--${key}=`))?.slice(key.length + 3) ?? fallback;
const archivePath = resolve(root, option('mod', 'release/mods/field-to-crown.hymod'));
const reportPath = resolve(root, option('report', '.tmp/mod-benchmark.json'));
const frames = Number(option('frames', '120')), width = Number(option('width', '1600')), height = Number(option('height', '900'));
if (!Number.isInteger(frames) || frames < 30 || frames > 240 || width < 800 || height < 700)
  throw Error('Use --frames=30..240 and a viewport at least800×700.');
const archive = await readFile(archivePath);
const require = createRequire(import.meta.url);
let playwright;
for (const source of ['playwright', process.env.HAYYA_PLAYWRIGHT_PATH,
  resolve(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')].filter(Boolean)) {
  try { playwright = require(source); break; } catch {}
}
if (!playwright) throw Error('Playwright is required for this isolated rendering check.');
const types = { '.js': 'text/javascript', '.png': 'image/png', '.hymod': 'application/zip' };
const web = resolve(root, 'web');
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<body style="margin:0"><canvas id="scene"></canvas></body>'); return; }
    if (url.pathname === '/benchmark-example.hymod') { response.setHeader('Content-Type', 'application/zip'); response.end(archive); return; }
    const file = resolve(web, '.' + decodeURIComponent(url.pathname));
    if (!file.startsWith(web + sep) || !(await stat(file)).isFile()) throw Error();
    response.setHeader('Content-Type', types[extname(file)] || 'application/octet-stream'); response.setHeader('Cache-Control', 'no-store');
    response.end(await readFile(file));
  } catch { response.writeHead(404); response.end(); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const launch = { headless: true, args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] };
if (process.env.HAYYA_CHROMIUM_PATH) launch.executablePath = process.env.HAYYA_CHROMIUM_PATH;
else {
  const cache = resolve(os.homedir(), 'AppData/Local/ms-playwright');
  const revision = (await readdir(cache)).filter(name => /^chromium-\d+$/.test(name)).sort().at(-1);
  const folder = (await readdir(resolve(cache, revision))).find(name => name.startsWith('chrome-win'));
  launch.executablePath = resolve(cache, revision, folder, 'chrome.exe');
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const source = {};
async function sourceHashes(folder) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const file = resolve(folder, entry.name);
    if (entry.isDirectory()) await sourceHashes(file);
    else if (entry.name.endsWith('.js')) source[file.slice(web.length + 1).replaceAll('\\', '/')] = hash(await readFile(file));
  }
}
await sourceHashes(web);
const report = { schemaVersion: 1, generatedAtUtc: new Date().toISOString(),
  kind: 'Isolated matched render-only Chromium comparison. No physics, native Windows, Android device, or whole-app FPS acceptance claim.',
  runConditions: 'Local desktop host, not reserved exclusively for this benchmark. Other browser/app work can affect these short sequential samples.',
  ok: false, archive: { path: archivePath, bytes: archive.length, sha256: hash(archive) }, source,
  host: { platform: os.platform(), cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length, memoryBytes: os.totalmem() }, cases: [] };
let browser;
try {
  browser = await playwright.chromium.launch(launch); report.browserVersion = browser.version();
  try { const session = await browser.newBrowserCDPSession(); report.systemGPU = (await session.send('SystemInfo.getInfo')).gpu; await session.detach(); } catch (error) { report.systemGPUError = String(error); }
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const details = await page.evaluate(async ({ width, height, frames }) => {
    const [{ CanvasRenderer }, { normalizeSettings }, { prepareModArchive }] = await Promise.all([import('/renderer.js'), import('/settings.js'), import('/mods.js')]);
    const archive = await (await fetch('/benchmark-example.hymod')).arrayBuffer();
    const mod = await prepareModArchive(archive);
    const base = normalizeSettings({ ...mod.manifest.settings, baseRadius: 14, radiusGrowth: 1.12,
      glowRadius: 0, glowIntensity: 0, tailLength: 0, tailPerMeal: 0, maxTailLength: 0, tailOpacity: 0,
      showCellBlobs: false, gridOpacity: 0, vignette: 0, showNames: false, showBirthEchoes: false,
      showLifeAnimations: true, qualityMode: 'high', renderScale: 1, factionCount: 8 });
    const cells = []; let x = 40, y = 150, rowHeight = 0;
    for (let id = 0; id < 300; id++) {
      const level = Math.floor(id / 30) + 1;
      const radius = base.baseRadius * base.radiusGrowth ** (level - 1);
      if (x + radius * 2 > width - 40) { x = 40; y += rowHeight + 4; rowHeight = 0; }
      cells.push({ id: id + 1, name: `Cell${id + 1}`, level, radius, naturalRadius: radius,
        x: x + radius, y: y + radius, angle: id % 2 ? 0 : Math.PI, bornAt: -100,
        factionId: id % 8, alive: true, memory: [], tail: [], experience: 0 });
      x += radius * 2 + 4; rowHeight = Math.max(rowHeight, radius * 2);
    }
    if (cells.some(cell => cell.y + cell.radius > height - 20)) throw Error('Viewport too small for separated300-cell fixture.');
    for (let i = 0; i < cells.length; i++) for (let j = i + 1; j < cells.length; j++)
      if (Math.hypot(cells[i].x - cells[j].x, cells[i].y - cells[j].y) < cells[i].radius + cells[j].radius) throw Error('Fixture bodies overlap.');
    const simulation = { cells, time: 100, corpses: [], deathEvents: [], birthEchoes: [],
      environment: { version: 1, obstacles: [{ kind: 'border', points: [
        { x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height * 0.08 },
        { x: width * 0.8, y: height * 0.08 }, { x: width * 0.75, y: height * 0.13 },
        { x: width * 0.6, y: height * 0.08 }, { x: 0, y: height * 0.08 },
      ] }] } };
    const immutableState = JSON.stringify(simulation);
    const profile = { name: 'high', tailPoints: 24, opacityBands: 8, mindmapHz: 15 };
    const canvas = document.querySelector('#scene');
    const next = () => new Promise(resolve => requestAnimationFrame(resolve));
    const quantile = (values, q) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.ceil(values.length * q) - 1)] || 0;
    const cases = [];
    // Reverse faction order reduces a simple always-second warmup advantage.
    for (const [factionMode, custom] of [[false, false], [false, true], [true, true], [true, false]]) {
      const settings = normalizeSettings({ ...base, factionMode });
      const renderer = new CanvasRenderer(canvas); renderer.resize({ width, height, dpr: 1 });
      renderer.invalidateAppearance(settings); if (custom) renderer.setMod(mod);
      let timestamp = 0;
      for (let warm = 0; warm < 8; warm++) { timestamp = await next(); renderer.render({ simulation, settings, profile, nowMs: timestamp }); }
      const intervals = [], cpu = [], drawCalls = [], cacheBytes = [], modBytes = [];
      let pixelReads = 0, canvasAllocations = 0, warmBuilds = 0, warmSpriteBuilds = 0;
      const originalRead = CanvasRenderingContext2D.prototype.getImageData, originalCreate = document.createElement;
      CanvasRenderingContext2D.prototype.getImageData = function (...args) { pixelReads++; return originalRead.apply(this, args); };
      document.createElement = function (tag, ...args) { if (String(tag).toLowerCase() === 'canvas') canvasAllocations++; return originalCreate.call(this, tag, ...args); };
      const began = performance.now();
      try {
        for (let frame = 0; frame < frames; frame++) {
          const at = await next(); intervals.push(at - timestamp); timestamp = at;
          const start = performance.now(), result = renderer.render({ simulation, settings, profile, nowMs: at });
          cpu.push(performance.now() - start); drawCalls.push(result.mainDrawCalls);
          cacheBytes.push(result.cacheBytes); modBytes.push(result.modBytes || 0);
          warmBuilds += result.cacheBuilds + (result.modTailBuilds || 0); warmSpriteBuilds += result.modSpriteBuilds || 0;
          if (performance.now() - began > 4000) break;
        }
      } finally { CanvasRenderingContext2D.prototype.getImageData = originalRead; document.createElement = originalCreate; }
      const elapsed = intervals.reduce((sum, ms) => sum + ms, 0);
      if (JSON.stringify(simulation) !== immutableState) throw Error('Rendering modified physical fixture.');
      const stableBytes = Math.max(...cacheBytes) - Math.min(...cacheBytes);
      if (warmBuilds || warmSpriteBuilds || pixelReads || canvasAllocations || stableBytes) throw Error('Warm rendering rebuilt caches, read pixels, allocated canvases, or grew resource storage.');
      cases.push({ mode: factionMode ? 'factions8' : 'normal', graphics: custom ? mod.manifest.name : 'native Hayya',
        activeMod: custom, count: cells.length, physics: 'disabled', sceneTime: simulation.time,
        samples: cpu.length, requestedFrames: frames, elapsedMs: elapsed, fps: elapsed ? cpu.length * 1000 / elapsed : 0,
        frameIntervalP50Ms: quantile(intervals, 0.5), frameIntervalP95Ms: quantile(intervals, 0.95),
        rendererP50Ms: quantile(cpu, 0.5), rendererP95Ms: quantile(cpu, 0.95),
        drawCallsP50: quantile(drawCalls, 0.5), drawCallsP95: quantile(drawCalls, 0.95),
        cacheBytes: Math.max(...cacheBytes), modBytes: Math.max(...modBytes),
        warmBuilds, warmSpriteBuilds, pixelReads, canvasAllocations, resourceGrowthBytes: stableBytes,
        physicalStateUnchanged: true, radiusRange: [cells[0].radius, cells.at(-1).radius] });
      renderer.dispose();
    }
    const gl = document.createElement('canvas').getContext('webgl');
    const debug = gl?.getExtension('WEBGL_debug_renderer_info');
    const gpu = gl ? { renderer: gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL || gl.RENDERER), vendor: gl.getParameter(debug?.UNMASKED_VENDOR_WEBGL || gl.VENDOR) } : { unavailable: true };
    mod.dispose();
    return { cases, gpu, viewport: { width, height, dpr: 1 }, settings: base, quality: 'fixed High',
      fixture: 'The identical300 separated circle bodies, positions, level distribution, ages and histories are retained across all four render-only samples. Both comparisons use mod-sized bodies and no tails/glow/echoes; prewarming is excluded.' };
  }, { width, height, frames });
  Object.assign(report, details); report.ok = report.cases.length === 4;
  assert.equal(report.ok, true);
  console.log(JSON.stringify(report.cases.map(c => ({ mode: c.mode, custom: c.activeMod, fps: c.fps, cpuP50: c.rendererP50Ms, cpuP95: c.rendererP95Ms, samples: c.samples, draws: c.drawCallsP50 }))));
} catch (error) { report.error = error.stack || String(error); throw error; }
finally {
  if (browser) await browser.close(); await new Promise(done => server.close(done));
  await mkdir(dirname(reportPath), { recursive: true }); await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
}
