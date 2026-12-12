#!/usr/bin/env node
/** Postprocess one read-only ADB profile without contacting the device. */
import { readFile, writeFile } from 'node:fs/promises';
if (process.argv.includes('--help')) {
  console.log('Usage: node scripts/analyze-wallpaper-profile.mjs .tmp/wallpaper-visible.json\nWrites a sibling -analysis.json file. App-bound WebView attribution requires package, sandbox service and BoundClientUids proof. No ADB commands are executed.');
  process.exit(0);
}
const file = process.argv[2] || '.tmp/wallpaper-baseline-home.json';
const report = JSON.parse(await readFile(file, 'utf8'));
const activity = report.before.activityProcesses || '';
const blocks = activity.split(/(?=^\s*\*\w+\* UID )/m);
const selected = blocks.filter(block => /^\s*\*APP\* UID .*ProcessRecord\{[^\n]*:(?:com\.hayya\.app|com\.google\.android\.webview)/m.test(block));
const attributedRenderers = selected.filter(block => block.includes('packageList={com.hayya.app}') &&
  block.includes(`BoundClientUids:[${report.device.appUid}]`) && block.includes('com.hayya.app/org.chromium.content.app.SandboxedProcessService'));
const attributedPids = attributedRenderers.map(block => Number(block.match(/ProcessRecord\{[^\n]*?\s(\d+):/)?.[1])).filter(Number.isFinite);
const bindings = selected.map(block => ({ header: block.split(/\r?\n/).find(line => line.includes('*APP*')),
  relevant: block.split(/\r?\n/).filter(line => /packageList=|HostingRecord|hostingRecord|BoundClientUids|ConnectionRecord|com\.hayya|client|Client|isolation|SandboxedProcessService/i.test(line)).slice(0, 22) }));
const cpu = {};
for (const sample of report.samples) for (const value of sample.cpu?.candidates || []) {
  const entry = cpu[value.pid] ||= { pid: value.pid, name: value.name, values: [] }; entry.values.push(value.percentOneCore);
}
const memory = text => ({ pssKb: Number(text.match(/TOTAL PSS:\s+(\d+)/)?.[1]) || null,
  rssKb: Number(text.match(/TOTAL RSS:\s+(\d+)/)?.[1]) || null,
  swapPssKb: Number(text.match(/TOTAL SWAP PSS:\s+(\d+)/)?.[1]) || null });
const sysfs = text => Object.fromEntries(text.split(/\r?\n/).flatMap(line => {
  const match = line.match(/^\/sys\/class\/power_supply\/battery\/([^=]+)=(-?\d+)$/);
  return match ? [[match[1], Number(match[2])]] : [];
}));
const keys = ['current_now', 'current_avg', 'charge_counter', 'voltage_now', 'temp'];
const observations = report.samples.map(sample => sysfs(sample.sysfs));
const result = { file, summary: report.summary, device: {
  manufacturer: report.device.manufacturer, model: report.device.model, androidVersion: report.device.androidVersion,
  api: report.device.api, onlineCpus: report.device.onlineCpus, uid: report.device.appUid,
}, bindings, attributedRendererPids: attributedPids,
  attributedRendererProof: 'Before-run activity ProcessRecord has exact packageList={com.hayya.app}, app SandboxProcessService and BoundClientUids matching app UID. WebView zygote and other app renderers excluded.',
  candidateCpu: Object.values(cpu).map(entry => ({ pid: entry.pid, name: entry.name,
  meanPercentOneCore: entry.values.reduce((sum, value) => sum + value, 0) / entry.values.length })),
  memory: { before: memory(report.before.meminfo || ''), after: memory(report.after?.meminfo || '') },
  sysfs: Object.fromEntries(keys.map(key => { const values = observations.flatMap(value => value[key] == null ? [] : [value[key]]);
    return [key, values.length ? { first: values[0], last: values.at(-1), min: Math.min(...values), max: Math.max(...values), mean: values.reduce((a,b)=>a+b,0)/values.length } : null]; })),
  cpuinfoHayya: report.samples.slice(-1).flatMap(sample => sample.cpuinfoProcesses || []),
};
const attributedValues = report.samples.flatMap(sample => {
  if (!sample.cpu || sample.cpu.appPercentOneCore == null) return [];
  const rendererValues = sample.cpu.candidates.filter(value => attributedPids.includes(value.pid));
  if (rendererValues.length !== attributedPids.length) return [];
  return [{ app: sample.cpu.appPercentOneCore, renderer: rendererValues.reduce((sum, value) => sum + value.percentOneCore, 0) }];
});
result.attributedCpu = { samples: attributedValues.length,
  appMeanPercentOneCore: attributedValues.length ? attributedValues.reduce((sum, value) => sum + value.app, 0) / attributedValues.length : null,
  rendererMeanPercentOneCore: attributedValues.length ? attributedValues.reduce((sum, value) => sum + value.renderer, 0) / attributedValues.length : null,
  combinedMeanPercentOneCore: attributedValues.length ? attributedValues.reduce((sum, value) => sum + value.app + value.renderer, 0) / attributedValues.length : null,
  caveat: 'CPU attribution excludes unassociated WebView processes; no CPU sample is treated as zero when proc counters are missing.' };
result.rendererMemory = attributedRenderers.map(block => ({ pid: Number(block.match(/ProcessRecord\{[^\n]*?\s(\d+):/)?.[1]),
  cachedActivityManagerEstimate: block.split(/\r?\n/).filter(line => /lastPssTime=|lastPss=/.test(line)),
  sampledRssKb: report.samples.map(sample => ({ at: sample.elapsedSeconds, value: sample.procStats[Number(block.match(/ProcessRecord\{[^\n]*?\s(\d+):/)?.[1])]?.rssKb ?? null })) }));
result.sceneSamples = report.samples.map(sample => ({ elapsedSeconds: sample.elapsedSeconds,
  appCpu: sample.cpu?.appPercentOneCore, sceneStatusRaw: sample.service.split(/\r?\n/).filter(line => line.includes('sceneStatus')),
  engines: sample.wallpaperDiagnostics.engines.map(value => ({
    engine: value.engine, renderer: value.renderer, javascript: value.javascript,
  })) }));
await writeFile(file.replace(/\.json$/, '-analysis.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
