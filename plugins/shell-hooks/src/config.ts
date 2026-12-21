import { createHash } from "node:crypto";

/**
 * When a hook runs: before or after a tool call, when a prompt is sent, when a turn ends, before the
 * first message of a session, when the host asks for an approval, or after a turn to feed the status line.
 */
type HookEvent =
  | "pre-tool"
  | "post-tool"
  | "prompt"
  | "turn-end"
  | "session-start"
  | "approval"
  | "status";
export const EVENTS: readonly HookEvent[] = [
  "pre-tool",
  "post-tool",
  "prompt",
  "turn-end",
  "session-start",
  "approval",
  "status",
];

/**
 * Longest timeout in seconds per event. Before a tool call and on a prompt the host waits for the
 * answer and gives up after 5 s, so those hooks must be quicker; the others run on an event the
 * host delivers with up to 30 s.
 */
const MAX_TIMEOUT: Readonly<Record<HookEvent, number>> = {
  "pre-tool": 4,
  prompt: 4,
  "post-tool": 25,
  "turn-end": 25,
  // Runs inside the first prompt's request hook, so it has the same 5 s budget.
  "session-start": 4,
  approval: 25,
  status: 25,
};
const DEFAULT_TIMEOUT: Readonly<Record<HookEvent, number>> = {
  "pre-tool": 4,
  prompt: 4,
  "post-tool": 20,
  "turn-end": 20,
  "session-start": 4,
  approval: 20,
  status: 10,
};

/** One user-written hook, exactly as it is set under Settings > Plugins tab > Package settings > Shell hooks settings. */
export interface Hook {
  readonly id: string;
  readonly event: HookEvent;
  /** Tool events: globs matched against the tool name or the file it touches. Empty means every call. */
  readonly matcher: readonly string[];
  /** The program and its arguments, run without a shell. `{path}` in an argument is the call's file. */
  readonly command: readonly string[];
  readonly timeoutMs: number;
  readonly enabled: boolean;
  /**
   * What a hook that failed does (crash, timeout, odd exit code): before a tool call or a prompt,
   * deny it; at the end of a turn, keep the agent working instead of letting it finish.
   */
  readonly failure: "allow" | "deny";
  /** Whether the output goes to the model on its next request. */
  readonly feedback: boolean;
  /** The user's reviewed grant for exactly this event, matcher and command (see `grantOf`). */
  readonly grant: string | undefined;
}

export interface Settings {
  readonly enabled: boolean;
  /** Each hook's output is cut to this many bytes (after redaction). */
  readonly maxOutputBytes: number;
  /** All the output added to one model request is cut to this many bytes. */
  readonly maxContextBytes: number;
  /** How long a model request waits for after-call hooks of the calls it follows, in ms. */
  readonly settleMs: number;
  readonly hooks: readonly Hook[];
}

export const DEFAULTS: Settings = {
  enabled: true,
  maxOutputBytes: 2000,
  maxContextBytes: 4000,
  settleMs: 3000,
  hooks: [],
};

/**
 * What the user approves: a digest of the event, matcher and command. Changing any of them
 * invalidates the grant, so a hook never runs something the user did not see.
 */
export const grantOf = (entry: Pick<Hook, "event" | "matcher" | "command">): string =>
  createHash("sha256")
    .update(JSON.stringify([entry.event, entry.matcher, entry.command]))
    .digest("hex")
    .slice(0, 12);

export const granted = (entry: Hook): boolean => entry.grant === grantOf(entry);

const bad = (what: string): never => {
  throw new Error(`Invalid shell-hooks settings: ${what}`);
};
const object = (value: unknown, what: string): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : bad(`${what} must be an object`);
const only = (input: Record<string, unknown>, allowed: readonly string[], what: string) => {
  for (const key of Object.keys(input)) if (!allowed.includes(key)) bad(`unknown ${what} "${key}"`);
};
const flag = (value: unknown, fallback: boolean, what: string): boolean =>
  value === undefined
    ? fallback
    : typeof value === "boolean"
      ? value
      : bad(`${what} is true or false`);
const whole = (value: unknown, fallback: number, min: number, max: number, what: string) =>
  value === undefined
    ? fallback
    : Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max
      ? (value as number)
      : bad(`${what} is a whole number from ${min} to ${max}`);
const strings = (value: unknown, what: string, max: number): readonly string[] => {
  if (value === undefined) return [];
  const list = typeof value === "string" ? [value] : value;
  if (!Array.isArray(list) || list.length > max) return bad(`${what} must be a short list`);
  for (const item of list)
    if (typeof item !== "string" || item.length === 0 || item.length > 400 || item.includes("\0"))
      bad(`${what} holds short, non-empty strings`);
  return list as string[];
};

const HOOK_KEYS = [
  "id",
  "event",
  "matcher",
  "command",
  "timeout",
  "enabled",
  "failure",
  "feedback",
  "grant",
];

function hook(value: unknown): Hook {
  const input = object(value, "each hook");
  only(input, HOOK_KEYS, "hook setting");
  const id = input["id"];
  if (typeof id !== "string" || !/^[A-Za-z0-9._-]{1,48}$/u.test(id))
    bad("a hook id is 1 to 48 letters, digits, dots, dashes or underscores");
  const name = String(id);
  const event = input["event"];
  if (!EVENTS.includes(event as HookEvent))
    return bad(`hook "${name}": event is ${EVENTS.join(", ")}`);
  const kind = event as HookEvent;
  const matcher = strings(input["matcher"], `hook "${name}" matcher`, 16);
  const tool = kind === "pre-tool" || kind === "post-tool";
  if (matcher.length > 0 && !tool)
    bad(`hook "${name}": a matcher is for pre-tool and post-tool hooks`);
  const command = strings(input["command"], `hook "${name}" command`, 32);
  if (command.length === 0) bad(`hook "${name}": command is the program and its arguments`);
  if (!tool && command.some((part) => part.includes("{path}")))
    bad(`hook "${name}": {path} is for pre-tool and post-tool hooks`);
  const failure: unknown = input["failure"] ?? "allow";
  if (failure !== "allow" && failure !== "deny") bad(`hook "${name}": failure is allow or deny`);
  if (
    failure === "deny" &&
    (kind === "post-tool" || kind === "session-start" || kind === "approval" || kind === "status")
  )
    bad(`hook "${name}": failure deny is for pre-tool, prompt and turn-end hooks`);
  // A turn-end hook that keeps the agent working has to tell it why.
  const feedback = flag(
    input["feedback"],
    kind === "turn-end"
      ? failure === "deny"
      : kind !== "pre-tool" && kind !== "approval" && kind !== "status",
    "feedback",
  );
  if (feedback && kind === "status")
    bad(
      `hook "${name}": a status hook shows its first line on the status line; it has no feedback`,
    );
  if (feedback && kind === "pre-tool")
    bad(`hook "${name}": a pre-tool hook answers allow or deny; it has no feedback`);
  const grant = input["grant"];
  if (grant !== undefined && (typeof grant !== "string" || grant.length > 64))
    bad(`hook "${name}": grant is the text /hooks shows`);
  const max = MAX_TIMEOUT[kind];
  const seconds = whole(input["timeout"], DEFAULT_TIMEOUT[kind], 1, max, `hook "${name}" timeout`);
  return {
    id: name,
    event: kind,
    matcher,
    command,
    timeoutMs: seconds * 1000,
    enabled: flag(input["enabled"], true, "enabled"),
    failure: failure as Hook["failure"],
    feedback,
    grant: grant as string | undefined,
  };
}

/** `null`/absent means no hooks; anything unknown or out of range is refused, never guessed. */
export function settings(value: unknown): Settings {
  if (value === null || value === undefined) return DEFAULTS;
  const input = object(value, "settings");
  only(input, ["enabled", "maxOutputBytes", "maxContextBytes", "settleMs", "hooks"], "setting");
  const list = input["hooks"];
  if (list !== undefined && (!Array.isArray(list) || list.length > 32))
    bad("hooks must be a list of at most 32 hooks");
  const hooks = ((list ?? []) as unknown[]).map(hook);
  if (new Set(hooks.map((entry) => entry.id)).size !== hooks.length) bad("hook ids must be unique");
  return {
    enabled: flag(input["enabled"], DEFAULTS.enabled, "enabled"),
    maxOutputBytes: whole(
      input["maxOutputBytes"],
      DEFAULTS.maxOutputBytes,
      100,
      16000,
      "maxOutputBytes",
    ),
    maxContextBytes: whole(
      input["maxContextBytes"],
      DEFAULTS.maxContextBytes,
      100,
      32000,
      "maxContextBytes",
    ),
    settleMs: whole(input["settleMs"], DEFAULTS.settleMs, 0, 4000, "settleMs"),
    hooks,
  };
}
