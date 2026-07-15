/**
 * jardopi-permissions/guard — semantic Bash command inspection (T-052).
 *
 * Tokenizes and normalizes a bash command line — splits `&&`/`||`/`;`/`|`/`&`
 * chains, removes quoting tricks, unwraps `sudo`/`env`/`xargs`/`timeout`/
 * `nice`/`eval`/`bash -c "…"` wrappers, extracts `$(…)`/backtick command
 * substitutions and `<(…)`/`>(…)` process substitutions — into a flat list of
 * simple commands, then matches
 * destructive intents regardless of flag order or obfuscation: `rm -rf` on
 * risky paths, `git push --force`, history rewrite, `git clean -f`, disk
 * wipes, recursive chmod/chown, `curl … | sh`. Modeled on
 * kenryu42/cc-safety-net (MIT), reimplemented natively. Guard hits are
 * ask-level: only explicit ruleset rules hard-allow or hard-deny.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { commandGlobMatches, stateDir } from "../../core/index.ts";

/** How a simple command chains onto the previous one ("sub" = substitution). */
export type Connector = "start" | "&&" | "||" | ";" | "|" | "&" | "sub";

export interface SimpleCommand {
  /** Wrapper-stripped argv with quotes removed. */
  argv: string[];
  /** argv joined with single spaces — the string permission globs match. */
  text: string;
  connector: Connector;
  /** The command name is produced by a `$(…)`/backtick substitution at runtime. */
  dynamicCommand: boolean;
  /** The dynamic command is the output of a network download (`$(curl …)`). */
  downloadExec: boolean;
  /** Arguments arrive via stdin (`xargs`) — targets unknown statically. */
  viaXargs: boolean;
}

export interface GuardHit {
  /** Pattern id (built-in or custom) — disable per profile via guard config. */
  id: string;
  /** Human-readable danger description. */
  reason: string;
  /** The normalized offending command. */
  command: string;
}

// ---------------------------------------------------------------------------
// Tokenizer: command string → raw segments (tokens + connector + substitutions)
// ---------------------------------------------------------------------------

interface Token {
  text: string;
  /** Token begins with a command substitution — its value is dynamic. */
  sub: boolean;
}

interface RawSegment {
  tokens: Token[];
  connector: Connector;
  /** Raw inner strings of `$(…)`/backtick substitutions in this segment. */
  substitutions: string[];
}

/** Read a `$(…)` body starting after the opening paren; returns [inner, end]. */
function readSubstitution(input: string, start: number): [string, number] {
  let depth = 1;
  let i = start;
  while (i < input.length && depth > 0) {
    const c = input[i];
    if (c === "(") depth += 1;
    else if (c === ")") depth -= 1;
    if (depth > 0) i += 1;
  }
  return [input.slice(start, i), Math.min(i + 1, input.length)];
}

/** Read a backtick body starting after the opening backtick. */
function readBacktick(input: string, start: number): [string, number] {
  let i = start;
  while (i < input.length && input[i] !== "`") i += 1;
  return [input.slice(start, i), Math.min(i + 1, input.length)];
}

function splitSegments(input: string): RawSegment[] {
  const segments: RawSegment[] = [];
  let tokens: Token[] = [];
  let substitutions: string[] = [];
  let connector: Connector = "start";
  let cur = "";
  let curSub = false;
  let started = false;

  const pushToken = (): void => {
    if (started) tokens.push({ text: cur, sub: curSub });
    cur = "";
    curSub = false;
    started = false;
  };
  const pushSegment = (next: Connector): void => {
    pushToken();
    segments.push({ tokens, connector, substitutions });
    tokens = [];
    substitutions = [];
    connector = next;
  };
  const takeSubstitution = (i: number): number => {
    // `$(…)` / `<(…)` / `>(…)` — record the inner command and keep the
    // literal text in the token.
    if (cur === "") curSub = true;
    started = true;
    const [inner, end] = readSubstitution(input, i + 2);
    substitutions.push(inner);
    cur += input.slice(i, end);
    return end;
  };
  const takeBacktick = (i: number): number => {
    if (cur === "") curSub = true;
    started = true;
    const [inner, end] = readBacktick(input, i + 1);
    substitutions.push(inner);
    cur += input.slice(i, end);
    return end;
  };

  let i = 0;
  const n = input.length;
  while (i < n) {
    const ch = input[i] ?? "";
    if (ch === "'") {
      started = true;
      i += 1;
      while (i < n && input[i] !== "'") {
        cur += input[i] ?? "";
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      started = true;
      i += 1;
      while (i < n && input[i] !== '"') {
        const c = input[i] ?? "";
        if (c === "\\" && i + 1 < n) {
          const next = input[i + 1] ?? "";
          if (next === '"' || next === "\\" || next === "$" || next === "`") {
            cur += next;
            i += 2;
            continue;
          }
          cur += c;
          i += 1;
          continue;
        }
        if (c === "$" && input[i + 1] === "(") {
          i = takeSubstitution(i);
          continue;
        }
        if (c === "`") {
          i = takeBacktick(i);
          continue;
        }
        cur += c;
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === "\\" && i + 1 < n) {
      cur += input[i + 1] ?? "";
      started = true;
      i += 2;
      continue;
    }
    if (ch === "$" && input[i + 1] === "(") {
      i = takeSubstitution(i);
      continue;
    }
    // Process substitution `<(…)` / `>(…)` — the body runs, so treat it like
    // a command substitution (otherwise dropRedirects would eat `<` + command).
    if ((ch === "<" || ch === ">") && input[i + 1] === "(") {
      i = takeSubstitution(i);
      continue;
    }
    if (ch === "`") {
      i = takeBacktick(i);
      continue;
    }
    if (ch === " " || ch === "\t") {
      pushToken();
      i += 1;
      continue;
    }
    if (ch === "\n") {
      pushSegment(";");
      i += 1;
      continue;
    }
    if (ch === "&") {
      if (input[i + 1] === "&") {
        pushSegment("&&");
        i += 2;
        continue;
      }
      if (input[i + 1] === ">") {
        // `&>`/`&>>` redirect — keep in the token for the redirect filter.
        cur += "&";
        started = true;
        i += 1;
        continue;
      }
      if (cur.endsWith(">") || cur.endsWith("<")) {
        // `2>&1`, `>&2` — part of a redirect token, not a control operator.
        cur += "&";
        i += 1;
        continue;
      }
      pushSegment("&");
      i += 1;
      continue;
    }
    if (ch === "|") {
      if (input[i + 1] === "|") {
        pushSegment("||");
        i += 2;
        continue;
      }
      pushSegment("|");
      i += input[i + 1] === "&" ? 2 : 1; // `|&` pipes stderr too
      continue;
    }
    if (ch === ";") {
      pushSegment(";");
      i += 1;
      continue;
    }
    if (ch === "(") {
      // Subshell open — only meaningful at a command boundary; drop the paren.
      pushToken();
      i += 1;
      continue;
    }
    if (ch === ")") {
      pushToken();
      i += 1;
      continue;
    }
    cur += ch;
    started = true;
    i += 1;
  }
  pushSegment("start"); // flush the final segment (its stored connector applies)
  return segments;
}

// ---------------------------------------------------------------------------
// Normalizer: raw segments → simple commands (wrappers unwrapped)
// ---------------------------------------------------------------------------

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
const DOWNLOADERS = new Set(["curl", "wget", "fetch", "aria2c"]);
/** Interpreters that execute their stdin when piped into. */
const PIPE_SHELLS = new Set([...SHELLS, "python", "python2", "python3", "perl", "ruby", "node"]);
/** Wrappers whose leading flags never take separate arguments. */
const SIMPLE_WRAPPERS = new Set(["command", "builtin", "exec", "nohup", "time", "stdbuf"]);
const XARGS_ARG_FLAGS = new Set(["-n", "-I", "-P", "-d", "-L", "-s", "-E", "--max-args"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** Basename of a command word (`/bin/rm` → `rm`). */
function base(word: string | undefined): string {
  if (word === undefined) return "";
  return word.slice(word.lastIndexOf("/") + 1);
}

/** Drop redirection tokens (and their file targets) from a token list. */
function dropRedirects(tokens: readonly Token[]): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === undefined) continue;
    const text = t.text;
    if (text === "{" || text === "}" || text === "!") continue;
    if (/^\d*(>{1,2}|<{1,3})&\d*$/.test(text)) continue; // 2>&1, >&2
    if (/^(\d*(>{1,2}|<{1,3})|&>{1,2})$/.test(text)) {
      i += 1; // bare operator: also skip its target
      continue;
    }
    if (/^(\d*(>{1,2}|<{1,3})|&>{1,2})[^<>&].*$/.test(text)) continue; // >file, 2>/dev/null
    out.push(t);
  }
  return out;
}

interface Stripped {
  argv: string[];
  viaXargs: boolean;
  dynamic: boolean;
  /** A wrapped command string (`bash -c "…"`, `eval …`) to re-parse. */
  nested?: string;
}

function stripWrappers(tokensIn: readonly Token[]): Stripped {
  let tokens = dropRedirects(tokensIn);
  let viaXargs = false;
  for (let step = 0; step < 25 && tokens.length > 0; step += 1) {
    const head = tokens[0];
    if (head === undefined) break;
    if (ASSIGNMENT.test(head.text)) {
      tokens = tokens.slice(1);
      continue;
    }
    const name = base(head.text);
    if (name === "sudo" || name === "doas") {
      tokens = tokens.slice(1);
      while (tokens[0]?.text.startsWith("-") === true) {
        const flag = tokens[0]?.text ?? "";
        tokens = tokens.slice(1);
        if ((flag === "-u" || flag === "-g" || flag === "-p") && tokens.length > 0) {
          tokens = tokens.slice(1);
        }
      }
      continue;
    }
    if (SIMPLE_WRAPPERS.has(name)) {
      tokens = tokens.slice(1);
      while (tokens[0]?.text.startsWith("-") === true) tokens = tokens.slice(1);
      continue;
    }
    if (name === "nice") {
      tokens = tokens.slice(1);
      while (tokens[0]?.text.startsWith("-") === true) {
        const flag = tokens[0]?.text ?? "";
        tokens = tokens.slice(1);
        if (flag === "-n" && tokens.length > 0) tokens = tokens.slice(1);
      }
      continue;
    }
    if (name === "env") {
      tokens = tokens.slice(1);
      while (tokens.length > 0) {
        const t = tokens[0]?.text ?? "";
        if (t === "--") {
          tokens = tokens.slice(1);
          break;
        }
        if (t === "-u" || t === "-C" || t === "-S") {
          tokens = tokens.slice(2);
          continue;
        }
        if (t.startsWith("-")) {
          tokens = tokens.slice(1);
          continue;
        }
        if (ASSIGNMENT.test(t)) {
          tokens = tokens.slice(1);
          continue;
        }
        break;
      }
      continue;
    }
    if (name === "timeout") {
      tokens = tokens.slice(1);
      while (tokens[0]?.text.startsWith("-") === true) {
        const flag = tokens[0]?.text ?? "";
        tokens = tokens.slice(1);
        if ((flag === "-k" || flag === "-s") && tokens.length > 0) tokens = tokens.slice(1);
      }
      if (tokens.length > 0) tokens = tokens.slice(1); // the DURATION positional
      continue;
    }
    if (name === "xargs") {
      viaXargs = true;
      tokens = tokens.slice(1);
      while (tokens[0]?.text.startsWith("-") === true) {
        const flag = tokens[0]?.text ?? "";
        tokens = tokens.slice(1);
        if (XARGS_ARG_FLAGS.has(flag) && tokens.length > 0) tokens = tokens.slice(1);
      }
      continue;
    }
    if (name === "eval") {
      const rest = tokens
        .slice(1)
        .map((t) => t.text)
        .join(" ");
      return { argv: [], viaXargs, dynamic: false, nested: rest };
    }
    if (SHELLS.has(name)) {
      const idx = tokens.findIndex((t, at) => at > 0 && t.text === "-c");
      const arg = idx >= 0 ? tokens[idx + 1] : undefined;
      if (arg !== undefined) return { argv: [], viaXargs, dynamic: false, nested: arg.text };
      break; // plain `bash` / `bash script.sh` — keep as-is
    }
    break;
  }
  return {
    argv: tokens.map((t) => t.text),
    viaXargs,
    dynamic: tokens[0]?.sub === true,
  };
}

/**
 * Normalize a full bash command line into a flat list of simple commands.
 * Substitution bodies are appended right after their host segment with
 * connector "sub"; `bash -c` / `eval` bodies replace their wrapper in place.
 */
export function normalize(command: string, depth = 0): SimpleCommand[] {
  if (depth > 4) return [];
  const out: SimpleCommand[] = [];
  for (const seg of splitSegments(command)) {
    const stripped = stripWrappers(seg.tokens);
    const subCommands = seg.substitutions.flatMap((s) => normalize(s, depth + 1));
    if (stripped.nested !== undefined) {
      normalize(stripped.nested, depth + 1).forEach((c, idx) => {
        out.push(idx === 0 ? { ...c, connector: seg.connector } : c);
      });
    } else if (stripped.argv.length > 0) {
      const first = subCommands[0];
      out.push({
        argv: stripped.argv,
        text: stripped.argv.join(" "),
        connector: seg.connector,
        dynamicCommand: stripped.dynamic,
        downloadExec:
          stripped.dynamic && first !== undefined && DOWNLOADERS.has(base(first.argv[0])),
        viaXargs: stripped.viaXargs,
      });
    }
    subCommands.forEach((c, idx) => {
      out.push(idx === 0 ? { ...c, connector: "sub" } : c);
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Destructive-intent patterns
// ---------------------------------------------------------------------------

/** Combined short-flag characters (`-rf` → r,f); stops at `--`. */
function flagChars(args: readonly string[]): Set<string> {
  const set = new Set<string>();
  for (const a of args) {
    if (a === "--") break;
    if (/^-[A-Za-z0-9]+$/.test(a)) for (const c of a.slice(1)) set.add(c);
  }
  return set;
}

/** Long flags with any `=value` stripped; stops at `--`. */
function longFlags(args: readonly string[]): Set<string> {
  const set = new Set<string>();
  for (const a of args) {
    if (a === "--") break;
    if (a.startsWith("--")) set.add(a.split("=")[0] ?? a);
  }
  return set;
}

/** Non-flag arguments (everything after a `--` separator counts). */
function positionals(args: readonly string[]): string[] {
  const out: string[] = [];
  let sepSeen = false;
  for (const a of args) {
    if (!sepSeen && a === "--") {
      sepSeen = true;
      continue;
    }
    if (!sepSeen && a.startsWith("-") && a !== "-") continue;
    out.push(a);
  }
  return out;
}

/** Git subcommand after global options like `-C <path>` / `-c k=v`. */
function gitSubcommand(argv: readonly string[]): { sub: string | undefined; rest: string[] } {
  let i = 1;
  while (i < argv.length) {
    const a = argv[i];
    if (a === undefined) break;
    if (a === "-C" || a === "-c") {
      i += 2;
      continue;
    }
    if (a.startsWith("-")) {
      i += 1;
      continue;
    }
    return { sub: a, rest: argv.slice(i + 1) };
  }
  return { sub: undefined, rest: [] };
}

/**
 * Canonical command text for ruleset matching: strips git's *global* flags
 * (`-c key=val`, `-C path`, `--git-dir=…`, `--no-pager`, …) so a deny glob like
 * `git push**` still matches a flag-prefixed invocation such as
 * `git -c core.editor=x push`. Without this, a `git -c …`/`git -C …` prefix
 * slips past every git rule (the catastrophic floor already strips these via
 * `gitSubcommand`, so only routine profile denies leaked). Non-git commands
 * return their text unchanged.
 */
export function canonicalCommandText(cmd: SimpleCommand): string {
  if (cmd.argv[0] !== "git") return cmd.text;
  const { sub, rest } = gitSubcommand(cmd.argv);
  if (sub === undefined) return cmd.text;
  return rest.length > 0 ? `git ${sub} ${rest.join(" ")}` : `git ${sub}`;
}

const SYSTEM_ROOTS = new Set([
  "Applications",
  "Library",
  "System",
  "Users",
  "Volumes",
  "bin",
  "boot",
  "dev",
  "etc",
  "home",
  "lib",
  "lib64",
  "opt",
  "private",
  "root",
  "sbin",
  "srv",
  "sys",
  "usr",
  "var",
]);

/** Is a deletion target catastrophic (root, home, cwd, system dirs, globs)? */
export function isRiskyPath(raw: string): boolean {
  let p = raw;
  if (/^\/+$/.test(p)) return true; // "/", "//", "///" — all resolve to root
  if (p.length > 1) p = p.replace(/\/+$/, "");
  if (p === "") return false;
  if (p === "/" || p === "/*") return true;
  if (p === "~" || p === "~/*") return true;
  if (p === "$HOME" || p === "${HOME}" || p === "$HOME/*" || p === "${HOME}/*") return true;
  if (p === "." || p === ".." || p === "*" || p === "./*" || p === "../*") return true;
  if (p.startsWith("/")) {
    const parts = p.split("/").filter((c) => c !== "");
    if (parts.length === 1) return true;
    const first = parts[0];
    if (first !== undefined && SYSTEM_ROOTS.has(first) && parts.length <= 2) return true;
  }
  return false;
}

interface BuiltinPattern {
  id: string;
  test: (cmd: SimpleCommand, all: readonly SimpleCommand[], index: number) => string | undefined;
}

const BUILTIN_PATTERNS: readonly BuiltinPattern[] = [
  {
    id: "rm-recursive-force",
    test: (cmd) => {
      if (base(cmd.argv[0]) !== "rm") return undefined;
      const args = cmd.argv.slice(1);
      const shorts = flagChars(args);
      const longs = longFlags(args);
      if (longs.has("--no-preserve-root")) return "rm --no-preserve-root";
      const recursive = shorts.has("r") || shorts.has("R") || longs.has("--recursive");
      const force = shorts.has("f") || longs.has("--force");
      if (!recursive || !force) return undefined;
      if (cmd.viaXargs) return "rm -rf with targets piped from stdin (xargs)";
      const risky = positionals(args).find(isRiskyPath);
      return risky === undefined ? undefined : `rm -rf on risky path "${risky}"`;
    },
  },
  {
    id: "git-force-push",
    test: (cmd) => {
      if (base(cmd.argv[0]) !== "git") return undefined;
      const { sub, rest } = gitSubcommand(cmd.argv);
      if (sub !== "push") return undefined;
      const force = flagChars(rest).has("f") || longFlags(rest).has("--force");
      return force ? "git push --force (remote history overwrite)" : undefined;
    },
  },
  {
    id: "git-push-remote-delete",
    test: (cmd) => {
      if (base(cmd.argv[0]) !== "git") return undefined;
      const { sub, rest } = gitSubcommand(cmd.argv);
      if (sub !== "push") return undefined;
      const longs = longFlags(rest);
      if (longs.has("--delete") || flagChars(rest).has("d")) {
        return "git push --delete (removes a remote branch/ref)";
      }
      if (longs.has("--mirror")) return "git push --mirror (force-syncs, can delete remote refs)";
      // Deletion by refspec: a positional of the form `:ref` (empty source).
      if (positionals(rest).some((token) => token.startsWith(":"))) {
        return "git push :ref (deletes a remote ref)";
      }
      return undefined;
    },
  },
  {
    id: "git-hard-reset",
    test: (cmd) => {
      if (base(cmd.argv[0]) !== "git") return undefined;
      const { sub, rest } = gitSubcommand(cmd.argv);
      if (sub !== "reset" || !longFlags(rest).has("--hard")) return undefined;
      return "git reset --hard (discards working tree + index)";
    },
  },
  {
    id: "git-clean-force",
    test: (cmd) => {
      if (base(cmd.argv[0]) !== "git") return undefined;
      const { sub, rest } = gitSubcommand(cmd.argv);
      if (sub !== "clean") return undefined;
      const shorts = flagChars(rest);
      const longs = longFlags(rest);
      const force = shorts.has("f") || longs.has("--force");
      const dryRun = shorts.has("n") || longs.has("--dry-run");
      return force && !dryRun ? "git clean --force (deletes untracked files)" : undefined;
    },
  },
  {
    id: "git-history-rewrite",
    test: (cmd) => {
      const name = base(cmd.argv[0]);
      if (name === "git-filter-repo") return "git filter-repo (history rewrite)";
      if (name !== "git") return undefined;
      const { sub, rest } = gitSubcommand(cmd.argv);
      if (sub === "filter-branch" || sub === "filter-repo") return `git ${sub} (history rewrite)`;
      if (sub === "reflog" && rest.includes("expire"))
        return "git reflog expire (destroys reflog safety net)";
      return undefined;
    },
  },
  {
    id: "chmod-recursive",
    test: (cmd) => {
      if (base(cmd.argv[0]) !== "chmod") return undefined;
      const args = cmd.argv.slice(1);
      const recursive = flagChars(args).has("R") || longFlags(args).has("--recursive");
      return recursive ? "chmod -R (recursive permission change)" : undefined;
    },
  },
  {
    id: "chown-recursive",
    test: (cmd) => {
      const name = base(cmd.argv[0]);
      if (name !== "chown" && name !== "chgrp") return undefined;
      const args = cmd.argv.slice(1);
      const recursive = flagChars(args).has("R") || longFlags(args).has("--recursive");
      return recursive ? `${name} -R (recursive ownership change)` : undefined;
    },
  },
  {
    id: "disk-destroy",
    test: (cmd) => {
      const name = base(cmd.argv[0]);
      if (name.startsWith("mkfs")) return `${name} (filesystem format)`;
      if (name === "wipefs") return "wipefs (wipes filesystem signatures)";
      if (name === "dd" && cmd.argv.some((a) => a.startsWith("of=/dev/"))) {
        return "dd writing to a raw device";
      }
      if (name === "diskutil") {
        const sub = (cmd.argv[1] ?? "").toLowerCase();
        const destructive = [
          "erasedisk",
          "erasevolume",
          "secureerase",
          "zerodisk",
          "reformat",
          "partitiondisk",
        ];
        if (destructive.includes(sub)) return `diskutil ${cmd.argv[1] ?? ""} (disk erase)`;
      }
      if (name === "shred" && positionals(cmd.argv.slice(1)).some((p) => p.startsWith("/dev/"))) {
        return "shred on a raw device";
      }
      return undefined;
    },
  },
  {
    id: "curl-pipe-shell",
    test: (cmd, all, index) => {
      if (cmd.connector !== "|") return undefined;
      if (!PIPE_SHELLS.has(base(cmd.argv[0]))) return undefined;
      let i = index;
      while (i > 0 && all[i]?.connector === "|") {
        i -= 1;
        const up = all[i];
        if (up !== undefined && DOWNLOADERS.has(base(up.argv[0]))) {
          return `piping ${base(up.argv[0])} output into ${base(cmd.argv[0])}`;
        }
      }
      return undefined;
    },
  },
  {
    id: "download-exec",
    test: (cmd) =>
      cmd.downloadExec ? "executing the output of a network download ($(curl …))" : undefined,
  },
];

/** Pattern ids shipped by default (all enabled unless disabled per profile). */
export const BUILTIN_PATTERN_IDS: readonly string[] = BUILTIN_PATTERNS.map((p) => p.id);

// ---------------------------------------------------------------------------
// Per-profile guard configuration
// ---------------------------------------------------------------------------

const GuardConfigSchema = Type.Object({
  /** Built-in (or custom) pattern ids to turn off. */
  disabled: Type.Optional(Type.Array(Type.String())),
  /** Extra patterns: command glob matched against each normalized command. */
  custom: Type.Optional(Type.Array(Type.Object({ id: Type.String(), pattern: Type.String() }))),
});

export type GuardConfig = Static<typeof GuardConfigSchema>;

/** Guard config file for a ruleset: `jardopi/permissions/<ruleset>.guard.json`. */
export function guardConfigPath(ruleset: string): string {
  return join(stateDir("permissions"), `${ruleset}.guard.json`);
}

/** Load per-ruleset guard config; missing/malformed → safe defaults ({}). */
export function loadGuardConfig(ruleset: string): GuardConfig {
  try {
    const parsed: unknown = JSON.parse(readFileSync(guardConfigPath(ruleset), "utf8"));
    if (Check(GuardConfigSchema, parsed)) return parsed;
  } catch {
    // missing or malformed file → all built-ins on, no custom patterns
  }
  return {};
}

/** Run the destructive-intent patterns over normalized commands. */
export function runGuard(commands: readonly SimpleCommand[], config: GuardConfig): GuardHit[] {
  const disabled = new Set(config.disabled ?? []);
  const hits: GuardHit[] = [];
  commands.forEach((cmd, index) => {
    if (cmd.argv.length === 0) return;
    for (const pattern of BUILTIN_PATTERNS) {
      if (disabled.has(pattern.id)) continue;
      const reason = pattern.test(cmd, commands, index);
      if (reason !== undefined) hits.push({ id: pattern.id, reason, command: cmd.text });
    }
    for (const custom of config.custom ?? []) {
      if (disabled.has(custom.id)) continue;
      if (commandGlobMatches(custom.pattern, cmd.text)) {
        hits.push({
          id: custom.id,
          reason: `matches guarded pattern "${custom.pattern}"`,
          command: cmd.text,
        });
      }
    }
  });
  return hits;
}

/** Convenience: normalize + run the guard in one call. */
export function inspectCommand(command: string, config: GuardConfig): GuardHit[] {
  return runGuard(normalize(command), config);
}
