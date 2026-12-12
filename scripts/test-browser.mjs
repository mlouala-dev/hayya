#!/usr/bin/env node
/** Isolated functional browser checks; these are not native FPS acceptance tests. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { packModFolder } from "./pack-mod.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const webRoot = resolve(root, "web");
const args = process.argv.slice(2);
const argument = (name, fallback) =>
  args.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3) ??
  fallback;
const caseFilter = argument("filter", "").toLowerCase();
const reportPath = resolve(
  root,
  argument("report", ".tmp/browser-tests/report.json"),
);
const standaloneMods = new Map();
const require = createRequire(import.meta.url);
let playwright;
for (const candidate of [
  "playwright",
  process.env.HAYYA_PLAYWRIGHT_PATH,
  resolve(
    os.homedir(),
    ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright",
  ),
].filter(Boolean)) {
  try {
    playwright = require(candidate);
    break;
  } catch {
    /* Try the next optional development runtime. */
  }
}
if (!playwright)
  throw Error(
    "Playwright is required for browser checks. Install it as a development tool or set HAYYA_PLAYWRIGHT_PATH.",
  );
await mkdir(dirname(reportPath), { recursive: true });

const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost");
    const path = resolve(
      webRoot,
      "." +
        decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname),
    );
    if (!path.startsWith(webRoot + sep) || !(await stat(path)).isFile()) {
      response.writeHead(403);
      response.end();
      return;
    }
    response.writeHead(200, {
      "Content-Type": types[extname(path)] ?? "application/octet-stream",
      "Cache-Control": "no-store",
    });
    response.end(await readFile(path));
  } catch {
    response.writeHead(404);
    response.end("Not found");
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}`;
const launchOptions = {
  headless: true,
  timeout: 30000,
  args: [
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
  ],
};
const explicitExecutable = argument(
  "executable",
  process.env.HAYYA_CHROMIUM_PATH,
);
if (explicitExecutable) launchOptions.executablePath = explicitExecutable;
else {
  try {
    const cache = resolve(os.homedir(), "AppData/Local/ms-playwright");
    const version = (await readdir(cache))
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort()
      .at(-1);
    const directory = (await readdir(resolve(cache, version))).find((name) =>
      name.startsWith("chrome-win"),
    );
    launchOptions.executablePath = resolve(
      cache,
      version,
      directory,
      "chrome.exe",
    );
  } catch {
    /* Playwright's standard executable discovery is the fallback. */
  }
}

const report = {
  schemaVersion: 1,
  kind: "Isolated headless functional integration, not native FPS acceptance",
  generatedAtUtc: new Date().toISOString(),
  ok: false,
  cases: [],
};
let browser;
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const work = (page) =>
  page.evaluate(() => ({
    frames: hayya.performance.renderedFrames,
    steps: hayya.performance.physicsSteps,
    ui: hayya.performance.uiUpdates,
    scheduled: hayya.performance.scheduled,
    time: hayya.simulation.time,
  }));
async function ready(page, path = "/?debug=1&native=browser-test") {
  await page.goto(base + path, { waitUntil: "load" });
  await page.waitForFunction(
    () => globalThis.hayya?.performance?.renderedFrames > 0,
  );
}
const SETTINGS_CATEGORY_NAMES = {
  Scene: 'Population', Environment: 'World', 'Movement & boundaries': 'Motion',
  'Life & encounters': 'Life', 'Vision & memory': 'Awareness',
  Appearance: 'Style', 'Graphical mods': 'Designs',
};
async function settingsCategory(page, name, { advanced = true } = {}) {
  if (advanced) await page.locator('#settings-advanced').check();
  const search = page.locator('#settings-search');
  if (await search.inputValue()) await settingsSearch(page, '');
  const target = page.locator('#settings-nav').getByRole('button', { name: SETTINGS_CATEGORY_NAMES[name] ?? name, exact: true });
  if (!await target.isVisible()) await page.locator('#settings-category-picker').click();
  await target.click();
}
async function settingsSearch(page, query) {
  const input = page.locator('#settings-search');
  if (!await input.isVisible()) await page.locator('#settings-search-toggle').click();
  await input.fill(query);
}
async function overviewStyling(page) {
  return page.evaluate(() => ({
    quickRows: Array.from(document.querySelectorAll('.settings-overview-controls .field')).map(row => row.getBoundingClientRect().height),
    cards: Array.from(document.querySelectorAll('.settings-overview-grid .settings-card')).map(card => {
      const icon = card.querySelector(':scope > .settings-card-icon'), style = getComputedStyle(icon);
      return { height: card.getBoundingClientRect().height, position: style.position,
        background: style.backgroundColor, border: parseFloat(style.borderWidth), padding: parseFloat(style.padding),
        mask: style.maskImage || style.webkitMaskImage, svgWidth: icon.querySelector('svg').getBoundingClientRect().width };
    }),
  }));
}
function assertWatermarkCards(appearance) {
  assert.ok(appearance.cards.length >= 7);
  for (const card of appearance.cards) {
    assert.equal(card.position, 'absolute'); assert.equal(card.background, 'rgba(0, 0, 0, 0)');
    assert.equal(card.border, 0); assert.equal(card.padding, 0);
    assert.match(card.mask, /gradient\(/); assert.ok(card.svgWidth >= 90);
  }
}
function settingNumber(page, key) {
  const raw = page.locator(`[data-setting-key="${key}"] input[type="number"]`);
  return {
    raw,
    async fill(value) {
      const scale = Number(await raw.getAttribute('data-value-scale')) || 1;
      await raw.fill(String(Number((Number(value) * scale).toPrecision(12))));
    },
    async inputValue() {
      const scale = Number(await raw.getAttribute('data-value-scale')) || 1;
      return String(Number((Number(await raw.inputValue()) / scale).toPrecision(12)));
    },
  };
}
async function settingsAction(page, id) {
  const target = page.locator(`#${id}`);
  if (!await target.isVisible()) await page.locator('#settings-more').click();
  await target.click();
}
async function closeSettings(page) {
  await page.locator('#settings-dialog button[aria-label="Close settings"]').click();
}
async function idle(page) {
  await page.waitForFunction(() => !globalThis.hayya.performance.scheduled);
  const before = await work(page);
  await delay(350);
  const after = await work(page);
  assert.equal(
    after.frames,
    before.frames,
    "idle scene must not redraw continuously",
  );
  assert.equal(after.steps, before.steps, "idle scene must not simulate");
  assert.equal(
    after.ui,
    before.ui,
    "idle scene must not poll hidden statistics",
  );
  assert.equal(after.time, before.time);
  return { before, after };
}
async function physicsSnapshot(page) {
  return page.evaluate(() => ({
    time: hayya.simulation.time,
    cells: hayya.simulation.cells.map((cell) => ({
      id: cell.id,
      x: cell.x,
      y: cell.y,
      angle: cell.angle,
      radius: cell.radius,
      speed: cell.speed,
      vision: cell.vision,
      level: cell.level,
      factionId: cell.factionId,
      cooldown: cell.cooldown,
      bornAt: cell.bornAt,
      eaten: cell.eaten,
      experience: cell.experience,
      tail: Array.from(cell.tail, (point) => ({ x: point.x, y: point.y })),
      memory: Array.from(cell.memory, (mark) => ({
        x: mark.x,
        y: mark.y,
        level: mark.level,
        kind: mark.kind,
        seenAt: mark.seenAt,
        strength: mark.strength,
      })),
    })),
  }));
}
async function saved(page) {
  await page.waitForFunction(
    () =>
      document.getElementById("save-status").textContent ===
      "Saved",
  );
}
async function environmentSnapshot(page) {
  return page.evaluate(() => ({
    mobile: hayya.simulation.mobileEnvironment,
    walkableFraction: hayya.simulation.environment.walkableFraction,
    islandFraction: hayya.simulation.environment.islandFraction,
    islands: hayya.simulation.environment.islands.length,
    obstacles: hayya.simulation.environment.obstacles.length,
    version: hayya.simulation.environment.version,
    width: hayya.simulation.width,
    height: hayya.simulation.height,
    islandGeometry: hayya.simulation.environment.islands.map(island => ({
      area: island.area,
      width: island.bounds.maxX - island.bounds.minX,
      height: island.bounds.maxY - island.bounds.minY,
    })),
    shape: JSON.stringify(hayya.simulation.environment.obstacles.map(obstacle => obstacle.points)),
  }));
}
async function hymodFixture(page, configuration = {}) {
  return page.evaluate(async configuration => {
    const { zipSync, strToU8 } = await import('/vendor/fflate-0.8.2.js');
    const files = {};
    const image = (path, width, height, paint, mime = 'image/png') => {
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d'); paint(ctx, width, height);
      const binary = atob(canvas.toDataURL(mime, 1).split(',')[1]);
      files[path] = Uint8Array.from(binary, character => character.charCodeAt(0));
    };
    const side = configuration.sourceSide || 32, body = configuration.opaque ? 'body.jpg' : 'body.png';
    image(body, side, side, ctx => {
      ctx.scale(side / 32, side / 32);
      if (configuration.opaque) { ctx.fillStyle = '#24244c'; ctx.fillRect(0, 0, 32, 32); }
      ctx.fillStyle = '#ffd200'; ctx.fillRect(2, 5, 8, 22);
      ctx.fillStyle = '#1850ee'; ctx.beginPath(); ctx.moveTo(12, 4); ctx.lineTo(30, 16); ctx.lineTo(12, 28); ctx.closePath(); ctx.fill();
    }, configuration.opaque ? 'image/jpeg' : 'image/png');
    if (configuration.mask) image('mask.png', side, side, ctx => {
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, side, side);
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, side / 2, side);
    });
    if (configuration.tail) image('tail.png', 64, 16, ctx => {
      ctx.fillStyle = '#e7a52c'; ctx.fillRect(0, 3, 64, 10);
      ctx.fillStyle = '#7d4512'; for (let x = 0; x < 64; x += 8) ctx.fillRect(x, 3, 3, 10);
    });
    image('grass.png', 8, 8, ctx => { ctx.fillStyle = '#2b7f37'; ctx.fillRect(0, 0, 8, 8); ctx.fillStyle = '#3e9947'; ctx.fillRect(4, 0, 4, 8); });
    image('earth.png', 8, 8, ctx => { ctx.fillStyle = '#795432'; ctx.fillRect(0, 0, 8, 8); ctx.fillStyle = '#8b623e'; ctx.fillRect(4, 0, 4, 8); });
    image('border.png', 16, 8, ctx => { ctx.fillStyle = '#d6bd7f'; ctx.fillRect(0, 0, 16, 8); ctx.fillStyle = '#5e3c20'; ctx.fillRect(0, 3, 16, 2); });
    for (const path of ['birth.png', 'death.png']) image(path, 64, 32, ctx => {
      ctx.lineWidth = 4; ctx.strokeStyle = path.startsWith('birth') ? '#9aeaf3' : '#ff823d';
      ctx.beginPath(); ctx.arc(16, 16, 6, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(48, 16, 12, 0, Math.PI * 2); ctx.stroke();
    });
    const manifest = {
      format: 'hayya-mod', formatVersion: configuration.formatVersion ?? 1,
      id: configuration.id || 'hymod-fixture', name: configuration.name || 'Hymod test world',
      assets: { terrain: { filler: 'earth.png', border: 'border.png', playground: 'grass.png' },
        cells: [{ level: 1, image: body, ...(configuration.mask ? { mask: 'mask.png' } : {}), ...(configuration.tail ? { tail: 'tail.png' } : {}) }],
        birth: { image: 'birth.png', frames: 2 }, death: { image: 'death.png', frames: 2 } },
      options: { tileSize: 16, borderWidth: 12, orientation: configuration.orientation || 'left-right',
        tailDirection: 'left-right', explosion: true, birthEcho: true, ...configuration.options },
      settings: { baseSpeed: 73, showNames: false, gridOpacity: 0, vignette: 0, showCellBlobs: false, ...configuration.settings },
    };
    if (configuration.paddingBytes) files['notes.dat'] = Uint8Array.from({ length: configuration.paddingBytes }, (_, i) => i * 37 & 255);
    files['mod.json'] = strToU8(JSON.stringify(manifest));
    return Array.from(zipSync(files, { level: 0 }));
  }, configuration);
}
async function hymodReady(page, id = null) {
  await page.waitForFunction(id => globalThis.hayya?.mod && !hayya.mod.busy && (id === null || hayya.mod.id === id), id);
}
// Authoring examples remain standalone test inputs, outside packaged web assets.
async function standaloneModBase64(id) {
  if (id === "coral-drift-v1") {
    return (await readFile(resolve(root, "tests", "fixtures", `${id}.hymod`))).toString("base64");
  }
  if (!standaloneMods.has(id)) {
    const archive = packModFolder(resolve(root, "mods", id), {
      out: resolve(`${reportPath}.fixtures`, `${id}.hymod`),
    });
    standaloneMods.set(id, archive.then(({ bytes }) => Buffer.from(bytes).toString("base64")));
  }
  return standaloneMods.get(id);
}
async function runCase(name, execute, { modFixtures = [], ...contextOptions } = {}) {
  if (caseFilter && !name.toLowerCase().includes(caseFilter)) return;
  const started = performance.now(),
    errors = [];
  const context = await browser.newContext({
    viewport: { width: 960, height: 640 },
    deviceScaleFactor: 1,
    serviceWorkers: "allow",
    ...contextOptions,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.setDefaultNavigationTimeout(15000);
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  let timer;
  try {
    await Promise.all(modFixtures.map(standaloneModBase64));
    const details = await Promise.race([
      execute({ page, context }),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(Error("Browser case exceeded 30 seconds")),
          30000,
        );
      }),
    ]);
    assert.deepEqual(errors, [], "page must not raise JavaScript errors");
    report.cases.push({
      name,
      ok: true,
      elapsedMs: performance.now() - started,
      details,
    });
    console.log(`PASS ${name}`);
  } catch (error) {
    const screenshot = resolve(
      dirname(reportPath),
      `${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.png`,
    );
    await page.screenshot({ path: screenshot }).catch(() => {});
    report.cases.push({
      name,
      ok: false,
      elapsedMs: performance.now() - started,
      error: error.stack ?? String(error),
      pageErrors: errors,
      screenshot,
    });
    console.error(`FAIL ${name}: ${error.message}`);
  } finally {
    clearTimeout(timer);
    await context.close();
  }
}

try {
  browser = await playwright.chromium.launch(launchOptions);
  report.browserVersion = browser.version();
  const desktopAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/141.0.0.0 Safari/537.36';
  const mobileAgent = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/141.0.0.0 Mobile Safari/537.36';
  for (const scenario of [
    { name: 'narrow desktop app', path: '/?native=browser-test', speed: 1, mobile: false, viewport: { width: 390, height: 844 }, userAgent: desktopAgent },
    { name: 'desktop screensaver', path: '/?native=windows&screensaver=1', speed: 1, mobile: false, userAgent: desktopAgent },
    { name: 'Android browser app', path: '/?native=browser-test', speed: 0.5, mobile: true, isMobile: true, hasTouch: true, userAgent: mobileAgent },
    { name: 'touch tablet with desktop agent', path: '/?native=browser-test', speed: 0.5, mobile: true, hasTouch: true, userAgent: desktopAgent },
    { name: 'native Android app with desktop agent', path: '/?native=android', speed: 0.5, mobile: true, userAgent: desktopAgent },
    { name: 'native Android screensaver', path: '/?native=android&screensaver=1', speed: 0.5, mobile: true, userAgent: desktopAgent },
    { name: 'Android wallpaper settings', path: '/?native=android&wallpaperSettings=1', speed: 0.5, mobile: true, settings: true, userAgent: desktopAgent },
    { name: 'Android passive wallpaper', path: '/?native=android&wallpaper=1&screensaver=1', speed: 0.5, mobile: true, wallpaper: true, userAgent: desktopAgent },
  ]) {
    await runCase(`mobile-default ${scenario.name} chooses the platform pace without stored speed`, async ({ page }) => {
      await page.addInitScript(() => {
        const saved = { initialCells: 1, maxCells: 10, baseRadius: 9, autoRestart: false,
          minimumWalkableDesktop: 100, minimumWalkableMobile: 100, accelerationEnabled: false, memoryStrength: 0 };
        localStorage.setItem('hayya.settings.v1', JSON.stringify(saved));
        const nativePreferences = new URLSearchParams(location.search).get('native') === 'android'
          ? { revision: 1, payload: { settings: { ...saved, baseSpeed: 41 } } }
          : null;
        globalThis.__defaultSpeedReady = false;
        globalThis.HayyaNative = {
          ready() { __defaultSpeedReady = true; },
          getWallpaperPreferences() { return nativePreferences; },
          isWallpaperAvailable() { return false; },
        };
      });
      await page.goto(base + scenario.path);
      await page.waitForFunction(() => globalThis.hayya && (hayya.performance.renderedFrames > 0 || (hayya.state.wallpaper && __defaultSpeedReady)));
      const initial = await page.evaluate(() => ({ speed: hayya.state.speed, sceneRate: hayya.state.sceneRate,
        mobile: hayya.simulation.mobileEnvironment, saver: hayya.state.saver, wallpaper: hayya.state.wallpaper,
        baseRadius: hayya.settings.baseRadius, maxCells: hayya.settings.maxCells, baseSpeed: hayya.settings.baseSpeed,
        localSpeed: localStorage.getItem('hayya.wallpaper.speed.v1'), installHidden: document.getElementById('set-wallpaper').hidden }));
      assert.equal(initial.speed, scenario.speed); assert.equal(initial.sceneRate, scenario.speed === 1 ? 5 : 3);
      assert.equal(initial.mobile, scenario.mobile); assert.equal(initial.localSpeed, null, 'missing-speed default must not depend on a stored choice');
      assert.equal(initial.baseRadius, scenario.mobile ? 3 : 5);
      assert.equal(initial.maxCells, 100);
      assert.equal(initial.baseSpeed, scenario.path.includes('native=android') ? 41 : 46);
      if (initial.saver || scenario.settings) assert.equal(initial.installHidden, true);
      if (scenario.settings) {
        assert.equal(await page.locator('#wallpaper-speed').inputValue(), '0.5');
        await page.locator('#wallpaper-speed').selectOption('0.25');
        assert.equal(await page.evaluate(() => hayya.state.speed), 0.25);
        await settingsAction(page, 'defaults'); await saved(page);
        assert.equal(await page.locator('#wallpaper-speed').inputValue(), '0.5');
        assert.equal(await page.evaluate(() => hayya.state.speed), 0.5);
        assert.equal(await page.evaluate(() => hayya.settings.baseRadius), 3);
        return { initial, settingsDefault: true, restoreDefaultsSpeed: 0.5 };
      }
      if (scenario.wallpaper) await page.evaluate(() => hayyaLifecycle('resume'));
      await page.waitForFunction(() => hayya.performance.physicsSteps >= 60);
      const before = await page.evaluate(() => ({ at: performance.now(), time: hayya.simulation.time }));
      await delay(1100);
      const after = await page.evaluate(() => ({ at: performance.now(), time: hayya.simulation.time }));
      const observedSceneRate = (after.time - before.time) / ((after.at - before.at) / 1000);
      assert.ok(observedSceneRate > initial.sceneRate * 0.8 && observedSceneRate < initial.sceneRate * 1.2,
        `actual default clock should follow ${initial.sceneRate} scene seconds per wall second, observed ${observedSceneRate}`);
      if (scenario.name === 'native Android app with desktop agent') {
        await page.locator('#slower').click();
        assert.equal(await page.evaluate(() => hayya.state.speed), 0.25);
        await page.locator('#settings-open').click(); await settingsAction(page, 'defaults'); await saved(page);
        assert.equal(await page.evaluate(() => hayya.state.speed), 0.5, 'mobile app defaults restore the platform pace');
      }
      return { initial, observedSceneRate, restoreDefaultsSpeed: scenario.name === 'native Android app with desktop agent' ? 0.5 : undefined };
    }, { viewport: scenario.viewport ?? { width: 1024, height: 768 },
      isMobile: scenario.isMobile ?? false, hasTouch: scenario.hasTouch ?? false, userAgent: scenario.userAgent });
  }

  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 740 }, { width: 844, height: 390 }]) {
    await runCase(`settingsux compact mobile preview stays bounded and isolated at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await ready(page); await page.locator('#settings-open').click();
      await page.waitForFunction(() => hayya.settingsPreview?.renderedFrames > 1);
      await idle(page);
      const before = await physicsSnapshot(page), previewBefore = await page.evaluate(() => hayya.settingsPreview);
      const bounds = await page.evaluate(() => {
        const rect = selector => {
          const value = document.querySelector(selector).getBoundingClientRect();
          return { left: value.left, top: value.top, right: value.right, bottom: value.bottom, width: value.width, height: value.height };
        };
        return { viewport: [innerWidth, innerHeight], dialog: rect('#settings-dialog'), preview: rect('#settings-preview'),
          header: rect('.settings-topbar'), search: rect('#settings-search-toggle'), menu: rect('#settings-more'), close: rect('#settings-dialog button[aria-label="Close settings"]'),
          category: rect('#settings-category-picker'), rootWidth: document.documentElement.scrollWidth,
          viewportFit: document.querySelector('meta[name="viewport"]').content,
          previewCanvas: [document.getElementById('settings-preview-canvas').width, document.getElementById('settings-preview-canvas').height] };
      });
      assert.ok(Math.abs(bounds.dialog.left) <= 1 && Math.abs(bounds.dialog.top) <= 1);
      assert.ok(Math.abs(bounds.dialog.width - viewport.width) <= 1 && Math.abs(bounds.dialog.height - viewport.height) <= 1, 'mobile Settings must occupy the viewport');
      assert.ok(bounds.rootWidth <= viewport.width);
      for (const [name, rect] of Object.entries({ header: bounds.header, search: bounds.search, menu: bounds.menu, close: bounds.close, category: bounds.category })) {
        assert.ok(rect.left >= -1 && rect.top >= -1 && rect.right <= viewport.width + 1 && rect.bottom <= viewport.height + 1, `${name} must remain inside the viewport`);
        assert.ok(rect.width > 0 && rect.height > 0);
      }
      const portrait = viewport.height >= viewport.width;
      assert.ok((portrait ? bounds.preview.height : bounds.preview.width) <= (portrait ? viewport.height : viewport.width) * 0.2 + 1, 'compact preview must use at most one fifth of the primary mobile dimension');
      assert.ok(bounds.preview.width > 0 && bounds.preview.height > 0);
      assert.ok(bounds.previewCanvas[0] * bounds.previewCanvas[1] <= 301200, 'preview backing storage remains bounded');
      assert.match(bounds.viewportFit, /viewport-fit=cover/);
      assert.ok(bounds.search.right <= bounds.menu.left + 1 && bounds.menu.right <= bounds.close.left + 1, 'mobile header icons must not overlap');
      await delay(550);
      const previewAfter = await page.evaluate(() => hayya.settingsPreview);
      assert.ok(previewAfter.renderedFrames > previewBefore.renderedFrames, 'miniature preview must remain live while main world is paused');
      assert.ok(previewAfter.renderedFrames - previewBefore.renderedFrames <= 11, 'steady preview must remain capped near15FPS');
      assert.ok(previewAfter.count <= 24 && previewAfter.count > 0);
      assert.deepEqual(await physicsSnapshot(page), before, 'preview must not advance or consume the main world');
      assert.equal(await page.locator('#settings-search').isVisible(), false);
      await page.locator('#settings-search-toggle').click();
      assert.equal(await page.evaluate(() => document.activeElement.id), 'settings-search');
      assert.equal(await page.locator('#settings-search-toggle').getAttribute('aria-expanded'), 'true');
      await settingsSearch(page, 'Turning per level');
      await page.locator('#setting-orientationDecay').waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#settings-dialog').evaluate(dialog => dialog.open && !dialog.classList.contains('search-open')), true, 'Escape closes mobile search before Settings');
      assert.equal(await page.locator('#settings-search').isVisible(), false);
      await settingsSearch(page, 'Glow'); await page.locator('#settings-search-toggle').click();
      assert.equal(await page.locator('#settings-search').inputValue(), '', 'collapsing mobile search clears its query');
      assert.equal(await page.locator('#settings-search').isVisible(), false);
      await settingsCategory(page, 'Overview', { advanced: false });
      const appearance = await overviewStyling(page); assertWatermarkCards(appearance);
      assert.ok(appearance.quickRows.every(height => height <= 90), 'closed mobile Quick controls must stay compact');
      assert.ok(appearance.cards.every(card => card.height <= 112), 'mobile navigation cards must remain dense');
      const help = page.locator('[data-setting-key="maxCells"] .field-info');
      assert.equal(Number(await help.evaluate(node => getComputedStyle(node).opacity)), 1, 'touch users always see the help affordance');
      await help.click(); assert.equal(await page.locator('#help-maxCells').isVisible(), true); await help.click();
      await page.locator('#settings-preview-expand').click();
      assert.equal(await page.locator('#settings-dialog').evaluate(dialog => dialog.classList.contains('preview-expanded')), true);
      const expanded = await page.locator('#settings-preview').boundingBox();
      assert.ok(expanded.width * expanded.height > bounds.preview.width * bounds.preview.height * 1.5);
      await page.locator('#settings-preview-expand').click();
      assert.equal(await page.locator('#settings-dialog').evaluate(dialog => dialog.classList.contains('preview-expanded')), false);
      await page.locator('#settings-preview-expand').click(); await page.keyboard.press('Escape');
      assert.equal(await page.locator('#settings-dialog').evaluate(dialog => dialog.open && !dialog.classList.contains('preview-expanded')), true, 'Escape collapses the preview before closing Settings');
      await idle(page); assert.deepEqual(await physicsSnapshot(page), before);
      await page.evaluate(() => hayyaLifecycle('pause')); await delay(150);
      const nativeFrozen = await page.evaluate(() => hayya.settingsPreview); await delay(350);
      const nativeFrozenAfter = await page.evaluate(() => hayya.settingsPreview);
      assert.equal(nativeFrozenAfter.renderedFrames, nativeFrozen.renderedFrames);
      assert.equal(nativeFrozenAfter.physicsSteps, nativeFrozen.physicsSteps, 'native pause must stop the preview too');
      await page.evaluate(() => hayyaLifecycle('resume'));
      await page.screenshot({ path: resolve(dirname(reportPath), `settingsux-mobile-${viewport.width}x${viewport.height}.png`) });
      await closeSettings(page);
      await page.waitForFunction(() => !hayya.settingsPreview.active);
      await page.keyboard.press('k'); await idle(page);
      await page.locator('#settings-open').click(); await delay(200);
      const frozen = await page.evaluate(() => hayya.settingsPreview);
      await delay(350);
      const frozenAfter = await page.evaluate(() => hayya.settingsPreview);
      assert.equal(frozenAfter.time, frozen.time); assert.equal(frozenAfter.physicsSteps, frozen.physicsSteps);
      assert.equal(frozenAfter.renderedFrames, frozen.renderedFrames, 'manual pause must suspend preview drawing after invalidation');
      return { bounds, appearance, mobileSearchFocusAndEscape: true, touchHelpVisible: true, previewBefore, previewAfter, expanded, mainWorldUnchanged: true, manualPauseSuspendsPreview: true, nativePauseSuspendsPreview: true };
    }, { viewport, isMobile: true, hasTouch: true });
  }

  await runCase('settingsux essentials advanced search and action menu retain all controls and saved values', async ({ page }) => {
    const desktopViewport = page.viewportSize();
    await ready(page); await page.locator('#settings-open').click();
    assert.equal(await page.locator('#settings-advanced').isChecked(), false);
    assert.equal(await page.locator('#settings-search-toggle').isVisible(), false);
    assert.equal(await page.locator('#settings-search').isVisible(), true);
    const appearance = await overviewStyling(page); assertWatermarkCards(appearance);
    const help = page.locator('[data-setting-key="maxCells"] .field-info'), helpRow = page.locator('[data-setting-key="maxCells"]');
    await page.mouse.move(0, 0);
    await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('[data-setting-key="maxCells"] .field-info')).opacity) === 0);
    await helpRow.hover();
    await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('[data-setting-key="maxCells"] .field-info')).opacity) > 0.99);
    await page.mouse.move(0, 0);
    await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('[data-setting-key="maxCells"] .field-info')).opacity) === 0);
    await page.locator('#setting-maxCells').focus(); await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => document.activeElement.classList.contains('field-info')), true);
    await page.waitForFunction(() => Number(getComputedStyle(document.activeElement).opacity) > 0.99);
    await page.keyboard.press('Enter'); assert.equal(await page.locator('#help-maxCells').isVisible(), true);
    await settingsCategory(page, 'Motion', { advanced: false });
    assert.equal(await page.locator('#setting-baseSpeed').isVisible(), true);
    assert.equal(await page.locator('#setting-orientationDecay').isVisible(), false, 'advanced controls must stay out of essentials');
    await settingsSearch(page, 'Turning per level');
    await page.locator('#setting-orientationDecay').waitFor();
    assert.equal(await page.locator('#settings-advanced').isChecked(), false, 'explicit search discovers an advanced control without changing the saved toggle');
    await settingNumber(page, 'orientationDecay').fill('0.84'); await saved(page);
    await settingsSearch(page, '');
    await settingsCategory(page, 'Life', { advanced: false });
    const probability = settingNumber(page, 'birthChance').raw;
    assert.equal(await probability.getAttribute('data-value-scale'), '100');
    assert.equal(await probability.inputValue(), '50', 'probabilities are displayed as human percentages');
    await probability.fill('35'); await saved(page);
    assert.equal(await page.evaluate(() => hayya.settings.birthChance), 0.35);
    await probability.fill('50'); await saved(page);
    assert.equal(await page.evaluate(() => hayya.settings.birthChance), 0.5);
    await settingsCategory(page, 'Motion', { advanced: false });
    await page.locator('#settings-advanced').check();
    assert.equal(await settingNumber(page, 'orientationDecay').inputValue(), '0.84');
    await settingsCategory(page, 'Population');
    await page.locator('#setting-factionMode').check();
    await saved(page);
    const inventory = await page.evaluate(async () => {
      const { SETTINGS_CATEGORIES } = await import('/settings-layout.js');
      return SETTINGS_CATEGORIES.filter(category => category.id !== 'overview' && category.id !== 'designs')
        .map(category => ({ title: category.title, keys: [...category.essential, ...category.sections.flatMap(section => section.keys)] }));
    });
    for (const category of inventory) {
      await settingsCategory(page, category.title);
      for (const key of category.keys) assert.equal(await page.locator(`[data-setting-key="${key}"]`).count(), 1, `${key} must remain reachable exactly once in its category`);
    }
    await settingsCategory(page, 'Style');
    const variation = settingNumber(page, 'radiusVariation').raw;
    assert.equal(await variation.inputValue(), '50');
    await variation.fill('0');
    await saved(page);
    assert.equal(await page.evaluate(() => hayya.settings.radiusVariation), 0);
    assert.equal(await page.evaluate(() => hayya.simulation.cells.every(cell =>
      cell.radius === hayya.settings.baseRadius * hayya.settings.radiusGrowth ** (cell.level - 1))), true);
    await page.locator('#settings-more').click();
    assert.equal(await page.locator('#settings-more').getAttribute('aria-expanded'), 'true');
    for (const id of ['export-settings', 'import-settings', 'defaults']) assert.equal(await page.locator(`#${id}`).isVisible(), true);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'export-settings');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'import-settings');
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'export-settings');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#settings-dialog').evaluate(dialog => dialog.open), true, 'Escape closes the action menu before the dialog');
    assert.equal(await page.locator('#settings-more').getAttribute('aria-expanded'), 'false');
    await settingsSearch(page, 'Glow');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => document.getElementById('settings-dialog').classList.contains('search-open'));
    assert.equal(await page.locator('#settings-search').isVisible(), true, 'active desktop search must remain available after switching to mobile');
    assert.equal(await page.locator('#settings-search').inputValue(), 'Glow');
    await settingsCategory(page, 'Motion');
    assert.equal(await page.locator('#settings-search').inputValue(), '');
    assert.equal(await page.locator('#settings-search').isVisible(), false, 'choosing a mobile category restores the compact header');
    await page.setViewportSize(desktopViewport);
    assert.equal(await page.locator('#settings-search').isVisible(), true);
    await closeSettings(page); await ready(page); await page.locator('#settings-open').click();
    assert.equal(await page.locator('#settings-advanced').isChecked(), true, 'advanced mode is a persisted UI preference');
    await settingsCategory(page, 'Motion');
    assert.equal(await settingNumber(page, 'orientationDecay').inputValue(), '0.84');
    assert.equal(await page.evaluate(() => hayya.settings.radiusVariation), 0);
    return { appearance, desktopHelpHoverAndKeyboard: true, activeSearchSurvivesMobileResize: true, essentialsDefault: true, searchFindsAdvanced: true, probabilityPercentRoundTrip: true, inventoryControls: inventory.reduce((sum, category) => sum + category.keys.length, 0), advancedAndValuePersisted: true, actionsAccessible: true };
  });

  await runCase("wallpaper passive startup waits for native visibility and preserves scene time at 30 and 15 FPS", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('hayya.settings.v1', JSON.stringify({ initialCells: 1, maxCells: 20,
        autoRestart: false, minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
        accelerationEnabled: false, memoryStrength: 0, qualityMode: 'high' }));
      globalThis.__wallpaperBridge = { ready: 0, changed: 0 };
      globalThis.HayyaNative = {
        ready() { __wallpaperBridge.ready++; },
        contentChanged() { __wallpaperBridge.changed++; },
        isWallpaperAvailable() { return true; },
        getWallpaperPreferences() { return null; },
      };
    });
    await page.goto(base + '/?native=android&screensaver=1&wallpaper=1', { waitUntil: 'load' });
    await page.waitForFunction(() => globalThis.hayyaWallpaperStatus && __wallpaperBridge.ready === 1);
    const startup = await page.evaluate(() => ({ status: hayyaWallpaperStatus(), state: hayya.state,
      chromeHidden: Array.from(document.querySelectorAll('.chrome')).every(element => getComputedStyle(element).display === 'none'),
      pickerHidden: document.getElementById('set-wallpaper').hidden, modBusy: hayya.mod.busy }));
    assert.equal(startup.state.wallpaper, true); assert.equal(startup.state.saver, true);
    assert.equal(startup.status.nativePaused, true); assert.equal(startup.status.time, 0);
    assert.equal(startup.status.physicsSteps, 0); assert.equal(startup.modBusy, false);
    assert.equal(startup.chromeHidden, true); assert.equal(startup.pickerHidden, true);
    await idle(page);
    const sample = async (fps, maxDpr) => {
      await page.evaluate(({ fps, maxDpr }) => {
        hayyaWallpaperProfile({ fps, maxDpr }); hayyaLifecycle('resume');
      }, { fps, maxDpr });
      await page.waitForFunction(() => hayya.performance.renderedFrames > 0);
      const before = await page.evaluate(() => ({ at: performance.now(), ...hayyaWallpaperStatus() }));
      await delay(900);
      const after = await page.evaluate(() => ({ at: performance.now(), ...hayyaWallpaperStatus(), requestedRate: hayya.performance.requestedSceneRate }));
      const wall = (after.at - before.at) / 1000;
      const observedFps = (after.renderedFrames - before.renderedFrames) / wall;
      const sceneRate = (after.time - before.time) / wall;
      assert.equal(after.fps, fps); assert.equal(after.maxDpr, maxDpr); assert.ok(after.dpr <= maxDpr);
      assert.equal(after.requestedRate, 3, 'wallpaper frame limits must preserve the mobile default speed');
      assert.ok(observedFps <= fps + 3 && observedFps >= fps * 0.65, `expected bounded ${fps} FPS, saw ${observedFps}`);
      assert.ok(sceneRate > 2.4 && sceneRate < 3.6, `scene clock slowed with frame limit: ${sceneRate}`);
      return { fps, maxDpr, observedFps, sceneRate };
    };
    const normal = await sample(30, 1), economical = await sample(15, 0.75);
    await page.evaluate(() => hayyaLifecycle('pause'));
    const nativeIdle = await idle(page);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      hayyaLifecycle('resume'); document.dispatchEvent(new Event('visibilitychange'));
    });
    const documentIdle = await idle(page);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      document.dispatchEvent(new Event('visibilitychange'));
      // Exercise the shared pause handler even though wallpaper chrome itself
      // remains inaccessible to launcher touches.
      document.getElementById('pause').click();
    });
    await idle(page);
    await page.evaluate(() => { hayyaLifecycle('pause'); hayyaLifecycle('resume'); });
    assert.equal(await page.evaluate(() => hayya.state.paused), true, 'native visibility must retain the existing manual pause choice');
    const manualIdle = await idle(page);
    assert.equal(await page.evaluate(() => __wallpaperBridge.changed), 0, 'passive wallpaper must never publish preference writes');
    return { startup, normal, economical, nativeIdle, documentIdle, manualIdle, readyAfterModRestore: true };
  }, { deviceScaleFactor: 3 });

  await runCase("wallpaper picker availability and committed settings and mod changes use the native bridge", async ({ page }) => {
    await page.addInitScript(() => {
      globalThis.__wallpaperCalls = [];
      globalThis.__wallpaperCommits = [];
      globalThis.HayyaNative = {
        ready() { __wallpaperCalls.push({ type: 'ready', modBusy: globalThis.hayya?.mod.busy }); },
        isWallpaperAvailable() { return localStorage.getItem('__wallpaperUnsupported') !== '1'; },
        getWallpaperPreferences() { return localStorage.getItem('__wallpaperNativePreferences'); },
        applyWallpaperPreferences(json) {
          const payload = JSON.parse(json), previous = JSON.parse(localStorage.getItem('__wallpaperNativePreferences') || 'null');
          const envelope = { revision: (previous?.revision || 0) + 1, payload: { ...previous?.payload, ...payload } };
          localStorage.setItem('__wallpaperNativePreferences', JSON.stringify(envelope));
          __wallpaperCalls.push({ type: 'preferences', payload });
          return JSON.stringify(envelope);
        },
        contentChanged() {
          __wallpaperCalls.push({ type: 'changed', settings: localStorage.getItem('hayya.settings.v1') });
          __wallpaperCommits.push(import('/mods.js').then(module => module.restoreModSession()).then(saved => saved?.fileName ?? null));
        },
        setWallpaper() { __wallpaperCalls.push({ type: 'picker' }); },
        openWallpaperSettings() { __wallpaperCalls.push({ type: 'configure' }); },
      };
    });
    await ready(page, '/?native=android&debug=1'); await hymodReady(page);
    await page.waitForFunction(() => __wallpaperCalls.some(call => call.type === 'ready'));
    assert.equal(await page.evaluate(() => document.getElementById('set-wallpaper').hidden), false);
    assert.equal(await page.evaluate(() => document.getElementById('wallpaper-settings-open').hidden), false);
    await page.keyboard.press('s');
    const headerLayouts = [];
    for (const mode of ['dark', 'light']) for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.locator('#setting-colorMode').selectOption(mode); await saved(page);
      assert.equal(await page.locator('#settings-actions').evaluate(menu => menu.hidden), true);
      const install = page.getByRole('button', { name: 'Install wallpaper', exact: true });
      assert.equal(await install.isVisible(), true, 'installation must be available without opening the action menu');
      const layout = await page.evaluate(() => {
        const install = document.getElementById('set-wallpaper');
        const style = getComputedStyle(install);
        const rect = id => { const r = document.getElementById(id).getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }; };
        const close = document.querySelector('#settings-dialog button[aria-label="Close settings"]').getBoundingClientRect();
        return { width: innerWidth, mode: document.documentElement.dataset.colorMode, scrollWidth: document.documentElement.scrollWidth,
          className: install.className, parentHeader: install.parentElement.classList.contains('settings-header-actions'),
          inMenu: !!install.closest('#settings-actions'), previous: install.previousElementSibling?.id, next: install.nextElementSibling?.id,
          background: style.backgroundImage, captionVisible: getComputedStyle(install.querySelector('span')).display !== 'none',
          search: rect('settings-search-toggle'), install: rect('set-wallpaper'), more: rect('settings-more'), close: { left: close.left, right: close.right } };
      });
      assert.equal(layout.parentHeader, true); assert.equal(layout.inMenu, false);
      assert.ok(layout.className.split(/\s+/).includes('settings-install-wallpaper'));
      assert.match(layout.background, /gradient\(/, 'installation action must remain visually highlighted in each theme');
      assert.equal(layout.captionVisible, width > 380);
      assert.equal(layout.mode, mode);
      assert.equal(layout.previous, 'settings-search-toggle'); assert.equal(layout.next, 'settings-more');
      assert.ok(layout.scrollWidth <= width);
      for (const rect of [layout.search, layout.install, layout.more, layout.close]) assert.ok(rect.left >= 0 && rect.right <= width);
      assert.ok(layout.search.right <= layout.install.left + 1 && layout.install.right <= layout.more.left + 1 && layout.more.right <= layout.close.left + 1);
      await install.click();
      const direct = await page.evaluate(() => __wallpaperCalls.slice(-2).map(call => call.type));
      assert.deepEqual(direct, ['preferences', 'picker'], 'the direct header action must flush preferences before opening Android selection');
      headerLayouts.push(layout);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const picker = await page.evaluate(() => __wallpaperCalls.map(call => call.type));
    assert.ok(picker.lastIndexOf('preferences') >= 0 && picker.lastIndexOf('preferences') < picker.lastIndexOf('picker'));
    await settingsAction(page, 'wallpaper-settings-open');
    assert.equal(await page.evaluate(() => __wallpaperCalls.at(-1)?.type), 'configure');
    const archive = await hymodFixture(page, { id: 'wallpaper-committed-mod' });
    await settingsCategory(page, 'Graphical mods');
    await page.locator('#mod-file').setInputFiles({ name: 'wallpaper-committed.hymod', mimeType: 'application/zip', buffer: Buffer.from(archive) });
    await hymodReady(page, 'wallpaper-committed-mod');
    const committed = await page.evaluate(async () => Promise.all(__wallpaperCommits));
    assert.equal(committed.at(-1), 'wallpaper-committed.hymod', 'last native notification must follow the IndexedDB archive commit');
    await page.locator('#mod-unload').click(); await hymodReady(page);
    const unloaded = await page.evaluate(async () => Promise.all(__wallpaperCommits));
    assert.equal(unloaded.at(-1), null, 'unload notification must follow clearing the persisted mod');
    await page.evaluate(() => localStorage.setItem('__wallpaperUnsupported', '1'));
    await ready(page, '/?native=android&debug=1');
    assert.equal(await page.evaluate(() => document.getElementById('set-wallpaper').hidden), true);
    await page.locator('#settings-open').click(); assert.equal(await page.locator('#set-wallpaper').isVisible(), false);
    await page.evaluate(() => localStorage.removeItem('__wallpaperUnsupported'));
    await ready(page, '/?debug=1&native=browser-test');
    assert.equal(await page.evaluate(() => document.getElementById('set-wallpaper').hidden), true, 'browser must not expose an Android picker');
    await page.locator('#settings-open').click(); assert.equal(await page.locator('#set-wallpaper').isVisible(), false);
    return { headerLayouts, directHeaderPicker: true, supportedPicker: true, settingsFlushedBeforePicker: true, committedArchiveObserved: committed.at(-1),
      unloadedArchiveObserved: unloaded.at(-1), unsupportedAndBrowserPickerHidden: true };
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  await runCase("wallpaper settings context persists independent speed and confirms costly increases while live edits preserve the page", async ({ page, context }) => {
    await context.addInitScript(() => {
      if (!localStorage.getItem('hayya.settings.v1')) localStorage.setItem('hayya.settings.v1', JSON.stringify({
        initialCells: 1, maxCells: 20, autoRestart: false, minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
        accelerationEnabled: false, memoryStrength: 0, colorMode: 'dark' }));
      globalThis.__wallpaperEvents = [];
      globalThis.__wallpaperDocument = Math.random().toString(36);
      globalThis.HayyaNative = {
        ready() { __wallpaperEvents.push('ready'); },
        isWallpaperAvailable() { return true; },
        getWallpaperPreferences() { return localStorage.getItem('__nativeWallpaperPreferences'); },
        applyWallpaperPreferences(json) {
          const proposed = JSON.parse(json), old = JSON.parse(localStorage.getItem('__nativeWallpaperPreferences') || 'null');
          const payload = { ...old?.payload, ...proposed };
          if (JSON.stringify(payload) === JSON.stringify(old?.payload)) return JSON.stringify(old);
          const envelope = { revision: (old?.revision || 0) + 1, payload };
          localStorage.setItem('__nativeWallpaperPreferences', JSON.stringify(envelope));
          __wallpaperEvents.push({ type: 'preferences', envelope });
          return JSON.stringify(envelope);
        },
        contentChanged() { __wallpaperEvents.push('mod-committed'); },
        setWallpaper() { __wallpaperEvents.push('picker'); },
      };
    });
    const editorPath = '/?native=android&debug=1&wallpaperSettings=1';
    await ready(page, editorPath); await page.waitForFunction(() => __wallpaperEvents.includes('ready'));
    assert.equal(await page.locator('#settings-dialog').evaluate(node => node.open), true);
    assert.equal(await page.evaluate(() => document.getElementById('set-wallpaper').hidden), true, 'wallpaper configuration must not offer an installation action');
    assert.equal(await page.locator('#wallpaper-speed').inputValue(), '0.5');
    assert.equal(await page.evaluate(() => hayya.state.speed), 0.5, 'wallpaper settings previews use the mobile default clock');
    const nativeSpeed = () => page.evaluate(() => JSON.parse(localStorage.getItem('__nativeWallpaperPreferences'))?.payload.speed);
    await page.locator('#wallpaper-speed').selectOption('0.25');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('__nativeWallpaperPreferences'))?.payload.speed === 0.25);
    await ready(page, editorPath);
    assert.equal(await page.locator('#wallpaper-speed').inputValue(), '0.25');
    assert.equal(await page.evaluate(() => hayya.state.speed), 0.25, 'an explicitly saved slower speed must survive the new default');
    await page.locator('#wallpaper-speed').selectOption('0.5');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('__nativeWallpaperPreferences'))?.payload.speed === 0.5);
    assert.equal(await page.locator('#wallpaper-battery-dialog').evaluate(node => node.open), false);
    await page.locator('#wallpaper-speed').selectOption('0.75');
    await page.waitForFunction(() => document.getElementById('wallpaper-battery-dialog').open);
    assert.equal(await nativeSpeed(), 0.5, 'pending high speed must not be persisted before approval');
    await page.locator('#wallpaper-speed-cancel').click();
    assert.equal(await page.locator('#wallpaper-speed').inputValue(), '0.5');
    assert.equal(await nativeSpeed(), 0.5);
    await page.locator('#wallpaper-speed').selectOption('0.75');
    await page.locator('#wallpaper-speed-confirm').click();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('__nativeWallpaperPreferences'))?.payload.speed === 0.75);
    await page.locator('#wallpaper-speed').selectOption('0.5');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('__nativeWallpaperPreferences'))?.payload.speed === 0.5);
    assert.equal(await page.locator('#wallpaper-battery-dialog').evaluate(node => node.open), false, 'lowering speed must not demand confirmation');
    await ready(page, editorPath);
    assert.equal(await page.locator('#wallpaper-speed').inputValue(), '0.5');
    assert.equal(await page.evaluate(() => hayya.state.speed), 0.5);

    await page.evaluate(() => {
      localStorage.setItem('hayya.wallpaper.speed.v1', JSON.stringify(0.1));
      const stale = JSON.parse(localStorage.getItem('hayya.settings.v1'));
      stale.colorMode = 'light';
      localStorage.setItem('hayya.settings.v1', JSON.stringify(stale));
    });
    const passive = await context.newPage(), passiveErrors = [];
    passive.on('pageerror', error => passiveErrors.push(String(error)));
    await passive.goto(base + '/?native=android&screensaver=1&wallpaper=1');
    await passive.waitForFunction(() => __wallpaperEvents.includes('ready'));
    await passive.evaluate(() => {
      hayyaLifecycle('resume');
      globalThis.__wallpaperWorld = hayya.simulation;
    });
    await passive.waitForFunction(() => hayya.simulation.time > 0);
    await passive.evaluate(() => hayyaLifecycle('pause')); await idle(passive);
    const baseline = await passive.evaluate(() => ({ document: __wallpaperDocument, time: hayya.simulation.time,
      ids: hayya.simulation.cells.map(cell => cell.id), speed: hayya.state.speed, mode: hayya.settings.colorMode }));
    assert.equal(baseline.speed, 0.5, 'wallpaper startup must read its persisted native speed');
    assert.equal(baseline.mode, 'dark', 'canonical native settings must override stale WebView storage');
    await page.bringToFront();
    await page.locator('#wallpaper-color-mode').selectOption('light');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('__nativeWallpaperPreferences'))?.payload.settings.colorMode === 'light');
    let envelope = await page.evaluate(() => JSON.parse(localStorage.getItem('__nativeWallpaperPreferences')));
    await passive.evaluate(envelope => hayyaApplyWallpaperPreferences(envelope), envelope);
    const theme = await passive.evaluate(() => ({ document: __wallpaperDocument, sameWorld: hayya.simulation === __wallpaperWorld,
      time: hayya.simulation.time, ids: hayya.simulation.cells.map(cell => cell.id), nativePaused: hayya.state.nativePaused,
      mode: hayya.settings.colorMode }));
    assert.equal(theme.document, baseline.document); assert.equal(theme.sameWorld, true);
    assert.equal(theme.time, baseline.time); assert.deepEqual(theme.ids, baseline.ids);
    assert.equal(theme.nativePaused, true); assert.equal(theme.mode, 'light');
    await page.locator('#wallpaper-speed').selectOption('0.1');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('__nativeWallpaperPreferences'))?.payload.speed === 0.1);
    envelope = await page.evaluate(() => JSON.parse(localStorage.getItem('__nativeWallpaperPreferences')));
    await passive.evaluate(envelope => hayyaApplyWallpaperPreferences(envelope), envelope);
    assert.equal(await passive.evaluate(() => hayya.state.speed), 0.1);
    assert.equal(await passive.evaluate(() => __wallpaperDocument), baseline.document);
    assert.equal(await passive.evaluate(() => hayya.simulation.time), baseline.time);
    await page.locator('#wallpaper-faction-mode').check();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('__nativeWallpaperPreferences'))?.payload.settings.factionMode === true);
    envelope = await page.evaluate(() => JSON.parse(localStorage.getItem('__nativeWallpaperPreferences')));
    await passive.evaluate(envelope => hayyaApplyWallpaperPreferences(envelope), envelope);
    assert.equal(await passive.evaluate(() => hayya.settings.factionMode), true);
    assert.equal(await passive.evaluate(() => __wallpaperDocument), baseline.document, 'faction round reset must not reload the document');
    assert.equal(await passive.evaluate(() => hayya.state.nativePaused), true);
    assert.deepEqual(passiveErrors, []);
    await passive.close();
    await ready(page, '/?native=android&debug=1');
    assert.equal(await page.evaluate(() => hayya.state.speed), 0.5, 'ordinary Android app playback uses the mobile default independently of wallpaper speed');
    await ready(page, '/?native=browser-test&debug=1');
    assert.equal(await page.evaluate(() => hayya.state.speed), 1, 'ordinary desktop playback keeps its existing default');
    return { defaultWallpaperSpeed: 0.5, normalMobileSpeed: 0.5, normalDesktopSpeed: 1, explicitQuarterSpeedPreserved: true, confirmationAcceptCancel: true,
      persistedSpeedRestored: true, liveThemeAndSpeedPreserveWorld: true,
      factionChangeStartsRoundWithoutPageReload: true, nativePausePreserved: true };
  });

  await runCase("app modules initialize", async ({ page }) => {
    await ready(page);
    await page.waitForFunction(() => hayya.performance.physicsSteps >= 2);
    const result = await page.evaluate(() => ({
      state: hayya.state,
      canvas: {
        width: document.getElementById("scene").width,
        height: document.getElementById("scene").height,
      },
      performance: hayya.performance,
    }));
    assert.equal(result.state.debug, true);
    assert.ok(result.canvas.width > 0 && result.canvas.height > 0);
    assert.ok(result.performance.renderer.drawCalls > 0);
    return { canvas: result.canvas, frames: result.performance.renderedFrames };
  });

  await runCase("surviving combat near a mobile shore disengages without freezing or overlapping", async ({ page }) => {
    await ready(page); await page.keyboard.press("k"); await idle(page);
    await page.evaluate(async () => {
      await hayyaImportSettings(JSON.stringify({ ...hayya.settings,
        factionMode: false, initialCells: 1, maxCells: 10, autoRestart: false,
        minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
        baseRadius: 7, radiusGrowth: 1.18, baseSpeed: 46, speedDecay: 0.87,
        boundaryDistance: 110, boundaryStrength: 3, wanderStrength: 0,
        memoryStrength: 0, accelerationEnabled: false, birthChance: 0,
        combatFailChance: 0, downgradeChance: 1,
      }));
      const sim = hayya.simulation;
      sim.reset(); sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
      const { generateEnvironment } = await import("/environment.js");
      const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;
      sim.environment = new Environment(sim.width, sim.height, [{ kind: "border", points: [
        { x: 0, y: 0.94 }, { x: 1, y: 0.94 }, { x: 1, y: 1 }, { x: 0, y: 1 },
      ] }], 50);
      sim.boundaries = [sim.rectangle, sim.environment]; sim.random = () => 0.5;
      const predator = sim.addCell({ level: 10, x: sim.width / 2, y: sim.height - 160, angle: Math.PI / 2 });
      const prey = sim.addCell({ level: 2, x: 100, y: sim.height / 2, angle: -Math.PI / 2 });
      prey.x = predator.x; prey.y = predator.y + predator.radius + prey.radius;
      const free = sim.addCell({ level: 1, x: sim.width / 2, y: sim.height / 4, angle: 0 });
      const state = globalThis.__combatShore = {
        time: sim.time, ids: [predator.id, prey.id, free.id],
        start: [predator, prey, free].map(cell => ({ x: cell.x, y: cell.y })),
        fights: sim.stats.fights, minGap: Infinity, unsafe: false, ticks: 0,
      };
      const step = sim.step;
      sim.step = function(seconds) {
        step.call(this, seconds); state.ticks++;
        for (const cell of this.cells) {
          if (!this.isPositionWalkable(cell) || cell.radius !== cell.naturalRadius) state.unsafe = true;
          for (const other of this.cells) if (other.id > cell.id)
            state.minGap = Math.min(state.minGap, Math.hypot(cell.x - other.x, cell.y - other.y) - cell.radius - other.radius);
        }
      };
    });
    await saved(page); await page.keyboard.press("k");
    await page.waitForFunction(() => hayya.simulation.time - __combatShore.time >= 3);
    await page.keyboard.press("k"); await idle(page);
    const result = await page.evaluate(() => {
      const sim = hayya.simulation, state = __combatShore;
      const cells = state.ids.map(id => sim.byId.get(id));
      return { viewport: { width: sim.width, height: sim.height }, elapsed: sim.time - state.time,
        ticks: state.ticks, minGap: state.minGap, unsafe: state.unsafe,
        fights: sim.stats.fights - state.fights, contacts: sim.contacts.size,
        cells: cells.map((cell, index) => ({ alive: cell?.alive, level: cell?.level, state: cell?.state,
          displacement: cell ? Math.hypot(cell.x - state.start[index].x, cell.y - state.start[index].y) : 0 })),
        gap: cells[0] && cells[1] ? Math.hypot(cells[0].x - cells[1].x, cells[0].y - cells[1].y) - cells[0].radius - cells[1].radius : null,
        renderedFrames: hayya.performance.renderedFrames };
    });
    assert.equal(result.unsafe, false); assert.ok(result.minGap >= -1e-7);
    assert.equal(result.fights, 1); assert.equal(result.contacts, 0);
    assert.deepEqual(result.cells.map(cell => cell.alive), [true, true, true]);
    assert.deepEqual(result.cells.map(cell => cell.level), [10, 1, 1]);
    assert.ok(result.cells[0].displacement > 5 && result.cells[1].displacement > 20);
    assert.ok(result.cells[2].displacement > 100, "the unrelated swimmer must keep moving");
    assert.ok(result.gap > 3 && result.renderedFrames > 1);
    return result;
  }, { viewport: { width: 540, height: 1200 }, isMobile: true, hasTouch: true });

  await runCase("pause and dialogs suspend drawing", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("k");
    const paused = await idle(page);
    await page.keyboard.press("k");
    await page.waitForFunction(
      (steps) => hayya.performance.physicsSteps > steps,
      paused.after.steps,
    );
    await page.keyboard.press("s");
    await page.locator("#settings-dialog").waitFor();
    const settings = await idle(page);
    await closeSettings(page);
    await page.keyboard.press("h");
    await page
      .getByRole("dialog", { name: "Life, in its own time." })
      .waitFor();
    const help = await idle(page);
    return { paused, settings, help };
  });

  await runCase("desktop environment honors free area, live edits and fresh layouts without a mobile breakpoint", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("k");
    await idle(page);
    const first = await environmentSnapshot(page);
    assert.equal(first.mobile, false);
    assert.ok(first.walkableFraction + 1e-8 >= 0.65);
    assert.ok(first.islands >= 1 && first.islands <= 5);
    assert.ok(first.islandFraction <= 0.2 + 1e-10);
    await page.keyboard.press("r");
    await idle(page);
    const renewed = await environmentSnapshot(page);
    assert.ok(renewed.walkableFraction + 1e-8 >= 0.65);
    assert.ok(renewed.islandFraction <= 0.2 + 1e-10);
    assert.notEqual(renewed.shape, first.shape, "each reset must generate a fresh random layout");
    await page.screenshot({ path: resolve(dirname(reportPath), "environment-desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await idle(page);
    const narrow = await environmentSnapshot(page);
    assert.equal(narrow.mobile, false, "resizing a desktop window must not change its environment class");
    assert.ok(narrow.walkableFraction + 1e-8 >= 0.65);
    await page.keyboard.press("s");
    await settingsCategory(page, 'Environment');
    assert.equal(await settingNumber(page, 'minimumWalkableDesktop').inputValue(), "65");
    assert.equal(await settingNumber(page, 'minimumWalkableMobile').inputValue(), "80");
    await settingNumber(page, 'minimumWalkableMobile').fill("50");
    await saved(page);
    assert.equal((await environmentSnapshot(page)).version, narrow.version, "editing the inactive device minimum must keep the current layout");
    await settingNumber(page, 'islandOpacity').fill("0.55");
    await page.locator("#setting-islandColor").fill("#453456");
    await saved(page);
    assert.equal((await environmentSnapshot(page)).version, narrow.version, "appearance edits must not regenerate geometry");
    await settingNumber(page, 'minimumWalkableDesktop').fill("100");
    await saved(page);
    const clear = await environmentSnapshot(page);
    assert.equal(clear.walkableFraction, 1);
    assert.equal(clear.islands, 0);
    assert.equal(clear.islandFraction, 0);
    assert.equal(clear.obstacles, 0, "100% must also remove shores");
    assert.notEqual(clear.version, narrow.version);
    await closeSettings(page);
    await page.keyboard.press("f");
    assert.match(await page.locator("#stats").textContent(), /Free area\s+100\.0% · 0 islands/);
    assert.match(await page.locator("#stats").textContent(), /Island area\s+0\.0% \/ 20% max/);
    await ready(page);
    await page.keyboard.press("k");
    await idle(page);
    assert.equal((await environmentSnapshot(page)).obstacles, 0);
    const persisted = await page.evaluate(() => ({ desktop: hayya.settings.minimumWalkableDesktop, mobile: hayya.settings.minimumWalkableMobile, opacity: hayya.settings.islandOpacity, color: hayya.settings.islandColor }));
    assert.deepEqual(persisted, { desktop: 100, mobile: 50, opacity: 0.55, color: "#453456" });
    await page.keyboard.press("s");
    await settingsCategory(page, 'Environment');
    await settingNumber(page, 'minimumWalkableDesktop').fill("80");
    await saved(page);
    const restored = await environmentSnapshot(page);
    assert.ok(restored.walkableFraction + 1e-8 >= 0.8);
    assert.ok(restored.obstacles > 0, "lowering the active minimum must regenerate an environment");
    return { first, renewed, narrow, clear, restored, persisted };
  });

  await runCase("persistent crowded shoreline contacts stay separate, reuse constraints and let a leading cell slide", async ({ page }) => {
    await ready(page); await page.keyboard.press("k"); await idle(page);
    const initial = await page.evaluate(async () => {
      await hayyaImportSettings(JSON.stringify({ ...hayya.settings,
        factionMode: false, initialCells: 1, maxCells: 80,
        minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
        birthChance: 0, baseRadius: 7, baseSpeed: 20, wanderStrength: 0, memoryStrength: 0,
        boundaryStrength: 0, accelerationEnabled: false, autoRestart: false,
      }));
      const sim = hayya.simulation;
      sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
      for (let i = 0; i < 42; i++) sim.addCell({ level: 3, cooldown: 60,
        x: 50 + i % 12 * 60, y: sim.height * 0.65 + Math.floor(i / 12) * 25,
        angle: i < 36 ? -Math.PI / 2 : 0 });
      const points = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.12 },
        { x: 0.6, y: 0.12 }, { x: 0.6, y: 0.2 }, { x: 0.4, y: 0.2 },
        { x: 0.4, y: 0.12 }, { x: 0, y: 0.12 }];
      const Environment = sim.environment.constructor;
      sim.environment = new Environment(sim.width, sim.height, [{ kind: "border", points }], 65);
      sim.boundaries = [sim.rectangle, sim.environment];
      const radius = sim.cells[0].radius, spacing = radius * 2 * 1.02;
      for (let i = 0; i < sim.cells.length; i++) {
        const cell = sim.cells[i];
        cell.x = i < 36 ? sim.width * 0.5 + (i % 6 - 2.5) * spacing : sim.width * 0.78 + (i - 36) % 3 * radius * 6;
        cell.y = i < 36 ? sim.height * 0.2 + radius + 0.25 + Math.floor(i / 6) * spacing : sim.height * 0.72 + Math.floor((i - 36) / 3) * radius * 6;
        cell.tail.clear(); cell.memory.clear(); cell.nextPerception = cell.nextSense = sim.time;
      }
      // Give one shore-facing leader a feasible tangent escape while the
      // followers continue swimming into the concave shore.
      const leader = sim.cells[5]; leader.angle = 0;
      sim.pendingContacts.length = 0; sim.separateCells();
      globalThis.__shorelineCheck = {
        time: sim.time, count: sim.cells.length,
        polygon: points.map(point => ({ x: point.x * sim.width, y: point.y * sim.height })),
        leader: { id: leader.id, x: leader.x, y: leader.y },
        far: sim.cells.slice(36).map(cell => ({ id: cell.id, x: cell.x, y: cell.y, speed: cell.speed })),
        diagnostics: { ...sim.diagnostics },
        environmentDiagnostics: { ...sim.environment.diagnostics },
      };
      return { count: sim.cells.length, time: sim.time };
    });
    assert.equal(initial.count, 42);
    await page.keyboard.press("k");
    await page.waitForFunction(() => hayya.simulation.time >= __shorelineCheck.time + 2, null, { timeout: 10000 });
    await page.keyboard.press("k"); await idle(page);
    const result = await page.evaluate(() => {
      const sim = hayya.simulation, polygon = __shorelineCheck.polygon;
      let minBodyGap = Infinity, minTerrainGap = Infinity, minBoundsGap = Infinity, finite = true, minRadiusRatio = 1;
      for (let i = 0; i < sim.cells.length; i++) {
        const cell = sim.cells[i]; let inside = false, nearest = Infinity;
        finite &&= [cell.x, cell.y, cell.angle, cell.radius].every(Number.isFinite);
        minRadiusRatio = Math.min(minRadiusRatio, cell.radius / cell.naturalRadius);
        for (let j = 0, k = polygon.length - 1; j < polygon.length; k = j++) {
          const a = polygon[k], b = polygon[j], dx = b.x - a.x, dy = b.y - a.y;
          const t = Math.max(0, Math.min(1, ((cell.x - a.x) * dx + (cell.y - a.y) * dy) / (dx * dx + dy * dy)));
          nearest = Math.min(nearest, Math.hypot(cell.x - a.x - t * dx, cell.y - a.y - t * dy));
          if ((a.y > cell.y) !== (b.y > cell.y) && cell.x < a.x + (cell.y - a.y) * dx / dy) inside = !inside;
        }
        minTerrainGap = Math.min(minTerrainGap, (inside ? -nearest : nearest) - cell.radius);
        minBoundsGap = Math.min(minBoundsGap, cell.x - cell.radius, cell.y - cell.radius,
          sim.width - cell.x - cell.radius, sim.height - cell.y - cell.radius);
        for (let j = i + 1; j < sim.cells.length; j++) {
          const other = sim.cells[j];
          minBodyGap = Math.min(minBodyGap, Math.hypot(cell.x - other.x, cell.y - other.y) - cell.radius - other.radius);
        }
      }
      return { count: sim.cells.length, sceneSeconds: sim.time - __shorelineCheck.time,
        finite, minBodyGap, minTerrainGap, minBoundsGap, minRadiusRatio,
        leaderSlide: sim.byId.get(__shorelineCheck.leader.id).x - __shorelineCheck.leader.x,
        cachedPairs: sim._motionPairs.length,
        motionGroups: sim.diagnostics.motionIslands,
        motionBlockedCells: sim.diagnostics.motionBlockedCells,
        motionLastPasses: sim.diagnostics.motionLastPasses,
        totalRecovery: sim.diagnostics.solverFallbacks,
        maximumFarControlMovement: Math.max(...__shorelineCheck.far.map(start => {
          const cell = sim.byId.get(start.id); return cell ? Math.hypot(cell.x - start.x, cell.y - start.y) : Infinity;
        })),
        maximumFarControlExcess: Math.max(...__shorelineCheck.far.map(start => {
          const cell = sim.byId.get(start.id);
          return cell ? Math.hypot(cell.x - start.x, cell.y - start.y) - start.speed * (sim.time - __shorelineCheck.time) : Infinity;
        })),
        diagnostics: Object.fromEntries(Object.entries(sim.diagnostics).filter(([, value]) => Number.isFinite(value))
          .map(([key, value]) => [key, value - (__shorelineCheck.diagnostics[key] ?? 0)])),
        environmentDiagnostics: Object.fromEntries(Object.entries(sim.environment.diagnostics).filter(([, value]) => Number.isFinite(value))
          .map(([key, value]) => [key, value - (__shorelineCheck.environmentDiagnostics[key] ?? 0)])),
      };
    });
    assert.equal(result.count, 42); assert.ok(result.finite); assert.ok(result.sceneSeconds >= 2);
    assert.ok(result.minBodyGap >= -1e-5, `shoreline body overlap ${result.minBodyGap}`);
    assert.ok(result.minTerrainGap >= -1e-5, `shoreline terrain penetration ${result.minTerrainGap}`);
    assert.ok(result.minBoundsGap >= -1e-5); assert.ok(result.minRadiusRatio >= 1 - 1e-9);
    assert.ok(result.leaderSlide > 4, "the jam must allow a leading cell to slide into free space");
    assert.ok(result.cachedPairs > 0 && result.diagnostics.motionContactsReused > 0, "neighbor contacts must be reused across live ticks");
    assert.ok(result.environmentDiagnostics.motionContactHits > 0, "shore guidance must reuse cached contacts");
    assert.equal(result.diagnostics.solverFallbacks, 0, "a valid persistent jam must not repeatedly enter placement recovery");
    assert.ok(result.motionBlockedCells > 0 && result.motionLastPasses >= 1 && result.motionLastPasses <= 24);
    assert.ok(result.maximumFarControlExcess <= 1e-5, "distant control cells must not be relocated beyond their swimming distance");
    if (await page.locator("#stats").isHidden()) await page.keyboard.press("f");
    await page.locator("#stats").waitFor({ state: "visible" }); await idle(page);
    const statsText = await page.locator("#stats").textContent();
    assert.ok(statsText.includes(`Physics pairs ${result.cachedPairs} cached · ${result.motionGroups} groups`));
    assert.match(statsText, new RegExp(`Motion\\s+${result.motionBlockedCells} blocked · ${result.motionLastPasses} passes`));
    assert.match(statsText, new RegExp(`Recovery\\s+${result.totalRecovery} total`));
    result.debugStats = { cachedPairs: true, motionBlockedAndPasses: true, recoveryTotal: true };
    return result;
  });

  await runCase("mobile environment uses the eighty-percent minimum on touch tablets", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("k");
    await idle(page);
    const tablet = await environmentSnapshot(page);
    assert.equal(tablet.mobile, true);
    assert.ok(tablet.walkableFraction + 1e-8 >= 0.8);
    assert.ok(tablet.islands >= 1 && tablet.islands <= 5);
    assert.ok(tablet.islandFraction <= 0.1 + 1e-10);
    await page.screenshot({ path: resolve(dirname(reportPath), "environment-mobile.png") });
    await page.keyboard.press("s");
    await settingsCategory(page, 'Environment');
    await settingNumber(page, 'minimumWalkableDesktop').fill("100");
    await saved(page);
    assert.equal((await environmentSnapshot(page)).version, tablet.version);
    await settingNumber(page, 'minimumWalkableMobile').fill("50");
    await saved(page);
    const lowMinimum = await environmentSnapshot(page);
    assert.ok(lowMinimum.walkableFraction >= 0.5 - 1e-8);
    assert.ok(lowMinimum.islandFraction <= 0.1 + 1e-10, "the 10% cap remains at the lowest mobile free-area setting");
    await settingNumber(page, 'minimumWalkableMobile').fill("100");
    await saved(page);
    const clear = await environmentSnapshot(page);
    assert.equal(clear.walkableFraction, 1);
    assert.equal(clear.obstacles, 0);
    return { tablet, lowMinimum, clear };
  }, {
    viewport: { width: 600, height: 900 },
    hasTouch: true,
    isMobile: true,
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
  });

  await runCase("Android host selects the mobile environment with a desktop user agent and no touch", async ({ page }) => {
    await ready(page, "/?debug=1&native=android");
    await page.keyboard.press("k");
    await idle(page);
    const environment = await environmentSnapshot(page);
    assert.equal(await page.evaluate(() => navigator.maxTouchPoints), 0);
    assert.equal(environment.mobile, true);
    assert.ok(environment.walkableFraction + 1e-8 >= 0.8);
    assert.ok(environment.islandFraction <= 0.1 + 1e-10);
    return environment;
  });

  await runCase("fractal terrain renders five visibly different landmasses and reuses its artwork", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("k");
    await idle(page);
    const choice = await page.evaluate(async () => {
      const { generateEnvironment } = await import("./environment.js");
      const seeded = seed => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
      let selected;
      for (let i = 1; i <= 24; i++) {
        const seed = i * 7919;
        const environment = generateEnvironment(innerWidth, innerHeight, 65, seeded(seed));
        const areas = environment.islands.map(island => island.area).sort((a, b) => b - a);
        const ratio = areas[0] / areas.at(-1);
        if (areas.length === 5 && ratio >= 3) { selected = { seed, ratio, areas }; break; }
      }
      if (!selected) throw Error("No five-island map with visibly varied sizes in the fixed seed set");
      globalThis.__terrainOriginalRandom = hayya.simulation.random;
      hayya.simulation.random = seeded(selected.seed);
      return selected;
    });
    await page.keyboard.press("r");
    await idle(page);
    await page.evaluate(() => { hayya.simulation.random = __terrainOriginalRandom; delete globalThis.__terrainOriginalRandom; });
    const terrain = await environmentSnapshot(page);
    assert.equal(terrain.islands, 5);
    assert.ok(terrain.walkableFraction >= 0.65 - 1e-8);
    // A visual invalidation at unchanged geometry must reuse the baked map.
    await page.keyboard.press("d");
    await idle(page);
    await page.keyboard.press("d");
    await idle(page);
    const rendering = await page.evaluate(() => ({ ...hayya.performance.renderer }));
    assert.equal(rendering.environmentBuilds, 0);
    assert.equal(rendering.cacheDrawCalls, 0);
    await page.screenshot({ path: resolve(dirname(reportPath), "fractal-terrain.png") });
    return { choice, terrain, rendering };
  });

  await runCase("compact islands leave broad gaps and irregular shores frame all four edges", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("k"); await idle(page);
    await page.evaluate(() => {
      let seed = 142542;
      globalThis.__compactOriginalRandom = hayya.simulation.random;
      hayya.simulation.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    });
    await page.keyboard.press("r"); await idle(page);
    await page.evaluate(() => { hayya.simulation.random = __compactOriginalRandom; delete globalThis.__compactOriginalRandom; });
    const scene = await environmentSnapshot(page);
    const area = scene.width * scene.height, short = Math.min(scene.width, scene.height);
    assert.ok(scene.islands >= 1 && scene.islands <= 5);
    assert.ok(scene.islandFraction <= 0.2 + 1e-10);
    for (const island of scene.islandGeometry) {
      assert.ok(island.area / area <= 0.04 + 1e-10);
      assert.ok(island.width * island.height / area <= 0.07 + 1e-10, "an island's empty bays must not conceal a sprawling footprint");
      assert.ok(island.width / scene.width <= 0.28 + 1e-10);
      assert.ok(island.height / scene.height <= 0.30 + 1e-10);
      assert.ok(Math.max(island.width, island.height) <= short * 0.48 + 1e-8);
    }
    const shores = await page.evaluate(() => {
      const sim = hayya.simulation, borders = sim.environment.obstacles.filter(shape => shape.kind === "border");
      const primary = sim.environment.islands.reduce((largest, island) => !largest || island.area > largest.area ? island : largest, null);
      return { count: borders.length,
        top: borders.some(shape => shape.points.filter(point => point.y === 0).length >= 2),
        bottom: borders.some(shape => shape.points.filter(point => point.y === sim.height).length >= 2),
        left: borders.some(shape => shape.points.filter(point => point.x === 0).length >= 2),
        right: borders.some(shape => shape.points.filter(point => point.x === sim.width).length >= 2),
        bodiesFree: sim.cells.every(cell => sim.isPositionWalkable(cell)),
        centralPrimary: primary.bounds.minX <= sim.width / 2 && primary.bounds.maxX >= sim.width / 2 &&
          primary.bounds.minY <= sim.height / 2 && primary.bounds.maxY >= sim.height / 2 };
    });
    assert.deepEqual(shores, { count: 4, top: true, bottom: true, left: true, right: true, bodiesFree: true, centralPrimary: true });
    await page.screenshot({ path: resolve(dirname(reportPath), "compact-terrain-desktop.png") });
    return { scene, shores };
  }, { viewport: { width: 1600, height: 875 } });

  await runCase("playback presets remap the old five-times pace to the default one-times", async ({ page }) => {
    await ready(page);
    await page.keyboard.press('k');
    await idle(page);
    assert.deepEqual(await page.evaluate(() => [hayya.state.speed, hayya.state.sceneRate]), [1, 5]);
    const lower = [];
    for (const pair of [[0.75, 4], [0.5, 3], [0.25, 2], [0.1, 1]]) {
      await page.keyboard.press('j');
      const actual = await page.evaluate(() => [hayya.state.speed, hayya.state.sceneRate]);
      assert.deepEqual(actual, pair);
      lower.push(actual);
    }
    await page.keyboard.press('j');
    assert.equal(await page.evaluate(() => hayya.state.speed), 0.1);
    assert.equal(await page.getByRole('button', { name: 'Slow down', exact: true }).isEnabled(), false);
    for (const pair of [[0.25, 2], [0.5, 3], [0.75, 4], [1, 5], [2, 6], [3, 7]]) {
      await page.getByRole('button', { name: 'Speed up', exact: true }).click();
      assert.deepEqual(await page.evaluate(() => [hayya.state.speed, hayya.state.sceneRate]), pair);
    }
    for (let index = 0; index < 18; index++) await page.keyboard.press('l');
    assert.deepEqual(await page.evaluate(() => [hayya.state.speed, hayya.state.sceneRate]), [20, 24]);
    assert.equal(await page.getByRole('button', { name: 'Speed up', exact: true }).isEnabled(), false);
    assert.equal(await page.evaluate(() => hayya.state.paused), true);
    await ready(page);
    const before = await page.evaluate(() => ({ wall: performance.now(), scene: hayya.simulation.time }));
    await delay(700);
    const after = await page.evaluate(() => ({ wall: performance.now(), scene: hayya.simulation.time, metrics: hayya.performance }));
    const rawRate = (after.scene - before.scene) * 1000 / (after.wall - before.wall);
    assert.ok(rawRate > 4 && rawRate < 6, `default 1× must advance at the old 5× pace; got ${rawRate}`);
    assert.equal(after.metrics.requestedSceneRate, 5);
    assert.ok(after.metrics.achievedSceneRate > 4 && after.metrics.achievedSceneRate < 6);
    return { lower, defaultSceneSecondsPerSecond: rawRate, maximum: [20, 24] };
  });

  await runCase("gentle wandering migrates defaults, preserves custom tuning and makes steady live progress", async ({ page }) => {
    await page.setViewportSize({ width: 1800, height: 1200 });
    await page.addInitScript(() => {
      if (!localStorage.getItem("hayya.settings.v1"))
        localStorage.setItem("hayya.settings.v1", JSON.stringify({ wanderStrength: 0.65, wanderFrequency: 1 }));
    });
    await ready(page); await page.keyboard.press("k"); await idle(page);
    const migrated = await page.evaluate(() => ({ width: hayya.settings.wanderStrength, frequency: hayya.settings.wanderFrequency, version: hayya.settings.wanderingVersion }));
    assert.deepEqual(migrated, { width: 0.15, frequency: 1, version: 1 });
    await page.keyboard.press("s");
    await settingsCategory(page, 'Movement & boundaries');
    const widthInput = settingNumber(page, 'wanderStrength');
    assert.equal(await widthInput.inputValue(), "0.15");
    await widthInput.fill("0.4");
    await settingNumber(page, 'wanderFrequency').fill("1.3");
    await saved(page); await idle(page);
    await ready(page); await page.keyboard.press("k"); await idle(page);
    const custom = await page.evaluate(() => ({ width: hayya.settings.wanderStrength, frequency: hayya.settings.wanderFrequency, version: hayya.settings.wanderingVersion }));
    assert.deepEqual(custom, { width: 0.4, frequency: 1.3, version: 1 });
    await page.keyboard.press("s");
    await settingsCategory(page, 'Movement & boundaries');
    await settingsAction(page, 'defaults');
    await saved(page);
    assert.equal(await settingNumber(page, 'wanderStrength').inputValue(), "0.15");
    await closeSettings(page);
    await page.evaluate(async () => {
      await hayyaImportSettings(JSON.stringify({ ...hayya.settings,
        initialCells: 1, factionMode: false, autoRestart: false,
        minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
        accelerationEnabled: false, memoryStrength: 0,
      }));
      const sim = hayya.simulation;
      sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0; sim.sharedMemories.clear();
      const cell = sim.addCell({ level: 1, x: 400, y: 600, angle: 0, cooldown: 60 });
      cell.phase = cell.phase2 = 0;
      cell.nextSense = cell.nextPerception = sim.time;
      const track = globalThis.__freeRoam = { id: cell.id, startX: cell.x, startY: cell.y, startedAt: sim.time,
        path: 0, heading: 0, minimumHeading: 0, maximumHeading: 0, steps: 0,
        minimumClearance: Infinity, finite: true, wanderingOnly: true };
      const step = globalThis.__freeRoamStep = sim.step;
      sim.step = function(dt) {
        const x = cell.x, y = cell.y, angle = cell.angle;
        step.call(this, dt);
        if (track.steps++ >= 2000) return;
        track.path += Math.hypot(cell.x - x, cell.y - y);
        track.heading += Math.atan2(Math.sin(cell.angle - angle), Math.cos(cell.angle - angle));
        track.minimumHeading = Math.min(track.minimumHeading, track.heading);
        track.maximumHeading = Math.max(track.maximumHeading, track.heading);
        track.minimumClearance = Math.min(track.minimumClearance, cell.x - cell.radius, cell.y - cell.radius,
          this.width - cell.x - cell.radius, this.height - cell.y - cell.radius);
        track.finite &&= [cell.x, cell.y, cell.angle, cell.radius].every(Number.isFinite);
        track.wanderingOnly &&= cell.state === "wandering";
      };
    });
    await saved(page); await page.keyboard.press("k");
    await page.waitForFunction(() => hayya.simulation.time - __freeRoam.startedAt >= 20, null, { timeout: 15000 });
    await page.keyboard.press("k"); await idle(page);
    const trajectory = await page.evaluate(() => {
      const sim = hayya.simulation, track = __freeRoam, cell = sim.byId.get(track.id);
      sim.step = __freeRoamStep;
      const sceneSeconds = sim.time - track.startedAt, displacement = Math.hypot(cell.x - track.startX, cell.y - track.startY);
      return { ...track, sceneSeconds, displacement, progressRatio: displacement / track.path,
        expectedPath: cell.speed * sceneSeconds, headingRange: track.maximumHeading - track.minimumHeading,
        boundaryDistance: hayya.settings.boundaryDistance, width: hayya.settings.wanderStrength, frequency: hayya.settings.wanderFrequency };
    });
    assert.ok(trajectory.finite && trajectory.wanderingOnly); assert.ok(trajectory.sceneSeconds >= 20 && trajectory.steps < 2000);
    assert.equal(trajectory.width, 0.15); assert.equal(trajectory.frequency, 1);
    assert.ok(trajectory.minimumClearance > trajectory.boundaryDistance, "this fixture must stay outside border steering");
    assert.ok(Math.abs(trajectory.path - trajectory.expectedPath) < 1e-5, "gentle wandering must preserve swimming speed");
    assert.ok(trajectory.progressRatio >= 0.9, `free swimming should progress rather than orbit (${trajectory.progressRatio})`);
    assert.ok(trajectory.headingRange > 0.01 && trajectory.headingRange < 1, `heading variation must remain slight and nonzero (${trajectory.headingRange})`);
    return { migrated, custom, trajectory };
  });

  await runCase("acceleration settings persist and a live escape burst freezes smoothly on pause", async ({ page }) => {
    await ready(page);
    await page.keyboard.press('k');
    await idle(page);
    await page.keyboard.press('s');
    await settingsCategory(page, 'Movement & boundaries');
    const before = await physicsSnapshot(page);
    await settingNumber(page, 'accelerationCooldown').fill('12');
    await settingNumber(page, 'accelerationDuration').fill('4');
    await settingNumber(page, 'accelerationMultiplier').fill('2.4');
    await page.locator('#setting-accelerationEnabled').uncheck();
    await saved(page);
    await idle(page);
    assert.deepEqual(await physicsSnapshot(page), before);
    await ready(page);
    const persisted = await page.evaluate(() => ({ enabled: hayya.settings.accelerationEnabled, cooldown: hayya.settings.accelerationCooldown, duration: hayya.settings.accelerationDuration, multiplier: hayya.settings.accelerationMultiplier }));
    assert.deepEqual(persisted, { enabled: false, cooldown: 12, duration: 4, multiplier: 2.4 });
    await page.evaluate(() => {
      hayya.benchmark.configure({ count: 2, speed: 1, settings: {
        minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
        accelerationEnabled: true, accelerationCooldown: 30, accelerationDuration: 3, accelerationMultiplier: 2,
        boundaryStrength: 0, wanderStrength: 0, memoryStrength: 0, birthChance: 0,
      } });
      const simulation = hayya.simulation;
      const [a, b] = simulation.cells;
      a.x = innerWidth / 2; a.y = innerHeight / 2; a.angle = 0;
      b.x = a.x - 80; b.y = a.y; b.angle = 0; b.level = 2;
      simulation.updateTraits(b);
      for (const cell of [a, b]) { cell.tail.clear(); cell.memory.clear(); cell.nextSense = cell.nextPerception = simulation.time; }
      globalThis.__burstCellId = a.id;
    });
    await page.waitForFunction(() => hayya.simulation.cells.find(cell => cell.id === __burstCellId)?.speedMultiplier > 1.15);
    await page.keyboard.press('k');
    await idle(page);
    const burst = await page.evaluate(() => {
      const cell = hayya.simulation.cells.find(cell => cell.id === __burstCellId);
      return { kind: cell.accelerationKind, multiplier: cell.speedMultiplier, speed: cell.speed, currentSpeed: cell.currentSpeed, count: cell.accelerationCount, time: hayya.simulation.time };
    });
    assert.equal(burst.kind, 'fleeing');
    assert.ok(burst.multiplier > 1.15 && burst.multiplier <= 2);
    assert.ok(burst.currentSpeed > burst.speed);
    assert.equal(burst.count, 1);
    await page.keyboard.press('f');
    await page.screenshot({ path: resolve(dirname(reportPath), 'acceleration-burst.png') });
    return { persisted, burst };
  });

  await runCase("native lifecycle preserves manual pause", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("k");
    await idle(page);
    await page.evaluate(() => hayyaLifecycle("pause"));
    const systemPause = await idle(page);
    await page.evaluate(() => hayyaLifecycle("resume"));
    assert.equal(await page.evaluate(() => hayya.state.paused), true);
    const resumedStillPaused = await idle(page);
    await page.keyboard.press("k");
    await page.waitForFunction(
      (steps) => hayya.performance.physicsSteps > steps,
      resumedStillPaused.after.steps,
    );
    return { systemPause, resumedStillPaused };
  });

  await runCase(
    "probability edits do not reallocate canvas or alter paused physics",
    async ({ page }) => {
      await ready(page);
      await page.keyboard.press("k");
      await idle(page);
      await page.keyboard.press("s");
      await settingsCategory(page, 'Life & encounters');
      await idle(page);
      await page.evaluate(() => {
        globalThis.__canvasWrites = { scene: 0, all: 0 };
        for (const property of ["width", "height"]) {
          const descriptor = Object.getOwnPropertyDescriptor(
            HTMLCanvasElement.prototype,
            property,
          );
          Object.defineProperty(HTMLCanvasElement.prototype, property, {
            ...descriptor,
            set(value) {
              __canvasWrites.all++;
              if (this.id === "scene") __canvasWrites.scene++;
              descriptor.set.call(this, value);
            },
          });
        }
      });
      const before = await physicsSnapshot(page);
      await settingNumber(page, 'birthChance')
        .fill("0.42");
      await saved(page);
      await idle(page);
      const writes = await page.evaluate(() => globalThis.__canvasWrites);
      assert.deepEqual(writes, { scene: 0, all: 0 });
      assert.deepEqual(await physicsSnapshot(page), before);
      assert.equal(await page.evaluate(() => hayya.settings.birthChance), 0.42);
      return writes;
    },
  );

  await runCase("terrain-effects controls persist without physics or viewport changes and mod defaults restore on unload", async ({ page }) => {
    await ready(page); await hymodReady(page); await page.keyboard.press('k'); await idle(page);
    await page.keyboard.press('s'); await settingsCategory(page, 'Environment');
    assert.equal(await settingNumber(page, 'walkableInnerShadow').inputValue(), '0.2');
    assert.equal(await settingNumber(page, 'terrainInnerShadow').inputValue(), '0.3');
    assert.equal(await settingNumber(page, 'sceneGradient').inputValue(), '0.15');
    const before = await physicsSnapshot(page), beforeEnvironment = await environmentSnapshot(page);
    await page.evaluate(() => {
      globalThis.__terrainEffectsCanvasWrites = 0;
      for (const property of ['width', 'height']) {
        const descriptor = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, property);
        Object.defineProperty(HTMLCanvasElement.prototype, property, { ...descriptor,
          set(value) { if (this.id === 'scene') __terrainEffectsCanvasWrites++; descriptor.set.call(this, value); } });
      }
    });
    await settingNumber(page, 'walkableInnerShadow').fill('0.24');
    await settingNumber(page, 'terrainInnerShadow').fill('0.38');
    await settingNumber(page, 'sceneGradient').fill('0.22');
    await page.locator("#setting-sceneGradientLightColor").fill('#ffe2c5');
    await page.locator("#setting-sceneGradientDarkColor").fill('#192b58');
    await saved(page); await idle(page);
    assert.deepEqual(await physicsSnapshot(page), before);
    assert.deepEqual(await environmentSnapshot(page), beforeEnvironment);
    assert.equal(await page.evaluate(() => __terrainEffectsCanvasWrites), 0);
    const keys = ['walkableInnerShadow', 'terrainInnerShadow', 'sceneGradient', 'sceneGradientLightColor', 'sceneGradientDarkColor'];
    const values = settings => Object.fromEntries(keys.map(key => [key, settings[key]]));
    const edited = { walkableInnerShadow: 0.24, terrainInnerShadow: 0.38, sceneGradient: 0.22,
      sceneGradientLightColor: '#ffe2c5', sceneGradientDarkColor: '#192b58' };
    assert.deepEqual(values(await page.evaluate(() => hayya.settings)), edited);
    await ready(page); await hymodReady(page); await page.keyboard.press('k'); await idle(page);
    assert.deepEqual(values(await page.evaluate(() => hayya.settings)), edited, 'all five settings must survive a reload');
    const baseline = await page.evaluate(() => hayya.settings);
    const overrides = { walkableInnerShadow: 0, terrainInnerShadow: 0.12, sceneGradient: 0,
      sceneGradientLightColor: '#ffffff', sceneGradientDarkColor: '#123456' };
    const archive = await hymodFixture(page, { id: 'terrain-effects-fixture', settings: overrides });
    await page.keyboard.press('s'); await settingsCategory(page, 'Graphical mods');
    await page.locator('#mod-file').setInputFiles({ name: 'terrain-effects.hymod', mimeType: 'application/zip', buffer: Buffer.from(archive) });
    await hymodReady(page, 'terrain-effects-fixture');
    assert.deepEqual(values(await page.evaluate(() => hayya.settings)), overrides, 'mod defaults must apply explicit zeros and tint overrides');
    await page.locator('#mod-unload').click(); await hymodReady(page);
    assert.deepEqual(await page.evaluate(() => hayya.settings), baseline, 'unload must restore the pre-mod settings');
    return { edited, overrides, restored: true, physicsUnchanged: true, environmentUnchanged: true, backingCanvasWrites: 0 };
  });

  await runCase("terrain-effects center both regions and cache all shading across dark light and textured worlds", async ({ page }) => {
    await ready(page); await page.keyboard.press('k'); await idle(page);
    const archives = Object.fromEntries(await Promise.all(['field-to-crown', 'coral-drift'].map(async id => [id, await standaloneModBase64(id)])));
    const result = await page.evaluate(async archives => {
      const [{ CanvasRenderer }, { normalizeSettings }, { generateEnvironment }, { QUALITY_PROFILES }, { prepareModArchive }] = await Promise.all([
        import('/renderer.js'), import('/settings.js'), import('/environment.js'), import('/quality.js'), import('/mods.js')]);
      const width = 640, height = 400, canvas = document.createElement('canvas'), renderer = new CanvasRenderer(canvas);
      renderer.resize({ width, height, dpr: 1 });
      const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;
      const rectangle = [{ kind: 'island', centerX: 0.7, centerY: 0.5, spanX: 0.3, spanY: 0.6,
        physicalAspect: width * 0.3 / (height * 0.6), area: 0.18,
        points: [{ x: 0.55, y: 0.2 }, { x: 0.85, y: 0.2 }, { x: 0.85, y: 0.8 }, { x: 0.55, y: 0.8 }] }];
      const environment = new Environment(width, height, rectangle, 80);
      const simulation = { time: 100, cells: [], corpses: [], deathEvents: [], birthEchoes: [], environment };
      let serial = 0;
      let settings = normalizeSettings({ backgroundColor: '#b0b0b0', islandColor: '#b0b0b0',
        gridOpacity: 0, vignette: 0, islandOpacity: 1, islandBlur: 0, glowRadius: 0, glowIntensity: 0,
        showNames: false, showCellBlobs: false, showBirthEchoes: false, showLifeAnimations: false,
        walkableInnerShadow: 0, terrainInnerShadow: 0, sceneGradient: 0 });
      const draw = () => ({ ...renderer.render({ simulation, settings, profile: QUALITY_PROFILES.high, nowMs: ++serial * 17 }) });
      const pixels = () => canvas.getContext('2d').getImageData(0, 0, width, height).data;
      draw(); const plain = pixels();
      settings = normalizeSettings({ ...settings, walkableInnerShadow: 0.2, terrainInnerShadow: 0.3 });
      const shadedBuild = draw(), shaded = pixels();
      const reduction = (x, y) => {
        const p = (Math.floor(y) * width + Math.floor(x)) * 4;
        return 1 - (shaded[p] + shaded[p + 1] + shaded[p + 2]) / (plain[p] + plain[p + 1] + plain[p + 2]);
      };
      const maxReduction = (minX, maxX, minY, maxY) => {
        let maximum = 0;
        for (let y = minY; y <= maxY; y += 2) for (let x = minX; x <= maxX; x += 2) maximum = Math.max(maximum, reduction(x, y));
        return maximum;
      };
      const regions = { walkableMaximum: maxReduction(20, 330, 20, 380), terrainMaximum: maxReduction(365, 530, 95, 305),
        walkableNearCoast: reduction(348, 200), terrainNearCoast: reduction(355, 200) };
      settings = normalizeSettings({ ...settings, walkableInnerShadow: 0, terrainInnerShadow: 0, sceneGradient: 0.15 });
      const gradientBuild = draw(), gradient = pixels();
      const pixel = (data, x, y) => Array.from(data.slice((y * width + x) * 4, (y * width + x) * 4 + 3));
      const diagonal = { topLeftBefore: pixel(plain, 32, 32), topLeftAfter: pixel(gradient, 32, 32),
        bottomRightBefore: pixel(plain, 608, 368), bottomRightAfter: pixel(gradient, 608, 368) };
      settings = normalizeSettings({ ...settings, walkableInnerShadow: 0.2, terrainInnerShadow: 0.3 });
      draw(); draw();
      let pixelReads = 0, canvasAllocations = 0;
      const hooks = [];
      for (const prototype of [globalThis.CanvasRenderingContext2D?.prototype, globalThis.OffscreenCanvasRenderingContext2D?.prototype].filter(Boolean)) {
        const original = prototype.getImageData; hooks.push([prototype, original]);
        prototype.getImageData = function (...args) { pixelReads++; return original.apply(this, args); };
      }
      const create = document.createElement;
      document.createElement = function (tag, ...args) { if (String(tag).toLowerCase() === 'canvas') canvasAllocations++; return create.call(this, tag, ...args); };
      const OriginalOffscreenCanvas = globalThis.OffscreenCanvas;
      if (OriginalOffscreenCanvas) globalThis.OffscreenCanvas = new Proxy(OriginalOffscreenCanvas, {
        construct(target, args, newTarget) { canvasAllocations++; return Reflect.construct(target, args, newTarget); } });
      const warm = [];
      try { for (let frame = 0; frame < 5; frame++) warm.push(draw()); }
      finally {
        for (const [prototype, original] of hooks) prototype.getImageData = original;
        document.createElement = create; if (OriginalOffscreenCanvas) globalThis.OffscreenCanvas = OriginalOffscreenCanvas;
      }
      const mods = {};
      for (const [id, encoded] of Object.entries(archives)) mods[id] = await prepareModArchive(Uint8Array.from(atob(encoded), character => character.charCodeAt(0)));
      const definitions = [
        { kind: 'border', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.08 }, { x: 0.76, y: 0.055 },
          { x: 0.48, y: 0.09 }, { x: 0.22, y: 0.05 }, { x: 0, y: 0.075 }] },
        { kind: 'border', points: [{ x: 0, y: 0.92 }, { x: 0.2, y: 0.95 }, { x: 0.48, y: 0.91 },
          { x: 0.74, y: 0.945 }, { x: 1, y: 0.93 }, { x: 1, y: 1 }, { x: 0, y: 1 }] },
        { kind: 'island', centerX: 0.51, centerY: 0.5, spanX: 0.42, spanY: 0.2,
          physicalAspect: width * 0.42 / (height * 0.2), area: 0.055,
          points: [{ x: 0.3, y: 0.48 }, { x: 0.36, y: 0.41 }, { x: 0.46, y: 0.45 }, { x: 0.53, y: 0.42 },
            { x: 0.63, y: 0.47 }, { x: 0.72, y: 0.46 }, { x: 0.69, y: 0.56 }, { x: 0.59, y: 0.61 },
            { x: 0.54, y: 0.53 }, { x: 0.43, y: 0.58 }, { x: 0.33, y: 0.56 }] },
      ];
      simulation.environment = new Environment(width, height, definitions, 80);
      const sheet = document.createElement('canvas'); sheet.width = width * 2; sheet.height = (height + 32) * 4;
      const out = sheet.getContext('2d'); out.fillStyle = '#141922'; out.fillRect(0, 0, sheet.width, sheet.height);
      const worlds = [];
      for (const [row, [title, mod, mode]] of [
        ['Default dark', null, 'dark'], ['Default light', null, 'light'],
        ['From Field to Crown', mods['field-to-crown'], 'dark'], ['Coral Drift', mods['coral-drift'], 'dark'],
      ].entries()) {
        settings = normalizeSettings({ ...mod?.manifest.settings, colorMode: mode, gridOpacity: 0, vignette: 0,
          showNames: false, showCellBlobs: false, showBirthEchoes: false, showLifeAnimations: false });
        renderer.setMod(mod); simulation.cells = [];
        for (let index = 0; index < 10; index++) {
          const radius = settings.baseRadius * settings.radiusGrowth ** index, x = 55 + index % 5 * 128, y = index < 5 ? 122 : 290;
          simulation.cells.push({ id: index + 1, level: index + 1, radius, x, y, angle: index % 2 ? Math.PI + 0.08 : -0.08,
            bornAt: -100, alive: true, memory: [], eaten: 0, experience: 0,
            tail: Array.from({ length: 24 }, (_, point) => ({ x: x - (index % 2 ? -1 : 1) * point * radius * 0.07, y: y + Math.sin(point * 0.15) * radius * 0.18 })) });
        }
        let warmMetrics;
        for (let column = 0; column < 2; column++) {
          settings = normalizeSettings({ ...settings, walkableInnerShadow: column ? 0.2 : 0, terrainInnerShadow: column ? 0.3 : 0, sceneGradient: column ? 0.15 : 0 });
          draw(); warmMetrics = draw();
          out.drawImage(canvas, column * width, row * (height + 32) + 32);
          out.fillStyle = '#e5f0f2'; out.font = '16px sans-serif'; out.fillText(`${title} — ${column ? 'Interior shading + diagonal light' : 'Effects disabled'}`, column * width + 12, row * (height + 32) + 22);
        }
        worlds.push({ title, warm: { environmentBuilds: warmMetrics.environmentBuilds, terrainShadeBuilds: warmMetrics.terrainShadeBuilds,
          sceneGradientBuilds: warmMetrics.sceneGradientBuilds, gradientDraws: warmMetrics.sceneGradientDraws, mainDrawCalls: warmMetrics.mainDrawCalls } });
      }
      const preview = sheet.toDataURL('image/png');
      renderer.dispose(); Object.values(mods).forEach(mod => mod.dispose());
      return { regions, diagonal, build: { terrainShadeBuilds: shadedBuild.terrainShadeBuilds, sceneGradientBuilds: gradientBuild.sceneGradientBuilds },
        warm: warm.map(metrics => ({ environmentBuilds: metrics.environmentBuilds, terrainShadeBuilds: metrics.terrainShadeBuilds,
          sceneGradientBuilds: metrics.sceneGradientBuilds, gradientDraws: metrics.sceneGradientDraws, mainDrawCalls: metrics.mainDrawCalls })),
        pixelReads, canvasAllocations, worlds, preview };
    }, archives);
    assert.ok(result.regions.walkableMaximum >= 0.18 && result.regions.walkableMaximum <= 0.22, JSON.stringify(result.regions));
    assert.ok(result.regions.terrainMaximum >= 0.28 && result.regions.terrainMaximum <= 0.32, JSON.stringify(result.regions));
    assert.ok(result.regions.walkableNearCoast < 0.08 && result.regions.terrainNearCoast < 0.1, 'the shadow must deepen inward instead of darkening the shore');
    assert.notDeepEqual(result.diagonal.topLeftAfter, result.diagonal.topLeftBefore);
    assert.notDeepEqual(result.diagonal.bottomRightAfter, result.diagonal.bottomRightBefore);
    assert.notDeepEqual(result.diagonal.topLeftAfter, result.diagonal.bottomRightAfter, 'the overlay must vary diagonally');
    assert.equal(result.build.terrainShadeBuilds, 1); assert.equal(result.build.sceneGradientBuilds, 1);
    for (const metrics of result.warm) {
      assert.equal(metrics.environmentBuilds, 0); assert.equal(metrics.terrainShadeBuilds, 0); assert.equal(metrics.sceneGradientBuilds, 0);
      assert.equal(metrics.gradientDraws, 1); assert.equal(metrics.mainDrawCalls, 2);
    }
    assert.equal(result.pixelReads, 0); assert.equal(result.canvasAllocations, 0);
    for (const world of result.worlds) {
      assert.equal(world.warm.environmentBuilds, 0); assert.equal(world.warm.terrainShadeBuilds, 0);
      assert.equal(world.warm.sceneGradientBuilds, 0); assert.equal(world.warm.gradientDraws, 1);
    }
    const previewPath = resolve(dirname(reportPath), 'terrain-effects-preview.png');
    await writeFile(previewPath, Buffer.from(result.preview.split(',')[1], 'base64')); delete result.preview;
    return { ...result, previewPath };
  }, { viewport: { width: 1280, height: 900 }, modFixtures: ['field-to-crown', 'coral-drift'] });

  await runCase("life sprite settings persist and leave paused physics unchanged", async ({ page }) => {
    await page.addInitScript(() => {
      globalThis.HayyaNative = { exportSettings(json) { globalThis.__lifeExport = JSON.parse(json); } };
    });
    await ready(page); await page.keyboard.press("k"); await idle(page);
    await page.keyboard.press("s");
    await settingsCategory(page, 'Appearance');
    assert.equal(await page.locator("#setting-showLifeAnimations").isChecked(), true);
    assert.equal(await settingNumber(page, 'birthAnimationDuration').inputValue(), "1");
    assert.equal(await settingNumber(page, 'deathAnimationDuration').inputValue(), "0.8");
    const before = await physicsSnapshot(page);
    await page.locator("#setting-showLifeAnimations").uncheck();
    await settingNumber(page, 'birthAnimationDuration').fill("1.4");
    await settingNumber(page, 'deathAnimationDuration').fill("0.6");
    await saved(page); await idle(page);
    assert.deepEqual(await physicsSnapshot(page), before);
    await settingsAction(page, 'export-settings');
    const read = () => page.evaluate(() => ({ enabled: hayya.settings.showLifeAnimations,
      birth: hayya.settings.birthAnimationDuration, death: hayya.settings.deathAnimationDuration }));
    const edited = await read();
    assert.deepEqual(edited, { enabled: false, birth: 1.4, death: 0.6 });
    const exported = await page.evaluate(() => __lifeExport.settings);
    assert.equal(exported.showLifeAnimations, false); assert.equal(exported.birthAnimationDuration, 1.4); assert.equal(exported.deathAnimationDuration, 0.6);
    await ready(page); await page.keyboard.press("k"); await idle(page);
    assert.deepEqual(await read(), edited);
    await page.keyboard.press("s");
    await settingsCategory(page, 'Appearance');
    await settingsAction(page, 'defaults');
    await saved(page); await idle(page);
    assert.deepEqual(await read(), { enabled: true, birth: 1, death: 0.8 });
    return { edited, defaults: await read(), pausedPhysicsUnchanged: true };
  });

  await runCase("life sprites grow and settle then burst along the captured heading in six cached frames", async ({ page }) => {
    await ready(page); await page.keyboard.press("k"); await idle(page);
    const result = await page.evaluate(async () => {
      const { CanvasRenderer, LIFE_ANIMATION_FRAMES, BIRTH_ANIMATION_POSES } = await import("/renderer.js");
      const canvas = document.createElement("canvas"), renderer = new CanvasRenderer(canvas);
      renderer.resize({ width: 400, height: 300, dpr: 1 });
      const settings = { ...hayya.settings, showLifeAnimations: true, birthAnimationDuration: 1, deathAnimationDuration: 0.8,
        backgroundColor: "#000000", gridOpacity: 0, vignette: 0, glowRadius: 0, glowIntensity: 1,
        cellOpacity: 1, tailOpacity: 0, showNames: false, showCellBlobs: false, showBirthEchoes: false };
      const profile = { name: "high", tailPoints: 24, opacityBands: 8, mindmapHz: 15 };
      const sheet = document.createElement("canvas"); sheet.width = 1440; sheet.height = 1080;
      const sheetContext = sheet.getContext("2d"); sheetContext.fillStyle = "#100c16"; sheetContext.fillRect(0, 0, sheet.width, sheet.height);
      const cell = { id: 10, x: 200, y: 150, radius: 20, level: 1, angle: 0.2, alive: true, bornAt: 0,
        generation: 1, tail: [], memory: [] };
      const simulation = { cells: [cell], corpses: [], deathEvents: [], time: 0 };
      const source = JSON.stringify(cell);
      let serial = 0;
      const capture = (time, appearance = settings, measureFragments = false) => {
        simulation.time = time;
        const metrics = { ...renderer.render({ simulation, settings: appearance, profile, nowMs: serial++ * 1000 }) };
        const data = canvas.getContext("2d").getImageData(0, 0, 400, 300).data;
        let count = 0, sumX = 0, sumY = 0, hash = 2166136261, minX = 400, minY = 300, maxX = -1, maxY = -1;
        for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) {
          const i = (y * 400 + x) * 4;
          hash = Math.imul(hash ^ data[i], 16777619); hash = Math.imul(hash ^ data[i + 1], 16777619); hash = Math.imul(hash ^ data[i + 2], 16777619);
          if (data[i] || data[i + 1] || data[i + 2]) {
            count++; sumX += x + 0.5; sumY += y + 0.5;
            minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
          }
        }
        const fragmentAreas = [];
        if (measureFragments) {
          const mask = new Uint8Array(400 * 300), queue = new Int32Array(400 * 300);
          for (let i = 0; i < mask.length; i++) mask[i] = data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2] > 12 ? 1 : 0;
          for (let i = 0; i < mask.length; i++) if (mask[i]) {
            let start = 0, end = 1; queue[0] = i; mask[i] = 0;
            while (start < end) {
              const point = queue[start++], x = point % 400, y = Math.floor(point / 400);
              for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
                const nx = x + dx, ny = y + dy, next = ny * 400 + nx;
                if (nx >= 0 && nx < 400 && ny >= 0 && ny < 300 && mask[next]) { mask[next] = 0; queue[end++] = next; }
              }
            }
            if (end >= 2) fragmentAreas.push(end);
          }
        }
        return { count, width: count ? maxX - minX + 1 : 0, height: count ? maxY - minY + 1 : 0,
          center: count ? [sumX / count, sumY / count] : null, fragmentAreas, hash: hash >>> 0, metrics };
      };
      const tile = (row, frame, label) => {
        const x = frame * 240, y = row * 270;
        sheetContext.fillStyle = "#ddcce7"; sheetContext.font = "12px sans-serif";
        sheetContext.fillText(`${label} ${frame + 1}/6`, x + 10, y + 18);
        sheetContext.drawImage(canvas, 80, 30, 240, 240, x, y + 25, 240, 240);
      };
      const births = [];
      for (let frame = 0; frame < LIFE_ANIMATION_FRAMES; frame++) {
        births.push(capture((frame + 0.1) / LIFE_ANIMATION_FRAMES)); tile(0, frame, "Birth");
      }
      const normal = capture(1.1), frozen = capture(1.1);
      simulation.cells = [];
      const event = { id: 10, x: 200, y: 150, radius: 20, angle: 0, level: 1, diedAt: 0 };
      simulation.deathEvents = [event];
      const deathSource = JSON.stringify(event), deaths = [];
      for (let frame = 0; frame < LIFE_ANIMATION_FRAMES; frame++) {
        deaths.push(capture((frame + 0.1) * 0.8 / LIFE_ANIMATION_FRAMES)); tile(1, frame, "Death →");
      }
      const east = capture(0.4); event.angle = Math.PI / 2;
      const south = capture(0.4), deathFrozen = capture(0.4);
      for (let frame = 0; frame < LIFE_ANIMATION_FRAMES; frame++) { capture((frame + 0.1) * 0.8 / LIFE_ANIMATION_FRAMES); tile(2, frame, "Death ↓"); }
      const expired = capture(0.81), disabled = capture(0.4, { ...settings, showLifeAnimations: false });
      simulation.corpses = [{ ...event, tail: [] }];
      const residue = capture(1), oldCorpse = capture(1, { ...settings, showLifeAnimations: false });
      simulation.corpses = []; simulation.deathEvents = [{ ...event, radius: 7, angle: 0 }];
      const smallBurst = capture(0.4, settings, true);
      const variants = [];
      for (let id = 1; id <= 4; id++) {
        simulation.deathEvents[0].id = id;
        variants.push(capture(0.4, settings, true));
      }
      simulation.deathEvents = []; simulation.cells = [{ ...cell, radius: 7, bornAt: -10 }];
      const smallHead = capture(0.4);
      simulation.cells = [[150, 150], [250, 150], [200, 100], [200, 200]].map(([x, y], index) => ({
        ...cell, id: 20 + index, x, y, radius: 7, bornAt: -10,
      }));
      simulation.deathEvents = [{ ...event, radius: 7, angle: 0 }];
      for (let frame = 0; frame < LIFE_ANIMATION_FRAMES; frame++) {
        capture((frame + 0.1) * 0.8 / LIFE_ANIMATION_FRAMES); tile(3, frame, "Small-cell death");
      }
      const noMutation = JSON.stringify(cell) === source && JSON.stringify({ ...event, angle: 0 }) === deathSource;
      const preview = sheet.toDataURL("image/png"); renderer.dispose();
      return { frames: LIFE_ANIMATION_FRAMES, poses: BIRTH_ANIMATION_POSES, births, normal, frozen, deaths, east, south,
        deathFrozen, expired, disabled, residue, oldCorpse, smallBurst, smallHead, variants, noMutation, preview };
    });
    assert.equal(result.frames, 6); assert.equal(result.poses.length, 6);
    assert.ok(result.births[0].count > 0 && result.births[0].count < result.normal.count * 0.3);
    for (let i = 1; i < result.births.length; i++) assert.ok(result.births[i].count >= result.births[i - 1].count);
    assert.equal(result.births[5].hash, result.normal.hash, "the settled final birth frame must match an ordinary head exactly");
    assert.deepEqual(result.poses[5], { scale: 1, x: 0, y: 0 });
    assert.ok(result.poses.slice(0, 5).some(pose => pose.x || pose.y), "early frames must shake");
    assert.equal(result.normal.hash, result.frozen.hash); assert.equal(result.south.hash, result.deathFrozen.hash);
    assert.ok(result.deaths.slice(0, 4).every(frame => frame.count > 0));
    assert.ok(new Set(result.deaths.map(frame => frame.hash)).size >= 4);
    assert.ok(result.east.center[0] > 201 && result.south.center[1] > 151, "the burst must favor the captured forward direction");
    assert.ok(Math.abs((result.east.center[0] - 200) - (result.south.center[1] - 150)) < 2);
    assert.equal(result.expired.count, 0); assert.equal(result.disabled.count, 0);
    assert.ok(result.residue.count > 0 && result.oldCorpse.count > result.residue.count * 4, "a full dead head must not reappear after the burst");
    assert.ok(result.smallBurst.width >= 30 && result.smallBurst.width <= 50 && result.smallBurst.height >= 30 && result.smallBurst.height <= 50,
      "small-cell bursts must sit between the tiny and oversized versions");
    assert.ok(result.smallBurst.count > result.smallHead.count * 0.7, "small-cell bursts must remain visible");
    assert.equal(new Set(result.variants.map(variant => variant.hash)).size, 4, "deaths should not all use the same shape");
    for (const variant of result.variants) {
      assert.ok(variant.fragmentAreas.length >= 4);
      assert.ok(Math.max(...variant.fragmentAreas) / Math.min(...variant.fragmentAreas) >= 2, "fragment sizes must visibly vary");
    }
    assert.equal(result.smallBurst.metrics.mainDrawCalls - result.smallBurst.metrics.sceneGradientDraws, 2,
      "readable bursts still use just one image beyond the background and global scene gradient");
    assert.ok(result.smallBurst.metrics.lifeAtlasBytes <= 8 * 1024 * 1024);
    assert.equal(result.noMutation, true);
    const previewPath = resolve(dirname(reportPath), "life-sprites-preview.png");
    await writeFile(previewPath, Buffer.from(result.preview.split(",")[1], "base64"));
    delete result.preview;
    return { ...result, previewPath };
  });

  await runCase("hymod-core UI loads defaults and designer locks then restores both palettes on unload", async ({ page }) => {
    await ready(page); await hymodReady(page); await page.keyboard.press('k'); await idle(page);
    const baseline = await page.evaluate(async () => {
      await hayyaImportSettings(JSON.stringify({ ...hayya.settings, initialCells: 2, factionMode: false,
        minimumWalkableDesktop: 100, minimumWalkableMobile: 100, baseRadius: 11, baseSpeed: 31,
        colorMode: 'light', backgroundColor: '#120a1c', lightBackgroundColor: '#f9f2e7',
        islandColor: '#413047', lightIslandColor: '#bcafa0',
        levelColors: ['#8a40a0'], lightLevelColors: ['#804040'], factionColors: ['#65aaff'], lightFactionColors: ['#277daa'],
        showBirthEchoes: true, showLifeAnimations: true }));
      globalThis.__hymodEnvironment = hayya.simulation.environment;
      globalThis.__hymodRng = 0; const random = hayya.simulation.random;
      hayya.simulation.random = () => { __hymodRng++; return random(); };
      return { settings: hayya.settings, radius: hayya.simulation.cells.map(cell => cell.radius),
        ids: hayya.simulation.cells.map(cell => cell.id), time: hayya.simulation.time,
        canvas: [document.getElementById('scene').width, document.getElementById('scene').height] };
    });
    const archive = await hymodFixture(page, { options: { explosion: false, birthEcho: false } });
    await page.keyboard.press('s');
    await settingsCategory(page, 'Graphical mods');
    await page.locator('#mod-file').setInputFiles({ name: 'test-world.hymod', mimeType: 'application/zip', buffer: Buffer.from(archive) });
    await hymodReady(page, 'hymod-fixture');
    const loaded = await page.evaluate(() => ({ mod: hayya.mod, settings: hayya.settings,
      radius: hayya.simulation.cells.map(cell => cell.radius), natural: hayya.simulation.cells.map(cell => cell.naturalRadius),
      ids: hayya.simulation.cells.map(cell => cell.id), time: hayya.simulation.time,
      sameEnvironment: hayya.simulation.environment === __hymodEnvironment, rng: __hymodRng,
      canvas: [document.getElementById('scene').width, document.getElementById('scene').height] }));
    assert.equal(loaded.mod.active, true); assert.equal(loaded.mod.options.orientation, 'left-right');
    assert.equal(loaded.mod.options.explosion, false); assert.equal(loaded.mod.options.birthEcho, false);
    assert.equal(loaded.settings.baseSpeed, 73); assert.equal(loaded.settings.baseRadius, 11);
    assert.equal(loaded.settings.showBirthEchoes, false);
    assert.equal(loaded.settings.colorMode, 'light'); assert.deepEqual(loaded.radius, baseline.radius);
    assert.deepEqual(loaded.radius, loaded.natural); assert.deepEqual(loaded.ids, baseline.ids);
    assert.equal(loaded.time, baseline.time); assert.equal(loaded.sameEnvironment, true);
    assert.equal(loaded.rng, 0); assert.deepEqual(loaded.canvas, baseline.canvas);
    await settingsCategory(page, 'Appearance');
    assert.equal(await page.locator('#setting-showBirthEchoes').isDisabled(), true);
    await page.evaluate(() => hayyaImportSettings(JSON.stringify({ ...hayya.settings, baseSpeed: 81, showBirthEchoes: true })));
    assert.equal(await page.evaluate(() => hayya.settings.showBirthEchoes), false, 'settings imports cannot override a designer prohibition');
    await page.evaluate(() => { globalThis.HayyaNative = { exportSettings(json) { globalThis.__hymodExport = JSON.parse(json); } }; });
    await settingsAction(page, 'export-settings');
    assert.equal(await page.evaluate(() => __hymodExport.settings.lightBackgroundColor), '#f9f2e7');
    assert.equal(await page.evaluate(() => __hymodExport.settings.backgroundColor), '#120a1c');
    await ready(page); await hymodReady(page, 'hymod-fixture'); await page.keyboard.press('k'); await idle(page);
    assert.equal(await page.evaluate(() => hayya.settings.baseSpeed), 81, 'restoring an installed mod must retain later user edits');
    await page.keyboard.press('s'); await settingsCategory(page, 'Graphical mods');
    await page.locator('#mod-unload').click(); await hymodReady(page);
    // Mod disposal is synchronous, but this diagnostic is a snapshot of the
    // last submitted frame. Wait for the paused scene's invalidation frame
    // before asserting its final resource accounting.
    await page.waitForFunction(() => !hayya.mod.active && hayya.performance.renderer.modBytes === 0);
    const unloaded = await page.evaluate(() => ({ mod: hayya.mod, settings: hayya.settings, bytes: hayya.performance.renderer.modBytes }));
    assert.equal(unloaded.mod.active, false); assert.deepEqual(unloaded.settings, baseline.settings);
    assert.equal(unloaded.bytes, 0);
    await ready(page); await hymodReady(page);
    assert.equal(await page.evaluate(() => hayya.mod.active), false, 'unload must clear the persisted archive');
    return { loaded: { id: loaded.mod.id, radius: loaded.radius, pixelBytes: loaded.mod.pixelBytes,
      geometryAndRngPreserved: true, designerLocks: true }, editsSurvivedReload: true, palettesRestored: true, unloadedBytes: unloaded.bytes };
  });

  await runCase("hymod-core sprites preserve radius mask alpha orientation and warm caches", async ({ page }) => {
    await ready(page); await hymodReady(page); await page.keyboard.press('k'); await idle(page);
    const fixtures = {
      plain: await hymodFixture(page, { sourceSide: 640 }),
      masked: await hymodFixture(page, { mask: true, tail: true, sourceSide: 640 }),
      full: await hymodFixture(page, { orientation: 'full' }),
      opaque: await hymodFixture(page, { opaque: true }),
      disabled: await hymodFixture(page, { options: { explosion: false, birthEcho: false } }),
    };
    const result = await page.evaluate(async fixtures => {
      const [{ CanvasRenderer }, { prepareModArchive }, { Simulation }, { normalizeSettings }, { QUALITY_PROFILES }, { generateEnvironment }] = await Promise.all([
        import('/renderer.js'), import('/mods.js'), import('/sim.js'), import('/settings.js'), import('/quality.js'), import('/environment.js')]);
      const mods = {};
      for (const [key, bytes] of Object.entries(fixtures)) mods[key] = await prepareModArchive(Uint8Array.from(bytes));
      const canvas = document.createElement('canvas'), renderer = new CanvasRenderer(canvas);
      renderer.resize({ width: 400, height: 300, dpr: 1 });
      let settings = normalizeSettings({ initialCells: 1, maxCells: 20, minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
        baseRadius: 20, radiusGrowth: 1, cellOpacity: 1, showNames: false, showBirthEchoes: true, showLifeAnimations: false,
        gridOpacity: 0, vignette: 0, glowIntensity: 0, factionMode: false, factionCount: 2 });
      const sim = new Simulation(400, 300, settings, () => 0.5);
      sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
      const cell = sim.addCell({ level: 10, x: 100, y: 100, angle: 0 }); cell.bornAt = -100;
      cell.tail = [{ x: 100, y: 100 }, { x: 80, y: 100 }, { x: 60, y: 100 }, { x: 40, y: 100 }];
      const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;
      sim.environment = new Environment(400, 300, [{ kind: 'island', centerX: 0.75, centerY: 0.6,
        spanX: 0.3, spanY: 0.4, area: 0.12, physicalAspect: 1, points: [
        { x: 0.6, y: 0.4 }, { x: 0.9, y: 0.4 }, { x: 0.9, y: 0.8 }, { x: 0.6, y: 0.8 } ] }], 80);
      const pixel = (x, y) => Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data);
      let serial = 0;
      const draw = () => ({ ...renderer.render({ simulation: sim, settings, profile: QUALITY_PROFILES.high, nowMs: serial++ * 20 }) });
      renderer.setMod(mods.plain); const first = draw();
      const right = { left: pixel(90, 100), right: pixel(110, 100), corner: pixel(82, 82) };
      cell.angle = Math.PI; draw();
      const left = { left: pixel(90, 100), right: pixel(110, 100) };
      cell.angle = Math.PI / 2; draw();
      const horizontal = { left: pixel(90, 100), right: pixel(110, 100) };
      const terrain = { grass: pixel(30, 220), earth: pixel(310, 180) };
      renderer.setMod(mods.full); draw();
      const full = { top: pixel(100, 90), bottom: pixel(100, 110) };
      cell.angle = 0; renderer.setMod(mods.opaque); draw(); const opaqueCorner = pixel(82, 82);
      settings = normalizeSettings({ ...settings, factionMode: true, factionColors: ['#ff0000', '#00ff00'] });
      cell.factionId = 0;
      renderer.setMod(mods.plain); draw(); const wholeTint = pixel(110, 100);
      renderer.setMod(mods.masked); draw(); const maskedTint = pixel(110, 100), firstTail = { ...renderer.diagnostics };
      let warmReads = 0;
      const contexts = [CanvasRenderingContext2D.prototype];
      if (globalThis.OffscreenCanvasRenderingContext2D) contexts.push(OffscreenCanvasRenderingContext2D.prototype);
      const originals = contexts.map(prototype => prototype.getImageData);
      contexts.forEach((prototype, i) => { prototype.getImageData = function(...args) { warmReads++; return originals[i].apply(this, args); }; });
      let warm;
      try { warm = draw(); draw(); } finally { contexts.forEach((prototype, i) => { prototype.getImageData = originals[i]; }); }
      settings = normalizeSettings({ ...settings, showLifeAnimations: true, birthAnimationDuration: 1, deathAnimationDuration: 1 });
      sim.time = 10; cell.bornAt = 9.75; const birth = draw();
      sim.cells = []; sim.deathEvents.push({ id: 123, x: 100, y: 100, level: 10, factionId: 0, radius: 20, angle: 0, diedAt: 9.75 });
      const death = draw();
      renderer.setMod(mods.disabled);
      sim.birthEchoes.push({ id: 123, x: 100, y: 100, level: 10, childLevel: 10, radius: 20, bornAt: 9.75, factionId: 0 });
      const prohibited = draw();
      const fallback = mods.plain.levels.every(level => level.image === mods.plain.levels[0].image);
      const dimensions = [mods.plain.levels[0].image.width, mods.plain.levels[0].image.height];
      const radius = cell.radius;
      renderer.setMod(null); const unloaded = draw(); renderer.dispose();
      for (const mod of Object.values(mods)) mod.dispose();
      return { right, left, horizontal, full, opaqueCorner, terrain, wholeTint, maskedTint,
        first: { borderTriangles: first.modBorderTriangles, environmentBuilds: first.environmentBuilds },
        firstTail: { tailBuilds: firstTail.modTailBuilds, modBytes: firstTail.modBytes },
        warm: { reads: warmReads, spriteBuilds: warm.modSpriteBuilds, tailBuilds: warm.modTailBuilds,
          borderTriangles: warm.modBorderTriangles, backgroundBuilds: warm.environmentBuilds },
        birth: birth.birthAnimations, death: death.deathAnimations, prohibited: { deaths: prohibited.deathAnimations, echoes: prohibited.birthEchoes },
        fallback, dimensions, radius, unloadedBytes: unloaded.modBytes };
    }, fixtures);
    const blue = pixel => pixel[2] > pixel[0] + 60 && pixel[2] > pixel[1] + 40;
    const gold = pixel => pixel[0] > 170 && pixel[1] > 120 && pixel[2] < 80;
    assert.ok(gold(result.right.left) && blue(result.right.right));
    assert.ok(blue(result.left.left) && gold(result.left.right));
    assert.ok(gold(result.horizontal.left) && blue(result.horizontal.right), 'left/right orientation must not rotate vertically');
    assert.ok(gold(result.full.top) && blue(result.full.bottom), 'full orientation must rotate with the actual heading');
    assert.ok(result.right.corner[1] > result.right.corner[2], 'transparent corners must reveal grass');
    assert.ok(result.opaqueCorner[2] > result.opaqueCorner[1] + 15, 'opaque images must retain their background');
    assert.ok(result.terrain.grass[1] > result.terrain.grass[0]);
    assert.ok(result.terrain.earth[0] > result.terrain.earth[1], `terrain filler must cover the island: ${JSON.stringify(result.terrain)}`);
    assert.ok(result.first.borderTriangles > 0 && result.first.environmentBuilds === 1);
    assert.ok(blue(result.maskedTint), 'black mask pixels preserve the body hue');
    assert.ok(!blue(result.wholeTint), 'without a mask the whole design is hue shifted');
    assert.equal(result.radius, 20); assert.deepEqual(result.dimensions, [192, 192]); assert.equal(result.fallback, true);
    assert.ok(result.firstTail.tailBuilds > 0 && result.firstTail.modBytes > 0);
    assert.deepEqual(result.warm, { reads: 0, spriteBuilds: 0, tailBuilds: 0, borderTriangles: 0, backgroundBuilds: 0 });
    assert.ok(result.birth > 0 && result.death > 0);
    assert.deepEqual(result.prohibited, { deaths: 0, echoes: 0 }); assert.equal(result.unloadedBytes, 0);
    return result;
  });

  await runCase("hymod-sheets tile weights and movement chase flee attack frames preserve pixels and warm caches", async ({ page }) => {
    await ready(page); await hymodReady(page); await page.keyboard.press('k'); await idle(page);
    const result = await page.evaluate(async () => {
      const [{ CanvasRenderer }, { prepareModArchive }, { Simulation }, { normalizeSettings }, { QUALITY_PROFILES }, { generateEnvironment }, { zipSync, strToU8 }] = await Promise.all([
        import('/renderer.js'), import('/mods.js'), import('/sim.js'), import('/settings.js'), import('/quality.js'), import('/environment.js'), import('/vendor/fflate-0.8.2.js')]);
      const files = {}, colors = ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#00ffff', '#ff00ff'];
      const image = (name, width, height, paint) => {
        const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
        paint(canvas.getContext('2d'));
        files[name] = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
      };
      image('tiles.png', 48, 32, ctx => colors.forEach((color, i) => {
        ctx.fillStyle = color; ctx.fillRect(i % 3 * 16, Math.floor(i / 3) * 16, 16, 16);
      }));
      const bodyColors = [['#ff0000', '#ffff00'], ['#00ff00', '#00ffff'], ['#0000ff', '#ff00ff'], ['#ff8000', '#ffffff']];
      image('body.png', 48, 64, ctx => bodyColors.forEach((row, y) => row.forEach((color, x) => {
        ctx.fillStyle = color; ctx.fillRect(x * 16 + 2, y * 16 + 2, 12, 12);
      })));
      image('mask.png', 48, 64, ctx => {
        ctx.fillStyle = '#000'; ctx.fillRect(0, 0, 48, 64);
        for (let y = 0; y < 4; y++) for (let x = 0; x < 2; x++) {
          ctx.fillStyle = '#fff'; ctx.fillRect(x * 16 + (x ? 0 : 8), y * 16, 8, 16);
        }
      });
      image('fixed.png', 16, 16, ctx => { ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, 16, 16); });
      const manifest = {
        format: 'hayya-mod', formatVersion: 3, id: 'sheet-world', name: 'Sheet world',
        assets: { terrain: {
          filler: { image: 'tiles.png', columns: 3, rows: 2, weights: [0, 0, 0, 0, 1, 0] },
          playground: { image: 'tiles.png', columns: 3, rows: 2, weights: [0, 0, 1, 0, 0, 0] },
        }, cells: [{ level: 1, image: 'body.png', mask: 'mask.png', columns: 3, rows: 4, frames: 2,
          chase_line: 1, chase_frames: 2, flee_line: 2, flee_frames: 2, attack_line: 3, attack_frames: 2 }] },
        options: { tileSize: 16, orientation: 'left-right', factionBaseHue: 0 },
      };
      const archive = source => zipSync({ ...files, 'mod.json': strToU8(JSON.stringify(source)) }, { level: 0 });
      const imported = await hayyaImportMod(archive(manifest), 'sheet-world.hymod');
      const importedId = hayya.mod.id;
      const mod = await prepareModArchive(archive(manifest));
      const uniformSource = structuredClone(manifest);
      delete uniformSource.assets.terrain.playground.weights;
      const uniform = await prepareModArchive(archive(uniformSource));
      const fallbackSource = structuredClone(manifest);
      fallbackSource.assets.cells = [{ level: 1, image: 'fixed.png' }];
      const fallback = await prepareModArchive(archive(fallbackSource));
      const movementSource = structuredClone(manifest);
      for (const key of ['chase_line', 'chase_frames', 'flee_line', 'flee_frames', 'attack_line', 'attack_frames']) delete movementSource.assets.cells[0][key];
      const movementOnly = await prepareModArchive(archive(movementSource));
      const canvas = document.createElement('canvas'), renderer = new CanvasRenderer(canvas);
      renderer.resize({ width: 400, height: 300, dpr: 1 });
      let settings = normalizeSettings({ initialCells: 1, maxCells: 20, minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
        baseRadius: 20, radiusGrowth: 1, cellOpacity: 1, showNames: false, showBirthEchoes: false, showLifeAnimations: false,
        gridOpacity: 0, vignette: 0, glowIntensity: 0, showCellBlobs: false, tailOpacity: 0,
        walkableInnerShadow: 0, terrainInnerShadow: 0, sceneGradient: 0, islandOpacity: 1,
        factionMode: false, factionCount: 2, factionColors: ['#00ff00', '#ff0000'] });
      const sim = new Simulation(400, 300, settings, () => 0.5);
      sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
      const cell = sim.addCell({ level: 1, factionId: 0, x: 100, y: 100, angle: 0 }); cell.bornAt = -100;
      const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;
      sim.environment = new Environment(400, 300, [{ kind: 'island', centerX: 0.75, centerY: 0.6,
        spanX: 0.3, spanY: 0.4, area: 0.12, physicalAspect: 1, points: [
        { x: 0.6, y: 0.4 }, { x: 0.9, y: 0.4 }, { x: 0.9, y: 0.8 }, { x: 0.6, y: 0.8 } ] }], 80);
      let randomDraws = 0, serial = 0; sim.random = () => { randomDraws++; return 0.5; };
      const pixel = (x, y) => Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data);
      const draw = time => { sim.time = time; return { ...renderer.render({ simulation: sim, settings, profile: QUALITY_PROFILES.high, nowMs: serial++ * 20 }) }; };
      renderer.setMod(mod); cell.state = 'wandering'; draw(0);
      const terrain = { playground: pixel(30, 220), filler: pixel(310, 180) }, frames = [pixel(100, 100)];
      draw(0.125); frames.push(pixel(100, 100)); draw(0.25); frames.push(pixel(100, 100));
      cell.state = 'chasing'; draw(0); frames.push(pixel(100, 100)); draw(0.125); frames.push(pixel(100, 100));
      cell.state = 'fleeing'; draw(0); frames.push(pixel(100, 100)); draw(0.125); frames.push(pixel(100, 100));
      cell.state = 'chasing'; cell.attackedAt = 1; draw(1); frames.push(pixel(100, 100));
      draw(1.125); frames.push(pixel(100, 100)); draw(1.25); frames.push(pixel(100, 100));
      const paused = pixel(100, 100); draw(1.25); const pausedAgain = pixel(100, 100);
      settings = normalizeSettings({ ...settings, factionMode: true });
      renderer.invalidateAppearance(settings); cell.factionId = 0; cell.state = 'wandering'; delete cell.attackedAt;
      draw(0); const maskFirst = [pixel(93, 100), pixel(107, 100)];
      draw(0.125); const maskSecond = [pixel(93, 100), pixel(107, 100)];
      let warmReads = 0;
      const prototypes = [CanvasRenderingContext2D.prototype];
      if (globalThis.OffscreenCanvasRenderingContext2D) prototypes.push(OffscreenCanvasRenderingContext2D.prototype);
      const originals = prototypes.map(prototype => prototype.getImageData);
      prototypes.forEach((prototype, i) => { prototype.getImageData = function(...args) { warmReads++; return originals[i].apply(this, args); }; });
      let warm;
      try { warm = draw(0.25); draw(0.375); } finally { prototypes.forEach((prototype, i) => { prototype.getImageData = originals[i]; }); }
      settings = normalizeSettings({ ...settings, factionMode: false }); renderer.invalidateAppearance(settings);
      renderer.setMod(movementOnly); cell.state = 'chasing'; draw(0.125); const missingChase = pixel(100, 100);
      renderer.setMod(fallback); draw(0); const fixed = pixel(100, 100); draw(0.125); const fixedAgain = pixel(100, 100);
      renderer.setMod(uniform); draw(0);
      const sampleTiles = () => Array.from({ length: 96 }, (_, i) => pixel(i % 16 * 16 + 8, Math.floor(i / 16) * 16 + 8).join(','));
      const tiles = sampleTiles(); renderer.invalidateAppearance(settings); draw(0); const rebuiltTiles = sampleTiles();
      const sourceDimensions = [mod.levels[0].image.width, mod.levels[0].image.height];
      renderer.dispose(); for (const item of [mod, uniform, fallback, movementOnly]) item.dispose();
      return { imported, importedId, terrain, frames, paused, pausedAgain, maskFirst, maskSecond, missingChase, fixed, fixedAgain,
        warm: { reads: warmReads, spriteBuilds: warm.modSpriteBuilds, backgroundBuilds: warm.environmentBuilds },
        tiles, rebuiltTiles, randomDraws, sourceDimensions };
    });
    assert.equal(result.imported, true); assert.equal(result.importedId, 'sheet-world');
    assert.deepEqual(result.terrain, { playground: [0, 0, 255, 255], filler: [0, 255, 255, 255] });
    assert.deepEqual(result.frames, [
      [255, 0, 0, 255], [255, 255, 0, 255], [255, 0, 0, 255],
      [0, 255, 0, 255], [0, 255, 255, 255], [0, 0, 255, 255], [255, 0, 255, 255],
      [255, 128, 0, 255], [255, 255, 255, 255], [0, 255, 0, 255],
    ]);
    assert.deepEqual(result.pausedAgain, result.paused, 'scene-time playback stays frozen while paused');
    assert.ok(result.maskFirst[0][0] > result.maskFirst[0][1] + 80, 'first-frame black mask preserves red');
    assert.ok(result.maskFirst[1][1] > result.maskFirst[1][0], `first-frame white mask tints the right half: ${JSON.stringify(result.maskFirst)}`);
    assert.ok(result.maskSecond[1][0] > 150 && result.maskSecond[1][1] > 150 && result.maskSecond[1][2] < 20,
      'second-frame black mask preserves the yellow right half');
    assert.notDeepEqual(result.maskSecond[0], result.maskSecond[1], 'the sheet mask follows the selected frame');
    assert.deepEqual(result.missingChase, [255, 255, 0, 255]);
    assert.deepEqual(result.fixed, [255, 0, 0, 255]); assert.deepEqual(result.fixedAgain, result.fixed);
    assert.deepEqual(result.warm, { reads: 0, spriteBuilds: 0, backgroundBuilds: 0 });
    assert.equal(new Set(result.tiles).size, 6, 'unweighted tiles sample the complete row-major sheet');
    assert.deepEqual(result.rebuiltTiles, result.tiles, 'background invalidation retains the random arrangement');
    assert.equal(result.randomDraws, 0, 'visual choices never consume simulation randomness');
    assert.deepEqual(result.sourceDimensions, [192, 192]);
    return result;
  });

  await runCase("hymod-core rejects damaged future and oversized archives and validates native chunks atomically", async ({ page }) => {
    await ready(page); await hymodReady(page); await page.keyboard.press('k'); await idle(page);
    const baseline = await hymodFixture(page, { id: 'hymod-original' });
    const replacement = await hymodFixture(page, { id: 'hymod-native', paddingBytes: 131072 });
    const future = await hymodFixture(page, { id: 'hymod-future', formatVersion: 99 });
    assert.equal(await page.evaluate(bytes => hayyaImportMod(Uint8Array.from(bytes), 'original.hymod'), baseline), true);
    const failures = await page.evaluate(async ({ future, baseline }) => {
      const oversized = Uint8Array.from(baseline), view = new DataView(oversized.buffer);
      const directory = view.getUint32(oversized.length - 22 + 16, true);
      view.setUint32(directory + 24, 16 * 1024 * 1024 + 1, true);
      const results = [];
      for (const bytes of [new Uint8Array([1, 2, 3]), Uint8Array.from(future), oversized]) {
        results.push(await hayyaImportMod(bytes, 'invalid.hymod'));
        if (hayya.mod.id !== 'hymod-original' || hayya.mod.busy) throw Error('Rejected import changed the current mod.');
      }
      return results;
    }, { future, baseline });
    assert.deepEqual(failures, [false, false, false]);
    const handshake = await page.evaluate(bytes => {
      const encoded = value => { let text = ''; for (const byte of value) text += String.fromCharCode(byte); return btoa(text); };
      const archive = Uint8Array.from(bytes);
      const emptyId = hayyaBeginModImport({ id: '', name: 'empty-id.hymod', size: archive.length });
      if (emptyId) hayyaAbortModImport('', 'Invalid empty transfer id');
      const oversized = hayyaBeginModImport({ id: 'oversized', name: 'too-big.hymod', size: 32 * 1024 * 1024 + 1 });
      const started = hayyaBeginModImport({ id: 'aborted', name: 'partial.hymod', size: archive.length });
      const second = hayyaBeginModImport({ id: 'parallel', name: 'parallel.hymod', size: archive.length });
      const wrongId = hayyaAppendModImport('wrong', encoded(archive.subarray(0, 32)));
      const partial = hayyaAppendModImport('aborted', encoded(archive.subarray(0, 32)));
      hayyaAbortModImport('aborted', 'Deliberate transfer cancellation');
      const unchanged = hayya.mod.id;
      const invalidStarted = hayyaBeginModImport({ id: 'invalid', name: 'invalid-base64.hymod', size: archive.length });
      const invalidChunk = hayyaAppendModImport('invalid', '%%%invalid-base64%%%');
      const native = hayyaBeginModImport({ id: 'native', name: 'native.hymod', size: archive.length });
      let chunks = 0, accepted = true;
      for (let offset = 0; offset < archive.length; offset += 65536) {
        accepted &&= hayyaAppendModImport('native', encoded(archive.subarray(offset, offset + 65536))); chunks++;
      }
      const finished = hayyaFinishModImport('native');
      return { emptyId, oversized, started, second, wrongId, partial, unchanged, invalidStarted, invalidChunk, native, chunks, accepted, finished };
    }, replacement);
    assert.equal(handshake.emptyId, false); assert.equal(handshake.oversized, false);
    assert.equal(handshake.started, true); assert.equal(handshake.second, false);
    assert.equal(handshake.wrongId, false); assert.equal(handshake.partial, true); assert.equal(handshake.unchanged, 'hymod-original');
    assert.equal(handshake.invalidStarted, true); assert.equal(handshake.invalidChunk, false);
    assert.equal(handshake.native, true); assert.equal(handshake.accepted, true); assert.equal(handshake.finished, true);
    assert.ok(handshake.chunks >= 3, 'native transfer must exercise multiple independently acknowledged chunks');
    await hymodReady(page, 'hymod-native');
    assert.equal(await page.evaluate(() => hayya.mod.active), true);
    assert.equal(await page.evaluate(() => hayyaUnloadMod()), true); await hymodReady(page);
    return { rejectedArchives: failures.length, priorModPreserved: true, native: handshake, unload: true };
  });

  await runCase("hymod manually imported fantasy archive supplies ten designs and renders normal faction and 300-cell scenes", async ({ page }) => {
    await ready(page); await hymodReady(page); await page.keyboard.press('k'); await idle(page);
    await page.keyboard.press('s'); await settingsCategory(page, 'Graphical mods');
    assert.equal(await page.locator('#mod-example, #mod-example-reef').count(), 0, 'mods are opened manually');
    const archive = await standaloneModBase64('field-to-crown');
    await page.locator('#mod-file').setInputFiles({ name: 'field-to-crown.hymod', mimeType: 'application/zip', buffer: Buffer.from(archive, 'base64') });
    await hymodReady(page, 'field-to-crown');
    const manifest = await page.evaluate(async bytes => {
      const { parseModArchive } = await import('/mods.js');
      globalThis.__fantasyArchive = Uint8Array.from(atob(bytes), character => character.charCodeAt(0));
      return parseModArchive(Uint8Array.from(__fantasyArchive)).manifest;
    }, archive);
    assert.equal(manifest.assets.cells.length, 10);
    assert.deepEqual(manifest.assets.cells.map(cell => cell.level), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.ok(manifest.assets.cells.every(cell => !cell.tail && !cell.mask));
    assert.equal(manifest.options.orientation, 'left-right');
    const fixture = async factionMode => {
      await page.evaluate(async factionMode => {
        await hayyaImportSettings(JSON.stringify({ ...hayya.settings, factionMode, factionCount: 2, initialCells: 1,
          minimumWalkableDesktop: 100, minimumWalkableMobile: 100, maxCells: 400, baseRadius: 14, radiusGrowth: 1.13,
          showNames: false, showBirthEchoes: false, autoRestart: false }));
        const sim = hayya.simulation;
        sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
        for (let factionId = 0; factionId < (factionMode ? 2 : 1); factionId++) for (let index = 0; index < 10; index++) {
          const cell = sim.addCell({ level: index + 1, factionId,
            x: sim.width * (factionMode ? 0.08 + index * 0.093 : 0.1 + index % 5 * 0.2),
            y: sim.height * (factionMode ? 0.3 + factionId * 0.42 : 0.3 + Math.floor(index / 5) * 0.4),
            angle: index % 2 ? Math.PI : 0 });
          cell.bornAt = sim.time - 10; cell.tail.clear();
        }
        const { generateEnvironment } = await import('/environment.js');
        const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;
        const definitions = [
          { kind: 'border', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.035 }, { x: 0.5, y: 0.065 }, { x: 0, y: 0.03 }] },
          { kind: 'border', points: [{ x: 0, y: 0.97 }, { x: 0.6, y: 0.94 }, { x: 1, y: 0.965 }, { x: 1, y: 1 }, { x: 0, y: 1 }] },
          { kind: 'island', points: [{ x: 0.34, y: 0.45 }, { x: 0.39, y: 0.41 }, { x: 0.46, y: 0.44 }, { x: 0.5, y: 0.41 },
            { x: 0.59, y: 0.46 }, { x: 0.62, y: 0.54 }, { x: 0.52, y: 0.57 }, { x: 0.48, y: 0.53 }, { x: 0.37, y: 0.55 }] },
        ].map(definition => {
          if (definition.kind !== 'island') return definition;
          const xs = definition.points.map(point => point.x), ys = definition.points.map(point => point.y);
          const spanX = Math.max(...xs) - Math.min(...xs), spanY = Math.max(...ys) - Math.min(...ys);
          let area = 0;
          for (let i = 0; i < definition.points.length; i++) {
            const a = definition.points[i], b = definition.points[(i + 1) % definition.points.length]; area += a.x * b.y - b.x * a.y;
          }
          return { ...definition, spanX, spanY, centerX: (Math.min(...xs) + Math.max(...xs)) / 2,
            centerY: (Math.min(...ys) + Math.max(...ys)) / 2, area: Math.abs(area) / 2,
            physicalAspect: spanX * sim.width / (spanY * sim.height) };
        });
        sim.environment = new Environment(sim.width, sim.height, definitions, 80);
        sim.boundaries = [sim.rectangle, sim.environment];
        dispatchEvent(new Event('resize'));
      }, factionMode);
      if (await page.locator('#settings-dialog').evaluate(dialog => dialog.open))
        await closeSettings(page);
      await idle(page);
    };
    await fixture(false);
    await page.screenshot({ path: resolve(dirname(reportPath), 'hymod-fantasy-normal.png') });
    await fixture(true);
    await page.screenshot({ path: resolve(dirname(reportPath), 'hymod-fantasy-factions.png') });
    const rendered = await page.evaluate(async () => {
      const [{ prepareModArchive }, { CanvasRenderer }, { QUALITY_PROFILES }] = await Promise.all([
        import('/mods.js'), import('/renderer.js'), import('/quality.js')]);
      const mod = await prepareModArchive(Uint8Array.from(__fantasyArchive));
      const canvas = document.createElement('canvas'), renderer = new CanvasRenderer(canvas);
      renderer.resize({ width: 1200, height: 720, dpr: 1 }); renderer.setMod(mod);
      const source = hayya.simulation.cells[0], cells = Array.from({ length: 300 }, (_, i) => ({ ...source,
        id: i + 1, level: i % 10 + 1, factionId: i % 2, x: 35 + i % 25 * 46, y: 70 + Math.floor(i / 25) * 48,
        radius: 6 + i % 10 * 0.6, angle: i % 2 ? Math.PI : 0, bornAt: -100 }));
      const simulation = { cells, corpses: [], deathEvents: [], birthEchoes: [], time: 10, environment: null };
      const settings = { ...hayya.settings, showNames: false, showBirthEchoes: false, vignette: 0, gridOpacity: 0 };
      renderer.render({ simulation, settings, profile: QUALITY_PROFILES.high, nowMs: 0 });
      const samples = [];
      let metrics;
      for (let i = 1; i <= 5; i++) {
        const start = performance.now();
        metrics = { ...renderer.render({ simulation, settings, profile: QUALITY_PROFILES.high, nowMs: i * 20 }) };
        samples.push(performance.now() - start);
      }
      const result = { cells: cells.length, modDrawCalls: metrics.modDrawCalls, mainDrawCalls: metrics.mainDrawCalls,
        spriteBuilds: metrics.modSpriteBuilds, backgroundBuilds: metrics.environmentBuilds,
        modBytes: metrics.modBytes, rendererCpuSamplesMs: samples, scope: 'Five warm render submissions; no physics, frame pacing or native FPS acceptance.' };
      renderer.dispose(); mod.dispose(); return result;
    });
    assert.equal(rendered.cells, 300); assert.equal(rendered.modDrawCalls, 300);
    assert.ok(rendered.mainDrawCalls <= 305); assert.equal(rendered.spriteBuilds, 0); assert.equal(rendered.backgroundBuilds, 0);
    assert.ok(rendered.modBytes > 0 && rendered.modBytes <= 64 * 1024 * 1024);
    return { id: manifest.id, levels: manifest.assets.cells.length, noMasksOrTails: true, orientation: manifest.options.orientation, rendered };
  }, { viewport: { width: 1440, height: 900 }, modFixtures: ['field-to-crown'] });

  await runCase("coral manual file import loads ten three-frame fish and random terrain sheets and restores the prior theme on unload", async ({ page }) => {
    await ready(page); await hymodReady(page); await page.keyboard.press('k'); await idle(page);
    const before = await page.evaluate(async () => {
      await hayyaImportSettings(JSON.stringify({ ...hayya.settings, colorMode: 'light', backgroundColor: '#171121',
        lightBackgroundColor: '#f5f0dc', levelColors: ['#bb4499'], lightLevelColors: ['#684990'],
        factionColors: ['#82bbff', '#ffaa66'], lightFactionColors: ['#326a91', '#a45336'],
        cellOpacity: 0.65, tailOpacity: 0.4, initialCells: 2, factionMode: false, autoRestart: false }));
      return hayya.settings;
    });
    await page.keyboard.press('s'); await settingsCategory(page, 'Graphical mods');
    const archive = await standaloneModBase64('coral-drift'), legacyArchive = await standaloneModBase64('field-to-crown');
    await page.locator('#mod-file').setInputFiles({ name: 'coral-drift.hymod', mimeType: 'application/zip', buffer: Buffer.from(archive, 'base64') });
    await hymodReady(page, 'coral-drift');
    const loaded = await page.evaluate(async ({ archive, legacyArchive }) => {
      const { parseModArchive } = await import('/mods.js');
      globalThis.__coralArchive = Uint8Array.from(atob(archive), character => character.charCodeAt(0));
      const manifest = parseModArchive(Uint8Array.from(__coralArchive)).manifest;
      const oldManifest = parseModArchive(Uint8Array.from(atob(legacyArchive), character => character.charCodeAt(0))).manifest;
      return { manifest, oldManifest, settings: hayya.settings, mod: hayya.mod, designerOptionsFrozen: Object.isFrozen(manifest.options) };
    }, { archive, legacyArchive });
    assert.equal(loaded.manifest.assets.cells.length, 10);
    assert.equal(loaded.manifest.migratedFrom, 3, 'animated fish and terrain sheets declare format3');
    assert.deepEqual(loaded.manifest.assets.cells.map(cell => cell.level), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.ok(loaded.manifest.assets.cells.every(cell => cell.image && !cell.tail && !cell.mask
      && cell.frames === 3 && cell.columns === 3 && cell.rows === 1
      && !['chase_line', 'chase_frames', 'flee_line', 'flee_frames', 'attack_line', 'attack_frames'].some(key => key in cell)));
    assert.equal(loaded.mod.options.tileSize, 512); assert.equal(loaded.mod.options.orientation, 'full');
    assert.equal(loaded.mod.options.borderWidth, 0); assert.equal(loaded.manifest.assets.terrain.border, null);
    assert.equal(loaded.settings.baseRadius, 24);
    for (const role of ['filler', 'playground']) {
      const surface = loaded.manifest.assets.terrain[role];
      assert.equal(surface.columns, 2); assert.equal(surface.rows, 2); assert.equal(surface.weights.length, 4);
    }
    assert.equal(loaded.mod.options.birthEcho, false); assert.equal(loaded.mod.options.explosion, true);
    assert.equal(loaded.designerOptionsFrozen, true);
    assert.equal(loaded.settings.cellOpacity, 1);
    for (const key of ['baseRadius', 'radiusGrowth', 'tailOpacity'])
      assert.equal(loaded.settings[key], loaded.manifest.settings[key], `${key} must use the imported fish default`);
    assert.equal(loaded.oldManifest.options.tailProfile, 'trail', 'legacy graphical mods retain their original tail behavior');
    assert.equal(loaded.oldManifest.migratedFrom, 1, 'the earlier fantasy mod remains a version1 archive');
    assert.ok(loaded.oldManifest.assets.cells.every(cell => !cell.tail));
    assert.equal(await page.locator('#mod-status').evaluate(element => /Coral Drift/.test(element.textContent)), true);
    const fixture = async (factionMode, mobile = false) => {
      await page.evaluate(async ({ factionMode, mobile }) => {
        await hayyaImportSettings(JSON.stringify({ ...hayya.settings, factionMode, factionCount: 2, initialCells: 1,
          minimumWalkableDesktop: 100, minimumWalkableMobile: 100, maxCells: 400,
          showNames: false, showBirthEchoes: false, autoRestart: false }));
        const sim = hayya.simulation;
        sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
        const levels = mobile ? [1, 3, 5, 6, 8, 10] : Array.from({ length: factionMode ? 20 : 10 }, (_, i) => i % 10 + 1);
        const columns = mobile ? 2 : 5, rows = Math.ceil(levels.length / columns);
        for (let index = 0; index < levels.length; index++) {
          const angle = index % 2 ? Math.PI + 0.12 : -0.12;
          const cell = sim.addCell({ level: levels[index], factionId: factionMode ? Math.floor(index / 10) : 0,
            x: sim.width * ((index % columns + 0.6) / (columns + 0.2)),
            y: sim.height * (0.22 + Math.floor(index / columns) * (0.61 / Math.max(1, rows - 1))), angle });
          cell.bornAt = sim.time - 10; cell.tail.clear();
        }
        const { generateEnvironment } = await import('/environment.js');
        const Environment = generateEnvironment(100, 100, 100, () => 0.5).constructor;
        const definitions = [
          { kind: 'border', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.045 },
            { x: 0.76, y: 0.065 }, { x: 0.64, y: 0.045 }, { x: 0.38, y: 0.075 }, { x: 0.16, y: 0.04 }, { x: 0, y: 0.06 }] },
          { kind: 'border', points: [{ x: 0, y: 0.96 }, { x: 0.23, y: 0.94 }, { x: 0.51, y: 0.965 },
            { x: 0.73, y: 0.935 }, { x: 1, y: 0.96 }, { x: 1, y: 1 }, { x: 0, y: 1 }] },
          ...(!mobile && !factionMode ? [{ kind: 'island', points: [{ x: 0.29, y: 0.51 }, { x: 0.35, y: 0.46 },
            { x: 0.42, y: 0.49 }, { x: 0.49, y: 0.46 }, { x: 0.56, y: 0.5 }, { x: 0.59, y: 0.57 },
            { x: 0.49, y: 0.6 }, { x: 0.43, y: 0.56 }, { x: 0.34, y: 0.59 }] }] : []),
        ].map(definition => {
          if (definition.kind !== 'island') return definition;
          const xs = definition.points.map(point => point.x), ys = definition.points.map(point => point.y);
          const spanX = Math.max(...xs) - Math.min(...xs), spanY = Math.max(...ys) - Math.min(...ys);
          let area = 0;
          for (let i = 0; i < definition.points.length; i++) {
            const a = definition.points[i], b = definition.points[(i + 1) % definition.points.length]; area += a.x * b.y - b.x * a.y;
          }
          return { ...definition, spanX, spanY, centerX: (Math.min(...xs) + Math.max(...xs)) / 2,
            centerY: (Math.min(...ys) + Math.max(...ys)) / 2, area: Math.abs(area) / 2,
            physicalAspect: spanX * sim.width / (spanY * sim.height) };
        });
        sim.environment = new Environment(sim.width, sim.height, definitions, 80);
        sim.boundaries = [sim.rectangle, sim.environment]; dispatchEvent(new Event('resize'));
      }, { factionMode, mobile });
      if (await page.locator('#settings-dialog').evaluate(dialog => dialog.open))
        await closeSettings(page);
      await idle(page);
    };
    const settledScreenshot = async name => {
      await page.waitForFunction(() => Number(getComputedStyle(document.getElementById('toast')).opacity) < 0.001);
      await page.screenshot({ path: resolve(dirname(reportPath), name) });
    };
    await fixture(false); await settledScreenshot('coral-normal-desktop.png');
    await fixture(true); await settledScreenshot('coral-factions-desktop.png');
    await page.setViewportSize({ width: 420, height: 900 }); await fixture(false, true);
    await settledScreenshot('coral-normal-mobile.png');
    const restored = await page.evaluate(async () => { await hayyaUnloadMod(); return hayya.settings; });
    assert.deepEqual(restored, before, 'unloading must restore both custom palettes and all pre-mod settings');
    return { id: loaded.mod.id, levels: 10, movementFrames: 3, stateRows: false, separateTails: false, tileSize: loaded.mod.options.tileSize,
      opacity: [loaded.settings.cellOpacity, loaded.settings.tailOpacity], priorSettingsRestored: true,
      screenshots: ['coral-normal-desktop.png', 'coral-factions-desktop.png', 'coral-normal-mobile.png'] };
  }, { viewport: { width: 1440, height: 900 }, modFixtures: ['field-to-crown', 'coral-drift'] });

  await runCase("coral legacy anatomical fins appear immediately and follow history through sharp turns without fading or bakes", async ({ page }) => {
    await ready(page); await hymodReady(page); await page.keyboard.press('k'); await idle(page);
    const result = await page.evaluate(async archive => {
      const [{ prepareModArchive }, { ModGraphics }, { normalizeSettings }, { HistoryBuffer }] = await Promise.all([
        import('/mods.js'), import('/mod-renderer.js'), import('/settings.js'), import('/history.js')]);
      const mod = await prepareModArchive(Uint8Array.from(atob(archive), character => character.charCodeAt(0)));
      const createSurface = (width, height) => { const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
        return { canvas, ctx: canvas.getContext('2d') }; };
      const sourceAlpha = mod.levels.map(level => [level.image, level.tail].map(image => {
        const surface = createSurface(image.width, image.height); surface.ctx.drawImage(image, 0, 0);
        const data = surface.ctx.getImageData(0, 0, image.width, image.height).data;
        let visible = 0, opaque = 0;
        for (let i = 3; i < data.length; i += 4) { if (data[i]) visible++; if (data[i] === 255) opaque++; }
        return { visible, opaque };
      }));
      const graphics = new ModGraphics(mod, createSurface), settings = normalizeSettings({ ...mod.manifest.settings, factionMode: false });
      graphics.prepare(settings);
      const canvas = document.createElement('canvas'); canvas.width = 420; canvas.height = 300;
      const ctx = canvas.getContext('2d'), calls = [], originalDraw = ctx.drawImage;
      ctx.drawImage = function (...args) { const transform = this.getTransform(); calls.push({ alpha: this.globalAlpha,
        transform: [transform.a, transform.b, transform.c, transform.d, transform.e, transform.f],
        source: args.slice(1, 5), destination: args.slice(5), sourceWidth: args[0].width, sourceHeight: args[0].height });
        return originalDraw.apply(this, args); };
      const tail = new HistoryBuffer(64, { newestFirst: true }); tail.distanceLimit = 76;
      const cell = { id: 1, level: 1, radius: 30, naturalRadius: 30, x: 230, y: 150, angle: 0, bornAt: -100, tail, eaten: 0 };
      const simulation = { cells: [cell], time: 10 }, profile = { name: 'high' };
      const renderTail = () => { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height);
        calls.length = 0; graphics.beginFrame(); graphics.drawTails(ctx, simulation, settings, profile, 100, null, 1);
        return { calls: structuredClone(calls), draws: graphics.metrics.tailDraws, builds: graphics.metrics.tailBuilds,
          cacheDraws: graphics.metrics.cacheDraws }; };
      const beforeState = JSON.stringify({ cell, history: [...tail] });
      const immediate = renderTail(), afterState = JSON.stringify({ cell, history: [...tail] });
      for (let index = 31; index >= 0; index--) { const point = tail.reserve(); point.x = 230 - index * 3; point.y = 150; }
      const traveled = renderTail(); cell.angle = Math.PI / 2;
      const turned = renderTail();
      cell.bornAt = simulation.time;
      const newborn = renderTail();
      cell.bornAt = -100;
      let pixelReads = 0, canvasAllocations = 0;
      const originalRead = CanvasRenderingContext2D.prototype.getImageData, originalCreate = document.createElement;
      CanvasRenderingContext2D.prototype.getImageData = function (...args) { pixelReads++; return originalRead.apply(this, args); };
      document.createElement = function (tag, ...args) { if (String(tag).toLowerCase() === 'canvas') canvasAllocations++; return originalCreate.call(this, tag, ...args); };
      let warm;
      try { for (let frame = 0; frame < 12; frame++) {
        const point = tail.reserve(); point.x = cell.x; point.y = cell.y; cell.x += 0.2; cell.y += 0.4; cell.angle += 0.025;
        warm = renderTail();
      } } finally { CanvasRenderingContext2D.prototype.getImageData = originalRead; document.createElement = originalCreate; }
      const result = { immediate, traveled, turned, newborn, warm, pixelReads, canvasAllocations, sourceAlpha,
        unchangedByInitialRender: beforeState === afterState, radius: cell.radius, bytes: graphics.bytes };
      graphics.dispose(); mod.dispose(); return result;
    }, await standaloneModBase64('coral-drift-v1'));
    assert.equal(result.unchangedByInitialRender, true); assert.equal(result.radius, 30);
    assert.equal(result.sourceAlpha.length, 10);
    for (const [body, fin] of result.sourceAlpha) {
      assert.ok(body.visible > 100 && body.opaque > 100, 'every body must contain solid painted pixels');
      assert.ok(fin.visible > 100 && fin.opaque > 100, 'every fin must contain solid painted pixels');
    }
    for (const sample of [result.immediate, result.traveled, result.turned, result.newborn, result.warm]) {
      assert.equal(sample.draws, 2, 'every complete fish fin uses two image submissions, even before history exists');
      assert.equal(sample.calls.length, 2); assert.equal(sample.builds, 0); assert.equal(sample.cacheDraws, 0);
      assert.ok(sample.calls.every(call => call.alpha === 1), 'fully opaque fish defaults must not apply trail fading');
      assert.equal(sample.calls[0].destination[3], sample.calls[1].destination[3], 'source alpha, rather than geometric taper, supplies the fin silhouette');
      const terminal = sample.calls[0].transform, stem = sample.calls[1].transform, length = sample.calls[1].destination[2];
      assert.ok(Math.hypot(stem[4] + stem[0] * length - terminal[4], stem[5] + stem[1] * length - terminal[5]) < 1e-4,
        'the articulated stem and terminal fin must meet without a geometric gap');
    }
    assert.deepEqual(result.turned.calls[0], result.traveled.calls[0], 'a head-only 90-degree turn must not rotate or relocate the terminal fin');
    const rear = result.turned.calls[1].transform;
    assert.ok(Math.abs(rear[4] - 230) < 1e-8); assert.ok(Math.abs(rear[5] - (150 - 30 * 0.85)) < 1e-8,
      'the connecting stem must remain attached to the current rear of the body');
    assert.ok(Math.abs(result.newborn.calls[0].destination[3] / result.turned.calls[0].destination[3] - 0.14) < 1e-8,
      'the birth fin must grow at the same scale as the head');
    assert.equal(result.pixelReads, 0); assert.equal(result.canvasAllocations, 0);
    return result;
  });

  await runCase("light mode preserves both editable palettes and paused life across toggles and reload", async ({ page }) => {
    await page.addInitScript(() => {
      globalThis.HayyaNative = { exportSettings(json) { globalThis.__themeExport = JSON.parse(json); } };
      if (!localStorage.getItem("hayya.settings.v1")) localStorage.setItem("hayya.settings.v1", JSON.stringify({
        backgroundColor: "#201527", islandColor: "#53435c", levelColors: ["#9955cc"], factionColors: ["#5599dd"],
      }));
    });
    await ready(page); await page.keyboard.press("k"); await idle(page);
    const before = await physicsSnapshot(page), environment = await environmentSnapshot(page);
    const backing = await page.locator("#scene").evaluate(canvas => [canvas.width, canvas.height]);
    await page.evaluate(() => {
      globalThis.__themeRandomDraws = 0;
      const random = hayya.simulation.random;
      hayya.simulation.random = () => { __themeRandomDraws++; return random(); };
    });
    await page.locator("#color-mode").click(); await saved(page); await idle(page);
    assert.equal(await page.locator("html").getAttribute("data-color-mode"), "light");
    assert.equal(await page.locator("#color-mode").getAttribute("aria-pressed"), "true");
    assert.match(await page.locator("#color-mode").getAttribute("aria-label"), /dark/i);
    assert.deepEqual(await physicsSnapshot(page), before);
    assert.deepEqual(await environmentSnapshot(page), environment);
    assert.deepEqual(await page.locator("#scene").evaluate(canvas => [canvas.width, canvas.height]), backing);
    assert.equal(await page.evaluate(() => __themeRandomDraws), 0);
    await page.evaluate(async () => {
      const sim = hayya.simulation;
      sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
      for (let i = 0; i < 10; i++) {
        const cell = sim.addCell({ level: i + 1, x: (i % 5 + 0.5) * sim.width / 5,
          y: sim.height * (i < 5 ? 0.4 : 0.65), angle: -0.2, cooldown: 60 });
        cell.bornAt = sim.time - 10; cell.tail.clear();
        for (let j = 23; j >= 0; j--) {
          const point = cell.tail.reserve(); point.x = cell.x - j * cell.radius * 0.3;
          point.y = cell.y + Math.sin(j * 0.16) * cell.radius * 0.6;
        }
      }
      await hayyaImportSettings(JSON.stringify(hayya.settings));
    });
    await saved(page); await idle(page);
    await page.screenshot({ path: resolve(dirname(reportPath), "light-normal-desktop.png") });
    const editingBefore = await physicsSnapshot(page);
    await page.locator("#settings-open").click();
    await settingsCategory(page, 'Appearance');
    assert.equal(await page.locator("#setting-colorMode").inputValue(), "light");
    for (const [selector, color] of [["#setting-backgroundColor", "#f4efe7"], ['input[aria-label="Level 1 color"]', "#77449a"], ['input[aria-label="Faction 1 color"]', "#286d99"]]) {
      await page.locator(selector).evaluate((input, value) => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); }, color);
      await saved(page); await idle(page);
    }
    await settingsCategory(page, 'Environment');
    await page.locator("#setting-islandColor").evaluate(input => { input.value = "#bcaeb6"; input.dispatchEvent(new Event("input", { bubbles: true })); });
    await saved(page); await idle(page);
    await settingsCategory(page, 'Appearance');
    await page.locator("#setting-colorMode").selectOption("dark"); await saved(page); await idle(page);
    assert.equal(await page.locator("#setting-backgroundColor").inputValue(), "#201527");
    assert.equal(await page.getByLabel("Level 1 color", { exact: true }).inputValue(), "#9955cc");
    assert.equal(await page.getByLabel("Faction 1 color", { exact: true }).inputValue(), "#5599dd");
    await page.locator("#setting-colorMode").selectOption("light"); await saved(page); await idle(page);
    assert.equal(await page.locator("#setting-backgroundColor").inputValue(), "#f4efe7");
    assert.equal(await page.getByLabel("Level 1 color", { exact: true }).inputValue(), "#77449a");
    assert.equal(await page.getByLabel("Faction 1 color", { exact: true }).inputValue(), "#286d99");
    assert.deepEqual(await physicsSnapshot(page), editingBefore);
    await page.screenshot({ path: resolve(dirname(reportPath), "light-settings-desktop.png") });
    await settingsAction(page, 'export-settings');
    const exported = await page.evaluate(() => ({ exported: __themeExport.settings, persisted: JSON.parse(localStorage.getItem("hayya.settings.v1")) }));
    for (const settings of [exported.exported, exported.persisted]) {
      assert.equal(settings.colorMode, "light");
      assert.equal(settings.backgroundColor, "#201527"); assert.equal(settings.islandColor, "#53435c");
      assert.equal(settings.levelColors[0], "#9955cc"); assert.equal(settings.factionColors[0], "#5599dd");
      assert.equal(settings.lightBackgroundColor, "#f4efe7"); assert.equal(settings.lightIslandColor, "#bcaeb6");
      assert.equal(settings.lightLevelColors[0], "#77449a"); assert.equal(settings.lightFactionColors[0], "#286d99");
    }
    await ready(page); await page.keyboard.press("k"); await idle(page);
    assert.equal(await page.evaluate(() => hayya.settings.colorMode), "light");
    assert.equal(await page.locator("html").getAttribute("data-color-mode"), "light");
    assert.equal(await page.locator('meta[name="theme-color"]').getAttribute("content"), "#f4efe7");
    assert.equal(await page.evaluate(() => document.documentElement.style.colorScheme), "light");
    const reloaded = await page.evaluate(() => ({ background: hayya.settings.lightBackgroundColor,
      island: hayya.settings.lightIslandColor, level: hayya.settings.lightLevelColors[0], faction: hayya.settings.lightFactionColors[0] }));
    assert.deepEqual(reloaded, { background: "#f4efe7", island: "#bcaeb6", level: "#77449a", faction: "#286d99" });
    await page.evaluate(() => hayyaImportSettings(JSON.stringify(hayya.settings))); await saved(page); await idle(page);
    const cached = await page.evaluate(() => ({ environmentBuilds: hayya.performance.renderer.environmentBuilds,
      cacheBuilds: hayya.performance.renderer.cacheBuilds }));
    assert.equal(cached.environmentBuilds, 0, "an unchanged paused light scene must reuse its terrain layer");
    assert.equal(cached.cacheBuilds, 0, "an unchanged paused light scene must reuse its appearance layers");
    return { pausedLifeAndGeometryUnchanged: true, palettesPreserved: true, exportAndReload: reloaded, cached };
  });

  await runCase("light mode keeps mobile faction colors terrain and controls visible", async ({ page }) => {
    await ready(page); await page.keyboard.press("k"); await idle(page);
    await page.evaluate(async () => {
      await hayyaImportSettings(JSON.stringify({ ...hayya.settings, colorMode: "light", factionMode: true,
        factionCount: 8, initialCells: 2, maxCells: 80, autoRestart: false, restartDelay: 120,
        minimumWalkableMobile: 80, baseRadius: 5, radiusVariation: 0, showNames: false }));
      const sim = hayya.simulation;
      sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
      for (let faction = 0; faction < 8; faction++) for (let tier = 0; tier < 2; tier++) {
        const cell = sim.addCell({ factionId: faction, level: tier ? 9 : 1, x: sim.width * (tier ? 0.65 : 0.28),
          y: 130 + faction * 53, angle: -0.3, cooldown: 60 });
        cell.bornAt = sim.time - 10; cell.tail.clear();
        for (let j = 15; j >= 0; j--) {
          const point = cell.tail.reserve(); point.x = cell.x - j * cell.radius * 0.25;
          point.y = cell.y + Math.sin(j * 0.2) * cell.radius * 0.6;
        }
      }
      await hayyaImportSettings(JSON.stringify(hayya.settings));
    });
    await saved(page); await idle(page);
    const scene = await page.evaluate(async () => {
      const { factionBaseColor } = await import("/factions.js");
      const sim = hayya.simulation, canvas = document.getElementById("scene"), ctx = canvas.getContext("2d");
      const scaleX = canvas.width / innerWidth, scaleY = canvas.height / innerHeight;
      return {
        viewport: innerWidth, scrollWidth: document.documentElement.scrollWidth,
        mode: document.documentElement.dataset.colorMode, terrainPolygons: hayya.performance.renderer.environmentPolygons,
        controls: Array.from(document.querySelectorAll(".transport button")).map(button => {
          const r = button.getBoundingClientRect(); return { id: button.id, left: r.left, right: r.right, width: r.width };
        }),
        factions: sim.getFactionPopulations(),
        colors: Array.from({ length: 8 }, (_, id) => factionBaseColor(id, hayya.settings)),
        shares: Array.from(document.querySelectorAll("#faction-bar [data-faction]")).filter(node => !node.hidden).map(node => parseFloat(node.style.width)),
        dots: Array.from(document.querySelectorAll("#faction-legend .faction-key:not([hidden]) i")).map(node => getComputedStyle(node).backgroundColor),
        cores: sim.cells.map(cell => {
          const pixel = ctx.getImageData(Math.round((cell.x - cell.radius * 0.45) * scaleX), Math.round((cell.y + cell.radius * 0.3) * scaleY), 1, 1).data;
          return { faction: cell.factionId, level: cell.level, rgb: Array.from(pixel.slice(0, 3)) };
        }),
      };
    });
    assert.equal(scene.mode, "light"); assert.ok(scene.terrainPolygons > 0);
    assert.equal(scene.factions.length, 8); assert.ok(scene.factions.every(count => count === 2));
    assert.equal(new Set(scene.colors).size, 8); assert.equal(scene.dots.length, 8);
    assert.ok(scene.shares.every(share => share === 12.5));
    assert.ok(scene.scrollWidth <= scene.viewport);
    assert.ok(scene.controls.every(control => control.left >= 0 && control.right <= scene.viewport), "the extra theme toggle must fit on a 320px phone");
    assert.ok(scene.cores.every(core => Math.max(...core.rgb) - Math.min(...core.rgb) > 25), "faction cores must retain color against daylight");
    await page.screenshot({ path: resolve(dirname(reportPath), "light-factions-mobile.png") });
    await page.locator("#settings-open").click();
    await settingsCategory(page, 'Appearance');
    assert.equal(await page.locator("#setting-colorMode").inputValue(), "light");
    const layout = await page.evaluate(() => {
      const dialog = document.getElementById("settings-dialog").getBoundingClientRect();
      const header = document.querySelector("#settings-dialog .settings-topbar").getBoundingClientRect();
      return { dialog: { left: dialog.left, right: dialog.right, bottom: dialog.bottom }, headerBottom: header.bottom,
        viewport: [innerWidth, innerHeight], color: getComputedStyle(document.querySelector(".field label")).color,
        background: getComputedStyle(document.getElementById("settings-dialog")).backgroundColor };
    });
    assert.ok(layout.dialog.left >= 0 && layout.dialog.right <= layout.viewport[0]);
    assert.ok(layout.dialog.bottom <= layout.viewport[1] && layout.headerBottom <= layout.viewport[1]);
    assert.notEqual(layout.color, layout.background);
    await page.screenshot({ path: resolve(dirname(reportPath), "light-settings-mobile.png") });
    return { ...scene, layout };
  }, { viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true,
    userAgent: "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/141 Mobile Safari/537.36" });

  await runCase("glow controls get new defaults and retain later edits without changing paused physics", async ({ page }) => {
    await page.addInitScript(() => {
      globalThis.HayyaNative = { exportSettings(json) { globalThis.__glowExport = JSON.parse(json); } };
      if (!localStorage.getItem("hayya.settings.v1"))
        localStorage.setItem("hayya.settings.v1", JSON.stringify({ glow: 20, glowRadius: 18, glowIntensity: 0.8 }));
    });
    await ready(page); await page.keyboard.press("k"); await idle(page);
    const read = () => page.evaluate(() => ({ intensity: hayya.settings.glowIntensity, radius: hayya.settings.glowRadius,
      hasLegacy: Object.hasOwn(hayya.settings, "glow") }));
    assert.deepEqual(await read(), { intensity: 0.15, radius: 25, hasLegacy: false });
    await page.keyboard.press("s");
    await settingsCategory(page, 'Appearance');
    assert.equal(await page.locator("#setting-glow").count(), 0);
    const before = await physicsSnapshot(page);
    const canvasBefore = await page.evaluate(() => ({ width: document.getElementById("scene").width, height: document.getElementById("scene").height }));
    await settingNumber(page, 'glowIntensity').fill("0.35");
    await saved(page); await idle(page);
    assert.deepEqual(await read(), { intensity: 0.35, radius: 25, hasLegacy: false });
    await settingNumber(page, 'glowRadius').fill("30");
    await saved(page); await idle(page);
    assert.deepEqual(await read(), { intensity: 0.35, radius: 30, hasLegacy: false });
    assert.deepEqual(await physicsSnapshot(page), before);
    assert.deepEqual(await page.evaluate(() => ({ width: document.getElementById("scene").width, height: document.getElementById("scene").height })), canvasBefore);
    await settingsAction(page, 'export-settings');
    const exported = await page.evaluate(() => ({ exported: __glowExport.settings, persisted: JSON.parse(localStorage.getItem("hayya.settings.v1")) }));
    for (const settings of [exported.exported, exported.persisted]) {
      assert.equal(settings.glowIntensity, 0.35); assert.equal(settings.glowRadius, 30);
      assert.equal(Object.hasOwn(settings, "glow"), false);
    }
    await ready(page); await page.keyboard.press("k"); await idle(page);
    assert.deepEqual(await read(), { intensity: 0.35, radius: 30, hasLegacy: false });
    await page.keyboard.press("s");
    await settingsCategory(page, 'Appearance');
    await settingsAction(page, 'defaults');
    await saved(page); await idle(page);
    assert.deepEqual(await read(), { intensity: 0.15, radius: 25, hasLegacy: false });
    return { saved: { intensity: 0.35, radius: 30 }, defaults: await read(), pausedPhysicsUnchanged: true };
  });

  await runCase("glow intensity changes halo pixels independently of radius and head opacity", async ({ page }) => {
    await ready(page); await page.keyboard.press("k"); await idle(page);
    const result = await page.evaluate(async () => {
      const { CanvasRenderer } = await import("/renderer.js");
      const canvas = document.createElement("canvas"), renderer = new CanvasRenderer(canvas);
      renderer.resize({ width: 800, height: 600, dpr: 1 });
      const tail = Array.from({ length: 180 }, (_, i) => ({ x: 400 - i, y: 300 })); tail.distanceLimit = 100;
      const cell = { id: 1, x: 400, y: 300, radius: 7, level: 1, angle: 0, alive: true, tail, memory: [] };
      const simulation = { cells: [cell], corpses: [], time: 1 }, source = JSON.stringify(simulation);
      const profile = { name: "high", tailPoints: 24, opacityBands: 8, mindmapHz: 15 };
      const appearance = { ...hayya.settings, backgroundColor: "#000000", gridOpacity: 0, vignette: 0,
        factionMode: false, showCellBlobs: false, showNames: false, showBirthEchoes: false,
        cellOpacity: 0.9, tailOpacity: 0.65, tailWidth: 1 };
      const capture = (settings, nowMs) => {
        const metrics = { ...renderer.render({ simulation, settings, profile, nowMs }) };
        const entry = renderer.tailCache.get(cell), sprite = renderer.cellSprites.get(cell).sprite;
        const density = sprite.canvas.width / sprite.size;
        const pixels = sprite.ctx.getImageData(0, 0, sprite.canvas.width, sprite.canvas.height).data;
        let haloAlpha = 0;
        for (let y = 0; y < sprite.canvas.height; y++) for (let x = 0; x < sprite.canvas.width; x++)
          if (Math.hypot((x + 0.5) / density - sprite.extent, (y + 0.5) / density - sprite.extent) > sprite.radius + 1)
            haloAlpha += pixels[(y * sprite.canvas.width + x) * 4 + 3];
        const center = Math.floor(sprite.extent * density), offset = (center * sprite.canvas.width + center) * 4;
        const tailPixels = canvas.getContext("2d").getImageData(354, 304, 10, 3).data;
        let tailHaloEnergy = 0;
        for (let i = 0; i < tailPixels.length; i += 4) tailHaloEnergy += tailPixels[i] + tailPixels[i + 1] + tailPixels[i + 2];
        const full = canvas.getContext("2d").getImageData(200, 240, 260, 120).data;
        let hash = 2166136261;
        for (const value of full) hash = Math.imul(hash ^ value, 16777619);
        return { haloAlpha, tailHaloEnergy, core: Array.from(pixels.slice(offset, offset + 4)),
          extent: sprite.extent, spriteSize: [sprite.canvas.width, sprite.canvas.height],
          tailBounds: [entry.offsetX, entry.offsetY, entry.cssWidth, entry.cssHeight],
          mainDrawCalls: metrics.mainDrawCalls, hash: hash >>> 0, cacheBytes: metrics.cacheBytes };
      };
      const legacy = { ...appearance, glow: 12 }; delete legacy.glowRadius; delete legacy.glowIntensity;
      const old = capture(legacy, 0);
      const full = capture({ ...appearance, glowRadius: 12, glowIntensity: 1 }, 1);
      const quarter = capture({ ...appearance, glowRadius: 12, glowIntensity: 0.25 }, 2);
      const zero = capture({ ...appearance, glowRadius: 12, glowIntensity: 0 }, 3);
      const small = capture({ ...appearance, glowRadius: 6, glowIntensity: 0.25 }, 4);
      const large = capture({ ...appearance, glowRadius: 24, glowIntensity: 0.25 }, 5);
      const noRadius = capture({ ...appearance, glowRadius: 0, glowIntensity: 1 }, 6);
      const unchanged = JSON.stringify(simulation) === source;
      renderer.dispose();
      return { old, full, quarter, zero, small, large, noRadius, unchanged };
    });
    assert.equal(result.old.hash, result.full.hash, "legacy glow must retain exactly the same appearance");
    assert.ok(result.full.haloAlpha > result.quarter.haloAlpha && result.quarter.haloAlpha > 0);
    assert.equal(result.zero.haloAlpha, 0); assert.equal(result.noRadius.haloAlpha, 0);
    assert.ok(result.full.tailHaloEnergy > result.quarter.tailHaloEnergy && result.quarter.tailHaloEnergy > 0);
    assert.equal(result.zero.tailHaloEnergy, 0);
    for (const value of [result.quarter, result.zero]) {
      assert.deepEqual(value.core, result.full.core, "halo opacity must preserve the solid head");
      assert.equal(value.extent, result.full.extent); assert.deepEqual(value.spriteSize, result.full.spriteSize);
      assert.deepEqual(value.tailBounds, result.full.tailBounds);
      assert.equal(value.mainDrawCalls, result.full.mainDrawCalls);
    }
    assert.ok(result.large.extent > result.small.extent && result.large.spriteSize[0] > result.small.spriteSize[0]);
    assert.equal(result.unchanged, true);
    return result;
  });

  await runCase("tail turns keep historical pixels fixed and the moving neck attached", async ({ page }) => {
    await ready(page); await page.keyboard.press("k"); await idle(page);
    const results = await page.evaluate(async () => {
      const { CanvasRenderer } = await import("/renderer.js");
      const { HistoryBuffer } = await import("/history.js");
      const results = [];
      for (const [name, tailPoints, opacityBands] of [["high", 24, 8], ["medium", 16, 6], ["low", 10, 4]]) {
        const canvas = document.createElement("canvas"), renderer = new CanvasRenderer(canvas);
        renderer.resize({ width: 800, height: 600, dpr: 1 });
        const tail = new HistoryBuffer(180, { newestFirst: true });
        for (let i = 179; i >= 0; i--) tail.push({ x: 400 - i, y: 300 + 16 * Math.sin(i / 35) });
        tail.distanceLimit = 140;
        const cell = { id: 1, x: 400, y: 300, radius: 7, level: 1, angle: 0, alive: true, memory: [], tail };
        const simulation = { cells: [cell], corpses: [], time: 1 };
        const settings = { ...hayya.settings, factionMode: false, showCellBlobs: false, showNames: false, showBirthEchoes: false,
          gridOpacity: 0, vignette: 0, tailOpacity: 0.8, tailWidth: 1, glowRadius: 8, glowIntensity: 1 };
        const profile = { name, tailPoints, opacityBands, mindmapHz: 10 };
        const hash = (x, y, width, height) => {
          const pixels = canvas.getContext("2d").getImageData(x, y, width, height).data;
          let hash = 2166136261, visible = 0;
          for (let i = 0; i < pixels.length; i++) {
            hash = Math.imul(hash ^ pixels[i], 16777619);
            if (i % 4 === 0 && (pixels[i] || pixels[i + 1] || pixels[i + 2])) visible++;
          }
          return { hash: hash >>> 0, visible };
        };
        const capture = nowMs => {
          const metrics = { ...renderer.render({ simulation, settings, profile, nowMs }) };
          const ctx = canvas.getContext("2d"); ctx.clearRect(0, 0, 800, 600);
          renderer.drawTails(simulation, settings, profile, nowMs);
          return { full: hash(200, 250, 240, 100), distal: hash(250, 270, 80, 60), metrics };
        };
        const before = capture(0);
        cell.angle = Math.PI / 2; simulation.time += 0.01;
        const rotated = capture(1);
        cell.x += 3; cell.y += 2; tail.push({ x: cell.x, y: cell.y }); simulation.time += 0.01;
        const moved = capture(2);
        cell.angle = -Math.PI / 2; simulation.time += 0.01;
        const movedRotated = capture(3);
        const refreshed = capture(1000);
        cell.angle = Math.PI; simulation.time += 0.01;
        const refreshedRotated = capture(1001);
        results.push({ name, before: before.full, rotated: rotated.full, moved: moved.full, movedRotated: movedRotated.full,
          distalBefore: before.distal, distalMoved: moved.distal,
          refreshCount: refreshed.metrics.tailCacheRebuilds, rotationRebuilds: rotated.metrics.tailCacheRebuilds + movedRotated.metrics.tailCacheRebuilds,
          movedRebuilds: moved.metrics.tailCacheRebuilds,
          refreshed: refreshed.full, refreshedRotated: refreshedRotated.full,
          cacheBytes: refreshed.metrics.tailCacheBytes, budget: renderer.maximumTailPixels * 4 });
        renderer.dispose();
      }
      return results;
    });
    for (const result of results) {
      assert.ok(result.before.visible > 0 && result.distalBefore.visible > 0);
      assert.deepEqual(result.rotated, result.before, `${result.name}: rotating the head must not change tail pixels`);
      assert.deepEqual(result.movedRotated, result.moved, `${result.name}: the live neck must ignore heading too`);
      assert.deepEqual(result.distalMoved, result.distalBefore, `${result.name}: old tail pixels must stay in world space`);
      assert.notEqual(result.moved.hash, result.before.hash, `${result.name}: movement must update the live neck`);
      assert.equal(result.rotationRebuilds, 0); assert.equal(result.movedRebuilds, 0);
      assert.equal(result.refreshCount, 1);
      assert.deepEqual(result.refreshedRotated, result.refreshed);
      assert.ok(result.cacheBytes <= result.budget);
    }
    return results;
  });

  await runCase("size-relative tails remain proportional across levels and bounded across render quality", async ({ page }) => {
    await ready(page); await page.keyboard.press("k"); await idle(page);
    await page.evaluate(async () => {
      await hayyaImportSettings(JSON.stringify({ ...hayya.settings,
        factionMode: true, factionCount: 2, initialCells: 1, maxCells: 6,
        minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
        birthChance: 0, autoRestart: false, restartDelay: 120,
        baseRadius: 7, radiusGrowth: 1.18, baseSpeed: 46, speedDecay: 0.87,
        wanderStrength: 0, memoryStrength: 0, boundaryStrength: 0,
        accelerationEnabled: false, tailLength: 28, maxTailLength: 28,
        tailOpacity: 0.8, showCellBlobs: false, qualityMode: "high",
      }));
      const sim = hayya.simulation;
      sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
      for (const [index, level] of [1, 5, 10].entries()) {
        const cell = sim.addCell({ level, factionId: 0, x: 130, y: 120 + index * 180, angle: 0, cooldown: 60 });
        cell.tail.clear(); cell.memory.clear(); cell.nextPerception = cell.nextSense = sim.time;
      }
      globalThis.__tailStartedAt = sim.time;
    });
    await saved(page); await page.keyboard.press("k");
    await page.waitForFunction(() => hayya.simulation.time - __tailStartedAt >= 12, null, { timeout: 10000 });
    await page.keyboard.press("k"); await idle(page);
    const geometry = await page.evaluate(async () => {
      const { TailGeometry } = await import("/renderer.js");
      const sampler = new TailGeometry();
      return hayya.simulation.cells.map(cell => {
        const version = cell.tail.version;
        const profiles = [24, 16, 10].map(limit => {
          const geometry = sampler.sample(cell, limit);
          let visibleLength = 0;
          for (let i = 1; i < geometry.count; i++) visibleLength += Math.hypot(geometry.x[i] - geometry.x[i - 1], geometry.y[i] - geometry.y[i - 1]);
          return { limit, count: geometry.count, visibleLength,
            firstAge: geometry.count ? geometry.age[0] : null,
            lastAge: geometry.count ? geometry.age[geometry.count - 1] : null };
        });
        return { level: cell.level, radius: cell.radius, speed: cell.speed,
          historyLength: cell.tail.length, capacity: cell.tail.capacity,
          distanceLimit: cell.tail.distanceLimit, unchangedHistory: cell.tail.version === version,
          liveHeadGap: Math.hypot(cell.tail.at(0).x - cell.x, cell.tail.at(0).y - cell.y), profiles };
      });
    });
    assert.deepEqual(geometry.map(cell => cell.level), [1, 5, 10]);
    assert.ok(geometry[0].speed > geometry[1].speed && geometry[1].speed > geometry[2].speed);
    const normalizedLengths = [];
    for (const cell of geometry) {
      const pitch = cell.radius * 46 / (60 * 7), target = (cell.capacity - 1) * pitch;
      assert.ok(Number.isFinite(cell.distanceLimit) && Math.abs(cell.distanceLimit - target) < 1e-7);
      assert.equal(cell.capacity, 28); assert.ok(cell.historyLength >= 27 && cell.historyLength <= cell.capacity);
      assert.equal(cell.unchangedHistory, true); assert.ok(cell.liveHeadGap < 1e-8);
      for (const profile of cell.profiles) {
        assert.ok(profile.count >= 2 && profile.count <= profile.limit, "every level needs a visible bounded tail");
        assert.ok(profile.firstAge > 0 && Math.abs(profile.lastAge - 1) < 1e-10, "the visible tip must reach the fully faded end");
        assert.ok(profile.visibleLength <= target - cell.radius * 0.98 + 1e-6);
        assert.ok(profile.visibleLength >= target - cell.radius * 0.98 - pitch - 1e-6, "a filled history may differ by at most one sampling pitch");
        assert.ok(Math.abs(profile.visibleLength - cell.profiles[0].visibleLength) < 1e-7, "detail must not change straight-tail length");
      }
      normalizedLengths.push(cell.profiles[0].visibleLength / cell.radius);
    }
    assert.ok(Math.max(...normalizedLengths) - Math.min(...normalizedLengths) <= 46 / (60 * 7) + 1e-6);
    const beforeQuality = await physicsSnapshot(page), rendering = [];
    await page.keyboard.press("s");
    await settingsCategory(page, 'Appearance');
    for (const [profile, maximumPoints] of [["high", 24], ["medium", 16], ["low", 10]]) {
      await page.locator("#setting-qualityMode").selectOption(profile);
      await saved(page); await idle(page);
      assert.deepEqual(await physicsSnapshot(page), beforeQuality);
      const draw = await page.evaluate(() => ({ quality: hayya.performance.quality, ...hayya.performance.renderer }));
      assert.equal(draw.quality, profile); assert.equal(draw.tailCacheEntries, 3);
      assert.ok(draw.tailPoints > 0 && draw.tailPoints <= 3 * maximumPoints);
      assert.ok(draw.tailCacheBytes <= 32 * 1024 * 1024);
      rendering.push({ profile, points: draw.tailPoints, cacheEntries: draw.tailCacheEntries, cacheBytes: draw.tailCacheBytes });
    }
    return { geometry, normalizedLengths, rendering, physicsUnchangedByQuality: true };
  });

  await runCase(
    "quality changes persist without changing paused life",
    async ({ page }) => {
      await ready(page);
      await page.keyboard.press("k");
      await idle(page);
      await page.keyboard.press("s");
      await settingsCategory(page, 'Appearance');
      await idle(page);
      const before = await physicsSnapshot(page),
        initialDpr = await page.evaluate(() => hayya.performance.dpr);
      await page.locator("#setting-qualityMode")
        .selectOption("low");
      await saved(page);
      await idle(page);
      assert.equal(
        await page.evaluate(() => hayya.settings.qualityMode),
        "low",
      );
      assert.ok(
        await page.evaluate(
          (previous) => hayya.performance.dpr < previous,
          initialDpr,
        ),
      );
      assert.deepEqual(await physicsSnapshot(page), before);
      await ready(page);
      assert.equal(
        await page.evaluate(() => hayya.settings.qualityMode),
        "low",
      );
      await page.keyboard.press("s");
      await settingsCategory(page, 'Appearance');
      await page.locator("#setting-qualityMode")
        .selectOption("auto");
      await saved(page);
      await ready(page);
      assert.equal(
        await page.evaluate(() => hayya.settings.qualityMode),
        "auto",
      );
      return { lowAndAutoPersisted: true, lifeUnchangedDuringPausedEdit: true };
    },
  );

  await runCase("shared level and faction mindmaps reach distant members and count each group once", async ({ page }) => {
    await ready(page); await page.keyboard.press("k"); await idle(page);
    const results = [];
    for (const factionMode of [false, true]) {
      if (await page.evaluate(() => hayya.state.stats)) await page.keyboard.press("f");
      await page.evaluate(async factionMode => {
        await hayyaImportSettings(JSON.stringify({ ...hayya.settings,
          factionMode, factionCount: 2, initialCells: 1, maxCells: 6,
          minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
          autoRestart: false, restartDelay: 120, birthChance: 0,
          baseSpeed: 5, visionDistance: 100, memorySampleInterval: 0.3,
          maxMemory: 20, memoryDuration: 12, memoryStrength: 0.9,
          wanderStrength: 0, boundaryStrength: 0, accelerationEnabled: false,
        }));
        const sim = hayya.simulation;
        sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
        sim.sharedMemories.clear();
        const witness = sim.addCell({ level: factionMode ? 1 : 3, factionId: 0, x: 160, y: 240, angle: 0, cooldown: 60 });
        const remote = sim.addCell({ level: factionMode ? 5 : 3, factionId: 0, x: 760, y: 440, angle: 0, cooldown: 60 });
        const seen = sim.addCell({ level: factionMode ? 3 : 5, factionId: factionMode ? 1 : 0, x: 220, y: 240, angle: 0, cooldown: 60 });
        for (const cell of sim.cells) { cell.tail.clear(); cell.nextPerception = cell.nextSense = sim.time; }
        globalThis.__sharedFixture = { witnessId: witness.id, remoteId: remote.id, seenId: seen.id, startedAt: sim.time };
      }, factionMode);
      await saved(page); await page.keyboard.press("k");
      await page.waitForFunction(() => hayya.simulation.time - __sharedFixture.startedAt >= 0.6, null, { timeout: 10000 });
      await page.keyboard.press("k"); await idle(page);
      const result = await page.evaluate(() => {
        const sim = hayya.simulation, fixture = __sharedFixture;
        const witness = sim.byId.get(fixture.witnessId), remote = sim.byId.get(fixture.remoteId), seen = sim.byId.get(fixture.seenId);
        const mark = Array.from(remote.memory).find(mark => mark.sourceId === seen.id);
        sim.selectMemoryGuide(remote);
        const groups = new Set(sim.cells.map(cell => cell.memory));
        return { sameMemory: witness.memory === remote.memory, separateEnemyMemory: seen.memory !== remote.memory,
          groupKey: remote.memory._groupKey, sharedMemory: remote.memory._sharedMemory,
          markFound: !!mark, witnessKind: mark ? sim.getMemoryKind(witness, mark) : null,
          remoteKind: mark ? sim.getMemoryKind(remote, mark) : null,
          remoteGuideSource: remote.memoryGuide?.sourceId, seenId: seen.id,
          outsideRemoteVision: Math.hypot(seen.x - remote.x, seen.y - remote.y) > remote.vision,
          noDirectTarget: !remote.friend && !remote.prey && !remote.enemy,
          groupCount: groups.size, uniqueMarks: Array.from(groups).reduce((sum, memory) => sum + memory.length, 0),
          naiveMarks: sim.cells.reduce((sum, cell) => sum + cell.memory.length, 0),
          bounded: Array.from(groups).every(memory => memory.length <= 20 && memory.capacity === 20),
          remotePosition: { x: remote.x, y: remote.y },
        };
      });
      assert.equal(result.sameMemory, true); assert.equal(result.separateEnemyMemory, true);
      assert.equal(result.sharedMemory, true); assert.equal(result.groupKey, factionMode ? "faction:0" : "level:3");
      assert.equal(result.markFound, true); assert.equal(result.outsideRemoteVision, true); assert.equal(result.noDirectTarget, true);
      assert.equal(result.witnessKind, "enemy"); assert.equal(result.remoteKind, factionMode ? "prey" : "enemy");
      assert.equal(result.remoteGuideSource, result.seenId, "distant members should be able to steer from shared discoveries");
      assert.equal(result.groupCount, 2); assert.ok(result.uniqueMarks > 0 && result.naiveMarks > result.uniqueMarks);
      assert.equal(result.bounded, true);
      if (!await page.evaluate(() => hayya.state.mindmap)) await page.keyboard.press("m");
      await page.locator("#scene").click({ position: result.remotePosition }); await idle(page);
      const groupLabel = factionMode ? "shared faction F1 mindmap" : "shared level 3 mindmap";
      assert.ok((await page.locator("#inspector").textContent()).includes(groupLabel));
      assert.match(await page.locator("#inspector").textContent(), /2 cells/);
      assert.ok(await page.evaluate(() => hayya.performance.renderer.memoryMarks > 0));
      await page.keyboard.press("f"); await idle(page);
      assert.match(await page.locator("#stats").textContent(), new RegExp(`Memories\\s+${result.uniqueMarks} · 2 shared groups`));
      results.push({ factionMode, ...result, renderedSharedMindmap: true, uniqueStatistics: true });
    }
    await page.keyboard.press("h");
    assert.match(await page.locator("#help-dialog").textContent(), /cells of the same level share one mindmap/);
    assert.match(await page.locator("#help-dialog").textContent(), /all members of a faction share one mindmap across levels/);
    return results;
  });

  await runCase("successful reproduction leaves a fixed colored echo that pauses, fades and saves its controls", async ({ page }) => {
    await ready(page);
    await page.evaluate(() => {
      hayya.benchmark.configure({ count: 2, speed: 1, settings: {
        minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
        maxCells: 3, birthChance: 1, upgradeChance: 1,
        reproductionCooldown: 60, newbornMaturityPeriod: 60,
        baseSpeed: 5, accelerationEnabled: false,
        boundaryStrength: 0, wanderStrength: 0, memoryStrength: 0,
        showBirthEchoes: true, birthEchoDuration: 5, birthEchoOpacity: 0.65, birthEchoSize: 5,
      } });
      const sim = hayya.simulation, [a, b] = sim.cells;
      for (const cell of [a, b]) { cell.level = 6; sim.updateTraits(cell); cell.tail.clear(); cell.memory.clear(); }
      a.x = innerWidth / 2 - 100; a.y = innerHeight / 2; a.angle = 0;
      b.x = innerWidth / 2 + 100; b.y = innerHeight / 2; b.angle = Math.PI;
      globalThis.__echoOriginalRandom = sim.random; sim.random = () => 0.5;
    });
    await page.keyboard.press("k");
    await idle(page);
    const expected = await page.evaluate(() => {
      const sim = hayya.simulation, [a, b] = sim.cells;
      const x = innerWidth / 2, y = innerHeight / 2;
      a.x = x - a.radius; a.y = y;
      b.x = x + b.radius; b.y = y;
      for (const cell of [a, b]) cell.nextSense = cell.nextPerception = sim.time;
      sim.pendingContacts.push(a, b);
      return { x: (a.x + b.x) / 2, y, level: a.level, radius: a.radius };
    });
    await page.keyboard.press("k");
    await page.waitForFunction(() => {
      const sim = hayya.simulation, echo = sim.birthEchoes.at(-1);
      return sim.stats.births === 1 && echo && sim.time - echo.bornAt >= 1.5;
    }, null, { timeout: 6000 });
    await page.keyboard.press("k");
    await idle(page);
    const active = await page.evaluate(() => {
      const sim = hayya.simulation, echo = sim.birthEchoes.at(-1), child = sim.cells.find(cell => cell.id === echo.id);
      return { echo: { ...echo }, child: { x: child.x, y: child.y, level: child.level },
        age: sim.time - echo.bornAt, drawn: hayya.performance.renderer.birthEchoes };
    });
    assert.equal(active.echo.x, expected.x);
    assert.equal(active.echo.y, expected.y);
    assert.equal(active.echo.level, 6);
    assert.equal(active.echo.childLevel, 7);
    assert.equal(active.child.level, 7);
    assert.ok(Math.hypot(active.child.x - expected.x, active.child.y - expected.y) > expected.radius);
    assert.ok(active.age >= 1.5 && active.age < 5);
    assert.equal(active.drawn, 1);
    await page.keyboard.press("d"); await idle(page);
    await page.keyboard.press("d"); await idle(page);
    const frozen = await page.evaluate(() => ({ age: hayya.simulation.time - hayya.simulation.birthEchoes.at(-1).bornAt,
      drawn: hayya.performance.renderer.birthEchoes, cacheBuilds: hayya.performance.renderer.cacheBuilds }));
    assert.equal(frozen.age, active.age);
    assert.equal(frozen.drawn, 1);
    assert.equal(frozen.cacheBuilds, 0, "a paused echo redraw must reuse its annular sprite");
    await page.screenshot({ path: resolve(dirname(reportPath), "birth-echo.png") });
    await page.keyboard.press("f");
    await page.locator("#stats").getByText(/Birth echoes\s+1/).waitFor();
    await page.keyboard.press("f");
    const life = await physicsSnapshot(page);
    await page.keyboard.press("s");
    await settingsCategory(page, 'Appearance');
    await page.locator("#setting-showBirthEchoes").uncheck();
    await settingNumber(page, 'birthEchoDuration').fill("6");
    await settingNumber(page, 'birthEchoOpacity').fill("0.8");
    await settingNumber(page, 'birthEchoSize').fill("6");
    await saved(page); await idle(page);
    assert.deepEqual(await physicsSnapshot(page), life);
    assert.equal(await page.evaluate(() => hayya.performance.renderer.birthEchoes), 0);
    await page.locator("#setting-showBirthEchoes").check();
    await saved(page); await idle(page);
    assert.equal(await page.evaluate(() => hayya.performance.renderer.birthEchoes), 1);
    await closeSettings(page);
    await page.keyboard.press("k");
    await page.waitForFunction(() => hayya.simulation.birthEchoes.length === 0, null, { timeout: 6000 });
    await page.keyboard.press("k"); await idle(page);
    assert.equal(await page.evaluate(() => hayya.performance.renderer.birthEchoes), 0);
    await page.evaluate(() => { hayya.simulation.random = __echoOriginalRandom; delete globalThis.__echoOriginalRandom; });
    await ready(page);
    const persisted = await page.evaluate(() => ({ enabled: hayya.settings.showBirthEchoes, duration: hayya.settings.birthEchoDuration,
      opacity: hayya.settings.birthEchoOpacity, size: hayya.settings.birthEchoSize }));
    assert.deepEqual(persisted, { enabled: true, duration: 6, opacity: 0.8, size: 6 });
    return { expected, active, frozen, persisted };
  });

  await runCase("faction controls reset and persist teams, add one per faction and show exact population shares", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("k"); await idle(page);
    const sword = page.getByRole("button", { name: "Faction mode", exact: true });
    await sword.click(); await saved(page); await idle(page);
    assert.equal(await sword.getAttribute("aria-pressed"), "true");
    const founders = await page.evaluate(() => ({
      mode: hayya.settings.factionMode, paused: hayya.state.paused,
      counts: Array.from(hayya.simulation.getFactionPopulations()), time: hayya.simulation.time,
    }));
    assert.deepEqual(founders, { mode: true, paused: true, counts: [2, 2], time: 0 });
    await page.keyboard.press("s");
    await settingsCategory(page, 'Scene');
    await settingNumber(page, 'factionCount').fill("3");
    await saved(page); await idle(page);
    assert.deepEqual(await page.evaluate(() => Array.from(hayya.simulation.getFactionPopulations())), [2, 2, 2]);
    await page.keyboard.press("Escape");
    await page.keyboard.press("n"); await idle(page);
    assert.deepEqual(await page.evaluate(() => Array.from(hayya.simulation.getFactionPopulations())), [3, 3, 3]);
    await page.evaluate(() => hayya.simulation.addCell({ factionId: 0 }));
    await page.keyboard.press("f"); await idle(page);
    const shares = await page.locator("#faction-bar [data-faction]").evaluateAll(nodes => nodes.filter(node => !node.hidden).map(node => parseFloat(node.style.width)));
    assert.deepEqual(shares, [40, 30, 30]);
    await page.keyboard.press("f"); await idle(page);
    const beforeColor = await physicsSnapshot(page);
    await page.keyboard.press("s");
    await settingsCategory(page, 'Appearance');
    await page.getByLabel("Faction 1 color", { exact: true }).fill("#37a8ff");
    await saved(page); await idle(page);
    assert.deepEqual(await physicsSnapshot(page), beforeColor);
    assert.equal(await page.locator('#faction-bar [data-faction="0"]').getAttribute("data-color"), "#37a8ff");
    await page.keyboard.press("Escape");
    await page.screenshot({ path: resolve(dirname(reportPath), "faction-desktop.png") });
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => globalThis.hayya?.performance?.renderedFrames > 0);
    await page.keyboard.press("k"); await page.keyboard.press("r"); await idle(page);
    const persisted = await page.evaluate(() => ({ mode: hayya.settings.factionMode, count: hayya.settings.factionCount, color: hayya.settings.factionColors[0], counts: Array.from(hayya.simulation.getFactionPopulations()) }));
    assert.deepEqual(persisted, { mode: true, count: 3, color: "#37a8ff", counts: [2, 2, 2] });
    await sword.click(); await saved(page); await idle(page);
    assert.equal(await sword.getAttribute("aria-pressed"), "false");
    assert.equal(await page.locator("#faction-panel").isVisible(), false);
    assert.equal(await page.evaluate(() => hayya.simulation.cells.length), 2);
    assert.equal(await page.evaluate(() => hayya.simulation.cells.every(cell => cell.factionId === null)), true);
    return { founders, shares, persisted, normalModeRestored: true };
  });

  await runCase("starting cells controls each faction, persists and keeps normal mode count edits deferred", async ({ page }) => {
    await ready(page); await page.keyboard.press("k"); await idle(page);
    await page.evaluate(async () => hayyaImportSettings(JSON.stringify({ ...hayya.settings,
      factionMode: true, factionCount: 3, initialCells: 2, maxCells: 6,
      birthChance: 0, minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    })));
    await saved(page); await idle(page);
    assert.deepEqual(await page.evaluate(() => Array.from(hayya.simulation.getFactionPopulations())), [2, 2, 2]);
    await page.keyboard.press("s");
    await settingsCategory(page, 'Scene');
    await settingNumber(page, 'initialCells').fill("3");
    await saved(page); await idle(page);
    const edited = await page.evaluate(() => ({
      initialCells: hayya.settings.initialCells, limit: hayya.settings.maxCells,
      counts: Array.from(hayya.simulation.getFactionPopulations()),
      population: hayya.simulation.cells.length, time: hayya.simulation.time,
    }));
    assert.deepEqual(edited, { initialCells: 3, limit: 9, counts: [3, 3, 3], population: 9, time: 0 });
    await page.keyboard.press("Escape"); await page.keyboard.press("r"); await idle(page);
    assert.deepEqual(await page.evaluate(() => Array.from(hayya.simulation.getFactionPopulations())), [3, 3, 3]);
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => globalThis.hayya?.performance?.renderedFrames > 0);
    await page.keyboard.press("k"); await page.keyboard.press("r"); await idle(page);
    const persisted = await page.evaluate(() => ({
      initialCells: hayya.settings.initialCells, factionCount: hayya.settings.factionCount,
      mode: hayya.settings.factionMode, counts: Array.from(hayya.simulation.getFactionPopulations()),
    }));
    assert.deepEqual(persisted, { initialCells: 3, factionCount: 3, mode: true, counts: [3, 3, 3] });
    await page.getByRole("button", { name: "Faction mode", exact: true }).click();
    await saved(page); await idle(page);
    assert.equal(await page.evaluate(() => hayya.simulation.cells.length), 3);
    assert.equal(await page.evaluate(() => hayya.simulation.cells.every(cell => cell.factionId === null)), true);
    await page.keyboard.press("s");
    await settingsCategory(page, 'Scene');
    const normalBefore = await physicsSnapshot(page);
    await settingNumber(page, 'initialCells').fill("4");
    await saved(page); await idle(page);
    assert.equal(await page.evaluate(() => hayya.settings.initialCells), 4);
    assert.deepEqual(await physicsSnapshot(page), normalBefore, "normal count edits take effect on the next reset");
    await page.keyboard.press("Escape"); await page.keyboard.press("r"); await idle(page);
    assert.equal(await page.evaluate(() => hayya.simulation.cells.length), 4);
    return { edited, persisted, normalModeStartingPopulation: 3, normalEditDeferredUntilReset: true, normalResetPopulation: 4 };
  });

  await runCase("faction allies share blobs and births while enemy duels resolve and renew the round", async ({ page }) => {
    await ready(page); await page.keyboard.press("k"); await idle(page);
    await page.evaluate(async () => {
      await hayyaImportSettings(JSON.stringify({ ...hayya.settings,
        factionMode: true, factionCount: 2, initialCells: 2, minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
        birthChance: 1, upgradeChance: 0, downgradeChance: 0, baseSpeed: 5,
        baseRadius: 7, radiusVariation: 0,
        accelerationEnabled: false, autoRestart: false, restartDelay: 1, showCellBlobs: true,
      }));
      const sim = hayya.simulation;
      for (let i = 0; i < sim.cells.length; i++) {
        const cell = sim.cells[i];
        cell.x = 440 + (i % 2) * 18; cell.y = 300 + Math.floor(i / 2) * 18;
        cell.bornAt = sim.time - sim.settings.birthAnimationDuration;
        cell.tail.clear(); cell.memory.clear();
      }
    });
    await saved(page); await page.keyboard.press("f"); await idle(page);
    assert.equal(await page.evaluate(() => hayya.performance.renderer.blobPairs), 2, "opposing rows cannot join into one blob");
    const birth = await page.evaluate(() => {
      const sim = hayya.simulation, [a, b, enemy, reserve] = sim.cells;
      enemy.x = 800; enemy.y = 500; reserve.x = 850; reserve.y = 550;
      b.x = a.x + a.radius + b.radius; b.y = a.y;
      sim.random = () => 0.1;
      sim.resolveContacts();
      const child = sim.cells.find(cell => cell.generation === 1);
      return { births: sim.stats.births, childFaction: child.factionId, parentFaction: a.factionId,
        counts: Array.from(sim.getFactionPopulations()), echoFaction: sim.birthEchoes.at(0).factionId };
    });
    assert.deepEqual(birth, { births: 1, childFaction: 0, parentFaction: 0, counts: [3, 2], echoFaction: 0 });
    const battle = await page.evaluate(() => {
      const sim = hayya.simulation;
      const allies = sim.cells.filter(cell => cell.factionId === 0), enemies = sim.cells.filter(cell => cell.factionId === 1);
      allies[0].x = 440; allies[0].y = 300;
      allies[1].x = 150; allies[1].y = 150; allies[2].x = 250; allies[2].y = 150;
      enemies[0].x = 440 + allies[0].radius + enemies[0].radius; enemies[0].y = 300;
      enemies[1].x = 850; enemies[1].y = 500;
      sim.resolveContacts();
      globalThis.__factionRound = sim.environment;
      return { fights: sim.stats.fights, births: sim.stats.births, counts: Array.from(sim.getFactionPopulations()), xp: allies[0].experience };
    });
    assert.deepEqual(battle, { fights: 1, births: 1, counts: [3, 1], xp: 1 });
    await page.keyboard.press("k");
    await page.waitForFunction(() => hayya.simulation.environment !== __factionRound, null, { timeout: 6000 });
    await page.keyboard.press("k"); await idle(page);
    assert.equal(await page.evaluate(() => hayya.settings.factionMode), true);
    assert.deepEqual(await page.evaluate(() => Array.from(hayya.simulation.getFactionPopulations())), [2, 2]);
    assert.equal(await page.evaluate(() => hayya.simulation.stats.fights), 0);
    return { sameLevelAllyLinks: 2, birth, battle, roundRenewed: true };
  });

  await runCase("mixed-level faction allies reproduce through the live loop with midpoint offspring", async ({ page }) => {
    await ready(page); await page.keyboard.press("k"); await idle(page);
    await page.evaluate(async () => {
      await hayyaImportSettings(JSON.stringify({ ...hayya.settings,
        factionMode: true, factionCount: 2, initialCells: 2, minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
        birthChance: 1, upgradeChance: 1, maxCells: 12, baseSpeed: 20,
        wanderStrength: 0, memoryStrength: 0, boundaryStrength: 0,
        accelerationEnabled: false, autoRestart: false, restartDelay: 60,
      }));
      const sim = hayya.simulation, [a, b, enemy, reserve] = sim.cells;
      for (const [cell, level, x, y, angle] of [
        [a, 2, 400, 300, 0], [b, 6, 480, 300, Math.PI],
        [enemy, 10, 870, 550, 0], [reserve, 10, 840, 120, 0],
      ]) {
        cell.level = level; sim.updateTraits(cell);
        cell.x = x; cell.y = y; cell.angle = angle;
        cell.tail.clear(); cell.memory.clear(); cell.cooldown = 0;
        cell.nextPerception = cell.nextSense = sim.time;
      }
      sim.contacts.clear(); sim.pendingContacts.length = 0;
      sim.random = () => 0.1;
      globalThis.__mixedParentIds = [a.id, b.id];
    });
    await saved(page); await page.keyboard.press("k");
    await page.waitForFunction(() => hayya.simulation.stats.births > 0, null, { timeout: 6000 });
    await page.keyboard.press("k"); await idle(page);
    const birth = await page.evaluate(() => {
      const sim = hayya.simulation, child = sim.cells.find(cell => cell.generation === 1);
      const parents = __mixedParentIds.map(id => sim.byId.get(id));
      return {
        level: child.level, factionId: child.factionId,
        parentLevels: parents.map(cell => cell.level),
        parentsRecovering: parents.every(cell => cell.cooldown > 0),
        childImmature: !sim.isMature(child), fights: sim.stats.fights,
        echoFaction: sim.birthEchoes.at(0).factionId,
      };
    });
    assert.deepEqual(birth, { level: 4, factionId: 0, parentLevels: [2, 6],
      parentsRecovering: true, childImmature: true, fights: 0, echoFaction: 0 });

    const boundaries = await page.evaluate(() => {
      const sim = hayya.simulation;
      function encounter(firstLevel, secondLevel, coin, secondFaction = 0, success = 0, baseChance = 1) {
        sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
        const a = sim.addCell({ level: firstLevel, factionId: 0, x: 400, y: 300, angle: 0 });
        const b = sim.addCell({ level: secondLevel, factionId: secondFaction, x: 700, y: 300, angle: Math.PI });
        b.x = a.x + a.radius + b.radius; b.y = a.y;
        sim.settings.birthChance = baseChance;
        const fractional = firstLevel !== secondLevel && (firstLevel + secondLevel) % 2 !== 0;
        const rolls = fractional ? [coin, success] : [success];
        sim.random = () => rolls.length ? rolls.shift() : 0.25;
        const birthsBefore = sim.stats.births, fightsBefore = sim.stats.fights;
        sim.resolveContacts();
        const child = sim.cells.find(cell => cell.generation === 1);
        return { level: child?.level ?? null, births: sim.stats.births - birthsBefore,
          fights: sim.stats.fights - fightsBefore, parentCooldowns: [a.cooldown, b.cooldown] };
      }
      return {
        adjacentLower: encounter(3, 4, 0.25), adjacentUpper: encounter(3, 4, 0.75),
        sterileAlly: encounter(4, 10, 0.25), enemy: encounter(2, 6, 0.25, 1),
        childBasedSuccess: encounter(2, 8, 0.25, 0, 0.25, 0.5),
        childBoundaryFailure: encounter(2, 8, 0.25, 0, 0.3, 0.5),
        fractionalLowerSuccess: encounter(2, 7, 0.25, 0, 0.32, 0.5),
        fractionalUpperFailure: encounter(2, 7, 0.75, 0, 0.32, 0.5),
      };
    });
    assert.deepEqual(boundaries.adjacentLower, { level: 3, births: 1, fights: 0, parentCooldowns: [5, 5] });
    assert.deepEqual(boundaries.adjacentUpper, { level: 4, births: 1, fights: 0, parentCooldowns: [5, 5] });
    assert.deepEqual(boundaries.sterileAlly, { level: null, births: 0, fights: 0, parentCooldowns: [0, 0] });
    assert.equal(boundaries.enemy.births, 0);
    assert.equal(boundaries.enemy.fights, 1);
    assert.deepEqual(boundaries.childBasedSuccess, { level: 5, births: 1, fights: 0, parentCooldowns: [5, 5] });
    for (const name of ['childBoundaryFailure', 'fractionalUpperFailure'])
      assert.deepEqual(boundaries[name], { level: null, births: 0, fights: 0, parentCooldowns: [5, 5] });
    assert.deepEqual(boundaries.fractionalLowerSuccess, { level: 4, births: 1, fights: 0, parentCooldowns: [5, 5] });
    return { birth, boundaries };
  });

  await runCase("population-cap suspends mating targets memory and contacts until live space reopens", async ({ page }) => {
    await ready(page); await page.keyboard.press('k'); await idle(page);
    const results = await page.evaluate(async () => {
      const results = [];
      for (const factionMode of [false, true]) {
        const cap = factionMode ? 4 : 2;
        await hayyaImportSettings(JSON.stringify({ ...hayya.settings,
          factionMode, factionCount: 2, initialCells: 2, maxCells: cap + 1,
          minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
          birthChance: 1, upgradeChance: 0, reproductionCooldown: 5,
          accelerationEnabled: false, wanderStrength: 0, boundaryStrength: 0,
          memoryStrength: 0.8, autoRestart: false, restartDelay: 60,
        }));
        const sim = hayya.simulation;
        sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
        sim._newborns.length = 0; sim.sharedMemories.clear(); sim.stats.births = 0; sim.stats.fights = 0;
        const a = sim.addCell({ level: 2, factionId: 0, x: 300, y: 300, angle: 0 });
        const b = sim.addCell({ level: factionMode ? 6 : 2, factionId: 0, x: 400, y: 300, angle: Math.PI });
        let reserve = null;
        if (factionMode) {
          sim.addCell({ level: 10, factionId: 1, x: 800, y: 480, angle: 0 });
          reserve = sim.addCell({ level: 10, factionId: 1, x: 800, y: 560, angle: 0 });
        }
        sim.pendingContacts.length = 0;
        sim.observe(a, [b]); sim.selectMemoryGuide(a);
        a.friend = b; sim.move(a, null, 1 / 60, true);
        const seeded = { state: a.state, hasFriendMemory: !!a.memoryGuide, eligible: sim.canPartner(a, b) };
        await hayyaImportSettings(JSON.stringify({ ...hayya.settings, maxCells: cap }));
        const originalRandom = sim.random;
        let randomCalls = 0;
        sim.random = () => { randomCalls++; return 0; };
        try {
          sim.visionGrid.build(sim.cells, sim.width, sim.height, 160); sim.sense(a);
          const sensedFriend = a.friend?.id ?? null;
          // A partner selected before the cap and a cached shared memory guide
          // must both be rejected before the next scheduled perception pass.
          a.friend = b; a.nextPerception = a.nextMemoryGuide = sim.time + 100;
          sim.move(a, null, 1 / 60, true);
          b.x = a.x + a.radius + b.radius; b.y = a.y;
          sim.resolveContacts();
          const blocked = { sensedFriend, state: a.state, target: a.targetId,
            memoryGuide: !!a.memoryGuide, cooldowns: [a.cooldown, b.cooldown],
            births: sim.stats.births, randomCalls, hasRoom: sim.hasReproductionRoom(), living: sim.byId.size };
          if (factionMode) sim.kill(reserve);
          else await hayyaImportSettings(JSON.stringify({ ...hayya.settings, maxCells: cap + 1 }));
          const reopened = { eligible: sim.canPartner(a, b), living: sim.byId.size,
            deadEntryStillInArray: factionMode && sim.cells.includes(reserve) };
          a.friend = null; a.nextMemoryGuide = sim.time + 100;
          sim.move(a, [], 1 / 60, true);
          reopened.memoryState = a.state; reopened.hasFriendMemory = !!a.memoryGuide;
          a.friend = b; sim.move(a, null, 1 / 60, true); reopened.directState = a.state;
          sim.resolveContacts();
          const child = sim.cells.find(cell => cell.generation === 1);
          results.push({ factionMode, seeded, blocked, reopened,
            birth: { count: sim.stats.births, childLevel: child?.level ?? null,
              childFaction: child?.factionId ?? null, cooldowns: [a.cooldown, b.cooldown],
              living: sim.byId.size, cap: sim.settings.maxCells } });
        } finally { sim.random = originalRandom; }
      }
      return results;
    });
    for (const result of results) {
      assert.deepEqual(result.seeded, { state: 'seeking', hasFriendMemory: true, eligible: true });
      assert.deepEqual(result.blocked, { sensedFriend: null, state: 'wandering', target: null,
        memoryGuide: false, cooldowns: [0, 0], births: 0, randomCalls: 0, hasRoom: false,
        living: result.factionMode ? 4 : 2 });
      assert.equal(result.reopened.eligible, true);
      assert.equal(result.reopened.memoryState, 'remembering');
      assert.equal(result.reopened.hasFriendMemory, true, 'negative memory selection must reopen without waiting for its timer');
      assert.equal(result.reopened.directState, 'seeking');
      assert.equal(result.reopened.deadEntryStillInArray, result.factionMode,
        'the faction case must reopen from living population before dead-array compaction');
      assert.equal(result.birth.count, 1);
      assert.equal(result.birth.childLevel, result.factionMode ? 4 : 2);
      assert.equal(result.birth.childFaction, result.factionMode ? 0 : null);
      assert.deepEqual(result.birth.cooldowns, [5, 5]);
      assert.equal(result.birth.living, result.birth.cap);
    }
    return { modes: results, pausedManualPhysics: true };
  });

  await runCase("failed reproduction steers both partners apart and cooldown alone permits a touching retry", async ({ page }) => {
    await ready(page); await page.keyboard.press("k"); await idle(page);
    const failed = await page.evaluate(async () => {
      await hayyaImportSettings(JSON.stringify({ ...hayya.settings,
        factionMode: false, initialCells: 2, startLevel: 9, maxCells: 8,
        minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
        birthChance: 0, reproductionCooldown: 5, autoRestart: false,
        boundaryStrength: 0,
      }));
      const sim = hayya.simulation, [a, b] = sim.cells;
      for (const cell of [a, b]) {
        cell.level = 9; sim.updateTraits(cell); cell.cooldown = 0;
        cell.tail.clear(); cell.memory.clear();
        cell.nextPerception = cell.nextSense = sim.time;
      }
      a.x = 400; a.y = 300; a.angle = 0;
      b.x = a.x + a.radius + b.radius; b.y = a.y; b.angle = Math.PI;
      sim.contacts.clear(); sim.pendingContacts.length = 0;
      sim.random = () => 0.99;
      sim.resolveContacts();
      globalThis.__departureIds = [a.id, b.id];
      return { states: [a.state, b.state], targets: [a.targetId, b.targetId],
        ids: [a.id, b.id], angles: [a.angle, b.angle],
        cooldowns: [a.cooldown, b.cooldown], births: sim.stats.births,
        contactCount: sim.contacts.size };
    });
    assert.deepEqual(failed.states, ["departing", "departing"]);
    assert.deepEqual(failed.targets, [failed.ids[1], failed.ids[0]]);
    assert.deepEqual(failed.angles, [0, Math.PI], "failure must not snap either heading");
    assert.deepEqual(failed.cooldowns, [5, 5]);
    assert.equal(failed.births, 0); assert.equal(failed.contactCount, 0);
    await saved(page); await page.keyboard.press("k");
    await page.waitForFunction(() => {
      const [a, b] = __departureIds.map(id => hayya.simulation.byId.get(id));
      const dx = a.x - b.x, dy = a.y - b.y;
      return Math.hypot(dx, dy) > a.radius + b.radius + 3 &&
        dx * Math.cos(a.angle) + dy * Math.sin(a.angle) > 0 &&
        -dx * Math.cos(b.angle) - dy * Math.sin(b.angle) > 0;
    }, null, { timeout: 6000 });
    await page.keyboard.press("k"); await idle(page);
    const separated = await page.evaluate(() => {
      const sim = hayya.simulation, [a, b] = __departureIds.map(id => sim.byId.get(id));
      const dx = a.x - b.x, dy = a.y - b.y;
      return { gap: Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius,
        births: sim.stats.births, contactCount: sim.contacts.size,
        away: [dx * Math.cos(a.angle) + dy * Math.sin(a.angle),
          -dx * Math.cos(b.angle) - dy * Math.sin(b.angle)],
        finite: [a, b].every(cell => [cell.x, cell.y, cell.angle].every(Number.isFinite)) };
    });
    assert.ok(separated.gap > 3, "the live high-level pair must clear its previous touching distance");
    assert.equal(separated.births, 0); assert.equal(separated.contactCount, 0);
    assert.ok(separated.away.every(value => value > 0), "both partners must be swimming away from each other");
    assert.equal(separated.finite, true);

    const retry = await page.evaluate(() => {
      const sim = hayya.simulation;
      sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
      sim.settings.reproductionCooldown = 0.5;
      sim.settings.birthChance = 0; sim.settings.upgradeChance = 0;
      const a = sim.addCell({ level: 1, x: 350, y: 300, angle: 0 });
      const b = sim.addCell({ level: 1, x: 650, y: 300, angle: Math.PI });
      b.x = a.x + a.radius + b.radius; b.y = a.y;
      a.speed = b.speed = 0;
      sim.resolveContacts();
      const first = { cooldowns: [a.cooldown, b.cooldown], contacts: sim.contacts.size, births: sim.stats.births };
      sim.settings.birthChance = 1; sim.random = () => 0;
      sim.resolveContacts();
      const blockedBirths = sim.stats.births;
      sim.step(0.51);
      return { first, blockedBirths, births: sim.stats.births, contacts: sim.contacts.size,
        gap: Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius,
        cooldowns: [a.cooldown, b.cooldown] };
    });
    assert.deepEqual(retry.first, { cooldowns: [0.5, 0.5], contacts: 0, births: 0 });
    assert.equal(retry.blockedBirths, 0, "cooldown must block repeated passes before expiry");
    assert.equal(retry.births, 1, "a new attempt is allowed after expiry without requiring separation");
    assert.equal(retry.contacts, 0);
    assert.ok(retry.gap <= 1e-5, "the retry fixture must remain continuously touching");
    assert.ok(retry.cooldowns.every(value => value > 0));
    return { failed, separated, retry };
  });

  await runCase("faction population bar fits mobile and follows visible scene controls", async ({ page }) => {
    await ready(page, "/?debug=1&native=android");
    await page.keyboard.press("k"); await idle(page);
    await page.evaluate(async () => hayyaImportSettings(JSON.stringify({ ...hayya.settings,
      factionMode: true, factionCount: 8, initialCells: 2, minimumWalkableMobile: 100,
    })));
    await saved(page); await idle(page);
    assert.deepEqual(await page.evaluate(() => Array.from(hayya.simulation.getFactionPopulations())), Array(8).fill(2));
    const geometry = await page.evaluate(() => ({
      viewport: innerWidth, scrollWidth: document.documentElement.scrollWidth,
      controls: Array.from(document.querySelectorAll('.transport button')).map(button => ({ left: button.getBoundingClientRect().left, right: button.getBoundingClientRect().right })),
      shares: Array.from(document.querySelectorAll('#faction-bar [data-faction]')).filter(node => !node.hidden).map(node => parseFloat(node.style.width)),
    }));
    assert.ok(geometry.scrollWidth <= geometry.viewport);
    assert.ok(geometry.controls.every(control => control.left >= 0 && control.right <= geometry.viewport));
    assert.deepEqual(geometry.shares, Array(8).fill(12.5));
    await page.screenshot({ path: resolve(dirname(reportPath), "faction-mobile.png") });
    await page.evaluate(() => document.body.classList.add("quiet"));
    await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('#faction-panel')).opacity) < 0.02);
    await page.mouse.move(4, 4);
    await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('#faction-panel')).opacity) > 0.98);
    await page.goto(base + "/?debug=1&native=android&screensaver=1", { waitUntil: "load" });
    await page.waitForFunction(() => globalThis.hayya?.performance?.renderedFrames > 0);
    assert.equal(await page.locator("#faction-panel").isVisible(), false);
    return { ...geometry, followsQuietChrome: true, hiddenInScreensaver: true };
  }, { viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/141 Mobile Safari/537.36" });

  await runCase("two starting cells can see each other across a clear route on every reset", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("k");
    await idle(page);
    const starts = [];
    for (let reset = 0; reset < 4; reset++) {
      await page.keyboard.press("r");
      await idle(page);
      const result = await page.evaluate(() => {
        const sim = hayya.simulation, [a, b] = sim.cells;
        return {
          cells: sim.cells.length, level: a.level,
          distance: Math.hypot(a.x - b.x, a.y - b.y),
          vision: Math.min(a.vision, b.vision),
          separation: a.radius + b.radius,
          corridor: sim.environment.isCorridorFree(a.x, a.y, b.x, b.y, Math.max(a.radius, b.radius)),
          births: sim.stats.births, sceneTime: sim.time,
        };
      });
      assert.equal(result.cells, 2);
      assert.ok(result.distance <= result.vision);
      assert.ok(result.distance > result.separation);
      assert.equal(result.corridor, true);
      assert.equal(result.births, 0);
      assert.equal(result.sceneTime, 0);
      starts.push(result);
    }
    await page.screenshot({ path: resolve(dirname(reportPath), "initial-pair.png") });
    return { starts };
  });

  await runCase("nearby same-level cells form cached visual groups and the appearance toggle persists", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 520 });
    await ready(page);
    assert.equal(await page.evaluate(() => hayya.settings.birthChance), 0.5);
    await page.evaluate(() => {
      hayya.benchmark.configure({ count: 6, speed: 1, physics: false, settings: {
        minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
        showCellBlobs: true, birthChance: 0.5,
      } });
      const sim = hayya.simulation;
      for (let i = 0; i < sim.cells.length; i++) {
        const cell = sim.cells[i], second = i >= 3;
        cell.level = second ? 6 : 3;
        sim.updateTraits(cell);
        const angle = (i % 3) * Math.PI * 2 / 3;
        const spacing = cell.radius * 2.4 / Math.sqrt(3);
        cell.x = innerWidth * (second ? 0.67 : 0.33) + Math.cos(angle) * spacing;
        cell.y = innerHeight * 0.5 + Math.sin(angle) * spacing;
        cell.tail.clear(); cell.memory.clear();
      }
    });
    await page.keyboard.press("k");
    await idle(page);
    const before = await physicsSnapshot(page);
    const drawing = await page.evaluate(() => structuredClone(hayya.performance.renderer));
    assert.equal(drawing.blobPairs, 6);
    assert.equal(drawing.blobDrawCalls, 6);
    assert.ok(drawing.blobCacheEntries > 0);
    await page.screenshot({ path: resolve(dirname(reportPath), "cell-blob-groups.png") });
    await page.keyboard.press("s");
    await settingsCategory(page, 'Appearance');
    await page.locator("#setting-showCellBlobs").uncheck();
    await saved(page);
    await idle(page);
    assert.deepEqual(await physicsSnapshot(page), before);
    assert.equal(await page.evaluate(() => hayya.performance.renderer.blobDrawCalls), 0);
    await page.keyboard.press("Escape");
    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => globalThis.hayya?.performance?.renderedFrames > 0);
    assert.equal(await page.evaluate(() => hayya.settings.showCellBlobs), false);
    return { pairs: drawing.blobPairs, draws: drawing.blobDrawCalls, cacheEntries: drawing.blobCacheEntries, lifeUnchanged: true, togglePersisted: true };
  });

  await runCase(
    "tangential partners reproduce through the live browser loop",
    async ({ page }) => {
      await ready(page);
      await page.evaluate(() => {
        hayya.benchmark.configure({
          count: 2,
          speed: 1,
          settings: {
            minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
            maxCells: 3, birthChance: 1, upgradeChance: 0,
            boundaryStrength: 0, wanderStrength: 0, memoryStrength: 0,
          },
        });
        const simulation = hayya.simulation;
        const [a, b] = simulation.cells;
        a.x = innerWidth / 2 - 20; a.y = innerHeight / 2; a.angle = -Math.PI / 2;
        b.x = innerWidth / 2 + 20; b.y = innerHeight / 2; b.angle = Math.PI / 2;
        for (const cell of [a, b]) {
          cell.tail.clear(); cell.memory.clear();
          cell.nextSense = cell.nextPerception = simulation.time;
        }
      });
      await page.waitForFunction(() => hayya.simulation.stats.births === 1, null, { timeout: 6000 });
      await page.keyboard.press('k');
      await idle(page);
      const result = await page.evaluate(() => {
        const simulation = hayya.simulation;
        let minimumGap = Infinity;
        for (let i = 0; i < simulation.cells.length; i++) for (let j = i + 1; j < simulation.cells.length; j++) {
          const a = simulation.cells[i], b = simulation.cells[j];
          minimumGap = Math.min(minimumGap, Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius);
        }
        return { births: simulation.stats.births, cells: simulation.cells.length, sceneSeconds: simulation.time, minimumGap };
      });
      assert.equal(result.births, 1);
      assert.equal(result.cells, 3);
      assert.ok(result.sceneSeconds < 5, 'the formerly stable orbit must converge promptly');
      assert.ok(result.minimumGap >= -1e-5, 'reproduction must preserve separate bodies');
      await page.keyboard.press('f');
      await page.screenshot({ path: resolve(dirname(reportPath), 'partner-arrival.png') });
      return result;
    },
  );

  await runCase("combat experience promotes a cell and updates its live inspector and traits", async ({ page }) => {
    await ready(page);
    await page.evaluate(() => {
      hayya.benchmark.configure({ count: 2, speed: 1, settings: {
        minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
        maxCells: 4, birthChance: 1, combatFailChance: 0, downgradeChance: 0,
        accelerationEnabled: false, boundaryStrength: 0, wanderStrength: 0,
        memoryStrength: 0, autoRestart: false,
      } });
      const sim = hayya.simulation, [a, b] = sim.cells;
      a.level = 2; sim.updateTraits(a); a.experience = 49;
      b.level = 1; sim.updateTraits(b); b.experience = 0;
      a.x = innerWidth / 2 - 100; a.y = innerHeight / 2; a.angle = 0;
      b.x = innerWidth / 2 + 100; b.y = innerHeight / 2; b.angle = 0;
      for (const cell of [a, b]) { cell.tail.clear(); cell.memory.clear(); cell.nextSense = cell.nextPerception = sim.time; }
      globalThis.__xpOriginalRandom = sim.random; sim.random = () => 0.75;
    });
    await page.keyboard.press("k");
    await idle(page);
    const initial = await page.evaluate(() => {
      const cell = hayya.simulation.cells[0];
      return { id: cell.id, x: cell.x, y: cell.y, radius: cell.radius, speed: cell.speed,
        vision: cell.vision, turnRate: cell.turnRate, bornAt: cell.bornAt };
    });
    await page.keyboard.press("m");
    await page.locator("#scene").click({ position: { x: initial.x, y: initial.y } });
    await page.locator("#inspector").getByText(/XP 49\/50/).waitFor();
    await page.evaluate(() => {
      const sim = hayya.simulation, [a, b] = sim.cells;
      b.x = a.x + a.radius + b.radius; b.y = a.y;
      sim.pendingContacts.push(a, b);
    });
    await page.keyboard.press("k");
    await page.waitForFunction(() => hayya.simulation.stats.promotions === 1, null, { timeout: 6000 });
    await page.keyboard.press("k");
    await idle(page);
    const result = await page.evaluate(() => {
      const sim = hayya.simulation, cell = sim.cells[0];
      sim.random = __xpOriginalRandom; delete globalThis.__xpOriginalRandom;
      return { id: cell.id, level: cell.level, experience: cell.experience, radius: cell.radius,
        speed: cell.speed, vision: cell.vision, turnRate: cell.turnRate, bornAt: cell.bornAt,
        promotions: sim.stats.promotions, meals: sim.stats.meals, deaths: sim.stats.deaths,
        walkable: sim.isPositionWalkable(cell) };
    });
    assert.equal(result.id, initial.id);
    assert.equal(result.level, 3);
    assert.equal(result.experience, 0);
    assert.equal(result.promotions, 1);
    assert.equal(result.meals, 1);
    assert.equal(result.deaths, 1);
    assert.equal(result.bornAt, initial.bornAt);
    assert.ok(result.radius > initial.radius && result.speed < initial.speed);
    assert.ok(result.vision < initial.vision && result.turnRate < initial.turnRate);
    assert.equal(result.walkable, true);
    await page.locator("#inspector").getByText(/level 3 · XP 0\/50 · Kills 1/).waitFor();
    return { initial, result };
  });

  await runCase("level-ten rivals fight through the live loop and never offer reproduction", async ({ page }) => {
    await ready(page);
    const initial = await page.evaluate(() => {
      hayya.benchmark.configure({ count: 2, speed: 1, settings: {
        minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
        maxCells: 4, birthChance: 1, upgradeChance: 1, downgradeChance: 0,
        baseSpeed: 46, accelerationEnabled: false,
        boundaryStrength: 0, wanderStrength: 0, memoryStrength: 0,
        corpseDuration: 10, autoRestart: false,
      } });
      const sim = hayya.simulation, [a, b] = sim.cells;
      for (const cell of [a, b]) {
        cell.level = 10; sim.updateTraits(cell); cell.cooldown = 0;
        cell.tail.clear(); cell.memory.clear();
        cell.nextSense = cell.nextPerception = sim.time;
      }
      a.x = innerWidth / 2 - a.radius - 35; a.y = innerHeight / 2; a.angle = 0;
      b.x = innerWidth / 2 + b.radius + 35; b.y = innerHeight / 2; b.angle = Math.PI;
      globalThis.__duelOriginalRandom = sim.random;
      sim.random = () => 0.75;
      return { first: a.id, second: b.id };
    });
    await page.keyboard.press("k");
    await idle(page);
    const position = await page.evaluate(() => ({ x: hayya.simulation.cells[0].x, y: hayya.simulation.cells[0].y }));
    await page.keyboard.press("m");
    await page.locator("#scene").click({ position });
    const inspector = page.locator("#inspector");
    await inspector.getByText(/level 10: cannot reproduce/).waitFor();
    assert.doesNotMatch(await inspector.textContent(), /reproduction ready|reproduction waits for maturity/);
    const eligibility = await page.evaluate(() => hayya.simulation.cells.map(cell => hayya.simulation.canReproduce(cell)));
    assert.deepEqual(eligibility, [false, false]);
    await page.keyboard.press("k");
    await page.waitForFunction(() => hayya.simulation.stats.fights === 1, null, { timeout: 6000 });
    await page.keyboard.press("k");
    await idle(page);
    const result = await page.evaluate(() => {
      const sim = hayya.simulation;
      sim.random = __duelOriginalRandom; delete globalThis.__duelOriginalRandom;
      return { births: sim.stats.births, fights: sim.stats.fights, meals: sim.stats.meals,
        deaths: sim.stats.deaths, ids: sim.cells.map(cell => cell.id), levels: sim.cells.map(cell => cell.level),
        corpses: sim.corpses.map(cell => ({ id: cell.id, level: cell.level })) };
    });
    assert.equal(result.births, 0);
    assert.equal(result.fights, 1);
    assert.equal(result.meals, 1);
    assert.equal(result.deaths, 1);
    assert.deepEqual(result.ids, [initial.second]);
    assert.deepEqual(result.levels, [10]);
    assert.deepEqual(result.corpses, [{ id: initial.first, level: 10 }]);
    return { initial, eligibility, result };
  });

  await runCase(
    "both parents remain unavailable to a fresh partner during reproduction cooldown",
    async ({ page }) => {
      await ready(page);
      await page.evaluate(() => {
        hayya.benchmark.configure({ count: 3, speed: 0.1, settings: {
          minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
          maxCells: 6, birthChance: 1, upgradeChance: 0, reproductionCooldown: 5,
          baseSpeed: 5, accelerationEnabled: false, boundaryStrength: 0, wanderStrength: 0, memoryStrength: 0,
        } });
        const sim = hayya.simulation;
        const [a, b, other] = sim.cells;
        a.x = 480; a.y = 320; a.angle = 0;
        b.x = a.x + a.radius + b.radius; b.y = a.y; b.angle = 0;
        other.x = 800; other.y = 320; other.angle = 0;
        globalThis.__cooldownParents = [a.id, b.id];
        globalThis.__cooldownOther = other.id;
        for (const cell of sim.cells) { cell.tail.clear(); cell.memory.clear(); cell.nextPerception = cell.nextSense = sim.time; }
      });
      await page.waitForFunction(() => hayya.simulation.stats.births === 1);
      await page.keyboard.press('k');
      await idle(page);
      const result = await page.evaluate(() => {
        const sim = hayya.simulation;
        const [a, b] = __cooldownParents.map(id => sim.cells.find(cell => cell.id === id));
        const other = sim.cells.find(cell => cell.id === __cooldownOther);
        const child = sim.cells.find(cell => cell.generation === 1);
        child.x = 100; child.y = 500;
        const attempts = [];
        for (const [parent, absent] of [[a, b], [b, a]]) {
          absent.x = 100; absent.y = 100;
          parent.x = 480; parent.y = 320;
          other.x = parent.x + parent.radius + other.radius; other.y = parent.y;
          sim.resolveContacts();
          attempts.push({ parentId: parent.id, cooldown: parent.cooldown, births: sim.stats.births, freshPartnerCooldown: other.cooldown });
        }
        return { attempts, cells: sim.cells.length };
      });
      for (const attempt of result.attempts) {
        assert.ok(attempt.cooldown > 0);
        assert.equal(attempt.births, 1, 'a parent cannot evade its cooldown by switching partners');
        assert.equal(attempt.freshPartnerCooldown, 0);
      }
      assert.equal(result.cells, 4, 'there is room for another child, so the cooldown must be the blocking condition');
      await page.keyboard.press('m');
      assert.equal(await page.getByText(/reproduction cooldown .*all partners/).isVisible(), true);
      await page.keyboard.press('f');
      await page.screenshot({ path: resolve(dirname(reportPath), 'reproduction-cooldown.png') });
      return result;
    },
  );

  await runCase(
    "newborn maturity migrates legacy settings and blocks mating after reproduction cooldown",
    async ({ page }) => {
      await page.addInitScript(() => {
        globalThis.HayyaNative = {
          exportSettings(json) { globalThis.__exportedSettings = JSON.parse(json); },
        };
        localStorage.setItem("hayya.settings.v1", JSON.stringify({ newbornKillDelay: 8 }));
      });
      await ready(page);
      await page.keyboard.press("k");
      await idle(page);
      assert.equal(await page.evaluate(() => hayya.settings.newbornMaturityPeriod), 8);
      assert.equal(await page.evaluate(() => Object.hasOwn(hayya.settings, "newbornKillDelay")), false);
      await page.keyboard.press("s");
      await settingsCategory(page, 'Life & encounters');
      const maturityValue = settingNumber(page, 'newbornMaturityPeriod');
      assert.equal(await maturityValue.inputValue(), "8");
      await page.locator("#settings-file").setInputFiles({
        name: "legacy-settings.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify({ settings: { newbornKillDelay: 7 } })),
      });
      await saved(page);
      assert.equal(await maturityValue.inputValue(), "7");
      await settingsAction(page, 'export-settings');
      const migrated = await page.evaluate(() => ({
        exported: __exportedSettings.settings,
        persisted: JSON.parse(localStorage.getItem("hayya.settings.v1")),
      }));
      for (const settings of [migrated.exported, migrated.persisted]) {
        assert.equal(settings.newbornMaturityPeriod, 7);
        assert.equal(Object.hasOwn(settings, "newbornKillDelay"), false);
      }
      await closeSettings(page);
      await page.evaluate(() => {
        hayya.benchmark.configure({ count: 1, speed: 0.1, settings: {
          minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
          maxCells: 3, newbornMaturityPeriod: 7, reproductionCooldown: 0.5,
          birthChance: 1, upgradeChance: 0, baseSpeed: 5, accelerationEnabled: false,
          boundaryStrength: 0, wanderStrength: 0, memoryStrength: 0,
        } });
        const sim = hayya.simulation, adult = sim.cells[0];
        adult.x = 450; adult.y = 320; adult.angle = 0;
        const newborn = sim.addCell({ level: adult.level, generation: 1, cooldown: 0.5,
          x: adult.x + adult.radius * 2, y: adult.y, angle: 0 });
        globalThis.__maturityNewbornId = newborn.id;
      });
      await page.waitForFunction(() => hayya.simulation.cells.find(cell => cell.id === __maturityNewbornId)?.cooldown === 0);
      await page.keyboard.press("k");
      await idle(page);
      const immature = await page.evaluate(() => {
        const sim = hayya.simulation, child = sim.cells.find(cell => cell.id === __maturityNewbornId);
        const adult = sim.cells.find(cell => cell.id !== child.id);
        child.x = adult.x + adult.radius + child.radius; child.y = adult.y;
        sim.resolveContacts();
        return { births: sim.stats.births, cooldown: child.cooldown, mature: sim.isMature(child),
          canReproduce: sim.canReproduce(child), age: sim.time - child.bornAt,
          position: { x: child.x, y: child.y } };
      });
      assert.equal(immature.births, 0, "an immature contact must not produce offspring after its shorter cooldown ends");
      assert.equal(immature.cooldown, 0);
      assert.equal(immature.mature, false);
      assert.equal(immature.canReproduce, false);
      assert.ok(immature.age + 1e-9 >= 0.5 && immature.age < 7, `newborn age ${immature.age} must outlast its cooldown while remaining immature`);
      await page.keyboard.press("m");
      await page.locator("#scene").click({ position: immature.position });
      const inspector = page.locator("#inspector");
      await inspector.getByText(/matures in .*scene s/).waitFor();
      assert.match(await inspector.textContent(), /reproduction waits for maturity/);
      assert.doesNotMatch(await inspector.textContent(), /reproduction ready/);
      await page.keyboard.press("f");
      assert.match(await page.locator("#stats").textContent(), /Immature\s+1/);
      await page.screenshot({ path: resolve(dirname(reportPath), "newborn-maturity.png") });
      return { migratedPeriod: 7, canonicalExport: true, immature };
    },
  );

  await runCase(
    "shortcuts are disabled in normal and screensaver modes",
    async ({ page }) => {
      const states = [];
      for (const path of [
        "/?native=browser-test",
        "/?native=browser-test&debug=1&screensaver=1",
      ]) {
        await ready(page, path);
        await page.evaluate(() => hayyaLifecycle("pause"));
        await idle(page);
        const before = await page.evaluate(() => ({
          state: hayya.state,
          count: hayya.simulation.cells.length,
        }));
        for (const key of ["n", "f", "m", "d", "s", "h", "k", "l", "r"])
          await page.keyboard.press(key);
        assert.deepEqual(
          await page.evaluate(() => ({
            state: hayya.state,
            count: hayya.simulation.cells.length,
          })),
          before,
        );
        assert.equal(await page.locator("dialog[open]").count(), 0);
        states.push(before.state);
      }
      return states;
    },
  );

  await runCase(
    "debug shortcuts cannot change a running benchmark",
    async ({ page }) => {
      await ready(page, '/?debug=1&native=browser-test');
      await page.evaluate(() => {
        globalThis.__benchmarkPromise = hayya.benchmark.run({
          scenario: { count: 30, speed: 1, qualityMode: 'low' },
          warmupMs: 0,
          sampleMs: 1500,
        });
      });
      await page.waitForFunction(() => hayya.benchmark.active);
      for (const key of ['n', 'l', 'k', 'r', 's', 'h', 'm', 'd', 'f'])
        await page.keyboard.press(key);
      const state = await page.evaluate(() => ({
        speed: hayya.state.speed,
        paused: hayya.state.paused,
        count: hayya.simulation.cells.length,
        dialogs: document.querySelectorAll('dialog[open]').length,
      }));
      assert.deepEqual(state, { speed: 1, paused: false, count: 30, dialogs: 0 });
      const result = await page.evaluate(async () => (await __benchmarkPromise).results[0]);
      assert.deepEqual(result.interruptions, []);
      assert.equal(result.fixedPopulationMaintained, true);
      return { ...state, interruptions: result.interruptions };
    },
  );

  await runCase(
    "Android-sized performance check exports a 150-cell report without clipping controls",
    async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.addInitScript(() => {
        globalThis.HayyaNative = {
          openScreensaverSettings() {},
          exportBenchmark(json) { globalThis.__exportedBenchmark = JSON.parse(json); },
        };
      });
      await ready(page, '/?debug=1&native=android');
      await page.keyboard.press('k');
      await idle(page);
      await page.evaluate(() => {
        hayya.benchmark.run = async specification => {
          globalThis.__benchmarkSpecification = specification;
          return { schemaVersion: 1, testFixture: true, results: [] };
        };
      });
      await page.keyboard.press('s');
      await page.locator('#settings-more').click();
      await page.locator('#benchmark-run').waitFor();
      const layout = await page.evaluate(() => ({
        headerBottom: document.querySelector('#settings-dialog .settings-topbar').getBoundingClientRect().bottom,
        menuBottom: document.getElementById('settings-actions').getBoundingClientRect().bottom,
        viewportHeight: innerHeight,
      }));
      assert.ok(layout.headerBottom <= layout.viewportHeight && layout.menuBottom <= layout.viewportHeight, 'Android action menu must fit inside the viewport');
      await settingsAction(page, 'benchmark-run');
      await page.waitForFunction(() => !!globalThis.__exportedBenchmark);
      const result = await page.evaluate(() => ({
        specification: __benchmarkSpecification,
        report: __exportedBenchmark,
        cells: hayya.simulation.cells.length,
        initialCells: hayya.settings.initialCells,
        paused: hayya.state.paused,
      }));
      assert.equal(result.specification.scenario.count, 150);
      assert.equal(result.specification.sampleMs, 30000);
      assert.equal(result.report.testFixture, true);
      assert.equal(result.cells, result.initialCells);
      assert.equal(result.paused, true);
      return { ...layout, benchmarkCount: 150, exportedViaNativeBridge: true, freshScene: true };
    },
  );

  await runCase(
    "service worker reloads all modules and persisted light mode and hymod offline",
    async ({ page, context }) => {
      await ready(page, "/");
      await hymodReady(page);
      await page.evaluate(() => hayyaImportSettings(JSON.stringify({ ...hayya.settings, colorMode: "light" })));
      const mod = await hymodFixture(page, { id: 'hymod-offline' });
      assert.equal(await page.evaluate(bytes => hayyaImportMod(Uint8Array.from(bytes), 'offline.hymod'), mod), true);
      await hymodReady(page, 'hymod-offline');
      await page.evaluate(() => hayyaImportSettings(JSON.stringify({ ...hayya.settings, baseSpeed: 81 })));
      await saved(page);
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
        if (!navigator.serviceWorker.controller)
          await new Promise((resolve) =>
            navigator.serviceWorker.addEventListener(
              "controllerchange",
              resolve,
              { once: true },
            ),
          );
      });
      const cachedPaths = await page.evaluate(async () => {
        const name = (await caches.keys()).find((name) =>
          name.startsWith("hayya-"),
        );
        return (await (await caches.open(name)).keys()).map(
          (request) => new URL(request.url).pathname,
        );
      });
      for (const module of [
        "/renderer.js",
        "/terrain-effects.js",
        "/factions.js",
        "/theme.js",
        "/mods.js",
        "/mod-ui.js",
        "/mod-renderer.js",
        "/vendor/fflate-0.8.2.js",
        "/history.js",
        "/quality.js",
        "/playback.js",
        "/benchmark.js",
      ])
        assert.ok(cachedPaths.includes(module), `${module} must be cached`);
      assert.ok(cachedPaths.every(path => !path.endsWith('.hymod')), 'standalone mods must never be precached');
      await context.setOffline(true);
      await page.reload({ waitUntil: "load" });
      await page.waitForFunction(
        () => globalThis.hayya?.performance?.renderedFrames > 0,
      );
      assert.ok(
        await page.evaluate(() => hayya.performance.renderer.drawCalls > 0),
      );
      assert.equal(await page.locator("html").getAttribute("data-color-mode"), "light");
      assert.equal(await page.evaluate(() => hayya.settings.colorMode), "light");
      await hymodReady(page, 'hymod-offline');
      assert.equal(await page.evaluate(() => hayya.settings.baseSpeed), 81);
      assert.ok(await page.evaluate(() => hayya.performance.renderer.modDrawCalls > 0));
      assert.equal(await page.evaluate(() => hayyaUnloadMod()), true); await hymodReady(page);
      assert.equal(await page.evaluate(() => hayya.mod.active), false);
      assert.equal(await page.evaluate(() => hayya.settings.colorMode), 'light');
      await page.locator('#settings-open').click();
      await settingsCategory(page, 'Graphical mods');
      assert.equal(await page.locator('#mod-example, #mod-example-reef').count(), 0);
      await page.locator('#mod-file').setInputFiles({ name: 'coral-drift.hymod', mimeType: 'application/zip',
        buffer: Buffer.from(await standaloneModBase64('coral-drift'), 'base64') });
      await hymodReady(page, 'coral-drift');
      assert.equal(await page.evaluate(() => hayya.mod.id), 'coral-drift');
      assert.equal(await page.evaluate(() => hayyaUnloadMod()), true); await hymodReady(page);
      assert.equal(await page.evaluate(() => hayya.settings.colorMode), 'light');
      return { cachedPaths, reloadedOffline: true, colorMode: "light", modRestoredOffline: true, laterEditsPreserved: true,
        unloadedOffline: true, noModArchivesPrecached: true, manualCoralFileLoadedAndUnloadedOffline: true };
    },
    { modFixtures: ['coral-drift'] },
  );
  if (!report.cases.length) throw Error(`No browser cases matched ${JSON.stringify(caseFilter)}`);
  report.ok = report.cases.every((result) => result.ok);
} catch (error) {
  report.error = error.stack ?? String(error);
} finally {
  if (browser) await browser.close();
  await new Promise((done) => server.close(done));
  await writeFile(reportPath, JSON.stringify(report, null, 2));
}
console.log(`Browser integration report: ${reportPath}`);
if (!report.ok) process.exitCode = 1;
