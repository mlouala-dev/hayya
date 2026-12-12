#!/usr/bin/env node
/** Seeded shoreline CPU/recovery benchmark. Native frame pacing is a separate test. */
import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import os from 'node:os';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const option = (name, fallback) => process.argv.slice(2).find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const suite = option('suite', 'quick'), mode = option('mode', 'all');
const counts = option('counts', '30,150,300').split(',').map(Number);
const samples = Number(option('samples', '8')), warm = Number(option('warm', '2'));
const frames = Number(option('frames', '8'));
const reportPath = resolve(root, option('report', '.tmp/shoreline-before-after.json'));
let beforeRoot = resolve(root, option('before', '.tmp/shoreline-before-20261025/web'));
const afterRoot = resolve(root, option('after', 'web'));
if (!['quick', 'full'].includes(suite) || !['all', 'replay', 'physics'].includes(mode) ||
    counts.some(n => !Number.isInteger(n) || n < 2 || n > 400) ||
    !Number.isInteger(samples) || samples < 2 || !Number.isInteger(warm) || warm < 0 ||
    !Number.isInteger(frames) || frames < 2 || frames > 120)
  throw Error('Use --suite=quick|full --mode=all|replay|physics --counts=30,150,300 and valid integer --samples/--warm/--frames.');
try { await access(resolve(beforeRoot, 'sim.js')); } catch { beforeRoot = null; }
const hash = data => createHash('sha256').update(data).digest('hex');
const sourceFiles = ['sim.js', 'environment.js', 'settings.js', 'history.js', 'factions.js', 'playback.js'];
async function hashes(folder) {
  return Object.fromEntries(await Promise.all(sourceFiles.map(async file => [file, hash(await readFile(resolve(folder, file)))])));
}
async function load(folder, label) {
  const [{ Simulation }, { generateEnvironment }] = await Promise.all(['sim.js', 'environment.js'].map(file => import(pathToFileURL(resolve(folder, file)))));
  return { label, folder, Simulation, generateEnvironment,
    Environment: generateEnvironment(100, 100, 100, () => 0.5).constructor,
    source: await hashes(folder) };
}
const before = beforeRoot ? await load(beforeRoot, 'before') : null;
const after = await load(afterRoot, 'after');
const versions = before ? [before, after] : [after];
const width = 1600, height = 1000, sceneRate = 5, displayHz = 60;
const random = seed => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const contour = x => 0.15 + 0.004 * Math.sin(x * 24) + 0.0012 * Math.sin(x * 103);
const coveContour = x => contour(x) + 0.075 * Math.exp(-(((x - 0.5) / 0.045) ** 2));
const rectangle = (left, top, right, bottom) => [
  { x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom },
];
function terrain(modules, kind) {
  if (kind === 'generated-coast') return modules.generateEnvironment(width, height, 65, random(20261025));
  if (kind === 'open') return new modules.Environment(width, height, [], 100);
  if (kind === 'narrow-passage') return new modules.Environment(width, height,
    [rectangle(0, 0, 0.4, 1), rectangle(0.6, 0, 1, 1)].map(points => ({ kind: 'border', points })), 50);
  const points = [{ x: 0, y: 0 }, { x: 1, y: 0 }];
  const segments = kind === 'flat-shore' ? 1 : 512;
  for (let i = segments; i >= 0; i--) {
    const x = i / segments;
    points.push({ x, y: kind === 'flat-shore' ? 0.15 : kind === 'concave-shore' ? coveContour(x) : contour(x) });
  }
  return new modules.Environment(width, height, [{ kind: 'border', points }], 65);
}
function fixture(modules, specification) {
  const { count, kind, mixed = false } = specification;
  const sim = new modules.Simulation(width, height, {
    initialCells: 1, maxCells: 400, minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    autoRestart: false, restartDelay: 60, birthChance: 0, factionMode: true,
  }, random(20261025));
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
  for (let i = 0; i < count; i++) sim.addCell({
    level: mixed ? [1, 3, 5, 7][i % 4] : 3, factionId: 0,
    x: 80 + i % 25 * 54, y: 300 + Math.floor(i / 25) * 54,
    angle: -Math.PI / 2, cooldown: 60,
  });
  if (sim.cells.length !== count) throw Error(`Could not seed ${count} ${kind} cells.`);
  sim.environment = terrain(modules, kind); sim.boundaries = [sim.rectangle, sim.environment];
  const maxRadius = Math.max(...sim.cells.map(cell => cell.radius));
  const columns = kind === 'narrow-passage' ? Math.max(2, Math.floor((width * 0.2 - maxRadius * 2 - 6) / (2 * maxRadius))) : 15;
  const positions = [];
  for (let i = 0; i < count; i++) {
    const cell = sim.cells[i];
    const spacing = maxRadius * 2 * 0.99;
    cell.x = (kind === 'narrow-passage' ? width * 0.4 + maxRadius + 3 : 450) + i % columns * spacing;
    const y0 = kind === 'narrow-passage' ? 90 : kind === 'concave-shore' ? coveContour(cell.x / width) * height :
      kind === 'detailed-shore' || kind === 'mixed-radii' ? contour(cell.x / width) * height :
        kind === 'generated-coast' ? 80 : height * 0.15;
    cell.y = y0 + maxRadius + Math.floor(i / columns) * spacing;
    sim.environment.constrain(cell);
    positions.push([cell.x, cell.y, cell.angle, cell.radius]);
  }
  // An independent original geometry implementation checks both versions. This
  // avoids an incorrect new edge index certifying its own containment results.
  const ReferenceEnvironment = before?.Environment ?? modules.Environment;
  const reference = new ReferenceEnvironment(width, height, sim.environment._definitions,
    sim.environment.minWalkablePercent, sim.environment.mobile);
  const reset = () => {
    sim.cells.forEach((cell, i) => { cell.x = positions[i][0]; cell.y = positions[i][1]; cell.angle = positions[i][2]; cell.radius = positions[i][3]; });
    sim.diagnostics.solverPasses = sim.diagnostics.solverFallbacks = 0;
    sim.diagnostics.lastSolverPasses = 0;
  };
  return { sim, reference, reset, fixtureHash: hash(JSON.stringify(positions)) };
}
function invariant(world) {
  const { sim, reference } = world;
  let minGap = Infinity, terrainPenetration = 0, rectanglePenetration = 0, finite = true, radiusRatio = 1;
  const sample = { distance: Infinity, nx: 0, ny: 0 };
  for (let i = 0; i < sim.cells.length; i++) {
    const cell = sim.cells[i];
    finite &&= [cell.x, cell.y, cell.radius, cell.angle].every(Number.isFinite);
    radiusRatio = Math.min(radiusRatio, cell.radius / cell.naturalRadius);
    const distance = reference._exactSample(cell.x, cell.y, sample).distance;
    terrainPenetration = Math.max(terrainPenetration, cell.radius - distance);
    rectanglePenetration = Math.max(rectanglePenetration, cell.radius - cell.x, cell.radius - cell.y,
      cell.x + cell.radius - sim.width, cell.y + cell.radius - sim.height);
    for (let j = i + 1; j < sim.cells.length; j++) {
      const other = sim.cells[j];
      minGap = Math.min(minGap, Math.hypot(cell.x - other.x, cell.y - other.y) - cell.radius - other.radius);
    }
  }
  return { passed: finite && minGap >= -1e-5 && terrainPenetration <= 1e-5 && rectanglePenetration <= 1e-5 && radiusRatio >= 1 - 1e-9,
    finite, minimumBodyGap: Number.isFinite(minGap) ? minGap : null,
    maximumBodyPenetration: Math.max(0, -minGap), maximumTerrainPenetration: Math.max(0, terrainPenetration),
    maximumRectanglePenetration: Math.max(0, rectanglePenetration), minimumRadiusRatio: radiusRatio,
    finalCells: sim.cells.length, radiusScale: sim.radiusScale };
}
function instrument(sim) {
  const counts = {}, restore = [];
  const geometryDiagnostics = sim.environment.diagnostics;
  const startDiagnostics = geometryDiagnostics ? { ...geometryDiagnostics } : null;
  const wrap = (object, method, label, countEdges = false) => {
    if (typeof object[method] !== 'function') return;
    const original = object[method], own = Object.hasOwn(object, method);
    object[method] = function (...args) {
      counts[label] = (counts[label] || 0) + 1;
      if (countEdges) counts.fullScanPolygonEdges = (counts.fullScanPolygonEdges || 0) + args[0]._edges.length / 8;
      return original.apply(this, args);
    };
    restore.push(() => { if (own) object[method] = original; else delete object[method]; });
  };
  for (const key of ['solveOverlap', 'findFreePosition', 'packCells', 'buildSolverPairs']) wrap(sim, key, key);
  for (const key of ['constrain', '_exactSample', '_isDiscFreeExact', '_sweep', '_considerFree']) wrap(sim.environment, key, `terrain.${key}`);
  // Indexed versions must expose their actual visited-edge counters. The old
  // all-edge polygon loop permits exact edge visits from its call count.
  wrap(sim.environment, '_polygonSample', 'terrain._polygonSample', !geometryDiagnostics);
  return {
    finish() {
      for (const undo of restore.reverse()) undo();
      const diagnostics = startDiagnostics ? Object.fromEntries(Object.entries(sim.environment.diagnostics)
        .filter(([, value]) => Number.isFinite(value)).map(([key, value]) => [key, /^index(?:Nodes|Bytes)$/.test(key) ? value : value - (startDiagnostics[key] ?? 0)])) : null;
      return { calls: counts, actualGeometryDiagnostics: diagnostics,
        edgeCountMethod: diagnostics ? 'Actual geometry diagnostics; see counter names.' : 'Original polygon full-loop count; excludes sweep edges.' };
    },
  };
}
function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return { samples: values.length, meanMs: values.reduce((sum, value) => sum + value, 0) / values.length,
    p50Ms: sorted[Math.ceil(sorted.length * 0.5) - 1], p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1], maxMs: sorted.at(-1) };
}
function diagnosticDelta(sim, beforeValues) {
  return Object.fromEntries(Object.entries(sim.diagnostics).filter(([, value]) => Number.isFinite(value))
    .map(([key, value]) => [key, key.startsWith('last') ? value : value - (beforeValues[key] ?? 0)]));
}
const results = [];
const replayKinds = suite === 'quick' ? ['open', 'flat-shore', 'detailed-shore'] :
  ['open', 'flat-shore', 'detailed-shore', 'mixed-radii', 'concave-shore', 'narrow-passage', 'generated-coast'];
const specifications = counts.flatMap(count => replayKinds.filter(kind => kind !== 'narrow-passage' || count <= 150)
  .map(kind => ({ name: `${count} ${kind}`, count, kind, mixed: kind === 'mixed-radii' })));
for (const specification of specifications) {
  if (mode === 'physics') break;
  const worlds = versions.map(modules => ({ ...fixture(modules, specification), modules, times: [] }));
  for (let i = 0; i < warm; i++) for (const world of worlds) { world.reset(); world.sim.separateCells(); }
  for (let i = 0; i < samples; i++) for (const world of (i % 2 ? [...worlds].reverse() : worlds)) {
    world.reset(); const start = performance.now(); world.sim.separateCells(); world.times.push(performance.now() - start);
  }
  const rows = worlds.map(world => {
    world.reset(); const probe = instrument(world.sim); const counters = { ...world.sim.diagnostics };
    world.sim.separateCells(); const work = probe.finish();
    return { version: world.modules.label, fixtureHash: world.fixtureHash, ...summarize(world.times),
      diagnostics: diagnosticDelta(world.sim, counters), geometry: work,
      stateHash: hash(JSON.stringify(world.sim.cells.map(c => [c.id, c.x, c.y, c.radius, c.angle]))),
      invariants: invariant(world) };
  });
  const baseline = rows.find(row => row.version === 'before'), current = rows.find(row => row.version === 'after');
  const result = { workload: 'collision replay', ...specification, rows,
    comparableFixtures: !baseline || baseline.fixtureHash === current.fixtureHash,
    meanCpuReductionPercent: baseline ? 100 * (1 - current.meanMs / baseline.meanMs) : null,
    sameFinalGeometry: baseline ? baseline.stateHash === current.stateHash : null };
  results.push(result);
  console.log(`${specification.name}: ${baseline ? baseline.meanMs.toFixed(2) + ' → ' : ''}${current.meanMs.toFixed(2)} ms collision CPU; invariants ${rows.every(r => r.invariants.passed) ? 'PASS' : 'FAIL'}`);
}
if (mode !== 'replay') {
  const physicsKinds = suite === 'quick' ? ['detailed-shore'] : ['detailed-shore', 'mixed-radii', 'concave-shore', 'narrow-passage', 'generated-coast'];
  for (const count of counts) for (const kind of physicsKinds.filter(kind => kind !== 'narrow-passage' || count <= 150)) {
    const specification = { count, kind, mixed: kind === 'mixed-radii' };
    const worlds = versions.map(modules => ({ ...fixture(modules, specification), modules, times: [], maximumPenetration: 0, passed: true, startTime: 0 }));
    for (const world of worlds) {
      world.sim.separateCells();
      world.initialInvariants = invariant(world);
      world.startTime = world.sim.time;
      world.diagnosticsStart = { ...world.sim.diagnostics };
      world.geometryStart = world.sim.environment.diagnostics ? { ...world.sim.environment.diagnostics } : null;
    }
    for (let i = 0; i < frames; i++) for (const world of (i % 2 ? [...worlds].reverse() : worlds)) {
      const start = performance.now(); world.sim.step(sceneRate / displayHz); world.times.push(performance.now() - start);
      const check = invariant(world);
      world.passed &&= check.passed && check.finalCells === count;
      world.maximumPenetration = Math.max(world.maximumPenetration, check.maximumBodyPenetration, check.maximumTerrainPenetration, check.maximumRectanglePenetration);
    }
    const rows = worlds.map(world => ({ version: world.modules.label, fixtureHash: world.fixtureHash,
      ...summarize(world.times), sceneSecondsAdvanced: world.sim.time - world.startTime,
      requestedSceneSecondsAdvanced: frames * sceneRate / displayHz,
      sceneClockMaintained: Math.abs((world.sim.time - world.startTime) - frames * sceneRate / displayHz) < 1e-8,
      diagnostics: diagnosticDelta(world.sim, world.diagnosticsStart), initialInvariants: world.initialInvariants,
      actualGeometryDiagnostics: world.geometryStart ? Object.fromEntries(Object.entries(world.sim.environment.diagnostics)
        .filter(([, value]) => Number.isFinite(value)).map(([key, value]) => [key, /^index(?:Nodes|Bytes)$/.test(key) ? value : value - (world.geometryStart[key] ?? 0)])) : null,
      invariants: { ...invariant(world), allMeasuredFramesPassed: world.passed, maximumPenetrationAcrossFrames: world.maximumPenetration } }));
    results.push({ workload: 'full physics', ...specification, frameSceneSeconds: sceneRate / displayHz, rows,
      comparableFixtures: rows.length < 2 || rows[0].fixtureHash === rows[1].fixtureHash });
    console.log(`${count} ${kind}: full physics ${rows.map(row => row.version + ' ' + row.meanMs.toFixed(2) + ' ms/5-tick frame').join('; ')}; invariants ${rows.every(row => row.invariants.allMeasuredFramesPassed && row.sceneClockMaintained) ? 'PASS' : 'FAIL'}`);
  }
}
for (const modules of versions) modules.sourceUnchanged = JSON.stringify(modules.source) === JSON.stringify(await hashes(modules.folder));
const report = {
  schemaVersion: 1, recordedAtUtc: new Date().toISOString(), kind: 'CPU-only shoreline comparison; not native FPS acceptance',
  methodology: { suite, mode, counts, samples, warm, frames, pairing: 'Adjacent before/after runs alternate first version; collision replay resets to identical compressed geometry.',
    collisionCompression: 0.01, sceneRate, displayHz, invariantTolerance: 1e-5,
    caveats: ['No renderer, GPU, requestAnimationFrame pacing or physical device is measured.',
      'Short-sample p95 is coarse; default eight samples makes it the maximum.',
      'Terrain-aware separation intentionally changes trajectories, so old/new final-state equality is descriptive, not an acceptance gate.',
      'Full-physics worlds evolve independently after the matched initial geometry.'] },
  runtime: { node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model, logicalProcessors: os.cpus().length },
  viewport: { width, height }, versions: versions.map(({ label, folder, source, sourceUnchanged }) => ({ label, folder, source, sourceUnchanged })),
  results,
};
report.ok = versions.every(v => v.sourceUnchanged) && results.every(result => result.comparableFixtures && result.rows.every(row =>
  row.invariants.passed && row.initialInvariants?.passed !== false && row.invariants.finalCells === result.count && row.sceneClockMaintained !== false && row.invariants.allMeasuredFramesPassed !== false));
await mkdir(dirname(reportPath), { recursive: true }); await writeFile(reportPath, JSON.stringify(report, null, 2));
console.log(`Shoreline CPU report: ${reportPath}`);
if (!report.ok) process.exitCode = 1;
