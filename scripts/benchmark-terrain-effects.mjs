#!/usr/bin/env node
/** Fast paired cached-overlay cost check. Frozen cells, no physics/native acceptance. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFile, writeFile, readdir, stat, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), web = resolve(root, 'web');
const option = (key, fallback) => process.argv.slice(2).find(arg => arg.startsWith(`--${key}=`))?.slice(key.length + 3) ?? fallback;
const reportPath = resolve(root, option('report', '.tmp/terrain-effects-benchmark.json'));
const frames = Number(option('frames', '90'));
const archive = await readFile(resolve(root, option('mod', 'release/mods/coral-drift.hymod')));
assert.ok(Number.isInteger(frames) && frames >= 30 && frames <= 240);
const require = createRequire(import.meta.url); let playwright;
for (const source of ['playwright', process.env.HAYYA_PLAYWRIGHT_PATH,
  resolve(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')].filter(Boolean)) {
  try { playwright = require(source); break; } catch {}
}
if (!playwright) throw Error('Playwright is required for the local rendering check.');
const types = { '.js': 'text/javascript', '.hymod': 'application/zip' };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/benchmark-example.hymod') { response.setHeader('Content-Type', 'application/zip'); response.end(archive); return; }
    if (url.pathname === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<body style="margin:0"><canvas id="scene"></canvas></body>'); return; }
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
const sha = bytes => createHash('sha256').update(bytes).digest('hex'), source = {};
for (const path of ['renderer.js', 'terrain-effects.js', 'settings.js', 'mod-renderer.js']) source[path] = sha(await readFile(resolve(web, path)));
const report = { schemaVersion: 1, generatedAtUtc: new Date().toISOString(), ok: false,
  kind: 'Paired 300-cell render-only effect toggle, frozen population/history and no physics. Short headless Chromium samples; no whole-app/native/physical-phone FPS acceptance.',
  source, host: { cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length }, cases: [] };
let browser;
try {
  browser = await playwright.chromium.launch(launch); report.browserVersion = browser.version();
  try { const session = await browser.newBrowserCDPSession(); report.systemGPU = (await session.send('SystemInfo.getInfo')).gpu; await session.detach(); } catch {}
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  Object.assign(report, await page.evaluate(async frames => {
    const [{ CanvasRenderer }, { normalizeSettings }, { QUALITY_PROFILES }, { generateEnvironment }, { prepareModArchive }] = await Promise.all([
      import('/renderer.js'), import('/settings.js'), import('/quality.js'), import('/environment.js'), import('/mods.js')]);
    const mod = await prepareModArchive(await (await fetch('/benchmark-example.hymod')).arrayBuffer());
    const width = 1600, height = 1000, cases = [], next = () => new Promise(done => requestAnimationFrame(done));
    const quantile = (values, q) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.ceil(values.length * q) - 1)] || 0;
    const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;
    const environment = new Environment(width, height, [{ kind: 'island', centerX: 0.5, centerY: 0.5, spanX: 0.2, spanY: 0.3,
      area: 0.06, physicalAspect: width * 0.2 / (height * 0.3), points: [
        { x: 0.4, y: 0.35 }, { x: 0.55, y: 0.36 }, { x: 0.6, y: 0.45 }, { x: 0.54, y: 0.5 },
        { x: 0.6, y: 0.65 }, { x: 0.45, y: 0.62 }, { x: 0.4, y: 0.5 } ] }], 80);
    for (const [world, graphics] of [['default', null], ['coral-drift', mod]]) {
      const base = normalizeSettings({ ...graphics?.manifest.settings, showNames: false, showCellBlobs: false,
        showBirthEchoes: false, showLifeAnimations: false, gridOpacity: 0, vignette: 0, qualityMode: 'high', renderScale: 1 });
      const cells = Array.from({ length: 300 }, (_, id) => {
        const level = id % 10 + 1, radius = base.baseRadius * base.radiusGrowth ** (level - 1);
        const x = 55 + id % 20 * 1490 / 19, y = 65 + Math.floor(id / 20) * 870 / 14, angle = id % 2 ? Math.PI + 0.08 : -0.08;
        return { id: id + 1, name: `Cell${id + 1}`, level, radius, x, y, angle, bornAt: -100,
          alive: true, eaten: 0, experience: 0, memory: [], tail: Array.from({ length: 24 }, (_, point) => ({
            x: x - Math.cos(angle) * point * radius * 0.1, y: y - Math.sin(angle) * point * radius * 0.1 })) };
      });
      const simulation = { time: 100, cells, corpses: [], deathEvents: [], birthEchoes: [], environment };
      const fingerprint = JSON.stringify(cells);
      const renderer = new CanvasRenderer(document.getElementById('scene')); renderer.resize({ width, height, dpr: 1 }); renderer.setMod(graphics);
      for (const enabled of [false, true]) {
        const settings = normalizeSettings({ ...base, walkableInnerShadow: enabled ? 0.2 : 0,
          terrainInnerShadow: enabled ? 0.3 : 0, sceneGradient: enabled ? 0.15 : 0 });
        let stamp = 0;
        for (let i = 0; i < 8; i++) { stamp = await next(); renderer.render({ simulation, settings, profile: QUALITY_PROFILES.high, nowMs: stamp }); }
        let reads = 0, allocations = 0; const hooks = [];
        for (const prototype of [globalThis.CanvasRenderingContext2D?.prototype, globalThis.OffscreenCanvasRenderingContext2D?.prototype].filter(Boolean)) {
          const original = prototype.getImageData; hooks.push([prototype, original]);
          prototype.getImageData = function (...args) { reads++; return original.apply(this, args); };
        }
        const create = document.createElement;
        document.createElement = function (tag, ...args) { if (String(tag).toLowerCase() === 'canvas') allocations++; return create.call(this, tag, ...args); };
        const OriginalOffscreenCanvas = globalThis.OffscreenCanvas;
        if (OriginalOffscreenCanvas) globalThis.OffscreenCanvas = new Proxy(OriginalOffscreenCanvas, { construct(target, args, ctor) { allocations++; return Reflect.construct(target, args, ctor); } });
        const intervals = [], cpu = [], bytes = [], draws = []; let builds = 0, metrics;
        try {
          for (let i = 0; i < frames; i++) {
            const at = await next(); intervals.push(at - stamp); stamp = at;
            const began = performance.now(); metrics = renderer.render({ simulation, settings, profile: QUALITY_PROFILES.high, nowMs: at });
            cpu.push(performance.now() - began); bytes.push(metrics.cacheBytes); draws.push(metrics.mainDrawCalls);
            builds += (metrics.environmentBuilds || 0) + (metrics.terrainShadeBuilds || 0) + (metrics.sceneGradientBuilds || 0);
          }
        } finally {
          for (const [prototype, original] of hooks) prototype.getImageData = original;
          document.createElement = create; if (OriginalOffscreenCanvas) globalThis.OffscreenCanvas = OriginalOffscreenCanvas;
        }
        if (reads || allocations || builds || Math.max(...bytes) !== Math.min(...bytes)) throw Error('Warm effects rebuilt, read pixels, allocated canvases, or grew resources.');
        if (JSON.stringify(cells) !== fingerprint) throw Error('Rendering changed physical state/history.');
        const elapsed = intervals.reduce((sum, n) => sum + n, 0);
        cases.push({ world, effects: enabled, cells: cells.length, samples: cpu.length, observedRafFps: cpu.length * 1000 / elapsed,
          rendererP50Ms: quantile(cpu, 0.5), rendererP95Ms: quantile(cpu, 0.95), intervalP50Ms: quantile(intervals, 0.5),
          intervalP95Ms: quantile(intervals, 0.95), drawCalls: quantile(draws, 0.5), gradientDraws: metrics.sceneGradientDraws,
          cacheBytes: Math.max(...bytes), pixelReads: reads, canvasAllocations: allocations, effectBuilds: builds, resourceGrowthBytes: 0, physicalStateUnchanged: true });
      }
      renderer.dispose();
    }
    mod.dispose(); return { cases, viewport: { width, height, dpr: 1 }, quality: 'fixed High', physics: 'disabled' };
  }, frames));
  assert.equal(report.cases.length, 4);
  for (let i = 0; i < 4; i += 2) assert.equal(report.cases[i + 1].drawCalls - report.cases[i].drawCalls, 1);
  report.ok = true; console.log(JSON.stringify(report.cases));
} catch (error) { report.error = error.stack || String(error); throw error; }
finally {
  if (browser) await browser.close(); await new Promise(done => server.close(done));
  await mkdir(dirname(reportPath), { recursive: true }); await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
}
