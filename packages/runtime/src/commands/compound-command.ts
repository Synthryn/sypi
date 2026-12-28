import { accessSync, constants, existsSync, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import { commandShell, networkPath, programName, runsWindows } from "./command-platform.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

export const SHELLS: ReadonlySet<string> = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "mksh",
  "csh",
  "tcsh",
  "fish",
]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/u;
/** Words that may stand before a command in a script; `function` and `repeat` also take one. */
const LEADING_KEYWORDS = new Set(
  "if then elif else while until do ! { } coproc not and or begin builtin noglob nocorrect -".split(
    " ",
  ),
);
/** Words after which `case` is still the reserved word. */
const RESERVED_WORDS = new Set("if then elif else while until do ! coproc time".split(" "));
/** Programs that run code they are given, under any version suffix. */
/** A redirection target that can name a disk, from `/` or from inside `/dev`. */
const DISK_NAME = /(?:^|\/)(?:r?disk|sd|hd|vd|xvd|nvme|mmcblk|md|dm-|loop|k?mem|mapper\/)/u;
const INTERPRETER =
  /^(?:(?:ba|da|z|k|mk|c|tc)?sh|fish|python|pypy|node(?:js)?|deno|bun|ruby|perl|php|lua(?:jit)?|[gmn]?awk|osascript|pwsh|powershell|tclsh|Rscript|julia)(?:-?\d[\d.]*)?$/iu;
/** Programs that take a heredoc as text or as code that is not shell. */
const TEXT_READER =
  /^(?:cat|tee|git|gh|glab|jq|grep|sed|sort|wc|patch|curl|psql|mysql|sqlite3|(?:python|pypy|node(?:js)?|deno|bun|ruby|perl|php)(?:-?\d[\d.]*)?)$/iu;
/** A pipe, as opposed to `||`. */
const PIPE = /(?<!\|)\|(?!\|)/u;
/** The names a shell reads its standard input under. */
const STDIN_FILE = /^(?:-|\/dev\/stdin|\/dev\/fd\/0|\/proc\/self\/fd\/0)$/u;
/** Words that open a compound command, whose every command reads the same standard input. */
const COMPOUND = new Set("if while until for select case".split(" "));
/** Shell syntax that changes what a word means; an unquoted one makes a chain too opaque to match. */
const UNSAFE_UNQUOTED = new Set("<>();`$*?[{~#!\\\n");
const MAX_DEPTH = 3;
/** Characters one `commandPieces` call may scan: many passes over the longest command action. */
const MAX_WORK = 1_000_000;
const MAX_NESTING = 64;
/** A `name=` or `name+=` word that an array list may follow. */
const ARRAY_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=$/u;

/** What one `commandPieces` call has left to scan, and how deep in itself the parser is. */
export interface ParseBudget {
  work: number;
  depth: number;
  /** Leaves out heredoc bodies that are plainly text. */
  readonly runsOnly?: boolean;
  /** Collects each command as written, before its wrapper program is stripped. */
  readonly wrapped?: string[][];
}
const SPENT = Symbol("parse budget spent");

function spend(budget: ParseBudget, work: number): void {
  budget.work -= work;
  if (budget.work < 0) throw SPENT;
}

function descend(budget: ParseBudget): void {
  if (++budget.depth > MAX_NESTING) throw SPENT;
}

/** `name` as the disk matches a program: macOS volumes ignore case by default. */
export function foldCase(name: string): string {
  return process.platform === "darwin" ? name.toLowerCase() : name;
}

/** The name the rules know a command word by. */
export const commandName = (word: string): string => foldCase(programName(word));

/** Whether a shell or interpreter is the program or one of its words, as in `env bash -lc`. */
export function namesInterpreter(executable: string, argv: readonly string[]): boolean {
  return [executable, ...argv].some((word) => INTERPRETER.test(programName(word)));
}

/** The script of `sh|bash|zsh -c '<script>'`, or undefined for any other command. */
export function shellScript(executable: string, argv: readonly string[]): string | undefined {
  if (!SHELLS.has(programName(executable))) return undefined;
  return argv.length === 2 && argv[0] === "-c" ? argv[1] : undefined;
}

/**
 * `script` split on `&&` into argv pieces, quotes respected. Undefined when anything else could
 * change what runs: `;`, `|`, a lone `&`, a redirection, a substitution (`$(`, a backtick, `$`),
 * a glob or other expansion, an unclosed quote or an empty piece. Callers then treat the script as
 * one opaque command.
 */
export function splitAndChain(script: string): string[][] | undefined {
  const pieces: string[][] = [];
  let words: string[] = [];
  let word: string | undefined;
  const endWord = () => {
    if (word !== undefined) words.push(word);
    word = undefined;
  };
  const endPiece = (): boolean => {
    endWord();
    if (words.length === 0) return false;
    pieces.push(words);
    words = [];
    return true;
  };
  for (let i = 0; i < script.length; i++) {
    const char = script[i] as string;
    if (char === "'") {
      const end = script.indexOf("'", i + 1);
      if (end < 0) return undefined;
      word = (word ?? "") + script.slice(i + 1, end);
      i = end;
    } else if (char === '"') {
      word ??= "";
      for (i++; i < script.length && script[i] !== '"'; i++) {
        const inner = script[i] as string;
        if (inner === "$" || inner === "`") return undefined;
        if (inner === "\\" && '"\\'.includes(script[i + 1] ?? "x")) i++;
        word += script[i];
      }
      if (i >= script.length) return undefined;
    } else if (char === "&") {
      if (script[i + 1] !== "&" || !endPiece()) return undefined;
      i++;
    } else if (char === "|" || char === ";" || UNSAFE_UNQUOTED.has(char)) {
      return undefined;
    } else if (/\s/u.test(char)) {
      endWord();
    } else {
      word = (word ?? "") + char;
    }
  }
  return endPiece() ? pieces : undefined;
}

/** How one shell reads what another reads differently. */
interface Dialect {
  /** As dash reads: `&>` is a lone `&` and a redirection, and `$'` and `$[` are not special. */
  readonly posix: boolean;
  /** Braces need no spaces around them. */
  readonly tightBraces: boolean;
}

const BLANKS = " \t\r\v\f";
const ANSI_ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", e: "\u001b" };

/** The text of a `$'...'` body. */
function ansiText(body: string): string {
  return body.replace(
    /\\(?:(?:x([0-9A-Fa-f]{1,2})|u([0-9A-Fa-f]{1,4})|U([0-9A-Fa-f]{1,8}))|([0-7]{1,3})|(.))/gsu,
    (
      all: string,
      byte: string | undefined,
      short: string | undefined,
      wide: string | undefined,
      octal: string | undefined,
      other: string | undefined,
    ) => {
      if (other !== undefined) return ANSI_ESCAPES[other] ?? other;
      const point = Number.parseInt(
        byte ?? short ?? wide ?? octal ?? "",
        octal === undefined ? 16 : 8,
      );
      return point > 0x10_ff_ff ? all : String.fromCodePoint(point);
    },
  );
}

/**
 * Appends to `pieces` every command-shaped piece of `script`, however it is chained, those in
 * substitutions and heredoc bodies included. This is not a shell: it reads more than one would in
 * places and cannot read everything. In a `strict` script, what it can tell it cannot follow becomes
 * an `UNRECOGNISED_WRAPPER` piece. It catches mistakes and is not a security boundary.
 */
function looseWords(
  script: string,
  dialect: Dialect,
  pieces: string[][],
  strict: boolean,
  budget: ParseBudget,
  prose = false,
): void {
  spend(budget, script.length + 1);
  descend(budget);
  const heredocs: {
    delimiter: string;
    stripTabs: boolean;
    literal: boolean;
    owner: readonly string[];
    /** Where the rest of the operator's line starts. */
    after: number;
  }[] = [];
  /** Records that the parser lost its place; a `strict` script must parse. */
  const lost = () => {
    if (strict) pieces.push([UNRECOGNISED_WRAPPER]);
  };

  /** The index of the `'` closing a body that starts at `i`; a `$'...'` body has escapes. */
  const quoteEnd = (i: number, ansi: boolean): number => {
    while (i < script.length && script[i] !== "'") i += ansi && script[i] === "\\" ? 2 : 1;
    if (i >= script.length) lost();
    return i;
  };

  /** Skips the expansion starting at `i`, scanning the commands in it; returns its last index. */
  const expansion = (i: number, inQuotes: boolean): number => {
    descend(budget);
    const end = expanded(i, inQuotes);
    budget.depth--;
    return end;
  };

  const expanded = (i: number, inQuotes: boolean): number => {
    if (script[i] === "`") {
      let end = i + 1;
      while (end < script.length && script[end] !== "`") end += script[end] === "\\" ? 2 : 1;
      if (end >= script.length) lost();
      const body = script.slice(i + 1, end);
      const inner = body.replace(inQuotes ? /\\([\\`$"])/gu : /\\([\\`$])/gu, "$1");
      looseWords(inner, dialect, pieces, strict, budget);
      return end;
    }
    if (script[i] !== "$") return i;
    let at = i + 1;
    while (script.startsWith("\\\n", at)) at += 2;
    const next = script[at];
    if (next === "$") return at;
    if (next === "(") return code(at + 1, ")");
    // `$[1+2]` is arithmetic, except to dash.
    if (next === "[" && !dialect.posix) return enclosed(at + 1, "]", inQuotes);
    if (next !== "{") return i;
    // `${ list; }` runs its commands.
    return /[\s|]/u.test(script[at + 1] ?? "")
      ? code(at + 1, "}")
      : enclosed(at + 1, "}", inQuotes);
  };

  /** Skips a `${...}` or `$[...]` whose body starts at `i`; returns the index of its `close`. */
  const enclosed = (i: number, close: "}" | "]", inQuotes: boolean): number => {
    let open = 0;
    for (; i < script.length && (script[i] !== close || open > 0); i++) {
      const char = script[i];
      if (close === "]" && (char === "[" || char === "]")) open += char === "[" ? 1 : -1;
      else if (char === "\\") i++;
      else if (char === '"') i = doubleQuoted(i + 1, '"')[1];
      else if (char === "$" && script[i + 1] === "'" && !dialect.posix) i = quoteEnd(i + 2, true);
      else if (char === "'" && !inQuotes) i = quoteEnd(i + 1, false);
      else i = expansion(i, inQuotes);
    }
    if (i >= script.length) lost();
    return i;
  };

  /** The text from `i` to the closing quote, and that quote's index; `close` is "" in a heredoc. */
  const doubleQuoted = (i: number, close: string): [string, number] => {
    let text = "";
    for (; i < script.length && script[i] !== close; i++) {
      if (script[i] === "\\" && i + 1 < script.length) {
        if (script[++i] !== "\n") text += script[i];
        continue;
      }
      const end = expansion(i, true);
      text += script.slice(i, end + 1);
      i = end;
    }
    if (close !== "" && i >= script.length) lost();
    return [text, i];
  };

  /** Reads the pending heredoc bodies, which start at `i`; returns where the script goes on. */
  const heredocBodies = (i: number, inSubstitution: boolean): number => {
    const start = i;
    for (const { delimiter: end, stripTabs, literal, owner, after } of heredocs.splice(0)) {
      const lines: string[] = [];
      let closed = false;
      while (i < script.length) {
        const newline = script.indexOf("\n", i);
        const stop = newline < 0 ? script.length : newline;
        let line = script.slice(i, stop);
        if (stripTabs) line = line.replace(/^\t+/u, "");
        if (line === end) {
          i = stop + 1;
          closed = true;
          break;
        }
        // `$(cat <<EOF` may close on the delimiter's line.
        if (inSubstitution && line.startsWith(`${end})`)) {
          i = stop - line.length + end.length;
          closed = true;
          break;
        }
        lines.push(line);
        i = stop + 1;
      }
      if (!closed) lost();
      // A body may feed a shell, and must not open a quote in the script around it. Only one a
      // shell reads on its stdin has to parse as a script.
      const body = lines.join("\n");
      spend(budget, owner.length);
      const program = commandName(normalizePiece(owner)[0] ?? "");
      const fed = SHELLS.has(program);
      // Who reads the body is only plain for a known program that does not pass it on.
      const isText = TEXT_READER.test(program) && !PIPE.test(script.slice(after, start));
      if (!isText || budget.runsOnly !== true)
        looseWords(body, dialect, pieces, strict && fed, budget);
      if (!literal) looseWords(body, dialect, pieces, false, budget, true);
    }
    return i;
  };

  /** Scans commands from `i` up to the `close` that ends this substitution; returns its index. */
  const code = (i: number, close: ")" | "}" | ""): number => {
    let words: string[] = [];
    let word: string | undefined;
    let quoted = false;
    // The next word is a redirection's target, or a here-string, not part of the command.
    let redirected: "target" | "output" | "text" | undefined;
    let input: string[] = [];
    // Open parentheses: the inner one of `((`, an array list, and all inside either, hold values.
    const parens: ("arithmetic" | "list" | "group")[] = [];
    // Open `case` statements, whose patterns end in an unpaired `)`.
    let cases = 0;
    // The word's unquoted characters, `_` standing for each other part.
    let bare = "";
    // Words of this piece whose brace or `=` expansion decides what they are.
    const opaque = new Set<string>();
    // Whether every word of this piece so far is a reserved one, so `case` would be one too.
    let reserved = true;
    // Inside `[[`; zsh runs what follows `]]` in the short form of `if`.
    let inTest = false;
    // Whether a pipe feeds the next command.
    let piped = false;
    // Whether it feeds a compound command, so also those after the first one in it.
    let feeds = false;
    const add = (text: string, seen = "_") => {
      word = (word ?? "") + text;
      bare += seen;
    };
    const flush = () => {
      if (words.length > 0) {
        pieces.push(words);
        feeds ||= piped && COMPOUND.has(words[0] ?? "");
        const [head, ...args] = normalizePiece(words);
        if (head !== undefined && SHELLS.has(commandName(head)))
          for (const text of input) {
            spend(budget, text.length + 1);
            pieces.push([head, "-c", text]);
          }
        if (
          strict &&
          head !== undefined &&
          opaque.size > 0 &&
          (opaque.has(head) || (commandName(head) === "git" && hidesGit(args, opaque)))
        )
          pieces.push([UNRECOGNISED_WRAPPER, ...words]);
        // What a shell reads from a pipe is a script nobody can see here.
        else if (
          strict &&
          (piped || feeds) &&
          head !== undefined &&
          readsScriptFromStdin(head, args)
        )
          pieces.push([UNRECOGNISED_WRAPPER, ...words]);
        piped = false;
      }
      words = [];
      opaque.clear();
      reserved = true;
    };
    const endWord = () => {
      let text = word;
      word = undefined;
      const plain = !quoted;
      quoted = false;
      const seen = bare;
      bare = "";
      if (text === undefined) return;
      if (redirected !== undefined) {
        if (redirected === "text") input.push(text);
        // A redirection that may overwrite a disk is a write the safety checks must see.
        else if (redirected === "output" && DISK_NAME.test(text)) pieces.push([">", text]);
        redirected = undefined;
        return;
      }
      let closes = false;
      if (plain) {
        if (text === "{" || text === "}") {
          feeds ||= piped && words.length === 0 && text === "{";
          return flush();
        }
        if (dialect.tightBraces) {
          if (words.length === 0 && text.startsWith("{")) text = text.slice(1);
          closes = text.endsWith("}") && !text.includes("{");
          if (closes) text = text.slice(0, -1);
        }
        if ((text === "case" || text === "esac") && reserved)
          cases = Math.max(0, cases + (text === "case" ? 1 : -1));
        if (text === "[[") inTest = true;
        else if (text === "]]" && inTest) {
          inTest = false;
          closes = true;
        }
      }
      reserved &&= plain && RESERVED_WORDS.has(text);
      if (!inTest && (parens.at(-1) ?? "group") === "group" && expands(seen)) opaque.add(text);
      words.push(text);
      if (closes) flush();
    };
    const endPiece = () => {
      endWord();
      redirected = undefined;
      flush();
      input = [];
    };
    for (; i < script.length; i++) {
      const char = script[i] as string;
      const next = script[i + 1];
      if (char === "'" || (char === "$" && next === "'" && !dialect.posix)) {
        const ansi = char === "$";
        const start = i + (ansi ? 2 : 1);
        i = quoteEnd(start, ansi);
        const body = script.slice(start, i);
        add(ansi ? ansiText(body) : body);
        quoted = true;
      } else if (char === '"' || (char === "$" && next === '"')) {
        const [text, end] = doubleQuoted(i + (char === "$" ? 2 : 1), '"');
        add(text);
        quoted = true;
        i = end;
      } else if (char === "\\" && next !== undefined) {
        // A backslash before a newline joins the lines.
        if (next !== "\n") {
          add(next);
          quoted = true;
        }
        i++;
      } else if (char === "$" || char === "`") {
        const end = expansion(i, false);
        add(script.slice(i, end + 1));
        i = end;
      } else if (
        char === "#" &&
        word === undefined &&
        (i === 0 ||
          " \t\n;&|)".includes(script[i - 1] as string) ||
          // `(# note`, but not the zsh glob flag `(#i)`.
          (script[i - 1] === "(" && /\s/u.test(next ?? ""))) &&
        parens.at(-1) !== "arithmetic"
      ) {
        const newline = script.indexOf("\n", i);
        i = (newline < 0 ? script.length : newline) - 1;
      } else if (close === "}" && char === "}" && word === undefined) {
        break;
      } else if (char === "<" || char === ">") {
        // `2>` and `{fd}>` name the descriptor, not an argument.
        if (word !== undefined && /^(?:\d+|\{\w+\})$/u.test(word)) {
          word = undefined;
          bare = "";
        }
        endWord();
        reserved = false;
        const heredoc = /^<<(?!<)(-?)[ \t]*((?:\\.|'[^']*'|"[^"]*"|[^ \t\n;&|<>()'"\\])+)/u;
        const match =
          char === "<" && next === "<" && parens.at(-1) !== "arithmetic"
            ? heredoc.exec(script.slice(i))
            : null;
        if (script.startsWith("<<<", i)) {
          redirected = "text";
          i += 2;
        } else if (match !== null) {
          const [all, dash, raw = ""] = match;
          heredocs.push({
            delimiter: raw.replace(/\\(.)|['"]/gu, "$1"),
            stripTabs: dash === "-",
            literal: /['"\\]/u.test(raw),
            owner: words,
            after: i + all.length,
          });
          i += all.length - 1;
        } else {
          while ("<>&|".includes(script[i + 1] ?? " ")) i++;
          redirected = char === ">" || script[i] === ">" ? "output" : "target";
        }
      } else if (char === "&" && next === ">" && !dialect.posix) {
        endWord();
      } else if (char === "(") {
        const list = ARRAY_ASSIGNMENT.test(bare);
        feeds ||= piped && words.length === 0 && word === undefined;
        endPiece();
        const outer = parens.at(-1);
        parens.push(
          outer === "arithmetic" || script[i - 1] === "("
            ? "arithmetic"
            : list
              ? "list"
              : (outer ?? "group"),
        );
      } else if (char === ")") {
        // `a|sh)` is a `case` pattern.
        if (cases > 0 && parens.length === 0) piped = false;
        endPiece();
        if (parens.length > 0) parens.pop();
        else if (close === ")" && cases === 0) break;
      } else if (";&|\n".includes(char)) {
        endPiece();
        if (char === "|") piped = next !== "|" && script[i - 1] !== "|";
        if (char === "\n" && heredocs.length > 0) i = heredocBodies(i + 1, close === ")") - 1;
      } else if (BLANKS.includes(char)) {
        endWord();
      } else {
        add(char, char);
      }
    }
    endPiece();
    if (close !== "" && i >= script.length) lost();
    return i;
  };

  // An unquoted heredoc body is text in which only substitutions run.
  if (prose) doubleQuoted(0, "");
  else code(0, "");
  budget.depth--;
}

/** Whether a word's unquoted characters hold a brace or zsh `=` expansion. */
function expands(seen: string): boolean {
  if (seen.length > 1 && seen.startsWith("=")) return true;
  // Each group ends at the next brace, so an unclosed one costs a single pass.
  return (seen.match(/\{[^{}]*\}/gu) ?? []).some(
    (group) => group.includes(",") || group.includes(".."),
  );
}

/** Whether a shell started with `args` takes its script from standard input. */
function readsScriptFromStdin(head: string, args: readonly string[]): boolean {
  const name = commandName(head);
  if (name === "." || name === "source") return STDIN_FILE.test(args[0] ?? "");
  if (!SHELLS.has(name) || scriptsOf(name, args).scripts.length > 0) return false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (STDIN_FILE.test(arg)) return true;
    if (arg === "--") return STDIN_FILE.test(args[i + 1] ?? "-");
    // The first operand is the script file; what follows is the script's own.
    if (!/^[-+]/u.test(arg)) return false;
    if (/^-[a-z]*s/iu.test(arg)) return true;
    if (/^[-+][a-z]*o$/iu.test(arg) || /^--(?:rcfile|init-file)$/u.test(arg)) i++;
  }
  return true;
}

/** Whether an unexpanded word could be git's subcommand, a global option or one of its options. */
function hidesGit(args: readonly string[], opaque: ReadonlySet<string>): boolean {
  const { rest } = gitArguments(args);
  const subcommand = args.length - rest.length;
  const end = args.indexOf("--", subcommand);
  return args
    .slice(0, end < 0 ? args.length : end)
    .some(
      (arg, i) => opaque.has(arg) && (i <= subcommand || /^(?:[-+]|\{(?:.*[{,])?[-+])/su.test(arg)),
    );
}

/**
 * Head of a piece standing for something the parser cannot follow (an unknown wrapper option, an
 * unclosed quote, scripts nested too deep); the critical gate sends such a piece to a person.
 */
export const UNRECOGNISED_WRAPPER = "<unrecognised-wrapper-option>";

/** A wrapper's options: short letters and long names that take a value, and those that take none. */
interface WrapperOptions {
  readonly short: { readonly value: string; readonly flag: string };
  readonly long: { readonly value: readonly string[]; readonly flag: readonly string[] };
  /** Long names written with one dash. */
  readonly single?: { readonly value: readonly string[]; readonly flag: readonly string[] };
}
const WRAPPER_OPTIONS: Record<string, WrapperOptions> = {
  env: {
    short: { value: "uCa", flag: "i0v" },
    long: {
      value: ["--unset", "--chdir", "--argv0"],
      flag: ["--ignore-environment", "--null", "--debug"],
    },
  },
  command: { short: { value: "", flag: "pvV" }, long: { value: [], flag: [] } },
  exec: { short: { value: "a", flag: "cl" }, long: { value: [], flag: [] } },
  nohup: { short: { value: "", flag: "" }, long: { value: [], flag: [] } },
  time: {
    short: { value: "fo", flag: "pvlhaV" },
    long: { value: ["--format", "--output"], flag: ["--portability", "--verbose", "--append"] },
  },
  timeout: {
    short: { value: "ks", flag: "vfp" },
    long: {
      value: ["--kill-after", "--signal"],
      flag: ["--foreground", "--preserve-status", "--verbose", "--help", "--version"],
    },
  },
  // `nice -10 cmd` is a numeric flag.
  nice: { short: { value: "n", flag: "0123456789" }, long: { value: ["--adjustment"], flag: [] } },
  arch: {
    short: { value: "ed", flag: "ch" },
    long: { value: [], flag: [] },
    single: { value: ["-arch"], flag: ["-arm64", "-arm64e", "-x86_64", "-i386", "-32", "-64"] },
  },
  caffeinate: { short: { value: "tw", flag: "dimsu" }, long: { value: [], flag: [] } },
  "sandbox-exec": { short: { value: "fnpD", flag: "" }, long: { value: [], flag: [] } },
  xcrun: {
    short: { value: "", flag: "hvlfrnk" },
    long: {
      value: ["--sdk", "--toolchain"],
      flag: [
        "--help",
        "--version",
        "--verbose",
        "--log",
        "--find",
        "--run",
        "--no-cache",
        "--kill-cache",
        "--show-sdk-path",
        "--show-sdk-version",
        "--show-sdk-build-version",
        "--show-sdk-platform-path",
        "--show-sdk-platform-version",
      ],
    },
    single: { value: ["-sdk", "-toolchain"], flag: ["-find", "-run", "-log", "-verbose"] },
  },
};

/** The option with which a wrapper only prints where a program is. */
const LOOKUP_OPTION: Record<string, RegExp> = { command: /^-\w*v/iu, xcrun: /^(?:-f|--?find)$/u };

/** Words after a wrapper's name up to its command, or undefined when an option is not one the wrapper is known to have. */
function skipWrapperOptions(words: readonly string[], options: WrapperOptions): number | undefined {
  let i = 0;
  while (i < words.length) {
    const word = words[i] as string;
    if (word === "--") return i + 1;
    if (ASSIGNMENT.test(word)) i++;
    else if (word === "-") i++;
    else if (options.single?.value.includes(word) === true) i += 2;
    else if (options.single?.flag.includes(word) === true) i++;
    else if (word.startsWith("--")) {
      const [name = ""] = word.split("=", 1);
      if (options.long.value.includes(name)) i += word.includes("=") ? 1 : 2;
      else if (options.long.flag.includes(name) && !word.includes("=")) i++;
      else return undefined;
    } else if (word.startsWith("-")) {
      let consumed = 1;
      for (let c = 1; c < word.length; c++) {
        const letter = word[c] as string;
        if (options.short.value.includes(letter)) {
          consumed = c + 1 < word.length ? 1 : 2;
          break;
        }
        if (!options.short.flag.includes(letter)) return undefined;
      }
      i += consumed;
    } else break;
  }
  return i;
}

/**
 * Strips leading shell keywords, `VAR=value` words and wrapper programs, with their options and
 * option values, from one piece. A wrapper option it does not know yields a piece headed
 * `UNRECOGNISED_WRAPPER`.
 */
function normalizePiece(piece: readonly string[], wrapped?: string[][]): string[] {
  let words = [...piece];
  for (;;) {
    const head = words[0];
    if (head === undefined) break;
    if (LEADING_KEYWORDS.has(head) || ASSIGNMENT.test(head)) {
      words.shift();
      continue;
    }
    if (head === "function" || head === "repeat") {
      words.splice(0, 2);
      continue;
    }
    const name = commandName(head);
    if (!Object.hasOwn(WRAPPER_OPTIONS, name)) break;
    wrapped?.push(words);
    const skipped = skipWrapperOptions(words.slice(1), WRAPPER_OPTIONS[name] as WrapperOptions);
    if (skipped === undefined) return [UNRECOGNISED_WRAPPER, ...words];
    // `command -v name` and `xcrun -f name` look the name up and run nothing.
    const lookup = LOOKUP_OPTION[name];
    if (lookup !== undefined && words.slice(1, 1 + skipped).some((arg) => lookup.test(arg))) break;
    // `timeout` takes a duration before the command.
    words = words.slice(1 + skipped + (name === "timeout" ? 1 : 0));
  }
  return words;
}

/** A piece with git's global options (`-C dir`, `-c k=v`) removed, so `git -C x push` reads as `git push`. */
export function withoutGitGlobals(piece: readonly string[]): readonly string[] {
  const [head, ...tail] = piece;
  return head !== undefined && commandName(head) === "git"
    ? [head, ...gitArguments(tail).rest]
    : piece;
}

/**
 * Splits git's global options (`-C dir`, `-c k=v`, `--git-dir=...`) from the subcommand and its
 * arguments. `aliased` is true when an option defines an alias, so the subcommand may not be what runs.
 */
export function gitArguments(args: readonly string[]): {
  dir?: string;
  aliased: boolean;
  rest: string[];
} {
  let dir: string | undefined;
  let aliased = false;
  let i = 0;
  for (; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === "-C") {
      // A later relative `-C` starts from the earlier one.
      const next = args[++i] ?? "";
      dir = dir === undefined || isAbsolute(next) ? next : join(dir, next);
    } else if (arg === "-c" || arg === "--config-env") {
      aliased ||= /^alias\./iu.test(args[++i] ?? "");
    } else if (arg.startsWith("--config-env=")) {
      aliased ||= /^--config-env=alias\./iu.test(arg);
    } else if (["--git-dir", "--work-tree", "--namespace", "--attr-source"].includes(arg)) i++;
    else if (!arg.startsWith("-")) break;
  }
  return { ...(dir === undefined ? {} : { dir }), aliased, rest: args.slice(i) };
}

/**
 * The command and every command a shell script it runs could start, normalized: the argv a safety
 * check should look at. A direct command is its own single piece.
 */
export function commandPieces(
  executable: string,
  argv: readonly string[],
  budget: ParseBudget = { work: MAX_WORK, depth: 0 },
): string[][] {
  try {
    return piecesOf(executable, argv, "", 0, budget);
  } catch (error) {
    if (error !== SPENT) throw error;
    const direct = normalizePiece([executable, ...argv]);
    return [direct, [UNRECOGNISED_WRAPPER, ...direct]];
  }
}

/** `commandPieces` without the heredoc bodies that are plainly text, such as a file or a message. */
export function runPieces(executable: string, argv: readonly string[]): string[][] {
  // A process substitution can hand any text to a shell: `bash < <(cat <<EOF`, `tee >(sh) <<EOF`.
  const runsOnly = !argv.some((arg) => /[<>]\(/u.test(arg));
  return commandPieces(executable, argv, { work: MAX_WORK, depth: 0, runsOnly });
}

/** `commandPieces`, and each command that starts with a wrapper program as it is written. */
export function rulePieces(executable: string, argv: readonly string[]): string[][] {
  const wrapped: string[][] = [];
  const pieces = commandPieces(executable, argv, { work: MAX_WORK, depth: 0, wrapped });
  return [...pieces, ...wrapped];
}

/** `commandPieces` for a command started by the shell named `shell`, `depth` scripts down. */
function piecesOf(
  executable: string,
  argv: readonly string[],
  shell: string,
  depth: number,
  budget: ParseBudget,
): string[][] {
  const direct = normalizePiece([executable, ...argv], budget.wrapped);
  const [head = executable, ...args] = direct;
  const name = commandName(head);
  const own = SHELLS.has(name) ? name : shell;
  const { scripts, operands } = scriptsOf(name, args);
  const unread =
    (depth >= MAX_DEPTH && scripts.length > 0) || (name === "git" && gitArguments(args).aliased);
  const nested: string[][] = unread ? [[UNRECOGNISED_WRAPPER, ...direct]] : [];
  if (depth >= MAX_DEPTH) return [direct, ...nested];
  const look = (piece: readonly string[]) => {
    const [program, ...rest] = normalizePiece(piece, budget.wrapped);
    if (program !== undefined) nested.push(...piecesOf(program, rest, own, depth + 1, budget));
  };
  for (const script of scripts) {
    const zsh = own === "zsh";
    // `sh` may be bash or dash, so a script they read differently is read both ways.
    const both = !zsh && own !== "bash" && /&>|\$['[]/u.test(script);
    for (const posix of both ? [false, true] : [false]) {
      const found: string[][] = [];
      looseWords(script, { posix, tightBraces: zsh }, found, true, budget);
      found.forEach(look);
    }
  }
  // `-c '"$@"'` runs the operands after the script, `-c '"$0" "$@"'` from its `$0` on.
  look(operands);
  look(operands.slice(1));
  return [direct, ...nested];
}

const only = (scripts: string[]) => ({ scripts, operands: [] });

/**
 * The scripts a command runs, and the operands after a shell's script: a shell's `-c` operand,
 * also with extra flags (`-lc`, `-c -e --`), and what `eval`, `trap` and `alias` are given.
 */
function scriptsOf(
  name: string,
  argv: readonly string[],
): { scripts: string[]; operands: readonly string[] } {
  if (name === "eval") return only([argv.join(" ")]);
  if (name === "trap") return only(argv.filter((arg) => !arg.startsWith("-")).slice(0, 1));
  if (name === "alias")
    return only(
      argv.flatMap((arg) => (arg.includes("=") ? [arg.slice(arg.indexOf("=") + 1)] : [])),
    );
  if (!SHELLS.has(name)) return only([]);
  if (name === "fish") {
    const long = argv.findIndex((arg) => /^--command(?:=|$)/u.test(arg));
    if (long >= 0) {
      const attached = argv[long]?.split("=").slice(1).join("=");
      return {
        scripts: [attached || (argv[long + 1] ?? "")],
        operands: argv.slice(long + (attached ? 1 : 2)),
      };
    }
  }
  const flag = argv.findIndex((arg) => /^-[A-Za-z]+$/u.test(arg) && arg.includes("c"));
  if (flag < 0) return only([]);
  const scripts: string[] = [];
  // The script is the first operand after `-c`; more options may stand between them.
  for (let i = flag; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--" || arg === "-")
      return { scripts: [...scripts, ...argv.slice(i + 1, i + 2)], operands: argv.slice(i + 2) };
    if (!/^[-+]./u.test(arg)) return { scripts: [...scripts, arg], operands: argv.slice(i + 1) };
    if (/^[-+][A-Za-z]*[oO]$/u.test(arg)) i++;
    else if (/^[-+][A-Za-z]*[oO]/u.test(arg)) {
      // zsh reads the rest of the word as the option's name, bash takes the next word: keep both.
      const after = argv[i + 1];
      if (after !== undefined && !/^[-+]/u.test(after)) {
        scripts.push(after);
        i++;
      }
    }
  }
  return only(scripts);
}

function isWithin(root: string, path: string): boolean {
  const inside = relative(root, path);
  return !isAbsolute(inside) && inside !== ".." && !inside.startsWith(`..${sep}`);
}

/**
 * The real path of `name` as a shell with `env`'s PATH would find it; undefined when it is not an
 * executable file there. A link that leads from a PATH folder outside `workspaceRoot` to a file
 * inside it is passed over: the agent can rewrite that file.
 */
export function resolveProgram(
  name: string,
  env: Readonly<Record<string, string | undefined>>,
  workspaceRoot?: string,
  batchFiles = false,
): string | undefined {
  const windows = runsWindows();
  const bare = !name.includes("/") && !(windows && name.includes("\\"));
  // A bare `sh` or `bash` is the trusted shell, never a PATH entry such as WSL's.
  if (windows && bare && ["sh", "bash"].includes(programName(name))) {
    const shell = commandShell();
    // With no shell, `canonicalExecutable` says why `/bin/sh` cannot run.
    return "path" in shell ? shell.path : "/bin/sh";
  }
  // Windows calls every file executable; only these start without a shell, and with `batchFiles`
  // the shims that `cmd.exe` runs.
  const endings = batchFiles ? [".exe", ".com", ".cmd", ".bat"] : [".exe", ".com"];
  const files =
    windows && extname(name) === "" ? endings.map((ending) => `${name}${ending}`) : [name];
  if (networkPath(name)) return undefined;
  const candidates = isAbsolute(name)
    ? [name]
    : bare
      ? (env["PATH"] ?? "")
          .split(delimiter)
          .filter((dir) => isAbsolute(dir) && !networkPath(dir))
          .flatMap((dir) => files.map((file) => join(dir, file)))
      : [];
  for (const candidate of candidates) {
    try {
      const real = realPath(candidate);
      if (!statSync(real).isFile()) continue;
      // A workspace folder that is gone holds no file a link could lead to.
      if (workspaceRoot !== undefined && !isAbsolute(name) && existsSync(workspaceRoot)) {
        // `native` gives the letter case on disk, so a path written in another case still compares.
        const root = realpathSync.native(workspaceRoot);
        const folder = realpathSync.native(dirname(candidate));
        if (isWithin(root, realpathSync.native(candidate)) && !isWithin(root, folder)) continue;
      }
      accessSync(real, constants.X_OK);
      return real;
    } catch {
      // Not here: try the next PATH entry.
    }
  }
  return undefined;
}
