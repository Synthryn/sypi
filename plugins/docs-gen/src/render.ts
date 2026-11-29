import type { Configuration } from "./config.ts";
import type { Sym } from "./scan.ts";

/** What a model or the heuristics say about one symbol; the style decides how it reads in the file. */
export interface Content {
  readonly summary: string;
  /** Description by parameter name. */
  readonly params: Readonly<Record<string, string>>;
  readonly returns: string;
}

const VERBS = new Set(
  (
    "add apply assert build calculate call check clear clone close collect compare compile compute " +
    "convert copy count create decode delete derive detect disable emit enable encode ensure escape " +
    "evaluate execute export extract fetch filter find format generate get handle import init insert " +
    "install join list load log make map match merge normalize open parse pick print process push " +
    "read register release remove render replace report reset resolve restore run save scan search " +
    "select send serialize set sort split start stop store strip subscribe test throw toggle track " +
    "transform trim update validate verify visit wait walk wrap write"
  ).split(" "),
);

/** The lower-case words of an identifier: `getUserByID`, `get_user_by_id` and `GetUserById` alike. */
export function words(name: string): string[] {
  return name
    .replace(/([a-z\d])([A-Z])/gu, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/gu, "$1 $2")
    .split(/[\s_\-.$]+/u)
    .filter((word) => word !== "")
    .map((word) => word.toLowerCase());
}

const capital = (text: string) => (text === "" ? text : text[0]?.toUpperCase() + text.slice(1));
const third = (verb: string) =>
  /(?:s|sh|ch|x|z)$/u.test(verb)
    ? `${verb}es`
    : /[^aeiou]y$/u.test(verb)
      ? `${verb.slice(0, -1)}ies`
      : `${verb}s`;

/** A first-draft summary from the name alone: a person or a model improves it before it is applied. */
export function summaryOf(sym: Sym): string {
  const [first = "", ...rest] = words(sym.name);
  const tail = rest.join(" ");
  if (sym.kind === "function" || sym.kind === "method") {
    if (first === "is" || first === "has" || first === "can" || first === "should")
      return `Whether it ${first} ${tail}`.trim() + ".";
    if (VERBS.has(first)) return `${capital(third(first))}${tail === "" ? "" : ` ${tail}`}.`;
    return `${capital([first, ...rest].join(" "))}.`;
  }
  const label = sym.kind === "const" || sym.kind === "var" ? "" : ` ${sym.kind}`;
  return `${capital([first, ...rest].join(" "))}${label}.`;
}

/** The drafted content of a symbol: what its name and signature support, nothing invented. */
export function draftContent(sym: Sym): Content {
  const params: Record<string, string> = {};
  for (const param of sym.params) params[param.name] = `The ${words(param.name).join(" ")}.`;
  const returns =
    sym.returns === null
      ? ""
      : /^(is|has|can|should)/u.test(sym.name)
        ? "Whether the condition holds."
        : "The result.";
  return { summary: summaryOf(sym), params, returns };
}

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/u).filter(Boolean)) {
    if (line !== "" && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line === "" ? word : `${line} ${word}`;
  }
  if (line !== "") lines.push(line);
  return lines.length === 0 ? [""] : lines;
}

const WIDTH = 80;
const sentence = (text: string) => {
  const trimmed = text.trim();
  return /[.!?:]$/u.test(trimmed) || trimmed === "" ? trimmed : `${trimmed}.`;
};

/** A comment whose lines each carry `prefix`, `sections` being already-wrapped blocks separated by a blank line. */
function prefixed(prefix: string, blocks: string[][]): string[] {
  const out: string[] = [];
  blocks.forEach((block, at) => {
    if (at > 0) out.push(prefix.trimEnd());
    for (const line of block) out.push(line === "" ? prefix.trimEnd() : `${prefix}${line}`);
  });
  return out;
}

function tsLines(sym: Sym, c: Content, jsdoc: boolean): string[] {
  const body: string[][] = [wrap(sentence(c.summary), WIDTH - 3 - sym.indent.length)];
  const tags: string[] = [];
  for (const p of sym.params) {
    const desc = c.params[p.name];
    if (desc === undefined) continue;
    const type = jsdoc ? ` {${p.type === "" ? "*" : p.type}}` : "";
    tags.push(`@param${type} ${p.name} ${jsdoc ? "" : "- "}${sentence(desc)}`);
  }
  if (sym.returns !== null && c.returns !== "") {
    const type = jsdoc && sym.returns !== "" ? ` {${sym.returns}}` : "";
    tags.push(`@returns${type} ${sentence(c.returns)}`);
  }
  if (tags.length === 0 && body[0]?.length === 1 && (body[0][0] as string).length < 72)
    return [`${sym.indent}/** ${body[0][0]} */`];
  if (tags.length > 0) body.push(tags);
  return [`${sym.indent}/**`, ...prefixed(`${sym.indent} * `, body), `${sym.indent} */`];
}

function pythonLines(sym: Sym, c: Content, numpy: boolean): string[] {
  const indent = sym.indent;
  const summary = wrap(sentence(c.summary), WIDTH - indent.length - 3);
  const params = sym.params.filter((p) => c.params[p.name] !== undefined);
  const hasReturns = sym.returns !== null && c.returns !== "";
  if (params.length === 0 && !hasReturns && summary.length === 1)
    return [`${indent}"""${summary[0]}"""`];
  const out = [`${indent}"""${summary[0]}`, ...summary.slice(1).map((l) => `${indent}${l}`)];
  if (params.length > 0) {
    out.push("", numpy ? `${indent}Parameters` : `${indent}Args:`);
    if (numpy) out.push(`${indent}----------`);
    for (const p of params) {
      const desc = sentence(c.params[p.name] as string);
      if (numpy)
        out.push(
          `${indent}${p.name}${p.type === "" ? "" : ` : ${p.type}`}`,
          `${indent}    ${desc}`,
        );
      else out.push(`${indent}    ${p.name}${p.type === "" ? "" : ` (${p.type})`}: ${desc}`);
    }
  }
  if (hasReturns) {
    const desc = sentence(c.returns);
    if (numpy)
      out.push(
        "",
        `${indent}Returns`,
        `${indent}-------`,
        `${indent}${sym.returns || "object"}`,
        `${indent}    ${desc}`,
      );
    else
      out.push(
        "",
        `${indent}Returns:`,
        `${indent}    ${sym.returns === "" ? "" : `${sym.returns}: `}${desc}`,
      );
  }
  out.push(`${indent}"""`);
  return out;
}

function goLines(sym: Sym, c: Content): string[] {
  const text = sentence(c.summary);
  const named = text.startsWith(sym.name)
    ? text
    : `${sym.name} ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
  return wrap(named, WIDTH - 3).map((line) => `// ${line}`);
}

function rustLines(sym: Sym, c: Content): string[] {
  const blocks: string[][] = [wrap(sentence(c.summary), WIDTH - 4 - sym.indent.length)];
  const params = sym.params.filter((p) => c.params[p.name] !== undefined);
  if (params.length > 0)
    blocks.push([
      "# Arguments",
      "",
      ...params.map((p) => `* \`${p.name}\` - ${sentence(c.params[p.name] as string)}`),
    ]);
  if (sym.returns !== null && c.returns !== "") blocks.push(["# Returns", "", sentence(c.returns)]);
  if (sym.returns?.startsWith("Result"))
    blocks.push(["# Errors", "", "Returns an error when the operation fails."]);
  return prefixed(`${sym.indent}/// `, blocks);
}

/** The comment lines (without line ends) that document `sym` in the language's configured style. */
export function renderDoc(sym: Sym, content: Content, config: Configuration): string[] {
  const style = config.styles[sym.language];
  switch (sym.language) {
    case "typescript":
    case "javascript":
      return tsLines(sym, content, style === "jsdoc");
    case "python":
      return pythonLines(sym, content, style === "numpy");
    case "go":
      return goLines(sym, content);
    case "rust":
      return rustLines(sym, content);
  }
}

/** `text` with a comment inserted for each symbol, bottom first so the lines above stay where they are. */
export function insertDocs(
  text: string,
  entries: readonly { sym: Sym; content: Content }[],
  config: Configuration,
): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split("\n");
  for (const { sym, content } of entries.toSorted((a, b) => b.sym.at - a.sym.at))
    lines.splice(
      sym.at - 1,
      0,
      ...renderDoc(sym, content, config).map((line) => line + (eol === "\r\n" ? "\r" : "")),
    );
  return lines.join("\n");
}
