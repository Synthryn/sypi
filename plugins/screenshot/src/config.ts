export const MODES = ["region", "window", "screen"] as const;
export type Mode = (typeof MODES)[number];
const BACKENDS = ["auto", "screencapture", "grim", "gnome-screenshot", "import"] as const;
type BackendChoice = (typeof BACKENDS)[number];
const FORMATS = ["png", "jpg"] as const;
const SEND_MODES = ["ask", "never"] as const;
type SendMode = (typeof SEND_MODES)[number];
export type Format = (typeof FORMATS)[number];

/** Package settings (Settings > Plugins tab > Package settings > Screenshot settings); every field is optional. */
export interface Configuration {
  /** Whether /shot, the panel and the tool work at all. */
  readonly enabled: boolean;
  /** Whether the model may call `screenshot.capture` (each call still asks the person first). */
  readonly modelTool: boolean;
  /** What /shot and the tool capture when they are not told. */
  readonly mode: Mode;
  /** Seconds to wait before capturing, so a menu or a window can be put in place. */
  readonly delaySeconds: number;
  readonly format: Format;
  /** Whether the pointer is in the picture, where the capture tool can do that. */
  readonly cursor: boolean;
  /** Which capture program is used; auto takes the first suitable one found. */
  readonly backend: BackendChoice;
  /** Folders searched for the capture programs before the usual ones. */
  readonly path: readonly string[];
  /** Whether the usual folders (PATH, /usr/bin, Homebrew...) are searched after `path`. */
  readonly systemPath: boolean;
  /** `NAME=value` entries for the display session (DISPLAY, WAYLAND_DISPLAY, XDG_RUNTIME_DIR, XAUTHORITY). */
  readonly environment: readonly string[];
  /** Read by the host (environmentPassthrough): runtime variables the programs may use. */
  readonly envPassthroughNames: readonly string[];
  /** Seconds a capture may wait, which includes the time the person takes to choose a region. */
  readonly timeoutSeconds: number;
  /** Pictures kept in the data folder; older ones are deleted after a capture. */
  readonly keepLast: number;
  /** Largest file Attach may put on a message, in bytes; keep it equal to the client's "Largest image" setting. */
  readonly attachBytes: number;
  /** Longest side, in pixels, of the smaller copy made when a capture is over `attachBytes`. */
  readonly attachMaxPixels: number;
  /** JPEG quality (10-100) of that smaller copy. */
  readonly attachQuality: number;
  /**
   * Whether the model's call returns the picture itself: `ask` sends it once the person approves the
   * call (every call asks), `never` returns only where it is saved.
   */
  readonly sendToModel: SendMode;
  /** Largest picture a call returns to the model, in bytes; a bigger capture is sent as a smaller JPEG. */
  readonly modelImageBytes: number;
  /** Longest side, in pixels, of the copy made for the model. */
  readonly modelMaxPixels: number;
  /** An absolute folder every capture is also copied into; empty keeps captures in the data folder only. */
  readonly saveFolder: string;
  /** Whether the panel draws the picture. */
  readonly preview: boolean;
  readonly title: string;
  readonly idleText: string;
  /** Shown while no capture tool is usable and on every panel: where the capture happens. */
  readonly hostNote: string;
  /** The line after a capture; {name}, {size}, {mode} are replaced. */
  readonly savedFormat: string;
  /** The line under it when Attach uses a smaller copy; {size} and {kb} are replaced. */
  readonly shrunkFormat: string;
  /** The line when a capture is too big to attach and nothing could shrink it; {kb}, {limit} and {path} are replaced. */
  readonly tooBigText: string;
  readonly attachLabel: string;
  readonly copyLabel: string;
  readonly discardLabel: string;
  readonly regionLabel: string;
  readonly windowLabel: string;
  readonly screenLabel: string;
}

export const DEFAULTS: Configuration = {
  enabled: true,
  modelTool: true,
  mode: "region",
  delaySeconds: 0,
  format: "png",
  cursor: false,
  backend: "auto",
  path: [],
  systemPath: true,
  environment: [],
  envPassthroughNames: [],
  timeoutSeconds: 120,
  keepLast: 20,
  attachBytes: 600_000,
  attachMaxPixels: 1600,
  attachQuality: 75,
  sendToModel: "ask",
  modelImageBytes: 40_000,
  modelMaxPixels: 1280,
  saveFolder: "",
  preview: true,
  title: "Capture",
  idleText: "Use /shot [region|window|screen] to capture and attach a picture.",
  hostNote:
    "The capture is taken on the machine SyPi runs on. Over SSH that is the remote host, not the computer in front of you.",
  savedFormat: "Saved {name} ({mode}, {size})",
  shrunkFormat: "Attaches as a smaller copy: {size}, {kb}",
  tooBigText:
    "Too large to attach ({kb}, the limit is {limit}) and no resizer (sips, magick or convert) was found. The original is at {path}.",
  attachLabel: "Attach to message",
  copyLabel: "Copy path",
  discardLabel: "Discard",
  regionLabel: "Region",
  windowLabel: "Window",
  screenLabel: "Screen",
};

type NumberKey = {
  [K in keyof Configuration]: Configuration[K] extends number ? K : never;
}[keyof Configuration];
const RANGES: Readonly<Record<NumberKey, readonly [number, number]>> = {
  delaySeconds: [0, 30],
  timeoutSeconds: [5, 600],
  keepLast: [1, 1000],
  attachBytes: [1000, 700_000],
  attachMaxPixels: [200, 8000],
  attachQuality: [10, 100],
  // A plugin's reply is one host frame of at most 64 KiB, so the picture's base64 must stay under it.
  modelImageBytes: [8000, 44_000],
  modelMaxPixels: [200, 4000],
};
const FLAGS = ["enabled", "modelTool", "cursor", "preview", "systemPath"] as const;
/** Free text settings and the longest each may be. */
const TEXTS = {
  title: 40,
  idleText: 200,
  hostNote: 300,
  savedFormat: 120,
  shrunkFormat: 120,
  tooBigText: 240,
  attachLabel: 40,
  copyLabel: 40,
  discardLabel: 40,
  regionLabel: 24,
  windowLabel: 24,
  screenLabel: 24,
} as const satisfies Partial<Record<keyof Configuration, number>>;
/** The display session variables a person may set; nothing else reaches the capture program. */
const ENVIRONMENT_NAMES = ["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "XAUTHORITY"] as const;

/** Whether text is a single printable line (no control characters). */
const isSingleLine = (value: string): boolean =>
  Array.from({ length: value.length }, (_, at) => value.charCodeAt(at)).every(
    (code) => code >= 32 && code !== 127,
  );

const fail = (why: string) => new Error(`Invalid screenshot configuration: ${why}`);
const choose = <T extends string>(allowed: readonly T[], key: string, given: unknown): T => {
  const chosen = allowed.find((name) => name === given);
  if (chosen === undefined) throw fail(`${key} must be one of ${allowed.join(", ")}`);
  return chosen;
};

export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) throw fail("expected an object");
  const input = value as Record<string, unknown>;
  const known = [
    ...Object.keys(RANGES),
    ...Object.keys(TEXTS),
    ...FLAGS,
    "mode",
    "format",
    "backend",
    "path",
    "environment",
    "envPassthroughNames",
    "sendToModel",
    "saveFolder",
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
    if (typeof given !== "string" || given.length > max || !isSingleLine(given))
      throw fail(`${key} must be one line of up to ${max} characters`);
    out[key] = given;
  }
  if (input["mode"] !== undefined) out.mode = choose(MODES, "mode", input["mode"]);
  if (input["format"] !== undefined) out.format = choose(FORMATS, "format", input["format"]);
  if (input["backend"] !== undefined) out.backend = choose(BACKENDS, "backend", input["backend"]);
  if (input["sendToModel"] !== undefined)
    out.sendToModel = choose(SEND_MODES, "sendToModel", input["sendToModel"]);
  const folder = input["saveFolder"];
  if (folder !== undefined) {
    if (
      typeof folder !== "string" ||
      folder.length > 1024 ||
      !isSingleLine(folder) ||
      (folder !== "" && !/^(\/|[A-Za-z]:[\\/])/u.test(folder))
    )
      throw fail("saveFolder must be empty or one absolute folder");
    out.saveFolder = folder;
  }
  const path = input["path"];
  if (path !== undefined) {
    if (
      !Array.isArray(path) ||
      path.length > 32 ||
      path.some((item) => typeof item !== "string" || !/^(\/|[A-Za-z]:[\\/])/u.test(item))
    )
      throw fail("path must be a list of up to 32 absolute folders");
    out["path"] = path;
  }
  const names = input["envPassthroughNames"];
  if (names !== undefined) {
    if (!Array.isArray(names) || names.some((name) => !ENVIRONMENT_NAMES.includes(name as never)))
      throw fail(`envPassthroughNames lists some of ${ENVIRONMENT_NAMES.join(", ")}`);
    out["envPassthroughNames"] = names;
  }
  const environment = input["environment"];
  if (environment !== undefined) {
    const allowed = new RegExp(`^(${ENVIRONMENT_NAMES.join("|")})=[^\\0\\n]{1,200}$`, "u");
    if (
      !Array.isArray(environment) ||
      environment.length > ENVIRONMENT_NAMES.length ||
      environment.some((item) => typeof item !== "string" || !allowed.test(item))
    )
      throw fail(`environment must list NAME=value entries for ${ENVIRONMENT_NAMES.join(", ")}`);
    out["environment"] = environment;
  }
  return out;
}
