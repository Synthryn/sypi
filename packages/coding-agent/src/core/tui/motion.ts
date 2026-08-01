export type MotionLevel = "full" | "reduced" | "none";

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

export const ONBOARDING_MOTION: MotionSpec = {
	id: "onboarding.intro",
	intensity: "signature",
	surface: "operated",
	periodMs: 80,
	durationMs: 800,
	reason: "first run introduces sypi once without delaying input",
	still: "sypi",
};

export function parseMotionLevel(value: unknown): MotionLevel | undefined {
	return value === "full" || value === "reduced" || value === "none" ? value : undefined;
}

export function resolveMotionLevel(
	configured: unknown,
	environment: Readonly<Record<string, string | undefined>> = process.env,
): MotionLevel {
	const noMotion = environment["NO_MOTION"];
	if (noMotion !== undefined && noMotion !== "" && noMotion !== "0") return "none";
	return parseMotionLevel(environment["SYPI_MOTION"]) ?? parseMotionLevel(configured) ?? "full";
}

export function motionPeriod(spec: MotionSpec, level: MotionLevel): number {
	if (level === "none") return 0;
	if (level === "reduced" && spec.intensity !== "essential") return 0;
	return level === "reduced" ? spec.periodMs * 4 : spec.periodMs;
}

export function motionFrame(spec: MotionSpec, elapsedMs: number, frameCount: number): number {
	const count = Math.max(1, Math.floor(frameCount));
	if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
	const frame = Math.floor(elapsedMs / Math.max(1, spec.periodMs));
	return spec.durationMs === "sustained" ? frame % count : Math.min(count - 1, frame);
}
