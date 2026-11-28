/** How a language's functions are found: by braces (`js`, `go`, `rs`) or by indentation (`py`). */
export type Kind = "js" | "go" | "rs" | "py";

export interface Language {
  readonly id: string;
  readonly name: string;
  readonly extensions: readonly string[];
  /** Markers that start a comment running to the end of the line. */
  readonly line: readonly string[];
  /** Comment delimiters; `doc` ones count only when no code comes before them on the line. */
  readonly block: readonly { open: string; close: string; doc?: true }[];
  /** Characters that quote a string on one line. */
  readonly quotes: string;
  /** Languages with function-level complexity. */
  readonly kind?: Kind;
}

const C = [{ open: "/*", close: "*/" }] as const;
const slashes = ["//"] as const;
const hash = ["#"] as const;
const QUOTES = "\"'";

const make = (
  id: string,
  name: string,
  extensions: string,
  line: readonly string[],
  block: Language["block"],
  more: { quotes?: string; kind?: Kind } = {},
): Language => ({
  id,
  name,
  extensions: extensions.split(" "),
  line,
  block,
  quotes: more.quotes ?? QUOTES,
  ...(more.kind === undefined ? {} : { kind: more.kind }),
});

export const LANGUAGES: readonly Language[] = [
  make("ts", "TypeScript", ".ts .tsx .mts .cts", slashes, C, { quotes: "\"'`", kind: "js" }),
  make("js", "JavaScript", ".js .jsx .mjs .cjs", slashes, C, { quotes: "\"'`", kind: "js" }),
  make(
    "py",
    "Python",
    ".py",
    hash,
    [
      { open: '"""', close: '"""', doc: true },
      { open: "'''", close: "'''", doc: true },
    ],
    { kind: "py" },
  ),
  make("go", "Go", ".go", slashes, C, { quotes: "\"'`", kind: "go" }),
  make("rs", "Rust", ".rs", slashes, C, { quotes: '"', kind: "rs" }),
  make("java", "Java", ".java", slashes, C),
  make("kt", "Kotlin", ".kt .kts", slashes, C),
  make("c", "C", ".c .h", slashes, C),
  make("cpp", "C++", ".cc .cpp .cxx .hpp .hh .hxx", slashes, C),
  make("cs", "C#", ".cs", slashes, C),
  make("swift", "Swift", ".swift", slashes, C),
  make("php", "PHP", ".php", ["//", "#"], C),
  make("rb", "Ruby", ".rb", hash, []),
  make("sh", "Shell", ".sh .bash .zsh", hash, []),
  make("css", "CSS", ".css", [], C),
  make("scss", "SCSS", ".scss .less", slashes, C),
  make("html", "HTML", ".html .htm", [], [{ open: "<!--", close: "-->" }]),
  make("sql", "SQL", ".sql", ["--"], C),
  make("lua", "Lua", ".lua", ["--"], [{ open: "--[[", close: "]]" }]),
  make("yaml", "YAML", ".yaml .yml", hash, []),
  make("toml", "TOML", ".toml", hash, []),
];

export const LANGUAGE_IDS: readonly string[] = LANGUAGES.map((language) => language.id);

const BY_EXTENSION = new Map(
  LANGUAGES.flatMap((language) =>
    language.extensions.map((extension) => [extension, language] as const),
  ),
);

/** The language a file is read as, by its extension. */
export function languageOf(path: string): Language | undefined {
  const dot = path.lastIndexOf(".");
  return dot < 0 ? undefined : BY_EXTENSION.get(path.slice(dot).toLowerCase());
}
