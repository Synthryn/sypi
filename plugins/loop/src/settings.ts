import { budgetOf } from "@synthryn/sypi/sdk/host";

type Between = "continue" | "repeat" | "confirm";

export interface Settings {
  readonly usageBudget: number;
  readonly maxCostUsd: number;
  readonly maxRuns: number;
  readonly maxMinutes: number;
  /** Seconds the check command may run before it counts as not passing. */
  readonly conditionTimeout: number;
  readonly checkCommand: string;
  readonly between: Between;
  /** Compact the chat before each next run, so a long loop does not fill the context. */
  readonly compactBetween: boolean;
  /** With an interval: wait twice as long after each run whose answer did not change, up to the cap. */
  readonly slowdown: boolean;
  readonly maxIntervalMinutes: number;
  readonly ratchetEnabled: boolean;
  readonly ratchetCommand: string;
  readonly ratchetDirection: "lower" | "higher";
  readonly ratchetMaxIterations: number;
  readonly ratchetTimeout: number;
}

const whole = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max
    ? value
    : fallback;

/** The profile's package settings, with the manifest's defaults for what is missing or out of range. */
export function settingsOf(value: unknown): Settings {
  const c = value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const between = c["between"];
  return {
    ...budgetOf(c),
    maxRuns: whole(c["maxRuns"], 1, 200, 10),
    maxMinutes: whole(c["maxMinutes"], 1, 720, 60),
    conditionTimeout: whole(c["conditionTimeout"], 1, 600, 60),
    checkCommand: typeof c["checkCommand"] === "string" ? c["checkCommand"].trim() : "",
    ratchetEnabled: c["ratchetEnabled"] === true,
    ratchetCommand: typeof c["ratchetCommand"] === "string" ? c["ratchetCommand"].trim() : "",
    ratchetDirection: c["ratchetDirection"] === "higher" ? "higher" : "lower",
    ratchetMaxIterations: whole(c["ratchetMaxIterations"], 1, 100, 20),
    ratchetTimeout: whole(c["ratchetTimeout"], 1, 1800, 300),
    compactBetween: c["compactBetween"] === true,
    slowdown: c["slowdown"] !== false,
    maxIntervalMinutes: whole(c["maxIntervalMinutes"], 1, 1440, 60),
    between: between === "repeat" || between === "confirm" ? between : "continue",
  };
}
