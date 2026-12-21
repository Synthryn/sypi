import { isPluginHostId } from "@synthryn/sypi/sdk/host";

/** A consented endpoint: the folder prefix (or exact URL) a GET may reach. */
export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly method: string;
  readonly url: string;
}

/** Package settings (Settings > Plugins tab > Package settings > Docs preview settings); every field is optional. */
export interface Configuration {
  readonly enabled: boolean;
  /** Files and folders (below the workspace root) whose Markdown files are the docs. */
  readonly docRoots: readonly string[];
  readonly extensions: readonly string[];
  /** Names (or `*` patterns) of files and folders never listed. */
  readonly ignore: readonly string[];
  readonly maxFiles: number;
  readonly maxFileKiB: number;
  /** Seconds a finished scan of the docs is reused; a press of Refresh and a changed file read again at once. */
  readonly scanSeconds: number;
  readonly docsShown: number;
  /** Blocks (paragraphs, lists, tables, code) one page of a document holds at most. */
  readonly blocksShown: number;
  readonly codeLines: number;
  readonly tableRows: number;
  readonly showToc: boolean;
  readonly tocDepth: number;
  readonly tocEntries: number;
  readonly showImages: boolean;
  readonly imageExtensions: readonly string[];
  readonly maxImageKiB: number;
  /** Mark each link in the text with its number in the list under the page. */
  readonly linkNumbers: boolean;
  readonly linksShown: number;
  readonly externalShown: number;
  /** One glyph for each heading level, 1 to 6. */
  readonly headingGlyphs: readonly string[];
  readonly bulletGlyph: string;
  readonly taskGlyphs: readonly string[];
  readonly quoteGlyph: string;
  readonly ruleText: string;
  readonly historyMax: number;
  readonly checkAnchors: boolean;
  /** A path whose letter case differs from the file's is a broken link (it breaks on a case-sensitive disk). */
  readonly checkCase: boolean;
  readonly checkImages: boolean;
  /** Fetch the external links through consented GET destinations to find the dead ones. Off: they are only listed. */
  readonly checkExternal: boolean;
  readonly destinations: readonly Destination[];
  readonly externalMax: number;
  readonly externalSeconds: number;
  /** Links never checked: `*` matches anything. */
  readonly ignoreLinks: readonly string[];
  readonly brokenShown: number;
  readonly fixItems: number;
  readonly toolRows: number;
  readonly backLabel: string;
  readonly forwardLabel: string;
  readonly contentsLabel: string;
  readonly allDocsLabel: string;
  readonly checkLabel: string;
  readonly recheckLabel: string;
  readonly fixLabel: string;
  readonly copyLabel: string;
  readonly refreshLabel: string;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  docRoots: ["README.md", "docs"],
  extensions: ["md", "markdown", "mdx"],
  ignore: ["node_modules", "dist", "build", "vendor", ".git"],
  maxFiles: 500,
  maxFileKiB: 512,
  scanSeconds: 10,
  docsShown: 12,
  blocksShown: 12,
  codeLines: 60,
  tableRows: 30,
  showToc: true,
  tocDepth: 3,
  tocEntries: 30,
  showImages: true,
  imageExtensions: ["png", "jpg", "jpeg", "gif", "webp"],
  maxImageKiB: 8192,
  linkNumbers: true,
  linksShown: 12,
  externalShown: 6,
  headingGlyphs: ["◆", "◇", "▸", "▸", "▸", "▸"],
  bulletGlyph: "•",
  taskGlyphs: ["○", "✓"],
  quoteGlyph: "▎",
  ruleText: "────────────────────",
  historyMax: 50,
  checkAnchors: true,
  checkCase: true,
  checkImages: true,
  checkExternal: false,
  destinations: [],
  externalMax: 25,
  externalSeconds: 10,
  ignoreLinks: [],
  brokenShown: 12,
  fixItems: 15,
  toolRows: 100,
  backLabel: "Back",
  forwardLabel: "Forward",
  contentsLabel: "Contents",
  allDocsLabel: "All docs",
  checkLabel: "Check links",
  recheckLabel: "Check again",
  fixLabel: "Ask the agent to fix",
  copyLabel: "Copy link {n}",
  refreshLabel: "Refresh",
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  maxFiles: [10, 5000],
  maxFileKiB: [4, 4096],
  scanSeconds: [0, 600],
  docsShown: [3, 32],
  blocksShown: [1, 40],
  codeLines: [5, 400],
  tableRows: [3, 64],
  tocDepth: [1, 6],
  tocEntries: [5, 32],
  maxImageKiB: [16, 65536],
  linksShown: [3, 32],
  externalShown: [0, 10],
  historyMax: [5, 200],
  externalMax: [1, 100],
  externalSeconds: [1, 60],
  brokenShown: [3, 32],
  fixItems: [1, 40],
  toolRows: [5, 200],
};
const FLAGS = [
  "enabled",
  "showToc",
  "showImages",
  "linkNumbers",
  "checkAnchors",
  "checkCase",
  "checkImages",
  "checkExternal",
] as const;
/** Setting to its longest text; `ruleText` and the glyphs may be empty. */
const TEXTS = {
  bulletGlyph: 8,
  quoteGlyph: 8,
  ruleText: 80,
  backLabel: 32,
  forwardLabel: 32,
  contentsLabel: 32,
  allDocsLabel: 32,
  checkLabel: 32,
  recheckLabel: 32,
  fixLabel: 48,
  copyLabel: 40,
  refreshLabel: 32,
} as const satisfies Partial<Record<keyof Configuration, number>>;
const EMPTY_OK = ["bulletGlyph", "quoteGlyph", "ruleText"];
const LISTS = ["docRoots", "extensions", "ignore", "imageExtensions", "ignoreLinks"] as const;

const fail = (why: string) => new Error(`Invalid docs-preview configuration: ${why}`);

function words(value: unknown, key: string, length: number, size = 64): string[] {
  if (
    !Array.isArray(value) ||
    value.length > size ||
    value.some((item) => typeof item !== "string" || item === "" || item.length > length)
  )
    throw fail(`${key} must be a list of up to ${size} short strings`);
  return value as string[];
}

function destinations(value: unknown): Destination[] {
  if (!Array.isArray(value) || value.length > 64) throw fail("destinations must be a list");
  return value.map((entry): Destination => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw fail("a destination must be an object");
    const { destinationId, destinationRevision, method, url } = entry as Record<string, unknown>;
    if (!isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
      throw fail("a destination needs destinationId and destinationRevision");
    if (typeof method !== "string") throw fail("a destination needs a method");
    if (typeof url !== "string" || !URL.canParse(url) || !/^https?:/iu.test(url))
      throw fail("a destination url must be an http(s) URL");
    return { destinationId, destinationRevision, method, url };
  });
}

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known = [
    ...Object.keys(RANGES),
    ...Object.keys(TEXTS),
    ...FLAGS,
    ...LISTS,
    "headingGlyphs",
    "taskGlyphs",
    "destinations",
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
  for (const [key, max] of Object.entries(TEXTS) as [keyof typeof TEXTS, number][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (
      typeof given !== "string" ||
      given.length > max ||
      (given === "" && !EMPTY_OK.includes(key))
    )
      throw fail(`${key} must be text of up to ${max} characters`);
    out[key] = given;
  }
  for (const key of LISTS) if (input[key] !== undefined) out[key] = words(input[key], key, 200);
  if (input["headingGlyphs"] !== undefined) {
    const glyphs = words(input["headingGlyphs"], "headingGlyphs", 8, 6);
    if (glyphs.length !== 6) throw fail("headingGlyphs needs one glyph for each of the 6 levels");
    out["headingGlyphs"] = glyphs;
  }
  if (input["taskGlyphs"] !== undefined) {
    const glyphs = words(input["taskGlyphs"], "taskGlyphs", 8, 2);
    if (glyphs.length !== 2) throw fail("taskGlyphs needs the open glyph, then the done glyph");
    out["taskGlyphs"] = glyphs;
  }
  if (input["destinations"] !== undefined)
    out["destinations"] = destinations(input["destinations"]);
  const config = out;
  if (config.docRoots.length === 0) throw fail("docRoots needs at least one file or folder");
  if (config.extensions.length === 0) throw fail("extensions needs at least one extension");
  return config;
}
