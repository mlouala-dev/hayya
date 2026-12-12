import { Simulation } from './sim.js';
import { CanvasRenderer } from './renderer.js';
import { normalizeSettings } from './settings.js';
import { QUALITY_PROFILES } from './quality.js';
import { playbackRate } from './playback.js';

// A small isolated world: opening Settings never advances the real scene or
// consumes its random stream. No second full-screen render or pixel readback.
export function createSettingsPreview({ canvas, getSettings, getMod, getSpeed, isSuspended, isVisible = () => true, mobile = false }) {
  let active = false, renderer = null, simulation = null, options = null;
  let frame = 0, last = 0, next = 0, rendered = 0, steps = 0, dirty = true;
  let width = 0, height = 0, density = 0, seed = 0x51ab09ea;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const boundedSettings = () => {
    const value = getSettings();
    return normalizeSettings({ ...value, maxCells: 24,
      initialCells: Math.min(value.initialCells, Math.floor(24 / (value.factionMode ? value.factionCount : 1))) });
  };
  function resize() {
    if (!active) return;
    const bounds = canvas.getBoundingClientRect();
    if (bounds.width < 1 || bounds.height < 1) return;
    const w = Math.max(96, Math.round(bounds.width)), h = Math.max(96, Math.round(bounds.height));
    const dpr = Math.min(1, Math.sqrt(300000 / (w * h)));
    if (!renderer) renderer = new CanvasRenderer(canvas);
    if (!simulation) simulation = new Simulation(w, h, options = boundedSettings(), random, { mobile });
    if (w !== width || h !== height || dpr !== density) {
      width = w; height = h; density = dpr;
      renderer.resize({ width, height, dpr }); simulation.resize(width, height); dirty = true;
    }
  }
  function schedule() {
    if (active && !document.hidden && isVisible() && !frame) frame = requestAnimationFrame(tick);
  }
  function sync() {
    dirty = true;
    if (!active) return;
    resize();
    const value = boundedSettings();
    const restart = options && ['initialCells', 'startLevel'].some(key => options[key] !== value[key]);
    if (JSON.stringify(options) !== JSON.stringify(value)) {
      options = value; simulation?.applySettings(options);
      if (restart) simulation?.reset();
      renderer?.invalidateAppearance(options);
    }
    renderer?.setMod(getMod());
    schedule();
  }
  function tick(now) {
    frame = 0;
    if (!active || document.hidden || !isVisible()) { last = 0; return; }
    if (now + 0.5 < next) { schedule(); return; }
    next = now + 1000 / 15;
    resize();
    if (!simulation || !renderer) return;
    const suspended = isSuspended();
    const elapsed = last && !suspended ? Math.min(0.1, Math.max(0, now - last) / 1000) : 0;
    last = suspended ? 0 : now;
    if (elapsed) {
      let remaining = elapsed * playbackRate(getSpeed());
      // Preview work is bounded even when inspecting 20× playback.
      let count = 0;
      while (remaining > 0.00001 && count++ < 48) {
        const dt = Math.min(1 / 60, remaining); simulation.step(dt); remaining -= dt; steps++;
      }
    }
    if (!suspended || dirty) {
      renderer.setMod(getMod());
      renderer.render({ simulation, settings: options, profile: QUALITY_PROFILES[options.qualityMode === 'auto' ? 'medium' : options.qualityMode], nowMs: now });
      rendered++; dirty = false;
    }
    if (!suspended) schedule();
  }
  const observer = new ResizeObserver(() => { if (active) { resize(); dirty = true; schedule(); } });
  observer.observe(canvas);
  document.addEventListener('visibilitychange', () => { last = 0; if (document.hidden && frame) { cancelAnimationFrame(frame); frame = 0; } else schedule(); });
  return {
    setActive(value) {
      active = !!value; last = next = 0;
      if (active) sync();
      else { if (frame) cancelAnimationFrame(frame); frame = 0; renderer?.dispose(); renderer = null; simulation = null; options = null; width = height = density = 0; canvas.width = canvas.height = 1; }
    },
    sync,
    get diagnostics() { return { active, renderedFrames: rendered, physicsSteps: steps, count: simulation?.cells.length ?? 0, time: simulation?.time ?? 0, width, height, dpr: density, scheduled: !!frame }; },
    dispose() { this.setActive(false); observer.disconnect(); },
  };
}
