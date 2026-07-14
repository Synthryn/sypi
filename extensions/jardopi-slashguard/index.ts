/**
 * jardopi-slashguard — stop unknown slash-command typos from reaching the LLM.
 *
 * Pi silently forwards an unmatched `/cmd` as a normal user message: `prompt()`
 * tries `_tryExecuteExtensionCommand`, then template/skill expansion no-ops, and
 * the literal text goes to the model (`dist/core/agent-session.js` prompt()) —
 * that is the "/altassain login" incident. Pi emits an `input` event before that
 * expansion (`agent-session.js:794`), and an `input` handler may CANCEL the turn
 * by returning `{ action: "handled" }` (`runner.js emitInput`). This extension
 * uses that cancellation path: it detects a single-token-leading `/name`, and if
 * the name is not a known command it blocks the turn and notifies the user with a
 * nearest-command suggestion. Extension commands are already consumed before the
 * input event, so they never reach here; builtins and skills pass through.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Slash commands Pi handles itself (from `dist/core/slash-commands.js`
 * BUILTIN_SLASH_COMMANDS) plus the hidden `/debug`. Hardcoded per T-076: the
 * list is not re-exported from the package entry, `/debug` is not in it at all,
 * and a fixed set keeps the guard deterministic across Pi versions.
 */
export const BUILTIN_COMMANDS: readonly string[] = [
  "settings",
  "model",
  "scoped-models",
  "export",
  "import",
  "share",
  "copy",
  "name",
  "session",
  "changelog",
  "hotkeys",
  "fork",
  "clone",
  "tree",
  "trust",
  "login",
  "logout",
  "new",
  "compact",
  "resume",
  "reload",
  "quit",
  "debug",
];

/**
 * Extract the leading slash-command name from raw input, or `undefined` when the
 * input is not a single-token-leading slash command. Prose, multi-line text, a
 * slash that is not at column 0 (spaces before it), and paths like `/usr/bin`
 * all return `undefined` and pass through untouched.
 */
export function parseSlashCommand(raw: string): string | undefined {
  // The slash must lead: anything before it (spaces, prose) means it is not a
  // command attempt. This also mirrors Pi's own `text.startsWith("/")` gate.
  if (!raw.startsWith("/")) return undefined;
  // raw begins with "/", so trim() only strips a trailing tail, never the slash.
  const trimmed = raw.trim();
  // Multi-line input is never a command attempt.
  if (trimmed.includes("\n")) return undefined;
  const match = /^\/([a-z0-9_:-]+)(?:\s[\s\S]*)?$/.exec(trimmed);
  return match?.[1];
}

/**
 * A command name is known if it is a `/skill:` invocation (always allowed as an
 * escape hatch), a Pi builtin, or one of the currently-registered commands.
 */
export function isKnownCommand(name: string, commandNames: readonly string[]): boolean {
  if (name.startsWith("skill:")) return true;
  if (BUILTIN_COMMANDS.includes(name)) return true;
  return commandNames.includes(name);
}

/** Levenshtein edit distance between two strings. */
export function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  // Rolling two-row DP. Every indexed read below is in-bounds by construction;
  // the `?? 0` fallbacks exist only to satisfy noUncheckedIndexedAccess.
  let prev: number[] = [];
  for (let j = 0; j <= n; j++) prev.push(j);
  for (let i = 1; i <= m; i++) {
    const curr: number[] = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      const deletion = (prev[j] ?? 0) + 1;
      const insertion = (curr[j - 1] ?? 0) + 1;
      const substitution = (prev[j - 1] ?? 0) + cost;
      curr.push(Math.min(deletion, insertion, substitution));
    }
    prev = curr;
  }
  return prev[n] ?? 0;
}

/**
 * Pick the candidate closest to `name`, or `undefined` when nothing is near
 * enough (distance must be within half the typed length, min 2) — this keeps
 * "did you mean" honest for 1-2 char typos and silent for gibberish.
 */
export function suggestCommand(name: string, candidates: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const distance = levenshtein(name, candidate);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  const threshold = Math.max(2, Math.floor(name.length / 2));
  return best !== undefined && bestDistance <= threshold ? best : undefined;
}

export default function (pi: ExtensionAPI): void {
  pi.on("input", (event, ctx) => {
    const name = parseSlashCommand(event.text);
    if (name === undefined) return { action: "continue" };
    const commandNames = pi.getCommands().map((command) => command.name);
    if (isKnownCommand(name, commandNames)) return { action: "continue" };
    // Unknown slash command — cancel the turn so it never reaches the model.
    const suggestion = suggestCommand(name, [...BUILTIN_COMMANDS, ...commandNames]);
    const hint = suggestion === undefined ? "" : ` - did you mean /${suggestion}?`;
    ctx.ui.notify(`unknown command /${name}${hint}`, "warning");
    return { action: "handled" };
  });
}
