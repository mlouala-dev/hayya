#!/usr/bin/env node
/** Short, paired CPU test of valid, continuously driven cell packs. No renderer/FPS claim. */
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import os from 'node:os';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const option = (name, fallback) => process.argv.slice(2).find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const suite = option('suite', 'quick');
const counts = option('counts', '20,50,150,300').split(',').map(Number);
const frames = Number(option('frames', suite === 'full' ? '12' : '6'));
const warm = Number(option('warm', suite === 'full' ? '4' : '2'));
const budgetSeconds = Number(option('budget', suite === 'full' ? '180' : '60'));
const validation = option('validate', 'tick');
const reportPath = resolve(root, option('report', '.tmp/contact-before-after.json'));
const beforeRoot = resolve(root, option('before', '.tmp/contact-before-20261026/web'));
const afterRoot = resolve(root, option('after', 'web'));
const currentOnly = process.argv.includes('--current-only');
if (!['quick', 'full'].includes(suite) || !['tick', 'frame'].includes(validation) ||
    counts.some(n => !Number.isInteger(n) || n < 4 || n > 400) || !counts.length ||
    !Number.isInteger(frames) || frames < 2 || frames > 120 || !Number.isInteger(warm) || warm < 0 || warm > 120 ||
    !Number.isFinite(budgetSeconds) || budgetSeconds < 1)
  throw Error('Use --suite=quick|full --counts=20,50,150,300 --frames=6 --warm=2 --validate=tick|frame --budget=60.');
if (!currentOnly) await access(resolve(beforeRoot, 'sim.js')).catch(() => {
  throw Error('Before snapshot is missing. Supply --before=<web folder>, or explicitly use --current-only (no speed-up comparison).');
});

const hash = value => createHash('sha256').update(value).digest('hex');
const random = seed => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
async function sourceHashes(folder) {
  const files = (await readdir(folder)).filter(file => file.endsWith('.js')).sort();
  return Object.fromEntries(await Promise.all(files.map(async file => [file, hash(await readFile(resolve(folder, file)))])));
}
async function load(folder, label) {
  const [{ Simulation }, { generateEnvironment }] = await Promise.all(['sim.js', 'environment.js']
    .map(file => import(pathToFileURL(resolve(folder, file)))));
  return { label, folder, Simulation, Environment: generateEnvironment(100, 100, 100, () => 0.5).constructor,
    source: await sourceHashes(folder) };
}
const before = currentOnly ? null : await load(beforeRoot, 'before');
const after = await load(afterRoot, 'after');
const versions = before ? [before, after] : [after];
const ReferenceEnvironment = (before ?? after).Environment;
const width = 1600, height = 1000, tickSeconds = 1 / 60, ticksPerFrame = 5;
const gap = 2e-6, tolerance = 1e-5;
const runStart = performance.now(), deadline = runStart + budgetSeconds * 1000;
const checkBudget = () => { if (performance.now() > deadline) throw Error(`Benchmark exceeded its ${budgetSeconds}s wall-clock budget.`); };

function shoreline(kind) {
  const segments = kind === 'flat-shore' ? 1 : 128;
  return Array.from({ length: segments + 1 }, (_, i) => {
    const x = i / segments;
    return { x, y: kind === 'flat-shore' ? 0.20 : 0.20 - 0.08 * Math.exp(-(((x - 0.5) / 0.10) ** 2)) };
  });
}
function shoreHeight(points, x) {
  const u = Math.max(0, Math.min(points.length - 1, x / width * (points.length - 1)));
  const index = Math.min(points.length - 2, Math.floor(u)), amount = u - index;
  return (points[index].y + (points[index + 1].y - points[index].y) * amount) * height;
}
function safeFront(points, x, radius) {
  // Conservative disc clearance from a piecewise-linear top shore. The whole
  // disc stays below every terrain vertex/edge in its horizontal interval.
  let top = Math.max(shoreHeight(points, x - radius), shoreHeight(points, x + radius));
  for (const point of points) if (point.x * width >= x - radius && point.x * width <= x + radius)
    top = Math.max(top, point.y * height);
  return top + radius + gap;
}
function definition(specification) {
  const { kind, count } = specification;
  const mixed = kind === 'mixed-shore';
  const points = kind === 'dispersed' || kind === 'interactions' || kind === 'escape-chain' ? null :
    shoreline(kind === 'flat-shore' || kind === 'sliding-shore' ? 'flat-shore' : 'concave-shore');
  const obstacles = points ? [{ kind: 'border', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, ...points.slice().reverse()] }] : [];
  const cells = [];
  const columns = count <= 20 ? 5 : count <= 50 ? 10 : count <= 150 ? 15 : 20;
  const maximumRadius = mixed ? 7 * 1.18 ** 6 : 7 * 1.18 ** 2;
  for (let i = 0; i < count; i++) {
    const level = mixed ? [1, 3, 5, 7][i % 4] : 3;
    const radius = 7 * 1.18 ** (level - 1);
    const column = i % columns, row = Math.floor(i / columns);
    const x = kind === 'dispersed' || kind === 'interactions' ? 100 + i % 20 * 60 :
      width * 0.5 + (column - (columns - 1) / 2) * (maximumRadius * 2 + gap);
    const y = points ? safeFront(points, x, maximumRadius) + row * (maximumRadius * 2 + gap) :
      100 + Math.floor(i / 20) * 55;
    cells.push({ level, radius, x, y, angle: kind === 'sliding-shore' ? -Math.PI / 4 : -Math.PI / 2,
      factionId: 0, cooldown: 3600 });
  }
  if (kind === 'interactions') {
    Object.assign(cells[0], { level: 1, radius: 7, x: 350, y: 450, angle: 0, cooldown: 0 });
    Object.assign(cells[1], { level: 1, radius: 7, x: 364, y: 450, angle: Math.PI, cooldown: 0 });
    Object.assign(cells[2], { level: 5, radius: 7 * 1.18 ** 4, x: 1000, y: 450, angle: 0, cooldown: 0 });
    Object.assign(cells[3], { level: 1, radius: 7, x: 1000 + cells[2].radius + 7, y: 450,
      angle: Math.PI, cooldown: 0, factionId: 1 });
  }
  if (kind === 'escape-chain') for (let i = 0; i < cells.length; i++)
    Object.assign(cells[i], { x: cells[i].radius + i * (cells[i].radius * 2 + gap), y: 500,
      angle: i === 0 ? Math.PI / 2 : Math.PI });
  return { cells, obstacles };
}
function world(modules, specification, shared) {
  const sim = new modules.Simulation(width, height, {
    initialCells: 1, maxCells: 400, minimumWalkableDesktop: 100, minimumWalkableMobile: 100,
    autoRestart: false, restartDelay: 60, factionMode: true, factionCount: 2,
    birthChance: specification.kind === 'interactions' ? 1 : 0, upgradeChance: 0,
    combatFailChance: 0, downgradeChance: 0, boundaryStrength: 0, wanderStrength: 0,
    accelerationEnabled: false,
  }, random(20261026));
  sim.cells = []; sim.byId.clear(); sim.contacts.clear(); sim.pendingContacts.length = 0;
  for (let i = 0; i < shared.cells.length; i++) {
    const cell = sim.addCell({ ...shared.cells[i], x: 100 + i % 20 * 60, y: 100 + Math.floor(i / 20) * 55 });
    if (!cell) throw Error(`Could not seed ${specification.count} cells.`);
    // Initial geometry is assigned only after ordinary placement, identically
    // for both versions; no version's separation solver constructs the fixture.
    Object.assign(cell, shared.cells[i]);
    cell.wanderAngle = cell.angle;
  }
  sim.environment = new modules.Environment(width, height, shared.obstacles, 65);
  sim.boundaries = [sim.rectangle, sim.environment];
  sim.buildCollisionGrid();
  const reference = new ReferenceEnvironment(width, height, shared.obstacles, 65);
  const fields = ['id', 'level', 'radius', 'naturalRadius', 'x', 'y', 'angle', 'factionId', 'cooldown',
    'speed', 'vision', 'turnRate', 'wanderStrength', 'phase', 'phase2'];
  const fixtureHash = hash(JSON.stringify({ cells: sim.cells.map(cell => fields.map(key => cell[key])),
    obstacles: shared.obstacles }));
  return { modules, sim, reference, times: [], checks: 0, allValid: true, maximumPenetration: 0,
    fixtureHash, firstCellId: sim.cells[0].id,
    initialPositions: new Map(sim.cells.map(cell => [cell.id, { x: cell.x, y: cell.y, speed: cell.speed, angle: cell.angle }])),
    minimumRadiusRatio: 1, minimumPopulation: sim.cells.length, maximumPopulation: sim.cells.length };
}
function motionSummary(world, specification) {
  let count = 0, total = 0, maximum = 0, maximumUnblockedDistanceError = 0;
  let tangent = 0, expectedTangent = 0, minimumTangentRatio = Infinity, maximumTangentRatio = -Infinity;
  let escape = 0, expectedEscape = 0;
  for (const cell of world.sim.cells) {
    const initial = world.initialPositions.get(cell.id);
    if (!initial) continue;
    const distance = Math.hypot(cell.x - initial.x, cell.y - initial.y);
    count++; total += distance; maximum = Math.max(maximum, distance);
    maximumUnblockedDistanceError = Math.max(maximumUnblockedDistanceError, Math.abs(distance - initial.speed * world.sim.time));
    if (specification.kind === 'sliding-shore') {
      const expected = Math.cos(initial.angle) * initial.speed * world.sim.time, moved = cell.x - initial.x;
      tangent += moved; expectedTangent += expected;
      minimumTangentRatio = Math.min(minimumTangentRatio, moved / expected);
      maximumTangentRatio = Math.max(maximumTangentRatio, moved / expected);
    }
    if (specification.kind === 'escape-chain' && cell.id === world.firstCellId) {
      escape = cell.y - initial.y; expectedEscape = initial.speed * world.sim.time;
    }
  }
  return { survivingInitialCells: count, meanNetDisplacementPx: count ? total / count : 0,
    maximumNetDisplacementPx: maximum,
    dispersedUnblockedMotionPassed: specification.kind !== 'dispersed' || maximumUnblockedDistanceError <= tolerance,
    slidingMotionPassed: specification.kind !== 'sliding-shore' || tangent / expectedTangent >= 0.5,
    escapeMotionPassed: specification.kind !== 'escape-chain' || (expectedEscape > 0 && escape / expectedEscape >= 0.5),
    ...(specification.kind === 'escape-chain' ? { frontCellTangentDisplacementPx: escape,
      expectedFrontCellTangentDisplacementPx: expectedEscape, achievedFrontCellTangentRatio: escape / expectedEscape } : {}),
    ...(specification.kind === 'sliding-shore' ? { meanTangentDisplacementPx: tangent / count,
      meanExpectedTangentDisplacementPx: expectedTangent / count, achievedTangentRatio: tangent / expectedTangent,
      minimumTangentRatio, maximumTangentRatio } : {}),
    ...(specification.kind === 'dispersed' ? { maximumUnblockedDistanceErrorPx: maximumUnblockedDistanceError } : {}) };
}
function invariant(world, specification) {
  const { sim, reference } = world;
  let minGap = Infinity, terrain = 0, rectangle = 0, finite = true, radiusRatio = 1;
  const sample = world._sample ??= { distance: Infinity, nx: 0, ny: 0 };
  for (let i = 0; i < sim.cells.length; i++) {
    const cell = sim.cells[i];
    finite &&= Number.isFinite(cell.x) && Number.isFinite(cell.y) && Number.isFinite(cell.radius) && Number.isFinite(cell.angle);
    radiusRatio = Math.min(radiusRatio, cell.radius / cell.naturalRadius);
    terrain = Math.max(terrain, cell.radius - reference._exactSample(cell.x, cell.y, sample).distance);
    rectangle = Math.max(rectangle, cell.radius - cell.x, cell.radius - cell.y,
      cell.x + cell.radius - width, cell.y + cell.radius - height);
    for (let j = i + 1; j < sim.cells.length; j++) {
      const other = sim.cells[j];
      minGap = Math.min(minGap, Math.hypot(cell.x - other.x, cell.y - other.y) - cell.radius - other.radius);
    }
  }
  const expectedPopulation = specification.kind === 'interactions' ? specification.count + sim.stats.births - sim.stats.deaths : specification.count;
  const body = Math.max(0, -minGap);
  const passed = finite && body <= tolerance && terrain <= tolerance && rectangle <= tolerance &&
    radiusRatio >= 1 - 1e-9 && sim.cells.length === expectedPopulation && sim.radiusScale >= 1 - 1e-9;
  world.checks++; world.allValid &&= passed;
  world.maximumPenetration = Math.max(world.maximumPenetration, body, terrain, rectangle);
  world.minimumRadiusRatio = Math.min(world.minimumRadiusRatio, radiusRatio);
  world.minimumPopulation = Math.min(world.minimumPopulation, sim.cells.length);
  world.maximumPopulation = Math.max(world.maximumPopulation, sim.cells.length);
  return { passed, finite, maximumBodyPenetration: body, maximumTerrainPenetration: Math.max(0, terrain),
    maximumRectanglePenetration: Math.max(0, rectangle), minimumRadiusRatio: radiusRatio,
    finalCells: sim.cells.length, expectedPopulation, radiusScale: sim.radiusScale };
}
const numeric = object => Object.fromEntries(Object.entries(object ?? {}).filter(([, value]) => Number.isFinite(value)));
function delta(current, start) {
  return Object.fromEntries(Object.entries(numeric(current)).map(([key, value]) => [key,
    key.startsWith('last') || key.startsWith('motionLast') || key === 'motionBlockedCells' || /^index(?:Nodes|Bytes)$/.test(key)
      ? value : value - (start[key] ?? 0)]));
}
function summary(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return { samples: values.length, meanMs: values.reduce((a, b) => a + b, 0) / values.length,
    p50Ms: sorted[Math.ceil(values.length * 0.5) - 1], p95Ms: sorted[Math.ceil(values.length * 0.95) - 1], maxMs: sorted.at(-1) };
}
function advance(world, specification, timed = false) {
  let cpu = 0;
  for (let tick = 0; tick < ticksPerFrame; tick++) {
    checkBudget();
    const start = performance.now();
    world.sim.step(tickSeconds);
    cpu += performance.now() - start;
    if (validation === 'tick') invariant(world, specification);
  }
  if (validation === 'frame') invariant(world, specification);
  if (timed) world.times.push(cpu);
}
function geometryProbe(world, specification) {
  const counts = {}, undo = [];
  for (const method of ['constrain', 'motionCapacity', 'motionContact', 'getMotionContact', '_exactSample', '_isDiscFreeExact', '_sweep']) {
    if (typeof world.sim.environment[method] !== 'function') continue;
    const object = world.sim.environment, original = object[method], own = Object.hasOwn(object, method);
    object[method] = function (...args) { counts[method] = (counts[method] || 0) + 1; return original.apply(this, args); };
    undo.push(() => { if (own) object[method] = original; else delete object[method]; });
  }
  const diagnosticsStart = numeric(world.sim.diagnostics), geometryStart = numeric(world.sim.environment.diagnostics);
  const startTime = world.sim.time;
  try { advance(world, specification); }
  finally { for (const restore of undo.reverse()) restore(); }
  return { kind: 'One extra, untimed five-tick call after the measured interval', calls: counts,
    sceneSecondsAdvanced: world.sim.time - startTime, diagnostics: delta(world.sim.diagnostics, diagnosticsStart),
    geometryDiagnostics: delta(world.sim.environment.diagnostics, geometryStart) };
}

const kinds = suite === 'full' ? ['dispersed', 'flat-shore', 'concave-shore', 'mixed-shore'] :
  ['dispersed', 'flat-shore', 'concave-shore'];
const specifications = counts.flatMap(count => kinds.map(kind => ({ count, kind })));
specifications.push({ count: 20, kind: 'interactions' });
specifications.push({ count: 50, kind: 'sliding-shore' });
specifications.push({ count: 20, kind: 'escape-chain' });
const results = [];
let failure = null;
try {
  for (const specification of specifications) {
    checkBudget();
    const shared = definition(specification);
    const fixtureHash = hash(JSON.stringify(shared));
    const worlds = versions.map(modules => world(modules, specification, shared));
    for (const world of worlds) {
      world.initialInvariants = invariant(world, specification);
      if (!world.initialInvariants.passed) throw Error(`Invalid initial fixture: ${world.modules.label} ${specification.count} ${specification.kind}`);
    }
    for (let frame = 0; frame < warm; frame++) for (const current of frame % 2 ? [...worlds].reverse() : worlds)
      advance(current, specification);
    for (const world of worlds) {
      world.startTime = world.sim.time; world.diagnosticsStart = numeric(world.sim.diagnostics);
      world.geometryStart = numeric(world.sim.environment.diagnostics); world.statsStart = { ...world.sim.stats };
    }
    for (let frame = 0; frame < frames; frame++) for (const current of frame % 2 ? [...worlds].reverse() : worlds)
      advance(current, specification, true);
    const rows = worlds.map(world => {
      const { sim } = world, sceneSecondsAdvanced = sim.time - world.startTime;
      const measured = summary(world.times), requested = frames * ticksPerFrame * tickSeconds;
      const final = invariant(world, specification);
      const row = { version: world.modules.label, fixtureHash: world.fixtureHash, ...measured, cpuSamplesMs: [...world.times],
        sceneSecondsAdvanced, requestedSceneSecondsAdvanced: requested,
        logicalSceneTimeCorrect: Math.abs(sceneSecondsAdvanced - requested) <= 1e-8,
        physicsOnlySceneSecondsPerCpuSecond: sceneSecondsAdvanced / (world.times.reduce((a, b) => a + b, 0) / 1000),
        cpuCallsWithin16_67ms: world.times.filter(value => value <= 1000 / 60).length,
        motion: motionSummary(world, specification),
        diagnostics: delta(sim.diagnostics, world.diagnosticsStart), finalDiagnostics: numeric(sim.diagnostics),
        geometryDiagnostics: delta(sim.environment.diagnostics, world.geometryStart),
        stats: { ...sim.stats }, measuredStats: delta(sim.stats, world.statsStart), initialInvariants: world.initialInvariants,
        invariants: { ...final, allChecksPassed: world.allValid, checks: world.checks,
          maximumPenetrationAcrossChecks: world.maximumPenetration, minimumRadiusRatioAcrossChecks: world.minimumRadiusRatio,
          minimumPopulation: world.minimumPopulation, maximumPopulation: world.maximumPopulation } };
      row.geometryProbe = geometryProbe(world, specification);
      row.postProbeInvariants = { ...invariant(world, specification), allChecksPassed: world.allValid,
        maximumPenetrationAcrossChecks: world.maximumPenetration };
      row.interactionRulesExercised = specification.kind !== 'interactions' || (sim.stats.births > 0 && sim.stats.fights > 0 && sim.stats.deaths > 0);
      return row;
    });
    const baseline = rows.find(row => row.version === 'before'), current = rows.find(row => row.version === 'after');
    const movementKey = specification.kind === 'sliding-shore' ? 'achievedTangentRatio' :
      specification.kind === 'escape-chain' ? 'achievedFrontCellTangentRatio' : null;
    const result = { ...specification, workload: 'Full physics; valid initial layout, no forced recompression', fixtureHash, rows,
      comparableFixtures: rows.every(row => row.fixtureHash === rows[0].fixtureHash),
      meanCpuReductionPercent: baseline ? 100 * (1 - current.meanMs / baseline.meanMs) : null,
      ...(movementKey ? { motionComparison: { metric: movementKey,
        before: baseline?.motion[movementKey] ?? null, after: current.motion[movementKey],
        difference: baseline ? current.motion[movementKey] - baseline.motion[movementKey] : null,
        note: 'Ratios compare actual tangential displacement with each cell\'s preferred unblocked tangential displacement; legacy recovery may move cells farther than that target.' } } : {}) };
    results.push(result);
    console.log(`${specification.count} ${specification.kind}: ${rows.map(row => `${row.version} ${row.meanMs.toFixed(2)}ms p95 ${row.p95Ms.toFixed(2)}ms`).join(' -> ')} / five ticks; geometry ${rows.every(row => row.invariants.allChecksPassed && row.postProbeInvariants.passed) ? 'PASS' : 'FAIL'}`);
    if (movementKey) console.log(`  Tangential retention: ${rows.map(row => `${row.version} ${(row.motion[movementKey] * 100).toFixed(2)}%`).join(' -> ')}`);
  }
} catch (error) {
  failure = error.stack ?? String(error);
  console.error(failure);
}
for (const modules of versions)
  modules.sourceUnchanged = JSON.stringify(modules.source) === JSON.stringify(await sourceHashes(modules.folder));
const report = {
  schemaVersion: 1, recordedAtUtc: new Date().toISOString(), kind: 'CPU-only persistent-contact comparison; no native FPS acceptance',
  methodology: { suite, counts, frames, warm, validation, ticksPerFrame, tickSeconds, sceneSecondsPerWallSecondRequested: 5,
    displayHzTarget: 60, budgetSeconds, elapsedWallMs: performance.now() - runStart, initialPositiveGapPx: gap,
    invariantTolerance: tolerance, pairing: 'Adjacent before/after five-tick calls alternate which version runs first.',
    allocationCoverage: 'Reuse/allocation counters in simulation/terrain diagnostics only; not a complete JavaScript allocation profile.',
    geometryReference: before ? 'Frozen before-version exact geometry, independent of the new contact cache.' : 'Current geometry; --current-only is not an independent before/after check.',
    caveats: ['No renderer, GPU, requestAnimationFrame intervals, native WebView or physical Android device is measured.',
      'CPU timing sums five individual physics ticks; independent geometry checks run outside the timed intervals.',
      'Logical scene-time correctness and physics-only throughput do not establish actual application clock pace or FPS.',
      'The short p95 uses few samples and can equal the maximum. This is a fast comparison, not a steady-state soak.',
      'Same fixtures are required, but crowded trajectories/contact timing may intentionally differ after integration.',
      'Only the explicit interactions case permits population changes, checked against births minus deaths.',
      'An extra untimed five-tick probe records geometry call counts after each measured interval.'] },
  runtime: { node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model,
    logicalProcessors: os.cpus().length, hardwareAcceleration: 'Not applicable: CPU-only Node test.' },
  viewport: { width, height },
  harness: { path: 'scripts/benchmark-contacts.mjs', sha256: hash(await readFile(fileURLToPath(import.meta.url))) },
  versions: versions.map(({ label, folder, source, sourceUnchanged }) => ({ label, folder, source, sourceUnchanged })),
  expectedCases: specifications.length, completedCases: results.length, failure, results,
};
report.ok = !failure && results.length === specifications.length && versions.every(version => version.sourceUnchanged) &&
  results.every(result => result.comparableFixtures && result.rows.every(row => row.invariants.allChecksPassed &&
      row.postProbeInvariants.allChecksPassed && row.logicalSceneTimeCorrect && row.interactionRulesExercised &&
      row.motion.dispersedUnblockedMotionPassed && (row.version === 'before' ||
        (row.motion.slidingMotionPassed && row.motion.escapeMotionPassed))));
await mkdir(dirname(reportPath), { recursive: true });
await writeFile(reportPath, JSON.stringify(report, null, 2));
console.log(`Contact CPU report: ${reportPath} (${report.completedCases}/${report.expectedCases} cases; ${report.ok ? 'PASS' : 'FAIL'})`);
if (!report.ok) process.exitCode = 1;
