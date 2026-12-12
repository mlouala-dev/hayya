import { MOD_LIMITS, prepareModArchive, applyModDefaults, enforceModSettings, saveModSession, restoreModSession, clearModSession } from './mods.js';
import { normalizeSettings } from './settings.js';

/** Reversible graphical sessions; archives stay in IndexedDB, not localStorage. */
export function createModController({ renderer, getSettings, setSettings, refresh, notify, mobile = false, committed = () => {}, blocked = () => false }) {
  let active = null, activeArchive = null, previousSettings = null, busy = false, status = '', transfer = null;
  const errorText = error => String(error?.message || error || 'Unable to load this mod.');
  const repaint = () => refresh();
  const setBusy = message => { busy = true; status = message; repaint(); };
  const disabled = value => { try { localStorage.setItem('hayya.mod.disabled', value ? '1' : '0'); } catch { /* Session still works. */ } };
  const checkSize = bytes => {
    if (!(bytes instanceof Uint8Array) || bytes.length < 22 || bytes.length > MOD_LIMITS.archiveBytes)
      throw new Error('Choose a .hymod archive up to 32 MiB.');
  };
  const sameArchive = bytes => {
    if (!activeArchive || activeArchive.length !== bytes.length) return false;
    for (let i = 0; i < bytes.length; i++) if (activeArchive[i] !== bytes[i]) return false;
    return true;
  };
  async function install(bytes, fileName, { restoring = false, snapshot = null, quiet = false } = {}) {
    checkSize(bytes);
    // Retain one bounded immutable archive snapshot for exact sync comparisons.
    // Image preparation, persistence and later comparisons use the same bytes.
    const archive = bytes.slice();
    let candidate = null;
    try {
      candidate = await prepareModArchive(archive);
      const old = active, oldArchive = activeArchive, oldSettings = getSettings(), oldSnapshot = previousSettings;
      const before = normalizeSettings(snapshot || previousSettings || oldSettings);
      const next = restoring ? enforceModSettings(oldSettings, candidate) : applyModDefaults(oldSettings, candidate);
      try {
        renderer.setMod(candidate); active = candidate; activeArchive = archive; previousSettings = structuredClone(before); setSettings(next);
      } catch (error) {
        active = old; activeArchive = oldArchive; previousSettings = oldSnapshot; renderer.setMod(old); setSettings(oldSettings); throw error;
      }
      candidate = null; old?.dispose();
      let persistent = true;
      if (!restoring) {
        try { await saveModSession(archive, before, fileName); disabled(false); }
        catch { persistent = false; }
        committed();
      }
      status = persistent ? `${active.manifest.name} is loaded.` : `${active.manifest.name} is loaded for this session; device storage is unavailable.`;
      if (!quiet) notify(status); return true;
    } finally { candidate?.dispose(); }
  }
  async function load(value, fileName = 'mod.hymod') {
    if (busy || blocked()) return false;
    setBusy('Preparing mod graphics…');
    try {
      const bytes = value instanceof Uint8Array ? value : value instanceof ArrayBuffer ? new Uint8Array(value) : null;
      checkSize(bytes); return await install(bytes, fileName);
    } catch (error) { status = errorText(error); notify(status); return false; }
    finally { busy = false; repaint(); }
  }
  async function unload() {
    if (busy || blocked() || !active) return false;
    setBusy('Restoring Hayya’s original appearance…');
    try {
      disabled(true);
      await clearModSession().catch(() => {});
      const old = active, snapshot = previousSettings;
      renderer.setMod(null); active = null; activeArchive = null; previousSettings = null;
      if (snapshot) setSettings(snapshot);
      old.dispose(); status = 'Hayya’s original appearance and settings are restored.'; committed(); notify(status); return true;
    } catch (error) { status = errorText(error); notify(status); return false; }
    finally { busy = false; repaint(); }
  }
  async function restore() {
    if (busy || active) return false;
    setBusy('Restoring graphical mod…');
    let saved;
    try {
      let suppressed = false;
      try { suppressed = localStorage.getItem('hayya.mod.disabled') === '1'; } catch { /* Continue with IndexedDB. */ }
      if (suppressed) { await clearModSession().catch(() => {}); status = ''; return false; }
      saved = await restoreModSession({ mobile });
      if (!saved) { status = ''; return false; }
      return await install(saved.bytes, saved.fileName, { restoring: true, snapshot: saved.previousSettings });
    } catch (error) {
      if (saved?.previousSettings) setSettings(saved.previousSettings);
      disabled(true); await clearModSession().catch(() => {});
      status = errorText(error); notify(status); return false;
    } finally { busy = false; repaint(); }
  }
  /** Passive cross-context refresh: reads storage without publishing a new
   * session, changing its tombstone, or echoing a native change notification. */
  async function sync() {
    if (busy || blocked()) return false;
    busy = true;
    let changed = false;
    try {
      let suppressed = false;
      try { suppressed = localStorage.getItem('hayya.mod.disabled') === '1'; } catch { /* Try readable IndexedDB state. */ }
      if (!suppressed && !globalThis.indexedDB) {
        status = 'Mod storage is unavailable; the current appearance is retained.';
        return false;
      }
      const saved = suppressed ? null : await restoreModSession({ mobile });
      if (!saved) {
        if (!active) return true;
        const old = active, oldArchive = activeArchive, snapshot = previousSettings, oldSettings = getSettings();
        try {
          renderer.setMod(null); active = null; activeArchive = null; previousSettings = null;
          if (snapshot) setSettings(snapshot);
        } catch (error) {
          active = old; activeArchive = oldArchive; previousSettings = snapshot;
          renderer.setMod(old); setSettings(oldSettings); throw error;
        }
        old.dispose(); status = 'Hayya’s original appearance and settings are restored.';
        changed = true; return true;
      }
      checkSize(saved.bytes);
      if (active && sameArchive(saved.bytes)) {
        // A different owner may have started a new session with identical art.
        // Keep its latest unload snapshot without touching live scene settings.
        previousSettings = normalizeSettings(saved.previousSettings || previousSettings || getSettings());
        return true;
      }
      await install(saved.bytes, saved.fileName, { restoring: true, snapshot: saved.previousSettings, quiet: true });
      changed = true; return true;
    } catch (error) {
      // A failed read/decode leaves the last usable graphics in place. Only an
      // explicit writer decides whether a persisted session should be removed.
      status = errorText(error); return false;
    } finally { busy = false; if (changed) repaint(); }
  }
  function requestFile() {
    if (busy || blocked()) return;
    if (globalThis.HayyaNative?.importMod) { globalThis.HayyaNative.importMod(); return; }
    if (globalThis.chrome?.webview) { globalThis.chrome.webview.postMessage({ type: 'importMod' }); return; }
    document.getElementById('mod-file').click();
  }
  function render(container) {
    const intro = document.createElement('p'); intro.className = 'mod-description';
    intro.textContent = 'Open a .hymod file from your device to load its graphics. Unloading restores your previous Hayya appearance and settings.';
    const card = document.createElement('section'); card.className = 'mod-card';
    const title = document.createElement('h3'); title.textContent = active?.manifest.name || 'Hayya original';
    const detail = document.createElement('p'); detail.textContent = active?.manifest.description || 'The original cell-like design, with your separate dark and light palettes.';
    card.append(title, detail);
    if (active) {
      const options = active.manifest.options, facts = document.createElement('dl'); facts.className = 'mod-facts';
      const hasTails = active.levels.some(level => level.tail);
      const values = [['Designer', active.manifest.author || 'Not specified'], ['Tiles', `${options.tileSize} px`], ['Border', `${options.borderWidth} px`],
        ['Orientation', options.orientation === 'left-right' ? 'Left / right' : 'Follows movement'],
        ['Tails', hasTails ? (options.tailDirection === 'top-bottom' ? 'Top to bottom' : 'Left to right') : 'None'],
        ['Death explosion', options.explosion ? 'Allowed' : 'Disabled by designer'], ['Birth echo', options.birthEcho ? 'Allowed' : 'Disabled by designer']];
      if (hasTails) values.splice(5, 0, ['Tail shape', options.tailProfile === 'anatomical' ? 'Anatomical fin' : 'Tapered trail']);
      for (const [label, value] of values) {
        const key = document.createElement('dt'), text = document.createElement('dd'); key.textContent = label; text.textContent = value; facts.append(key, text);
      }
      const fixed = document.createElement('p'); fixed.className = 'mod-fixed'; fixed.textContent = 'These graphical options are fixed by the designer. Other app settings remain editable.';
      card.append(facts, fixed);
    }
    const actions = document.createElement('div'); actions.className = 'mod-actions';
    for (const [id, text, action] of [['mod-load', 'Load .hymod…', requestFile], ['mod-unload', 'Unload mod', unload]]) {
      const button = document.createElement('button'); button.id = id; button.textContent = text;
      button.disabled = busy || blocked() || (id === 'mod-unload' && !active); button.onclick = action; actions.append(button);
    }
    const message = document.createElement('p'); message.id = 'mod-status'; message.className = 'mod-status';
    message.setAttribute('role', 'status'); message.setAttribute('aria-live', 'polite'); message.textContent = status;
    container.append(intro, card, actions, message);
  }
  const input = document.getElementById('mod-file');
  input.onchange = async () => {
    const file = input.files?.[0]; input.value = '';
    if (!file || busy || blocked()) return;
    if (file.size > MOD_LIMITS.archiveBytes) { status = 'Choose a .hymod archive up to 32 MiB.'; notify(status); repaint(); return; }
    try { await load(await file.arrayBuffer(), file.name); }
    catch (error) { status = errorText(error); notify(status); repaint(); }
  };
  function abort(id, message = 'Mod import cancelled.') {
    if (!transfer || transfer.id !== id) return false;
    transfer = null; busy = false; status = String(message).slice(0, 500); notify(status); repaint(); return true;
  }
  globalThis.hayyaBeginModImport = metadata => {
    if (busy || blocked() || transfer || !metadata || typeof metadata.id !== 'string' || !metadata.id || metadata.id.length > 100 ||
      !Number.isInteger(metadata.size) || metadata.size < 22 || metadata.size > MOD_LIMITS.archiveBytes) return false;
    transfer = { id: metadata.id, name: String(metadata.name || 'mod.hymod').slice(0, 120), size: metadata.size, bytes: new Uint8Array(metadata.size), offset: 0 };
    setBusy('Receiving mod archive…'); return true;
  };
  globalThis.hayyaAppendModImport = (id, encoded) => {
    if (!transfer || transfer.id !== id || typeof encoded !== 'string' || encoded.length > 90000) return false;
    try {
      const chunk = atob(encoded);
      if (!chunk.length || transfer.offset + chunk.length > transfer.size) throw new Error('Invalid mod transfer size.');
      for (let i = 0; i < chunk.length; i++) transfer.bytes[transfer.offset++] = chunk.charCodeAt(i);
      return true;
    } catch (error) { abort(id, errorText(error)); return false; }
  };
  globalThis.hayyaFinishModImport = id => {
    if (!transfer || transfer.id !== id) return false;
    if (transfer.offset !== transfer.size) { abort(id, 'The mod transfer was incomplete.'); return false; }
    const received = transfer; transfer = null; status = 'Preparing mod graphics…'; repaint();
    install(received.bytes, received.name).catch(error => { status = errorText(error); notify(status); }).finally(() => { busy = false; repaint(); });
    return true;
  };
  globalThis.hayyaAbortModImport = abort;
  globalThis.hayyaImportMod = load; globalThis.hayyaUnloadMod = unload;
  return { get active() { return active; }, get busy() { return busy; }, get status() { return status; },
    enforce: next => enforceModSettings(next, active),
    defaults: () => {
      const defaults = normalizeSettings(undefined, { mobile });
      return active ? applyModDefaults(defaults, active) : defaults;
    },
    replaceWindowsMod(candidate, snapshot) {
      renderer.setMod(candidate);
      active?.dispose();
      active = candidate; activeArchive = null; previousSettings = snapshot;
      repaint();
    },
    render, load, unload, restore, sync };
}
