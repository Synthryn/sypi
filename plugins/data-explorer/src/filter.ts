import { comparable, isNull, Refusal, type Cell, type Kind } from "./infer.ts";

export interface Schema {
  readonly columns: readonly string[];
  readonly kinds: readonly Kind[];
  /** Whether an empty text is a null (CSV) or a value (JSON, SQLite). */
  readonly emptyIsNull: boolean;
}

export type Matcher = (row: readonly Cell[]) => boolean;

type Token = { kind: "word" | "text" | "op"; text: string };
const OPS = ["==", "!=", ">=", "<=", "!~", "^=", "$=", "=", ">", "<", "~"] as const;
type Op = (typeof OPS)[number];

const opAt = (text: string, at: number): Op | undefined =>
  OPS.find((op) => text.startsWith(op, at));

/** Words, quoted texts and operators; a word ends at a space, a quote or an operator. */
function tokens(source: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source.charAt(i);
    if (/\s/u.test(ch)) i++;
    else if (ch === '"' || ch === "'") {
      let j = i + 1;
      let text = "";
      while (j < source.length && source.charAt(j) !== ch) {
        if (source.charAt(j) === "\\" && j + 1 < source.length) j++;
        text += source.charAt(j++);
      }
      if (j >= source.length) throw new Refusal("The filter has an unclosed quote.");
      out.push({ kind: "text", text });
      i = j + 1;
    } else {
      const op = opAt(source, i);
      if (op) {
        out.push({ kind: "op", text: op });
        i += op.length;
        continue;
      }
      let j = i;
      while (j < source.length && !/[\s"']/u.test(source.charAt(j)) && !opAt(source, j)) j++;
      out.push({ kind: "word", text: source.slice(i, j) });
      i = j;
    }
  }
  return out;
}

const isWord = (token: Token | undefined, text: string) =>
  token?.kind === "word" && token.text.toLowerCase() === text;

/** Splits on the words `and` and `or`: an OR of ANDs of clauses. */
function groups(all: readonly Token[]): Token[][][] {
  const or: Token[][][] = [[[]]];
  for (const token of all) {
    const and = or.at(-1) as Token[][];
    if (isWord(token, "and")) and.push([]);
    else if (isWord(token, "or")) or.push([[]]);
    else (and.at(-1) as Token[]).push(token);
  }
  return or;
}

const columnIndex = (name: string, schema: Schema) => {
  const wanted = name.toLowerCase();
  const at = schema.columns.findIndex((column) => column.toLowerCase() === wanted);
  if (at < 0) {
    const names = schema.columns.slice(0, 12).join(", ");
    throw new Refusal(
      `No column "${name}". Columns: ${names}${schema.columns.length > 12 ? ", …" : ""}.`,
    );
  }
  return at;
};

function comparison(
  column: number,
  op: Op,
  raw: string,
  schema: Schema,
  sensitive: boolean,
): Matcher {
  const kind = schema.kinds[column] as Kind;
  const fold = (text: string) => (sensitive ? text : text.toLowerCase());
  const numeric = kind === "integer" || kind === "number";
  const want = comparable(raw, kind);
  // A literal that is not of the column's kind (a word against numbers) can only be unequal.
  const comparableLiteral =
    kind === "boolean"
      ? /^(?:true|false)$/iu.test(raw)
      : typeof want === "string"
        ? kind === "string"
        : raw.trim() !== "" && !Number.isNaN(want);
  const text = fold(raw);
  return (row) => {
    const cell = row[column] ?? null;
    if (isNull(cell, schema.emptyIsNull)) return false;
    const shown = fold(String(cell));
    if (op === "~") return shown.includes(text);
    if (op === "!~") return !shown.includes(text);
    if (op === "^=") return shown.startsWith(text);
    if (op === "$=") return shown.endsWith(text);
    if (!comparableLiteral) return op === "!=";
    const have = comparable(cell, kind);
    if (typeof have === "string" || typeof want === "string") {
      const a = typeof have === "string" ? fold(have) : have;
      const b = typeof want === "string" ? fold(want) : want;
      if (op === "=" || op === "==") return a === b;
      if (op === "!=") return a !== b;
      if (op === ">") return a > b;
      if (op === ">=") return a >= b;
      return op === "<" ? a < b : a <= b;
    }
    if (numeric && Number.isNaN(have)) return op === "!=";
    if (op === "=" || op === "==") return have === want;
    if (op === "!=") return have !== want;
    if (op === ">") return have > want;
    if (op === ">=") return have >= want;
    return op === "<" ? have < want : have <= want;
  };
}

function clause(parts: readonly Token[], schema: Schema, sensitive: boolean): Matcher {
  if (parts.length === 0) throw new Refusal("The filter has an empty condition next to and/or.");
  const nullTest = parts.length >= 3 && isWord(parts[1], "is") && parts[0]?.kind !== "op";
  if (nullTest) {
    const negated = isWord(parts[2], "not");
    if (!isWord(parts[negated ? 3 : 2], "null") || parts.length !== (negated ? 4 : 3))
      throw new Refusal('Use "column is null" or "column is not null".');
    const at = columnIndex((parts[0] as Token).text, schema);
    return (row) => isNull(row[at], schema.emptyIsNull) !== negated;
  }
  const opAtIndex = parts.findIndex((token) => token.kind === "op");
  if (opAtIndex >= 0) {
    const [name, op, value] = [parts[opAtIndex - 1], parts[opAtIndex], parts[opAtIndex + 1]];
    if (opAtIndex !== 1 || parts.length !== 3 || !name || !value || value.kind === "op")
      throw new Refusal("Write conditions as: column operator value (age > 30, name ~ ann).");
    return comparison(
      columnIndex(name.text, schema),
      op?.text as Op,
      value.text,
      schema,
      sensitive,
    );
  }
  const needle = parts.map((token) => token.text).join(" ");
  const folded = sensitive ? needle : needle.toLowerCase();
  return (row) =>
    row.some((cell) => {
      if (isNull(cell, schema.emptyIsNull)) return false;
      const text = String(cell);
      return (sensitive ? text : text.toLowerCase()).includes(folded);
    });
}

/**
 * Compiles `column operator value` conditions (`= != > >= < <= ~ !~ ^= $=`, `is null`,
 * `is not null`), bare text that matches any cell, joined by `and` / `or` (and binds tighter). An
 * empty filter matches every row. A null cell matches `is null` and no other condition.
 */
export function compileFilter(source: string, schema: Schema, sensitive: boolean): Matcher {
  if (source.trim() === "") return () => true;
  const any = groups(tokens(source)).map((and) =>
    and.map((parts) => clause(parts, schema, sensitive)),
  );
  return (row) => any.some((and) => and.every((matches) => matches(row)));
}
