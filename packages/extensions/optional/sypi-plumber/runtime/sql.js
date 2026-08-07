/**
 * sypi-plumber/sql — a tiny, strict SQL-SELECT parser (no dependency).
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
import { PlumberError } from "./types.js";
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
const AGG_FNS = new Set(["count", "sum", "avg", "min", "max"]);
function tokenize(input) {
  const tokens = [];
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
    if (/[0-9]/.test(ch) || (ch === "-" && /[0-9]/.test(input[i + 1] ?? ""))) {
      const match = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(input.slice(i));
      if (match === null) throw new PlumberError(`bad number at position ${i}`);
      const text = match[0];
      tokens.push({ type: "number", value: text, literal: Number(text), pos: i });
      i += text.length;
      continue;
    }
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
  pos = 0;
  tokens;
  constructor(tokens) {
    this.tokens = tokens;
  }
  peek() {
    const token = this.tokens[this.pos];
    if (token === undefined) throw new PlumberError("unexpected end of query");
    return token;
  }
  next() {
    const token = this.peek();
    this.pos += 1;
    return token;
  }
  isKeyword(word) {
    const token = this.peek();
    return token.type === "keyword" && token.value.toLowerCase() === word;
  }
  eatKeyword(word) {
    if (this.isKeyword(word)) {
      this.pos += 1;
      return true;
    }
    return false;
  }
  expectKeyword(word) {
    if (!this.eatKeyword(word)) {
      throw new PlumberError(`expected "${word.toUpperCase()}" but found "${this.describe()}"`);
    }
  }
  expectPunct(char) {
    const token = this.peek();
    if (token.type !== "punct" || token.value !== char) {
      throw new PlumberError(`expected "${char}" but found "${this.describe()}"`);
    }
    this.pos += 1;
  }
  describe() {
    const token = this.peek();
    return token.type === "eof" ? "end of query" : token.value;
  }
  parse() {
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
  parseSelectList() {
    const first = this.peek();
    if (first.type === "punct" && first.value === "*") {
      this.next();
      return { star: true, items: [] };
    }
    const items = [this.parseSelectItem()];
    while (this.isPunct(",")) {
      this.next();
      items.push(this.parseSelectItem());
    }
    return { star: false, items };
  }
  parseSelectItem() {
    const token = this.peek();
    if (token.type === "keyword" && AGG_FNS.has(token.value.toLowerCase())) {
      const fn = token.value.toLowerCase();
      this.next();
      this.expectPunct("(");
      let arg;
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
  parseAlias() {
    if (this.eatKeyword("as")) return this.expectIdent();
    // A bare identifier right after a select item is also an alias.
    if (this.peek().type === "ident") return this.next().value;
    return undefined;
  }
  parseColumnList() {
    const columns = [this.expectIdent()];
    while (this.isPunct(",")) {
      this.next();
      columns.push(this.expectIdent());
    }
    return columns;
  }
  parseOrderBy() {
    if (!this.eatKeyword("order")) return [];
    this.expectKeyword("by");
    const keys = [this.parseOrderKey()];
    while (this.isPunct(",")) {
      this.next();
      keys.push(this.parseOrderKey());
    }
    return keys;
  }
  parseOrderKey() {
    const column = this.expectIdent();
    let dir = "asc";
    if (this.eatKeyword("asc")) dir = "asc";
    else if (this.eatKeyword("desc")) dir = "desc";
    return { column, dir };
  }
  parseLimit() {
    if (!this.eatKeyword("limit")) return { limit: undefined, offset: undefined };
    const limit = this.expectInteger("LIMIT");
    const offset = this.eatKeyword("offset") ? this.expectInteger("OFFSET") : undefined;
    return { limit, offset };
  }
  parseExpr() {
    return this.parseOr();
  }
  parseOr() {
    let left = this.parseAnd();
    while (this.eatKeyword("or")) {
      left = { kind: "or", left, right: this.parseAnd() };
    }
    return left;
  }
  parseAnd() {
    let left = this.parseNot();
    while (this.eatKeyword("and")) {
      left = { kind: "and", left, right: this.parseNot() };
    }
    return left;
  }
  parseNot() {
    if (this.eatKeyword("not")) return { kind: "not", expr: this.parseNot() };
    return this.parsePrimary();
  }
  parsePrimary() {
    if (this.isPunct("(")) {
      this.next();
      const expr = this.parseExpr();
      this.expectPunct(")");
      return expr;
    }
    const column = this.expectIdent();
    if (this.eatKeyword("is")) {
      const negate = this.eatKeyword("not");
      this.expectKeyword("null");
      return { kind: "null", column, negate };
    }
    const negate = this.eatKeyword("not");
    if (this.eatKeyword("like")) {
      const token = this.next();
      if (token.type !== "string") throw new PlumberError("LIKE needs a string pattern");
      return { kind: "like", column, pattern: token.value, negate };
    }
    if (this.eatKeyword("in")) {
      this.expectPunct("(");
      const values = [this.parseValue()];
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
    const op = this.peek();
    if (op.type !== "op") {
      throw new PlumberError(`expected a comparison operator but found "${this.describe()}"`);
    }
    this.next();
    return { kind: "cmp", column, op: op.value, value: this.parseValue() };
  }
  parseValue() {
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
  expectIdent() {
    const token = this.peek();
    if (token.type !== "ident") {
      throw new PlumberError(`expected a column name but found "${this.describe()}"`);
    }
    this.next();
    return token.value;
  }
  expectInteger(clause) {
    const token = this.peek();
    if (token.type !== "number" || !Number.isInteger(token.literal)) {
      throw new PlumberError(`${clause} needs an integer`);
    }
    this.next();
    return token.literal;
  }
  isPunct(char) {
    const token = this.peek();
    return token.type === "punct" && token.value === char;
  }
}
export function parseQuery(sql) {
  const trimmed = sql.trim();
  if (trimmed === "") throw new PlumberError("empty query");
  return new Parser(tokenize(trimmed)).parse();
}
