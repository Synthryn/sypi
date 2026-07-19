/**
 * jardopi-jsonheal — pure, dependency-free repair of malformed tool-argument JSON.
 *
 * Pi already repairs the *top-level* tool-call JSON at the streaming layer
 * (`parseStreamingJson` in pi-ai), so by the time the `tool_call` hook fires
 * `event.input` is always a parsed object. The residual failure weak fallback
 * providers still produce is a *double-encoded* argument: a property the tool's
 * schema types as an object/array arrives as a JSON *string* — often truncated
 * or otherwise malformed — e.g. `{ edits: "[{\"oldText\":\"a\"" }`. Pi's parse
 * of the outer object succeeds (the string is valid JSON), so nothing unwraps
 * it; the tool's own schema validation then fails and the whole turn is wasted.
 *
 * `parseLenient` is a small tolerant recursive-descent JSON reader that closes
 * truncated structures, tolerates trailing commas, single quotes, unquoted keys
 * and the Python literals weak models emit (None/True/False). It never invents
 * data — on truncation it returns the best-effort prefix and stops.
 */

/** The structural JSON type a schema property expects, when it is one. */
export type StructuredType = "array" | "object";

interface Cursor {
  readonly s: string;
  i: number;
}

/**
 * Parse a possibly-malformed JSON string with best-effort tolerance. Returns the
 * parsed value on success, or `{ ok: false }` when nothing parseable is present.
 * Standard well-formed JSON parses exactly as `JSON.parse` would.
 */
export function parseLenient(src: string): { ok: true; value: unknown } | { ok: false } {
  const c: Cursor = { s: src, i: 0 };
  skipWs(c);
  if (c.i >= c.s.length) return { ok: false };
  try {
    const value = parseValue(c);
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}

function skipWs(c: Cursor): void {
  while (c.i < c.s.length) {
    const ch = c.s[c.i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") c.i++;
    else break;
  }
}

/** Parse a value; throws only when the char at the cursor cannot begin one. */
function parseValue(c: Cursor): unknown {
  skipWs(c);
  const ch = c.s[c.i];
  if (ch === undefined) throw new Error("jsonheal: unexpected end of input");
  if (ch === "{") return parseObject(c);
  if (ch === "[") return parseArray(c);
  if (ch === '"' || ch === "'") return parseString(c, ch);
  if (ch === "-" || (ch >= "0" && ch <= "9")) return parseNumber(c);
  return parseKeyword(c);
}

function parseArray(c: Cursor): unknown[] {
  c.i++; // consume "["
  const arr: unknown[] = [];
  for (;;) {
    skipWs(c);
    const ch = c.s[c.i];
    if (ch === undefined) return arr; // truncated — best-effort
    if (ch === "]") {
      c.i++;
      return arr;
    }
    if (ch === ",") {
      c.i++; // tolerate leading / trailing / doubled commas
      continue;
    }
    let value: unknown;
    try {
      value = parseValue(c);
    } catch {
      return arr; // truncated mid-element
    }
    skipWs(c);
    const sep = c.s[c.i];
    if (sep === undefined) {
      // Container never closed — truncated. Keep a self-complete last value, but
      // drop an empty `{}`/`[]` fragment left by a bare truncated key/element.
      if (!isEmptyFragment(value)) arr.push(value);
      return arr;
    }
    arr.push(value);
    if (sep === ",") {
      c.i++;
      continue;
    }
    if (sep === "]") {
      c.i++;
      return arr;
    }
    return arr; // unexpected — stop cleanly
  }
}

function parseObject(c: Cursor): Record<string, unknown> {
  c.i++; // consume "{"
  const obj: Record<string, unknown> = {};
  for (;;) {
    skipWs(c);
    const ch = c.s[c.i];
    if (ch === undefined) return obj; // truncated
    if (ch === "}") {
      c.i++;
      return obj;
    }
    if (ch === ",") {
      c.i++;
      continue;
    }
    let key: string;
    try {
      key = ch === '"' || ch === "'" ? parseString(c, ch) : parseUnquotedKey(c);
    } catch {
      return obj;
    }
    skipWs(c);
    if (c.s[c.i] !== ":") return obj; // dangling key (truncated before ":") — drop it
    c.i++; // consume ":"
    skipWs(c);
    if (c.i >= c.s.length) return obj; // dangling key with ":" but no value — drop it
    let value: unknown;
    try {
      value = parseValue(c);
    } catch {
      return obj; // truncated mid-value — drop the dangling key
    }
    skipWs(c);
    const sep = c.s[c.i];
    if (sep === undefined) {
      if (!isEmptyFragment(value)) obj[key] = value; // drop an empty truncated fragment
      return obj;
    }
    obj[key] = value;
    if (sep === ",") {
      c.i++;
      continue;
    }
    if (sep === "}") {
      c.i++;
      return obj;
    }
    return obj;
  }
}

/** An empty object/array — the residue of a bare truncated key or element. */
function isEmptyFragment(value: unknown): boolean {
  if (Array.isArray(value)) return value.length === 0;
  return typeof value === "object" && value !== null && Object.keys(value).length === 0;
}

const HEX = /^[0-9a-fA-F]{4}$/;

function parseString(c: Cursor, quote: string): string {
  c.i++; // consume opening quote
  let out = "";
  for (;;) {
    const ch = c.s[c.i];
    if (ch === undefined) return out; // unterminated — return the partial content
    if (ch === "\\") {
      const next = c.s[c.i + 1];
      if (next === undefined) return out; // trailing backslash at truncation
      if (next === "u") {
        const hex = c.s.slice(c.i + 2, c.i + 6);
        if (HEX.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16));
          c.i += 6;
          continue;
        }
        out += "u";
        c.i += 2;
        continue;
      }
      out += unescape(next);
      c.i += 2;
      continue;
    }
    if (ch === quote) {
      c.i++;
      return out;
    }
    out += ch;
    c.i++;
  }
}

function unescape(ch: string): string {
  switch (ch) {
    case "n":
      return "\n";
    case "t":
      return "\t";
    case "r":
      return "\r";
    case "b":
      return "\b";
    case "f":
      return "\f";
    case "/":
      return "/";
    case '"':
      return '"';
    case "'":
      return "'";
    case "\\":
      return "\\";
    default:
      return ch; // pass unknown escapes through as the literal char
  }
}

const NUMBER_CHARS = /[-+0-9.eE]/;

function parseNumber(c: Cursor): number {
  const start = c.i;
  while (c.i < c.s.length) {
    const ch = c.s[c.i];
    if (ch !== undefined && NUMBER_CHARS.test(ch)) c.i++;
    else break;
  }
  const text = c.s.slice(start, c.i);
  const value = Number(text);
  if (text === "" || Number.isNaN(value)) throw new Error(`jsonheal: bad number "${text}"`);
  return value;
}

const KEYWORDS = new Map<string, unknown>([
  ["true", true],
  ["false", false],
  ["null", null],
  // Python-flavored literals weak models frequently emit.
  ["True", true],
  ["False", false],
  ["None", null],
]);

function parseKeyword(c: Cursor): unknown {
  const word = readIdentifier(c);
  if (KEYWORDS.has(word)) return KEYWORDS.get(word);
  throw new Error(`jsonheal: unknown token "${word}"`);
}

const IDENT_CHAR = /[A-Za-z0-9_$]/;

function readIdentifier(c: Cursor): string {
  const start = c.i;
  while (c.i < c.s.length) {
    const ch = c.s[c.i];
    if (ch !== undefined && IDENT_CHAR.test(ch)) c.i++;
    else break;
  }
  return c.s.slice(start, c.i);
}

function parseUnquotedKey(c: Cursor): string {
  const key = readIdentifier(c);
  if (key === "") throw new Error("jsonheal: empty object key");
  return key;
}

/** True when `value` matches the structural type a schema property expects. */
export function typeMatches(value: unknown, expected: StructuredType): boolean {
  if (expected === "array") return Array.isArray(value);
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read the structural JSON type a schema property expects, or `undefined` when it
 * is a string/primitive/unknown (in which case the value must be left untouched).
 * Handles the direct `type` keyword plus the TypeBox `Array`/`Object` shapes and
 * `anyOf`/`oneOf` unions that include a structural member.
 */
/**
 * Does this schema member permit a string value? If so, a raw string arg is
 * already valid and must not be healed. `null`/`number`/`boolean`/`integer`/
 * structural members do NOT permit a string; an open (typeless, hint-less)
 * member could match anything, so treat it as permitting a string (conservative).
 */
function permitsString(member: unknown): boolean {
  if (typeof member !== "object" || member === null) return true;
  const m = member as Record<string, unknown>;
  const t = m["type"];
  if (t === "string") return true;
  if (typeof t === "string") return false; // a concrete non-string type
  if ("items" in m || "properties" in m || "anyOf" in m || "oneOf" in m) return false;
  return true; // open schema — could match a string
}

export function expectedStructuredType(propSchema: unknown): StructuredType | undefined {
  if (typeof propSchema !== "object" || propSchema === null) return undefined;
  const schema = propSchema as Record<string, unknown>;
  const type = schema["type"];
  if (type === "array") return "array";
  if (type === "object") return "object";
  if (type === undefined) {
    if ("items" in schema) return "array";
    if ("properties" in schema) return "object";
    for (const key of ["anyOf", "oneOf"] as const) {
      const members = schema[key];
      if (Array.isArray(members) && members.length > 0) {
        // If any member permits a STRING, a raw string value is already
        // schema-valid, so rewriting it would corrupt a legitimate value — never
        // heal (the never-corrupt-a-string rule). A `null | array` union is safe:
        // null doesn't permit a string, so a `[`-leading string is a real array.
        if (members.some(permitsString)) return undefined;
        return members.map((m) => expectedStructuredType(m)).find((t) => t !== undefined);
      }
    }
  }
  return undefined;
}

/**
 * Heal one string argument whose schema expects a structural value. Returns the
 * parsed object/array on success, or `undefined` to leave the value untouched
 * (not JSON-shaped, unrepairable, or the parse produced the wrong structure).
 */
export function healArgValue(value: string, expected: StructuredType): unknown {
  const trimmed = value.trim();
  const [open, close] = expected === "array" ? (["[", "]"] as const) : (["{", "}"] as const);
  if (!trimmed.startsWith(open)) return undefined; // not an embedded JSON literal
  // Refuse a truncated structural arg: if it doesn't end with its closing
  // bracket it was cut off, and healing it would silently apply a PARTIAL
  // operation (dropped tail edits) for a mutating tool — worse than the failed
  // call it replaces. Complete-but-malformed (trailing commas, quotes) still heals.
  if (!trimmed.endsWith(close)) return undefined;
  let parsed: unknown;
  let ok = false;
  try {
    parsed = JSON.parse(value); // clean double-encoding — exact unwrap
    ok = true;
  } catch {
    const lenient = parseLenient(value); // malformed / truncated — best-effort repair
    if (lenient.ok) {
      parsed = lenient.value;
      ok = true;
    }
  }
  if (!ok) return undefined;
  return typeMatches(parsed, expected) ? parsed : undefined;
}
