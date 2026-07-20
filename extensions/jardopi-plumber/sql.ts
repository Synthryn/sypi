/**
 * jardopi-plumber/sql — a tiny, strict SQL-SELECT parser (no dependency, L7).
 *
 * The model already speaks SQL, so the query surface is real SQL text — but a
 * deliberately small, single-table subset that a hand-rolled recursive-descent
 * parser covers completely and deterministically. Anything outside the grammar
 * (JOIN, subquery, HAVING, `;` chains, write statements) is a clean parse error,
 * never a silent misparse. Grammar:
 *
 *   SELECT ( "*" | item ("," item)* )
 *   [ FROM ident ]                       -- accepted, ignored (single table)
 *   [ WHERE expr ]
 *   [ GROUP BY col ("," col)* ]
 *   [ ORDER BY col [ASC|DESC] ("," ...)* ]
 *   [ LIMIT int [OFFSET int] ]
 *
 *   item   := col [AS alias] | fn "(" ("*"|col) ")" [AS alias]
 *   expr   := or ; or := and (OR and)* ; and := not (AND not)*
 *   not    := [NOT] primary
 *   primary:= "(" expr ")" | col op value | col [NOT] LIKE str
 *           | col [NOT] IN "(" value ("," value)* ")" | col IS [NOT] NULL
 *   op     := = | != | <> | < | <= | > | >=
 *   value  := number | string | TRUE | FALSE | NULL
 */
import type { Cell } from "./types.ts";
import { PlumberError } from "./types.ts";

export type AggFn = "count" | "sum" | "avg" | "min" | "max";
export type CmpOp = "=" | "!=" | "<" | "<=" | ">" | ">=";

export type SelectItem =
  | { kind: "column"; name: string; alias: string | undefined }
  | { kind: "agg"; fn: AggFn; arg: string | "*"; alias: string | undefined };

export interface OrderKey {
  column: string;
  dir: "asc" | "desc";
}

export type Expr =
  | { kind: "and"; left: Expr; right: Expr }
  | { kind: "or"; left: Expr; right: Expr }
  | { kind: "not"; expr: Expr }
  | { kind: "cmp"; column: string; op: CmpOp; value: Cell }
  | { kind: "like"; column: string; pattern: string; negate: boolean }
  | { kind: "in"; column: string; values: Cell[]; negate: boolean }
  | { kind: "null"; column: string; negate: boolean };

export interface SelectQuery {
  star: boolean;
  items: SelectItem[];
  where: Expr | undefined;
  groupBy: string[];
  orderBy: OrderKey[];
  limit: number | undefined;
  offset: number | undefined;
}

// ── tokenizer ─────────────────────────────────────────────────────────────

type TokenType = "ident" | "number" | "string" | "op" | "punct" | "keyword" | "eof";

interface Token {
  type: TokenType;
  value: string;
  /** For number/string tokens, the parsed literal. */
  literal?: Cell;
  pos: number;
}

const KEYWORDS = new Set([
  "select",
  "from",
  "where",
  "group",
  "by",
  "order",
  "limit",
  "offset",
  "and",
  "or",
  "not",
  "like",
  "in",
  "is",
  "null",
  "asc",
  "desc",
  "true",
  "false",
  "count",
  "sum",
  "avg",
  "min",
  "max",
  "as",
]);

const AGG_FNS = new Set<string>(["count", "sum", "avg", "min", "max"]);

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === undefined) break;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    // String literal: single-quoted, '' escapes an embedded quote.
    if (ch === "'") {
      let value = "";
      let j = i + 1;
      for (;;) {
        if (j >= input.length) throw new PlumberError("unterminated string literal");
        const c = input[j];
        if (c === "'") {
          if (input[j + 1] === "'") {
            value += "'";
            j += 2;
            continue;
          }
          j += 1;
          break;
        }
        value += c;
        j += 1;
      }
      tokens.push({ type: "string", value, literal: value, pos: i });
      i = j;
      continue;
    }
    // Quoted identifier: double-quote or backtick, for names with dots/spaces.
    if (ch === '"' || ch === "`") {
      const close = ch;
      let value = "";
      let j = i + 1;
      for (;;) {
        if (j >= input.length) throw new PlumberError("unterminated quoted identifier");
        const c = input[j];
        if (c === close) {
          j += 1;
          break;
        }
        value += c;
        j += 1;
      }
      tokens.push({ type: "ident", value, pos: i });
      i = j;
      continue;
    }
    // Number: optional sign, digits, fraction, exponent.
    if (/[0-9]/.test(ch) || (ch === "-" && /[0-9]/.test(input[i + 1] ?? ""))) {
      const match = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(input.slice(i));
      if (match === null) throw new PlumberError(`bad number at position ${i}`);
      const text = match[0];
      tokens.push({ type: "number", value: text, literal: Number(text), pos: i });
      i += text.length;
      continue;
    }
    // Multi/single-char operators.
    const two = input.slice(i, i + 2);
    if (two === "!=" || two === "<>" || two === "<=" || two === ">=") {
      tokens.push({ type: "op", value: two === "<>" ? "!=" : two, pos: i });
      i += 2;
      continue;
    }
    if (ch === "=" || ch === "<" || ch === ">") {
      tokens.push({ type: "op", value: ch, pos: i });
      i += 1;
      continue;
    }
    if (ch === "(" || ch === ")" || ch === "," || ch === "*") {
      tokens.push({ type: "punct", value: ch, pos: i });
      i += 1;
      continue;
    }
    // Bare identifier / keyword, dotted names allowed (user.addr.city).
    if (/[A-Za-z_]/.test(ch)) {
      const match = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*/.exec(input.slice(i));
      if (match === null) throw new PlumberError(`bad identifier at position ${i}`);
      const text = match[0];
      const lower = text.toLowerCase();
      tokens.push({ type: KEYWORDS.has(lower) ? "keyword" : "ident", value: text, pos: i });
      i += text.length;
      continue;
    }
    throw new PlumberError(`unexpected character "${ch}" at position ${i}`);
  }
  tokens.push({ type: "eof", value: "", pos: input.length });
  return tokens;
}

// ── parser ────────────────────────────────────────────────────────────────

class Parser {
  private pos = 0;
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    const token = this.tokens[this.pos];
    if (token === undefined) throw new PlumberError("unexpected end of query");
    return token;
  }

  private next(): Token {
    const token = this.peek();
    this.pos += 1;
    return token;
  }

  private isKeyword(word: string): boolean {
    const token = this.peek();
    return token.type === "keyword" && token.value.toLowerCase() === word;
  }

  private eatKeyword(word: string): boolean {
    if (this.isKeyword(word)) {
      this.pos += 1;
      return true;
    }
    return false;
  }

  private expectKeyword(word: string): void {
    if (!this.eatKeyword(word)) {
      throw new PlumberError(`expected "${word.toUpperCase()}" but found "${this.describe()}"`);
    }
  }

  private expectPunct(char: string): void {
    const token = this.peek();
    if (token.type !== "punct" || token.value !== char) {
      throw new PlumberError(`expected "${char}" but found "${this.describe()}"`);
    }
    this.pos += 1;
  }

  private describe(): string {
    const token = this.peek();
    return token.type === "eof" ? "end of query" : token.value;
  }

  parse(): SelectQuery {
    this.expectKeyword("select");
    const { star, items } = this.parseSelectList();
    if (this.isKeyword("from")) {
      this.next();
      // FROM is accepted for familiarity but ignored: one table per load.
      this.expectIdent();
    }
    const where = this.eatKeyword("where") ? this.parseExpr() : undefined;
    const groupBy = this.eatKeyword("group")
      ? (this.expectKeyword("by"), this.parseColumnList())
      : [];
    const orderBy = this.parseOrderBy();
    const { limit, offset } = this.parseLimit();
    if (this.peek().type !== "eof") {
      throw new PlumberError(`unexpected "${this.describe()}" after the query`);
    }
    return { star, items, where, groupBy, orderBy, limit, offset };
  }

  private parseSelectList(): { star: boolean; items: SelectItem[] } {
    const first = this.peek();
    if (first.type === "punct" && first.value === "*") {
      this.next();
      return { star: true, items: [] };
    }
    const items: SelectItem[] = [this.parseSelectItem()];
    while (this.isPunct(",")) {
      this.next();
      items.push(this.parseSelectItem());
    }
    return { star: false, items };
  }

  private parseSelectItem(): SelectItem {
    const token = this.peek();
    if (token.type === "keyword" && AGG_FNS.has(token.value.toLowerCase())) {
      const fn = token.value.toLowerCase() as AggFn;
      this.next();
      this.expectPunct("(");
      let arg: string | "*";
      if (this.isPunct("*")) {
        this.next();
        arg = "*";
      } else {
        arg = this.expectIdent();
      }
      this.expectPunct(")");
      return { kind: "agg", fn, arg, alias: this.parseAlias() };
    }
    const name = this.expectIdent();
    return { kind: "column", name, alias: this.parseAlias() };
  }

  private parseAlias(): string | undefined {
    if (this.eatKeyword("as")) return this.expectIdent();
    // A bare identifier right after a select item is also an alias.
    if (this.peek().type === "ident") return this.next().value;
    return undefined;
  }

  private parseColumnList(): string[] {
    const columns: string[] = [this.expectIdent()];
    while (this.isPunct(",")) {
      this.next();
      columns.push(this.expectIdent());
    }
    return columns;
  }

  private parseOrderBy(): OrderKey[] {
    if (!this.eatKeyword("order")) return [];
    this.expectKeyword("by");
    const keys: OrderKey[] = [this.parseOrderKey()];
    while (this.isPunct(",")) {
      this.next();
      keys.push(this.parseOrderKey());
    }
    return keys;
  }

  private parseOrderKey(): OrderKey {
    const column = this.expectIdent();
    let dir: "asc" | "desc" = "asc";
    if (this.eatKeyword("asc")) dir = "asc";
    else if (this.eatKeyword("desc")) dir = "desc";
    return { column, dir };
  }

  private parseLimit(): { limit: number | undefined; offset: number | undefined } {
    if (!this.eatKeyword("limit")) return { limit: undefined, offset: undefined };
    const limit = this.expectInteger("LIMIT");
    const offset = this.eatKeyword("offset") ? this.expectInteger("OFFSET") : undefined;
    return { limit, offset };
  }

  // expr := or
  private parseExpr(): Expr {
    return this.parseOr();
  }

  private parseOr(): Expr {
    let left = this.parseAnd();
    while (this.eatKeyword("or")) {
      left = { kind: "or", left, right: this.parseAnd() };
    }
    return left;
  }

  private parseAnd(): Expr {
    let left = this.parseNot();
    while (this.eatKeyword("and")) {
      left = { kind: "and", left, right: this.parseNot() };
    }
    return left;
  }

  private parseNot(): Expr {
    if (this.eatKeyword("not")) return { kind: "not", expr: this.parseNot() };
    return this.parsePrimary();
  }

  private parsePrimary(): Expr {
    if (this.isPunct("(")) {
      this.next();
      const expr = this.parseExpr();
      this.expectPunct(")");
      return expr;
    }
    const column = this.expectIdent();
    // IS [NOT] NULL
    if (this.eatKeyword("is")) {
      const negate = this.eatKeyword("not");
      this.expectKeyword("null");
      return { kind: "null", column, negate };
    }
    // [NOT] LIKE / [NOT] IN
    const negate = this.eatKeyword("not");
    if (this.eatKeyword("like")) {
      const token = this.next();
      if (token.type !== "string") throw new PlumberError("LIKE needs a string pattern");
      return { kind: "like", column, pattern: token.value, negate };
    }
    if (this.eatKeyword("in")) {
      this.expectPunct("(");
      const values: Cell[] = [this.parseValue()];
      while (this.isPunct(",")) {
        this.next();
        values.push(this.parseValue());
      }
      this.expectPunct(")");
      return { kind: "in", column, values, negate };
    }
    if (negate) {
      throw new PlumberError("NOT here must be followed by LIKE or IN");
    }
    // column op value
    const op = this.peek();
    if (op.type !== "op") {
      throw new PlumberError(`expected a comparison operator but found "${this.describe()}"`);
    }
    this.next();
    return { kind: "cmp", column, op: op.value as CmpOp, value: this.parseValue() };
  }

  private parseValue(): Cell {
    const token = this.peek();
    if (token.type === "number" || token.type === "string") {
      this.next();
      return token.literal ?? null;
    }
    if (this.eatKeyword("true")) return true;
    if (this.eatKeyword("false")) return false;
    if (this.eatKeyword("null")) return null;
    throw new PlumberError(`expected a value but found "${this.describe()}"`);
  }

  private expectIdent(): string {
    const token = this.peek();
    if (token.type !== "ident") {
      throw new PlumberError(`expected a column name but found "${this.describe()}"`);
    }
    this.next();
    return token.value;
  }

  private expectInteger(clause: string): number {
    const token = this.peek();
    if (token.type !== "number" || !Number.isInteger(token.literal)) {
      throw new PlumberError(`${clause} needs an integer`);
    }
    this.next();
    return token.literal as number;
  }

  private isPunct(char: string): boolean {
    const token = this.peek();
    return token.type === "punct" && token.value === char;
  }
}

/** Parse a query string into a validated `SelectQuery`, or throw `PlumberError`. */
export function parseQuery(sql: string): SelectQuery {
  const trimmed = sql.trim();
  if (trimmed === "") throw new PlumberError("empty query");
  return new Parser(tokenize(trimmed)).parse();
}
