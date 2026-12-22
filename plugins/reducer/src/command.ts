/**
 * Reads a shell command line well enough to name the program it runs, or to decline.
 * It is not a shell: it only has to recognise the few shapes whose output a reducer can read.
 */
export interface ParsedCommand {
  readonly program: string;
  readonly args: readonly string[];
}

type Token = { readonly word: string } | { readonly operator: string };

const OPERATORS = ["<<<", "<<", "&&", "||", "|&", ";;", "|", ";", "&", "\n"];

/** Splits on quotes, escapes and the shell's control operators; undefined when a quote never closes. */
function tokenize(line: string): Token[] | undefined {
  const tokens: Token[] = [];
  let word: string | undefined;
  let i = 0;
  const flush = () => {
    if (word !== undefined) tokens.push({ word });
    word = undefined;
  };
  while (i < line.length) {
    const ch = line[i] as string;
    if (ch === "'" || ch === '"') {
      const end = line.indexOf(ch, i + 1);
      if (end < 0) return undefined;
      word = (word ?? "") + line.slice(i + 1, end);
      i = end + 1;
    } else if (ch === "\\" && i + 1 < line.length) {
      word = (word ?? "") + line[i + 1];
      i += 2;
    } else if (ch === " " || ch === "\t") {
      flush();
      i++;
    } else {
      const operator = OPERATORS.find((candidate) => line.startsWith(candidate, i));
      if (operator === undefined) {
        word = (word ?? "") + ch;
        i++;
      } else {
        flush();
        tokens.push({ operator });
        i += operator.length;
      }
    }
  }
  flush();
  return tokens;
}

/** Options of the wrappers that take a separate value. */
const WRAPPER_VALUE_OPTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  sudo: new Set(["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-r", "-t", "-T", "-U"]),
  env: new Set(["-u", "-C", "-S"]),
  npx: new Set(["-p", "--package", "-c", "--call"]),
};
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;
const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Arguments that change the output into something a reader cannot follow line by line. */
const UNREADABLE = /^(?:-z|--null|--porcelain=v?2|--format=.*%00.*)$/u;

/**
 * The first command of the line, past `sudo`, `env`, `npx` and `VAR=x` prefixes. Undefined (do not
 * reduce) for a pipeline, a heredoc or here-string, an unreadable line, or arguments such as `-z`
 * and `--porcelain=v2` whose output is not text lines.
 */
export function parseCommand(line: string): ParsedCommand | undefined {
  const tokens = tokenize(line);
  if (!tokens) return undefined;
  const words: string[] = [];
  for (const token of tokens) {
    if ("operator" in token) {
      if (["|", "|&", "<<", "<<<"].includes(token.operator)) return undefined;
      // A later command of a list ends the first one; its output is not the first's alone.
      if (words.length === 0) continue;
      break;
    }
    words.push(token.word);
  }
  let i = 0;
  // Repeats because wrappers nest, and `env` and `sudo` allow assignments among their options.
  for (;;) {
    const word = words[i];
    if (word === undefined) return undefined;
    if (ASSIGNMENT.test(word)) i++;
    else if (word in WRAPPER_VALUE_OPTIONS && base(word) === word) {
      const valued = WRAPPER_VALUE_OPTIONS[word] as ReadonlySet<string>;
      i++;
      while (words[i]?.startsWith("-")) i += valued.has(words[i] as string) ? 2 : 1;
    } else break;
  }
  const program = base(words[i] ?? "");
  if (program === "") return undefined;
  const args = words.slice(i + 1);
  return args.some((arg) => UNREADABLE.test(arg)) ? undefined : { program, args };
}
