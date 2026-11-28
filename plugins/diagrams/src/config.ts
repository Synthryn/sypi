/** Package settings (profile editor, Plugins, Review package settings); every field is optional. */
export interface Configuration {
  /** Colours: a SyPi theme id (built in, or a file in the user themes folder). */
  readonly theme: string;
  /** `#rrggbb` that replaces the theme's canvas colour. */
  readonly background: string | undefined;
  /** `#rrggbb` that replaces the theme's accent colour. */
  readonly accent: string | undefined;
  /** Leave the canvas transparent instead of painting it. */
  readonly transparent: boolean;
  /** Pixels per drawing unit of the built-in renderer (output sharpness). */
  readonly scale: number;
  /** Drawing units per font pixel in the built-in renderer (text size). */
  readonly textSize: number;
  /** A picture is shrunk to fit this width and height in pixels. */
  readonly maxWidth: number;
  readonly maxHeight: number;
  /** Longest diagram source accepted, in characters. */
  readonly maxSourceChars: number;
  /** Which renderer draws Mermaid: the built-in one for what it knows, mermaid-cli, or only one of them. */
  readonly mermaidEngine: "auto" | "builtin" | "mmdc";
  /** Program names (looked up on PATH) or absolute paths of the optional external renderers. */
  readonly mmdcPath: string;
  readonly dotPath: string;
  readonly plantumlPath: string;
  /** Puppeteer configuration file passed to mermaid-cli (`-p`), for browsers that need flags. */
  readonly mmdcBrowserConfig: string | undefined;
  /** Time an external renderer may take. */
  readonly timeoutSeconds: number;
  /** Keep rendered pictures in the data folder and reuse them for the same source and look. */
  readonly cache: boolean;
  /** Megabytes of cached pictures kept; the least recently used go first. */
  readonly cacheMegabytes: number;
  /** Tell the model on each request to draw diagrams with the tool instead of writing a fenced block. */
  readonly guidance: boolean;
}

export const DEFAULTS: Configuration = {
  theme: "synthryn",
  background: undefined,
  accent: undefined,
  transparent: false,
  scale: 2,
  textSize: 2,
  maxWidth: 2400,
  maxHeight: 2400,
  maxSourceChars: 20000,
  mermaidEngine: "auto",
  mmdcPath: "mmdc",
  dotPath: "dot",
  plantumlPath: "plantuml",
  mmdcBrowserConfig: undefined,
  timeoutSeconds: 30,
  cache: true,
  cacheMegabytes: 64,
  guidance: true,
};

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  scale: [1, 4],
  textSize: [1, 4],
  maxWidth: [200, 8000],
  maxHeight: [200, 8000],
  maxSourceChars: [100, 40000],
  timeoutSeconds: [5, 120],
  cacheMegabytes: [1, 1024],
};
const FLAGS = ["transparent", "cache", "guidance"] as const;
const WORDS = ["theme", "mmdcPath", "dotPath", "plantumlPath"] as const;
const OPTIONAL_TEXT = ["mmdcBrowserConfig"] as const;
const COLORS = ["background", "accent"] as const;
const ENGINES = ["auto", "builtin", "mmdc"];

export const HEX = /^#[0-9a-fA-F]{6}$/u;
const fail = (why: string) => new Error(`Invalid diagrams configuration: ${why}`);

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known: readonly string[] = [
    ...Object.keys(RANGES),
    ...FLAGS,
    ...WORDS,
    ...OPTIONAL_TEXT,
    ...COLORS,
    "mermaidEngine",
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
  for (const key of WORDS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length < 1 || given.length > 512)
      throw fail(`${key} must be a short text`);
    out[key] = given;
  }
  for (const key of OPTIONAL_TEXT) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length < 1 || given.length > 512)
      throw fail(`${key} must be a short text`);
    out[key] = given;
  }
  for (const key of COLORS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || !HEX.test(given)) throw fail(`${key} must be #rrggbb`);
    out[key] = given.toLowerCase();
  }
  const engine = input["mermaidEngine"];
  if (engine !== undefined) {
    if (typeof engine !== "string" || !ENGINES.includes(engine))
      throw fail("mermaidEngine must be auto, builtin or mmdc");
    out["mermaidEngine"] = engine;
  }
  if (!/^[a-z0-9][a-z0-9-]*$/u.test(out["theme"] as string))
    throw fail("theme must be a theme id (lowercase letters, digits and dashes)");
  return out as unknown as Configuration;
}
