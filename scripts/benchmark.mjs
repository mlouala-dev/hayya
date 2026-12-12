#!/usr/bin/env node
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir, readdir, stat } from "node:fs/promises";
import { resolve, dirname, extname, sep, isAbsolute } from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { benchmarkScenarios, createBenchmarkController, MetricHistogram } from "../web/benchmark.js";
import { PLAYBACK_MAPPING, playbackRate, advancePlaybackFrame } from "../web/playback.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const argument = (name, fallback) => {
  const value = args.find(item => item.startsWith(`--${name}=`));
  const index = args.indexOf(`--${name}`);
  return value ? value.slice(name.length + 3) : index >= 0 ? args[index + 1] : fallback;
};
const suite = argument("suite", "quick").toLowerCase();
const runtime = argument("runtime", "chromium").toLowerCase();
const width = Number(argument("width", "1920"));
const height = Number(argument("height", "1080"));
const dpr = Number(argument("dpr", "1"));
const warmupMs = Number(argument("warmup", "5")) * 1000;
const durationSeconds = Number(argument("duration", suite === "soak" ? "1800" : "10"));
const count = Number(argument("count", "300"));
const reportPath = resolve(root, argument("report", `.tmp/benchmarks/${runtime}-${suite}-${Date.now()}.json`));
const webRoot = resolve(root, argument("web-root", "web"));
const source = {
  webRoot,
  capturedAtUtc: new Date().toISOString(),
  files: (await Promise.all(["sim.js", "settings.js", "factions.js", "renderer.js", "history.js", "playback.js", "environment.js"].map(async file => {
    try { return { file, sha256: createHash("sha256").update(await readFile(resolve(webRoot, file))).digest("hex") }; }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
  }))).filter(Boolean),
};
if (![width, height, dpr, warmupMs, durationSeconds, count].every(Number.isFinite) || width < 1 || height < 1 || dpr <= 0 || durationSeconds <= 0 || warmupMs < 0 || count < 1) throw Error("Invalid numeric benchmark arguments.");
if (!["quick", "full", "soak"].includes(suite)) throw Error("--suite must be quick, full, or soak.");
if (!["simulation", "chromium"].includes(runtime)) throw Error("--runtime must be simulation or chromium; use benchmark-windows.ps1 for native WebView2.");
if (runtime === "simulation" && suite === "soak") throw Error("A CPU-only sample is not a real-time viewport soak. Use Chromium or the native Windows soak runner.");
const scenarios = suite === "soak" ? [
  { name: `${count} cells, ordinary soak`, count, seed: 20261025, qualityMode: "auto", sampleMs: durationSeconds * 1000 / 3 },
  { name: `${count} cells, long tails and mindmap soak`, count, seed: 20261025, qualityMode: "auto", tailPoints: 180, mindmap: true, sampleMs: durationSeconds * 1000 / 3 },
  { name: `${count} cells, births and combat soak`, count, seed: 20261025, qualityMode: "auto", scenario: "churn", sampleMs: durationSeconds * 1000 / 3 },
] : benchmarkScenarios(suite);
if (suite === "full") scenarios.push({ name: "300 cells, maximum 360-point histories", count: 300, seed: 20261025, qualityMode: "auto", physics: true, speed: 1, tailPoints: 360 });
const specification = { scenarios, warmupMs, sampleMs: durationSeconds * 1000 };
await mkdir(dirname(reportPath), { recursive: true });

async function simulationBenchmark() {
  const { Simulation } = await import(pathToFileURL(resolve(webRoot, "sim.js")));
  const { DEFAULT_SETTINGS, normalizeSettings } = await import(pathToFileURL(resolve(webRoot, "settings.js")));
  let settings = normalizeSettings(DEFAULT_SETTINGS);
  const simulation = new Simulation(width, height, settings);
  let state = { speed: 1, paused: false, physicsEnabled: true };
  const controller = createBenchmarkController({
    simulation, renderer: null,
    getSettings: () => settings,
    setSettings: value => { settings = normalizeSettings(value); simulation.applySettings(settings); },
    getState: () => state, setState: value => { state = { ...state, ...value }; },
    invalidate() {},
    getViewport: () => ({ width, height, dpr: 1, canvasWidth: null, canvasHeight: null }),
    getQuality: () => ({ mode: settings.qualityMode ?? "legacy", profile: "not rendered", changes: [] }),
  });
  const results = [];
  for (const scenario of scenarios) {
    const config = controller.configure(scenario);
    if (scenario.physics === false) {
      results.push({ ...config, runtime: "Node simulation only", rendered: false, skipped: true, reason: "Render-only scenario; no simulation work to measure." });
      continue;
    }
    const speed = config.options.speed;
    const sceneRate = playbackRate(speed);
    // Simulation.step intentionally clips individual sleep-sized calls to 1s.
    // Split a displayed frame above 60 raw scene seconds/s so 20x still does
    // all fixed substeps for the mapped scene rate without truncating them.
    const advance = () => advancePlaybackFrame(simulation, speed);
    const warmupFrames = Math.max(5, Math.min(120, Math.round(warmupMs / 1000 * 60 / sceneRate)));
    for (let frame = 0; frame < warmupFrames; frame++) advance();
    const sampleFrames = Math.max(20, Math.min(speed > 1 ? 60 : 600, Math.round(durationSeconds * 60)));
    const duration = new MetricHistogram(0.01, 1000);
    const diagnosticsStart = { ...simulation.diagnostics };
    for (let frame = 0; frame < sampleFrames; frame++) {
      const start = performance.now();
      advance();
      duration.add(performance.now() - start);
    }
    const diagnostics = {};
    for (const [key, value] of Object.entries(simulation.diagnostics ?? {})) if (Number.isFinite(value)) diagnostics[key] = key.startsWith("last") ? value : value - (diagnosticsStart[key] ?? 0);
    const result = { ...config, requestedSceneRate: sceneRate, runtime: "Node simulation only", rendered: false, warmupFrames, warmupSceneSeconds: warmupFrames * sceneRate / 60, sceneSecondsPerDisplayFrame: sceneRate / 60, sampleFrames, millisecondsPerDisplayFrame: duration.summary(), finalCells: simulation.cells.length, diagnostics, diagnosticsEnd: { ...simulation.diagnostics } };
    results.push(result);
    console.log(`${scenario.name}: CPU p50 ${result.millisecondsPerDisplayFrame.p50.toFixed(2)} ms; p95 ${result.millisecondsPerDisplayFrame.p95.toFixed(2)} ms`);
  }
  return { schemaVersion: 2, playbackMapping: PLAYBACK_MAPPING, ok: true, runtime: "Node simulation only", methodology: "Seeded fixed-step CPU sample; one display frame advances requestedSceneRate / 60 scene seconds using the remapped playback labels (1x = former 5x pace). This reports CPU cost, without rendering, frame pacing or a native FPS acceptance claim.", source, nodeVersion: process.version, cpu: os.cpus()[0]?.model, logicalProcessors: os.cpus().length, width, height, specification, results };
}

async function findPlaywright() {
  const require = createRequire(import.meta.url);
  const candidates = ["playwright", process.env.HAYYA_PLAYWRIGHT_PATH, resolve(os.homedir(), ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright")].filter(Boolean);
  for (const candidate of candidates) { try { return require(candidate); } catch {} }
  throw Error("Playwright is required for the optional Chromium benchmark. Install it as a development tool or set HAYYA_PLAYWRIGHT_PATH. Native Windows and simulation benchmarks do not require Playwright.");
}

async function browserBenchmark() {
  const { chromium } = await findPlaywright();
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json" };
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://localhost");
      const path = resolve(webRoot, "." + decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname));
      if (!path.startsWith(webRoot + sep) || !(await stat(path)).isFile()) { response.writeHead(403); response.end(); return; }
      response.writeHead(200, { "Content-Type": types[extname(path)] ?? "application/octet-stream", "Cache-Control": "no-store" });
      response.end(await readFile(path));
    } catch { response.writeHead(404); response.end("Not found"); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    const launchOptions = { headless: !args.includes("--headed"), args: ["--enable-precise-memory-info", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"] };
    const explicitExecutable = argument("executable", process.env.HAYYA_CHROMIUM_PATH);
    if (explicitExecutable) launchOptions.executablePath = explicitExecutable;
    else {
      const cache = resolve(os.homedir(), "AppData/Local/ms-playwright");
      try {
        const version = (await readdir(cache)).filter(name => /^chromium-\d+$/.test(name)).sort((a, b) => Number(a.split("-")[1]) - Number(b.split("-")[1])).at(-1);
        const directory = (await readdir(resolve(cache, version))).find(name => name.startsWith("chrome-win"));
        launchOptions.executablePath = resolve(cache, version, directory, "chrome.exe");
      } catch { /* Playwright's normal executable discovery supplies the fallback. */ }
    }
    browser = await chromium.launch(launchOptions);
    const session = await browser.newBrowserCDPSession();
    const systemInfo = await session.send("SystemInfo.getInfo").catch(error => ({ error: error.message }));
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.stack ?? error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.exposeFunction("benchmarkProgress", async value => {
      await writeFile(reportPath + ".progress.json", JSON.stringify(value, null, 2));
      const phase = value.phase ?? "sample";
      if (phase !== "sample" || Math.floor((value.elapsedMs ?? 0) / 1000) % 60 < 10) console.log(`${phase}: ${value.scenario ?? value.result?.options?.name ?? "benchmark"} ${Math.round((value.elapsedMs ?? 0) / 1000)}s`);
    });
    await page.addInitScript(() => addEventListener("hayya-benchmark-progress", event => globalThis.benchmarkProgress(event.detail)));
    await page.goto(`http://127.0.0.1:${server.address().port}/?native=benchmark&benchmark=1`, { waitUntil: "load" });
    await page.waitForFunction(() => !!globalThis.hayya?.benchmark?.run, null, { timeout: 20000 });
    const report = await page.evaluate(spec => globalThis.hayya.benchmark.run(spec), specification);
    return { ...report, runtime: launchOptions.headless ? "Headless Chromium; relative renderer comparisons only" : "Headed Chromium", browserVersion: browser.version(), cpu: os.cpus()[0]?.model, logicalProcessors: os.cpus().length, systemInfo, errors };
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
}

try {
  const report = runtime === "simulation" ? await simulationBenchmark() : await browserBenchmark();
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(`Benchmark report: ${reportPath}`);
  if (!report.ok) process.exitCode = 1;
} catch (error) {
  await writeFile(reportPath, JSON.stringify({ ok: false, runtime, error: error.stack ?? String(error) }, null, 2));
  console.error(error.stack ?? error);
  process.exitCode = 1;
}
