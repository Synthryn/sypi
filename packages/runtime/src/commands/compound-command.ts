import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { basename, delimiter, isAbsolute, join } from "node:path";

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "csh", "tcsh", "fish"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;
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

/** Every command-shaped piece of `script`, however it is chained; over-approximates, never under. */
function looseWords(script: string): string[][] {
  const pieces: string[][] = [];
  let words: string[] = [];
  let word: string | undefined;
  const endWord = () => {
    if (word !== undefined) words.push(word);
    word = undefined;
  };
  const endPiece = () => {
    endWord();
    if (words.length > 0) pieces.push(words);
    words = [];
  };
  for (let i = 0; i < script.length; i++) {
    const char = script[i] as string;
    if (char === "'" || char === '"') {
      word ??= "";
      for (i++; i < script.length && script[i] !== char; i++) {
        if (char === '"' && script[i] === "\\" && i + 1 < script.length) i++;
        word += script[i];
      }
    } else if (char === "\\" && i + 1 < script.length) {
      word = (word ?? "") + script[++i];
    } else if (";&|\n(){}`".includes(char)) {
      endPiece();
    } else if (/\s/u.test(char)) {
      endWord();
    } else {
      word = (word ?? "") + char;
    }
  }
  endPiece();
  return pieces;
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
 * Strips leading `VAR=value` words and wrapper programs, with their options and option values, from
 * one piece. A wrapper option it does not know yields a piece headed `UNRECOGNISED_WRAPPER`.
 */
export function normalizePiece(piece: readonly string[]): string[] {
  let words = [...piece];
  for (;;) {
    while (words[0] !== undefined && ASSIGNMENT.test(words[0])) words.shift();
    const head = words[0];
    const name = head === undefined ? "" : basename(head);
    if (!Object.hasOwn(WRAPPER_OPTIONS, name)) break;
    const skipped = skipWrapperOptions(words.slice(1), WRAPPER_OPTIONS[name] as WrapperOptions);
    if (skipped === undefined) return [UNRECOGNISED_WRAPPER, ...words];
    words = words.slice(1 + skipped);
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
export function commandPieces(executable: string, argv: readonly string[], depth = 0): string[][] {
  const direct = normalizePiece([executable, ...argv]);
  const script = scriptOf(direct[0] ?? executable, direct.slice(1));
  if (script === undefined || depth >= MAX_DEPTH) return [direct];
  const nested = looseWords(script).flatMap((piece) => {
    const [head, ...rest] = normalizePiece(piece);
    return head === undefined ? [] : commandPieces(head, rest, depth + 1);
  });
  // Command substitutions run inside quotes too; scan their bodies as scripts of their own.
  const inner = [...script.matchAll(/\$\(([^()]*)\)|`([^`]*)`/gu)].flatMap((match) =>
    looseWords(match[1] ?? match[2] ?? "").flatMap((piece) => {
      const [head, ...rest] = normalizePiece(piece);
      return head === undefined ? [] : commandPieces(head, rest, depth + 1);
    }),
  );
  return [direct, ...nested, ...inner];
}

/** `sh -c script`, also with extra short flags (`-lc`, `-ec`): the script to scan for dangerous pieces. */
function scriptOf(executable: string, argv: readonly string[]): string | undefined {
  if (!SHELLS.has(basename(executable))) return undefined;
  const flag = argv.findIndex((arg) => /^-[a-z]*c[a-z]*$/u.test(arg));
  return flag >= 0 ? argv[flag + 1] : undefined;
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
