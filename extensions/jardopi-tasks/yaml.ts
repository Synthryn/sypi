/**
 * Minimal YAML subset for ordna's on-disk format (`.ordna/config.yaml` and
 * task frontmatter): top-level `key: scalar`, `key: [flow, seq]`, and block
 * sequences (`key:` + `  - item`). No nesting, anchors, or multi-line scalars.
 * The serializer mirrors the `yaml` npm package's output style so files
 * round-trip byte-for-byte.
 *
 * Format adapted from ordna — https://github.com/FreHilm/ordna (MIT).
 */

export type YamlScalar = string | number | boolean | null;
export type YamlValue = YamlScalar | YamlScalar[];

function unquote(raw: string): string | undefined {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    return raw.slice(1, -1).replace(/\\(.)/g, "$1");
  }
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
    return raw.slice(1, -1).replaceAll("''", "'");
  }
  return undefined;
}

/** One scalar token → string/number/boolean/null. */
export function parseScalar(raw: string): YamlScalar {
  let value = raw.trim();
  const quoted = unquote(value);
  if (quoted !== undefined) return quoted;
  const comment = value.indexOf(" #");
  if (comment >= 0) value = value.slice(0, comment).trimEnd();
  if (value === "" || value === "null" || value === "~") return null;
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^-?\d+$/.test(value)) return Number.parseInt(value, 10);
  if (/^-?\d+\.\d+$/.test(value)) return Number.parseFloat(value);
  return value;
}

/** Parse a flat YAML block into key → value. Throws on unsupported syntax. */
export function parseYamlBlock(text: string): Record<string, YamlValue> {
  const out: Record<string, YamlValue> = {};
  const lines = text.split("\n");
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    index += 1;
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const match = /^([^\s:#][^:]*):(.*)$/.exec(line);
    if (match === null) throw new Error(`yaml: cannot parse line "${line}"`);
    const key = (match[1] ?? "").trim();
    let rest = (match[2] ?? "").trim();
    // folded long scalar: continuation lines join with a single space
    while (index < lines.length && isFoldContinuation(rest, lines[index] ?? "")) {
      rest += ` ${(lines[index] ?? "").trim()}`;
      index += 1;
    }
    if (rest === "") {
      // block sequence (or an empty value, which ordna never writes)
      const items: YamlScalar[] = [];
      while (index < lines.length) {
        const item = /^\s+-\s*(.*)$/.exec(lines[index] ?? "");
        if (item === null) break;
        items.push(parseScalar(item[1] ?? ""));
        index += 1;
      }
      out[key] = items;
    } else if (rest.startsWith("[") && rest.endsWith("]")) {
      const inner = rest.slice(1, -1).trim();
      out[key] = inner === "" ? [] : inner.split(",").map((part) => parseScalar(part));
    } else {
      out[key] = parseScalar(rest);
    }
  }
  return out;
}

/**
 * True when `next` continues the scalar accumulated in `rest`: the quote is
 * still open, or `next` is an indented fold continuation of a plain scalar
 * (the yaml lib folds plain scalars past 80 columns too). Keys live at
 * column 0 in this flat format, so an indented `key:` line is unsupported
 * nesting and must keep erroring, not silently join.
 */
function isFoldContinuation(rest: string, next: string): boolean {
  if (rest === "") return false; // block sequence, not a scalar
  if (isOpenQuoted(rest)) return true;
  if (!/^\s+\S/.test(next)) return false;
  return !/^\s+[^\s:#][^:]*:(\s|$)/.test(next);
}

/** A quoted scalar whose closing quote hasn't appeared yet (folded across lines). */
function isOpenQuoted(value: string): boolean {
  const quote = value[0];
  if (quote !== '"' && quote !== "'") return false;
  if (value.length === 1) return true;
  if (quote === '"') return !value.endsWith('"') || value.endsWith('\\"');
  return !value.endsWith("'");
}

function needsQuote(value: string): boolean {
  if (value === "") return true;
  if (/^\s|\s$/.test(value)) return true;
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(value)) return true;
  if (value.includes(": ") || value.endsWith(":")) return true;
  if (value.includes(" #")) return true;
  if (/^(null|~|true|false)$/i.test(value)) return true;
  if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(value)) return true;
  return false;
}

/** Serialize one scalar, quoting like the `yaml` npm package would. */
export function serializeScalar(value: YamlScalar): string {
  if (value === null) return "null";
  if (typeof value !== "string") return String(value);
  if (!needsQuote(value)) return value;
  if (value.includes('"') && !value.includes("'")) return `'${value}'`;
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

const LINE_WIDTH = 80;

/**
 * Render `key: value`, folding at spaces like the `yaml` npm package when the
 * line would exceed 80 columns: first break at column 80 minus the `key: `
 * prefix, later breaks at 80 minus the continuation indent (two spaces).
 */
export function renderScalarLine(key: string, value: YamlScalar, indent = "  "): string {
  const scalar = serializeScalar(value);
  const prefix = `${key}: `;
  if (prefix.length + scalar.length <= LINE_WIDTH) return `${prefix}${scalar}`;
  const endStep = LINE_WIDTH - indent.length;
  let end = LINE_WIDTH - prefix.length;
  const folds: number[] = [];
  let split: number | undefined;
  for (let i = 0; i < scalar.length; i += 1) {
    if (
      scalar[i] === " " &&
      i > 0 &&
      scalar[i - 1] !== " " &&
      scalar[i - 1] !== "\\" &&
      scalar[i + 1] !== " "
    ) {
      split = i;
    }
    if (i >= end && split !== undefined) {
      folds.push(split);
      end = split + endStep;
      split = undefined;
    }
  }
  const parts: string[] = [];
  let start = 0;
  for (const fold of folds) {
    parts.push(scalar.slice(start, fold));
    start = fold + 1;
  }
  parts.push(scalar.slice(start));
  return prefix + parts.join(`\n${indent}`);
}
