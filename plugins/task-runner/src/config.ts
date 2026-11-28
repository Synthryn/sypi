export const SOURCES = ["package.json", "make", "just", "task", "cargo", "python", "mise"] as const;
export type Source = (typeof SOURCES)[number];
export const MANAGERS = ["auto", "npm", "pnpm", "yarn", "bun"] as const;
export type Manager = (typeof MANAGERS)[number];

/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  /** Whether the tools and the hook work at all. */
  readonly enabled: boolean;
  /** Task ids (`source:name`) or bare names shown first, as favourites. */
  readonly favorites: readonly string[];
  /** The sources looked at; the others are ignored. */
  readonly sources: readonly Source[];
  /** Folders searched for programs before the usual ones (the project's node_modules/.bin always is first). */
  readonly path: readonly string[];
  /** Which package manager runs package.json scripts; auto reads the lockfile. */
  readonly packageManager: Manager;
  /** Seconds tasks.run waits for a task before leaving it running in the background. */
  readonly waitSeconds: number;
  /** Seconds a task may run before it is stopped. */
  readonly timeoutSeconds: number;
  /** Bytes of each of stdout and stderr kept per task; the end is kept. */
  readonly outputBytes: number;
  /** Tasks running at once. */
  readonly maxRunning: number;
  /** Lines of the last output the panel draws. */
  readonly tailLines: number;
  /** Tasks listed per source in the panel. */
  readonly tasksShown: number;
  /** Whether the next model request is told about tasks that finished in the background. */
  readonly announceFinished: boolean;
  /** Whether running tasks are listed in the host's Jobs tray (and its job viewer) with their output. */
  readonly hostJobs: boolean;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  favorites: [],
  sources: SOURCES,
  packageManager: "auto",
  path: [],
  waitSeconds: 20,
  timeoutSeconds: 900,
  outputBytes: 12000,
  maxRunning: 4,
  tailLines: 12,
  tasksShown: 10,
  announceFinished: true,
  hostJobs: true,
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  waitSeconds: [1, 300],
  timeoutSeconds: [1, 3600],
  outputBytes: [1000, 24000],
  maxRunning: [1, 16],
  tailLines: [1, 60],
  tasksShown: [1, 40],
};
const FLAGS = ["enabled", "announceFinished", "hostJobs"] as const;

const fail = (why: string) => new Error(`Invalid task-runner configuration: ${why}`);

function words(value: unknown, key: string, allowed?: readonly string[]): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 64 ||
    value.some((item) => typeof item !== "string" || item === "" || item.length > 128)
  )
    throw fail(`${key} must be a list of up to 64 short strings`);
  const list = value as string[];
  const bad = allowed ? list.find((item) => !allowed.includes(item)) : undefined;
  if (bad !== undefined) throw fail(`${key} has unknown ${bad}`);
  return list;
}

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known = [
    ...Object.keys(RANGES),
    ...FLAGS,
    "favorites",
    "sources",
    "packageManager",
    "path",
  ];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES)) {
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
  if (input["favorites"] !== undefined) out["favorites"] = words(input["favorites"], "favorites");
  if (input["sources"] !== undefined) out["sources"] = words(input["sources"], "sources", SOURCES);
  if (input["path"] !== undefined) {
    const path = words(input["path"], "path");
    if (path.some((entry) => !entry.startsWith("/") && !/^[A-Za-z]:[\\/]/u.test(entry)))
      throw fail("path entries must be absolute folders");
    out["path"] = path;
  }
  const manager = input["packageManager"];
  if (manager !== undefined) {
    if (typeof manager !== "string" || !(MANAGERS as readonly string[]).includes(manager))
      throw fail(`packageManager must be one of ${MANAGERS.join(", ")}`);
    out["packageManager"] = manager;
  }
  return out as unknown as Configuration;
}
