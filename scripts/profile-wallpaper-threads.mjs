#!/usr/bin/env node
/** Read-only task-jiffy sampler for explicitly attributed Android PIDs. */
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import os from 'node:os';
const args = process.argv.slice(2), option = (key, fallback) => args.find(arg => arg.startsWith(`--${key}=`))?.slice(key.length + 3) ?? fallback;
if (args.includes('--help')) {
  console.log('Usage: node scripts/profile-wallpaper-threads.mjs --adb=PATH --serial=SERIAL --pids=123,456 --duration=30 --interval=5 --out=.tmp/wallpaper-threads.json\nNo UI, installation, battery/reset, CPU-governor or ADB-server mutations are performed. PID attribution must be established separately.');
  process.exit(0);
}
const serial = option('serial', ''), pidText = option('pids', '');
if (!/^[A-Za-z0-9._:-]+$/.test(serial)) throw Error('Use one exact --serial value.');
if (!/^\d+(?:,\d+){0,7}$/.test(pidText)) throw Error('Use --pids= with one to eight numeric attributed PIDs.');
const pids = [...new Set(pidText.split(',').map(Number))];
if (pids.some(pid => pid < 1 || !Number.isSafeInteger(pid))) throw Error('Invalid PID.');
const duration = Number(option('duration', '30')), interval = Number(option('interval', '5'));
if (!(duration >= 1 && duration <= 600 && interval >= 1 && interval <= 30)) throw Error('Use duration1..600 and interval1..30 seconds.');
const adbPath = option('adb', join(os.homedir(), 'AppData/Local/Android/Sdk/platform-tools/adb.exe'));
const output = resolve(option('out', '.tmp/wallpaper-threads.json'));
const loadedSourceHash = createHash('sha256').update(await readFile(new URL(import.meta.url))).digest('hex');
const report = { schemaVersion: 1, generatedAtUtc: new Date().toISOString(), serial, pids, durationSeconds: duration,
  intervalSeconds: interval, kind: 'Read-only Android process/task CPU sampling; no automatic renderer attribution',
  cpuUnits: 'Percent of one CPU core, from /proc utime+stime jiffy deltas. A thread must survive an interval with the same starttime to be compared.',
  scriptSha256: loadedSourceHash, samples: [], ok: false, warnings: [] };
function shell(script) {
  return new Promise(done => {
    const child = spawn(adbPath, ['-s', serial, 'shell', 'sh'], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', completed = false;
    const timeout = setTimeout(() => child.kill(), 15000);
    const finish = (exitCode, error) => { if (completed) return; completed = true; clearTimeout(timeout); done({ exitCode, stdout, stderr, error: error ? String(error) : undefined }); };
    child.stdout.on('data', bytes => { if (stdout.length < 2_000_000) stdout += bytes; });
    child.stderr.on('data', bytes => { if (stderr.length < 100_000) stderr += bytes; });
    child.on('error', error => finish(null, error)); child.on('close', code => finish(code));
    child.stdin.on('error', () => {}); child.stdin.end(script + '\n');
  });
}
function parseStat(line) {
  const open = line.indexOf('('), close = line.lastIndexOf(')');
  if (open < 1 || close < open) return null;
  const tid = Number(line.slice(0, open).trim()), fields = line.slice(close + 2).trim().split(/\s+/);
  const ticks = Number(fields[11]) + Number(fields[12]);
  return Number.isFinite(tid + ticks) ? { tid, name: line.slice(open + 1, close), ticks, starttime: fields[19] } : null;
}
function parse(text) {
  const values = {};
  for (const section of text.split(/^@@HAYYA:/m).slice(1)) {
    const newline = section.indexOf('\n'), key = section.slice(0, newline).trim();
    values[key] = section.slice(newline + 1).split(/\r?\n/).map(parseStat).filter(Boolean);
  }
  return values;
}
try {
  const tickResponse = await shell('getconf CLK_TCK');
  report.clockTicksPerSecond = Number(tickResponse.stdout.trim());
  if (tickResponse.exitCode !== 0 || !(report.clockTicksPerSecond > 0)) throw Error('Cannot read device clock tick rate.');
  const script = pids.map(pid => `echo '@@HAYYA:total-${pid}'\ncat /proc/${pid}/stat 2>&1\necho '@@HAYYA:tasks-${pid}'\ncat /proc/${pid}/task/*/stat 2>&1`).join('\n');
  const began = performance.now();
  for (let index = 0; ; index++) {
    if (index) await new Promise(done => setTimeout(done, Math.max(0, began + Math.min(index * interval, duration) * 1000 - performance.now())));
    const started = performance.now(), response = await shell(script), at = performance.now();
    const sample = { index, capturedAtUtc: new Date().toISOString(), elapsedSeconds: (at - began) / 1000,
      collectionDurationMs: at - started, raw: response.stdout, stderr: response.stderr, exitCode: response.exitCode,
      processes: parse(response.stdout), cpu: [] };
    const previous = report.samples.at(-1), dt = previous ? sample.elapsedSeconds - previous.elapsedSeconds : 0;
    if (previous && dt > 0) for (const pid of pids) {
      const currentTotal = sample.processes[`total-${pid}`]?.[0], beforeTotal = previous.processes[`total-${pid}`]?.[0];
      const totalPercentOneCore = currentTotal && beforeTotal && currentTotal.starttime === beforeTotal.starttime
        ? Math.max(0, currentTotal.ticks - beforeTotal.ticks) / report.clockTicksPerSecond / dt * 100 : null;
      const beforeTasks = new Map((previous.processes[`tasks-${pid}`] || []).map(task => [task.tid, task]));
      const tasks = (sample.processes[`tasks-${pid}`] || []).flatMap(task => {
        const before = beforeTasks.get(task.tid); if (!before || before.starttime !== task.starttime) return [];
        return [{ tid: task.tid, name: task.name, starttime: task.starttime, ticks: Math.max(0, task.ticks - before.ticks),
          percentOneCore: Math.max(0, task.ticks - before.ticks) / report.clockTicksPerSecond / dt * 100 }];
      });
      sample.cpu.push({ pid, intervalSeconds: dt, totalPercentOneCore, tasks });
    }
    report.samples.push(sample);
    console.log(JSON.stringify({ sample: index, elapsedSeconds: sample.elapsedSeconds,
      processes: sample.cpu.map(value => ({ pid: value.pid, cpuOneCore: value.totalPercentOneCore,
        topThreads: [...value.tasks].sort((a,b)=>b.percentOneCore-a.percentOneCore).slice(0,5) })) }));
    if (at - began >= duration * 1000) break;
  }
  report.summary = pids.map(pid => {
    const values = report.samples.flatMap(sample => sample.cpu.filter(value => value.pid === pid));
    const valid = values.filter(value => value.totalPercentOneCore != null), seconds = valid.reduce((sum,value)=>sum+value.intervalSeconds,0);
    const threads = new Map();
    for (const value of values) for (const task of value.tasks) {
      const key = `${task.tid}:${task.starttime}`;
      const entry = threads.get(key) || { tid: task.tid, name: task.name, starttime: task.starttime, ticks: 0, observedSeconds: 0 };
      entry.ticks += task.ticks; entry.observedSeconds += value.intervalSeconds; threads.set(key, entry);
    }
    return { pid, validIntervals: valid.length, observedSeconds: seconds,
      meanPercentOneCore: seconds ? valid.reduce((sum,value)=>sum+value.totalPercentOneCore*value.intervalSeconds,0)/seconds : null,
      topThreads: [...threads.values()].map(value => ({ ...value,
        meanPercentOneCore: value.observedSeconds ? value.ticks / report.clockTicksPerSecond / value.observedSeconds * 100 : null }))
        .sort((a,b)=>(b.meanPercentOneCore||0)-(a.meanPercentOneCore||0)).slice(0,20) };
  });
  if (report.summary.some(value => !value.validIntervals)) report.warnings.push('Some process counters were unavailable; their CPU is null, not zero.');
  report.ok = report.summary.every(value => value.validIntervals > 0);
  if (!report.ok) process.exitCode = 1;
} catch (error) { report.error = error.stack || String(error); process.exitCode = 1; }
finally {
  report.finishedAtUtc = new Date().toISOString(); await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n'); console.log(`Thread profile report: ${output}`);
}
