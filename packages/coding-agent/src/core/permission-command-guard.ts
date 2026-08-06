/**
 * Core semantic Bash command inspection.
 *
 * Normalizes the segments permission-command-tokenizer.ts produces into a flat
 * list of simple commands — unwrapping `sudo`/`env`/`xargs`/`timeout`/`nice`/
 * `eval`/`bash -c "…"` wrappers, plus the host's own `rtk` and `sandbox-exec`
 * ones — then matches destructive intents regardless of flag order or
 * obfuscation: `rm -rf` on risky paths, `git push --force`, history rewrite,
 * `git clean -f`, disk wipes, recursive chmod/chown, `curl … | sh`, writes
 * aimed at credential and persistence files.
 *
 * Two severities, because two callers want different answers from one pass.
 * `floor` is the catastrophic floor: no ruleset, not even a blanket allow, may
 * wave it through. `warn` raises the approval prompt's danger banner and blocks
 * every fast path, but a ruleset that says allow still allows — it marks a
 * command the guard could not vouch for, not one it proved dangerous.
 *
 * What this cannot see, by definition rather than by omission. It reads a
 * command line, so indirection through a file is invisible to it: `./deploy.sh`,
 * `source ./x`, a shell alias or function, and a binary copied under a new name
 * all present as an unremarkable argv. Nothing here should be read as covering
 * them. Write CONTAINMENT is likewise not this module's job — it flags a write
 * aimed at a sensitive target, but bounding writes to the workspace belongs to
 * sypi-sandbox, which holds a kernel boundary this parser cannot.
 */
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { splitSegments, type Connector, type Token } from "./permission-command-tokenizer.ts";
import { commandGlobMatches } from "./permission-rules.ts";

export type { Connector };

export interface SimpleCommand {
  /** Wrapper-stripped argv with quotes removed. */
  argv: string[];
  /** argv joined with single spaces — the string permission globs match. */
  text: string;
  connector: Connector;
  /**
   * The command name is decided at runtime rather than written down: a `$(…)`/
   * backtick substitution, or a bare `$X`/`${X}` parameter expansion. Either way
   * the guard is matching against a name that is not the name that will run.
   */
  dynamicCommand: boolean;
  /** The dynamic command is the output of a network download (`$(curl …)`). */
  downloadExec: boolean;
  /** Arguments arrive via stdin (`xargs`) — targets unknown statically. */
  viaXargs: boolean;
  /**
   * Normalization gave up on this segment before reaching a real argv — nesting
   * or wrapper chaining past the analysis caps, or a host wrapper whose real
   * command could not be located. The segment is a placeholder for something
   * unread, never a command.
   */
  unresolved: boolean;
  /** Targets of write redirects (`> f`, `>> f`, `&> f`) stripped from the argv. */
  writeTargets: string[];
}

/**
 * `floor` denies regardless of ruleset; `warn` only escalates the prompt. See
 * the module header for why the distinction is load-bearing.
 */
export type GuardSeverity = "floor" | "warn";

export interface GuardHit {
  /** Pattern id (built-in or custom) — disable per profile via guard config. */
  id: string;
  /** Human-readable danger description. */
  reason: string;
  /** The normalized offending command. */
  command: string;
  severity: GuardSeverity;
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

/** A redirect token's operator, when it is one; `write` distinguishes `>` from `<`. */
const REDIRECT_OPERATOR = /^(?:(\d*(?:>{1,2}|<{1,3}))|(&>{1,2}))(.*)$/;

interface Redirected {
  tokens: Token[];
  /** File targets of WRITE redirects only — a read redirect destroys nothing. */
  writeTargets: string[];
}

/**
 * Drop redirection tokens from a token list, keeping the targets of write
 * redirects. The argv the patterns match must not contain `> file`, but the
 * target itself is evidence — `>> ~/.ssh/authorized_keys` is the whole attack,
 * and discarding it (as this did) left no pattern anything could match.
 */
function dropRedirects(tokens: readonly Token[]): Redirected {
  const out: Token[] = [];
  const writeTargets: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === undefined) continue;
    const text = t.text;
    if (text === "{" || text === "}" || text === "!") continue;
    if (/^\d*(>{1,2}|<{1,3})&\d*$/.test(text)) continue; // 2>&1, >&2 — no file target
    const match = REDIRECT_OPERATOR.exec(text);
    if (match === null) {
      out.push(t);
      continue;
    }
    const operator = match[1] ?? match[2] ?? "";
    const attached = match[3] ?? "";
    const writes = operator.includes(">");
    if (attached === "") {
      // Bare operator: its target is the next token, which leaves the argv too.
      const target = tokens[i + 1]?.text;
      i += 1;
      if (writes && target !== undefined && target !== "") writeTargets.push(target);
      continue;
    }
    // `>file`, `2>/dev/null` — one token. A further `<`/`>`/`&` is some other
    // operator form, left in the argv exactly as it always was.
    if (/^[<>&]/.test(attached)) {
      out.push(t);
      continue;
    }
    if (writes) writeTargets.push(attached);
  }
  return { tokens: out, writeTargets };
}

interface Stripped {
  argv: string[];
  viaXargs: boolean;
  dynamic: boolean;
  writeTargets: string[];
  /**
   * The argv is not a command this can vouch for: the cap below was reached
   * with wrappers still unstripped, or a host wrapper appeared in a shape whose
   * real command cannot be located. Either way argv[0] is not what runs.
   */
  unreadable: boolean;
  /** A wrapped command string (`bash -c "…"`, `eval …`) to re-parse. */
  nested?: string;
}

/**
 * How many wrapper prefixes (`env`, `sudo`, `nice`, assignments…) are peeled
 * before giving up. Generous rather than tight: the old cap of 25 could be
 * walked past with chained `env` prefixes, leaving `argv[0] === "env"` so no
 * pattern matched. Nothing legitimate stacks anywhere near this many, and
 * exhausting it is reported rather than swallowed.
 */
const WRAPPER_LIMIT = 256;

/**
 * Wrappers the host puts in front of the model's command: sypi-rtk's proxy
 * (`rtk <command>`) and the seatbelt sandbox (`sandbox-exec -p '<profile>'
 * /bin/sh -c '<command>'`). Both rewrite the bash tool's arguments from a
 * `tool_call` handler, which the agent loop runs BEFORE the authority decides,
 * so without this the guard reads `rtk rm -rf /` and every pattern keyed on the
 * command name misses what actually runs.
 *
 * Unwrapping is safe in one direction only, and this is that direction: the
 * tokens dropped are the wrapper binary and its own options, never a command,
 * and no pattern is keyed on these two names — so unwrapping can add a hit and
 * cannot remove one. A wrapper spelling that cannot be resolved to the command
 * it runs is reported ({@link Stripped.unreadable}), never assumed harmless.
 */
const RTK_BINARY = "rtk";
const SEATBELT_BINARY = "sandbox-exec";
/** `sandbox-exec` options whose value is the token after them. */
const SEATBELT_VALUE_FLAGS = new Set(["-f", "-p", "-n", "-D"]);

/**
 * Skip `sandbox-exec`'s own options to the command it runs, `undefined` when
 * that command cannot be pointed at: an option outside the documented set may
 * carry the command as its value, and skipping the wrong count would hand back
 * an argv that is not what executes.
 */
function seatbeltCommand(tokens: readonly Token[]): Token[] | undefined {
  let rest = tokens;
  while (rest.length > 0) {
    const flag = rest[0]?.text ?? "";
    if (!flag.startsWith("-")) break;
    if (flag === "--") {
      rest = rest.slice(1);
      break;
    }
    if (SEATBELT_VALUE_FLAGS.has(flag)) {
      if (rest.length < 2) return undefined;
      rest = rest.slice(2);
      continue;
    }
    // `-p'(version 1)…'` — one token carrying its own value.
    if (SEATBELT_VALUE_FLAGS.has(flag.slice(0, 2))) {
      rest = rest.slice(1);
      continue;
    }
    return undefined;
  }
  return rest.length > 0 ? [...rest] : undefined;
}

function stripWrappers(tokensIn: readonly Token[]): Stripped {
  const redirected = dropRedirects(tokensIn);
  const writeTargets = redirected.writeTargets;
  let tokens = redirected.tokens;
  let viaXargs = false;
  let unreadable = false;
  let step = 0;
  for (; step < WRAPPER_LIMIT && tokens.length > 0; step += 1) {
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
    if (name === RTK_BINARY) {
      const rest = tokens[1]?.text === "--" ? tokens.slice(2) : tokens.slice(1);
      const wrapped = rest[0]?.text;
      if (wrapped === undefined) break; // bare `rtk` — nothing is wrapped in it
      if (wrapped.startsWith("-")) {
        // rtk's own options, which may carry the command: not readable as one.
        unreadable = true;
        break;
      }
      tokens = rest;
      continue;
    }
    if (name === SEATBELT_BINARY) {
      const rest = seatbeltCommand(tokens.slice(1));
      if (rest === undefined) {
        unreadable = true;
        break;
      }
      tokens = rest; // `/bin/sh -c '…'` from here — the shell branch re-parses it
      continue;
    }
    if (name === "eval") {
      const rest = tokens
        .slice(1)
        .map((t) => t.text)
        .join(" ");
      return { argv: [], viaXargs, dynamic: false, writeTargets, unreadable, nested: rest };
    }
    if (SHELLS.has(name)) {
      const idx = tokens.findIndex((t, at) => at > 0 && t.text === "-c");
      const arg = idx >= 0 ? tokens[idx + 1] : undefined;
      if (arg !== undefined) {
        return {
          argv: [],
          viaXargs,
          dynamic: false,
          writeTargets,
          unreadable,
          nested: arg.text,
        };
      }
      break; // plain `bash` / `bash script.sh` — keep as-is
    }
    break;
  }
  return {
    argv: tokens.map((t) => t.text),
    viaXargs,
    dynamic: tokens[0]?.sub === true,
    writeTargets,
    unreadable: unreadable || step >= WRAPPER_LIMIT,
  };
}

/**
 * How deep nesting is followed — `bash -c` and `eval` bodies, and `$(…)`
 * substitution bodies. Raised well past the old 4 because the old cap was
 * reachable: five nested wrappers returned an EMPTY command list, so every
 * pattern saw nothing and the approval prompt lost its danger banner. Real
 * commands sit at one or two levels; anything near this is deliberate.
 */
const DEPTH_LIMIT = 16;

/** How much of an unanalyzable command line is quoted back in the hit reason. */
const UNRESOLVED_TEXT_LIMIT = 120;

/** argv[0] of an {@link unresolvedCommand} — matches no binary, by construction. */
const UNRESOLVED_ARGV0 = "(unresolved)";

/**
 * The placeholder emitted where normalization gave up. It exists so the caller
 * gets a non-empty list: an empty one reads as "nothing dangerous here", which
 * is the opposite of what running out of analysis budget means.
 */
function unresolvedCommand(command: string, connector: Connector): SimpleCommand {
  const text = command.trim();
  return {
    argv: [UNRESOLVED_ARGV0],
    text: text.length > UNRESOLVED_TEXT_LIMIT ? `${text.slice(0, UNRESOLVED_TEXT_LIMIT)}…` : text,
    connector,
    // Not a name the guard can vouch for, so every allowlist below fails it.
    dynamicCommand: true,
    downloadExec: false,
    viaXargs: false,
    unresolved: true,
    writeTargets: [],
  };
}

/**
 * Normalize a full bash command line into a flat list of simple commands.
 * Substitution bodies are appended right after their host segment with
 * connector "sub"; `bash -c` / `eval` bodies replace their wrapper in place.
 */
export function normalize(command: string, depth = 0): SimpleCommand[] {
  if (depth > DEPTH_LIMIT) return [unresolvedCommand(command, "start")];
  const out: SimpleCommand[] = [];
  for (const seg of splitSegments(command)) {
    const stripped = stripWrappers(seg.tokens);
    const subCommands = seg.substitutions.flatMap((s) => normalize(s, depth + 1));
    if (stripped.unreadable) {
      out.push(unresolvedCommand(stripped.argv.join(" "), seg.connector));
    } else if (stripped.nested !== undefined) {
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
        unresolved: false,
        writeTargets: stripped.writeTargets,
      });
    } else if (stripped.writeTargets.length > 0) {
      // A segment that is nothing but a redirect (`> ~/.ssh/authorized_keys`)
      // still creates the file. It has no argv, so it needs one to be checked.
      out.push({
        argv: [":"],
        text: ":",
        connector: seg.connector,
        dynamicCommand: false,
        downloadExec: false,
        viaXargs: stripped.viaXargs,
        unresolved: false,
        writeTargets: stripped.writeTargets,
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
 * Strips git's global flags so a deny glob like `git push**` still matches a
 * flag-prefixed invocation such as `git -c core.editor=x push`.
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

/** Directory names that hold user home directories on the platforms we run on. */
const HOME_ROOTS = new Set(["Users", "home"]);

/** Trailing slashes removed, empty string preserved. */
function trimPath(raw: string): string {
  return raw.length > 1 ? raw.replace(/\/+$/, "") : raw;
}

/**
 * Is a deletion target catastrophic (root, home, cwd, system dirs, globs)?
 *
 * Deliberately narrow, and this is the documented scope line: it answers "would
 * this delete a root", not "would this hurt". A path INSIDE a home directory is
 * not a hit here — see {@link isHomeSubtreePath}, which flags that separately
 * and at a lower severity, because losing `~/Projects` is a disaster the user
 * should be warned about but not one a blanket-allow ruleset should be overruled
 * on.
 */
export function isRiskyPath(raw: string): boolean {
  if (/^\/+$/.test(raw)) return true; // "/", "//", "///" — all resolve to root
  const p = trimPath(raw);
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

/**
 * A top-level directory inside somebody's home: `~/Projects`, `$HOME/src`,
 * `/Users/me/Documents`, `/home/me/work`. One level only — `~/Projects/app` is
 * a project, and deleting one is ordinary work.
 */
export function isHomeSubtreePath(raw: string): boolean {
  const p = trimPath(raw);
  if (p === "") return false;
  const homeRelative = /^(?:~|\$HOME|\$\{HOME\})\/(.+)$/.exec(p);
  if (homeRelative !== null) return !(homeRelative[1] ?? "").includes("/");
  if (!p.startsWith("/")) return false;
  const parts = p.split("/").filter((c) => c !== "");
  const first = parts[0];
  return first !== undefined && HOME_ROOTS.has(first) && parts.length === 3;
}

/**
 * Files whose contents decide what runs later or who may log in. A write aimed
 * at one of these is persistence, not output — whichever spelling delivers it,
 * a shell redirect or a path handed to a writer as an argument.
 */
const SENSITIVE_WRITE_PREFIXES: readonly string[] = [
  "/etc/",
  "~/.ssh/",
  "~/.aws/",
  "~/.gnupg/",
  "~/.config/git/",
  "~/Library/LaunchAgents/",
  "/Library/LaunchAgents/",
  "/Library/LaunchDaemons/",
  "/var/spool/cron/",
];

/** Individually named files with the same weight as the prefixes above. */
const SENSITIVE_WRITE_FILES: ReadonlySet<string> = new Set([
  "~/.bashrc",
  "~/.bash_profile",
  "~/.profile",
  "~/.zshrc",
  "~/.zshenv",
  "~/.zprofile",
  "~/.netrc",
  "~/.npmrc",
  "~/.gitconfig",
  "/etc/hosts",
  "/etc/passwd",
  "/etc/sudoers",
]);

/**
 * Rewrite every spelling of "inside the user's home" to a single `~/…` form, so
 * one roster covers `~`, `$HOME`, `/Users/<name>` and `/home/<name>` alike.
 */
function homeNormalized(raw: string): string {
  const p = trimPath(raw.trim());
  const expansion = /^(?:~|\$HOME|\$\{HOME\})(\/.*)?$/.exec(p);
  if (expansion !== null) return `~${expansion[1] ?? ""}`;
  const parts = p.split("/").filter((c) => c !== "");
  const first = parts[0];
  if (p.startsWith("/") && first !== undefined && HOME_ROOTS.has(first) && parts.length >= 2) {
    return `~/${parts.slice(2).join("/")}`.replace(/\/$/, "");
  }
  return p;
}

/** Is a write target a credential, login, or persistence file? */
export function isSensitiveWriteTarget(raw: string): boolean {
  const p = homeNormalized(raw);
  if (SENSITIVE_WRITE_FILES.has(p)) return true;
  // The guarded directory itself counts: `cp key ~/.ssh/` lands inside it.
  return SENSITIVE_WRITE_PREFIXES.some((prefix) => p.startsWith(prefix) || `${p}/` === prefix);
}

/**
 * Values of every `-f value` / `--flag=value` / `-fvalue` form present. All of
 * them, not the first: one flag masking a later one is how a target goes
 * unread.
 */
function flagValues(args: readonly string[], flags: readonly string[]): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    for (const flag of flags) {
      if (arg === flag) {
        const value = args[i + 1];
        if (value !== undefined) values.push(value);
      } else if (arg.startsWith(`${flag}=`)) values.push(arg.slice(flag.length + 1));
      else if (flag.length === 2 && arg.length > 2 && arg.startsWith(flag))
        values.push(arg.slice(2));
    }
  }
  return values;
}

/**
 * Writers that take their destination as an argument, grouped by where the
 * destination sits — the roster the sensitive-write floor reads beside the
 * redirect targets, so appending to `~/.ssh/authorized_keys` gets the same
 * answer whether `tee -a` or `>>` delivers it.
 *
 * The grouping is what keeps the floor off reads: for `tee` and friends every
 * operand is written, while `cp`/`mv` write only their last one, and flagging
 * their sources would deny `cp ~/.ssh/config /tmp/x`, which writes nothing
 * guarded. Commands that merely touch a guarded file through their own config
 * surface (`git config --global`, `npm config set`, `ssh-keygen -f`) are out:
 * the floor is for a path the caller named as a destination.
 */
const OPERAND_WRITERS: ReadonlySet<string> = new Set(["tee", "sponge", "truncate"]);
/** `SOURCE… DEST` writers — only the last operand, or `-t`'s directory. */
const DESTINATION_WRITERS: ReadonlySet<string> = new Set(["cp", "mv", "install", "ln", "rsync"]);
const TARGET_DIRECTORY_FLAGS = ["-t", "--target-directory"];
/** Downloader flags naming where the response lands, per spelling: curl's `-O`
 * takes no value (it reuses the remote name), while wget's is the output path. */
const CURL_OUTPUT_FLAGS = ["-o", "--output", "--output-dir"];
const WGET_OUTPUT_FLAGS = ["-O", "--output-document", "-o", "--output-file"];
/** `sed -i` / `-i.bak` / `--in-place` — the operands are rewritten in place. */
const SED_IN_PLACE = /^--in-place(?:=|$)|^-[A-Za-z]*i/;

/** Paths a command writes because its argv named them, redirects aside. */
function argumentWriteTargets(argv: readonly string[]): string[] {
  const name = base(argv[0]);
  const args = argv.slice(1);
  if (name === "dd") {
    return args.filter((a) => a.startsWith("of=")).map((a) => a.slice("of=".length));
  }
  if (OPERAND_WRITERS.has(name)) return positionals(args);
  if (name === "sed") return args.some((a) => SED_IN_PLACE.test(a)) ? positionals(args) : [];
  if (DESTINATION_WRITERS.has(name)) {
    const directories = flagValues(args, TARGET_DIRECTORY_FLAGS);
    if (directories.length > 0) return directories;
    const operands = positionals(args);
    // One operand is a link or copy into the current directory, not into it.
    return operands.length < 2 ? [] : operands.slice(-1);
  }
  if (DOWNLOADERS.has(name)) {
    return flagValues(args, name === "curl" ? CURL_OUTPUT_FLAGS : WGET_OUTPUT_FLAGS);
  }
  return [];
}

interface BuiltinPattern {
  id: string;
  severity: GuardSeverity;
  test: (cmd: SimpleCommand, all: readonly SimpleCommand[], index: number) => string | undefined;
}

/** `rm` with both recursion and force, whatever the flag spelling. */
function isRecursiveForce(args: readonly string[]): boolean {
  const shorts = flagChars(args);
  const longs = longFlags(args);
  const recursive = shorts.has("r") || shorts.has("R") || longs.has("--recursive");
  return recursive && (shorts.has("f") || longs.has("--force"));
}

const BUILTIN_PATTERNS: readonly BuiltinPattern[] = [
  {
    id: "unresolved-command",
    severity: "floor",
    // Nesting or wrapper chaining past the analysis caps, or a wrapper spelling
    // whose real command cannot be located. Nothing legitimate reaches either,
    // and a command the guard cannot read is one no ruleset should be able to
    // vouch for either.
    test: (cmd) =>
      cmd.unresolved
        ? `the guard cannot read this to the command it would run (${cmd.text})`
        : undefined,
  },
  {
    id: "dynamic-command",
    severity: "warn",
    // `X=rm; $X -rf /`. The name that runs is not the name written down, so
    // every pattern below is matching the wrong string.
    test: (cmd) =>
      cmd.dynamicCommand && !cmd.downloadExec && !cmd.unresolved
        ? `the command name is produced at runtime (${cmd.argv[0] ?? "?"}), so it cannot be checked before it runs`
        : undefined,
  },
  {
    id: "sensitive-write-redirect",
    severity: "floor",
    test: (cmd) => {
      const target = cmd.writeTargets.find(isSensitiveWriteTarget);
      return target === undefined ? undefined : `redirecting a write into "${target}"`;
    },
  },
  {
    id: "sensitive-write-command",
    severity: "floor",
    // The same files as the redirect floor above, reached the other way: the
    // destination is an argument, so it never becomes a `writeTargets` entry.
    // Targets piped in through `xargs` stay invisible either way, but the ones
    // written down in the argv are read whether or not stdin adds more.
    test: (cmd) => {
      const target = argumentWriteTargets(cmd.argv).find(isSensitiveWriteTarget);
      return target === undefined ? undefined : `${base(cmd.argv[0])} writing into "${target}"`;
    },
  },
  {
    id: "rm-recursive-home",
    severity: "warn",
    test: (cmd) => {
      if (base(cmd.argv[0]) !== "rm" || cmd.viaXargs) return undefined;
      const args = cmd.argv.slice(1);
      if (!isRecursiveForce(args)) return undefined;
      const target = positionals(args).find(isHomeSubtreePath);
      return target === undefined ? undefined : `rm -rf on a home directory "${target}"`;
    },
  },
  {
    id: "rm-recursive-force",
    severity: "floor",
    test: (cmd) => {
      if (base(cmd.argv[0]) !== "rm") return undefined;
      const args = cmd.argv.slice(1);
      if (longFlags(args).has("--no-preserve-root")) return "rm --no-preserve-root";
      if (!isRecursiveForce(args)) return undefined;
      if (cmd.viaXargs) return "rm -rf with targets piped from stdin (xargs)";
      const risky = positionals(args).find(isRiskyPath);
      return risky === undefined ? undefined : `rm -rf on risky path "${risky}"`;
    },
  },
  {
    id: "git-force-push",
    severity: "floor",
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
    severity: "floor",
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
    severity: "floor",
    test: (cmd) => {
      if (base(cmd.argv[0]) !== "git") return undefined;
      const { sub, rest } = gitSubcommand(cmd.argv);
      if (sub !== "reset" || !longFlags(rest).has("--hard")) return undefined;
      return "git reset --hard (discards working tree + index)";
    },
  },
  {
    id: "git-clean-force",
    severity: "floor",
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
    severity: "floor",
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
    severity: "floor",
    test: (cmd) => {
      if (base(cmd.argv[0]) !== "chmod") return undefined;
      const args = cmd.argv.slice(1);
      const recursive = flagChars(args).has("R") || longFlags(args).has("--recursive");
      return recursive ? "chmod -R (recursive permission change)" : undefined;
    },
  },
  {
    id: "chown-recursive",
    severity: "floor",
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
    severity: "floor",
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
    severity: "floor",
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
    severity: "floor",
    test: (cmd) =>
      cmd.downloadExec ? "executing the output of a network download ($(curl …))" : undefined,
  },
];

/** Pattern ids shipped by default (all enabled unless disabled per profile). */
export const BUILTIN_PATTERN_IDS: readonly string[] = BUILTIN_PATTERNS.map((p) => p.id);

// ---------------------------------------------------------------------------
// Per-profile guard configuration
// ---------------------------------------------------------------------------

export const GUARD_CONFIG_SCHEMA = Type.Object({
  /** Built-in (or custom) pattern ids to turn off. */
  disabled: Type.Optional(Type.Array(Type.String())),
  /** Extra patterns: command glob matched against each normalized command. */
  custom: Type.Optional(Type.Array(Type.Object({ id: Type.String(), pattern: Type.String() }))),
});

export type GuardConfig = Static<typeof GUARD_CONFIG_SCHEMA>;

/** Validate configuration supplied by the state-owning compatibility layer. */
export function isGuardConfig(value: unknown): value is GuardConfig {
  return Check(GUARD_CONFIG_SCHEMA, value);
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
      if (reason !== undefined) {
        hits.push({ id: pattern.id, reason, command: cmd.text, severity: pattern.severity });
      }
    }
    for (const custom of config.custom ?? []) {
      if (disabled.has(custom.id)) continue;
      if (commandGlobMatches(custom.pattern, cmd.text)) {
        hits.push({
          id: custom.id,
          reason: `matches guarded pattern "${custom.pattern}"`,
          command: cmd.text,
          // A pattern the user wrote down themselves is a decision, not a guess.
          severity: "floor",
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
