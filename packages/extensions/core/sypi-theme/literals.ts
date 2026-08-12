/**
 * sypi-theme/literals — the rule that makes the whole thing work, mechanised.
 *
 * A component names a role and a theme answers. One hex in a component and
 * every other theme becomes a hack, so this belongs in the gate rather than in
 * review. Colours live in theme files and in this domain's data; source that
 * ships to a terminal holds none.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface LiteralFinding {
  readonly file: string;
  readonly line: number;
  readonly text: string;
  readonly reason: string;
}

/**
 * A hex colour anywhere in source. An HTML numeric character reference wears
 * the same shape - `&#039;` is an apostrophe, not a grey - so a preceding `&`
 * disqualifies the match.
 */
const HEX = /(?<!&)#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})\b/giu;

/**
 * CSS-style colour functions, which reach a terminal through HTML export. The
 * generic `color(...)` form is deliberately absent: `color` is an ordinary
 * identifier in this codebase and matching it turns the gate into noise.
 */
const CSS_FUNCTION = /\b(?:rgba?|hsla?|oklch|oklab)\s*\(/giu;

/**
 * An SGR sequence that *sets* a colour. Resets (39, 49) and attributes (bold,
 * italic) are not colours and stay legal - a component turning bold on has
 * chosen no palette.
 */
const SGR_COLOR = /\\x1b\[[0-9;]*?(?:3[0-7]|38|4[0-7]|48|9[0-7]|10[0-7])(?:[;m])/gu;

/** Chalk's fixed yellow bypasses the active palette just as surely as raw SGR. */
const CHALK_YELLOW = /\bchalk\.(?:yellow|yellowBright)\b/gu;

/** Source that ships. Data files, the vendored tree, and tests are not it. */
const SOURCE_SUFFIX = [".ts", ".tsx", ".mts", ".mjs", ".js"];

/** The gate's own machinery and the root suite reach no terminal. */
const EXCLUDED_PREFIX = ["test/", "tooling/", "scripts/"];

/** A package's own suite, and third-party code this repository does not author. */
const EXCLUDED_SEGMENT = /(?:^|\/)(?:test|vendor)\//u;

/**
 * The theme layer, where a colour is the product's answer to a role rather than
 * a component's private decision. Each entry is a directory whose whole purpose
 * is the palette, or one named file. Nothing is exempted by shape: a rule like
 * "any file ending -theme.ts" is one rename away from being no rule at all.
 */
const THEME_DOMAIN = [
  // Derives palettes, so its own numbers are the data it owns.
  "packages/extensions/core/sypi-theme/",
  // Theme definitions, the ANSI palette a terminal fixes rather than a theme,
  // and the single encoder that turns a role into an escape sequence.
  "packages/coding-agent/src/modes/interactive/theme/",
  // The palette for the browser page the OAuth callback serves. No terminal
  // theme reaches a browser, so this page carries its own.
  "packages/ai/src/auth/oauth/oauth-page-theme.ts",
  // The official browser bundle contains its own CSS theme tokens and is
  // checked separately by the remote package/UI gates.
  "packages/extensions/optional/sypi-remote/web/app.js",
];

const TEST_FILE = /(?:^|\/|\.)test\.[jt]s$/u;

export function isScannedSource(file: string): boolean {
  if (THEME_DOMAIN.some((entry) => file === entry || file.startsWith(entry))) return false;
  if (EXCLUDED_PREFIX.some((prefix) => file.startsWith(prefix))) return false;
  if (EXCLUDED_SEGMENT.test(file)) return false;
  if (TEST_FILE.test(file)) return false;
  return SOURCE_SUFFIX.some((suffix) => file.endsWith(suffix));
}

type CodeMode = "code" | "template" | "quote" | "regex" | "line" | "block";

/** An open template literal, or an open `${` inside one and its brace depth. */
type TemplateFrame = { readonly kind: "template" } | { kind: "interpolation"; braces: number };

/**
 * A `/` opens a regular expression rather than dividing when the token before it
 * cannot end an expression. Without this, `/'/g` reads as an opening quote and
 * every comment after it in the file goes unrecognised.
 */
const REGEX_PRECEDER = new Set("(,=:[!&|?{};+-*%~^<>");
const REGEX_KEYWORD = new Set([
  "await",
  "case",
  "delete",
  "do",
  "else",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield",
]);

/**
 * The same text with comment bodies blanked, positions and line breaks intact.
 *
 * A comment reaches no terminal, and text there wears colour shapes it does not
 * mean: `#4144` is an issue reference and `#039` an escaped apostrophe. Strings
 * are walked rather than skipped so a `//` inside a URL cannot blank the rest of
 * a line and hide a real colour behind it, and nested `${}` is tracked because a
 * template inside a template otherwise leaves the walk one quote out of step for
 * the rest of the file.
 */
function codeOnly(text: string): string {
  let out = "";
  const frames: TemplateFrame[] = [];
  let mode: CodeMode = "code";
  let quote = "";
  let inCharClass = false;
  let lastToken = "";
  let lastWord = "";
  let index = 0;
  const closeToCode = (token: string): void => {
    mode = "code";
    lastToken = token;
    lastWord = "";
  };
  while (index < text.length) {
    const char = text[index] ?? "";
    const next = text[index + 1];

    if (mode === "line" || mode === "block") {
      if (mode === "block" && char === "*" && next === "/") {
        mode = "code";
        out += "  ";
        index += 2;
        continue;
      }
      if (char === "\n") {
        if (mode === "line") mode = "code";
        out += "\n";
        index += 1;
        continue;
      }
      out += " ";
      index += 1;
      continue;
    }

    if (char === "\\" && mode !== "code") {
      out += char + (next ?? "");
      index += next === undefined ? 1 : 2;
      continue;
    }

    if (mode === "quote") {
      // An unterminated quote ends at the newline rather than swallowing the file.
      if (char === quote || char === "\n") closeToCode(char);
      out += char;
      index += 1;
      continue;
    }

    if (mode === "regex") {
      // A regular expression cannot span lines, so a newline ends it either way.
      if (char === "[") inCharClass = true;
      else if (char === "]") inCharClass = false;
      else if ((char === "/" && !inCharClass) || char === "\n") closeToCode(char);
      out += char;
      index += 1;
      continue;
    }

    if (mode === "template") {
      if (char === "$" && next === "{") {
        frames.push({ kind: "interpolation", braces: 0 });
        closeToCode("{");
        out += "${";
        index += 2;
        continue;
      }
      if (char === "`") {
        frames.pop();
        closeToCode("`");
      }
      out += char;
      index += 1;
      continue;
    }

    if (char === "/" && (next === "/" || next === "*")) {
      mode = next === "/" ? "line" : "block";
      out += "  ";
      index += 2;
      continue;
    }
    if (
      char === "/" &&
      (lastToken === "" || REGEX_PRECEDER.has(lastToken) || REGEX_KEYWORD.has(lastWord))
    ) {
      mode = "regex";
      inCharClass = false;
      out += char;
      index += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      mode = "quote";
      quote = char;
    } else if (char === "`") {
      frames.push({ kind: "template" });
      mode = "template";
    } else {
      const top = frames.at(-1);
      if (top !== undefined && top.kind === "interpolation") {
        if (char === "{") top.braces += 1;
        else if (char === "}") {
          if (top.braces === 0) {
            frames.pop();
            mode = "template";
          } else top.braces -= 1;
        }
      }
      if (char.trim() !== "") lastToken = char;
      lastWord = /[A-Za-z0-9_$]/u.test(char) ? lastWord + char : "";
    }
    out += char;
    index += 1;
  }
  return out;
}

/**
 * Colour literals in one file's text. Exported so the suite can plant a
 * violation against a synthetic path instead of writing one into the tree.
 */
export function scanSource(file: string, text: string): LiteralFinding[] {
  const findings: LiteralFinding[] = [];
  const patterns: ReadonlyArray<readonly [RegExp, string]> = [
    [
      HEX,
      "a hex colour belongs in a theme file, not in a component — move it into a theme file or this domain's own data",
    ],
    [
      CSS_FUNCTION,
      "a colour function belongs in a theme file, not in a component — move it into a theme file or this domain's own data",
    ],
    [
      SGR_COLOR,
      "an SGR colour escape bypasses the theme entirely — replace it with a theme colour from sypi-theme",
    ],
    [
      CHALK_YELLOW,
      "chalk yellow bypasses the active theme — use a semantic theme warning or non-colour CLI emphasis",
    ],
  ];
  const lines = codeOnly(text).split("\n");
  for (const [pattern, reason] of patterns) {
    lines.forEach((line, index) => {
      pattern.lastIndex = 0;
      // Every match, not the first: one colour per line would let a second hide
      // behind the one being fixed.
      for (const match of line.matchAll(pattern)) {
        findings.push({ file, line: index + 1, text: match[0], reason });
      }
    });
  }
  return findings;
}

function trackedFiles(root: string): string[] {
  return execFileSync("git", ["ls-files", "-z"], {
    encoding: "utf8",
    cwd: root,
    maxBuffer: 1 << 28,
  })
    .split("\0")
    .filter((file) => file.length > 0);
}

/** Every colour literal in shipped source across the repository. */
export function colorLiteralFindings(root: string): LiteralFinding[] {
  const findings: LiteralFinding[] = [];
  for (const file of trackedFiles(root)) {
    if (!isScannedSource(file)) continue;
    let text: string;
    try {
      text = readFileSync(join(root, file), "utf8");
    } catch {
      continue;
    }
    findings.push(...scanSource(file, text));
  }
  return findings.toSorted((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}
