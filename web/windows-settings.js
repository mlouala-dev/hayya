import { applyModDefaults, prepareModArchive, restoreModSession } from './mods.js';

// Use the host message channel, including bounded binary transfers. The
// simulation's offline virtual host never needs an HTTP settings endpoint.
function rpc(action, body) {
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    function finish() { clearTimeout(timer); chrome.webview.removeEventListener('message', receive); }
    function receive({ data }) {
      if (data?.id !== id) return;
      finish();
      if (data.error) reject(new Error(data.error)); else resolve(data.result);
    }
    const timer = setTimeout(() => { finish(); reject(new Error('The settings host did not respond.')); }, 20000);
    chrome.webview.addEventListener('message', receive);
    chrome.webview.postMessage({ type: 'native-settings', id, action, body });
  });
}
async function request(path, body) {
  if (path === 'state') return rpc(body ? 'update' : 'read', body);
  const chunkSize = 48 * 1024;
  if (path === 'archive') {
    await rpc('begin', null);
    for (let offset = 0; offset < body.length; offset += chunkSize) {
      const chunk = body.subarray(offset, offset + chunkSize);
      await rpc('append', btoa(String.fromCharCode(...chunk)));
    }
    return rpc('finish', null);
  }
  const archive = path.slice('archive/'.length);
  const size = await rpc('size', archive);
  const bytes = new Uint8Array(size);
  for (let offset = 0; offset < size; offset += chunkSize) {
    const chunk = atob(await rpc('chunk', { archive, offset }));
    if (chunk.length !== Math.min(size - offset, chunkSize)) throw new Error('Incomplete Hayya design.');
    for (let i = 0; i < chunk.length; i++) bytes[offset + i] = chunk.charCodeAt(i);
  }
  return bytes;
}

export function connectWindowsSettings({ getValues, apply, mods, report }) {
  let state, displayedArchive, baseline, running = false, requested = false;
  const legacyValues = structuredClone(getValues());
  async function migrate() {
    const saved = localStorage.getItem('hayya.mod.disabled') === '1' ? null : await restoreModSession();
    const archive = saved ? await request('archive', saved.bytes) : null;
    return request('state', { op: 'migrate', values: legacyValues, archive,
      name: saved?.fileName || null, previous: saved?.previousSettings || null });
  }
  async function validate(next) {
    let prepared, values = null, error = null, name = null;
    try {
      prepared = await prepareModArchive(await request('archive/' + next.pending));
      values = applyModDefaults(next.values, prepared);
      name = prepared.manifest.name;
    } catch (reason) { error = String(reason.message || reason); }
    finally { prepared?.dispose(); }
    return request('state', { op: 'candidate', revision: next.revision, values, error, name });
  }
  async function refresh() {
    requested = true;
    if (running) return;
    running = true;
    try {
      do {
        requested = false;
        let next = await request('state');
        if (!next.migrated) next = await migrate();
        if (next.pending) next = await validate(next);
        if (next.pending) { requested = true; continue; }
        if (displayedArchive !== next.archive) {
          const mod = next.archive ? await prepareModArchive(await request('archive/' + next.archive)) : null;
          mods.replaceWindowsMod(mod, next.previous);
          displayedArchive = next.archive;
        }
        apply(next.values);
        baseline = structuredClone(getValues());
        state = next;
      } while (requested);
    } catch (error) { report(error.message); }
    finally { running = false; }
  }
  chrome.webview.addEventListener('message', event => { if (event.data === 'hayya-settings-changed') void refresh(); });
  return { refresh, async saveMod() {
    if (!state || running) return;
    running = true;
    try {
      const saved = mods.active ? await restoreModSession() : null;
      if (mods.active && !saved) throw new Error('Unable to save the selected design.');
      const archive = saved ? await request('archive', saved.bytes) : null;
      await request('state', { op: 'debugMod', revision: state.revision, archive,
        name: mods.active?.manifest.name, previous: saved?.previousSettings, values: getValues() });
    } catch (error) { report(error.message); }
    finally { running = false; displayedArchive = undefined; await refresh(); }
  }, async save() {
    if (!state || running) return;
    const values = Object.fromEntries(Object.entries(getValues()).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(baseline[k])));
    if (!Object.keys(values).length) return;
    try {
      await request('state', { op: 'edit', revision: state.revision, values });
      await refresh();
    } catch (error) { report(error.message); }
  }};
}
