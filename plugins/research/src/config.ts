/** Package settings (Settings > Plugins tab > Package settings > Deep research settings); every field is optional. */
export interface Configuration {
  /** Whether research.report and /research work at all. */
  readonly enabled: boolean;
  /** Rounds of research: after each one the planner may ask follow-up questions. */
  readonly depth: number;
  /** Sub-questions researched per round, in parallel. */
  readonly breadth: number;
  /** Sources kept in a report; later new ones are dropped, and so are the citations to them. */
  readonly maxSources: number;
  /** The child role that researches one sub-question with the search and fetch tools. */
  readonly researcherRole: string;
  /** The child role that plans, asks follow-ups and writes the summary (the researcher role when not offered). */
  readonly plannerRole: string;
  /** Seconds a whole research may take; running children are stopped, finished work is reported. */
  readonly budgetSeconds: number;
  /** Whether a child writes a cited summary on top of the per-question findings. */
  readonly writeSummary: boolean;
  /** Whether research is refused up front when the web tools are not installed and bound to the researcher role. */
  readonly requireWebTools: boolean;
  /** The installed tool the researcher role searches the web with. */
  readonly searchTool: string;
  /** The installed tool the researcher role reads pages with. */
  readonly fetchTool: string;
  /** Whether a research shows in the host's Jobs tray (with a stop button). */
  readonly hostJobs: boolean;
  /** Whether the finished report is also saved to the package's data folder. */
  readonly saveReports: boolean;
  /** Characters of the report the tool hands back to the model (the saved file has all of it). */
  readonly resultChars: number;
  /** Characters of the report the panel draws. */
  readonly panelChars: number;
  /** Sources listed in the panel's table. */
  readonly sourcesShown: number;
  /** Saved reports listed in the panel. */
  readonly reportsShown: number;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  depth: 2,
  breadth: 4,
  maxSources: 20,
  researcherRole: "researcher",
  plannerRole: "planner",
  budgetSeconds: 600,
  writeSummary: true,
  requireWebTools: true,
  searchTool: "web.search",
  fetchTool: "web.fetch",
  hostJobs: true,
  saveReports: true,
  resultChars: 12000,
  panelChars: 3000,
  sourcesShown: 20,
  reportsShown: 5,
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const NUMBERS: Readonly<Record<NumberKey, readonly [number, number]>> = {
  depth: [1, 3],
  breadth: [1, 8],
  maxSources: [3, 60],
  budgetSeconds: [30, 1800],
  resultChars: [1000, 24000],
  panelChars: [500, 8000],
  sourcesShown: [1, 60],
  reportsShown: [0, 12],
};
const FLAGS = ["enabled", "writeSummary", "requireWebTools", "hostJobs", "saveReports"] as const;
const TEXTS = {
  researcherRole: [1, 128],
  plannerRole: [1, 128],
  searchTool: [1, 128],
  fetchTool: [1, 128],
} as const satisfies Partial<Record<keyof Configuration, readonly [number, number]>>;

const fail = (why: string) => new Error(`Invalid research configuration: ${why}`);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!(key in DEFAULTS)) throw fail(`unknown ${key}`);
  const out = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(NUMBERS) as [
    NumberKey,
    readonly [number, number],
  ][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      throw fail(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  for (const key of FLAGS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    out[key] = given;
  }
  for (const [key, [min, max]] of Object.entries(TEXTS) as [
    keyof typeof TEXTS,
    readonly [number, number],
  ][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.trim().length < min || given.length > max)
      throw fail(`${key} must be text of ${min} to ${max} characters`);
    out[key] = given.trim();
  }
  return out;
}
