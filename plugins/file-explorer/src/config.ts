export const SORTS = ["name", "modified", "size"] as const;
export type Sort = (typeof SORTS)[number];
export const MARKER_STYLES = ["letters", "symbols"] as const;
export type MarkerStyle = (typeof MARKER_STYLES)[number];
export const FILE_ACTIONS = ["attach", "edit", "copy", "preview"] as const;
export type FileAction = (typeof FILE_ACTIONS)[number];

/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  /** Whether the panel and the change tracking work at all. */
  readonly enabled: boolean;
  /** Whether names starting with a dot are listed. */
  readonly showHidden: boolean;
  /** Whether what git ignores is left out (inside a git repository). */
  readonly respectGitignore: boolean;
  /** Names or paths never listed: `*` and `?` match inside a name, `**` across folders. */
  readonly ignore: readonly string[];
  readonly sort: Sort;
  /** Whether folders come before files. */
  readonly foldersFirst: boolean;
  /** How deep folders open (the workspace's own entries are depth 0). */
  readonly maxDepth: number;
  /** Entries listed per folder; a larger folder shows the first ones and says how many are left. */
  readonly maxEntries: number;
  /** Rows of the tree drawn at once; the rest are paged. */
  readonly rowsShown: number;
  /** Whether git status markers are drawn. */
  readonly markers: boolean;
  readonly markerStyle: MarkerStyle;
  /** Whether files the agent changed recently are marked. */
  readonly highlightAgent: boolean;
  /** Minutes a change by the agent stays marked. */
  readonly recentMinutes: number;
  readonly agentGlyph: string;
  readonly openGlyph: string;
  readonly closedGlyph: string;
  /** The buttons a selected file offers, in order. */
  readonly actions: readonly FileAction[];
  /** Lines of a file the preview shows at once. */
  readonly previewLines: number;
  /** Bytes of a file the preview reads at most. */
  readonly previewBytes: number;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  showHidden: false,
  respectGitignore: true,
  ignore: ["node_modules", ".DS_Store"],
  sort: "name",
  foldersFirst: true,
  maxDepth: 8,
  maxEntries: 500,
  rowsShown: 10,
  markers: true,
  markerStyle: "letters",
  highlightAgent: true,
  recentMinutes: 30,
  agentGlyph: "◆",
  openGlyph: "▾",
  closedGlyph: "▸",
  actions: FILE_ACTIONS,
  previewLines: 40,
  previewBytes: 16000,
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  maxDepth: [1, 16],
  maxEntries: [50, 5000],
  rowsShown: [3, 30],
  recentMinutes: [1, 1440],
  previewLines: [5, 200],
  previewBytes: [1000, 24000],
};
const FLAGS = [
  "enabled",
  "showHidden",
  "respectGitignore",
  "foldersFirst",
  "markers",
  "highlightAgent",
] as const;
const GLYPHS = ["agentGlyph", "openGlyph", "closedGlyph"] as const;
const CHOICES: Readonly<Record<string, readonly string[]>> = {
  sort: SORTS,
  markerStyle: MARKER_STYLES,
};

const fail = (why: string) => new Error(`Invalid file-explorer configuration: ${why}`);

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
    ...Object.keys(CHOICES),
    ...FLAGS,
    ...GLYPHS,
    "ignore",
    "actions",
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
  for (const [key, options] of Object.entries(CHOICES)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || !options.includes(given))
      throw fail(`${key} must be one of ${options.join(", ")}`);
    out[key] = given;
  }
  for (const key of GLYPHS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length > 4)
      throw fail(`${key} must be a short string (it may be empty)`);
    out[key] = given;
  }
  if (input["ignore"] !== undefined) out["ignore"] = words(input["ignore"], "ignore");
  if (input["actions"] !== undefined)
    out["actions"] = words(input["actions"], "actions", FILE_ACTIONS);
  return out as unknown as Configuration;
}
