import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { basename, delimiter, isAbsolute, join } from "node:path";

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "csh", "tcsh", "fish"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/u;
/** Words that may stand before a command in a script; `function` and `repeat` also take one. */
const LEADING_KEYWORDS = new Set(
  "if then elif else while until do ! { } coproc not and or begin builtin noglob nocorrect -".split(
    " ",
  ),
);
/** Shell syntax that changes what a word means; an unquoted one makes a chain too opaque to match. */
const UNSAFE_UNQUOTED = new Set("<>();`$*?[{~#!\\\n");
const MAX_DEPTH = 3;

/** The script of `sh|bash|zsh -c '<script>'`, or undefined for any other command. */
export function shellScript(executable: string, argv: readonly string[]): string | undefined {
  if (!SHELLS.has(basename(executable))) return undefined;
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
  /** `&>` is a lone `&` and a redirection, as in dash. */
  readonly splitsAmpersandRedirect: boolean;
  /** Braces need no spaces around them. */
  readonly tightBraces: boolean;
}

const BLANKS = " \t\r\v\f";
const ANSI_ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", e: "\u001b" };

/** The text of a `$'...'` body. */
function ansiText(body: string): string {
  return body.replace(
    /\\(?:x([0-9A-Fa-f]{1,2})|([0-7]{1,3})|(.))/gsu,
    (_, hex: string | undefined, octal: string | undefined, other: string | undefined) => {
      if (other !== undefined) return ANSI_ESCAPES[other] ?? other;
      return String.fromCharCode(Number.parseInt(hex ?? octal ?? "", hex === undefined ? 8 : 16));
    },
  );
}

/**
 * Appends to `pieces` every command-shaped piece of `script`, however it is chained, those in
 * substitutions and heredoc bodies included; over-approximates, never under.
 */
function looseWords(script: string, dialect: Dialect, pieces: string[][], prose = false): void {
  const heredocs: { delimiter: string; stripTabs: boolean; literal: boolean }[] = [];

  /** Skips the expansion starting at `i`, scanning the commands in it; returns its last index. */
  const expansion = (i: number, inQuotes: boolean): number => {
    if (script[i] === "`") {
      let end = i + 1;
      while (end < script.length && script[end] !== "`") end += script[end] === "\\" ? 2 : 1;
      const body = script.slice(i + 1, end);
      looseWords(body.replace(inQuotes ? /\\([\\`$"])/gu : /\\([\\`$])/gu, "$1"), dialect, pieces);
      return end;
    }
    if (script[i] !== "$") return i;
    let at = i + 1;
    while (script.startsWith("\\\n", at)) at += 2;
    const next = script[at];
    if (next === "$") return at;
    if (next === "(") return code(at + 1, ")");
    if (next !== "{") return i;
    // `${ list; }` runs its commands.
    return /[\s|]/u.test(script[at + 1] ?? "") ? code(at + 1, "}") : braces(at + 1, inQuotes);
  };

  /** Skips a `${...}` whose body starts at `i`; returns the index of its `}`. */
  const braces = (i: number, inQuotes: boolean): number => {
    for (; i < script.length && script[i] !== "}"; i++) {
      const char = script[i];
      if (char === "\\") i++;
      else if (char === '"') i = doubleQuoted(i + 1, '"')[1];
      else if (char === "'" && !inQuotes) {
        const end = script.indexOf("'", i + 1);
        i = end < 0 ? script.length : end;
      } else i = expansion(i, inQuotes);
    }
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
    return [text, i];
  };

  /** Reads the pending heredoc bodies, which start at `i`; returns where the script goes on. */
  const heredocBodies = (i: number, inSubstitution: boolean): number => {
    for (const { delimiter: end, stripTabs, literal } of heredocs.splice(0)) {
      const lines: string[] = [];
      while (i < script.length) {
        const newline = script.indexOf("\n", i);
        const stop = newline < 0 ? script.length : newline;
        let line = script.slice(i, stop);
        if (stripTabs) line = line.replace(/^\t+/u, "");
        if (line.replace(/\r$/u, "") === end) {
          i = stop + 1;
          break;
        }
        // `$(cat <<EOF` may close on the delimiter's line.
        if (inSubstitution && line.startsWith(`${end})`)) {
          i = stop - line.length + end.length;
          break;
        }
        lines.push(line);
        i = stop + 1;
      }
      // A body may feed a shell, and must not open a quote in the script around it.
      const body = lines.join("\n");
      looseWords(body, dialect, pieces);
      if (!literal) looseWords(body, dialect, pieces, true);
    }
    return i;
  };

  /** Scans commands from `i` up to the `close` that ends this substitution; returns its index. */
  const code = (i: number, close: ")" | "}" | ""): number => {
    let words: string[] = [];
    let word: string | undefined;
    let quoted = false;
    // The next word is a redirection's target, or a here-string, not part of the command.
    let redirected: "target" | "text" | undefined;
    let input: string[] = [];
    // Open parentheses, true for the inner one of `((`.
    const parens: boolean[] = [];
    // Open `case` statements, whose patterns end in an unpaired `)`.
    let cases = 0;
    const add = (text: string) => {
      word = (word ?? "") + text;
    };
    const flush = () => {
      if (words.length > 0) {
        pieces.push(words);
        const head = normalizePiece(words)[0];
        if (head !== undefined && SHELLS.has(basename(head)))
          for (const text of input) pieces.push([head, "-c", text]);
      }
      words = [];
    };
    const endWord = () => {
      let text = word;
      word = undefined;
      const plain = !quoted;
      quoted = false;
      if (text === undefined) return;
      if (redirected !== undefined) {
        if (redirected === "text") input.push(text);
        redirected = undefined;
        return;
      }
      let closes = false;
      if (plain) {
        if (text === "{" || text === "}") return flush();
        if (dialect.tightBraces) {
          if (words.length === 0 && text.startsWith("{")) text = text.slice(1);
          closes = text.endsWith("}") && !text.includes("{");
          if (closes) text = text.slice(0, -1);
        }
        if ((text === "case" || text === "esac") && words.every((w) => LEADING_KEYWORDS.has(w)))
          cases = Math.max(0, cases + (text === "case" ? 1 : -1));
      }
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
      if (char === "'" || (char === "$" && next === "'")) {
        const ansi = char === "$";
        let end = i + (ansi ? 2 : 1);
        const start = end;
        while (end < script.length && script[end] !== "'")
          end += ansi && script[end] === "\\" ? 2 : 1;
        const body = script.slice(start, end);
        add(ansi ? ansiText(body) : body);
        quoted = true;
        i = end;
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
        !parens.includes(true)
      ) {
        const newline = script.indexOf("\n", i);
        i = (newline < 0 ? script.length : newline) - 1;
      } else if (close === "}" && char === "}" && word === undefined) {
        break;
      } else if (char === "<" || char === ">") {
        // `2>` and `{fd}>` name the descriptor, not an argument.
        if (word !== undefined && /^(?:\d+|\{\w+\})$/u.test(word)) word = undefined;
        endWord();
        const heredoc = /^<<(?!<)(-?)[ \t]*((?:\\.|'[^']*'|"[^"]*"|[^\s;&|<>()'"\\])+)/u;
        const match =
          char === "<" && next === "<" && !parens.includes(true)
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
          });
          i += all.length - 1;
        } else {
          while ("<>&|".includes(script[i + 1] ?? " ")) i++;
          redirected = "target";
        }
      } else if (char === "&" && next === ">" && !dialect.splitsAmpersandRedirect) {
        endWord();
      } else if (char === "(") {
        endPiece();
        parens.push(script[i - 1] === "(");
      } else if (char === ")") {
        endPiece();
        if (parens.length > 0) parens.pop();
        else if (close === ")" && cases === 0) break;
      } else if (";&|\n".includes(char)) {
        endPiece();
        if (char === "\n" && heredocs.length > 0) i = heredocBodies(i + 1, close === ")") - 1;
      } else if (BLANKS.includes(char)) {
        endWord();
      } else {
        add(char);
      }
    }
    endPiece();
    return i;
  };

  // An unquoted heredoc body is text in which only substitutions run.
  if (prose) doubleQuoted(0, "");
  else code(0, "");
}

/** Head of a piece whose wrapper options could not be read; the critical gate sends such a piece to a person. */
export const UNRECOGNISED_WRAPPER = "<unrecognised-wrapper-option>";

/** A wrapper's options: short letters and long names that take a value, and those that take none. */
interface WrapperOptions {
  readonly short: { readonly value: string; readonly flag: string };
  readonly long: { readonly value: readonly string[]; readonly flag: readonly string[] };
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
};

/** Words after a wrapper's name up to its command, or undefined when an option is not one the wrapper is known to have. */
function skipWrapperOptions(words: readonly string[], options: WrapperOptions): number | undefined {
  let i = 0;
  while (i < words.length) {
    const word = words[i] as string;
    if (word === "--") return i + 1;
    if (ASSIGNMENT.test(word)) i++;
    else if (word === "-") i++;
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
function normalizePiece(piece: readonly string[]): string[] {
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
    const name = basename(head);
    if (!Object.hasOwn(WRAPPER_OPTIONS, name)) break;
    const skipped = skipWrapperOptions(words.slice(1), WRAPPER_OPTIONS[name] as WrapperOptions);
    if (skipped === undefined) return [UNRECOGNISED_WRAPPER, ...words];
    // `timeout` takes a duration before the command.
    words = words.slice(1 + skipped + (name === "timeout" ? 1 : 0));
  }
  return words;
}

/** A piece with git's global options (`-C dir`, `-c k=v`) removed, so `git -C x push` reads as `git push`. */
export function withoutGitGlobals(piece: readonly string[]): readonly string[] {
  const [head, ...tail] = piece;
  return head !== undefined && basename(head) === "git"
    ? [head, ...gitArguments(tail).rest]
    : piece;
}

/** Splits git's global options (`-C dir`, `-c k=v`, `--git-dir=...`) from the subcommand and its arguments. */
export function gitArguments(args: readonly string[]): { dir?: string; rest: string[] } {
  let dir: string | undefined;
  let i = 0;
  for (; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === "-C") dir = args[++i];
    else if (arg === "-c" || arg === "--git-dir" || arg === "--work-tree" || arg === "--namespace")
      i++;
    else if (!arg.startsWith("-")) break;
  }
  return { ...(dir === undefined ? {} : { dir }), rest: args.slice(i) };
}

/**
 * The command and every command a shell script it runs could start, normalized: the argv a safety
 * check should look at. A direct command is its own single piece.
 */
export function commandPieces(executable: string, argv: readonly string[]): string[][] {
  return piecesOf(executable, argv, "", 0);
}

/** `commandPieces` for a command started by the shell named `shell`, `depth` scripts down. */
function piecesOf(
  executable: string,
  argv: readonly string[],
  shell: string,
  depth: number,
): string[][] {
  const direct = normalizePiece([executable, ...argv]);
  const [head = executable, ...args] = direct;
  const name = basename(head);
  const own = SHELLS.has(name) ? name : shell;
  const scripts = depth >= MAX_DEPTH ? [] : scriptsOf(name, args);
  const nested: string[][] = [];
  for (const script of scripts) {
    const zsh = own === "zsh";
    // `sh` may be bash or dash, so a script with `&>` is read both ways.
    const readings = !zsh && own !== "bash" && script.includes("&>") ? [false, true] : [false];
    for (const splitsAmpersandRedirect of readings) {
      const found: string[][] = [];
      looseWords(script, { splitsAmpersandRedirect, tightBraces: zsh }, found);
      for (const piece of found) {
        const [program, ...rest] = normalizePiece(piece);
        if (program !== undefined) nested.push(...piecesOf(program, rest, own, depth + 1));
      }
    }
  }
  return [direct, ...nested];
}

/**
 * The scripts a command runs: a shell's `-c` operand, also with extra flags (`-lc`, `-c -e --`),
 * and what `eval`, `trap` and `alias` are given.
 */
function scriptsOf(name: string, argv: readonly string[]): string[] {
  if (name === "eval") return [argv.join(" ")];
  if (name === "trap") return argv.filter((arg) => !arg.startsWith("-")).slice(0, 1);
  if (name === "alias")
    return argv.flatMap((arg) => (arg.includes("=") ? [arg.slice(arg.indexOf("=") + 1)] : []));
  if (!SHELLS.has(name)) return [];
  if (name === "fish") {
    const long = argv.findIndex((arg) => /^--command(?:=|$)/u.test(arg));
    if (long >= 0) return [argv[long]?.split("=").slice(1).join("=") || (argv[long + 1] ?? "")];
  }
  const flag = argv.findIndex((arg) => /^-[A-Za-z]*c[A-Za-z]*$/u.test(arg));
  if (flag < 0) return [];
  const scripts: string[] = [];
  // The script is the first operand after `-c`; more options may stand between them.
  for (let i = flag; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--" || arg === "-") return [...scripts, ...argv.slice(i + 1, i + 2)];
    if (!/^[-+]./u.test(arg)) return [...scripts, arg];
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
  return scripts;
}

/** The real path of `name` as a shell with `env`'s PATH would find it; undefined when it is not an executable file there. */
export function resolveProgram(
  name: string,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const candidates = isAbsolute(name)
    ? [name]
    : name.includes("/")
      ? []
      : (env["PATH"] ?? "")
          .split(delimiter)
          .filter((dir) => isAbsolute(dir))
          .map((dir) => join(dir, name));
  for (const candidate of candidates) {
    try {
      const real = realpathSync(candidate);
      if (!statSync(real).isFile()) continue;
      accessSync(real, constants.X_OK);
      return real;
    } catch {
      // Not here: try the next PATH entry.
    }
  }
  return undefined;
}
