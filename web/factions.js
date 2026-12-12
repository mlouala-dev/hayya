import { LIGHT_PALETTE } from './theme.js';

/** Shared faction hues; level changes brightness while preserving faction identity. */
export const DEFAULT_FACTION_COLORS = Object.freeze([
  "#64b5ff", "#ff6b82", "#6fd8a2", "#ffca63",
  "#bd8cff", "#58d6de", "#ff9a64", "#d0df6c",
]);

const validColor = /^#[\da-f]{6}$/i;
const brightnessPalettes = new Map();
const levelIndex = level => Math.max(0, Math.min(9, Math.round(Number.isFinite(level) ? level : 1) - 1));

export function factionBaseColor(factionId, settings = {}) {
  const index = Number.isInteger(factionId) && factionId >= 0 && factionId < 8 ? factionId : 0;
  const light = settings.colorMode === "light";
  const color = (light ? settings.lightFactionColors : settings.factionColors)?.[index];
  return typeof color === "string" && validColor.test(color) ? color : (light ? LIGHT_PALETTE.factionColors[index] : DEFAULT_FACTION_COLORS[index]);
}

export function factionLevelColor(factionId, level, settings = {}) {
  const base = factionBaseColor(factionId, settings);
  let palette = brightnessPalettes.get(base);
  if (!palette) {
    const red = parseInt(base.slice(1, 3), 16), green = parseInt(base.slice(3, 5), 16), blue = parseInt(base.slice(5, 7), 16);
    palette = Array.from({ length: 10 }, (_, index) => {
      const intensity = 0.5 + index / 18;
      const channel = value => Math.round(value * intensity).toString(16).padStart(2, "0");
      return `#${channel(red)}${channel(green)}${channel(blue)}`;
    });
    // Palette edits create at most a small fixed collection, never one per cell.
    if (brightnessPalettes.size >= 64) brightnessPalettes.delete(brightnessPalettes.keys().next().value);
    brightnessPalettes.set(base, palette);
  }
  return palette[levelIndex(level)];
}

export function cellColor(cell, settings, level = cell.level) {
  if (settings.factionMode && Number.isInteger(cell.factionId) && cell.factionId >= 0 && cell.factionId < 8)
    return factionLevelColor(cell.factionId, level, settings);
  const light = settings.colorMode === "light";
  return (light ? settings.lightLevelColors : settings.levelColors)?.[levelIndex(level)] ?? (light ? LIGHT_PALETTE.levelColors[levelIndex(level)] : "#ac53cc");
}
