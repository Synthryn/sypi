import type { PluginHookTool } from "@synthryn/sypi/sdk/hooks";
import { isRecord } from "@synthryn/sypi/sdk/host";
import { DEFAULT_RULES } from "./builtin.ts";

export type Action = "remind" | "hold" | "stop" | "abort";

/** One declarative rule, exactly as the user writes it under Settings → Package settings. */
export interface Rule {
  readonly id: string;
  /** `text` watches the model's replies; `tool` watches the calls it makes. */
  readonly watch: "text" | "tool";
  /**
   * `remind` adds an instruction to the next request, `hold` refuses a call until the user answered,
   * `stop` ends the turn, `abort` cuts the reply off while it streams (a text rule matches the
   * reply's words, a tool rule the call's arguments, `paths` and `outside` the `"path"` among
   * them), drops it, and has the model try again told why. Off unless a rule says it.
   */
  readonly action: Action;
  /** Regular expression: against a reply's text, or against the call as "<kind> <target>". */
  readonly pattern?: string;
  readonly ignoreCase: boolean;
  /** Tool rules: tool kinds (command, read, search, edit, write, …) or MCP/plugin tool aliases. Empty means any. */
  readonly tools: readonly string[];
  /** Tool rules: the call's file must match one of these globs. */
  readonly paths: readonly string[];
  /** Tool rules: the call has a file and it matches none of these globs. */
  readonly outside: readonly string[];
  /** Tool rules: a yes/no question put to the fast model about the call; only a "yes" lets the rule act. */
  readonly judge?: string;
  /** Tool rules: a tool the refusal tells the model to use instead. */
  readonly suggestTool?: string;
  /** What the model is told (remind, hold) or what the warning says (stop). */
  readonly message?: string;
  /** What the panel shows for the rule instead of its pattern. */
  readonly description?: string;
  readonly enabled: boolean;
}

export interface Settings {
  readonly enabled: boolean;
  /** Reminders added to one request are cut to this many bytes. */
  readonly maxReminderBytes: number;
  /** `every` acts on each match; `once` acts on a rule's first match of the session, then leaves it be. */
  readonly repeatMode: "every" | "once";
  /** User messages that must pass after a rule acted before it may act again; 0 sets no wait. */
  readonly repeatGap: number;
  /** Which streams an `abort` rule may cut off: none, replies, tool-call arguments, or both. */
  readonly interruptMode: "never" | "text" | "tool-calls" | "always";
  /** False ignores every rule's `judge`: the rules then act as written. */
  readonly judgeEnabled: boolean;
  /** How long a judge may take before the rule acts as written; the host cuts a hook off at 5. */
  readonly judgeSeconds: number;
  readonly rules: readonly Rule[];
}

const DEFAULTS: Settings = {
  enabled: true,
  maxReminderBytes: 1200,
  repeatMode: "every",
  repeatGap: 0,
  interruptMode: "tool-calls",
  judgeEnabled: true,
  judgeSeconds: 3,
  rules: DEFAULT_RULES,
};

const bad = (what: string): never => {
  throw new Error(`Invalid stream-rules settings: ${what}`);
};
const object = (value: unknown, what: string): Record<string, unknown> =>
  isRecord(value) ? value : bad(`${what} must be an object`);
const only = (input: Record<string, unknown>, allowed: readonly string[], what: string) => {
  for (const key of Object.keys(input)) if (!allowed.includes(key)) bad(`unknown ${what} "${key}"`);
};
const flag = (value: unknown, fallback: boolean, what: string): boolean =>
  value === undefined
    ? fallback
    : typeof value === "boolean"
      ? value
      : bad(`${what} is true or false`);
const strings = (value: unknown, what: string): readonly string[] => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 16) return bad(`${what} must be a short list`);
  for (const item of value)
    if (typeof item !== "string" || item.length === 0 || item.length > 200)
      bad(`${what} holds short, non-empty strings`);
  return value as string[];
};
const regexp = (source: string, ignoreCase: boolean): RegExp => {
  try {
    return new RegExp(source, ignoreCase ? "iu" : "u");
  } catch {
    return bad(`"${source}" is not a regular expression`);
  }
};

const RULE_KEYS = [
  "id",
  "watch",
  "action",
  "pattern",
  "ignoreCase",
  "tools",
  "paths",
  "outside",
  "message",
  "judge",
  "suggestTool",
  "description",
  "enabled",
];

function rule(value: unknown): Rule {
  const input = object(value, "each rule");
  only(input, RULE_KEYS, "rule setting");
  const id = input["id"];
  if (typeof id !== "string" || !/^[A-Za-z0-9._-]{1,48}$/u.test(id))
    bad("a rule id is 1 to 48 letters, digits, dots, dashes or underscores");
  const { watch, action, pattern, message } = input;
  if (watch !== "text" && watch !== "tool") bad(`rule "${String(id)}": watch is text or tool`);
  if (action !== "remind" && action !== "hold" && action !== "stop" && action !== "abort")
    bad(`rule "${String(id)}": action is remind, hold, stop or abort`);
  if (
    pattern !== undefined &&
    (typeof pattern !== "string" || pattern.length === 0 || pattern.length > 400)
  )
    bad(`rule "${String(id)}": pattern is a short regular expression`);
  if (message !== undefined && (typeof message !== "string" || message.length > 400))
    bad(`rule "${String(id)}": message is at most 400 characters`);
  const { judge, suggestTool } = input;
  if (
    judge !== undefined &&
    (typeof judge !== "string" || judge.length === 0 || judge.length > 300)
  )
    bad(`rule "${String(id)}": judge is a question of at most 300 characters`);
  if (
    suggestTool !== undefined &&
    (typeof suggestTool !== "string" || suggestTool.length === 0 || suggestTool.length > 100)
  )
    bad(`rule "${String(id)}": suggestTool is a tool name of at most 100 characters`);
  const description = input["description"];
  if (description !== undefined && (typeof description !== "string" || description.length > 160))
    bad(`rule "${String(id)}": description is at most 160 characters`);
  const ignoreCase = flag(input["ignoreCase"], true, "ignoreCase");
  if (typeof pattern === "string") regexp(pattern, ignoreCase);
  const parsed: Rule = {
    id: String(id),
    watch: watch as Rule["watch"],
    action: action as Action,
    ...(typeof pattern === "string" ? { pattern } : {}),
    ignoreCase,
    tools: strings(input["tools"], "tools"),
    paths: strings(input["paths"], "paths"),
    outside: strings(input["outside"], "outside"),
    ...(typeof message === "string" ? { message } : {}),
    ...(typeof judge === "string" ? { judge } : {}),
    ...(typeof suggestTool === "string" ? { suggestTool } : {}),
    ...(typeof description === "string" ? { description } : {}),
    enabled: flag(input["enabled"], true, "enabled"),
  };
  if (parsed.watch === "text" && (judge !== undefined || suggestTool !== undefined))
    bad(`rule "${parsed.id}": judge and suggestTool are for tool rules`);
  if (parsed.action === "abort" && (judge !== undefined || suggestTool !== undefined))
    bad(`rule "${parsed.id}": an abort rule cannot use judge or suggestTool`);
  const conditions = parsed.tools.length + parsed.paths.length + parsed.outside.length;
  if (parsed.watch === "text") {
    if (parsed.pattern === undefined) bad(`rule "${parsed.id}": a text rule needs a pattern`);
    if (parsed.action === "hold") bad(`rule "${parsed.id}": only a tool rule can hold a call`);
    if (conditions > 0) bad(`rule "${parsed.id}": tools, paths and outside are for tool rules`);
  } else if (parsed.action === "abort") {
    if (parsed.pattern === undefined) bad(`rule "${parsed.id}": an abort rule needs a pattern`);
    if (parsed.tools.length > 0)
      bad(`rule "${parsed.id}": an abort rule sees a call's arguments, not its tool`);
  } else if (conditions === 0 && parsed.pattern === undefined)
    bad(`rule "${parsed.id}": a tool rule needs tools, paths, outside or a pattern`);
  return parsed;
}

/** `null`/absent means all defaults; anything unknown or out of range is refused, never guessed. */
export function settings(value: unknown): Settings {
  if (value === null || value === undefined) return DEFAULTS;
  const input = object(value, "settings");
  only(
    input,
    [
      "enabled",
      "maxReminderBytes",
      "repeatMode",
      "repeatGap",
      "interruptMode",
      "builtinRules",
      "disabledRules",
      "judgeEnabled",
      "judgeSeconds",
      "rules",
    ],
    "setting",
  );
  const seconds = input["judgeSeconds"] ?? DEFAULTS.judgeSeconds;
  if (!(Number.isSafeInteger(seconds) && (seconds as number) >= 1 && (seconds as number) <= 4))
    bad("judgeSeconds is a whole number from 1 to 4");
  const bytes = input["maxReminderBytes"];
  if (
    bytes !== undefined &&
    !(Number.isSafeInteger(bytes) && (bytes as number) >= 100 && (bytes as number) <= 8000)
  )
    bad("maxReminderBytes is a whole number from 100 to 8000");
  const mode = input["repeatMode"] ?? DEFAULTS.repeatMode;
  if (mode !== "every" && mode !== "once") bad("repeatMode is every or once");
  const gap = input["repeatGap"] ?? DEFAULTS.repeatGap;
  if (!(Number.isSafeInteger(gap) && (gap as number) >= 0 && (gap as number) <= 50))
    bad("repeatGap is a whole number from 0 to 50");
  const interruptMode = input["interruptMode"] ?? DEFAULTS.interruptMode;
  if (!["never", "text", "tool-calls", "always"].includes(interruptMode as string))
    bad("interruptMode is never, text, tool-calls or always");
  const disabled = strings(input["disabledRules"], "disabledRules");
  const list = input["rules"];
  if (list !== undefined && (!Array.isArray(list) || list.length > 32))
    bad("rules must be a list of at most 32 rules");
  const own = (list as unknown[] | undefined)?.map(rule);
  // `rules` replaces the shipped set; `builtinRules: false` drops the shipped set when `rules` is absent.
  const shipped = flag(input["builtinRules"], true, "builtinRules") ? DEFAULT_RULES : [];
  const base = own ?? shipped;
  if (new Set(base.map((entry) => entry.id)).size !== base.length) bad("rule ids must be unique");
  const rules = base.map((entry) =>
    disabled.includes(entry.id) ? { ...entry, enabled: false } : entry,
  );
  return {
    enabled: flag(input["enabled"], DEFAULTS.enabled, "enabled"),
    maxReminderBytes: (bytes as number | undefined) ?? DEFAULTS.maxReminderBytes,
    repeatMode: mode as Settings["repeatMode"],
    repeatGap: gap as number,
    interruptMode: interruptMode as Settings["interruptMode"],
    judgeEnabled: flag(input["judgeEnabled"], DEFAULTS.judgeEnabled, "judgeEnabled"),
    judgeSeconds: seconds as number,
    rules,
  };
}

const escape = (char: string) => char.replace(/[.+^${}()|[\]\\]/gu, "\\$&");

/** `*` stays inside a folder, `**` crosses folders; a pattern without `/` matches a name anywhere. */
export function glob(source: string): RegExp {
  let text = source.replace(/^\.\//u, "");
  if (text.endsWith("/")) text += "**";
  let out = "";
  for (let index = 0; index < text.length; index++) {
    const char = text[index] ?? "";
    if (char === "*" && text[index + 1] === "*") {
      const slash = text[index + 2] === "/";
      out += slash ? "(?:.*/)?" : ".*";
      index += slash ? 2 : 1;
    } else if (char === "*") out += "[^/]*";
    else if (char === "?") out += "[^/]";
    else out += escape(char);
  }
  return new RegExp(`^${text.includes("/") ? "" : "(?:.*/)?"}${out}$`, "u");
}

/** What the tool rules see of one call. */
export interface Call {
  readonly kind: string;
  /** The MCP/plugin alias, else the kind. */
  readonly name: string;
  /** Workspace-relative file the call touches, when it touches one. */
  readonly path?: string;
  /** "<kind> <target>", arguments included; matched by patterns, never shown. */
  readonly label: string;
  /** The same without arguments, safe to show. */
  readonly what: string;
}

const slashed = (path: string) => path.replaceAll("\\", "/");

/**
 * `path` as path rules see it. On Windows both separators work and names ignore case; elsewhere a
 * backslash is a file-name character and stays.
 */
const relative = (path: string, workspace: string | undefined, windows: boolean): string => {
  const file = windows ? slashed(path) : path;
  const root = windows && workspace ? slashed(workspace).replace(/\/$/u, "") : workspace;
  const prefix = root ? `${root}/` : "";
  const head = file.slice(0, prefix.length);
  const inside = windows ? head.toLowerCase() === prefix.toLowerCase() : head === prefix;
  return (inside ? file.slice(prefix.length) : file).replace(/^\.\//u, "");
};

export function callOf(
  tool: PluginHookTool,
  workspace: string | undefined,
  windows = process.platform === "win32",
): Call {
  switch (tool.kind) {
    case "command":
      return {
        kind: "command",
        name: "command",
        label: `command ${[tool.executable, ...tool.argv].join(" ")}`,
        what: `command ${tool.executable}`,
      };
    case "read":
    case "search":
    case "edit":
    case "write": {
      const path = relative(tool.path, workspace, windows);
      const query = tool.kind === "search" ? ` ${tool.query}` : "";
      return {
        kind: tool.kind,
        name: tool.kind,
        path,
        label: `${tool.kind} ${path}${query}`,
        what: `${tool.kind} ${path}`,
      };
    }
    case "workspace-search":
      return {
        kind: tool.kind,
        name: tool.kind,
        label: `search workspace ${tool.input.query}`,
        what: "search workspace",
      };
    case "skill-resource":
      return {
        kind: tool.kind,
        name: tool.kind,
        label: `skill ${tool.skillId}/${tool.path}`,
        what: `skill ${tool.skillId}`,
      };
    case "mcp-tool":
      return {
        kind: tool.kind,
        name: tool.alias,
        label: `${tool.alias} ${tool.arguments === null ? "" : JSON.stringify(tool.arguments)}`,
        what: `${tool.source} tool ${tool.alias}`,
      };
  }
}

/** A rule with its expressions built once per settings revision. */
export interface Compiled {
  readonly rule: Rule;
  readonly regex: RegExp | undefined;
  readonly paths: readonly RegExp[];
  readonly outside: readonly RegExp[];
}

export const compile = (rules: readonly Rule[]): Compiled[] =>
  rules
    .filter((entry) => entry.enabled)
    .map((entry) => ({
      rule: entry,
      regex: entry.pattern === undefined ? undefined : regexp(entry.pattern, entry.ignoreCase),
      paths: entry.paths.map(glob),
      outside: entry.outside.map(glob),
    }));

/** Every condition the tool rule names must hold. */
export function matchesCall({ rule: entry, regex, paths, outside }: Compiled, call: Call): boolean {
  if (
    entry.tools.length > 0 &&
    !entry.tools.includes(call.kind) &&
    !entry.tools.includes(call.name)
  )
    return false;
  const { path } = call;
  if (paths.length > 0 && !(path !== undefined && paths.some((one) => one.test(path))))
    return false;
  if (outside.length > 0 && !(path !== undefined && !outside.some((one) => one.test(path))))
    return false;
  return regex === undefined || regex.test(call.label);
}

/** The file a streamed tool call names so far: the last `"path": "…"` in its arguments. */
export function streamedPath(
  text: string,
  workspace: string | undefined,
  windows = process.platform === "win32",
): string | undefined {
  let found: string | undefined;
  for (const match of text.matchAll(/"(?:path|file_path)"\s*:\s*"((?:[^"\\]|\\.)*)"/gu))
    found = match[1];
  if (found === undefined) return undefined;
  try {
    return relative(JSON.parse(`"${found}"`) as string, workspace, windows);
  } catch {
    return undefined;
  }
}

/** Whether an abort rule applies to streamed `text`; a call's path conditions need `path` known. */
export function matchesStream(
  { rule: entry, regex, paths, outside }: Compiled,
  source: "text" | "tool-input",
  text: string,
  path: string | undefined,
): boolean {
  if (entry.action !== "abort" || entry.watch !== (source === "text" ? "text" : "tool"))
    return false;
  if (paths.length > 0 && !(path !== undefined && paths.some((one) => one.test(path))))
    return false;
  if (outside.length > 0 && !(path !== undefined && !outside.some((one) => one.test(path))))
    return false;
  return regex?.test(text) === true;
}
