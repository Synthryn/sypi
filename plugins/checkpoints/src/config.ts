/** Package settings (Settings > Plugins tab > Package settings > Checkpoints settings); every field is optional. */
export interface Configuration {
  /** Whether edits and writes are checkpointed at all. */
  readonly enabled: boolean;
  /** Turns kept per session; the oldest go first. */
  readonly maxTurns: number;
  /** Days a turn is kept; older turns and idle sessions are dropped. */
  readonly maxAgeDays: number;
  /** A file larger than this is not snapshotted (its change is listed but cannot be restored). */
  readonly maxFileBytes: number;
  /** Bytes of snapshots kept per session; the oldest turns go first. */
  readonly maxTotalBytes: number;
  /** Whether the first words of the prompt label a turn. */
  readonly rememberPrompts: boolean;
  /** Diff lines drawn per file in the panel. */
  readonly diffLines: number;
  /** Turns listed in the panel, newest first. */
  readonly turnsShown: number;
  /** Files listed per turn in the panel. */
  readonly filesShown: number;
  /** Whether the panel suggests git commands inside a repository. */
  readonly gitHint: boolean;
  /** Whether a card lists the files a turn changed once the turn ends. */
  readonly changesCard: boolean;
  /** Whether the status line shows the lines added and removed this session (+N -M). */
  readonly statusCount: boolean;
  /** Whether /undo also offers the turn's prompt back in the message box (rewinding always does). */
  readonly editPromptOnUndo: boolean;
  /** Inside a git repository, also catch files changed by commands the agent runs (opt-in: it hashes the working tree around each command). */
  readonly captureCommands: boolean;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  maxTurns: 50,
  maxAgeDays: 14,
  maxFileBytes: 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
  rememberPrompts: true,
  diffLines: 60,
  turnsShown: 8,
  filesShown: 12,
  gitHint: true,
  changesCard: true,
  statusCount: true,
  editPromptOnUndo: false,
  captureCommands: false,
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  maxTurns: [1, 500],
  maxAgeDays: [1, 365],
  maxFileBytes: [1024, 64 * 1024 * 1024],
  maxTotalBytes: [1024 * 1024, 2 * 1024 * 1024 * 1024],
  diffLines: [10, 400],
  turnsShown: [1, 20],
  filesShown: [1, 24],
};
const FLAGS = [
  "enabled",
  "rememberPrompts",
  "gitHint",
  "changesCard",
  "statusCount",
  "editPromptOnUndo",
  "captureCommands",
] as const;

const fail = (why: string) => new Error(`Invalid checkpoints configuration: ${why}`);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input))
    if (!(key in RANGES) && !(FLAGS as readonly string[]).includes(key))
      throw fail(`unknown ${key}`);
  const out = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES) as [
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
  return out;
}
