import { inlineCatalog, type ToolEntry } from "./catalog.ts";

/** The rules of the language, short enough to sit in every request while the tool is selected. */
export const RULES = [
  "Code mode: the `codemode__run` tool takes one small JavaScript program that calls the tools below, so you can sequence, branch, loop and parallelize calls and return only what you need.",
  "- Call a tool as `await tools.name({...})`; the name and input are exactly as listed. Start independent calls together: `await Promise.all(items.map((x) => tools.name({...})))`.",
  "- A tool result is data you narrow before use (its shape is not declared). Filter, count and pick fields inside the program; `return` only the answer. Large intermediate results never need to reach you.",
  "- Every call is approved like a direct call: a denied or failed call throws a catchable error (`try { ... } catch (e) { e.message }`) and nothing ran.",
  "- Language: let/const, functions, arrows, async/await, if/for/while/switch, try/catch, destructuring, spread, template strings; Array, String, Object, Math, JSON, Number, Date, RegExp, Map, Set, Promise. No classes, imports, eval, timers, this, prototypes or globals; `console.log` lines come back as logs.",
  "- Failures come back as data in `diagnostics` (kind: parse, unsupported-syntax, unknown-tool, invalid-input, invalid-output, limit, execution-failure) with line and hint; fix the program and retry.",
].join("\n");

/** What the model reads each request: the rules and the token-budgeted catalog, with a pointer to search when it is partial. */
export function instructionText(entries: readonly ToolEntry[], budgetTokens: number): string {
  const { text, partial } = inlineCatalog(entries, budgetTokens);
  const search = partial
    ? '\nThe list is partial: `return $codemode.search("words or a tool name")` returns paths with full signatures (limit, offset to page).'
    : "";
  return `${RULES}\n\nTools callable from a program:\n${text || "(none)"}${search}`.slice(0, 8000);
}
