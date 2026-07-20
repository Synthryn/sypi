/**
 * jardopi-sandbox/analyze — the shadow-mode observer.
 *
 * A bounded, deterministic static scan of a bash command for writes that land
 * OUTSIDE the sandbox boundary (cwd + temp + trusted folders). It powers the
 * observe-before-enforce on-ramp: in `shadow` mode this only reports ("this
 * command wanted to write outside cwd"), it never blocks and never modifies the
 * command, so a false positive costs one advisory line and nothing more.
 *
 * This is a HEURISTIC, not a shell parser — it recognises the high-signal write
 * shapes (redirections and the common write verbs) and resolves their targets.
 * It is deliberately not exhaustive: the SOUND boundary is the kernel seatbelt
 * of `enforce` mode; this scan's only job is to make the intent visible cheaply.
 * It is O(tokens) and capped, so it never slows bash.
 */
import { homedir } from "node:os";
import { isAbsolute, resolve, sep } from "node:path";

/** One out-of-boundary write the scan flagged. */
export interface WriteIntent {
  /** The resolved absolute target path. */
  target: string;
  /** Short human phrase for the write shape (e.g. "redirection `>`"). */
  reason: string;
}

/** Cap on tokens scanned and intents returned — the scan stays cheap and bounded. */
const MAX_TOKENS = 400;
const MAX_INTENTS = 12;

/** Redirection operators whose following word is a write target. */
const REDIRECTS = new Set([">", ">>", "1>", "2>", "&>", ">&", ">|", "1>>", "2>>", "&>>"]);

/** Write verbs whose LAST non-flag argument is the destination. */
const DEST_LAST_VERBS = new Set(["cp", "mv", "install", "rsync"]);

/** Write verbs whose every non-flag argument is a target (create/delete/touch). */
const DEST_ALL_VERBS = new Set([
  "tee",
  "touch",
  "mkdir",
  "mkfifo",
  "rm",
  "rmdir",
  "unlink",
  "shred",
  "truncate",
  "ln",
]);

/** Device / stream targets that are never "outside" — writing them is normal. */
function isDeviceOrStream(target: string): boolean {
  return (
    target === "-" ||
    target === "/dev/stdout" ||
    target === "/dev/stderr" ||
    target.startsWith("/dev/fd/") ||
    target === "/dev/null" ||
    target === "/dev/tty"
  );
}

/**
 * Tokenize a command on whitespace while keeping simple single/double-quoted
 * runs intact, so `> "my dir/x"` yields one target token. Not a full shell
 * lexer — good enough to locate redirect and verb targets. Bounded by
 * {@link MAX_TOKENS}.
 */
export function tokenize(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | undefined;
  let has = false;
  for (const ch of command) {
    if (tokens.length >= MAX_TOKENS) break;
    if (quote !== undefined) {
      if (ch === quote) quote = undefined;
      else current += ch;
      has = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\n") {
      if (has) {
        tokens.push(current);
        current = "";
        has = false;
      }
      continue;
    }
    current += ch;
    has = true;
  }
  if (has) tokens.push(current);
  return tokens;
}

/** Resolve a target path against cwd, expanding a leading `~`. */
function resolveTarget(raw: string, cwd: string): string {
  if (raw === "~" || raw.startsWith("~/")) {
    return resolve(homedir(), raw.slice(1).replace(/^\/+/, ""));
  }
  if (isAbsolute(raw)) return resolve(raw);
  return resolve(cwd, raw);
}

/** Is `target` inside any of the canonical `roots`? */
export function isInsideRoots(target: string, roots: readonly string[]): boolean {
  return roots.some((root) => target === root || target.startsWith(root + sep));
}

/**
 * Add the de-`/private` alias of each root so a target the shell resolves to the
 * pre-symlink path (`/tmp/x`, `/var/folders/...`) still matches a root that was
 * canonicalized to its real path (`/private/tmp`, `/private/var/folders`). Pure
 * string work — no filesystem I/O in the hot path — since the analyzer resolves
 * targets with `path.resolve` (which does not follow symlinks). Without this,
 * ordinary temp/cwd writes would be false-flagged on every macOS command.
 */
export function withSymlinkAliases(roots: readonly string[]): string[] {
  const out = new Set(roots);
  for (const root of roots) {
    if (root.startsWith("/private/")) out.add(root.slice("/private".length));
  }
  return [...out];
}

/** Split a redirect that is glued to its target (`>file`, `2>file`) into parts. */
function splitGluedRedirect(token: string): { op: string; target: string } | undefined {
  const match = /^(\d*&?>{1,2}\|?)(.+)$/.exec(token);
  if (match === null) return undefined;
  const op = match[1];
  const target = match[2];
  if (op === undefined || target === undefined || !REDIRECTS.has(op.replace("|", ""))) {
    return undefined;
  }
  return { op, target };
}

/** Base name of a command word (`/usr/bin/cp` -> `cp`), first token only. */
function verbOf(token: string): string {
  return token.slice(token.lastIndexOf("/") + 1);
}

/**
 * Scan `command` for writes landing outside `roots` (already canonicalized
 * absolute paths). Returns the flagged targets, capped and de-duplicated. Reads,
 * in-boundary writes, and device/stream targets are not flagged.
 */
export function analyzeWriteIntent(
  command: string,
  cwd: string,
  roots: readonly string[],
): WriteIntent[] {
  const tokens = tokenize(command);
  const checkRoots = withSymlinkAliases(roots);
  const intents: WriteIntent[] = [];
  const seen = new Set<string>();

  const flag = (raw: string, reason: string): void => {
    if (intents.length >= MAX_INTENTS) return;
    if (raw === "" || isDeviceOrStream(raw)) return;
    const target = resolveTarget(raw, cwd);
    if (isDeviceOrStream(raw) || isInsideRoots(target, checkRoots)) return;
    if (seen.has(target)) return;
    seen.add(target);
    intents.push({ target, reason });
  };

  const verb = tokens.length > 0 ? verbOf(tokens[0] ?? "") : "";
  const destLast = DEST_LAST_VERBS.has(verb);
  const destAll = DEST_ALL_VERBS.has(verb);
  const argTargets: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined) continue;

    if (REDIRECTS.has(token)) {
      flag(tokens[i + 1] ?? "", `redirection \`${token}\``);
      i += 1;
      continue;
    }
    const glued = splitGluedRedirect(token);
    if (glued !== undefined) {
      flag(glued.target, `redirection \`${glued.op}\``);
      continue;
    }
    // `dd of=path`
    if (verb === "dd" && token.startsWith("of=")) {
      flag(token.slice(3), "dd output `of=`");
      continue;
    }
    // in-place edit: `sed -i` / `perl -i`, remaining file args are rewritten.
    if ((verb === "sed" || verb === "perl") && (token === "-i" || token.startsWith("-i"))) {
      for (const arg of tokens.slice(i + 1)) {
        if (!arg.startsWith("-")) flag(arg, `in-place edit \`${verb} -i\``);
      }
      continue;
    }
    if ((destLast || destAll) && i > 0 && !token.startsWith("-")) argTargets.push(token);
  }

  if (destAll) {
    for (const target of argTargets) flag(target, `\`${verb}\` target`);
  } else if (destLast) {
    const dst = argTargets[argTargets.length - 1];
    if (dst !== undefined) flag(dst, `\`${verb}\` destination`);
  }

  return intents;
}
