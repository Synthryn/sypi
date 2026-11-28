import { randomBytes } from "node:crypto";
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { PluginHostJson } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import {
  linesOf,
  open,
  Refusal,
  revisionOf,
  serialize,
  sourceOf,
  type Notebook,
  type RawCell,
} from "./notebook.ts";

type Json = { [key: string]: PluginHostJson };

export const ACTIONS = ["replace", "insert", "delete"] as const;
export type Action = (typeof ACTIONS)[number];
const KINDS = ["code", "markdown", "raw"] as const;
type Kind = (typeof KINDS)[number];

export interface EditInput {
  readonly path: string;
  readonly action: Action;
  readonly index?: number;
  readonly id?: string;
  readonly cellType?: Kind;
  readonly oldText?: string;
  readonly newText?: string;
  readonly expectedRevision: string;
}

const MAX_TEXT = 40000;

/** Checks a notebook.edit call's arguments against what its schema allows. */
export function checkedEdit(value: unknown): EditInput {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Refusal("Invalid input");
  const input = value as Record<string, unknown>;
  const allowed = [
    "path",
    "action",
    "index",
    "id",
    "cellType",
    "oldText",
    "newText",
    "expectedRevision",
  ];
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Refusal("Invalid input");
  const { path, action, index, id, cellType, oldText, newText, expectedRevision } = input;
  if (typeof path !== "string") throw new Refusal("path must be a string");
  if (!ACTIONS.includes(action as Action))
    throw new Refusal(`action must be one of ${ACTIONS.join(", ")}`);
  if (index !== undefined && (typeof index !== "number" || !Number.isInteger(index) || index < 0))
    throw new Refusal("index must be a whole number from 0");
  if (id !== undefined && (typeof id !== "string" || id === "" || id.length > 128))
    throw new Refusal("id must be a cell id");
  if (cellType !== undefined && !KINDS.includes(cellType as Kind))
    throw new Refusal(`cellType must be one of ${KINDS.join(", ")}`);
  for (const [name, text] of [
    ["oldText", oldText],
    ["newText", newText],
  ] as const)
    if (text !== undefined && (typeof text !== "string" || text.length > MAX_TEXT))
      throw new Refusal(`${name} must be a string of at most ${MAX_TEXT} characters`);
  if (typeof expectedRevision !== "string" || expectedRevision === "")
    throw new Refusal("expectedRevision is required: the revision a read returned");
  return {
    path,
    action: action as Action,
    ...(index === undefined ? {} : { index }),
    ...(id === undefined ? {} : { id }),
    ...(cellType === undefined ? {} : { cellType: cellType as Kind }),
    ...(oldText === undefined ? {} : { oldText: oldText as string }),
    ...(newText === undefined ? {} : { newText: newText as string }),
    expectedRevision,
  };
}

/** The index of the cell an `index` or `id` names; exactly one must be given. */
export function cellAt(nb: Notebook, index: number | undefined, id: string | undefined): number {
  if ((index === undefined) === (id === undefined))
    throw new Refusal("Name the cell with exactly one of index or id");
  const cells = nb.document.cells;
  const at = index ?? cells.findIndex((cell) => cell["id"] === id);
  if (at < 0 || at >= cells.length)
    throw new Refusal(
      index === undefined
        ? `No cell has id ${id}`
        : `Cell ${index} does not exist; the notebook has ${cells.length}`,
    );
  return at;
}

const fresh = (cells: readonly RawCell[]): string => {
  for (;;) {
    const id = randomBytes(4).toString("hex");
    if (!cells.some((cell) => cell["id"] === id)) return id;
  }
};

/** A code cell with no outputs, or a text cell, in nbformat's key order. */
function makeCell(nb: Notebook, kind: Kind, text: string): RawCell {
  const ids = nb.minor >= 5 || nb.document.cells.some((cell) => typeof cell["id"] === "string");
  return {
    cell_type: kind,
    ...(kind === "code" ? { execution_count: null } : {}),
    ...(ids ? { id: fresh(nb.document.cells) } : {}),
    metadata: {},
    ...(kind === "code" ? { outputs: [] } : {}),
    source: linesOf(text),
  };
}

/** One unified-diff hunk from `before` to `after` with the equal ends trimmed. */
export function cellDiff(
  label: string,
  before: string | undefined,
  after: string | undefined,
): string {
  const old = before === undefined ? [] : before.split("\n");
  const next = after === undefined ? [] : after.split("\n");
  if (old.at(-1) === "") old.pop();
  if (next.at(-1) === "") next.pop();
  let head = 0;
  while (head < old.length && head < next.length && old[head] === next[head]) head++;
  let oldEnd = old.length;
  let newEnd = next.length;
  while (oldEnd > head && newEnd > head && old[oldEnd - 1] === next[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  return [
    `--- ${label}`,
    `+++ ${label}`,
    `@@ -${head + 1},${oldEnd - head} +${head + 1},${newEnd - head} @@`,
    ...old.slice(head, oldEnd).map((line) => `-${line}`),
    ...next.slice(head, newEnd).map((line) => `+${line}`),
  ].join("\n");
}

const same = (given: string | undefined, actual: string): boolean =>
  given !== undefined && given.replace(/\r\n/gu, "\n") === actual.replace(/\r\n/gu, "\n");

/** Changes one cell of the parsed notebook in place and describes the change. */
export function applyEdit(nb: Notebook, input: EditInput, config: Configuration) {
  const cells = nb.document.cells;
  const { action } = input;
  if (action === "insert") {
    if (input.newText === undefined) throw new Refusal("insert needs newText");
    if (input.oldText !== undefined) throw new Refusal("insert has no oldText");
    if (input.index === undefined && input.id === undefined)
      throw new Refusal("insert needs index (where the new cell goes) or id (the cell it follows)");
    if (input.index !== undefined && input.id !== undefined)
      throw new Refusal("Name the place with only one of index or id");
    const at = input.id === undefined ? (input.index ?? 0) : cellAt(nb, undefined, input.id) + 1;
    if (at > cells.length)
      throw new Refusal(`Cannot insert at ${at}; the notebook has ${cells.length} cells`);
    const cell = makeCell(nb, input.cellType ?? "code", input.newText);
    cells.splice(at, 0, cell);
    return {
      index: at,
      id: cell["id"],
      diff: cellDiff(`${nb.path} (new cell ${at})`, undefined, input.newText),
      summary: `Inserted ${cell.cell_type} cell ${at}`,
    };
  }
  const at = cellAt(nb, input.index, input.id);
  const cell = cells[at] as RawCell;
  const before = sourceOf(cell);
  if (!same(input.oldText, before))
    throw new Refusal(
      `oldText is not the current source of cell ${at}; read the notebook again and pass the cell's source exactly`,
    );
  const id = typeof cell["id"] === "string" ? cell["id"] : undefined;
  if (action === "delete") {
    if (input.newText !== undefined || input.cellType !== undefined)
      throw new Refusal("delete takes no newText or cellType");
    cells.splice(at, 1);
    return {
      index: at,
      id,
      diff: cellDiff(`${nb.path} (deleted cell ${at})`, before, undefined),
      summary: `Deleted ${cell.cell_type} cell ${at}`,
    };
  }
  if (input.newText === undefined) throw new Refusal("replace needs newText");
  const kind: Kind =
    input.cellType ?? (KINDS.includes(cell.cell_type as Kind) ? (cell.cell_type as Kind) : "raw");
  if (input.newText === before && kind === cell.cell_type)
    throw new Refusal(`Cell ${at} already has that source`);
  const wasCode = cell.cell_type === "code";
  cell.cell_type = kind;
  cell.source = linesOf(input.newText);
  if (kind !== "code") {
    delete cell["outputs"];
    delete cell["execution_count"];
  } else if (!wasCode || config.clearOutputsOnEdit) {
    cell["outputs"] = [];
    cell["execution_count"] = null;
  }
  return {
    index: at,
    id,
    diff: cellDiff(`${nb.path} (cell ${at})`, before, input.newText),
    summary: `Replaced the source of ${kind} cell ${at}`,
  };
}

/** Applies the edit to the file: refused when the notebook is no longer the revision the caller read. */
export function editNotebook(workspace: string, input: EditInput, config: Configuration): Json {
  const nb = open(workspace, input.path, config.maxFileBytes);
  if (nb.revision !== input.expectedRevision)
    throw new Refusal(
      `${nb.path} changed since revision ${input.expectedRevision} (now ${nb.revision}); read it again`,
    );
  const done = applyEdit(nb, input, config);
  const text = serialize(nb);
  if (Buffer.byteLength(text) > config.maxFileBytes)
    throw new Refusal(`The edited notebook would be over ${config.maxFileBytes} bytes`);
  // Between the read and the write nobody else may have saved: check once more, then swap the file in whole.
  const current = readFileSync(nb.abs);
  if (revisionOf(current) !== nb.revision)
    throw new Refusal(`${nb.path} changed while it was being edited; read it again`);
  const temp = `${nb.abs}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, text, { flag: "wx", mode: statSync(nb.abs).mode & 0o777 });
    renameSync(temp, nb.abs);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  const revision = revisionOf(Buffer.from(text));
  return {
    type: "notebook-edit",
    ok: true,
    refused: false,
    path: nb.path,
    action: input.action,
    index: done.index,
    ...(done.id === undefined || typeof done.id !== "string" ? {} : { id: done.id }),
    revision,
    summary: `${done.summary} in ${nb.path}. New revision ${revision}.`,
    text: done.diff,
  };
}
