export type Sort = "recent" | "name";

/** Package settings: every choice about what the panel shows, says and does. */
export interface Configuration {
  /** Whether the model may read pads (`pad.read`). */
  readonly agentRead: boolean;
  /** Whether the model may write pads (`pad.write`); the host also asks, per its tool consent. */
  readonly agentWrite: boolean;
  /** Pads kept per workspace. */
  readonly maxPads: number;
  /** Bytes one pad may hold. */
  readonly maxPadBytes: number;
  /** How the pads are ordered in the panel. */
  readonly sort: Sort;
  /** Where "Add to pad" puts text when no pad is pinned (or `captureToPinned` is off). */
  readonly capturePad: string;
  /** Whether "Add to pad" puts text into the pinned pad. */
  readonly captureToPinned: boolean;
  /** What is added: `{text}` is the captured text. */
  readonly captureTemplate: string;
  /** Whether the pad is shown as formatted notes (headings, lists, quotes) or as written. */
  readonly renderMarkdown: boolean;
  readonly bulletGlyph: string;
  readonly doneGlyph: string;
  readonly todoGlyph: string;
  readonly quoteGlyph: string;
  /** What marks the pinned pad in the list. */
  readonly pinGlyph: string;
  /** Lines of the pinned pad shown above the list. */
  readonly pinnedLines: number;
  /** What Attach puts in the message: `{name}` and `{text}`. */
  readonly attachTemplate: string;
  readonly attachLabel: string;
  readonly copyLabel: string;
  readonly editLabel: string;
  readonly pinLabel: string;
  readonly unpinLabel: string;
  readonly newLabel: string;
  readonly deleteLabel: string;
  readonly selectionLabel: string;
  readonly clipboardLabel: string;
}

const DEFAULTS: Configuration = {
  agentRead: true,
  agentWrite: true,
  maxPads: 40,
  maxPadBytes: 6000,
  sort: "recent",
  capturePad: "inbox",
  captureToPinned: true,
  captureTemplate: "{text}",
  renderMarkdown: true,
  bulletGlyph: "•",
  doneGlyph: "[x]",
  todoGlyph: "[ ]",
  quoteGlyph: "│",
  pinGlyph: "◆",
  pinnedLines: 8,
  attachTemplate: "My notes from the pad “{name}”:\n\n{text}",
  attachLabel: "Attach to message",
  copyLabel: "Copy",
  editLabel: "Edit",
  pinLabel: "Pin",
  unpinLabel: "Unpin",
  newLabel: "New pad",
  deleteLabel: "Delete",
  selectionLabel: "Add selection",
  clipboardLabel: "Add clipboard",
};
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  maxPads: [1, 100],
  maxPadBytes: [500, 8000],
  pinnedLines: [1, 40],
};
const FLAGS = ["agentRead", "agentWrite", "captureToPinned", "renderMarkdown"] as const;
const WORDS = [
  "bulletGlyph",
  "doneGlyph",
  "todoGlyph",
  "quoteGlyph",
  "pinGlyph",
  "attachLabel",
  "copyLabel",
  "editLabel",
  "pinLabel",
  "unpinLabel",
  "newLabel",
  "deleteLabel",
  "selectionLabel",
  "clipboardLabel",
] as const;
/** Templates keep their line breaks and must carry the token they fill. */
const TEMPLATES = { captureTemplate: "{text}", attachTemplate: "{text}" } as const;
const KNOWN = [
  ...Object.keys(RANGES),
  ...FLAGS,
  ...WORDS,
  ...Object.keys(TEMPLATES),
  "sort",
  "capturePad",
];
export const SORTS: readonly Sort[] = ["recent", "name"];
/** A pad's name. */
export const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,47}$/u;

const bad = (what: string): never => {
  throw new Error(`Invalid scratchpad configuration: ${what}`);
};

/** The settings object, or the defaults while nothing is set. */
export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) return bad("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) bad(`unknown ${key}`);
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      bad(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  for (const key of FLAGS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") bad(`${key} must be true or false`);
    out[key] = given;
  }
  for (const key of WORDS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length > 40 || /[\r\n]/u.test(given))
      bad(`${key} must be short single-line text`);
    out[key] = given;
  }
  for (const [key, token] of Object.entries(TEMPLATES)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length > 240 || !given.includes(token))
      bad(`${key} must be text of at most 240 characters that contains ${token}`);
    out[key] = given;
  }
  if (input["sort"] !== undefined) {
    if (!SORTS.some((known) => known === input["sort"])) bad("sort is recent or name");
    out["sort"] = input["sort"];
  }
  const pad = input["capturePad"];
  if (pad !== undefined) {
    if (typeof pad !== "string" || !NAME.test(pad)) bad("capturePad must be a pad name");
    out["capturePad"] = pad;
  }
  return out as unknown as Configuration;
}
