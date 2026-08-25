/**
 * Minimal TOML parser for codex config.toml. Supports section headers
 * ([mcp_servers.NAME]), bare and quoted keys, single/double-quoted strings
 * (basic escapes), single- and multi-line arrays, inline tables, booleans and
 * numbers, and # comments. Unsupported constructs (arrays of tables, dotted
 * keys, multiline strings) surface as TomlSyntaxError so the caller can record
 * a malformed-config issue instead of crashing the scan.
 *
 * The repo has no TOML dependency; the subset below is deliberately
 * hand-rolled to cover codex's [mcp_servers.*] tables.
 */

export type TomlValue = string | number | boolean | TomlValue[] | { [key: string]: TomlValue };

export class TomlSyntaxError extends Error {
  readonly line: number;

  constructor(message: string, line: number) {
    super(`${message} (line ${line})`);
    this.name = "TomlSyntaxError";
    this.line = line;
  }
}

export function isTomlTable(value: TomlValue | undefined): value is { [key: string]: TomlValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseToml(input: string): Record<string, TomlValue> {
  const root: Record<string, TomlValue> = {};
  const length = input.length;
  let index = 0;
  let line = 1;
  let current = root;

  const syntaxError = (message: string): never => {
    throw new TomlSyntaxError(message, line);
  };

  const peek = (): string | undefined => input[index];

  const skipWhitespace = (): void => {
    while (index < length && (input[index] === " " || input[index] === "\t")) index += 1;
  };

  const skipToEol = (): void => {
    while (index < length && input[index] !== "\n") index += 1;
  };

  const consumeNewlines = (): void => {
    for (;;) {
      if (peek() === "\n") {
        index += 1;
        line += 1;
        continue;
      }
      if (peek() === "\r" && input[index + 1] === "\n") {
        index += 2;
        line += 1;
        continue;
      }
      return;
    }
  };

  const skipSpaceAndComments = (): void => {
    for (;;) {
      skipWhitespace();
      if (peek() === "#") {
        skipToEol();
        continue;
      }
      consumeNewlines();
      return;
    }
  };

  const parseString = (): string => {
    const quote = peek();
    if (quote !== '"' && quote !== "'") syntaxError("expected string");
    index += 1;
    if (quote === "'") {
      const start = index;
      while (index < length && input[index] !== "'") {
        if (input[index] === "\n") syntaxError("unterminated literal string");
        index += 1;
      }
      if (index >= length) syntaxError("unterminated literal string");
      const value = input.slice(start, index);
      index += 1;
      return value;
    }
    let value = "";
    while (index < length) {
      const ch = input[index];
      if (ch === '"') {
        index += 1;
        return value;
      }
      if (ch === "\n") syntaxError("unterminated string");
      if (ch === "\\") {
        const esc = input[index + 1];
        let consumed = 2;
        switch (esc) {
          case "n":
            value += "\n";
            break;
          case "t":
            value += "\t";
            break;
          case "r":
            value += "\r";
            break;
          case "\\":
            value += "\\";
            break;
          case '"':
            value += '"';
            break;
          case "u": {
            const hex = input.slice(index + 2, index + 6);
            if (!/^[0-9A-Fa-f]{4}$/.test(hex)) syntaxError("invalid \\u escape");
            value += String.fromCodePoint(Number.parseInt(hex, 16));
            consumed = 6;
            break;
          }
          default:
            syntaxError(`unsupported escape \\${esc ?? ""}`);
        }
        index += consumed;
        continue;
      }
      value += ch;
      index += 1;
    }
    return syntaxError("unterminated string");
  };

  const parseNumber = (): number => {
    const start = index;
    if (peek() === "+" || peek() === "-") index += 1;
    while (index < length) {
      const ch = input[index];
      if (ch === undefined || !/[0-9_.eE+-]/.test(ch)) break;
      index += 1;
    }
    const raw = input.slice(start, index);
    const value = Number(raw);
    if (Number.isNaN(value)) syntaxError(`invalid number ${raw}`);
    return value;
  };

  const parseValue = (): TomlValue => {
    skipSpaceAndComments();
    const ch = peek();
    if (ch === '"' || ch === "'") return parseString();
    if (ch === "[") return parseArray();
    if (ch === "{") return parseInlineTable();
    if (ch === "t" || ch === "f") {
      if (input.startsWith("true", index)) {
        index += 4;
        return true;
      }
      if (input.startsWith("false", index)) {
        index += 5;
        return false;
      }
      syntaxError("invalid value");
    }
    if (ch !== undefined && /[0-9+-]/.test(ch)) return parseNumber();
    return syntaxError("invalid value");
  };

  const parseArray = (): TomlValue[] => {
    index += 1;
    const values: TomlValue[] = [];
    for (;;) {
      consumeNewlines();
      skipSpaceAndComments();
      if (index >= length) syntaxError("unterminated array");
      if (peek() === "]") {
        index += 1;
        return values;
      }
      values.push(parseValue());
      consumeNewlines();
      skipSpaceAndComments();
      if (peek() === ",") {
        index += 1;
        continue;
      }
      if (peek() === "]") {
        index += 1;
        return values;
      }
      syntaxError("expected , or ] in array");
    }
  };

  const parseInlineTable = (): { [key: string]: TomlValue } => {
    index += 1;
    const table: { [key: string]: TomlValue } = {};
    for (;;) {
      skipSpaceAndComments();
      if (index >= length) syntaxError("unterminated inline table");
      if (peek() === "}") {
        index += 1;
        return table;
      }
      const key = parseKey();
      skipSpaceAndComments();
      if (peek() !== "=") syntaxError(`expected = after key ${key}`);
      index += 1;
      skipSpaceAndComments();
      table[key] = parseValue();
      skipSpaceAndComments();
      if (peek() === ",") {
        index += 1;
        continue;
      }
      if (peek() === "}") {
        index += 1;
        return table;
      }
      syntaxError("expected , or } in inline table");
    }
  };

  const parseKey = (): string => {
    skipSpaceAndComments();
    const ch = peek();
    if (ch === '"' || ch === "'") return parseString();
    const start = index;
    while (index < length) {
      const keyChar = input[index];
      if (keyChar === undefined || !/[A-Za-z0-9_-]/.test(keyChar)) break;
      index += 1;
    }
    if (start === index) syntaxError("expected key");
    return input.slice(start, index);
  };

  const parseSectionPath = (): string[] => {
    index += 1;
    const path: string[] = [];
    for (;;) {
      path.push(parseKey());
      skipSpaceAndComments();
      if (peek() === ".") {
        index += 1;
        continue;
      }
      if (peek() === "]") {
        index += 1;
        return path;
      }
      syntaxError("expected . or ] in section header");
    }
  };

  const ensurePath = (path: readonly string[]): Record<string, TomlValue> => {
    let table = root;
    for (const part of path) {
      const existing = table[part];
      if (existing === undefined) {
        const next: Record<string, TomlValue> = {};
        table[part] = next;
        table = next;
      } else if (isTomlTable(existing)) {
        table = existing;
      } else {
        syntaxError(`key ${part} is already defined`);
      }
    }
    return table;
  };

  while (index < length) {
    consumeNewlines();
    skipSpaceAndComments();
    if (index >= length) break;
    if (peek() === "[") {
      current = ensurePath(parseSectionPath());
      continue;
    }
    const key = parseKey();
    skipSpaceAndComments();
    if (peek() !== "=") syntaxError(`expected = after key ${key}`);
    index += 1;
    const value = parseValue();
    if (key in current) syntaxError(`duplicate key ${key}`);
    current[key] = value;
    skipSpaceAndComments();
  }

  return root;
}
