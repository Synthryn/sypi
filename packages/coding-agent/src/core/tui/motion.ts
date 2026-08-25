export type MotionLevel = "full" | "reduced" | "none";

export const DEFAULT_MOTION_LEVEL: MotionLevel = "full";

export type MotionIntensity = "essential" | "decorative" | "signature";

export type MotionSurface = "settled" | "live" | "operated";

export interface MotionSpec {
  readonly id: string;
  readonly intensity: MotionIntensity;
  readonly surface: MotionSurface;
  readonly periodMs: number;
  readonly durationMs: number | "sustained";
  readonly reason: string;
  readonly still: string;
}

export const ACTIVITY_MOTION: MotionSpec = {
  id: "activity",
  intensity: "essential",
  surface: "live",
  periodMs: 120,
  durationMs: "sustained",
  reason: "a stopped mark and a live one look identical without it",
  still: "",
};

export const ONBOARDING_MOTION: MotionSpec = {
  id: "onboarding.intro",
  intensity: "signature",
  surface: "operated",
  periodMs: 80,
  durationMs: 800,
  reason: "first run introduces sypi once without delaying input",
  still: "sypi",
};

export const ONBOARDING_SCENE_MOTION: MotionSpec = {
  id: "onboarding.scene",
  intensity: "decorative",
  surface: "operated",
  periodMs: 80,
  durationMs: 240,
  reason: "rare setup transitions get a small orientation cue without delaying input",
  still: "",
};

export const MOTION_SPECS: readonly MotionSpec[] = [
  ACTIVITY_MOTION,
  ONBOARDING_MOTION,
  ONBOARDING_SCENE_MOTION,
];

const ADMITTED: Readonly<Record<MotionLevel, ReadonlySet<MotionIntensity>>> = {
  full: new Set<MotionIntensity>(["essential", "decorative", "signature"]),
  reduced: new Set<MotionIntensity>(["essential"]),
  none: new Set<MotionIntensity>(),
};

const CARRIED: Readonly<Record<MotionSurface, ReadonlySet<MotionIntensity>>> = {
  settled: new Set<MotionIntensity>(),
  live: new Set<MotionIntensity>(["essential"]),
  operated: new Set<MotionIntensity>(["essential", "decorative", "signature"]),
};

export function parseMotionLevel(value: unknown): MotionLevel | undefined {
  return value === "full" || value === "reduced" || value === "none" ? value : undefined;
}

export function motionLevel(
  configured: unknown,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): MotionLevel {
  const noMotion = environment["NO_MOTION"];
  if (noMotion !== undefined && noMotion !== "" && noMotion !== "0") return "none";
  return (
    parseMotionLevel(environment["SYPI_MOTION"]) ??
    parseMotionLevel(configured) ??
    DEFAULT_MOTION_LEVEL
  );
}

export function motionAllowed(
  level: MotionLevel,
  intensity: MotionIntensity,
  surface: MotionSurface,
): boolean {
  return CARRIED[surface].has(intensity) && ADMITTED[level].has(intensity);
}

export function motionPeriodMs(
  spec: MotionSpec,
  level: MotionLevel,
  surface: MotionSurface,
): number {
  if (!motionAllowed(level, spec.intensity, surface)) return 0;
  return spec.periodMs * (level === "reduced" ? 4 : 1);
}

export function motionPeriod(spec: MotionSpec, level: MotionLevel): number {
  return motionPeriodMs(spec, level, spec.surface);
}

export function motionSpec(id: string): MotionSpec | undefined {
  return MOTION_SPECS.find((spec) => spec.id === id);
}

export function signatureMotion(): MotionSpec | undefined {
  return MOTION_SPECS.find((spec) => spec.intensity === "signature");
}

export function motionFrame(spec: MotionSpec, elapsedMs: number, frameCount: number): number {
  const count = Math.max(1, Math.floor(frameCount));
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  const frame = Math.floor(elapsedMs / Math.max(1, spec.periodMs));
  return spec.durationMs === "sustained" ? frame % count : Math.min(count - 1, frame);
}
