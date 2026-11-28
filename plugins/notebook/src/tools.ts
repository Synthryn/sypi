import type { PluginHostJson } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { checkedEdit, cellAt, editNotebook } from "./edit.ts";
import { open, Refusal, sourceOf } from "./notebook.ts";
import { readResult } from "./read.ts";

type Json = { [key: string]: PluginHostJson };

export const TOOLS = ["notebook.read", "notebook.edit", "notebook.run"] as const;
/** Languages the code-kernel package runs. */
const RUNNABLE = ["python", "javascript"];
/** The tool of the code-kernel package that runs a cell. */
const KERNEL_TOOL = "eval.run";
const MAX_CODE = 40000;

const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

const refused = (type: string, reason: string): Json => ({
  type,
  ok: false,
  refused: true,
  summary: clip(`Not done: ${reason}`, 600),
});

const object = (value: unknown, allowed: readonly string[]): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Refusal("Invalid input");
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Refusal("Invalid input");
  return input;
};

function read(workspace: string, value: unknown, config: Configuration): Json {
  const input = object(value, ["path", "start", "limit", "id"]);
  const { start, limit, id } = input;
  for (const [name, n] of [
    ["start", start],
    ["limit", limit],
  ] as const)
    if (
      n !== undefined &&
      (typeof n !== "number" || !Number.isInteger(n) || n < (name === "limit" ? 1 : 0))
    )
      throw new Refusal(
        `${name} must be a whole number${name === "limit" ? " from 1" : " from 0"}`,
      );
  if (id !== undefined && start !== undefined) throw new Refusal("Give start or id, not both");
  const nb = open(workspace, input["path"], config.maxFileBytes);
  const from =
    id === undefined ? ((start as number | undefined) ?? 0) : cellAt(nb, undefined, id as string);
  return readResult(
    workspace,
    nb,
    {
      start: from,
      limit: (limit as number | undefined) ?? (id === undefined ? config.maxCells : 1),
    },
    config,
  );
}

/** What the result says about running the cell, by whether the host lists the kernel tool as installed. */
function kernelNote(installed: readonly string[] | undefined): { kernel?: string; next: string } {
  if (installed === undefined)
    return {
      next:
        `Run it by calling ${KERNEL_TOOL} (the code kernels package) with this language and code. ` +
        `If there is no ${KERNEL_TOOL} tool, that package is not installed; tell the user to install it. `,
    };
  return installed.includes(KERNEL_TOOL)
    ? {
        kernel: "available",
        next: `The code kernels package is installed: call ${KERNEL_TOOL} with this language and code. `,
      }
    : {
        kernel: "missing",
        next: `The code kernels package (${KERNEL_TOOL}) is not installed, so nothing here can run this cell: tell the user to install it instead of trying another way. `,
      };
}

function run(
  workspace: string,
  value: unknown,
  config: Configuration,
  installed?: readonly string[],
): Json {
  const input = object(value, ["path", "index", "id"]);
  const index = input["index"];
  if (index !== undefined && (typeof index !== "number" || !Number.isInteger(index) || index < 0))
    throw new Refusal("index must be a whole number from 0");
  const nb = open(workspace, input["path"], config.maxFileBytes);
  const at = cellAt(nb, index as number | undefined, input["id"] as string | undefined);
  const cell = nb.document.cells[at];
  if (!cell) throw new Refusal(`Cell ${at} does not exist`);
  if (cell.cell_type !== "code")
    throw new Refusal(`Cell ${at} is a ${cell.cell_type} cell; only code cells run`);
  const code = sourceOf(cell);
  if (!RUNNABLE.includes(nb.language))
    throw new Refusal(
      `${nb.path} uses ${nb.language === "" ? "an unknown" : `the ${nb.language}`} kernel; the code kernels package runs ${RUNNABLE.join(" and ")} only`,
    );
  if (code.trim() === "") throw new Refusal(`Cell ${at} is empty`);
  if (code.length > MAX_CODE) throw new Refusal(`Cell ${at} is over ${MAX_CODE} characters`);
  const { kernel, next } = kernelNote(installed);
  const magics = code.split("\n").some((line) => /^\s*[%!]/u.test(line));
  return {
    type: "notebook-run",
    ok: true,
    refused: false,
    path: nb.path,
    index: at,
    ...(typeof cell["id"] === "string" ? { id: cell["id"] } : {}),
    delegate: KERNEL_TOOL,
    ...(kernel === undefined ? {} : { kernel }),
    language: nb.language,
    code,
    summary: clip(
      `Cell ${at} of ${nb.path} was not run: this package only reads and edits notebooks. ` +
        next +
        `Variables stay between cells in its kernel, and its output is not written back to the file.` +
        (magics
          ? " The cell uses % or ! lines, which the kernel does not understand; remove or translate them first."
          : ""),
      600,
    ),
  };
}

/** Runs one tool call. A refusal is an ordinary result, because a failed call reaches the model only as "denied". */
export function runTool(
  workspace: string,
  tool: string,
  input: PluginHostJson,
  config: Configuration,
  installedTools?: readonly string[],
): Json {
  try {
    if (tool === "notebook.read") return read(workspace, input, config);
    if (tool === "notebook.edit") return editNotebook(workspace, checkedEdit(input), config);
    if (tool === "notebook.run") return run(workspace, input, config, installedTools);
    throw new Error(`Unknown tool ${tool}`);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return refused(tool === "notebook.read" ? "notebook" : tool.replace(".", "-"), error.message);
  }
}
