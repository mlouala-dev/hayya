/** Reproducible diagnostics. Configuration is ephemeral and never touches storage. */
import { PLAYBACK_MAPPING, normalizePlaybackSpeed, playbackRate, playbackSpeedFromRate } from './playback.js';
import { tailSampleSpacing } from './sim.js';
export function seededRandom(seed = 20261025) {
  let state = Number(seed) | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fixed-size histogram: long soaks do not retain one object per frame. */
export class MetricHistogram {
  constructor(step = 0.1, maximum = 1000) {
    this.step = step;
    this.bins = new Uint32Array(Math.ceil(maximum / step) + 1);
    this.count = 0;
    this.sum = 0;
    this.maximum = 0;
  }
  add(value) {
    if (!Number.isFinite(value) || value < 0) return;
    this.bins[Math.min(this.bins.length - 1, Math.floor(value / this.step))]++;
    this.count++;
    this.sum += value;
    this.maximum = Math.max(this.maximum, value);
  }
  percentile(fraction) {
    if (!this.count) return 0;
    const target = Math.max(1, Math.ceil(this.count * fraction));
    let cumulative = 0;
    for (let index = 0; index < this.bins.length; index++) {
      cumulative += this.bins[index];
      if (cumulative >= target) return index === this.bins.length - 1 ? this.maximum : Math.min(this.maximum, (index + 0.5) * this.step);
    }
    return this.maximum;
  }
  summary() {
    return {
      count: this.count,
      mean: this.count ? this.sum / this.count : 0,
      p50: this.percentile(0.5),
      p95: this.percentile(0.95),
      max: this.maximum,
    };
  }
}

export function benchmarkScenarios(suite = "quick", overrides = {}) {
  const base = { seed: 20261025, qualityMode: "auto", physics: true, speed: 1 };
  const definitions = [
    { name: "30 cells", count: 30 },
    { name: "150 cells", count: 150 },
    { name: "300 cells", count: 300 },
    { name: "300 cells + mindmap", count: 300, mindmap: true },
  ];
  if (suite === "full") definitions.push(
    { name: "150 cells + mindmap", count: 150, mindmap: true },
    { name: "300 cells, 180-point histories", count: 300, tailPoints: 180 },
    { name: "150 crowded cells", count: 150, scenario: "crowded" },
    { name: "300 crowded cells", count: 300, scenario: "crowded" },
    { name: "300 cells with births and combat", count: 300, scenario: "churn" },
    { name: "300 cells at 5x", count: 300, speed: 5 },
    { name: "300 cells at 20x", count: 300, speed: 20 },
    { name: "30 render only", count: 30, physics: false },
    { name: "30 render only, no glow", count: 30, physics: false, settings: { glowRadius: 0, glowIntensity: 0 } },
    { name: "30 render only, heads only", count: 30, physics: false, tailPoints: 0 },
  );
  return definitions.map(item => ({ ...base, ...item, ...overrides }));
}

const copy = value => JSON.parse(JSON.stringify(value));
const clock = () => globalThis.performance?.now?.() ?? Date.now();
const heapBytes = () => globalThis.performance?.memory?.usedJSHeapSize ?? null;

function graphicsInfo() {
  if (!globalThis.document) return null;
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl", { failIfMajorPerformanceCaveat: false });
  if (!gl) return { webglAvailable: false, canvas2dAcceleration: "not exposed" };
  const extension = gl.getExtension("WEBGL_debug_renderer_info");
  const result = {
    webglAvailable: true,
    vendor: extension ? gl.getParameter(extension.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
    renderer: extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    canvas2dAcceleration: "not directly exposed; WebGL renderer is diagnostic context only",
  };
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return result;
}

function fillTail(cell, points, settings) {
  const tail = cell.tail;
  if (!tail) return;
  if (typeof tail.clear === "function") tail.clear();
  else tail.length = 0;
  const extra = Math.max(0, points - settings.tailLength);
  if (settings.tailPerMeal > 0) cell.eaten = Math.ceil(extra / settings.tailPerMeal);
  if (typeof tail.resize === "function") tail.resize(points);
  const spacing = tailSampleSpacing(cell.radius);
  tail.distanceLimit = Math.max(0, points - 1) * spacing;
  tail._spatialSampling = false;
  const make = index => ({
    x: cell.x - Math.cos(cell.angle) * index * spacing + Math.sin(cell.angle) * Math.sin(index * 0.13) * cell.radius * 2 / 7,
    y: cell.y - Math.sin(cell.angle) * index * spacing - Math.cos(cell.angle) * Math.sin(index * 0.13) * cell.radius * 2 / 7,
  });
  if (Array.isArray(tail)) for (let index = 0; index < points; index++) tail.push(make(index));
  else for (let index = points - 1; index >= 0; index--) tail.push(make(index));
}

/** Adapter stays small so browser, WebView2, and Android sample the same loop. */
export function createBenchmarkController(adapter) {
  const sim = adapter.simulation;
  let active = false, phase = "idle", current = null, latest = null, cancelled = false;
  let savedSettings = null, savedState = null, currentOptions = null;
  let record = null, lastTimestamp = null;
  const pendingWaits = new Set();
  const wait = milliseconds => new Promise(resolve => {
    const finish = () => { clearTimeout(timer); pendingWaits.delete(finish); resolve(); };
    const timer = setTimeout(finish, milliseconds);
    pendingWaits.add(finish);
  });
  const emit = detail => {
    if (globalThis.dispatchEvent && globalThis.CustomEvent) {
      globalThis.dispatchEvent(new CustomEvent("hayya-benchmark-progress", { detail }));
    }
  };
  const simDiagnostics = () => copy(sim.diagnostics ?? {});
  const rendererDiagnostics = () => copy(adapter.renderer?.diagnostics ?? {});
  function observeInterruption() {
    if (!active || phase !== "sample" || !record) return;
    const state = adapter.getState();
    if (globalThis.document && document.visibilityState !== "visible") record.interruptions.add("Page was hidden during sampling");
    if (state.paused || state.nativePaused) record.interruptions.add("Simulation was paused during sampling");
    if (currentOptions?.physics !== false && state.physicsEnabled === false) record.interruptions.add("Physics was disabled during a simulation sample");
    if (state.speed !== undefined && state.speed !== (currentOptions?.speed ?? 1)) record.interruptions.add("Playback speed changed during sampling");
    if (globalThis.document?.querySelector?.("dialog[open]")) record.interruptions.add("A dialog was open during sampling");
  }
  globalThis.document?.addEventListener?.("visibilitychange", observeInterruption);
  const snapshot = () => ({
    active, phase,
    pageUrl: globalThis.location?.href ?? null,
    scenario: currentOptions?.name ?? null,
    elapsedMs: record ? Math.max(0, clock() - record.start) : 0,
    cells: sim.cells.length,
    simulationTime: sim.time,
    simulationStart: record?.simStart ?? null,
    requestedSpeed: currentOptions?.speed ?? 1,
    requestedSceneRate: playbackRate(currentOptions?.speed ?? 1),
    achievedSceneRate: record ? (sim.time - record.simStart) * 1000 / Math.max(1, clock() - record.start) : 0,
    state: copy(adapter.getState()),
    interruptions: record ? Array.from(record.interruptions) : [],
    frameSceneAdvanceSeconds: record?.sceneAdvanceSeconds ?? 0,
    sampledWallMs: record?.sampledWallMs ?? 0,
    viewport: adapter.getViewport(),
    quality: copy(adapter.getQuality()),
    heapBytes: heapBytes(),
    frameIntervalMs: record?.frame.summary() ?? null,
    simulationMs: record?.simulation.summary() ?? null,
    renderSubmissionMs: record?.render.summary() ?? null,
    diagnostics: simDiagnostics(),
    renderer: rendererDiagnostics(),
  });

  function configure(options = {}) {
    const viewport = adapter.getViewport();
    const count = Math.max(1, Math.min(400, Math.round(options.count ?? 30)));
    const scenario = options.scenario ?? "uniform";
    const churn = scenario === "churn";
    const source = savedSettings ?? adapter.getSettings();
    const settings = {
      ...source,
      initialCells: 1,
      maxCells: churn ? 400 : Math.max(2, count),
      autoRestart: false,
      factionMode: false,
      birthChance: churn ? 1 : 0,
      reproductionCooldown: churn ? 0.5 : source.reproductionCooldown,
      qualityMode: options.qualityMode ?? "auto",
      ...options.settings,
    };
    const points = Math.max(0, Math.min(360, Math.round(options.tailPoints ?? settings.tailLength)));
    if (points === 0) settings.tailLength = settings.maxTailLength = 0;
    else settings.maxTailLength = Math.max(settings.maxTailLength, points);
    adapter.setSettings(settings);
    sim.random = seededRandom(options.seed);
    sim.reset();
    sim.cells.length = 0;
    sim.corpses.length = 0;
    sim.contacts?.clear?.();
    const compact = scenario === "crowded" ? 0.48 : 0.92;
    const availableWidth = viewport.width * compact;
    const availableHeight = viewport.height * compact;
    const left = (viewport.width - availableWidth) / 2;
    const top = (viewport.height - availableHeight) / 2;
    const columns = Math.ceil(Math.sqrt(count * availableWidth / availableHeight));
    const rows = Math.ceil(count / columns);
    for (let index = 0; index < count; index++) {
      const cell = sim.addCell({
        level: churn || options.mixedLevels ? 1 + index % 4 : 1,
        x: left + (index % columns + 0.5) * availableWidth / columns,
        y: top + (Math.floor(index / columns) + 0.5) * availableHeight / rows,
        angle: (index * 2.399963229728653) % (Math.PI * 2),
      });
      if (!cell) break;
      // A frozen render-only scene must show mature bodies/tails rather than
      // permanently measuring the first, tiny birth-animation frame.
      if (options.physics === false) cell.bornAt = sim.time - (settings.birthAnimationDuration ?? 1);
      fillTail(cell, points, sim.settings ?? settings);
    }
    if (options.mindmap && sim.cells[0]) {
      const cell = sim.cells[0];
      const amount = Math.min(settings.maxMemory, 240);
      for (let index = 0; index < amount; index++) cell.memory.push({
        x: cell.x + Math.cos(index * 2.399963) * (20 + index % 200),
        y: cell.y + Math.sin(index * 2.399963) * (20 + index % 200),
        level: 1 + index % 10,
        kind: index % 2 ? "prey" : "enemy",
        sourceId: -index - 1,
        strength: 0.1 + 0.9 * (index % 20) / 20,
        seenAt: sim.time,
      });
    }
    currentOptions = { name: options.name ?? `${count} ${scenario}`, ...options, speed: normalizePlaybackSpeed(options.speed ?? 1), count, scenario, tailPoints: points };
    adapter.setState({
      speed: currentOptions.speed,
      paused: false, mindmap: !!options.mindmap, axes: false, stats: false,
      physicsEnabled: options.physics !== false,
      selectedId: sim.cells[0]?.id ?? null,
    });
    adapter.invalidate();
    lastTimestamp = null;
    return { options: copy(currentOptions), requestedSceneRate: playbackRate(currentOptions.speed), settings: copy(adapter.getSettings()), actualCells: sim.cells.length, viewport: adapter.getViewport() };
  }

  function recordFrame(sample) {
    if (!active || phase !== "sample" || !record) return;
    observeInterruption();
    const timestamp = sample.timestamp ?? clock();
    const interval = lastTimestamp === null ? null : timestamp - lastTimestamp;
    lastTimestamp = timestamp;
    if (interval !== null && interval > 0) record.frame.add(interval);
    if (interval > 33.34) record.longFrames++;
    if (interval > 100) record.stallsOver100Ms++;
    record.simulation.add(sample.simulationMs ?? 0);
    record.render.add(sample.renderSubmissionMs ?? 0);
    record.sceneAdvanceSeconds += sample.sceneAdvance ?? 0;
    record.sampledWallMs += sample.wallMs ?? 0;
    const diagnostics = adapter.renderer?.diagnostics ?? {};
    record.drawCalls.add(diagnostics.drawCalls ?? diagnostics.frameDrawCalls ?? 0);
    record.tailPoints.add(diagnostics.tailPoints ?? 0);
    record.memoryMarks.add(diagnostics.memoryMarks ?? 0);
    record.overlayRefreshes += diagnostics.overlayRefreshes ?? 0;
    record.cacheBuilds += diagnostics.cacheBuilds ?? 0;
    record.minimumCells = Math.min(record.minimumCells, sim.cells.length);
    record.maximumCells = Math.max(record.maximumCells, sim.cells.length);
    const quality = adapter.getQuality();
    const profile = quality?.profile?.name ?? quality?.profile ?? quality?.name ?? "unknown";
    record.qualityFrames[profile] = (record.qualityFrames[profile] ?? 0) + 1;
  }

  async function run(spec = {}) {
    if (active) throw new Error("A Hayya benchmark is already running");
    savedSettings = copy(adapter.getSettings());
    savedState = { ...adapter.getState() };
    const previousRandom = sim.random;
    const configurations = spec.scenarios ?? [spec.scenario && typeof spec.scenario === "object" ? spec.scenario : spec];
    const warmupMs = Math.max(0, spec.warmupMs ?? 5000);
    const sampleMs = Math.max(100, spec.sampleMs ?? spec.durationMs ?? 10000);
    active = true; cancelled = false;
    const report = {
      schemaVersion: 2,
      playbackMapping: copy(PLAYBACK_MAPPING),
      startedAt: new Date().toISOString(),
      userAgent: globalThis.navigator?.userAgent ?? null,
      pageUrl: globalThis.location?.href ?? null,
      visibility: globalThis.document?.visibilityState ?? null,
      focused: globalThis.document?.hasFocus?.() ?? null,
      graphics: graphicsInfo(),
      methodology: "Actual primary requestAnimationFrame pacing; simulation and Canvas command-submission CPU measured separately. GPU execution is not inferred from submission timing.",
      warmupMs, sampleMs,
      source: spec.source ?? null,
      results: [],
    };
    let progressTimer;
    try {
      for (const configuration of configurations) {
        if (cancelled) break;
        const scenarioWarmupMs = Math.max(0, configuration.warmupMs ?? warmupMs);
        const scenarioSampleMs = Math.max(100, configuration.sampleMs ?? sampleMs);
        current = configure(configuration);
        phase = "warmup";
        emit({ ...snapshot(), warmupMs: scenarioWarmupMs, sampleMs: scenarioSampleMs });
        await wait(scenarioWarmupMs);
        if (cancelled) break;
        phase = "sample";
        lastTimestamp = null;
        record = {
          start: clock(), simStart: sim.time, diagnosticsStart: simDiagnostics(), rendererStart: rendererDiagnostics(),
          frame: new MetricHistogram(0.1, 1000), simulation: new MetricHistogram(0.01, 200),
          render: new MetricHistogram(0.01, 200), drawCalls: new MetricHistogram(1, 30000),
          tailPoints: new MetricHistogram(1, 15000), memoryMarks: new MetricHistogram(1, 1000),
          overlayRefreshes: 0, cacheBuilds: 0, longFrames: 0, stallsOver100Ms: 0,
          sceneAdvanceSeconds: 0, sampledWallMs: 0,
          heapStart: heapBytes(), minimumCells: sim.cells.length, maximumCells: sim.cells.length,
          heapMinimum: heapBytes(), heapMaximum: heapBytes(),
          qualityFrames: {}, checkpoints: [],
          interruptions: new Set(),
        };
        let checkpoint = 0;
        progressTimer = setInterval(() => {
          const detail = snapshot();
          observeInterruption();
          if (Number.isFinite(detail.heapBytes)) {
            record.heapMinimum = record.heapMinimum === null ? detail.heapBytes : Math.min(record.heapMinimum, detail.heapBytes);
            record.heapMaximum = record.heapMaximum === null ? detail.heapBytes : Math.max(record.heapMaximum, detail.heapBytes);
          }
          if (++checkpoint % 6 === 0) record.checkpoints.push(detail); // One bounded record/minute.
          emit(detail);
        }, 10000);
        await wait(scenarioSampleMs);
        clearInterval(progressTimer); progressTimer = null;
        const elapsedMs = clock() - record.start;
        const interval = record.frame.summary();
        const measuredFps = record.simulation.count * 1000 / elapsedMs;
        observeInterruption();
        const achievedSceneRate = (sim.time - record.simStart) / (elapsedMs / 1000);
        const achievedSpeed = playbackSpeedFromRate(achievedSceneRate);
        const physicsExpected = currentOptions.physics !== false;
        const requestedSpeed = currentOptions.speed ?? 1;
        const requestedSceneRate = playbackRate(requestedSpeed);
        const fixedCohort = currentOptions.scenario !== "churn";
        const populationMaintained = !fixedCohort || (current.actualCells === currentOptions.count && record.minimumCells === currentOptions.count && record.maximumCells === currentOptions.count && sim.cells.length === currentOptions.count);
        const physicsSpeedMaintained = !physicsExpected || (achievedSceneRate >= requestedSceneRate * 0.98 && achievedSceneRate <= requestedSceneRate * 1.02);
        const renderingTargetPassed = interval.count > 0 && measuredFps >= 58 && interval.p95 <= 20;
        const targetEligible = physicsExpected && requestedSpeed === 1 && fixedCohort;
        const warnings = Array.from(record.interruptions);
        if (!populationMaintained) warnings.push("The requested fixed population was not maintained");
        if (!physicsSpeedMaintained) warnings.push("Achieved scene-clock rate was outside 98% to 102% of the mapped playback rate");
        if (interval.count < 30) warnings.push("Few frame intervals were captured; percentile estimates are coarse. FPS still includes the entire sample window.");
        const diagnosticsEnd = simDiagnostics();
        const counters = {};
        for (const key of Object.keys(diagnosticsEnd)) {
          if (Number.isFinite(diagnosticsEnd[key])) counters[key] = key.startsWith("last") ? diagnosticsEnd[key] : diagnosticsEnd[key] - (record.diagnosticsStart[key] ?? 0);
        }
        const result = {
          ...current,
          elapsedMs,
          frames: record.simulation.count,
          fps: measuredFps,
          rafIntervalFps: interval.mean > 0 ? 1000 / interval.mean : 0,
          frameIntervalMs: interval,
          simulationMs: record.simulation.summary(), renderSubmissionMs: record.render.summary(),
          drawCalls: record.drawCalls.summary(),
          tailPoints: record.tailPoints.summary(), memoryMarks: record.memoryMarks.summary(),
          overlayRefreshes: record.overlayRefreshes, cacheBuilds: record.cacheBuilds,
          longFramePercent: interval.count ? record.longFrames * 100 / interval.count : 0,
          stallsOver100Ms: record.stallsOver100Ms,
          simulationSeconds: sim.time - record.simStart,
          frameSceneAdvanceSeconds: record.sceneAdvanceSeconds,
          sampledWallMs: record.sampledWallMs,
          achievedSpeed,
          achievedSceneRate,
          requestedSceneRate,
          minimumCells: record.minimumCells, maximumCells: record.maximumCells, finalCells: sim.cells.length,
          quality: copy(adapter.getQuality()), qualityFrames: record.qualityFrames,
          heapStartBytes: record.heapStart, heapEndBytes: heapBytes(),
          heapMinimumBytes: record.heapMinimum, heapMaximumBytes: record.heapMaximum,
          renderer: rendererDiagnostics(),
          diagnostics: counters, diagnosticsEnd, checkpoints: record.checkpoints,
          viewport: adapter.getViewport(),
          visibility: globalThis.document?.visibilityState ?? null,
          acceptanceKind: !physicsExpected ? "render-only diagnostic" : !fixedCohort ? "variable-population stress" : requestedSpeed > 1 ? "accelerated stress" : requestedSpeed < 1 ? "slow-playback diagnostic" : "fixed-population 1x target",
          acceptanceEligible: targetEligible,
          fixedPopulationMaintained: populationMaintained,
          physicsSpeedMaintained,
          renderingPassed60FpsTarget: renderingTargetPassed,
          interruptions: Array.from(record.interruptions),
          passed60FpsTarget: targetEligible && populationMaintained && physicsSpeedMaintained && record.interruptions.size === 0 && renderingTargetPassed,
          warnings,
        };
        report.results.push(result);
        emit({ phase: "complete", result });
        record = null;
      }
      report.cancelled = cancelled;
      report.ok = !cancelled && report.results.length === configurations.length && report.results.every(result => result.frames > 0);
      report.finishedAt = new Date().toISOString();
      latest = report;
      return report;
    } finally {
      clearInterval(progressTimer);
      active = false; phase = "idle"; record = null;
      sim.random = previousRandom;
      adapter.setSettings(savedSettings);
      adapter.setState(savedState);
      adapter.invalidate();
      savedSettings = savedState = null;
    }
  }

  return {
    configure, run, recordFrame, snapshot,
    cancel() { cancelled = true; for (const finish of pendingWaits) finish(); },
    get active() { return active; },
    get forceFrames() { return active; },
    get latest() { return latest; },
  };
}
