#!/usr/bin/env node
/** Seeded behavior comparison and short CPU benchmark; never a native FPS claim. */
import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import os from 'node:os';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const option = (key, fallback) => process.argv.slice(2).find(value => value.startsWith(`--${key}=`))?.slice(key.length + 3) ?? fallback;
const afterRoot = resolve(root, option('after', 'web'));
let beforeRoot = resolve(root, option('before', '.tmp/physics-four-before-20261025/web'));
try { await access(resolve(beforeRoot, 'sim.js')); } catch { beforeRoot = null; }
const reportPath = resolve(root, option('report', '.tmp/physics-optimization.json'));
const warmTicks = Number(option('warm', '480')), ticks = Number(option('ticks', '180'));
const mode = option('mode', 'all');
const pairing = option('pairing', 'interleaved');
if (!['all', 'verify', 'benchmark'].includes(mode) || !Number.isInteger(ticks) || ticks < 5 || !Number.isInteger(warmTicks) || warmTicks < 0) throw Error('Use --mode=all|verify|benchmark and positive integer --ticks / nonnegative --warm.');
if (!['interleaved', 'abba'].includes(pairing)) throw Error('Use --pairing=interleaved|abba.');
const hash = value => createHash('sha256').update(value).digest('hex');
const load = async folder => {
  const [simulation, settings, benchmark] = await Promise.all(['sim.js', 'settings.js', 'benchmark.js'].map(name => import(pathToFileURL(resolve(folder, name)))));
  const source = Object.fromEntries(await Promise.all(['sim.js', 'environment.js', 'history.js', 'settings.js', 'benchmark.js', 'playback.js', 'factions.js'].map(async name => [name, hash(await readFile(resolve(folder, name)))])));
  return { ...simulation, ...settings, ...benchmark, folder, source };
};
const after = await load(afterRoot), before = beforeRoot ? await load(beforeRoot) : null;

function world(modules, { count = 300, terrain = 100, seed = 20261025, settings: edits = {}, mixed = false, crowded = false } = {}) {
  let settings = modules.normalizeSettings({ ...modules.DEFAULT_SETTINGS, initialCells: 1, minimumWalkableDesktop: terrain, minimumWalkableMobile: terrain, ...edits });
  const simulation = new modules.Simulation(1600, 900, settings, modules.seededRandom(seed));
  let state = { speed: 1, paused: false, physicsEnabled: true };
  const controller = modules.createBenchmarkController({
    simulation, renderer: null, getSettings: () => settings,
    setSettings: value => { settings = modules.normalizeSettings(value); simulation.applySettings(settings); },
    getState: () => state, setState: value => { state = { ...state, ...value }; },
    invalidate() {}, getViewport: () => ({ width: 1600, height: 900, dpr: 1 }),
    getQuality: () => ({ mode: 'high', profile: 'CPU only' }),
  });
  controller.configure({ count, seed, speed: 1, scenario: crowded ? 'crowded' : 'uniform', mixedLevels: mixed,
    settings: { minimumWalkableDesktop: terrain, minimumWalkableMobile: terrain, birthChance: 0, autoRestart: false, ...edits } });
  return simulation;
}

const point = value => [value.x, value.y];
function publicState(simulation) {
  const fields = ['id', 'name', 'level', 'factionId', 'experience', 'x', 'y', 'angle', 'radius', 'naturalRadius', 'speed', 'currentSpeed', 'speedMultiplier', 'vision', 'turnRate', 'wanderStrength', 'wanderAngle', 'cooldown', 'eaten', 'bornAt', 'generation', 'alive', 'state', 'targetId', 'nextPerception', 'nextSense', 'accelerationStart', 'accelerationEnd', 'accelerationPeak', 'accelerationCount', 'accelerationKind', 'randomAccelerationDelay'];
  return {
    time: simulation.time, settings: simulation.settings, stats: simulation.stats, lonelySince: simulation.lonelySince, randomCalls: simulation._verificationRandomCalls ?? null,
    cells: simulation.cells.map(cell => ({
      values: fields.map(field => cell[field] ?? null),
      tail: Array.from(cell.tail, point),
      memory: Array.from(cell.memory, mark => [mark.x, mark.y, mark.level, mark.factionId ?? null, mark.sourceId, mark.kind, mark.seenAt, mark._strength ?? 1, simulation.getMemoryStrength(mark)]),
      guide: cell.memoryGuide ? [cell.memoryGuide.x, cell.memoryGuide.y, cell.memoryGuide.sourceId, cell.memoryGuide.seenAt, cell.memoryGuide.kind] : null,
    })),
    corpses: simulation.corpses.map(corpse => [corpse.id, corpse.level, corpse.factionId ?? null, corpse.x, corpse.y, corpse.radius, corpse.diedAt]),
    births: Array.from(simulation.birthEchoes, echo => [echo.id, echo.x, echo.y, echo.radius, echo.level, echo.childLevel, echo.childId, echo.factionId ?? null, echo.bornAt]),
    contacts: Array.from(simulation.contacts, ([key, contact]) => [key, contact.a.id, contact.b.id, contact.separationDistance ?? null]),
    pending: simulation.pendingContacts.map(cell => cell.id),
  };
}

const equivalence = [];
if (before && mode !== 'benchmark') {
  const cases = [
    { name: '300 cells with full memory', count: 300, steps: 600, terrain: 100 },
    { name: 'terrain and active births', count: 32, steps: 480, terrain: 65, settings: { birthChance: 0.5, maxCells: 100 } },
    { name: 'mixed-level encounters', count: 40, steps: 480, terrain: 65, mixed: true, settings: { birthChance: 1, maxCells: 120 } },
    { name: 'faction encounters', count: 36, steps: 480, terrain: 65, mixed: true, settings: { factionMode: true, factionCount: 3, birthChance: 1, maxCells: 120 } },
    { name: 'crowded cells', count: 100, steps: 240, crowded: true, terrain: 100 },
    { name: 'resize, traits and mode transitions', count: 30, steps: 420, terrain: 65, mixed: true, transitions: true, settings: { birthChance: 1, maxCells: 100 } },
  ];
  for (const specification of cases) {
    const a = world(before, specification), b = world(after, specification);
    for (const simulation of [a, b]) {
      const random = simulation.random;
      simulation._verificationRandomCalls = 0;
      simulation.random = () => { simulation._verificationRandomCalls++; return random(); };
    }
    let same = true, mismatchTick = null, digest = null, mismatch = null;
    for (let step = 0; step <= specification.steps; step++) {
      if (specification.transitions) for (const simulation of [a, b]) {
        if (step === 80) for (const cell of simulation.cells) cell.experience = 49;
        if (step === 140) simulation.resize(960, 640);
        if (step === 200) simulation.applySettings({ ...simulation.settings, baseRadius: 8, memoryDuration: 7 });
        if (step === 260) simulation.applySettings({ ...simulation.settings, factionMode: true, factionCount: 3 });
        if (step === 320) simulation.addCellsForFactions();
        if (step === 360) simulation.applySettings({ ...simulation.settings, factionMode: false });
      }
      if (step) { a.step(1 / 60); b.step(1 / 60); }
      if (step % 20 && step !== specification.steps) continue;
      const stateA = publicState(a), stateB = publicState(b);
      const jsonA = JSON.stringify(stateA), jsonB = JSON.stringify(stateB);
      if (jsonA !== jsonB) {
        same = false; mismatchTick = step;
        mismatch = { before: stateA, after: stateB };
        break;
      }
      digest = hash(jsonA);
    }
    equivalence.push({ name: specification.name, same, comparedTicks: specification.steps, mismatchTick, finalDigest: digest, finalCells: b.cells.length, stats: b.stats });
    if (mismatch) {
      await mkdir(dirname(reportPath), { recursive: true });
      await writeFile(reportPath + '.mismatch.json', JSON.stringify({ specification, tick: mismatchTick, ...mismatch }, null, 2));
    }
    console.log(`${same ? 'PASS' : 'FAIL'} exact trace: ${specification.name}${same ? '' : ` at tick ${mismatchTick}`}`);
    if (!same) break;
  }
}

function summarize(simulation, samples, diagnosticsStart) {
  const sorted = Array.from(samples).sort((a, b) => a - b);
  const diagnostics = {};
  for (const [key, value] of Object.entries(simulation.diagnostics)) if (Number.isFinite(value)) diagnostics[key] = key.startsWith('last') ? value : value - (diagnosticsStart[key] ?? 0);
  return {
    ticks, meanTickMs: samples.reduce((sum, value) => sum + value, 0) / ticks,
    p50TickMs: sorted[Math.ceil(ticks * 0.5) - 1], p95TickMs: sorted[Math.ceil(ticks * 0.95) - 1],
    cells: simulation.cells.length, diagnostics, stats: simulation.stats,
  };
}

function measure(simulation) {
  const samples = new Float64Array(ticks), diagnosticsStart = { ...simulation.diagnostics };
  for (let tick = 0; tick < ticks; tick++) {
    const start = performance.now(); simulation.step(1 / 60); samples[tick] = performance.now() - start;
  }
  return summarize(simulation, samples, diagnosticsStart);
}

function measurePair(a, b) {
  const sampleA = new Float64Array(ticks), sampleB = new Float64Array(ticks);
  const diagnosticsA = { ...a.diagnostics }, diagnosticsB = { ...b.diagnostics };
  for (let tick = 0; tick < ticks; tick++) {
    // Alternate which version runs first, keeping both measurements adjacent
    // and both worlds at the same scene time despite host/core-speed changes.
    if (tick & 1) {
      let start = performance.now(); b.step(1 / 60); sampleB[tick] = performance.now() - start;
      start = performance.now(); a.step(1 / 60); sampleA[tick] = performance.now() - start;
    } else {
      let start = performance.now(); a.step(1 / 60); sampleA[tick] = performance.now() - start;
      start = performance.now(); b.step(1 / 60); sampleB[tick] = performance.now() - start;
    }
  }
  return [summarize(a, sampleA, diagnosticsA), summarize(b, sampleB, diagnosticsB)];
}

const results = [];
if (mode !== 'verify' && equivalence.every(row => row.same)) {
  for (const terrain of [100, 65]) {
    if (before && pairing === 'interleaved') {
      const a = world(before, { terrain }), b = world(after, { terrain });
      for (let tick = 0; tick < warmTicks; tick++) { a.step(1 / 60); b.step(1 / 60); }
      const measured = measurePair(a, b);
      for (let index = 0; index < 2; index++) {
        const row = { phase: index ? 'after' : 'before', terrain, ...measured[index] };
        results.push(row);
        console.log(`${row.phase}, 300 cells, ${terrain === 100 ? 'no terrain' : 'terrain'}: ${row.meanTickMs.toFixed(3)} ms/tick; p95 ${row.p95TickMs.toFixed(3)} ms`);
      }
      continue;
    }
    const phases = before ? ['before', 'after', 'after', 'before'] : ['after'];
    for (const phase of phases) {
      const simulation = world(phase === 'before' ? before : after, { terrain });
      for (let tick = 0; tick < warmTicks; tick++) simulation.step(1 / 60);
      const row = { phase, terrain, ...measure(simulation) };
      results.push(row);
      console.log(`${phase}, 300 cells, ${terrain === 100 ? 'no terrain' : 'terrain'}: ${row.meanTickMs.toFixed(3)} ms/tick; p95 ${row.p95TickMs.toFixed(3)} ms`);
    }
  }
}
const comparisons = [];
if (before) for (const terrain of [100, 65]) {
  const select = phase => results.filter(row => row.terrain === terrain && row.phase === phase);
  const mean = rows => rows.length ? rows.reduce((sum, row) => sum + row.meanTickMs, 0) / rows.length : null;
  const beforeMs = mean(select('before')), afterMs = mean(select('after'));
  if (beforeMs !== null && afterMs !== null) comparisons.push({ terrain, beforeMs, afterMs, reductionPercent: (1 - afterMs / beforeMs) * 100, beforeFiveTickFrameMs: beforeMs * 5, afterFiveTickFrameMs: afterMs * 5 });
}
const report = {
  generatedAtUtc: new Date().toISOString(), ok: equivalence.every(row => row.same), runtime: process.version,
  hardware: { cpu: os.cpus()[0]?.model, logicalProcessors: os.cpus().length },
  methodology: `Fixed 1/60 scene-second steps. Current 1x requires five ticks per 60 FPS display frame. No renderer or native FPS measurement. Benchmarks use 300 seeded level-1 cells with births disabled at the population cap, ${pairing === 'interleaved' ? 'old/new steps measured back-to-back with alternating first version' : 'ABBA order'}, fixed warm-up/sample ticks. Equivalence compares public state exactly every 20 ticks including positions, histories, events, targets, RNG counts and pending contacts.`,
  pairing,
  warmTicks, ticks, before: before ? { folder: before.folder, source: before.source } : null, after: { folder: after.folder, source: after.source },
  equivalence, comparisons, results,
};
await mkdir(dirname(reportPath), { recursive: true });
await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(`Report: ${reportPath}`);
if (!report.ok) process.exitCode = 1;
