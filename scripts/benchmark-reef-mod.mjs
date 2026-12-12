#!/usr/bin/env node
/** Short warm still/moving fish rendering check; no physics or native FPS claim. */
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
const archivePath = resolve(root, option('mod', 'tests/fixtures/coral-drift-v1.hymod'));
const reportPath = resolve(root, option('report', '.tmp/reef-mod-benchmark.json'));
const frames = Number(option('frames', '120')), width = Number(option('width', '1600')), height = Number(option('height', '1000'));
if (!Number.isInteger(frames) || frames < 30 || frames > 240 || width < 1200 || height < 900)
  throw Error('Use --frames=30..240 and a viewport at least 1200×900.');
const archive = await readFile(archivePath), hash = bytes => createHash('sha256').update(bytes).digest('hex');
const require = createRequire(import.meta.url);
let playwright;
for (const source of ['playwright', process.env.HAYYA_PLAYWRIGHT_PATH,
  resolve(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')].filter(Boolean)) {
  try { playwright = require(source); break; } catch {}
}
if (!playwright) throw Error('Playwright is required for this isolated rendering check.');
const types = { '.js': 'text/javascript', '.png': 'image/png', '.hymod': 'application/zip' }, web = resolve(root, 'web');
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<body style="margin:0"><canvas id="scene"></canvas></body>'); return; }
    if (url.pathname === '/benchmark-example.hymod') { response.setHeader('Content-Type', 'application/zip'); response.end(archive); return; }
    const file = resolve(web, '.' + decodeURIComponent(url.pathname));
    if (!file.startsWith(web + sep) || !(await stat(file)).isFile()) throw Error();
    response.setHeader('Content-Type', types[extname(file)] || 'application/octet-stream');
    response.setHeader('Cache-Control', 'no-store'); response.end(await readFile(file));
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
const source = {};
for (const name of ['renderer.js', 'mod-renderer.js', 'mods.js', 'history.js', 'settings.js']) source[name] = hash(await readFile(resolve(web, name)));
const report = { schemaVersion: 1, generatedAtUtc: new Date().toISOString(), ok: false,
  kind: 'Warm 300-fish renderer-only check. No simulation, native Windows, Android device, or whole-app FPS acceptance claim.',
  runConditions: 'Local desktop host, not reserved exclusively. Short sequential headless Chromium RAF samples.',
  archive: { path: archivePath, bytes: archive.length, sha256: hash(archive) }, source,
  host: { platform: os.platform(), cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length, memoryBytes: os.totalmem() }, cases: [] };
let browser;
try {
  browser = await playwright.chromium.launch(launch); report.browserVersion = browser.version();
  try { const session = await browser.newBrowserCDPSession(); report.systemGPU = (await session.send('SystemInfo.getInfo')).gpu; await session.detach(); } catch (error) { report.systemGPUError = String(error); }
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  Object.assign(report, await page.evaluate(async ({ width, height, frames }) => {
    const [{ CanvasRenderer }, { normalizeSettings }, { prepareModArchive }, { HistoryBuffer }] = await Promise.all([
      import('/renderer.js'), import('/settings.js'), import('/mods.js'), import('/history.js')]);
    const mod = await prepareModArchive(await (await fetch('/benchmark-example.hymod')).arrayBuffer());
    if (mod.manifest.options.tailProfile !== 'anatomical' || mod.levels.some(level => !level.tail)) throw Error('A ten-level anatomical fish mod is required.');
    const base = normalizeSettings({ ...mod.manifest.settings, showCellBlobs: false, showNames: false,
      showBirthEchoes: false, showLifeAnimations: true, qualityMode: 'high', renderScale: 1, factionCount: 8 });
    const profile = { name: 'high', tailPoints: 24, opacityBands: 8, mindmapHz: 15 };
    const next = () => new Promise(resolve => requestAnimationFrame(resolve));
    const quantile = (values, q) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.ceil(values.length * q) - 1)] || 0;
    const cases = [];
    for (const [factionMode, moving] of [[false, false], [false, true], [true, true], [true, false]]) {
      const settings = normalizeSettings({ ...base, factionMode });
      const cells = [];
      for (let id = 0; id < 300; id++) {
        const level = id % 10 + 1, radius = settings.baseRadius * settings.radiusGrowth ** (level - 1);
        const x = 60 + id % 20 * (width - 120) / 19, y = 80 + Math.floor(id / 20) * (height - 160) / 14;
        const angle = id % 2 ? Math.PI + 0.2 : 0.2, tail = new HistoryBuffer(32, { newestFirst: true });
        tail.distanceLimit = (settings.tailLength - 1) * radius * 46 / (60 * 7);
        for (let point = 31; point >= 0; point--) tail.push({ x: x - Math.cos(angle) * point * radius * 0.075,
          y: y - Math.sin(angle) * point * radius * 0.075 });
        cells.push({ id: id + 1, name: `Fish${id + 1}`, level, radius, naturalRadius: radius,
          x, y, originX: x, originY: y, angle, bornAt: -100, factionId: id % 8,
          alive: true, memory: [], tail, eaten: 0, experience: 0 });
      }
      const simulation = { cells, time: 100, corpses: [], deathEvents: [], birthEchoes: [], environment: null };
      const renderer = new CanvasRenderer(document.querySelector('#scene')); renderer.resize({ width, height, dpr: 1 });
      renderer.invalidateAppearance(settings); renderer.setMod(mod);
      const advance = frame => {
        if (!moving) return;
        simulation.time = 100 + frame / 60;
        for (let i = 0; i < cells.length; i++) {
          const cell = cells[i], point = cell.tail.reserve(); point.x = cell.x; point.y = cell.y;
          const phase = frame * 0.035 + i * 0.7;
          cell.x = cell.originX + Math.sin(phase) * 9; cell.y = cell.originY + Math.cos(phase) * 7;
          cell.angle = Math.atan2(-Math.sin(phase) * 7, Math.cos(phase) * 9);
        }
      };
      const fingerprint = () => {
        let value = simulation.time;
        for (const cell of cells) {
          value += cell.id * 0.1 + cell.x * 0.3 + cell.y * 0.7 + cell.angle * 1.3 + cell.radius * 1.7 + cell.tail.version * 2.1;
          for (let i = 0; i < cell.tail.length; i++) { const point = cell.tail.at(i); value += point.x * (i + 1) + point.y * (i + 2); }
        }
        return value;
      };
      let timestamp = 0;
      for (let warm = 0; warm < 8; warm++) { advance(warm); timestamp = await next(); renderer.render({ simulation, settings, profile, nowMs: timestamp }); }
      const intervals = [], cpu = [], drawCalls = [], tailDraws = [], bytes = [], modBytes = [];
      let pixelReads = 0, canvasAllocations = 0, bakes = 0, sprites = 0, environmentBuilds = 0;
      const hooks = [];
      for (const prototype of [globalThis.CanvasRenderingContext2D?.prototype, globalThis.OffscreenCanvasRenderingContext2D?.prototype].filter(Boolean)) {
        const original = prototype.getImageData; hooks.push([prototype, original]);
        prototype.getImageData = function (...args) { pixelReads++; return original.apply(this, args); };
      }
      const originalCreate = document.createElement;
      document.createElement = function (tag, ...args) { if (String(tag).toLowerCase() === 'canvas') canvasAllocations++; return originalCreate.call(this, tag, ...args); };
      const OriginalOffscreenCanvas = globalThis.OffscreenCanvas;
      if (OriginalOffscreenCanvas) globalThis.OffscreenCanvas = new Proxy(OriginalOffscreenCanvas, {
        construct(target, args, newTarget) { canvasAllocations++; return Reflect.construct(target, args, newTarget); },
      });
      const began = performance.now();
      try {
        for (let frame = 0; frame < frames; frame++) {
          const at = await next(); intervals.push(at - timestamp); timestamp = at; advance(frame + 8);
          const before = fingerprint(), start = performance.now();
          const metrics = renderer.render({ simulation, settings, profile, nowMs: at }); cpu.push(performance.now() - start);
          if (fingerprint() !== before) throw Error('Rendering modified the fixture physical state/history.');
          drawCalls.push(metrics.mainDrawCalls); tailDraws.push(renderer.modGraphics.metrics.tailDraws);
          bytes.push(metrics.cacheBytes); modBytes.push(metrics.modBytes);
          bakes += metrics.modTailBuilds || 0; sprites += metrics.modSpriteBuilds || 0; environmentBuilds += metrics.environmentBuilds || 0;
          if (performance.now() - began > 4000) break;
        }
      } finally {
        for (const [prototype, original] of hooks) prototype.getImageData = original;
        document.createElement = originalCreate;
        if (OriginalOffscreenCanvas) globalThis.OffscreenCanvas = OriginalOffscreenCanvas;
      }
      const resourceGrowthBytes = Math.max(...bytes) - Math.min(...bytes) + Math.max(...modBytes) - Math.min(...modBytes);
      if (pixelReads || canvasAllocations || bakes || sprites || environmentBuilds || resourceGrowthBytes)
        throw Error('Warm fish rendering read pixels, allocated canvases, rebuilt resources, or grew caches.');
      if (drawCalls.some(draws => draws !== drawCalls[0] || draws < 901 || draws > 903) || tailDraws.some(draws => draws !== 600))
        throw Error(`Expected constant901–903 total/600 tail draws, saw ${drawCalls[0]}/${tailDraws[0]}.`);
      const elapsed = intervals.reduce((sum, ms) => sum + ms, 0);
      cases.push({ mode: factionMode ? 'factions8' : 'normal', tails: moving ? 'moving with changing history and head turns' : 'still with populated history',
        count: cells.length, physics: 'disabled', samples: cpu.length, requestedFrames: frames, elapsedMs: elapsed,
        observedRafFps: elapsed ? cpu.length * 1000 / elapsed : 0,
        frameIntervalP50Ms: quantile(intervals, 0.5), frameIntervalP95Ms: quantile(intervals, 0.95),
        rendererP50Ms: quantile(cpu, 0.5), rendererP95Ms: quantile(cpu, 0.95),
        mainDrawCalls: quantile(drawCalls, 0.5), tailDrawCalls: quantile(tailDraws, 0.5),
        cacheBytes: Math.max(...bytes), modBytes: Math.max(...modBytes), pixelReads, canvasAllocations,
        tailBakes: bakes, spriteBuilds: sprites, environmentBuilds, resourceGrowthBytes, physicalStateUnchanged: true });
      renderer.dispose();
    }
    const gl = document.createElement('canvas').getContext('webgl'), debug = gl?.getExtension('WEBGL_debug_renderer_info');
    const gpu = gl ? { renderer: gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL || gl.RENDERER), vendor: gl.getParameter(debug?.UNMASKED_VENDOR_WEBGL || gl.VENDOR) } : { unavailable: true };
    mod.dispose(); return { cases, gpu, viewport: { width, height, dpr: 1 }, quality: 'fixed High', settings: base,
      fixture: '300 fish, all ten bodies and anatomical fins. Controlled rendering-only motion rewrites preallocated history slots and changes headings. Timed CPU excludes fixture updates and invariance checks; RAF intervals include harness work.' };
  }, { width, height, frames }));
  assert.equal(report.cases.length, 4); report.ok = true;
  console.log(JSON.stringify(report.cases.map(c => ({ mode: c.mode, tails: c.tails, rafFps: c.observedRafFps,
    cpuP50: c.rendererP50Ms, cpuP95: c.rendererP95Ms, samples: c.samples, draws: c.mainDrawCalls }))));
} catch (error) { report.error = error.stack || String(error); throw error; }
finally {
  if (browser) await browser.close(); await new Promise(done => server.close(done));
  await mkdir(dirname(reportPath), { recursive: true }); await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
}
