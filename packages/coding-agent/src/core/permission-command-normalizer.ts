/**
 * Pure shell-command normalization for permission decisions.
 *
 * Converts tokenizer segments into wrapper-stripped simple commands. Unreadable
 * wrappers and exhausted analysis budgets become unresolved dynamic commands so
 * callers fail closed.
 */
import { splitSegments, type Connector, type Token } from "./permission-command-tokenizer.ts";

export interface SimpleCommand {
  /** Wrapper-stripped argv with quotes removed. */
  argv: string[];
  /** argv joined with single spaces, which is the string permission globs match. */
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
  /** Arguments arrive via stdin (`xargs`), so targets are unknown statically. */
  viaXargs: boolean;
  /**
   * Normalization gave up on this segment before reaching a real argv. Nesting
   * or wrapper chaining past the analysis caps, or a host wrapper whose real
   * command could not be located. The segment is a placeholder for something
   * unread, never a command.
   */
  unresolved: boolean;
  /** Targets of write redirects (`> f`, `>> f`, `&> f`) stripped from the argv. */
  writeTargets: string[];
}

export const SHELLS: ReadonlySet<string> = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
export const DOWNLOADERS: ReadonlySet<string> = new Set(["curl", "wget", "fetch", "aria2c"]);
/** Wrappers whose leading flags never take separate arguments. */
const SIMPLE_WRAPPERS = new Set(["command", "builtin", "exec", "nohup", "time", "stdbuf"]);
const XARGS_ARG_FLAGS = new Set(["-n", "-I", "-P", "-d", "-L", "-s", "-E", "--max-args"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** Basename of a command word (`/bin/rm` → `rm`). */
export function commandBase(word: string | undefined): string {
  if (word === undefined) return "";
  return word.slice(word.lastIndexOf("/") + 1);
}

/** A redirect token's operator, when it is one; `write` distinguishes `>` from `<`. */
const REDIRECT_OPERATOR = /^(?:(\d*(?:>{1,2}|<{1,3}))|(&>{1,2}))(.*)$/;

interface Redirected {
  tokens: Token[];
  /** File targets of WRITE redirects. A read redirect destroys nothing. */
  writeTargets: string[];
}

/**
 * Drop redirection tokens from a token list, keeping the targets of write
 * redirects. The argv matched by patterns must not contain `> file`, but the
 * target itself is evidence. `>> ~/.ssh/authorized_keys` is the whole attack,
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
    if (/^\d*(>{1,2}|<{1,3})&\d*$/.test(text)) continue; // 2>&1 and >&2 have no file target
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
    const name = commandBase(head.text);
    if (name === "sudo" || name === "doas") {
      tokens = tokens.slice(1);
      while (tokens[0]?.text.startsWith("-")) {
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
      while (tokens[0]?.text.startsWith("-")) tokens = tokens.slice(1);
      continue;
    }
    if (name === "nice") {
      tokens = tokens.slice(1);
      while (tokens[0]?.text.startsWith("-")) {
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
      while (tokens[0]?.text.startsWith("-")) {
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
      while (tokens[0]?.text.startsWith("-")) {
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
    dynamic: tokens[0]?.sub ?? false,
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
    // Not a name the guard can vouch for, so downstream allowlists fail it.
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
          stripped.dynamic && first !== undefined && DOWNLOADERS.has(commandBase(first.argv[0])),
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
