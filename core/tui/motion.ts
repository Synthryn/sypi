/**
 * sypi-core/tui/motion — whether a surface may animate right now, how fast, and
 * for how long.
 *
 * Three conditions, all required. The user's level has to allow it, the surface
 * has to be one where movement means something, and the animation has to be
 * registered: every animation the product runs is a row in {@link MOTION_SPECS}
 * with its own frame budget and reason. An unregistered animation has no budget
 * and no way to be switched off, which is how a terminal ends up repainting
 * while someone is trying to copy out of it.
 *
 * Frame budgets are milliseconds between repaints, not a target frame rate. A
 * terminal frame is a full redraw over a stream, so a slow link turns a
 * generous budget into visible tearing — `reduced` stretches every period as
 * well as dropping the decorative rows.
 */

/** How much motion the user wants. */
export type MotionLevel = "full" | "reduced" | "none";

export const DEFAULT_MOTION_LEVEL: MotionLevel = "full";

/**
 * What an animation is for. `essential` carries meaning a still frame cannot —
 * a spinner saying work is live. `decorative` is polish, and is the first thing
 * a reduced setting drops. `signature` is the one deliberately elaborate
 * moment; {@link MOTION_SPECS} admits exactly one of them.
 */
export type MotionIntensity = "essential" | "decorative" | "signature";

/**
 * What the surface is doing to the user. `settled` is being read — a finished
 * transcript entry. `live` is reporting work in flight. `operated` is being
 * driven, and is the only one that may carry motion the work itself did not
 * cause.
 */
export type MotionSurface = "settled" | "live" | "operated";

/** Environment overrides, checked before the profile. */
const MOTION_ENV = "SYPI_MOTION";
const NO_MOTION_ENV = "NO_MOTION";

/** Coerce an untrusted level string, or undefined when it names no level. */
export function parseMotionLevel(raw: unknown): MotionLevel | undefined {
  return raw === "full" || raw === "reduced" || raw === "none" ? raw : undefined;
}

/**
 * The level in force: `NO_MOTION` (set to anything non-empty) wins, then
 * `SYPI_MOTION`, then the profile's value, then the default.
 */
export function motionLevel(
  configured: unknown,
  env: Readonly<Record<string, string | undefined>> = process.env,
): MotionLevel {
  const off = env[NO_MOTION_ENV];
  if (off !== undefined && off !== "" && off !== "0") return "none";
  return parseMotionLevel(env[MOTION_ENV]) ?? parseMotionLevel(configured) ?? DEFAULT_MOTION_LEVEL;
}

/** Intensities each level admits, on a surface that allows motion at all. */
const ADMITTED: Readonly<Record<MotionLevel, ReadonlySet<MotionIntensity>>> = {
  full: new Set<MotionIntensity>(["essential", "decorative", "signature"]),
  reduced: new Set<MotionIntensity>(["essential"]),
  none: new Set<MotionIntensity>(),
};

/** Intensities each surface admits, before the level narrows them further. */
const CARRIED: Readonly<Record<MotionSurface, ReadonlySet<MotionIntensity>>> = {
  settled: new Set<MotionIntensity>(),
  live: new Set<MotionIntensity>(["essential"]),
  operated: new Set<MotionIntensity>(["essential", "decorative", "signature"]),
};

/**
 * Whether a surface may run this animation. A settled surface never moves; a
 * live one moves only to say work is still happening; everything beyond that
 * needs the user's hands on it.
 */
export function motionAllowed(
  level: MotionLevel,
  intensity: MotionIntensity,
  surface: MotionSurface,
): boolean {
  return CARRIED[surface].has(intensity) && ADMITTED[level].has(intensity);
}

/** Milliseconds a level multiplies a spec's period by. */
const PERIOD_SCALE: Readonly<Record<MotionLevel, number>> = { full: 1, reduced: 4, none: 0 };

/** One animation the product is allowed to run. */
export interface MotionSpec {
  /** Stable id, lowercase and domain-prefixed like every other user-facing name. */
  readonly id: string;
  readonly intensity: MotionIntensity;
  /** Milliseconds between repaints at `full`; a reduced level stretches it. */
  readonly periodMs: number;
  /** Total run time, or `sustained` for one that runs as long as its work does. */
  readonly durationMs: number | "sustained";
  /** What the movement says that a still frame cannot. */
  readonly reason: string;
}

/** The live indicator's mark, turning for exactly as long as work is running. */
export const ACTIVITY_MOTION: MotionSpec = {
  id: "activity",
  intensity: "essential",
  periodMs: 120,
  durationMs: "sustained",
  reason: "a stopped mark and a live one look identical without it",
};

/** The first-run reveal — the one showpiece, and the only `signature` row. */
export const INTRO_MOTION: MotionSpec = {
  id: "intro",
  intensity: "signature",
  periodMs: 60,
  durationMs: 1_200,
  reason: "first run introduces the product once, and gets to be memorable",
};

/**
 * Every animation this product runs. Adding a row is the whole approval
 * process: it forces a stated reason, a frame budget, and a still form, and the
 * suite refuses a second `signature`.
 */
export const MOTION_SPECS: readonly MotionSpec[] = [ACTIVITY_MOTION, INTRO_MOTION];

/** The registered spec for `id`, or undefined when nothing declares it. */
export function motionSpec(id: string): MotionSpec | undefined {
  return MOTION_SPECS.find((spec) => spec.id === id);
}

/** The one signature moment. Undefined only if the registry were emptied. */
export function signatureMotion(): MotionSpec | undefined {
  return MOTION_SPECS.find((spec) => spec.intensity === "signature");
}

/**
 * Milliseconds between repaints for `spec` at `level`, or 0 when it must not
 * animate — a caller schedules nothing on a zero period rather than polling.
 */
export function motionPeriodMs(
  spec: MotionSpec,
  level: MotionLevel,
  surface: MotionSurface,
): number {
  if (!motionAllowed(level, spec.intensity, surface)) return 0;
  return spec.periodMs * PERIOD_SCALE[level];
}

/**
 * The frame `elapsedMs` lands on, given the number of frames the animation has.
 * A sustained animation wraps; a finite one holds its last frame, so the still
 * form and the finished form are the same lines.
 */
export function motionFrame(spec: MotionSpec, elapsedMs: number, frames: number): number {
  const count = Math.max(1, Math.floor(frames));
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  const step = Math.floor(elapsedMs / Math.max(1, spec.periodMs));
  if (spec.durationMs === "sustained") return step % count;
  return Math.min(count - 1, step);
}
