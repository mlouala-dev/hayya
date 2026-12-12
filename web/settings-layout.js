import { SETTING_GROUPS } from './settings.js';

/** Presentation only: persistence and validation remain in settings.js. */
export const SETTINGS_CATEGORIES = Object.freeze([
  {
    id: 'overview', title: 'Overview', kind: 'overview', icon: 'overview',
    description: 'Your world at a glance, with the controls you use most.',
    essential: [], sections: [],
  },
  {
    id: 'population', title: 'Population', icon: 'population',
    description: 'Choose how the world starts and when it begins again.',
    essential: ['factionMode', 'initialCells', 'maxCells', 'factionCount', 'autoRestart'],
    sections: [{ title: 'Round setup', keys: ['startLevel', 'restartDelay'] }],
  },
  {
    id: 'world', title: 'World', icon: 'world',
    description: 'Shape open space, terrain and the atmosphere around it.',
    essential: ['minimumWalkableDesktop', 'minimumWalkableMobile'],
    sections: [
      { title: 'Terrain', keys: ['islandOpacity', 'islandColor'] },
      { title: 'Shading', keys: ['walkableInnerShadow', 'terrainInnerShadow', 'sceneGradient', 'sceneGradientLightColor', 'sceneGradientDarkColor'] },
      { title: 'Shore avoidance', keys: ['boundaryDistance', 'boundaryStrength'] },
    ],
  },
  {
    id: 'motion', title: 'Motion', icon: 'motion',
    description: 'Set the pace of swimming, wandering and short speed bursts.',
    essential: ['baseSpeed', 'wanderStrength', 'accelerationEnabled'],
    sections: [
      { title: 'Speed and turning', keys: ['speedDecay', 'turnRate', 'orientationDecay', 'wanderFrequency'] },
      { title: 'Speed bursts', keys: ['accelerationCooldown', 'accelerationDuration', 'accelerationMultiplier'] },
    ],
  },
  {
    id: 'life', title: 'Life', icon: 'life',
    description: 'Tune births, maturity and what happens in an encounter.',
    essential: ['reproductionCooldown', 'birthChance', 'newbornMaturityPeriod'],
    sections: [
      { title: 'Births', keys: ['upgradeChance'] },
      { title: 'Combat', keys: ['combatFailChance', 'downgradeChance', 'corpseDuration'] },
    ],
  },
  {
    id: 'awareness', title: 'Awareness', icon: 'awareness',
    description: 'Choose what cells can see and how long their group remembers.',
    essential: ['visionDistance', 'memoryDuration'],
    sections: [
      { title: 'Vision and shared memory', keys: ['visionDecay', 'memoryStrength', 'memorySampleInterval', 'maxMemory'] },
    ],
  },
  {
    id: 'style', title: 'Style', icon: 'style',
    description: 'Adjust the cells, colors and visual detail of the scene.',
    essential: ['colorMode', 'qualityMode', 'baseRadius', 'glowIntensity', 'glowRadius', 'showNames'],
    sections: [
      { title: 'Cell bodies', keys: ['radiusGrowth', 'radiusVariation', 'cellOpacity', 'showCellBlobs'] },
      { title: 'Tails', keys: ['tailLength', 'tailPerMeal', 'maxTailLength', 'tailWidth', 'tailOpacity'] },
      { title: 'Birth and death', keys: ['showLifeAnimations', 'birthAnimationDuration', 'deathAnimationDuration', 'showBirthEchoes', 'birthEchoDuration', 'birthEchoOpacity', 'birthEchoSize'] },
      { title: 'Scene finish', keys: ['gridOpacity', 'vignette', 'renderScale'] },
      { title: 'Palette', keys: ['backgroundColor', 'levelColors', 'factionColors'] },
    ],
  },
  {
    id: 'designs', title: 'Designs', kind: 'mods', icon: 'designs',
    description: 'Load a graphical mod or return to the original Hayya design.',
    essential: [], sections: [],
  },
].map(category => Object.freeze({
  ...category,
  essential: Object.freeze(category.essential),
  sections: Object.freeze(category.sections.map(section => Object.freeze({
    ...section, keys: Object.freeze(section.keys),
  }))),
})));

export const SETTING_LABELS = Object.freeze({
  factionMode: 'Faction mode',
  initialCells: 'Starting cells',
  maxCells: 'Population limit',
  factionCount: 'Factions',
  autoRestart: 'Renew quiet scenes',
  startLevel: 'Starting level',
  restartDelay: 'Renewal delay',
  minimumWalkableDesktop: 'Open space on desktop',
  minimumWalkableMobile: 'Open space on mobile',
  islandOpacity: 'Terrain opacity',
  islandColor: 'Terrain color',
  walkableInnerShadow: 'Open-space shadow',
  terrainInnerShadow: 'Terrain shadow',
  sceneGradient: 'Diagonal lighting',
  sceneGradientLightColor: 'Light tint',
  sceneGradientDarkColor: 'Dark tint',
  boundaryDistance: 'Avoidance distance',
  boundaryStrength: 'Avoidance strength',
  baseSpeed: 'Swimming speed',
  wanderStrength: 'Wandering',
  accelerationEnabled: 'Speed bursts',
  speedDecay: 'Speed per level',
  turnRate: 'Turning response',
  orientationDecay: 'Turning per level',
  wanderFrequency: 'Wandering frequency',
  accelerationCooldown: 'Burst cooldown',
  accelerationDuration: 'Burst duration',
  accelerationMultiplier: 'Burst speed',
  reproductionCooldown: 'Reproduction cooldown',
  birthChance: 'Birth chance at level 1',
  newbornMaturityPeriod: 'Newborn maturity',
  upgradeChance: 'Newborn upgrade chance',
  combatFailChance: 'Weaker cell win chance',
  downgradeChance: 'Defeated cell downgrade chance',
  corpseDuration: 'Corpse visibility',
  visionDistance: 'Vision range',
  memoryDuration: 'Memory lifetime',
  visionDecay: 'Vision per level',
  memoryStrength: 'Memory influence',
  memorySampleInterval: 'Observation interval',
  maxMemory: 'Memory marks per group',
  colorMode: 'Theme',
  qualityMode: 'Visual quality',
  baseRadius: 'Cell size',
  glowIntensity: 'Glow strength',
  glowRadius: 'Glow size',
  showNames: 'Cell names',
  radiusGrowth: 'Size per level',
  radiusVariation: 'Cell size variation',
  cellOpacity: 'Cell opacity',
  showCellBlobs: 'Blend nearby cells',
  tailLength: 'Starting tail length',
  tailPerMeal: 'Tail growth per meal',
  maxTailLength: 'Maximum tail length',
  tailWidth: 'Tail thickness',
  tailOpacity: 'Tail opacity',
  showLifeAnimations: 'Birth and death animations',
  birthAnimationDuration: 'Birth animation duration',
  deathAnimationDuration: 'Death animation duration',
  showBirthEchoes: 'Birth echoes',
  birthEchoDuration: 'Echo duration',
  birthEchoOpacity: 'Echo opacity',
  birthEchoSize: 'Echo size',
  gridOpacity: 'Grid opacity',
  vignette: 'Scene edge shading',
  renderScale: 'Render resolution',
  backgroundColor: 'Background color',
  levelColors: 'Level colors',
  factionColors: 'Faction colors',
});

/** Short context beside a control; the complete descriptor help remains available. */
export const SETTING_HINTS = Object.freeze({
  factionMode: 'Allies reproduce together; rival factions compete.',
  initialCells: 'Cells per faction in faction mode. Changing this starts a new faction round.',
  maxCells: 'Mating pauses at the limit and resumes when space opens.',
  factionCount: 'Changing this starts a new round in faction mode.',
  autoRestart: 'Renew normal scenes with fewer than two cells. Faction rounds always renew.',
  minimumWalkableDesktop: 'Minimum open area; 100% removes islands and shores.',
  minimumWalkableMobile: 'Used on phones and tablets, including after rotation.',
  baseSpeed: 'Level 1 swimming speed, before playback and speed bursts.',
  wanderStrength: 'Small values keep free swimming mostly straight.',
  birthChance: 'Falls by five percentage points per level. Level 10 cannot reproduce.',
  newbornMaturityPeriod: 'Newborns cannot attack or reproduce until they mature.',
  combatFailChance: 'Base odds at a one-level gap; experience can improve them.',
  memoryDuration: 'Cells share memory by level, or by faction in faction mode.',
  qualityMode: 'Auto adjusts visual detail while keeping life rules unchanged.',
  baseRadius: 'Level 1 body radius. This also changes physical collision size.',
  renderScale: 'Resolution ceiling; Auto quality may draw below this value.',
  levelColors: 'Edits the active theme; the other theme keeps its colors.',
  factionColors: 'Edits the active theme; higher-level allies appear brighter.',
});

const fields = new Map(SETTING_GROUPS.flatMap(group => group.fields)
  .filter(field => !field.hidden || field.key === 'factionMode')
  .map(field => [field.key, field]));

/** A presentation copy; changing it never mutates the validation descriptor. */
export function getSettingField(key) {
  const field = fields.get(key);
  if (!field) return undefined;
  return {
    ...field,
    label: SETTING_LABELS[key] || field.label,
    ...(key === 'factionMode' ? { hidden: false } : {}),
  };
}
