import { Simulation } from "./sim.js";
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  normalizeSavedSettings,
  isMobileEnvironment,
} from "./settings.js";
import { CanvasRenderer } from "./renderer.js";
import { factionBaseColor } from "./factions.js";
import { appearanceSettingKey } from "./theme.js";
import { createModController } from "./mod-ui.js";
import { AdaptiveQuality, FrameMetrics } from "./quality.js";
import { createBenchmarkController } from "./benchmark.js";
import { createSettingsUI } from './settings-ui.js';
import { createSettingsPreview } from './settings-preview.js';
import { normalizeWallpaperProfile, WallpaperFramePacer, normalizeWallpaperSpeed, requiresWallpaperSpeedConfirmation } from "./wallpaper.js";
import {
  PLAYBACK_SPEEDS,
  defaultPlaybackSpeed,
  normalizePlaybackSpeed,
  playbackRate,
  playbackSpeedFromRate,
  stepPlaybackSpeed,
  accumulatePlaybackTime,
  PHYSICS_STEP_SECONDS,
  MAX_PHYSICS_STEPS,
} from "./playback.js";

const $ = (id) => document.getElementById(id),
  params = new URLSearchParams(location.search);
const debug = params.get("debug") === "1",
  wallpaper = params.get("wallpaper") === "1",
  wallpaperSettings = params.get("wallpaperSettings") === "1",
  saver = params.get("screensaver") === "1" || wallpaper,
  native = params.get("native");
const wallpaperContext = wallpaper || wallpaperSettings;
const mobileEnvironment = isMobileEnvironment({
  native,
  userAgent: navigator.userAgent,
  userAgentMobile: navigator.userAgentData?.mobile,
  maxTouchPoints: navigator.maxTouchPoints,
  coarsePointer: matchMedia("(pointer: coarse)").matches,
});
const deviceSettings = { mobile: mobileEnvironment };
const settingsStorageKey = "hayya.settings.v1";
let windowsSettings;
document.body.classList.toggle("screensaver", saver);
document.body.classList.toggle("wallpaper-settings", wallpaperSettings);
function readWallpaperPreferences(value) {
  try {
    if (arguments.length === 0) value = globalThis.HayyaNative?.getWallpaperPreferences?.();
    if (typeof value === 'string') {
      if (value.length > 262144) return null;
      value = JSON.parse(value);
    }
    return value && Number.isSafeInteger(value.revision) && value.revision >= 0 &&
      value.payload && typeof value.payload === 'object' && !Array.isArray(value.payload) ? value : null;
  } catch { return null; }
}
const initialWallpaperPreferences = readWallpaperPreferences();
let wallpaperRevision = initialWallpaperPreferences?.revision ?? -1;
let preferencesReady = false, receivingWallpaperPreferences = 0, pendingWallpaperPreferences = null;
let wallpaperSpeed = normalizeWallpaperSpeed(), pendingWallpaperSpeed = null;
try { wallpaperSpeed = normalizeWallpaperSpeed(JSON.parse(localStorage.getItem('hayya.wallpaper.speed.v1') || 'null')); } catch { /* Use the economical default. */ }
if (initialWallpaperPreferences) wallpaperSpeed = normalizeWallpaperSpeed(initialWallpaperPreferences.payload.speed);
let persistence = true, savedSettings;
try {
  savedSettings = initialWallpaperPreferences?.payload.settings ||
    JSON.parse(localStorage.getItem(settingsStorageKey) || "null");
} catch {
  // Use the platform defaults when storage is unavailable.
}
let settings = normalizeSavedSettings(savedSettings, deviceSettings);
applyColorMode();
const renderer = new CanvasRenderer($("scene"));
const quality = new AdaptiveQuality(settings.qualityMode);
const measurements = new FrameMetrics();
let width = innerWidth,
  height = innerHeight,
  dpr = 1;
const sim = new Simulation(width, height, settings, Math.random, deviceSettings);
let speed = wallpaperContext ? wallpaperSpeed : defaultPlaybackSpeed(mobileEnvironment),
  paused = false,
  nativePaused = wallpaper,
  physicsEnabled = true;
let mindmap = false,
  axes = false,
  stats = false,
  selectedId = null;
let lastFrame = 0,
  accumulator = 0,
  uiTime = 0;
let wakeTimer,
  saveTimer,
  rafId = 0,
  dirty = true,
  benchmark;
const work = { renderedFrames: 0, physicsSteps: 0, uiUpdates: 0 };
let wallpaperProfile = normalizeWallpaperProfile();
const wallpaperPacer = new WallpaperFramePacer(wallpaperProfile.fps);
const displayedMemoryGroups = new Set();
const graphicalMods = createModController({
  renderer, mobile: mobileEnvironment, getSettings: () => settings,
  setSettings: next => { settings = next; save(); },
  refresh: () => { document.body.classList.toggle('mod-active', !!graphicalMods.active); resetClock(); renderSettings(); settingsPreview.sync(); updateUI(); invalidate(); },
  notify: toast, blocked: () => !!benchmark?.active,
  committed: () => {
    if (windowsSettings) void windowsSettings.saveMod();
    else if (!wallpaper) globalThis.HayyaNative?.contentChanged?.();
  },
});
const settingsUI = createSettingsUI({
  getSettings: () => settings, getSpeed: () => speed, getWallpaperSpeed: () => wallpaperSpeed,
  wallpaperSettings, mobile: mobileEnvironment, graphicalMods,
  change: (key, value) => { settings[key] = value; save(); },
  setColorMode, setSpeed, requestWallpaperSpeed, blocked: () => !!benchmark?.active,
});
const settingsPreview = createSettingsPreview({
  canvas: $('settings-preview-canvas'), getSettings: () => settings, getMod: () => graphicalMods.active,
  getSpeed: () => speed, mobile: mobileEnvironment,
  isVisible: () => !nativePaused && !document.hidden && !graphicalMods.busy,
  isSuspended: () => paused || !!document.querySelector('dialog[open]:not(#settings-dialog)'),
});
const inspectorName = document.createElement("strong");
const inspectorDetail = document.createElement("span");
$("inspector").append(inspectorName, inspectorDetail);
const factionPanel = $("faction-panel");
const factionBar = $("faction-bar");
const factionLegend = $("faction-legend");
const factionSegments = Array.from({ length: 8 }, (_, id) => {
  const segment = document.createElement("span");
  segment.className = "faction-share";
  segment.dataset.faction = id;
  segment.setAttribute("aria-hidden", "true");
  const key = document.createElement("span");
  key.className = "faction-key";
  key.dataset.faction = id;
  const dot = document.createElement("i"), label = document.createElement("span");
  key.append(dot, label);
  factionBar.append(segment);
  factionLegend.append(key);
  return { segment, key, dot, label };
});
const hasModal = () => !!document.querySelector("dialog[open]");
const setText = (element, value) => {
  if (element.textContent !== value) element.textContent = value;
};
function toast(message) {
  setText($("toast"), message);
  $("toast").classList.add("visible");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => $("toast").classList.remove("visible"), 2200);
}
function scheduleFrame() {
  if (!rafId && !document.hidden && !nativePaused)
    rafId = requestAnimationFrame(frame);
}
function invalidate() {
  dirty = true;
  scheduleFrame();
}
function resetClock() {
  lastFrame = 0;
  accumulator = 0;
  quality.suspend();
  wallpaperPacer.reset();
}
function resize() {
  const nextWidth = innerWidth,
    nextHeight = innerHeight;
  const geometryChanged = width !== nextWidth || height !== nextHeight;
  width = nextWidth;
  height = nextHeight;
  dpr = quality.effectiveDpr(devicePixelRatio || 1, settings.renderScale);
  if (wallpaper) dpr = Math.min(dpr, wallpaperProfile.maxDpr);
  renderer.resize({ width, height, dpr });
  if (geometryChanged) sim.resize(width, height);
  invalidate();
}
addEventListener("resize", resize);
function flushSettings() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    if (windowsSettings) void windowsSettings.save();
    else if (!wallpaper && !globalThis.HayyaNative?.windowsSettings) localStorage.setItem(settingsStorageKey, JSON.stringify(settings));
    if (preferencesReady && !receivingWallpaperPreferences && !wallpaper) publishWallpaperPreferences();
    persistence = true;
  } catch {
    persistence = false;
  }
  setText(
    $("save-status"),
    persistence
      ? "Saved"
      : "Storage unavailable — export settings to keep them",
  );
}
function publishWallpaperPreferences(includeSpeed = wallpaperSettings) {
  const payload = { settings, ...(includeSpeed ? { speed: wallpaperSpeed } : {}) };
  try {
    const result = readWallpaperPreferences(globalThis.HayyaNative?.applyWallpaperPreferences?.(JSON.stringify(payload)));
    if (result) wallpaperRevision = Math.max(wallpaperRevision, result.revision);
  } catch { persistence = false; }
}
function applyColorMode() {
  const mode = settings.colorMode === "light" ? "light" : "dark";
  const root = document.documentElement;
  if (root.dataset.colorMode !== mode) root.dataset.colorMode = mode;
  if (root.style.colorScheme !== mode) root.style.colorScheme = mode;
  const background = settings[appearanceSettingKey("backgroundColor", settings)];
  if (root.style.getPropertyValue("--scene-background") !== background)
    root.style.setProperty("--scene-background", background);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta && meta.getAttribute("content") !== background) meta.setAttribute("content", background);
  const button = $("color-mode");
  if (button) {
    const action = mode === "light" ? "Switch to dark mode" : "Switch to light mode";
    const pressed = String(mode === "light");
    if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
    if (button.getAttribute("aria-label") !== action) button.setAttribute("aria-label", action);
    if (button.title !== action) button.title = action;
  }
}
function applySettings(next) {
  const normalized = normalizeSettings(graphicalMods.enforce(next), deviceSettings);
  const newRound = sim.settings.factionMode !== normalized.factionMode ||
    (normalized.factionMode && (sim.settings.factionCount !== normalized.factionCount || sim.settings.initialCells !== normalized.initialCells));
  settings = normalized;
  applyColorMode();
  sim.applySettings(settings);
  if (newRound) {
    selectedId = null;
    resetClock();
    measurements.clear();
    renderer.invalidateMemory();
  }
  quality.setMode(settings.qualityMode);
  renderer.invalidateAppearance(settings);
  resize();
  const capInput = $("setting-maxCells");
  if (capInput) {
    capInput.value = settings.maxCells;
    const capNumber = document.querySelector('[aria-label="Population limit value"]');
    if (capNumber && document.activeElement !== capNumber) capNumber.value = settings.maxCells;
  }
  const startInput = $("setting-initialCells");
  if (startInput) {
    startInput.value = settings.initialCells;
    const startNumber = document.querySelector('[aria-label="Starting cells value"]');
    if (startNumber && document.activeElement !== startNumber) startNumber.value = settings.initialCells;
  }
  if (newRound) updateUI();
  settingsPreview.sync();
}
function save() {
  applySettings(settings);
  clearTimeout(saveTimer);
  setText($("save-status"), "Saving…");
  saveTimer = setTimeout(flushSettings, 150);
}
function selected() {
  return sim.cells.find((c) => c.id === selectedId) || sim.cells[0];
}
function updateFactionPopulation(populations = null) {
  if (!settings.factionMode || saver) return;
  populations ??= sim.getFactionPopulations();
  let total = 0, description = "";
  for (let id = 0; id < settings.factionCount; id++) total += populations[id];
  for (let id = 0; id < factionSegments.length; id++) {
    const { segment, key, dot, label } = factionSegments[id];
    const active = id < settings.factionCount;
    const population = active ? populations[id] : 0;
    const percent = total ? population / total * 100 : 0;
    const share = percent.toFixed(1).replace(/\.0$/, "");
    const color = factionBaseColor(id, settings);
    segment.hidden = !active || !population;
    key.hidden = !active;
    if (!active) continue;
    const width = `${percent}%`;
    if (segment.style.width !== width) segment.style.width = width;
    if (segment.dataset.color !== color) {
      segment.style.backgroundColor = dot.style.backgroundColor = color;
      segment.dataset.color = color;
    }
    const title = `Faction ${id + 1}: ${population} ${population === 1 ? "cell" : "cells"}, ${share}%`;
    if (segment.title !== title) segment.title = key.title = title;
    setText(label, `F${id + 1} · ${share}%`);
    description += `${id ? "; " : ""}${title}`;
  }
  if (factionBar.getAttribute("aria-label") !== description)
    factionBar.setAttribute("aria-label", description);
}
function updateUI() {
  work.uiUpdates++;
  const count = sim.cells.length;
  document.body.classList.toggle("faction-mode", settings.factionMode);
  $("faction-mode").setAttribute("aria-pressed", String(settings.factionMode));
  $("faction-mode").disabled = !!benchmark?.active;
  $("color-mode").disabled = !!benchmark?.active;
  factionPanel.hidden = !settings.factionMode || saver;
  if (!document.body.classList.contains("quiet")) updateFactionPopulation();
  setText($("population"), `${count} ${count === 1 ? "life" : "lives"}`);
  setText($("speed"), `${speed}×`);
  setText($("pause"), paused ? "▷" : "Ⅱ");
  $("pause").setAttribute(
    "aria-label",
    paused ? "Resume simulation" : "Pause simulation",
  );
  $("slower").disabled = speed <= PLAYBACK_SPEEDS[0];
  $("faster").disabled = speed >= PLAYBACK_SPEEDS.at(-1);
  setText(
    $("status"),
    paused
      ? "A moment of stillness"
      : speed !== 1
        ? `Life at ${speed}×`
        : "Life is unfolding",
  );
  $("stats").hidden = !stats;
  displayedMemoryGroups.clear();
  if (stats) {
    let young = 0,
      bursts = 0,
      memories = 0,
      totalExperience = 0,
      topExperience = 0,
      activeBirthEchoes = 0,
      min = 10,
      max = 0;
    for (const cell of sim.cells) {
      if (!sim.isMature(cell)) young++;
      if (cell.accelerationCount > 0 && cell.accelerationEnd > sim.time)
        bursts++;
      if (!displayedMemoryGroups.has(cell.memory)) {
        displayedMemoryGroups.add(cell.memory);
        memories += cell.memory.length;
      }
      const experience = cell.experience ?? 0;
      totalExperience += experience;
      topExperience = Math.max(topExperience, experience);
      min = Math.min(min, cell.level);
      max = Math.max(max, cell.level);
    }
    if (settings.showBirthEchoes && settings.birthEchoOpacity > 0) {
      const count = sim.birthEchoes?.length ?? 0;
      const maximum = quality.profile.name === "low" ? 20 : quality.profile.name === "medium" ? 32 : 48;
      for (let i = count - 1; i >= Math.max(0, count - maximum); i--) {
        const age = sim.time - sim.birthEchoes.at(i).bornAt;
        if (age >= settings.birthEchoDuration) break;
        if (age >= 0) activeBirthEchoes++;
      }
    }
    const timing = measurements.snapshot(),
      drawing = renderer.diagnostics;
    let factionStats = settings.factionMode
      ? `\nFactions   ${Array.from(sim.getFactionPopulations(), (population, id) => `F${id + 1}: ${population}`).join(" · ")}`
      : "";
    factionStats += `\nPhysics pairs ${sim._motionPairs?.length ?? 0} cached · ${sim.diagnostics.motionIslands ?? 0} groups\nMotion     ${sim.diagnostics.motionBlockedCells ?? 0} blocked · ${sim.diagnostics.motionLastPasses ?? 0} passes\nRecovery   ${sim.diagnostics.solverFallbacks} total`;
    setText(
      $("stats"),
      `HAYYA / OBSERVER${factionStats}\n${Math.round(timing.fps)} fps · ${width} × ${height}\nFrame p95  ${timing.frameP95.toFixed(1)} ms\nPhysics    ${timing.simulationP50.toFixed(2)} / ${timing.simulationP95.toFixed(2)} ms\nDraw CPU   ${timing.renderP50.toFixed(2)} / ${timing.renderP95.toFixed(2)} ms\nQuality    ${quality.profile.name}${quality.mode === "auto" ? " (auto)" : ""} · ${dpr.toFixed(2)} DPR\nMain/cache ${drawing.mainDrawCalls ?? drawing.drawCalls ?? 0} / ${drawing.cacheDrawCalls || 0} draws\nTail cache ${(drawing.tailCacheBytes / 1048576 || 0).toFixed(1)} MB · ${drawing.tailCacheEntries || 0} images\nTime       ${sim.time.toFixed(1)} s\nSpeed      ${speed}× requested / ${playbackSpeedFromRate(timing.achievedSpeed).toFixed(2)}× actual${paused ? " · paused" : ""}\nClock rate ${playbackRate(speed)} requested / ${timing.achievedSpeed.toFixed(2)} scene s/s\nBursts     ${bursts} active · ${settings.accelerationCooldown} s cooldown\nFree area  ${(sim.environment.walkableFraction * 100).toFixed(1)}% · ${sim.environment.islands.length} islands\nIsland area ${(sim.environment.islandFraction * 100).toFixed(1)}% / ${sim.mobileEnvironment ? 10 : 20}% max\nCells      ${count} / ${settings.maxCells}\nBirths     ${sim.stats.births}\nBirth echoes ${activeBirthEchoes}\nImmature   ${young}\nXP         ${totalExperience} total · ${topExperience}/50 top\nPromotions ${sim.stats.promotions ?? 0}\nMeals      ${sim.stats.meals}\nDeaths     ${sim.stats.deaths}\nFights     ${sim.stats.fights}\nMemories   ${memories} · ${displayedMemoryGroups.size} shared groups\nCorpses    ${sim.corpses.length}\nLevel      ${count ? min : 0}–${max}`,
    );
  }
  $("inspector").hidden = !mindmap;
  if (mindmap) {
    const cell = selected();
    if (cell) {
      setText(
        inspectorName,
        `${cell.name} / level ${cell.level} · XP ${cell.experience ?? 0}/50 · Kills ${cell.kills ?? 0}${settings.factionMode ? ` · Faction ${cell.factionId + 1}` : ""}`,
      );
      const mature = sim.isMature(cell);
      const young = !mature
        ? ` · matures in ${Math.max(0, settings.newbornMaturityPeriod - (sim.time - cell.bornAt)).toFixed(1)} scene s`
        : "";
      const reproduction =
        cell.level === 10
          ? " · level 10: cannot reproduce"
          : cell.cooldown > 0
            ? ` · reproduction cooldown ${cell.cooldown.toFixed(1)} scene s (all partners)`
            : sim.canReproduce(cell)
              ? " · reproduction ready"
              : " · reproduction waits for maturity";
      const recovery =
        cell.accelerationCount > 0 && Number.isFinite(cell.accelerationEnd)
          ? Math.max(
              0,
              cell.accelerationEnd + settings.accelerationCooldown - sim.time,
            )
          : 0;
      const acceleration =
        cell.accelerationCount > 0 && cell.accelerationEnd > sim.time
          ? ` · ${(cell.speedMultiplier || 1).toFixed(2)}× burst`
          : settings.accelerationEnabled && recovery > 0
            ? ` · burst ready in ${recovery.toFixed(1)} s`
            : "";
      let members = 0;
      for (const other of sim.cells) if (other.memory === cell.memory) members++;
      const memoryGroup = settings.factionMode ? `faction F${cell.factionId + 1}` : `level ${cell.level}`;
      setText(
        inspectorDetail,
        `${cell.state} · shared ${memoryGroup} mindmap · ${members} ${members === 1 ? "cell" : "cells"} · ${cell.memory.length} memories${young}${reproduction}${acceleration} · blue prey / red threats and rivals for this observer · click a cell to observe`,
      );
    } else {
      setText(inspectorName, "No living cells");
      setText(inspectorDetail, "");
    }
  }
}
function frame(now) {
  rafId = 0;
  if (document.hidden || nativePaused) {
    resetClock();
    return;
  }
  if (wallpaper && !wallpaperPacer.due(now)) { scheduleFrame(); return; }
  const wallMs = lastFrame ? now - lastFrame : 0;
  lastFrame = now;
  const animated = !paused && !hasModal() && !graphicalMods.busy;
  const physicsStart = performance.now();
  let sceneAdvance = 0;
  if (animated && physicsEnabled) {
    accumulator = accumulatePlaybackTime(accumulator, wallMs, speed);
    const dt = PHYSICS_STEP_SECONDS;
    let completed = 0;
    while (accumulator + 1e-12 >= dt && completed < MAX_PHYSICS_STEPS) {
      sim.step(dt);
      accumulator = Math.max(0, accumulator - dt);
      completed++;
    }
    sceneAdvance = completed * dt;
    work.physicsSteps += completed;
  } else accumulator = 0;
  const simulationMs = performance.now() - physicsStart;
  const shouldRender = animated || dirty || benchmark?.forceFrames;
  if (shouldRender) {
    if (
      animated &&
      quality.recordFrame(
        wallMs,
        now,
        simulationMs,
        renderer.diagnostics.renderSubmissionMs,
        wallpaper ? wallpaperProfile.fps : 60,
      )
    )
      resize();
    const renderStart = performance.now();
    const draw = renderer.render({
      simulation: sim,
      settings,
      profile: quality.profile,
      mindmap,
      axes,
      selectedId,
      nowMs: now,
    });
    work.renderedFrames++;
    const renderSubmissionMs =
      draw?.renderSubmissionMs ?? performance.now() - renderStart;
    dirty = false;
    if (animated || benchmark?.forceFrames)
      measurements.push(wallMs, simulationMs, renderSubmissionMs, sceneAdvance);
    benchmark?.recordFrame({
      timestamp: now,
      wallMs,
      simulationMs,
      renderSubmissionMs,
      simTime: sim.time,
      sceneAdvance,
    });
  }
  uiTime += wallMs / 1000;
  if (uiTime >= 0.2 || !animated) {
    updateUI();
    uiTime = 0;
  }
  if (animated || benchmark?.forceFrames) scheduleFrame();
  else lastFrame = 0;
}
addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    if (saveTimer) flushSettings();
    resetClock();
  } else {
    resetClock();
    invalidate();
  }
});
addEventListener("pagehide", () => {
  if (saveTimer) flushSettings();
});
function setSpeed(value) {
  if (wallpaperSettings) { requestWallpaperSpeed(value); return; }
  applyPlaybackSpeed(value);
  if (windowsSettings) void windowsSettings.save();
}
function applyPlaybackSpeed(value) {
  speed = normalizePlaybackSpeed(value);
  resetClock();
  measurements.clear();
  updateUI();
  invalidate();
  wake();
  settingsPreview.sync();
}
function commitWallpaperSpeed(value) {
  wallpaperSpeed = normalizeWallpaperSpeed(value);
  try { localStorage.setItem('hayya.wallpaper.speed.v1', JSON.stringify(wallpaperSpeed)); } catch { persistence = false; }
  if (wallpaperContext) applyPlaybackSpeed(wallpaperSpeed);
  publishWallpaperPreferences(true);
  const input = $('wallpaper-speed');
  if (input) input.value = String(wallpaperSpeed);
}
function requestWallpaperSpeed(value) {
  const next = normalizeWallpaperSpeed(value);
  if (!requiresWallpaperSpeedConfirmation(wallpaperSpeed, next)) { commitWallpaperSpeed(next); return; }
  pendingWallpaperSpeed = next;
  $('wallpaper-battery-message').textContent = `Use ${next}× for the live wallpaper? Speeds above 0.5× require more simulation work and may use more battery.`;
  $('wallpaper-battery-dialog').showModal();
}
$('wallpaper-speed-cancel').onclick = () => $('wallpaper-battery-dialog').close();
$('wallpaper-speed-confirm').onclick = () => {
  const next = pendingWallpaperSpeed;
  pendingWallpaperSpeed = null;
  $('wallpaper-battery-dialog').close();
  if (next !== null) commitWallpaperSpeed(next);
};
$('wallpaper-battery-dialog').addEventListener('close', () => {
  pendingWallpaperSpeed = null;
  const input = $('wallpaper-speed');
  if (input) input.value = String(wallpaperSpeed);
});
function togglePause() {
  paused = !paused;
  resetClock();
  invalidate();
  updateUI();
  wake();
  settingsPreview.sync();
}
function reset() {
  sim.reset();
  selectedId = null;
  accumulator = 0;
  renderer.invalidateMemory();
  measurements.clear();
  invalidate();
  updateUI();
  toast("A new beginning");
}
function wake() {
  if (saver) return;
  const wasQuiet = document.body.classList.contains("quiet");
  document.body.classList.remove("quiet");
  if (wasQuiet) updateFactionPopulation();
  clearTimeout(wakeTimer);
  wakeTimer = setTimeout(() => {
    if (!hasModal()) document.body.classList.add("quiet");
  }, 6500);
}
addEventListener("pointermove", wake, { passive: true });
addEventListener("pointerdown", wake, { passive: true });
document.body.addEventListener("click", (event) => {
  if (event.target === renderer.canvas && mindmap && sim.cells.length) {
    const bounds = renderer.canvas.getBoundingClientRect();
    const x = event.clientX - bounds.left, y = event.clientY - bounds.top;
    selectedId = sim.cells.reduce((a, b) =>
      Math.hypot(a.x - x, a.y - y) <
      Math.hypot(b.x - x, b.y - y)
        ? a
        : b,
    ).id;
    renderer.invalidateMemory();
    invalidate();
    updateUI();
  }
});
function openDialog(id) {
  if (saver) return;
  if (hasModal()) document.querySelector("dialog[open]").close();
  $(id).showModal();
  if (id === 'settings-dialog') { renderSettings(); settingsPreview.setActive(true); $('settings-title').focus({ preventScroll: true }); }
  resetClock();
  invalidate();
  wake();
}
document
  .querySelectorAll("dialog .close")
  .forEach((button) =>
    button.addEventListener("click", () => button.closest("dialog").close()),
  );
document.querySelectorAll("dialog").forEach((dialog) => {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      const r = dialog.getBoundingClientRect();
      if (
        event.clientX < r.left ||
        event.clientX > r.right ||
        event.clientY < r.top ||
        event.clientY > r.bottom
      )
        dialog.close();
    }
  });
  dialog.addEventListener("close", () => {
    if (dialog.id === 'settings-dialog') { settingsPreview.setActive(false); settingsUI.close(); }
    else if ($('settings-dialog').open) settingsPreview.sync();
    resetClock();
    invalidate();
    wake();
  });
});
$("settings-open").onclick = () => openDialog("settings-dialog");
$("help-open").onclick = $("about").onclick = (event) => {
  event.preventDefault();
  openDialog("help-dialog");
};
$("slower").onclick = () => setSpeed(stepPlaybackSpeed(speed, -1));
$("faster").onclick = () => setSpeed(stepPlaybackSpeed(speed, 1));
$("pause").onclick = togglePause;
$("reset").onclick = reset;
$("faction-mode").onclick = () => {
  if (benchmark?.active) return;
  settings.factionMode = !settings.factionMode;
  save();
  renderSettings();
  toast(settings.factionMode ? `${settings.factionCount} factions enter the world` : "A shared world begins");
  wake();
};
function setColorMode(mode) {
  if (benchmark?.active) return;
  const focusedId = document.activeElement?.id;
  const scrollTop = $("settings-fields").scrollTop;
  settings.colorMode = mode;
  save();
  renderSettings();
  $("settings-fields").scrollTop = scrollTop;
  if (focusedId) $(focusedId)?.focus({ preventScroll: true });
  wake();
}
$("color-mode").onclick = () =>
  setColorMode(settings.colorMode === "light" ? "dark" : "light");
$("fullscreen").onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    toast("Use your device’s fullscreen preview");
  }
};
$("debug-help").hidden = !debug;
$("debug-hint").hidden = debug;
function renderSettings() { settingsUI.render(); }
$("defaults").onclick = () => {
  settings = graphicalMods.defaults();
  save();
  if (wallpaperSettings) commitWallpaperSpeed(normalizeWallpaperSpeed());
  else if (mobileEnvironment) applyPlaybackSpeed(defaultPlaybackSpeed(true));
  renderSettings();
  toast("Default balance restored");
};
function exportJson(json, kind = "settings") {
  if (globalThis.chrome?.webview) {
    globalThis.chrome.webview.postMessage({
      type: kind === "benchmark" ? "exportBenchmark" : "exportSettings",
      json,
    });
    toast("Export requested");
    return;
  }
  if (kind === "benchmark" && globalThis.HayyaNative?.exportBenchmark) {
    globalThis.HayyaNative.exportBenchmark(json);
    return;
  }
  if (globalThis.HayyaNative?.exportSettings) {
    globalThis.HayyaNative.exportSettings(json);
    return;
  }
  const url = URL.createObjectURL(
    new Blob([json], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download =
    kind === "benchmark" ? "hayya-benchmark.json" : "hayya-settings.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$("export-settings").onclick = () =>
  exportJson(JSON.stringify({ app: "Hayya", version: 1, settings, ...(wallpaperSettings ? { wallpaper: { speed: wallpaperSpeed } } : {}) }, null, 2));
const benchmarkButton = $("benchmark-run");
if (benchmarkButton) {
  benchmarkButton.hidden = !debug || saver;
  benchmarkButton.onclick = async () => {
    if (graphicalMods.busy) { toast('Wait for the graphical mod to finish loading'); return; }
    if (benchmark.active) {
      toast("A performance check is already running");
      return;
    }
    benchmarkButton.disabled = true;
    $("settings-dialog").close();
    toast("Checking a temporary scene for 35 seconds…");
    try {
      const count = native === "android" ? 150 : 300;
      const report = await benchmark.run({
        scenario: {
          name: `${count}-cell device check`,
          count,
          qualityMode: "auto",
          speed: 1,
          physics: true,
        },
        warmupMs: 5000,
        sampleMs: 30000,
      });
      exportJson(JSON.stringify(report, null, 2), "benchmark");
      reset();
    } catch (error) {
      toast(`Performance check failed: ${error.message}`);
    } finally {
      benchmarkButton.disabled = false;
    }
  };
}
async function importSettings(text) {
  try {
    if (text.length > 250000) throw Error();
    const parsed = JSON.parse(text);
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object")
      throw Error();
    settings = normalizeSettings(parsed.settings || parsed, deviceSettings);
    save();
    renderSettings();
    if (wallpaperSettings && parsed.wallpaper?.speed !== undefined) requestWallpaperSpeed(parsed.wallpaper.speed);
    toast("Settings imported");
  } catch {
    toast("Choose a valid Hayya settings JSON file");
  }
}
globalThis.hayyaImportSettings = importSettings;
$("import-settings").onclick = () => {
  if (globalThis.HayyaNative?.importSettings) {
    globalThis.HayyaNative.importSettings();
    return;
  }
  if (globalThis.chrome?.webview) {
    globalThis.chrome.webview.postMessage({ type: "importSettings" });
    return;
  }
  $("settings-file").click();
};
$("settings-file").onchange = async () => {
  const file = $("settings-file").files[0];
  if (file) await importSettings(await file.text());
  $("settings-file").value = "";
};
if (native === "android") {
  $("android-settings").hidden = wallpaperSettings;
  $("android-settings").onclick = () =>
    globalThis.HayyaNative?.openScreensaverSettings();
  const wallpaperButton = $("set-wallpaper");
  wallpaperButton.hidden = saver || wallpaperSettings || !globalThis.HayyaNative?.isWallpaperAvailable?.();
  wallpaperButton.onclick = () => {
    if (saver || wallpaperSettings || benchmark?.active || graphicalMods.busy) return;
    flushSettings();
    globalThis.HayyaNative?.setWallpaper?.();
  };
  const configure = $('wallpaper-settings-open');
  configure.hidden = saver || wallpaperSettings || !globalThis.HayyaNative?.isWallpaperAvailable?.();
  configure.onclick = () => {
    if (graphicalMods.busy || benchmark?.active) return;
    flushSettings();
    globalThis.HayyaNative?.openWallpaperSettings?.();
  };
}
addEventListener("keydown", (event) => {
  if (
    !debug ||
    saver ||
    benchmark?.active ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    /INPUT|TEXTAREA|SELECT/.test(event.target.tagName)
  )
    return;
  const key = event.key.toLowerCase();
  if (hasModal()) {
    if (key === "s" && $("settings-dialog").open) {
      event.preventDefault();
      $("settings-dialog").close();
    } else if (key === "h" && $("help-dialog").open) {
      event.preventDefault();
      $("help-dialog").close();
    }
    return;
  }
  const actions = {
    m: () => {
      mindmap = !mindmap;
      updateUI();
    },
    d: () => {
      axes = !axes;
      toast(axes ? "Orientation axes visible" : "Orientation axes hidden");
    },
    n: () => {
      if (settings.factionMode) {
        const added = sim.addCellsForFactions();
        toast(added.length ? "A new life for each faction" : "Population limit reached");
      } else {
        toast(sim.addCell() ? "A new life" : "Population limit reached");
      }
      updateUI();
    },
    j: () => setSpeed(stepPlaybackSpeed(speed, -1)),
    k: togglePause,
    l: () => setSpeed(stepPlaybackSpeed(speed, 1)),
    r: reset,
    f: () => {
      stats = !stats;
      updateUI();
    },
    s: () => openDialog("settings-dialog"),
    h: () => openDialog("help-dialog"),
    tab: () => {
      if (mindmap && sim.cells.length) {
        const index = sim.cells.findIndex((c) => c.id === selected()?.id);
        selectedId = sim.cells[(index + 1) % sim.cells.length].id;
        updateUI();
      }
    },
  };
  if (actions[key]) {
    event.preventDefault();
    actions[key]();
    invalidate();
    wake();
  }
});
// Native lifecycle changes never consume sleep time or clear the user's pause choice.
globalThis.hayyaLifecycle = (state) => {
  nativePaused = state === "pause";
  if (nativePaused) {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    if (saveTimer) flushSettings();
  }
  resetClock();
  updateUI();
  if (!nativePaused) invalidate();
  settingsPreview.sync();
};
globalThis.hayyaWallpaperProfile = (value) => {
  if (!wallpaper) return;
  const next = normalizeWallpaperProfile(value);
  if (next.fps === wallpaperProfile.fps && next.maxDpr === wallpaperProfile.maxDpr) return;
  wallpaperProfile = next;
  wallpaperPacer.fps = next.fps;
  resetClock(); resize();
};
// Native revisions travel explicitly between WebViews; storage events alone are
// insufficient when an engine is hidden or hosted on a private display.
globalThis.hayyaApplyWallpaperPreferences = value => {
  const envelope = readWallpaperPreferences(value);
  if (!envelope || envelope.revision <= wallpaperRevision) return false;
  if (!preferencesReady || graphicalMods.busy) {
    if (!pendingWallpaperPreferences || pendingWallpaperPreferences.revision < envelope.revision) pendingWallpaperPreferences = envelope;
    return true;
  }
  receivingWallpaperPreferences++;
  try {
    const next = envelope.payload.settings;
    if (next && typeof next === 'object' && !Array.isArray(next)) {
      const normalized = graphicalMods.enforce(normalizeSavedSettings(next, deviceSettings));
      if (JSON.stringify(normalized) !== JSON.stringify(settings)) applySettings(normalized);
    }
    wallpaperSpeed = normalizeWallpaperSpeed(envelope.payload.speed);
    if (wallpaperContext && speed !== wallpaperSpeed) applyPlaybackSpeed(wallpaperSpeed);
    wallpaperRevision = envelope.revision;
    renderSettings(); updateUI(); invalidate();
    return true;
  } finally { receivingWallpaperPreferences--; }
};
globalThis.hayyaReloadPreferences = async () => {
  if (!wallpaper) return;
  receivingWallpaperPreferences++;
  try {
    await graphicalMods.sync();
    const latest = readWallpaperPreferences();
    if (latest) {
      if (latest.payload.settings) applySettings(normalizeSavedSettings(latest.payload.settings, deviceSettings));
      wallpaperRevision = Math.max(wallpaperRevision, latest.revision);
      wallpaperSpeed = normalizeWallpaperSpeed(latest.payload.speed);
      if (speed !== wallpaperSpeed) applyPlaybackSpeed(wallpaperSpeed);
    }
    if (pendingWallpaperPreferences) {
      const pending = pendingWallpaperPreferences; pendingWallpaperPreferences = null;
      globalThis.hayyaApplyWallpaperPreferences(pending);
    }
    invalidate();
  } finally { receivingWallpaperPreferences--; }
};
globalThis.hayyaWallpaperStatus = () => ({
  wallpaper, wallpaperSettings, wallpaperRevision, nativePaused, hidden: document.hidden,
  ...work, time: sim.time, count: sim.cells.length, speed,
  fps: wallpaperProfile.fps, maxDpr: wallpaperProfile.maxDpr,
  dpr, quality: quality.profile.name, mod: graphicalMods.active?.manifest.id ?? null,
  factionMode: settings.factionMode, colorMode: settings.colorMode,
  timings: { ...measurements.snapshot(), renderSubmissionMs: renderer.diagnostics.renderSubmissionMs,
    requestedSceneRate: playbackRate(speed) },
  viewport: { width, height }, renderer: { ...renderer.diagnostics },
});
benchmark = createBenchmarkController({
  simulation: sim,
  renderer,
  getSettings: () => structuredClone(settings),
  setSettings: (next) => {
    if (saveTimer) flushSettings();
    applySettings(next);
  },
  getState: () => ({
    speed,
    sceneRate: playbackRate(speed),
    paused,
    nativePaused,
    mindmap,
    axes,
    stats,
    physicsEnabled,
    selectedId,
  }),
  setState: (next) => {
    for (const dialog of document.querySelectorAll("dialog[open]"))
      dialog.close();
    if (next.speed !== undefined) speed = normalizePlaybackSpeed(next.speed);
    if (next.paused !== undefined) paused = next.paused;
    if (next.mindmap !== undefined) mindmap = next.mindmap;
    if (next.axes !== undefined) axes = next.axes;
    if (next.stats !== undefined) stats = next.stats;
    if (next.selectedId !== undefined) selectedId = next.selectedId;
    if (next.physicsEnabled !== undefined) physicsEnabled = next.physicsEnabled;
    resetClock();
    measurements.clear();
    renderer.invalidateMemory();
    updateUI();
    invalidate();
  },
  invalidate,
  getViewport: () => ({
    width,
    height,
    dpr,
    canvasWidth: renderer.canvas.width,
    canvasHeight: renderer.canvas.height,
  }),
  getQuality: () => ({
    mode: quality.mode,
    profile: quality.profile.name,
    changes: quality.changes,
  }),
});
globalThis.hayya = {
  get settingsPreview() { return settingsPreview.diagnostics; },
  get mod() {
    return { active: !!graphicalMods.active, id: graphicalMods.active?.manifest.id ?? null,
      name: graphicalMods.active?.manifest.name ?? null, busy: graphicalMods.busy,
      options: graphicalMods.active ? { ...graphicalMods.active.manifest.options } : null,
      pixelBytes: graphicalMods.active?.pixelBytes ?? 0, status: graphicalMods.status };
  },
  get simulation() {
    return sim;
  },
  get settings() {
    return structuredClone(settings);
  },
  get state() {
    return {
      debug,
      saver,
      wallpaper,
      wallpaperSettings,
      speed,
      sceneRate: playbackRate(speed),
      paused,
      nativePaused,
      mindmap,
      axes,
      stats,
      physicsEnabled,
      selectedId,
    };
  },
  get performance() {
    const timing = measurements.snapshot();
    return {
      ...timing,
      requestedSceneRate: playbackRate(speed),
      achievedSceneRate: timing.achievedSpeed,
      achievedSpeed: playbackSpeedFromRate(timing.achievedSpeed),
      ...work,
      quality: quality.profile.name,
      dpr,
      renderer: { ...renderer.diagnostics },
      simulation: sim.diagnostics,
      scheduled: !!rafId,
    };
  },
  benchmark,
};
resize();
if (savedSettings && savedSettings.balanceVersion !== DEFAULT_SETTINGS.balanceVersion && !wallpaper) flushSettings();
renderSettings();
updateUI();
invalidate();
wake();
async function restorePlatformSettings() {
  if (!globalThis.HayyaNative?.windowsSettings) return graphicalMods.restore();
  const { connectWindowsSettings } = await import('./windows-settings.js');
  windowsSettings = connectWindowsSettings({
    getValues: () => ({ ...settings, playbackSpeed: speed }), mods: graphicalMods, report: toast,
    apply: values => { applySettings(values); applyPlaybackSpeed(values.playbackSpeed ?? 1); renderSettings(); },
  });
  await windowsSettings.refresh();
}
void restorePlatformSettings().finally(() => {
  preferencesReady = true;
  const latest = pendingWallpaperPreferences || readWallpaperPreferences();
  pendingWallpaperPreferences = null;
  if (latest) globalThis.hayyaApplyWallpaperPreferences(latest);
  if (!wallpaper && native === 'android') publishWallpaperPreferences();
  globalThis.HayyaNative?.ready?.();
});
if (wallpaperSettings) {
  $('settings-dialog').addEventListener('close', () => {
    flushSettings(); globalThis.HayyaNative?.close?.();
  });
}
if (params.get("settings") === "1" || wallpaperSettings) openDialog("settings-dialog");
if ("serviceWorker" in navigator && !native && !debug)
  navigator.serviceWorker.register("./sw.js").catch(() => {});
