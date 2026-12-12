#!/usr/bin/env node
/** Short, paired Canvas comparison. This is not native/phone FPS acceptance. */
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const option = (name, fallback) => args.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const output = resolve(root, option("report", "docs/checks/blob-benchmark.json"));
let baselinePath = resolve(root, option("baseline", ".tmp/renderer-pre-blobs.js"));
const width = Number(option("width", "1600")), height = Number(option("height", "900"));
const warmupMs = Number(option("warmup", "500")), sampleMs = Number(option("sample", "1500"));
if (![width, height, warmupMs, sampleMs].every(Number.isFinite) || width < 1 || height < 1 || warmupMs < 0 || sampleMs < 100) throw Error("Invalid benchmark dimensions/durations.");
let beforeSource, baselineKind = "Captured pre-blob renderer";
try { beforeSource = await readFile(baselinePath); }
catch (error) {
  if (error.code !== "ENOENT" || args.some(value => value.startsWith("--baseline="))) throw error;
  baselinePath = resolve(root, "web/renderer.js");
  beforeSource = await readFile(baselinePath);
  baselineKind = "Current renderer with blobs disabled; original pre-change snapshot unavailable";
}
const beforeHash = createHash("sha256").update(beforeSource).digest("hex");
const hashes = {};
for (const file of ["renderer.js", "sim.js", "settings.js", "environment.js", "playback.js", "quality.js"]) hashes[file] = createHash("sha256").update(await readFile(resolve(root, "web", file))).digest("hex");
const require = createRequire(import.meta.url);
let playwright;
for (const candidate of ["playwright", process.env.HAYYA_PLAYWRIGHT_PATH, resolve(os.homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright")].filter(Boolean)) {
  try { playwright = require(candidate); break; } catch { /* Optional dev runtime. */ }
}
if (!playwright) throw Error("Playwright is required; set HAYYA_PLAYWRIGHT_PATH.");

const webRoot = resolve(root, "web");
const mime = { ".js": "text/javascript", ".png": "image/png", ".svg": "image/svg+xml" };
const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, "http://localhost").pathname;
    response.setHeader("Cache-Control", "no-store");
    if (pathname === "/") {
      response.setHeader("Content-Type", "text/html");
      response.end('<!doctype html><meta charset="utf-8"><title>Hayya short blob comparison</title><style>html,body{margin:0;overflow:hidden;background:#150c19}canvas{display:block}</style><canvas></canvas>');
      return;
    }
    if (pathname === "/renderer-before.js") {
      response.setHeader("Content-Type", "text/javascript"); response.end(beforeSource); return;
    }
    const file = resolve(webRoot, "." + decodeURIComponent(pathname));
    if (!file.startsWith(webRoot + sep)) throw Error("Outside web root");
    response.setHeader("Content-Type", mime[extname(file)] ?? "application/octet-stream");
    response.end(await readFile(file));
  } catch { response.writeHead(404); response.end("Not found"); }
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
let browser;
const startedAt = new Date().toISOString();
try {
  const launch = { headless: !args.includes("--headed"), args: ["--enable-precise-memory-info", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"] };
  const explicit = option("executable", process.env.HAYYA_CHROMIUM_PATH);
  if (explicit) launch.executablePath = explicit;
  else {
    try {
      const cache = resolve(os.homedir(), "AppData/Local/ms-playwright");
      const version = (await readdir(cache)).filter(name => /^chromium-\d+$/.test(name)).sort((a, b) => Number(a.split("-")[1]) - Number(b.split("-")[1])).at(-1);
      const folder = (await readdir(resolve(cache, version))).find(name => name.startsWith("chrome-win"));
      launch.executablePath = resolve(cache, version, folder, "chrome.exe");
    } catch { /* Use normal Playwright discovery. */ }
  }
  browser = await playwright.chromium.launch(launch);
  const cdp = await browser.newBrowserCDPSession();
  const systemInfo = await cdp.send("SystemInfo.getInfo").catch(error => ({ error: error.message }));
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.stack ?? error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(async () => {
    const modules = await Promise.all([import("/sim.js"), import("/settings.js"), import("/renderer-before.js"), import("/renderer.js"), import("/quality.js"), import("/playback.js"), import("/benchmark.js")]);
    globalThis.harness = { modules };
  });
  const configurations = [];
  for (const layout of ["ordinary", "close groups"]) {
    if (option("case", "all") === "close-render") {
      if (layout === "close groups") for (const phase of ["before", "after"]) configurations.push({ layout, phase, physics: false });
      continue;
    }
    for (const phase of ["before", "after", "after", "before"]) configurations.push({ layout, phase, physics: true });
    for (const phase of ["before", "after"]) configurations.push({ layout, phase, physics: false });
  }
  const results = [];
  for (const config of configurations) {
    const result = await page.evaluate(async ({ config, width, height, warmupMs, sampleMs }) => {
      const [simModule, settingsModule, before, after, quality, playback, benchmark] = harness.modules;
      const settings = settingsModule.normalizeSettings({ ...settingsModule.DEFAULT_SETTINGS, initialCells: 1, maxCells: 300, autoRestart: false, minimumWalkableDesktop: 100, minimumWalkableMobile: 100, birthChance: 0, showCellBlobs: config.phase === "after", qualityMode: "high" });
      const sim = new simModule.Simulation(width, height, settings, benchmark.seededRandom(20261025));
      sim.cells.length = 0; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0; sim.nextId = 1; sim.time = 0;
      const columns = 24, rows = 13;
      for (let index = 0; index < 300; index++) {
        const group = Math.floor(index / 15), local = index % 15;
        // Same-level founders keep combat from changing the paired cohort and
        // exercise the largest eligible blob-neighbor population.
        const level = 1;
        const radius = settings.baseRadius * settings.radiusGrowth ** (level - 1);
        const spacing = radius * 2 + 2;
        const centerX = (group % 5 + 0.5) * width / 5, centerY = (Math.floor(group / 5) + 0.5) * height / 4;
        const x = config.layout === "ordinary" ? (index % columns + 0.5) * width / columns : centerX + (local % 3 - 1) * spacing;
        const y = config.layout === "ordinary" ? (Math.floor(index / columns) + 0.5) * height / rows : centerY + (Math.floor(local / 3) - 2) * spacing;
        const angle = config.layout === "ordinary" ? index * 2.399963229728653 : Math.atan2(centerY - y, centerX - x);
        const cell = sim.addCell({ level, x, y, angle });
        if (!cell) throw Error("Could not place all 300 cells");
        for (let p = 27; p >= 0; p--) cell.tail.push({ x: cell.x - Math.cos(angle) * p * 0.8, y: cell.y - Math.sin(angle) * p * 0.8 });
      }
      const fingerprint = () => sim.cells.map(cell => [cell.id, cell.level, cell.x, cell.y, cell.angle].map(value => Number(value.toFixed(6))).join(",")).join(";");
      const initialState = fingerprint();
      const Renderer = config.phase === "before" ? before.CanvasRenderer : after.CanvasRenderer;
      const renderer = new Renderer(document.querySelector("canvas"));
      renderer.resize({ width, height, dpr: 1 });
      const profile = quality.QUALITY_PROFILES.high;
      const summary = () => new benchmark.MetricHistogram(0.01, 1000);
      const intervals = summary(), simulation = summary(), render = summary(), draws = summary(), blobBuild = summary(), candidates = summary(), pairs = summary();
      let minimumCells = sim.cells.length, maximumCells = sim.cells.length, maximumBlobPairs = 0;
      let accumulator = 0, previous = null, sampleStart = null, sampleEnd = null, sceneStart = 0, frames = 0, phaseStart = null, sampling = false, lastSampleTimestamp = null;
      const heapStart = performance.memory?.usedJSHeapSize ?? null;
      const diagnosticsStart = { ...sim.diagnostics };
      await new Promise(resolve => {
        function frame(timestamp) {
          if (phaseStart === null) phaseStart = timestamp;
          const wallMs = previous === null ? 0 : timestamp - previous;
          previous = timestamp;
          if (!sampling && timestamp - phaseStart >= warmupMs) { sampling = true; sampleStart = performance.now(); sceneStart = sim.time; }
          if (sampling && performance.now() - sampleStart >= sampleMs) { sampleEnd = performance.now(); resolve(); return; }
          const started = performance.now();
          if (config.physics) {
            accumulator = playback.accumulatePlaybackTime(accumulator, wallMs, 1);
            let completed = 0;
            while (accumulator + 1e-12 >= playback.PHYSICS_STEP_SECONDS && completed < playback.MAX_PHYSICS_STEPS) {
              sim.step(playback.PHYSICS_STEP_SECONDS); accumulator = Math.max(0, accumulator - playback.PHYSICS_STEP_SECONDS); completed++;
            }
          }
          const simulationMs = performance.now() - started;
          const metrics = renderer.render({ simulation: sim, settings, profile, nowMs: timestamp });
          if (sampling) {
            if (lastSampleTimestamp !== null) intervals.add(timestamp - lastSampleTimestamp);
            lastSampleTimestamp = timestamp;
            simulation.add(simulationMs); render.add(metrics.renderSubmissionMs); draws.add(metrics.drawCalls);
            blobBuild.add(metrics.blobBuildMs ?? 0); candidates.add(metrics.blobCandidates ?? 0); pairs.add(metrics.blobPairs ?? 0);
            maximumBlobPairs = Math.max(maximumBlobPairs, metrics.blobPairs ?? 0);
            minimumCells = Math.min(minimumCells, sim.cells.length); maximumCells = Math.max(maximumCells, sim.cells.length); frames++;
          }
          requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
      });
      const elapsedMs = sampleEnd - sampleStart, finalState = fingerprint();
      const finalDiagnostics = { ...renderer.diagnostics }, counters = {};
      for (const [key, value] of Object.entries(sim.diagnostics)) if (Number.isFinite(value)) counters[key] = key.startsWith("last") ? value : value - (diagnosticsStart[key] ?? 0);
      renderer.dispose();
      return { ...config, count: 300, minimumCells, maximumCells, finalCells: sim.cells.length, initialState, finalState, elapsedMs, frames, fps: frames * 1000 / elapsedMs, frameIntervalMs: intervals.summary(), simulationMs: simulation.summary(), renderSubmissionMs: render.summary(), drawCalls: draws.summary(), blobBuildMs: blobBuild.summary(), blobCandidates: candidates.summary(), blobPairs: pairs.summary(), maximumBlobPairs, requestedSceneRate: config.physics ? 5 : 0, achievedSceneRate: (sim.time - sceneStart) * 1000 / elapsedMs, sceneSeconds: sim.time - sceneStart, quality: "high (fixed, prevents adaptive-quality confounding)", viewport: { width, height, dpr: 1, backingWidth: width, backingHeight: height }, settings, diagnostics: counters, renderer: finalDiagnostics, heapStart, heapEnd: performance.memory?.usedJSHeapSize ?? null, visibility: document.visibilityState };
    }, { config, width, height, warmupMs, sampleMs });
    result.initialStateSha256 = createHash("sha256").update(result.initialState).digest("hex");
    result.finalStateSha256 = createHash("sha256").update(result.finalState).digest("hex");
    delete result.initialState; delete result.finalState;
    results.push(result);
    if (config.layout === "close groups" && !config.physics) {
      const screenshot = resolve(root, `docs/cell-blobs-${config.phase}.png`);
      await page.screenshot({ path: screenshot });
      result.screenshot = `docs/cell-blobs-${config.phase}.png`;
    }
    console.log(`${config.layout} ${config.physics ? "active" : "render only"} ${config.phase}: ${result.fps.toFixed(1)} FPS, render p50/p95 ${result.renderSubmissionMs.p50.toFixed(2)}/${result.renderSubmissionMs.p95.toFixed(2)} ms, ${result.maximumBlobPairs} blob pairs`);
  }
  const pairedInitialStates = ["ordinary", "close groups"].every(layout => new Set(results.filter(result => result.layout === layout).map(result => result.initialStateSha256)).size === 1);
  const frozenStateUnchanged = results.filter(result => !result.physics).every(result => result.initialStateSha256 === result.finalStateSha256);
  const populationMaintained = results.every(result => result.minimumCells === 300 && result.maximumCells === 300 && result.finalCells === 300);
  const meshExercised = results.some(result => result.phase === "after" && result.layout === "close groups" && result.maximumBlobPairs > 0);
  const comparisons = [];
  for (const layout of ["ordinary", "close groups"]) for (const physics of [true, false]) {
    const select = phase => results.filter(result => result.layout === layout && result.physics === physics && result.phase === phase);
    const average = (items, selector) => items.reduce((sum, item) => sum + selector(item), 0) / items.length;
    const before = select("before"), after = select("after");
    if (!before.length || !after.length) continue;
    comparisons.push({ layout, physics, beforeFps: average(before, item => item.fps), afterFps: average(after, item => item.fps), beforeRenderMeanMs: average(before, item => item.renderSubmissionMs.mean), afterRenderMeanMs: average(after, item => item.renderSubmissionMs.mean), renderMeanDeltaMs: average(after, item => item.renderSubmissionMs.mean) - average(before, item => item.renderSubmissionMs.mean), beforeSimulationMeanMs: average(before, item => item.simulationMs.mean), afterSimulationMeanMs: average(after, item => item.simulationMs.mean) });
  }
  const functionalChecksPassed = errors.length === 0 && pairedInitialStates && frozenStateUnchanged && populationMaintained && meshExercised;
  const report = { schemaVersion: 1, startedAt, finishedAt: new Date().toISOString(), ok: functionalChecksPassed, functionalChecksPassed, nativeFpsAcceptanceEstablished: false, runtime: launch.headless ? "Headless Chromium; relative comparison, not Windows/Android acceptance" : "Headed Chromium; isolated production canvas", browserVersion: browser.version(), cpu: os.cpus()[0]?.model, logicalProcessors: os.cpus().length, systemInfo, source: { baselineKind, beforeRendererPath: baselinePath, beforeRendererSha256: beforeHash, currentFiles: hashes }, methodology: "Seeded 300-cell fixed cohorts, same input fingerprint. Active before/after run in ABBA order per layout. Production fixed-step accumulator at current 1x (5 scene seconds per wall second), with uncapped rAF wall intervals; renderer submission CPU is not GPU execution time. Frozen scenes measure identical geometry without simulation and are the direct added-renderer-cost comparison. Dynamic states can diverge with frame pacing; complete-loop samples establish functional load behavior, not identical final trajectories. Fixed high quality/DPR1 and no terrain isolate added blob cost; UI overhead and native WebView/phone behavior are not measured. Short samples have coarse percentiles and cannot establish long-session stability or native 60 FPS acceptance.", warmupMs, sampleMs, checks: { pairedInitialStates, frozenStateUnchanged, populationMaintained, meshExercised, noPageErrors: errors.length === 0 }, comparisons, results, errors };
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + "\n");
  console.log(`Report: ${output}`);
  if (!report.ok) process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  await new Promise(done => server.close(done));
}
