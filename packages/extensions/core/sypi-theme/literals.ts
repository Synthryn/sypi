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

/** A hex colour anywhere in source. */
const HEX = /#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})\b/giu;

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

/** Source that ships. Data files, the vendored tree, and tests are not it. */
const SOURCE_SUFFIX = [".ts", ".tsx", ".mts", ".mjs", ".js"];

const EXCLUDED_PREFIX = ["packages/", "test/", "tooling/", "scripts/"];

/** This domain derives palettes, so its own numbers are the exception it owns. */
const DOMAIN_PREFIX = "extensions/sypi-theme/";

const TEST_FILE = /(?:^|\/|\.)test\.ts$/u;

export function isScannedSource(file: string): boolean {
  if (EXCLUDED_PREFIX.some((prefix) => file.startsWith(prefix))) return false;
  if (TEST_FILE.test(file)) return false;
  return SOURCE_SUFFIX.some((suffix) => file.endsWith(suffix));
}

/**
 * Colour literals in one file's text. Exported so the suite can plant a
 * violation against a synthetic path instead of writing one into the tree.
 */
export function scanSource(file: string, text: string): LiteralFinding[] {
  const findings: LiteralFinding[] = [];
  const patterns: ReadonlyArray<readonly [RegExp, string]> = [
    [HEX, "a hex colour belongs in a theme file, not in a component"],
    [CSS_FUNCTION, "a colour function belongs in a theme file, not in a component"],
    [SGR_COLOR, "an SGR colour escape bypasses the theme entirely"],
  ];
  const lines = text.split("\n");
  for (const [pattern, reason] of patterns) {
    lines.forEach((line, index) => {
      pattern.lastIndex = 0;
      const match = pattern.exec(line);
      if (match === null) return;
      findings.push({ file, line: index + 1, text: match[0], reason });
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
    if (file.startsWith(DOMAIN_PREFIX) || !isScannedSource(file)) continue;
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
