/** A separate daylight palette keeps saved night colors intact. */
export const LIGHT_PALETTE = Object.freeze({
  backgroundColor: '#f6f3ed',
  islandColor: '#c4b9b0',
  levelColors: Object.freeze([
    '#81409d', '#9b3b8b', '#b43a78', '#c13f5c', '#c74d40',
    '#bf5b29', '#b16d1b', '#9e7b12', '#947e12', '#897c10',
  ]),
  factionColors: Object.freeze([
    '#287bb4', '#c44860', '#368564', '#9a7618',
    '#8155ad', '#25858b', '#b76030', '#80821d',
  ]),
});

const lightKeys = Object.freeze({
  backgroundColor: 'lightBackgroundColor',
  islandColor: 'lightIslandColor',
  levelColors: 'lightLevelColors',
  factionColors: 'lightFactionColors',
});

/** The same color controls edit the active mode's palette. */
export function appearanceSettingKey(key, settings) {
  return settings?.colorMode === 'light' ? lightKeys[key] ?? key : key;
}

/** Resolve only when appearance changes, never per cell or physics tick. */
export function resolveAppearanceSettings(settings) {
  if (settings.colorMode !== 'light') return settings;
  return {
    ...settings,
    backgroundColor: settings.lightBackgroundColor ?? LIGHT_PALETTE.backgroundColor,
    islandColor: settings.lightIslandColor ?? LIGHT_PALETTE.islandColor,
    levelColors: settings.lightLevelColors ?? LIGHT_PALETTE.levelColors,
    factionColors: settings.lightFactionColors ?? LIGHT_PALETTE.factionColors,
  };
}
