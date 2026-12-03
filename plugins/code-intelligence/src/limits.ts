import { PRESETS } from "./presets.ts";

export interface Limits {
  maxFiles: number;
  maxMatches: number;
  requestTimeoutSeconds: number;
  maxFileBytes: number;
  snippetLines: number;
  diagnosticsMaxFiles: number;
  outlineMaxSymbols: number;
  repoMapBudget: number;
  /** Opt-in: add a map of the workspace's top symbols to each request. */
  repoMap: boolean;
  /** Language ids whose ready-made server preset the user enabled. */
  serverPresets: string[];
}
export const DEFAULT_LIMITS: Limits = {
  maxFiles: 50,
  maxMatches: 500,
  requestTimeoutSeconds: 15,
  maxFileBytes: 1024 * 1024,
  snippetLines: 10,
  diagnosticsMaxFiles: 10,
  outlineMaxSymbols: 100,
  repoMapBudget: 1000,
  repoMap: false,
  serverPresets: [],
};
const RANGES = {
  maxFiles: [1, 100],
  maxMatches: [1, 2000],
  requestTimeoutSeconds: [1, 120],
  maxFileBytes: [65536, 8388608],
  snippetLines: [0, 50],
  diagnosticsMaxFiles: [1, 20],
  outlineMaxSymbols: [1, 200],
  repoMapBudget: [200, 8000],
} as const;
type Ranged = keyof typeof RANGES;

/** The package settings that bound the tools; an absent one keeps its default. */
export function limitsOf(value: unknown): Limits {
  const given = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const limits = { ...DEFAULT_LIMITS };
  for (const key of Object.keys(RANGES) as Ranged[]) {
    const item = given[key];
    if (item === undefined) continue;
    const [min, max] = RANGES[key];
    if (typeof item !== "number" || !Number.isSafeInteger(item) || item < min || item > max)
      throw new Error(`${key} must be a whole number from ${min} to ${max}`);
    limits[key] = item;
  }
  if (given["repoMap"] !== undefined) {
    if (typeof given["repoMap"] !== "boolean") throw new Error("repoMap must be on or off");
    limits.repoMap = given["repoMap"];
  }
  const presets = given["serverPresets"];
  if (presets !== undefined) {
    if (typeof presets !== "string")
      throw new Error("serverPresets must be a comma-separated list");
    limits.serverPresets = presets
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
    const unknown = limits.serverPresets.find((name) => !(name in PRESETS));
    if (unknown !== undefined)
      throw new Error(
        `serverPresets: unknown preset "${unknown}"; use ${Object.keys(PRESETS).join(", ")}`,
      );
  }
  return limits;
}
