import { outline, PRINTERS, type OutlineLevel } from "./outline.ts";
import { parseCommand } from "./command.ts";
import { shapeOf } from "./shapes.ts";
import type { ResultProjectionInput, ResultProjectionOutput } from "@synthryn/sypi/sdk/hooks";

/** Tells the model the view is partial and where the whole text lives. */
const NOTICE =
  "[reduced; full output: page @out/<this call's id> with :N-M, or the original-read tool]";
function prefix(text: string, max: number): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= max) return text;
  let end = max;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8");
}
/** Stable source line numbers; diagnostics precede ordinary excerpts from either stream. */
function lines(text: string): { diagnostics: string[]; ordinary: string[] } {
  const rows = text.split("\n");
  const diagnostics: string[] = [];
  const ordinary: string[] = [];
  for (const [index, row] of rows.entries()) {
    const rendered = `${index + 1}: ${row}`;
    if (/^\s*(?:error|fail|fatal|warn|warning)\b|:\s*(?:fatal\s+)?(?:error|warning)\b/iu.test(row))
      diagnostics.push(rendered);
    else if (index < 8 || index >= rows.length - 8) ordinary.push(rendered);
  }
  return { diagnostics, ordinary };
}
export function reduce(
  input: ResultProjectionInput,
  options: {
    readonly shapes?: boolean;
    /** Programs never reduced; wins over `only`. */
    readonly except?: readonly string[];
    /** When not empty, only these programs are reduced. */
    readonly only?: readonly string[];
    /** How far a printed source file is outlined; defaults to `default`. */
    readonly sourceOutlineLevel?: OutlineLevel;
  } = {},
): ResultProjectionOutput {
  if (
    input.phase !== "tool.after_result" ||
    !Number.isSafeInteger(input.maxBytes) ||
    input.maxBytes < 1 ||
    input.maxBytes > 4096
  )
    throw new TypeError("invalid projection budget");
  // A command line that cannot be read, or that mixes programs, is left to the host's own view.
  const parsed = input.commandLine === undefined ? undefined : parseCommand(input.commandLine);
  const program = parsed?.program;
  if (input.producer === "command") {
    const { except = [], only = [] } = options;
    if (
      (input.commandLine !== undefined && !parsed) ||
      (program !== undefined && except.includes(program)) ||
      (only.length > 0 && (program === undefined || !only.includes(program)))
    )
      return { supported: false, text: "", transform: "selectors-v2" };
  }
  const raw: unknown = JSON.parse(input.result.join(""));
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { supported: false, text: "", transform: "selectors-v2" };
  const value = raw as Readonly<Record<string, unknown>>;
  const noticeBytes = Buffer.byteLength(NOTICE) + 1;
  // A budget too small for the notice keeps the excerpt instead.
  const noticed = input.maxBytes > noticeBytes;
  const body = noticed ? input.maxBytes - noticeBytes : input.maxBytes;
  let text: string;
  const transform = "selectors-v2";
  if (
    input.producer === "command" &&
    value["operation"] === "command" &&
    typeof value["stdout"] === "string" &&
    typeof value["stderr"] === "string"
  ) {
    const outlined =
      PRINTERS.includes(program) && value["stderr"] === ""
        ? outline(value["stdout"], options.sourceOutlineLevel ?? "default")
        : undefined;
    const shape =
      options.shapes === false || outlined ? undefined : shapeOf(value["stdout"], value["stderr"]);
    const stderr = lines(value["stderr"]);
    const stdout = lines(value["stdout"]);
    if (outlined) text = prefix(`source outline:\n${outlined.join("\n")}`, body);
    else if (shape) {
      // The shape leads; diagnostics it already names are not repeated.
      const named = new Set(shape.lines.map((line) => line.trim()));
      const fresh = (rows: readonly string[]) =>
        rows.filter((row) => !named.has(row.replace(/^\d+: /u, "").trim()));
      const extra = [...fresh(stderr.diagnostics), ...fresh(stdout.diagnostics)];
      text = prefix(
        [
          `shape: ${shape.name}${typeof value["exitCode"] === "number" ? ` (exit ${value["exitCode"]})` : ""}`,
          ...shape.lines,
          ...(extra.length > 0 ? ["other diagnostics:", ...extra] : []),
        ].join("\n"),
        body,
      );
    } else
      text = prefix(
        [
          `stderr diagnostics:\n${stderr.diagnostics.join("\n")}`,
          `stdout diagnostics:\n${stdout.diagnostics.join("\n")}`,
          `stderr excerpts:\n${stderr.ordinary.join("\n")}`,
          `stdout excerpts:\n${stdout.ordinary.join("\n")}`,
        ].join("\n"),
        body,
      );
  } else if (
    input.producer === "read" &&
    value["operation"] === "read" &&
    typeof value["text"] === "string"
  ) {
    const selected = lines(value["text"]);
    text = prefix([...selected.diagnostics, ...selected.ordinary].join("\n"), body);
  } else if (
    input.producer === "search" &&
    value["operation"] === "search" &&
    Array.isArray(value["matches"])
  ) {
    text = prefix(
      JSON.stringify({
        matches: value["matches"].slice(0, 8),
        truncated: value["truncated"] ?? null,
      }),
      body,
    );
  } else return { supported: false, text: "", transform: "selectors-v2" };
  return { supported: true, text: noticed ? `${text}\n${NOTICE}` : text, transform };
}
