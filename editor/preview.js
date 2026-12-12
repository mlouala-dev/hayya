import { createSettingsPreview } from '../web/settings-preview.js';
import { CanvasRenderer } from '../web/renderer.js';
import { normalizeSettings } from '../web/settings.js';
import { QUALITY_PROFILES } from '../web/quality.js';
import { generateEnvironment } from '../web/environment.js';
import { MOD_LIMITS, normalizeModManifest, prepareModArchive } from '../web/mods.js';
import { zipSync, strToU8 } from '../web/vendor/fflate-0.8.2.js';

const STATES = Object.freeze({ movement: 'Movement', chase: 'Chasing', flee: 'Fleeing', attack: 'Attacking', birth: 'Birth', death: 'Death' });
const CELL_STATES = Object.freeze({ movement: 'wandering', chase: 'chasing', flee: 'fleeing', attack: 'attacking' });
const bytes = async value => {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (typeof Blob !== 'undefined' && value instanceof Blob) return new Uint8Array(await value.arrayBuffer());
  throw new Error('The selected resource did not return image bytes.');
};

/** References come from Hayya's owning schema, including migrated old manifests. */
export function previewResourcePaths(manifest) {
  const value = normalizeModManifest(manifest), paths = new Set();
  for (const cell of value.assets.cells) for (const key of ['image', 'mask', 'tail']) if (cell[key]) paths.add(cell[key]);
  for (const resource of Object.values(value.assets.terrain)) if (resource) paths.add(typeof resource === 'string' ? resource : resource.image);
  for (const key of ['birth', 'death']) if (value.assets[key]) paths.add(value.assets[key].image);
  return [...paths].sort();
}

/** Pack an unsaved draft in memory; the real loader remains the budget authority. */
export async function previewArchive({ manifest, getResource, files }) {
  const paths = previewResourcePaths(manifest);
  const read = getResource ?? (path => files instanceof Map ? files.get(path) : files?.[path]);
  if (typeof read !== 'function') throw new Error('Choose image resources to preview this mod.');
  const manifestBytes = strToU8(JSON.stringify(manifest, null, 2));
  if (manifestBytes.byteLength > MOD_LIMITS.manifestBytes) throw new Error('The manifest exceeds the 64 KiB mod.json limit.');
  const entries = { 'mod.json': manifestBytes };
  let totalBytes = manifestBytes.byteLength;
  await Promise.all(paths.map(async path => {
    try {
      const value = await read(path);
      if (value == null) throw new Error('Image is missing.');
      const image = await bytes(value);
      if (image.byteLength > MOD_LIMITS.entryBytes) throw new Error('This image exceeds the 16 MiB resource limit.');
      totalBytes += image.byteLength;
      if (totalBytes > MOD_LIMITS.uncompressedBytes) throw new Error('The draft exceeds the 64 MiB unpacked resource limit.');
      entries[path] = image;
    } catch (error) { throw new Error(path + ': ' + (error?.message || 'Unable to read this image.')); }
  }));
  const archive = zipSync(entries, { level: 0, mtime: new Date(2000, 0, 1) });
  if (archive.byteLength > MOD_LIMITS.archiveBytes) throw new Error('The preview archive exceeds the 32 MiB .hymod limit. Remove unused or oversized images.');
  return archive;
}

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};
function selectControl(label, choices, value) {
  const field = el('label', 'mod-preview-field'), caption = el('span', '', label), control = el('select');
  control.setAttribute('aria-label', label);
  for (const [key, title] of choices) { const option = el('option', '', title); option.value = String(key); control.append(option); }
  control.value = String(value); field.append(caption, control);
  return { field, control };
}
const formatMiB = value => (value / 1024 / 1024).toFixed(2) + ' MiB';
const errorText = error => String(error?.message || error || 'Preview could not be updated.').replace(/^Hayya mod:\s*/i, '');

/**
 * Standalone editor preview. Ecosystem mode is the exact settings-dialog preview;
 * inspection uses the same CanvasRenderer with isolated, deterministic fixtures.
 */
export function createModEditorPreview({ host, onStatus = () => {} }) {
  if (!host?.append) throw new Error('The mod preview needs a host element.');
  const view = { mode: 'ecosystem', state: 'movement', level: 'all', factions: 'mod', viewport: 'desktop', playing: true, speed: 1, colorMode: 'mod' };
  let active = true, disposed = false, revision = 0, pendingTimer = 0, pendingResolve = null;
  let mod = null, currentArchiveBytes = 0, previewState = 'empty', draftError = '';
  let inspector = null, scene = null, settings = null, width = 0, height = 0;
  let frame = 0, last = 0, next = 0, time = 0, rendered = 0, dirty = true;
  let Environment = null;
  const root = el('section', 'mod-preview');
  root.setAttribute('aria-label', 'Live mod preview');
  const heading = el('div', 'mod-preview-heading');
  const titleBlock = el('div');
  titleBlock.append(el('span', 'mod-preview-eyebrow', 'WORKING DRAFT'), el('h2', '', 'Live preview'));
  const play = el('button', 'mod-preview-play', 'Pause'); play.type = 'button';
  heading.append(titleBlock, play);
  const toolbar = el('div', 'mod-preview-toolbar');
  const controls = {
    mode: selectControl('Scene', [['ecosystem', 'Ecosystem'], ['inspect', 'Inspect designs'], ['contact', 'Contact spacing']], view.mode),
    viewport: selectControl('Viewport', [['desktop', 'Desktop'], ['mobile', 'Mobile']], view.viewport),
    state: selectControl('Animation', Object.entries(STATES), view.state),
    level: selectControl('Level', [['all', 'All ten levels'], ...Array.from({ length: 10 }, (_, i) => [i + 1, 'Level ' + (i + 1)])], view.level),
    factions: selectControl('Colors', [['mod', 'Mod default'], [0, 'Original artwork'], ...Array.from({ length: 7 }, (_, i) => [i + 2, (i + 2) + ' factions'])], view.factions),
    speed: selectControl('Scene time', [[1, '1×'], [2, '2×'], [4, '4×']], view.speed),
    colorMode: selectControl('Background', [['mod', 'Mod default'], ['dark', 'Dark mode'], ['light', 'Light mode']], view.colorMode),
  };
  for (const key of ['mode', 'viewport', 'state', 'level']) toolbar.append(controls[key].field);
  const additional = el('details', 'mod-preview-additional'), additionalFields = el('div', 'mod-preview-additional-fields');
  additional.append(el('summary', '', 'Colors and playback'));
  for (const key of ['factions', 'speed', 'colorMode']) additionalFields.append(controls[key].field);
  additional.append(additionalFields); toolbar.append(additional);
  const stageWrap = el('div', 'mod-preview-stage-wrap'), stage = el('div', 'mod-preview-stage');
  const canvas = el('canvas', 'mod-preview-canvas'); canvas.setAttribute('aria-label', 'Rendered Hayya mod preview');
  const caption = el('div', 'mod-preview-caption', 'Choose a mod or create a new design');
  const placeholder = el('div', 'mod-preview-placeholder');
  placeholder.append(el('span', 'mod-preview-placeholder-icon', '◌'), el('strong', '', 'Your world, live'), el('span', '', 'Choose a mod to preview its creatures, terrain and effects.'));
  stage.append(canvas, caption, placeholder); stageWrap.append(stage);
  const status = el('p', 'mod-preview-status', 'No draft loaded'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const facts = el('p', 'mod-preview-facts');
  const footer = el('div', 'mod-preview-footer');
  const reset = el('button', '', 'Restart scene'), snapshot = el('button', '', 'Save preview PNG');
  reset.type = snapshot.type = 'button'; footer.append(reset, snapshot);
  const note = el('p', 'mod-preview-note', 'Preview controls change this view only. Saved mod settings stay unchanged.');
  root.append(heading, toolbar, stageWrap, status, facts, footer, note); host.append(root);

  const isVisible = () => active && !disposed && host.isConnected && !host.hidden && canvas.getBoundingClientRect().width > 0;
  function effectiveSettings() {
    const patch = { ...(mod?.manifest.settings || {}),
      ...(view.factions === 'mod' ? {} : { factionMode: view.factions > 0, factionCount: Math.max(2, view.factions) }),
      ...(view.colorMode === 'mod' ? {} : { colorMode: view.colorMode }) };
    if (view.level !== 'all') patch.startLevel = Number(view.level);
    return normalizeSettings(patch);
  }
  const ecosystems = new Map();
  function ecosystemForViewport() {
    let value = ecosystems.get(view.viewport);
    if (!value) {
      value = createSettingsPreview({
        canvas, getSettings: effectiveSettings, getMod: () => mod, mobile: view.viewport === 'mobile',
        // Both preview modes use literal scene seconds, so 1x shows eight sprite frames per second.
        getSpeed: () => view.speed === 4 ? 0.75 : view.speed === 2 ? 0.25 : 0.1,
        isSuspended: () => !view.playing, isVisible,
      });
      ecosystems.set(view.viewport, value);
    }
    return value;
  }
  let ecosystem = ecosystemForViewport();
  function emit(state, message, extra = {}) {
    previewState = state; host.dataset.previewState = state; status.textContent = message; status.dataset.state = state;
    onStatus({ state, message, ...extra });
  }
  function syncControls() {
    for (const [key, item] of Object.entries(controls)) item.control.value = String(view[key]);
    controls.state.control.disabled = view.mode === 'ecosystem';
    controls.level.control.options[0].textContent = view.mode === 'ecosystem' ? 'Mod starting level' : view.mode === 'contact' ? 'Levels 1, 5 and 10' : 'All ten levels';
    play.textContent = view.playing ? 'Pause' : 'Play'; play.setAttribute('aria-pressed', String(!view.playing));
    stageWrap.dataset.viewport = view.viewport;
    root.dataset.colorMode = view.colorMode === 'mod' ? mod?.manifest.settings.colorMode || 'dark' : view.colorMode;
    snapshot.disabled = !mod; reset.disabled = !mod;
  }
  function syncCaption() {
    if (!mod) return;
    const level = view.level === 'all' ? view.mode === 'ecosystem' ? 'Starting level ' + effectiveSettings().startLevel : view.mode === 'contact' ? 'Levels 1, 5 and 10' : 'All levels' : 'Level ' + view.level;
    const title = view.mode === 'ecosystem' ? 'Isolated ecosystem' : view.mode === 'contact' ? 'Same-radius contact spacing' : 'Design inspection';
    let text = title + ' · ' + level;
    if (view.mode !== 'ecosystem') text += ' · ' + STATES[view.state];
    if (draftError) text += ' · Last valid draft';
    caption.textContent = text;
    let explanation = 'Preview controls change this view only. Saved mod settings stay unchanged.';
    if (view.mode === 'contact') explanation = 'Each pair uses touching collision circles. Long tails may extend outside them; radii are unchanged.';
    else if (view.mode === 'inspect' && ['chase', 'flee', 'attack'].includes(view.state)) {
      const chosen = view.level === 'all' ? mod.levels : [mod.levels[Number(view.level) - 1]];
      if (chosen.some(level => !level.animation?.[view.state]))
        explanation = 'Designs without a separate ' + STATES[view.state].toLowerCase() + ' row use their movement sprite, just as in Hayya.';
    } else if (view.state === 'birth' && !mod.birth) explanation = 'This mod has no birth image. Assign a birth resource to preview that effect.';
    else if (view.state === 'death' && !mod.death) explanation = 'This mod has no death image. Assign a death resource to preview that effect.';
    note.textContent = explanation;
  }
  function stopInspector() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0; last = next = 0;
    inspector?.dispose(); inspector = null; scene = null; settings = null; width = height = 0;
  }
  function fixture(w, h) {
    Environment ??= generateEnvironment(100, 100, 100, () => 0.5).constructor;
    const definitions = [
      { kind: 'border', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.09 }, { x: 0.75, y: 0.075 }, { x: 0.55, y: 0.12 }, { x: 0.3, y: 0.08 }, { x: 0, y: 0.11 }] },
      { kind: 'border', points: [{ x: 0, y: 0.9 }, { x: 0.25, y: 0.93 }, { x: 0.5, y: 0.88 }, { x: 0.75, y: 0.92 }, { x: 1, y: 0.9 }, { x: 1, y: 1 }, { x: 0, y: 1 }] },
    ];
    settings = normalizeSettings({ ...effectiveSettings(), showCellBlobs: false, showBirthEchoes: false, showNames: false,
      showLifeAnimations: ['birth', 'death'].includes(view.state) });
    inspector.setMod(mod); inspector.modGraphics?.prepare(settings);
    const levels = view.level === 'all' ? view.mode === 'contact' ? [1, 5, 10] : Array.from({ length: 10 }, (_, i) => i + 1) : [Number(view.level)];
    const columns = view.mode === 'contact' ? 1 : levels.length === 1 ? 1 : w > 540 ? 5 : 2, rows = Math.ceil(levels.length / columns);
    const rowHeight = h * 0.72 / rows;
    const largestRadius = Math.max(...levels.map(level => settings.baseRadius * settings.radiusGrowth ** (level - 1)));
    const extent = level => {
      const design = inspector.modGraphics?.normalLevels[level - 1], fit = design?.fit;
      const body = fit ? Math.max(Math.abs(fit.left + fit.bounds[0] * fit.width), Math.abs(fit.left + fit.bounds[2] * fit.width),
        Math.abs(fit.top + fit.bounds[1] * fit.height), Math.abs(fit.top + fit.bounds[3] * fit.height)) : 1;
      return Math.max(body, design?.tail && settings.tailOpacity > 0 ? 6 : 1);
    };
    const maximumExtent = Math.max(...levels.map(extent)) + (view.mode === 'contact' ? 1 : 0);
    const fitScale = Math.min(1, rowHeight * 0.43 / (largestRadius * maximumExtent), (w / columns) * 0.44 / (largestRadius * maximumExtent));
    const cells = [];
    for (let index = 0; index < levels.length; index++) {
      const level = levels[index], radius = settings.baseRadius * settings.radiusGrowth ** (level - 1) * fitScale;
      const centerX = (index % columns + 0.5) * w / columns, centerY = h * 0.16 + (Math.floor(index / columns) + 0.5) * rowHeight;
      for (let pair = 0; pair < (view.mode === 'contact' ? 2 : 1); pair++) cells.push({
        id: cells.length + 1, alive: true, level, radius, bornAt: -100, eaten: 0, state: CELL_STATES[view.state] || 'wandering',
        x: centerX + (view.mode === 'contact' ? (pair ? radius : -radius) : 0), y: centerY,
        angle: view.mode === 'contact' ? pair ? Math.PI : 0 : index % 2 ? Math.PI : 0,
        factionId: settings.factionMode ? (index + pair) % settings.factionCount : null, tail: [], memory: [],
      });
    }
    for (const cell of cells) {
      const c = Math.cos(cell.angle), s = Math.sin(cell.angle), r = cell.radius;
      cell.tail = Object.assign(Array.from({ length: 12 }, (_, i) => ({
        x: cell.x - c * r * (i + 1) * 0.45 - s * Math.sin(i * 0.4) * r * 0.2,
        y: cell.y - s * r * (i + 1) * 0.45 + c * Math.sin(i * 0.4) * r * 0.2, age: (i + 1) / 12,
      })), { version: 0, distanceLimit: r * 5 });
    }
    return { time, environment: new Environment(w, h, definitions, 70, view.viewport === 'mobile'), cells, corpses: [], deathEvents: [], birthEchoes: [],
      _cells: cells, _fitScale: fitScale };
  }
  function inspectorResize() {
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const w = Math.max(120, Math.round(rect.width)), h = Math.max(120, Math.round(rect.height));
    inspector ??= new CanvasRenderer(canvas);
    if (w !== width || h !== height || !scene) {
      width = w; height = h;
      inspector.resize({ width, height, dpr: Math.min(1.5, Math.sqrt(450000 / (width * height))) });
      scene = fixture(width, height); inspector.setMod(mod); dirty = true;
    }
  }
  function drawInspector(now) {
    inspectorResize();
    if (!scene || !inspector || !settings) return;
    scene.time = time;
    const lifeDuration = view.state === 'birth' ? settings.birthAnimationDuration : settings.deathAnimationDuration;
    const phase = time % (Math.max(0.1, lifeDuration || 1) + 0.7);
    scene.cells = view.state === 'death' ? [] : scene._cells;
    scene.deathEvents = view.state === 'death' ? scene._cells.map(cell => ({ ...cell, diedAt: time - phase })) : [];
    for (const cell of scene._cells) cell.bornAt = view.state === 'birth' ? time - phase : -100;
    inspector.render({ simulation: scene, settings, profile: QUALITY_PROFILES.medium, nowMs: now });
    if (view.mode === 'contact') {
      const ctx = canvas.getContext('2d'), dpr = inspector.dpr;
      ctx.save(); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.strokeStyle = settings.colorMode === 'light' ? '#332c4770' : '#ffffff6b'; ctx.lineWidth = 0.8; ctx.setLineDash([3, 4]);
      for (const cell of scene._cells) { ctx.beginPath(); ctx.arc(cell.x, cell.y, cell.radius, 0, Math.PI * 2); ctx.stroke(); }
      ctx.restore();
    }
    rendered++; dirty = false;
  }
  function schedule() { if (isVisible() && mod && view.mode !== 'ecosystem' && !document.hidden && !frame) frame = requestAnimationFrame(tick); }
  function tick(now) {
    frame = 0;
    if (!isVisible() || document.hidden || view.mode === 'ecosystem') { last = 0; return; }
    if (now + 0.5 < next) { schedule(); return; }
    next = now + 1000 / 20;
    if (view.playing && last) time += Math.min(0.1, Math.max(0, now - last) / 1000) * view.speed;
    last = view.playing ? now : 0;
    if (view.playing || dirty) drawInspector(now);
    if (view.playing) schedule();
  }
  function restartScene() {
    ecosystem.setActive(false); stopInspector(); time = 0; dirty = true;
    ecosystem = ecosystemForViewport();
    syncControls(); syncCaption();
    if (!isVisible() || !mod) return;
    if (view.mode === 'ecosystem') ecosystem.setActive(true);
    else { drawInspector(performance.now()); if (view.playing) schedule(); }
  }
  function setView(patch = {}) {
    if (Object.keys(patch).every(key => ['playing', 'speed'].includes(key))) {
      if (Object.hasOwn(patch, 'playing')) view.playing = !!patch.playing;
      if ([1, 2, 4].includes(Number(patch.speed))) view.speed = Number(patch.speed);
      last = 0; dirty = true; syncControls();
      if (view.mode === 'ecosystem') ecosystem.sync(); else schedule();
      return;
    }
    const previousMode = view.mode;
    if (['ecosystem', 'inspect', 'contact'].includes(patch.mode)) view.mode = patch.mode;
    if (Object.hasOwn(STATES, patch.state)) view.state = patch.state;
    if (patch.level === 'all' || Number.isInteger(Number(patch.level)) && Number(patch.level) >= 1 && Number(patch.level) <= 10) view.level = String(patch.level);
    if (patch.factions === 'mod') view.factions = 'mod';
    else if (Number.isInteger(Number(patch.factions)) && (Number(patch.factions) === 0 || Number(patch.factions) >= 2 && Number(patch.factions) <= 8)) view.factions = Number(patch.factions);
    if (['desktop', 'mobile'].includes(patch.viewport)) view.viewport = patch.viewport;
    if (Object.hasOwn(patch, 'playing')) view.playing = !!patch.playing;
    if ([1, 2, 4].includes(Number(patch.speed))) view.speed = Number(patch.speed);
    if (['mod', 'dark', 'light'].includes(patch.colorMode)) view.colorMode = patch.colorMode;
    if (patch.state && patch.state !== 'movement' && view.mode === 'ecosystem' && previousMode === view.mode) view.mode = 'inspect';
    restartScene();
  }
  for (const [key, item] of Object.entries(controls)) item.control.addEventListener('change', () => setView({ [key]: item.control.value }));
  play.addEventListener('click', () => {
    view.playing = !view.playing; syncControls(); last = 0; dirty = true;
    if (view.mode === 'ecosystem') ecosystem.sync(); else schedule();
  });
  reset.addEventListener('click', restartScene);
  snapshot.addEventListener('click', () => {
    if (!mod) return;
    const fileName = mod.manifest.id + '-preview.png';
    canvas.toBlob(blob => {
      if (!blob) return;
      const url = URL.createObjectURL(blob), link = el('a');
      link.href = url; link.download = fileName; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, 'image/png');
  });
  const observer = new ResizeObserver(() => { if (view.mode !== 'ecosystem') { dirty = true; if (isVisible() && mod) { drawInspector(performance.now()); schedule(); } } });
  observer.observe(stage);
  const visibility = () => { last = 0; if (document.hidden && frame) { cancelAnimationFrame(frame); frame = 0; } else if (view.mode !== 'ecosystem') schedule(); };
  document.addEventListener('visibilitychange', visibility);
  syncControls();

  async function buildDraft(draft, generation) {
    let prepared = null;
    try {
      const archive = await previewArchive(draft);
      if (disposed || generation !== revision) return { ok: false, stale: true };
      prepared = await prepareModArchive(archive);
      if (disposed || generation !== revision) { prepared.dispose(); return { ok: false, stale: true }; }
      ecosystem.setActive(false); stopInspector();
      const previous = mod; mod = prepared; prepared = null; previous?.dispose();
      currentArchiveBytes = archive.byteLength; draftError = ''; placeholder.hidden = true;
      facts.textContent = formatMiB(mod.pixelBytes) + ' / 24 MiB graphics · ' + formatMiB(currentArchiveBytes) + ' preview archive';
      restartScene();
      const payload = { pixelBytes: mod.pixelBytes, archiveBytes: currentArchiveBytes, manifest: mod.manifest };
      emit('ready', 'Showing the current draft', payload);
      return { ok: true, ...payload };
    } catch (error) {
      prepared?.dispose();
      if (disposed || generation !== revision) return { ok: false, stale: true };
      draftError = errorText(error); placeholder.hidden = !!mod;
      if (!mod) {
        placeholder.replaceChildren(el('span', 'mod-preview-placeholder-icon', '◌'), el('strong', '', 'Preview needs a valid design'), el('span', '', 'Fix the resource or field below to see the draft here.'));
      }
      syncCaption(); emit('error', draftError);
      return { ok: false, error: draftError };
    }
  }
  return {
    update(draft) {
      if (disposed) return Promise.resolve({ ok: false, disposed: true });
      revision++; const generation = revision;
      if (pendingTimer) clearTimeout(pendingTimer);
      pendingResolve?.({ ok: false, stale: true });
      emit('loading', mod ? 'Updating draft… the last valid preview stays visible' : 'Preparing your draft…');
      return new Promise(resolve => {
        pendingResolve = resolve;
        pendingTimer = setTimeout(() => {
          pendingTimer = 0; pendingResolve = null;
          buildDraft(draft, generation).then(resolve);
        }, 180);
      });
    },
    invalidate(message = 'Fix the draft fields to update the preview.') {
      if (disposed) return;
      revision++;
      if (pendingTimer) clearTimeout(pendingTimer);
      pendingTimer = 0; pendingResolve?.({ ok: false, stale: true }); pendingResolve = null;
      draftError = errorText(message); placeholder.hidden = !!mod;
      syncCaption(); emit('error', draftError);
    },
    setView,
    setActive(value) {
      active = !!value;
      if (!active) { ecosystem.setActive(false); stopInspector(); }
      else restartScene();
    },
    get diagnostics() {
      return { active, disposed, state: previewState, revision, view: { ...view },
        renderedFrames: view.mode === 'ecosystem' ? ecosystem.diagnostics.renderedFrames : rendered,
        ecosystem: ecosystem.diagnostics,
        time: view.mode === 'ecosystem' ? ecosystem.diagnostics.time : time,
        population: view.mode === 'ecosystem' ? ecosystem.diagnostics.count : scene?._cells.length || 0,
        pixelBytes: mod?.pixelBytes || 0, archiveBytes: currentArchiveBytes, draftError,
        width: view.mode === 'ecosystem' ? ecosystem.diagnostics.width : width,
        height: view.mode === 'ecosystem' ? ecosystem.diagnostics.height : height,
        scheduled: !!frame || ecosystem.diagnostics.scheduled };
    },
    dispose() {
      if (disposed) return;
      disposed = true; active = false; revision++;
      if (pendingTimer) clearTimeout(pendingTimer);
      pendingResolve?.({ ok: false, stale: true }); pendingResolve = null;
      for (const value of ecosystems.values()) value.dispose();
      ecosystems.clear(); stopInspector(); observer.disconnect();
      document.removeEventListener('visibilitychange', visibility);
      mod?.dispose(); mod = null; root.remove();
    },
  };
}
