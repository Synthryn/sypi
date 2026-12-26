import { budgetOf, type Budget } from "@synthryn/sypi/sdk/host";

export interface Settings {
  readonly benchmark: string;
  readonly metric: string;
  readonly direction: "min" | "max";
  readonly maxIterations: number;
  readonly maxMinutes: number;
  /** Seconds one benchmark run may take. */
  readonly runTimeout: number;
  /** Run the benchmark under the person's command rules and sandbox. */
  readonly sandbox: boolean;
  /** Limits on the experiment's own model turns. */
  readonly budget: Budget;
}

const whole = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max
    ? value
    : fallback;

/** The profile's package settings, with the manifest's conservative defaults for what is missing or out of range. */
export function settingsOf(value: unknown): Settings {
  const c = value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const text = (key: string) => (typeof c[key] === "string" ? c[key].trim() : "");
  return {
    benchmark: text("benchmark"),
    metric: text("metric"),
    direction: c["direction"] === "max" ? "max" : "min",
    maxIterations: whole(c["maxIterations"], 1, 100, 10),
    maxMinutes: whole(c["maxMinutes"], 1, 720, 30),
    runTimeout: whole(c["runTimeout"], 1, 3600, 300),
    sandbox: c["sandbox"] !== false,
    budget: budgetOf(c),
  };
}
