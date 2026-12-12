/** Playback labels retain the requested slow presets; 1x is the former 5x pace. */
export const DEFAULT_MOBILE_PLAYBACK_SPEED = 0.5;
export function defaultPlaybackSpeed(mobile = false) {
  return mobile ? DEFAULT_MOBILE_PLAYBACK_SPEED : 1;
}
export const PLAYBACK_SPEEDS = Object.freeze([
  0.1,
  0.25,
  0.5,
  0.75,
  ...Array.from({ length: 20 }, (_, index) => index + 1),
]);
const SLOW_LABELS = [0, 0.1, 0.25, 0.5, 0.75, 1];
export const PLAYBACK_MAPPING = Object.freeze({
  version: 3,
  normalSceneSecondsPerWallSecond: 5,
  slowLabels: Object.freeze([0.1, 0.25, 0.5, 0.75]),
  slowSceneRates: Object.freeze([1, 2, 3, 4]),
  fastSceneRateOffset: 4,
  fastRule: "Labels 1 through 20 add four to obtain scene seconds per wall second",
  achievedSpeedUnits: "Normalized playback label",
  achievedSceneRateUnits: "Scene seconds per wall second",
});
export const PHYSICS_STEP_SECONDS = 1 / 60;
export const MAX_PHYSICS_STEPS = 120;

export function normalizePlaybackSpeed(value = 1) {
  if (!Number.isFinite(value)) return 1;
  if (Number.isInteger(value) && value >= 1 && value <= 20) return value;
  if (value <= PLAYBACK_SPEEDS[0]) return PLAYBACK_SPEEDS[0];
  if (value >= PLAYBACK_SPEEDS.at(-1)) return PLAYBACK_SPEEDS.at(-1);
  let nearest = PLAYBACK_SPEEDS[0];
  for (const candidate of PLAYBACK_SPEEDS)
    if (Math.abs(candidate - value) < Math.abs(nearest - value))
      nearest = candidate;
  return nearest;
}

/** Scene seconds per wall second; all physics and life timers use scene time. */
export function playbackRate(value = 1) {
  const speed = normalizePlaybackSpeed(value);
  return speed >= 1 ? speed + 4 : SLOW_LABELS.indexOf(speed);
}

/** Continuous inverse for truthful measured speed, including overloaded frames. */
export function playbackSpeedFromRate(rate) {
  if (!Number.isFinite(rate) || rate <= 0) return 0;
  if (rate >= 5) return rate - 4;
  const lower = Math.floor(rate);
  return (
    SLOW_LABELS[lower] +
    (SLOW_LABELS[lower + 1] - SLOW_LABELS[lower]) * (rate - lower)
  );
}

export function stepPlaybackSpeed(value, direction) {
  const index = PLAYBACK_SPEEDS.indexOf(normalizePlaybackSpeed(value));
  return PLAYBACK_SPEEDS[
    Math.max(
      0,
      Math.min(PLAYBACK_SPEEDS.length - 1, index + Math.sign(direction)),
    )
  ];
}

/** Drop unsimulated overload time instead of retaining an unbounded catch-up queue. */
export function accumulatePlaybackTime(currentSeconds, wallMs, speed) {
  const pending = Number.isFinite(currentSeconds)
    ? Math.max(0, currentSeconds)
    : 0;
  const wallSeconds = Number.isFinite(wallMs)
    ? Math.min(0.1, Math.max(0, wallMs) / 1000)
    : 0;
  return Math.min(
    pending + wallSeconds * playbackRate(speed),
    PHYSICS_STEP_SECONDS * MAX_PHYSICS_STEPS,
  );
}

/** One display-frame equivalent, including rates above step()'s 1s sleep cap. */
export function advancePlaybackFrame(simulation, speed) {
  const steps = playbackRate(speed);
  for (let step = 0; step < steps; step++)
    simulation.step(PHYSICS_STEP_SECONDS);
}
