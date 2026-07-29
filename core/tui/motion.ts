/**
 * sypi-core/tui/motion — whether a surface may animate right now.
 *
 * Two conditions, both required. The user's level has to allow it, and the
 * surface has to be the one being operated: a surface the user is reading
 * rather than driving never moves under them. "Being operated" is a focus
 * fact, which is why this sits next to the focus model rather than inside a
 * theme.
 */

/** How much motion the user wants. */
export type MotionLevel = "full" | "reduced" | "none";

export const DEFAULT_MOTION_LEVEL: MotionLevel = "full";

/**
 * What an animation is for. `essential` carries meaning a still frame cannot —
 * a spinner saying work is live, a value counting to its new number.
 * `decorative` is polish, and is the first thing a reduced setting drops.
 */
export type MotionIntensity = "essential" | "decorative";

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

/**
 * Whether a surface may run this animation. `operated` is the focus answer:
 * true only while the surface owns input.
 */
export function motionAllowed(
  level: MotionLevel,
  intensity: MotionIntensity,
  operated: boolean,
): boolean {
  if (!operated || level === "none") return false;
  return level === "full" || intensity === "essential";
}
