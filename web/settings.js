import { DEFAULT_FACTION_COLORS } from './factions.js';
import { LIGHT_PALETTE } from './theme.js';

const MAX_POPULATION = 400;
const MOBILE_BASE_RADIUS = 3;
const DEFAULT_BALANCE = Object.freeze({
  baseRadius: 5,
  glowIntensity: 0.15,
  glowRadius: 25,
  maxCells: 100,
  tailLength: 120,
  tailPerMeal: 20,
  maxTailLength: 360,
});
export const MAX_LIFE_ANIMATION_DURATION = 3;

/** Hayya settings are shared by browser, Windows and Android. Units are pixels and seconds. */
export const DEFAULT_SETTINGS = Object.freeze({
  ...DEFAULT_BALANCE,
  balanceVersion: 1,
  initialCells: 2,
  factionMode: false,
  factionCount: 2,
  factionColors: DEFAULT_FACTION_COLORS,
  startLevel: 1,
  autoRestart: true,
  restartDelay: 12,
  minimumWalkableDesktop: 65,
  minimumWalkableMobile: 80,
  islandOpacity: 0.78,
  islandColor: "#302337",
  walkableInnerShadow: 0.2,
  terrainInnerShadow: 0.3,
  sceneGradient: 0.15,
  sceneGradientLightColor: "#fff1d6",
  sceneGradientDarkColor: "#182743",
  boundaryDistance: 110,
  boundaryStrength: 3,
  radiusGrowth: 1.18,
  radiusVariation: 0.5,
  baseSpeed: 46,
  speedDecay: 0.87,
  turnRate: 2.2,
  orientationDecay: 0.9,
  wanderStrength: 0.15,
  wanderFrequency: 1,
  wanderingVersion: 1,
  accelerationEnabled: true,
  accelerationCooldown: 30,
  accelerationDuration: 3,
  accelerationMultiplier: 2,
  reproductionCooldown: 5,
  birthChance: 0.5,
  reproductionProbabilityVersion: 1,
  upgradeChance: 0.3,
  newbornMaturityPeriod: 5,
  combatFailChance: 0.1,
  downgradeChance: 0.5,
  corpseDuration: 8,
  visionDistance: 300,
  visionDecay: 0.94,
  memoryDuration: 12,
  memoryStrength: 0.35,
  memorySampleInterval: 0.3,
  maxMemory: 240,
  tailWidth: 1,
  tailOpacity: 0.65,
  showLifeAnimations: true,
  birthAnimationDuration: 1,
  deathAnimationDuration: 0.8,
  showCellBlobs: true,
  showBirthEchoes: true,
  birthEchoDuration: 5,
  birthEchoOpacity: 0.65,
  birthEchoSize: 5,
  backgroundColor: "#150c19",
  colorMode: "dark",
  lightBackgroundColor: LIGHT_PALETTE.backgroundColor,
  lightIslandColor: LIGHT_PALETTE.islandColor,
  lightLevelColors: LIGHT_PALETTE.levelColors,
  lightFactionColors: LIGHT_PALETTE.factionColors,
  cellOpacity: 0.9,
  gridOpacity: 0.055,
  vignette: 0.4,
  renderScale: 1,
  qualityMode: "auto",
  showNames: false,
  levelColors: Object.freeze([
    "#ac53cc",
    "#be49b8",
    "#d5439a",
    "#e83e75",
    "#f34d51",
    "#fa673e",
    "#fc8637",
    "#ffac3e",
    "#ffd14c",
    "#fff178",
  ]),
});

const number = (key, label, min, max, step, help) => ({
  key,
  label,
  type: "number",
  min,
  max,
  step,
  ...(help ? { help } : {}),
});
const boolean = (key, label, help) => ({
  key,
  label,
  type: "boolean",
  ...(help ? { help } : {}),
});

export const SETTING_GROUPS = [
  {
    title: "Scene",
    fields: [
      number("initialCells", "Starting cells", 1, 80, 1, "Starting population in normal mode; cells per faction in faction mode. Changing this starts a new faction round. The population limit rises when needed; the total stays at or below 400."),
      { ...boolean("factionMode", "Faction mode"), hidden: true },
      number(
        "factionCount",
        "Number of factions",
        2,
        8,
        1,
        "Each faction starts with the Starting cells count. Changing the number of factions starts a new round while faction mode is enabled. Use the crossed swords below the scene to switch modes.",
      ),
      number("startLevel", "Starting level", 1, 10, 1),
      number(
        "maxCells",
        "Population limit",
        2,
        MAX_POPULATION,
        1,
        "Limits population and keeps long sessions responsive. Mating pauses at the limit and resumes when a slot opens. Faction mode reserves room for the configured starting cells in every faction, up to 400 total.",
      ),
      boolean(
        "autoRestart",
        "Renew lonely scenes",
        "In normal mode, start a fresh scene after fewer than two cells remain. Faction rounds always renew after one faction remains, or one faction has a breeding population and every rival has at most one cell.",
      ),
      number("restartDelay", "Scene renewal delay (s)", 1, 120, 1),
    ],
  },
  {
    title: "Environment",
    fields: [
      number(
        "minimumWalkableDesktop",
        "Minimum walkable area on desktop (%)",
        50,
        100,
        1,
        "Minimum geometric free area between islands and shores. Islands stay small and separated; together they never exceed 20% of the full desktop playground. A fresh random layout appears with each new scene; 100% removes all terrain.",
      ),
      number(
        "minimumWalkableMobile",
        "Minimum walkable area on mobile (%)",
        50,
        100,
        1,
        "Used on phones and tablets. Islands stay compact on rotation and together never exceed 10% of the full mobile playground, even at a lower free-area setting. Changing the active minimum regenerates the layout; resizing a desktop window keeps the desktop setting.",
      ),
      number("islandOpacity", "Island opacity", 0.2, 1, 0.05),
      { key: "islandColor", label: "Island color", type: "color" },
      number("walkableInnerShadow", "Walkable interior shadow", 0, 0.6, 0.01,
        "Progressively darkens walkable interiors toward their centers, leaving shore edges clear. Applies to built-in graphics and mods; 0 disables it."),
      number("terrainInnerShadow", "Terrain interior shadow", 0, 0.6, 0.01,
        "Progressively darkens unwalkable interiors toward their centers, instead of darkening their borders. Applies to built-in graphics and mods; 0 disables it."),
      number("sceneGradient", "Diagonal scene gradient", 0, 1, 0.01,
        "Strength of a subtle diagonal warm-to-cool exposure and color overlay across the scene. The two tint controls change its colors; 0 disables it."),
      { key: "sceneGradientLightColor", label: "Gradient light tint", type: "color" },
      { key: "sceneGradientDarkColor", label: "Gradient dark tint", type: "color" },
    ],
  },
  {
    title: "Movement & boundaries",
    fields: [
      number("baseSpeed", "Level 1 speed (px/s)", 5, 200, 1),
      number(
        "speedDecay",
        "Speed per level",
        0.5,
        1,
        0.01,
        "Each level multiplies speed by this factor.",
      ),
      number("turnRate", "Turning response", 0.3, 8, 0.1,
        "Response to targets, threats and borders. Free-swimming variation keeps its selected width rather than growing with turning response."),
      number(
        "orientationDecay",
        "Turning ability per level",
        0.5,
        1,
        0.01,
        "Each level multiplies wandering width and turning response by this factor. Lower values give high-level cells narrower turns.",
      ),
      number("wanderStrength", "Wandering width (rad)", 0, 3, 0.05,
        "Small, bounded heading variation while swimming forward. The default is 0.15; higher-level cells vary less."),
      number("wanderFrequency", "Wandering frequency", 0.1, 4, 0.1,
        "How quickly the variation changes. Slower variation does not make its turns wider."),
      boolean(
        "accelerationEnabled",
        "Random acceleration bursts",
        "Smooth bursts help escape, pursuit and mating approaches, with occasional spontaneous bursts. Disabling prevents new bursts; active bursts finish smoothly.",
      ),
      number(
        "accelerationCooldown",
        "Acceleration cooldown (s)",
        0,
        180,
        1,
        "Scene seconds after a burst ends. Pause and playback affect this timer.",
      ),
      number(
        "accelerationDuration",
        "Typical burst duration (s)",
        0.5,
        10,
        0.1,
        "The full acceleration/deceleration cycle. Each burst varies this duration by up to 25%.",
      ),
      number(
        "accelerationMultiplier",
        "Maximum burst speed (×)",
        1,
        3,
        0.1,
        "Peak multiplier of normal swimming speed. Strength varies randomly; close-approach steering still brakes for contact.",
      ),
      number("boundaryDistance", "Border pushing distance (px)", 0, 500, 5),
      number("boundaryStrength", "Border pushing strength", 0, 12, 0.1),
    ],
  },
  {
    title: "Life & encounters",
    fields: [
      number(
        "reproductionCooldown",
        "Reproduction cooldown (s)",
        0.5,
        60,
        0.5,
        "Applies to each parent with every partner, and to both outcomes of the level 6–9 fight-or-reproduce choice. Failed partners turn away; they can try again when both cooldowns expire, without needing to break contact. Measured in scene seconds; at the default 1× pace, 5 scene seconds lasts 1 real second.",
      ),
      number(
        "birthChance",
        "Level 1 birth probability",
        0,
        1,
        0.01,
        "When reproduction is chosen, success loses 5 percentage points per level: defaults are 50% at level 1, 45% at level 2, down to 10% at level 9. Equal-level peers instead fight with 20% probability at level 6, 40% at 7, 60% at 8, 80% at 9 and 100% at 10, including within a faction. Level 10 never reproduces. Mixed-level faction allies first choose their newborn near the parents' midpoint, then use that child's level for the success chance.",
      ),
      number("upgradeChance", "Newborn upgrade probability", 0, 1, 0.01,
        "Applies when both parents have the same level. Mixed-level faction parents instead produce a newborn at their midpoint, choosing either nearest level equally when needed."),
      number(
        "newbornMaturityPeriod",
        "Newborn maturity period (s)",
        0,
        60,
        0.5,
        "Newborns cannot attack, counter-kill or reproduce before this age, but remain vulnerable to older cells. Measured in scene seconds, independently of reproduction cooldown. Live edits apply to each newborn's current age.",
      ),
      number(
        "combatFailChance",
        "Combat failure probability",
        0,
        1,
        0.01,
        "Base lower-level victory chance at adjacent unequal levels, falling to one tenth at a gap of 9. Each XP adds 2 percentage points to the lower-level cell's chance, capped at 100%. Equal-level duels keep an even chance of winning.",
      ),
      number(
        "downgradeChance",
        "Defeated cell downgrade probability",
        0,
        1,
        0.01,
        "A defeated level 1 cell dies. Other defeated cells may lose one level.",
      ),
      number("corpseDuration", "Corpse visibility (s)", 0, 60, 0.5),
    ],
  },
  {
    title: "Vision & memory",
    fields: [
      number("visionDistance", "Level 1 vision (px)", 20, 1500, 10),
      number("visionDecay", "Vision per level", 0.5, 1, 0.01),
      number("memoryDuration", "Memory fading time (s)", 1, 120, 1),
      number("memoryStrength", "Memory steering influence", 0, 1, 0.05),
      number("memorySampleInterval", "Observation interval (s)", 0.1, 2, 0.1),
      number("maxMemory", "Memory marks per group", 20, 600, 10,
        "One shared history per level, or per faction in faction mode. The limit includes all fading trails in that group."),
    ],
  },
  {
    title: "Graphical mods", kind: "mods", fields: [],
  },
  {
    title: "Appearance",
    fields: [
      {
        key: "colorMode", label: "Color mode", type: "select",
        options: [{ value: "dark", label: "Dark" }, { value: "light", label: "Light" }],
        help: "A quiet night or warm daylight. Each mode keeps its own background, terrain and cell colors; the color controls edit the active mode.",
      },
      {
        key: "qualityMode",
        label: "Performance quality",
        type: "select",
        options: [
          { value: "auto", label: "Auto" },
          { value: "high", label: "High" },
          { value: "medium", label: "Medium" },
          { value: "low", label: "Low" },
        ],
        help: "Auto adjusts visual detail and resolution to keep motion smooth. Life rules stay the same.",
      },
      number("baseRadius", "Level 1 radius (px)", 2, 24, 0.5),
      number("radiusGrowth", "Radius per level", 1, 1.4, 0.01),
      number("radiusVariation", "Cell size variation", 0, 0.9, 0.01,
        "Sets how far a cell can vary from its level’s standard size. Each cell starts at a random size and grows slightly after each kill, within this range."),
      { ...number("tailLength", "Starting tail length", 0, 120, 1), help: "Length scales with the cell’s radius, independently of its swimming speed." },
      { ...number("tailPerMeal", "Tail growth per meal", 0, 60, 1), help: "Each meal adds the same body-relative length." },
      { ...number("maxTailLength", "Maximum tail length", 0, 360, 1), help: "Caps body-relative length and stored history." },
      number("tailWidth", "Tail thickness", 0.1, 2, 0.05),
      number("tailOpacity", "Tail opacity", 0, 1, 0.05),
      number("cellOpacity", "Cell opacity", 0.1, 1, 0.05),
      number("glowIntensity", "Glow intensity", 0, 1, 0.05,
        "Opacity of the light around cells and tails. Cell opacity and Tail opacity control their solid parts separately."),
      number("glowRadius", "Glow radius", 0, 40, 1,
        "Spread of the light around cells and tails, in pixels. Glow intensity controls its opacity."),
      boolean("showLifeAnimations", "Cell life animations",
        "Brief growth and shaking on birth, with a directional burst of fragments on death."),
      number("birthAnimationDuration", "Birth animation duration (s)", 0.1, MAX_LIFE_ANIMATION_DURATION, 0.1,
        "Growth and a shake that settles as the cell appears. Measured in scene seconds; the default 1 second lasts about 0.2 real seconds at normal speed."),
      number("deathAnimationDuration", "Death animation duration (s)", 0.1, MAX_LIFE_ANIMATION_DURATION, 0.1,
        "A short burst following the cell's last heading. Measured in scene seconds; the default 0.8 seconds lasts about 0.16 real seconds at normal speed."),
      boolean(
        "showCellBlobs",
        "Group nearby cells",
        "Nearby cells of the same level join visually with a soft membrane. Life rules and collisions stay separate.",
      ),
      boolean(
        "showBirthEchoes",
        "Show birth echoes",
        "Successful births leave a fading echo where the parents touched. Colors follow the parents' and newborn's editable level palette.",
      ),
      number(
        "birthEchoDuration",
        "Birth echo duration (s)",
        0.5,
        20,
        0.5,
        "Scene seconds, so echoes freeze while paused. The default 5 scene seconds lasts 1 real second at normal 1× playback.",
      ),
      number("birthEchoOpacity", "Birth echo opacity", 0, 1, 0.05),
      number(
        "birthEchoSize",
        "Birth echo size (×)",
        2,
        10,
        0.5,
        "Expansion multiplier of the echo's starting radius.",
      ),
      number("gridOpacity", "Grid opacity", 0, 0.3, 0.005),
      number("vignette", "Vignette", 0, 0.9, 0.05),
      number("renderScale", "Render resolution", 0.5, 2, 0.25),
      boolean(
        "showNames",
        "Show cell names",
        "Optional captions include each cell's level and XP counter.",
      ),
      { key: "backgroundColor", label: "Background", type: "color" },
      { key: "levelColors", label: "Level colors", type: "colors" },
      { key: "factionColors", label: "Faction colors", type: "colors" },
      { key: "lightBackgroundColor", type: "color", hidden: true },
      { key: "lightIslandColor", type: "color", hidden: true },
      { key: "lightLevelColors", type: "colors", hidden: true },
      { key: "lightFactionColors", type: "colors", hidden: true },
    ],
  },
];

const colorPattern = /^#[\da-f]{6}$/i;
const integers = new Set([
  "initialCells",
  "factionCount",
  "startLevel",
  "maxCells",
  "maxMemory",
  "tailLength",
  "tailPerMeal",
  "maxTailLength",
  "minimumWalkableDesktop",
  "minimumWalkableMobile",
]);

/** Device class stays independent of viewport size, including desktop resizing. */
export function isMobileEnvironment({
  native = "",
  userAgent = "",
  userAgentMobile = false,
  maxTouchPoints = 0,
  coarsePointer = false,
} = {}) {
  return (
    native === "android" ||
    userAgentMobile === true ||
    /Android|iPhone|iPad|iPod|IEMobile|Opera Mini|Mobile/i.test(userAgent) ||
    (coarsePointer === true && maxTouchPoints > 0)
  );
}

/** Validate settings and fill in missing values for the device class. */
export function normalizeSettings(input = {}, { mobile = false } = {}) {
  const source = input && typeof input === "object" ? input : {};
  const isFiniteNumber = (value) =>
    typeof value === "number" && Number.isFinite(value);
  // Migrate earlier saved settings without keeping the retired key in exports.
  const maturityPeriod = isFiniteNumber(source.newbornMaturityPeriod)
    ? source.newbornMaturityPeriod
    : source.newbornKillDelay;
  // The retired glow setting controlled spread. Keep that appearance while
  // allowing halo opacity to be tuned separately; explicit canonical zero wins.
  const glowRadius = isFiniteNumber(source.glowRadius)
    ? source.glowRadius
    : source.glow;
  // The former default was persisted alongside every settings edit. Migrate
  // that exact legacy value once, while retaining other custom probabilities.
  const birthChance = source.reproductionProbabilityVersion === 1 || source.birthChance !== 0.8
    ? source.birthChance
    : DEFAULT_SETTINGS.birthChance;
  // Prior settings edits persisted the old factory wandering value too. Move
  // that exact legacy default once; preserve custom and already-versioned values.
  const wanderStrength = !(isFiniteNumber(source.wanderingVersion) && source.wanderingVersion >= 1) && source.wanderStrength === 0.65
    ? DEFAULT_SETTINGS.wanderStrength
    : source.wanderStrength;
  const result = {
    ...DEFAULT_SETTINGS,
    baseRadius: mobile ? MOBILE_BASE_RADIUS : DEFAULT_SETTINGS.baseRadius,
    glowIntensity: isFiniteNumber(source.glow) && !isFiniteNumber(source.glowRadius)
      ? 1
      : DEFAULT_SETTINGS.glowIntensity,
    levelColors: [...DEFAULT_SETTINGS.levelColors],
    factionColors: [...DEFAULT_SETTINGS.factionColors],
    lightLevelColors: [...DEFAULT_SETTINGS.lightLevelColors],
    lightFactionColors: [...DEFAULT_SETTINGS.lightFactionColors],
  };
  for (const { fields } of SETTING_GROUPS) {
    for (const field of fields) {
      const value =
        field.key === "newbornMaturityPeriod"
          ? maturityPeriod
          : field.key === "glowRadius"
            ? glowRadius
            : field.key === "birthChance"
              ? birthChance
              : field.key === "wanderStrength"
                ? wanderStrength
                : source[field.key];
      if (
        field.type === "number" &&
        typeof value === "number" &&
        Number.isFinite(value)
      ) {
        const bounded = Math.max(field.min, Math.min(field.max, value));
        result[field.key] = integers.has(field.key)
          ? Math.round(bounded)
          : bounded;
      } else if (field.type === "boolean" && typeof value === "boolean") {
        result[field.key] = value;
      } else if (
        field.type === "color" &&
        typeof value === "string" &&
        colorPattern.test(value)
      ) {
        result[field.key] = value;
      } else if (
        field.type === "select" &&
        field.options.some((option) => option.value === value)
      ) {
        result[field.key] = value;
      }
    }
  }
  for (const key of ["levelColors", "factionColors", "lightLevelColors", "lightFactionColors"]) {
    if (!Array.isArray(source[key])) continue;
    result[key] = result[key].map((fallback, i) =>
      typeof source[key][i] === "string" && colorPattern.test(source[key][i])
        ? source[key][i]
        : fallback,
    );
  }
  if (result.factionMode) {
    result.initialCells = Math.min(result.initialCells, Math.floor(MAX_POPULATION / result.factionCount));
    result.maxCells = Math.max(result.maxCells, result.factionCount * result.initialCells);
  } else result.initialCells = Math.min(result.initialCells, result.maxCells);
  return result;
}

/** Apply the new balance once to settings already stored on a device. */
export function normalizeSavedSettings(input, options) {
  if (input?.balanceVersion === DEFAULT_SETTINGS.balanceVersion)
    return normalizeSettings(input, options);

  const settings = normalizeSettings({
    ...input,
    ...DEFAULT_BALANCE,
    baseRadius: options?.mobile ? MOBILE_BASE_RADIUS : DEFAULT_BALANCE.baseRadius,
  }, options);
  settings.maxCells = DEFAULT_BALANCE.maxCells;
  // Fit an existing faction setup within the new cap.
  if (settings.factionMode)
    settings.initialCells = Math.min(settings.initialCells, Math.floor(settings.maxCells / settings.factionCount));
  return settings;
}
