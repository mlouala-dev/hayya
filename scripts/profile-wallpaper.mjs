#!/usr/bin/env node
/** Read-only, real-device wallpaper sampling. Scenario/UI changes are external. */
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import os from 'node:os';

const args = process.argv.slice(2);
const option = (key, fallback) => args.find(arg => arg.startsWith(`--${key}=`))?.slice(key.length + 3) ?? fallback;
if (args.includes('--help')) {
  console.log('Usage: node scripts/profile-wallpaper.mjs --serial=SERIAL --label=hayya-visible --duration=120 --interval=5 --out=.tmp/wallpaper-visible.json\nOptional: --adb=PATH --package=com.hayya.app --service=com.hayya.app/.HayyaWallpaperService --audit-only\nThis command performs no UI actions, battery resets, fake unplugging, charging changes, or settings mutations.');
  process.exit(0);
}
const serial = option('serial', '');
const packageId = option('package', 'com.hayya.app');
const serviceComponent = option('service', `${packageId}/.HayyaWallpaperService`);
const label = option('label', 'unspecified');
const duration = Number(option('duration', '120'));
const interval = Number(option('interval', '5'));
const auditOnly = args.includes('--audit-only');
if (!serial || !/^[A-Za-z0-9._:-]+$/.test(serial)) throw Error('Supply --serial= with one exact authorized ADB serial.');
if (!/^[a-zA-Z][\w]*(?:\.[a-zA-Z][\w]*)+$/.test(packageId)) throw Error('Invalid Android package identifier.');
if (!/^[\w.]+\/[\w.]+$/.test(serviceComponent)) throw Error('Invalid service component.');
if (!(duration >= 1 && duration <= 3600 && interval >= 1 && interval <= 60)) throw Error('Use duration1..3600 seconds and interval1..60 seconds.');
const adbPath = option('adb', join(os.homedir(), 'AppData/Local/Android/Sdk/platform-tools/adb.exe'));
const outPath = resolve(option('out', `.tmp/wallpaper-${label.replace(/[^\w.-]+/g, '-')}.json`));
const began = performance.now();
const report = {
  schemaVersion: 1, kind: 'Read-only physical Android wallpaper scenario profile',
  label, generatedAtUtc: new Date().toISOString(), serial, packageId, serviceComponent,
  requestedDurationSeconds: duration, intervalSeconds: interval, auditOnly,
  methods: {
    cpu: 'Per-process /proc/stat jiffy deltas when permitted, percent of one CPU core. dumpsys cpuinfo is retained as an independently timed fallback; it is not assumed to cover exactly this sampling interval.',
    attribution: 'App UID/processes are attributed; WebView sandbox processes are candidates unless an explicit service dump associates them. Candidate renderer CPU is never silently added to app CPU.',
    battery: 'Raw real battery/current/charge-counter observations only. Charging/USB power can invalidate drain estimates. No reset or synthetic unplug/charging command is issued.',
    scenario: 'The script never opens apps, installs packages, changes wallpaper, presses keys, locks the screen, or changes system settings. The operator controls each scenario.',
  },
  ok: false, commands: [], samples: [], warnings: [],
};

function adb(commandArgs, input = undefined, timeoutMs = 20000) {
  return new Promise(resolveResult => {
    const start = performance.now(), child = spawn(adbPath, ['-s', serial, ...commandArgs], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], shell: false,
    });
    let stdout = '', stderr = '', timedOut = false, finished = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    child.stdout.on('data', chunk => { if (stdout.length < 3_000_000) stdout += chunk.toString(); });
    child.stderr.on('data', chunk => { if (stderr.length < 200_000) stderr += chunk.toString(); });
    const finish = (code, error = undefined) => {
      if (finished) return; finished = true; clearTimeout(timer);
      const result = { command: commandArgs.join(' '), exitCode: code, durationMs: performance.now() - start,
        timedOut, stdout, stderr, ...(error ? { error: String(error) } : {}) };
      report.commands.push({ command: result.command, exitCode: code, durationMs: result.durationMs, timedOut });
      resolveResult(result);
    };
    child.on('error', error => finish(null, error)); child.on('close', code => finish(code));
    child.stdin.on('error', () => {}); child.stdin.end(input);
  });
}
const shell = script => adb(['shell', 'sh'], script + '\n');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const number = text => { const value = Number(String(text).trim()); return Number.isFinite(value) ? value : null; };
function sections(text) {
  const result = {};
  for (const section of text.split(/^@@HAYYA:/m).slice(1)) {
    const at = section.indexOf('\n'); result[section.slice(0, at).trim()] = section.slice(at + 1).trim();
  }
  return result;
}
function battery(text) {
  const fields = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([^:]+):\s*(.*?)\s*$/); if (match) fields[match[1].trim()] = match[2];
  }
  return { raw: text, fields, powered: ['AC powered', 'USB powered', 'Wireless powered', 'Dock powered'].some(key => fields[key] === 'true'),
    powerStateKnown: ['AC powered', 'USB powered', 'Wireless powered'].some(key => fields[key] === 'true' || fields[key] === 'false'),
    charging: fields.status === '2' || fields.status === '5', levelPercent: number(fields.level),
    temperatureDeciC: number(fields.temperature), chargeCounterMicroAh: number(fields['Charge counter']),
    voltageMilliV: number(fields.voltage) };
}
function parseProcesses(text, uid) {
  return text.split(/\r?\n/).slice(1).map(line => {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s*(.*)$/); if (!match) return null;
    const [, pid, ppid, processUid, name, command] = match;
    const attributed = name === packageId || name.startsWith(packageId + ':') || command.includes(packageId) || (uid && processUid === String(uid));
    const webviewCandidate = /webview|sandboxed_process|SandboxedProcessService|chrome.*renderer|chromium.*renderer/i.test(name + ' ' + command);
    return attributed || webviewCandidate ? { pid: Number(pid), ppid: Number(ppid), uid: processUid, name, command,
      attribution: attributed ? 'app' : 'WebView candidate - not conclusively attributed' } : null;
  }).filter(Boolean);
}
function parseProcStat(text) {
  const result = {};
  for (const [key, value] of Object.entries(sections(text))) {
    if (!key.startsWith('pid-')) continue;
    const stat = value.split(/\r?\n/).find(line => /^\d+ \(/.test(line));
    if (!stat) continue;
    const end = stat.lastIndexOf(')'), pid = Number(stat.slice(0, stat.indexOf(' ')));
    const fields = stat.slice(end + 2).split(/\s+/);
    const utime = Number(fields[11]), stime = Number(fields[12]), starttime = fields[19];
    if (Number.isFinite(utime + stime)) result[pid] = { ticks: utime + stime, starttime,
      rssKb: number(value.match(/^VmRSS:\s+(\d+)/m)?.[1]), raw: value };
  }
  return result;
}
function keyValues(text) {
  return Object.fromEntries([...text.matchAll(/(?:^|\s)(\w+)=([^\s]+)/g)].map(([, key, value]) =>
    [key, value === 'true' ? true : value === 'false' ? false : /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : value]));
}
function wallpaperDiagnostics(text) {
  const engines = []; let current = null;
  for (const line of text.split(/\r?\n/)) {
    if (/\bengine=\d+/.test(line)) { current = { engine: keyValues(line) }; engines.push(current); }
    else if (current && /\bready=(?:true|false)/.test(line)) current.renderer = keyValues(line);
    else if (current && /\bsceneStatus=/.test(line)) {
      const match = line.match(/sceneStatusUptime=(\d+)\s+sceneStatus=(.*)$/);
      if (match) {
        current.sceneStatusUptime = Number(match[1]);
        try { current.javascript = JSON.parse(match[2]); } catch { current.sceneStatusParseError = true; }
      }
    }
  }
  return { engines };
}
function cpuinfoProcesses(text) {
  return text.split(/\r?\n/).flatMap(line => {
    const match = line.match(/^\s*([\d.]+)%\s+(\d+)\/([^:]+):/); if (!match) return [];
    const [, percentage, pid, name] = match;
    if (!name.includes(packageId) && !/webview|sandboxed_process|SandboxedProcessService|chromium/i.test(name)) return [];
    return [{ pid: Number(pid), name, percentOneCore: Number(percentage),
      attribution: name === packageId || name.startsWith(packageId + ':') ? 'app' : 'WebView candidate - not conclusively attributed' }];
  });
}
const sampleScript = `echo '@@HAYYA:battery'
dumpsys battery
echo '@@HAYYA:power'
dumpsys power | grep -E 'mWakefulness=|mIsPowered=|mPlugType=|Display Power|mScreenBrightness|mUserActivitySummary|mLastWakeTime|mLastSleepTime'
echo '@@HAYYA:sysfs'
for f in /sys/class/power_supply/battery/current_now /sys/class/power_supply/battery/current_avg /sys/class/power_supply/battery/charge_counter /sys/class/power_supply/battery/voltage_now /sys/class/power_supply/battery/capacity /sys/class/power_supply/battery/status /sys/class/power_supply/battery/temp; do printf '%s=' "$f"; cat "$f" 2>&1; done
echo '@@HAYYA:cpuinfo'
dumpsys cpuinfo
echo '@@HAYYA:processes'
ps -A -o PID,PPID,UID,NAME,ARGS
echo '@@HAYYA:wallpaper'
dumpsys wallpaper
echo '@@HAYYA:service'
dumpsys activity service ${serviceComponent}
echo '@@HAYYA:thermal'
dumpsys thermalservice
echo '@@HAYYA:uptime'
cat /proc/uptime
`;

async function collectSample(index) {
  const start = performance.now(), capturedAtUtc = new Date().toISOString();
  const response = await shell(sampleScript), parsed = sections(response.stdout);
  if (response.exitCode !== 0) throw Error(`ADB sampling failed: ${response.stderr.trim() || response.stdout.trim()}`);
  const processes = parseProcesses(parsed.processes || '', report.device?.appUid);
  const pids = processes.map(process => process.pid);
  const processResponse = pids.length ? await shell(pids.map(pid => `echo '@@HAYYA:pid-${pid}'; cat /proc/${pid}/stat 2>&1; grep -E '^(Name|Uid|VmRSS|VmSize|Threads):' /proc/${pid}/status 2>&1`).join('\n')) : null;
  const processCapturedAtUtc = new Date().toISOString();
  const sample = { index, capturedAtUtc, elapsedSeconds: (start - began) / 1000,
    collectionDurationMs: performance.now() - start, processCapturedAtUtc, battery: battery(parsed.battery || ''),
    power: parsed.power || '', sysfs: parsed.sysfs || '', cpuinfo: parsed.cpuinfo || '',
    processes, procStats: parseProcStat(processResponse?.stdout || ''),
    procStatsRaw: processResponse?.stdout || '', wallpaper: parsed.wallpaper || '',
    service: parsed.service || '', wallpaperDiagnostics: wallpaperDiagnostics(parsed.service || ''),
    cpuinfoProcesses: cpuinfoProcesses(parsed.cpuinfo || ''), thermal: parsed.thermal || '', uptime: parsed.uptime || '',
    adbErrors: [response, processResponse].filter(value => value && (value.exitCode || value.stderr)).map(value => ({ exitCode: value.exitCode, stderr: value.stderr })),
  };
  const previous = report.samples.at(-1), hz = report.device?.clockTicksPerSecond;
  if (previous && hz > 0) {
    const dt = (Date.parse(sample.processCapturedAtUtc) - Date.parse(previous.processCapturedAtUtc)) / 1000;
    sample.cpu = { intervalSeconds: dt, appPercentOneCore: 0, candidates: [], completeAppCounters: true };
    let appCounters = 0;
    for (const process of processes) {
      const current = sample.procStats[process.pid], before = previous.procStats[process.pid];
      if (!current || !before || current.starttime !== before.starttime || dt <= 0) {
        if (process.attribution === 'app') sample.cpu.completeAppCounters = false;
        continue;
      }
      const percentOneCore = Math.max(0, current.ticks - before.ticks) / hz / dt * 100;
      if (process.attribution === 'app') { sample.cpu.appPercentOneCore += percentOneCore; appCounters++; }
      else sample.cpu.candidates.push({ pid: process.pid, name: process.name, percentOneCore, attribution: process.attribution });
    }
    sample.cpu.appCounters = appCounters;
    if (!appCounters) sample.cpu.appPercentOneCore = null;
  }
  report.samples.push(sample);
  console.log(JSON.stringify({ sample: index, elapsedSeconds: sample.elapsedSeconds.toFixed(1),
    appCpuOneCore: sample.cpu?.appPercentOneCore ?? 'unavailable', webviewCandidateCount: processes.filter(value => value.attribution !== 'app').length,
    engines: sample.wallpaperDiagnostics.engines.map(value => ({ id: value.engine.engine,
      visible: value.engine.visible, frames: value.renderer?.frames, receivedFrames: value.renderer?.receivedFrames })),
    batteryLevel: sample.battery.levelPercent, charging: sample.battery.charging, powered: sample.battery.powered }));
  return sample;
}

try {
  const state = await adb(['get-state']);
  if (state.exitCode !== 0 || state.stdout.trim() !== 'device') throw Error(`ADB device is not ready: ${state.stdout.trim()} ${state.stderr.trim()}`);
  const audit = await shell(`echo '@@HAYYA:properties'
getprop ro.product.manufacturer; getprop ro.product.model; getprop ro.build.version.release; getprop ro.build.version.sdk; getprop ro.build.fingerprint
echo '@@HAYYA:features'
pm list features
echo '@@HAYYA:app'
dumpsys package ${packageId}
echo '@@HAYYA:webview'
dumpsys webviewupdate
echo '@@HAYYA:tickrate'
getconf CLK_TCK
echo '@@HAYYA:cpus'
getconf _NPROCESSORS_ONLN
echo '@@HAYYA:hardware'
getprop ro.hardware; getprop ro.board.platform; getprop ro.product.board
cat /proc/cpuinfo
echo '@@HAYYA:batterystats'
dumpsys batterystats ${packageId}
echo '@@HAYYA:meminfo'
dumpsys meminfo ${packageId}
echo '@@HAYYA:activityprocesses'
dumpsys activity processes
`);
  const values = sections(audit.stdout), properties = (values.properties || '').split(/\r?\n/);
  report.device = { manufacturer: properties[0], model: properties[1], androidVersion: properties[2], api: number(properties[3]),
    fingerprint: properties[4], features: values.features || '', packageDump: values.app || '',
    appUid: number(values.app?.match(/\buserId=(\d+)/)?.[1]), webview: values.webview || '',
    clockTicksPerSecond: number(values.tickrate), onlineCpus: number(values.cpus), hardware: values.hardware || '' };
  report.before = { batterystats: values.batterystats || '', meminfo: values.meminfo || '', activityProcesses: values.activityprocesses || '' };
  const first = await collectSample(0);
  if (!auditOnly) {
    const sampleStart = performance.now();
    for (let index = 1; ; index++) {
      const due = sampleStart + Math.min(index * interval, duration) * 1000;
      await new Promise(done => setTimeout(done, Math.max(0, due - performance.now())));
      await collectSample(index);
      if (performance.now() - sampleStart >= duration * 1000) break;
    }
    const end = await shell(`echo '@@HAYYA:batterystats'\ndumpsys batterystats ${packageId}\necho '@@HAYYA:meminfo'\ndumpsys meminfo ${packageId}\necho '@@HAYYA:activityprocesses'\ndumpsys activity processes\n`);
    report.after = sections(end.stdout);
  }
  const last = report.samples.at(-1), dt = (Date.parse(last.capturedAtUtc) - Date.parse(first.capturedAtUtc)) / 1000;
  const chargingObserved = report.samples.some(sample => sample.battery.powered || sample.battery.charging);
  const powerKnown = report.samples.every(sample => sample.battery.powerStateKnown);
  const cpuSamples = report.samples.flatMap(sample => sample.cpu?.appPercentOneCore == null ? [] : [sample.cpu.appPercentOneCore]);
  report.summary = { elapsedSeconds: dt, sampleCount: report.samples.length, chargingOrPoweredObserved: chargingObserved,
    appCpuMeanPercentOneCore: cpuSamples.length ? cpuSamples.reduce((sum, value) => sum + value, 0) / cpuSamples.length : null,
    cpuSampleCount: cpuSamples.length,
    batteryLevelDeltaPoints: first.battery.levelPercent != null && last.battery.levelPercent != null
      ? last.battery.levelPercent - first.battery.levelPercent : null,
    chargeCounterDeltaMicroAh: last.battery.chargeCounterMicroAh != null && first.battery.chargeCounterMicroAh != null
      ? last.battery.chargeCounterMicroAh - first.battery.chargeCounterMicroAh : null,
    validUnpluggedBatteryDrainEstimate: powerKnown && !chargingObserved && dt >= 600,
    engineFrameDeltas: first.wallpaperDiagnostics.engines.map(value => {
      const finish = last.wallpaperDiagnostics.engines.find(item => item.engine.engine === value.engine.engine);
      return { engine: value.engine.engine, firstVisible: value.engine.visible, lastVisible: finish?.engine.visible,
        framesDelta: value.renderer?.frames != null && finish?.renderer?.frames != null ? finish.renderer.frames - value.renderer.frames : null,
        receivedFramesDelta: value.renderer?.receivedFrames != null && finish?.renderer?.receivedFrames != null
          ? finish.renderer.receivedFrames - value.renderer.receivedFrames : null };
    }),
    rendererAttribution: 'Candidate isolated WebView processes remain separate; inspect activity-service association in raw dumps before attributing them.' };
  if (chargingObserved) report.warnings.push('Device was charging or externally powered. Battery percentage/charge-counter change is not an app battery-drain measurement.');
  if (!powerKnown) report.warnings.push('Battery power state was unavailable in at least one sample; no unplugged drain estimate can be established.');
  if (dt < 600 && !auditOnly) report.warnings.push('Short sampling duration is insufficient for robust battery-life extrapolation; no hours-of-runtime estimate is produced.');
  if (!cpuSamples.length && !auditOnly) report.warnings.push('Per-process /proc CPU counters unavailable. Inspect retained dumpsys cpuinfo windows; app CPU mean is null rather than zero.');
  report.ok = true;
} catch (error) {
  report.error = error.stack || String(error); process.exitCode = 1;
  console.error(String(error));
} finally {
  report.finishedAtUtc = new Date().toISOString();
  report.scriptSha256 = hash(await readFile(new URL(import.meta.url)));
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(report, null, 2) + '\n');
  console.log(`Profile report: ${outPath}`);
}
