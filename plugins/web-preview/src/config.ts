export interface Viewport {
  /** Lower-case name used in buttons and `/preview shot <name>`. */
  readonly name: string;
  readonly width: number;
  readonly height: number;
}

/** Package settings (Settings > Plugins tab > Package settings > Web preview settings); every field is optional. */
export interface Configuration {
  /** Whether the panel, commands and tool work at all. */
  readonly enabled: boolean;
  /** Whether the model may call `preview.screenshot`. */
  readonly modelTool: boolean;
  /** Whether `preview.screenshot` may start the dev server when it is not running. */
  readonly toolStartsServer: boolean;
  /** The command that starts the server; empty means the project's package.json script. */
  readonly command: string;
  /** package.json scripts tried in order when `command` is empty. */
  readonly scripts: readonly string[];
  /** The server's port; 0 reads it from the command or the server's own output. */
  readonly port: number;
  /** Seconds to wait for the server to listen. */
  readonly startSeconds: number;
  /** Log lines and error lines the panel shows. */
  readonly logLines: number;
  readonly errorLines: number;
  /** Screenshot sizes; the panel has a button for each. */
  readonly viewports: readonly Viewport[];
  /** The viewport the tool uses when no width is given, and the height of an unlisted width. */
  readonly defaultViewport: string;
  readonly defaultHeight: number;
  /** The page opened when no path is given. */
  readonly path: string;
  /** Seconds the page may run before the picture is taken. */
  readonly settleSeconds: number;
  /** How pictures are made: a local browser, the browser package's tools, either, or not at all. */
  readonly capture: "auto" | "local" | "browser" | "off";
  /** Browser executable; empty looks for Chrome, Chromium, Edge or Brave. */
  readonly engine: string;
  /** Tool names of the browser package, used to tell the agent how to take a picture itself. */
  readonly browserOpenTool: string;
  readonly browserShotTool: string;
  /** Pictures kept in the data folder; the oldest go first. */
  readonly keepShots: number;
  /** Largest picture the Attach button offers, in kilobytes. */
  readonly attachMaxKilobytes: number;
  /** Draw the pictures in the panel. */
  readonly preview: boolean;
  /** Show the server in the host's Jobs tray with its output. */
  readonly hostJobs: boolean;
  /** Folders searched for programs before the usual install folders. */
  readonly pathFolders: readonly string[];
}

export const DEFAULTS: Configuration = {
  enabled: true,
  modelTool: true,
  toolStartsServer: false,
  command: "",
  scripts: ["dev", "start", "serve"],
  port: 0,
  startSeconds: 60,
  logLines: 12,
  errorLines: 5,
  viewports: [
    { name: "mobile", width: 390, height: 844 },
    { name: "tablet", width: 768, height: 1024 },
    { name: "desktop", width: 1280, height: 800 },
  ],
  defaultViewport: "desktop",
  defaultHeight: 800,
  path: "/",
  settleSeconds: 2,
  capture: "auto",
  engine: "",
  browserOpenTool: "browser.open",
  browserShotTool: "browser.screenshot",
  keepShots: 12,
  attachMaxKilobytes: 600,
  preview: true,
  hostJobs: true,
  pathFolders: [],
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  port: [0, 65535],
  startSeconds: [3, 600],
  logLines: [1, 100],
  errorLines: [0, 50],
  defaultHeight: [200, 4000],
  settleSeconds: [0, 30],
  keepShots: [1, 100],
  attachMaxKilobytes: [10, 700],
};
const FLAGS = ["enabled", "modelTool", "toolStartsServer", "preview", "hostJobs"] as const;
const TEXTS = [
  "command",
  "defaultViewport",
  "engine",
  "browserOpenTool",
  "browserShotTool",
] as const;
const CAPTURES = ["auto", "local", "browser", "off"] as const;
const NAME = /^[a-z0-9][a-z0-9-]{0,23}$/u;
const SCRIPT = /^[A-Za-z0-9:_.-]{1,64}$/u;
const TOOL = /^[A-Za-z0-9_.-]{1,64}$/u;

const fail = (why: string) => new Error(`Invalid web-preview configuration: ${why}`);
const whole = (given: unknown, min: number, max: number): given is number =>
  typeof given === "number" && Number.isSafeInteger(given) && given >= min && given <= max;

function viewports(given: unknown): readonly Viewport[] {
  if (!Array.isArray(given) || given.length < 1 || given.length > 8)
    throw fail("viewports must list 1 to 8 sizes");
  const seen = new Set<string>();
  return given.map((entry: unknown) => {
    const item = (entry ?? {}) as Record<string, unknown>;
    const { name, width, height } = item;
    if (Object.keys(item).some((key) => !["name", "width", "height"].includes(key)))
      throw fail("a viewport has only name, width and height");
    if (typeof name !== "string" || !NAME.test(name) || seen.has(name))
      throw fail("viewport names are unique, lower-case letters, digits and dashes");
    if (!whole(width, 200, 3840) || !whole(height, 200, 4000))
      throw fail(`viewport ${name} needs a whole width of 200-3840 and height of 200-4000`);
    seen.add(name);
    return { name, width, height };
  });
}

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known: readonly string[] = [
    ...Object.keys(RANGES),
    ...FLAGS,
    ...TEXTS,
    "scripts",
    "viewports",
    "path",
    "capture",
    "pathFolders",
  ];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw fail(`unknown ${key}`);
  const out = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES) as [
    NumberKey,
    readonly [number, number],
  ][]) {
    const given = input[key];
    if (given === undefined) continue;
    if (!whole(given, min, max)) throw fail(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  for (const key of FLAGS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") throw fail(`${key} must be true or false`);
    out[key] = given;
  }
  for (const key of TEXTS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length > 1024 || given.includes("\0"))
      throw fail(`${key} must be text of at most 1024 characters`);
    if (key.endsWith("Tool") && !TOOL.test(given)) throw fail(`${key} must be a tool name`);
    out[key] = given.trim();
  }
  if (input["scripts"] !== undefined) {
    const scripts = input["scripts"];
    if (
      !Array.isArray(scripts) ||
      scripts.length > 8 ||
      scripts.some((entry) => typeof entry !== "string" || !SCRIPT.test(entry))
    )
      throw fail("scripts must list up to 8 package.json script names");
    out["scripts"] = scripts;
  }
  if (input["viewports"] !== undefined) out["viewports"] = viewports(input["viewports"]);
  const path = input["path"];
  if (path !== undefined) {
    if (!isPagePath(path)) throw fail("path must start with one / and have no spaces or ..");
    out["path"] = path;
  }
  const capture = input["capture"];
  if (capture !== undefined) {
    const chosen = CAPTURES.find((name) => name === capture);
    if (chosen === undefined) throw fail(`capture must be ${CAPTURES.join(", ")}`);
    out["capture"] = chosen;
  }
  const folders = input["pathFolders"];
  if (folders !== undefined) {
    if (
      !Array.isArray(folders) ||
      folders.length > 32 ||
      folders.some(
        (entry) => typeof entry !== "string" || entry.length > 256 || !entry.startsWith("/"),
      )
    )
      throw fail("pathFolders must be up to 32 absolute folders");
    out["pathFolders"] = folders;
  }
  const result = out;
  if (!result.viewports.some((item) => item.name === result.defaultViewport))
    throw fail(`defaultViewport ${result.defaultViewport} is not in viewports`);
  return result;
}
/** A page on the server: one leading slash (never another host), no spaces, no `..`, bounded. */
export function isPagePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 512 &&
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !value.includes("..") &&
    !value.split("").some((char) => char.charCodeAt(0) <= 32 || char === "\\")
  );
}
