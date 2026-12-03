/** Package settings (Settings > Plugins tab > Package settings > Git graph settings); every field is optional. */
export interface Configuration {
  /** Whether the tools and the panel work at all. */
  readonly enabled: boolean;
  /** Which commits show when no branch is chosen: every branch, or the current one. */
  readonly scope: "all" | "head";
  /** Commits a `git.graph` call returns when it gives no limit. */
  readonly limit: number;
  /** Commits on a page of the panel. */
  readonly rows: number;
  /** Characters of a commit hash shown. */
  readonly hashLength: number;
  /** Ages as `3d ago` or as dates. */
  readonly timeStyle: "relative" | "date";
  readonly showAuthor: boolean;
  readonly showTime: boolean;
  readonly showRefs: boolean;
  /** Draw the graph as a picture; off (or a client that cannot show pictures) gives box-drawing text. */
  readonly image: boolean;
  readonly imageWidth: number;
  readonly rowHeight: number;
  readonly laneWidth: number;
  /** Lanes drawn side by side; a commit in a farther lane is drawn in the last one. */
  readonly maxLanes: number;
  readonly theme: "dark" | "light";
  /** Lane colours as #rrggbb, used in turn. */
  readonly laneColors: readonly string[];
  /** The character that marks a commit and a merge commit in the text graph. */
  readonly commitGlyph: string;
  readonly mergeGlyph: string;
  /** Local branches offered as a choice in the panel. */
  readonly branchChoices: number;
  /** Changed files listed for a commit, and the bytes of one file's diff. */
  readonly maxFiles: number;
  readonly diffBytes: number;
  /** Parent a merge commit is cherry-picked or reverted against. */
  readonly mainline: number;
  /** Abort a cherry-pick or revert that conflicts, so the tree is left as it was. */
  readonly abortOnConflict: boolean;
  /** Whether a change shows in the host's Jobs tray with its output. */
  readonly hostJobs: boolean;
  /** Graph pictures kept in the plugin's data folder; the oldest go first. */
  readonly keepImages: number;
  /** Text put in the message by "explain"; `{hash}` and `{subject}` are filled in. */
  readonly explainPrompt: string;
  readonly explainLabel: string;
  readonly copyLabel: string;
  readonly checkoutLabel: string;
  readonly pickLabel: string;
  readonly revertLabel: string;
  readonly branchLabel: string;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  scope: "all",
  limit: 40,
  rows: 24,
  hashLength: 7,
  timeStyle: "relative",
  showAuthor: true,
  showTime: true,
  showRefs: true,
  image: true,
  imageWidth: 960,
  rowHeight: 28,
  laneWidth: 18,
  maxLanes: 10,
  theme: "dark",
  laneColors: [
    "#4f9cf9",
    "#f0a23a",
    "#58c08a",
    "#e0607e",
    "#a78bfa",
    "#2cc4c4",
    "#d6c24a",
    "#f07f4f",
  ],
  commitGlyph: "●",
  mergeGlyph: "◉",
  branchChoices: 12,
  maxFiles: 24,
  diffBytes: 20000,
  mainline: 1,
  abortOnConflict: true,
  hostJobs: true,
  keepImages: 4,
  explainPrompt:
    "Explain commit {hash} ({subject}): what it changes and why. Read it with git.show if you need the diff.",
  explainLabel: "Explain this commit",
  copyLabel: "Copy hash",
  checkoutLabel: "Checkout",
  pickLabel: "Cherry-pick",
  revertLabel: "Revert",
  branchLabel: "New branch here",
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  limit: [1, 500],
  rows: [1, 32],
  hashLength: [4, 12],
  imageWidth: [500, 3000],
  rowHeight: [16, 48],
  laneWidth: [8, 40],
  maxLanes: [2, 32],
  branchChoices: [0, 28],
  maxFiles: [1, 32],
  diffBytes: [1000, 24000],
  mainline: [1, 8],
  keepImages: [1, 20],
};
const FLAGS = [
  "enabled",
  "showAuthor",
  "showTime",
  "showRefs",
  "image",
  "abortOnConflict",
  "hostJobs",
] as const;
const ENUMS = {
  scope: ["all", "head"],
  timeStyle: ["relative", "date"],
  theme: ["dark", "light"],
} as const;
const TEXTS = [
  "commitGlyph",
  "mergeGlyph",
  "explainPrompt",
  "explainLabel",
  "copyLabel",
  "checkoutLabel",
  "pickLabel",
  "revertLabel",
  "branchLabel",
] as const;
const GLYPH_BYTES = 8;
const TEXT_BYTES = 256;

const fail = (why: string) => new Error(`Invalid git-graph configuration: ${why}`);
const choose = <T extends string>(allowed: readonly T[], key: string, given: unknown): T => {
  const chosen = allowed.find((name) => name === given);
  if (chosen === undefined) throw fail(`${key} must be ${allowed.join(" or ")}`);
  return chosen;
};
// oxlint-disable-next-line no-control-regex -- refusing control characters is the point
const CONTROL = /[\u0000-\u001f\u007f]/u;

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known: readonly string[] = [
    ...Object.keys(RANGES),
    ...Object.keys(ENUMS),
    ...FLAGS,
    ...TEXTS,
    "laneColors",
  ];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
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
  if (input["scope"] !== undefined) out.scope = choose(ENUMS.scope, "scope", input["scope"]);
  if (input["timeStyle"] !== undefined)
    out.timeStyle = choose(ENUMS.timeStyle, "timeStyle", input["timeStyle"]);
  if (input["theme"] !== undefined) out.theme = choose(ENUMS.theme, "theme", input["theme"]);
  for (const key of TEXTS) {
    const given = input[key];
    if (given === undefined) continue;
    const limit = key.endsWith("Glyph") ? GLYPH_BYTES : TEXT_BYTES;
    if (
      typeof given !== "string" ||
      given.trim() === "" ||
      Buffer.byteLength(given) > limit ||
      CONTROL.test(given)
    )
      throw fail(`${key} must be 1 to ${limit} bytes of text`);
    out[key] = given;
  }
  const colors = input["laneColors"];
  if (colors !== undefined) {
    if (
      !Array.isArray(colors) ||
      colors.length < 1 ||
      colors.length > 16 ||
      colors.some((entry) => typeof entry !== "string" || !/^#[0-9a-fA-F]{6}$/u.test(entry))
    )
      throw fail("laneColors must be 1 to 16 colours like #4f9cf9");
    out["laneColors"] = colors;
  }
  return out;
}
