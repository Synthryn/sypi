/**
 * jardopi-applypatch: model-gated edit adapter.
 *
 * OpenAI/Codex models edit more reliably with the freeform `apply_patch`
 * envelope than with line-anchored edits, so this extension offers ONE
 * `apply_patch` tool that parses a `*** Begin Patch` … `*** End Patch`
 * envelope (Add / Update / Delete File sections) and applies it to disk.
 *
 * It is NOT a third general edit tool: the tool only *applies* when the active
 * model is OpenAI/Codex. For any other model it returns a short, non-error
 * note pointing the agent at the default edit tool (jardopi-hashline `edit`).
 * Gating lives entirely inside this tool; it never touches hashline or Pi's
 * active-tool set. A `model_select` hook just notifies which format is live.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { genericToolCard, strArg, toolCardRenderers } from "../../core/index.ts";

const BEGIN = "*** Begin Patch";
const END = "*** End Patch";
const EOF_MARKER = "*** End of File";

/** Thrown for any malformed patch or failed application. */
export class ApplyPatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApplyPatchError";
  }
}

export type PatchLineKind = "context" | "add" | "remove";

export interface PatchLine {
  kind: PatchLineKind;
  text: string;
}

export interface UpdateHunk {
  /** The `@@` section header content, if any. Advisory — matching uses context. */
  header: string | undefined;
  lines: PatchLine[];
}

export interface AddFileOp {
  type: "add";
  path: string;
  lines: string[];
}

export interface DeleteFileOp {
  type: "delete";
  path: string;
}

export interface UpdateFileOp {
  type: "update";
  path: string;
  hunks: UpdateHunk[];
}

export type FileOp = AddFileOp | DeleteFileOp | UpdateFileOp;

export interface ParsedPatch {
  ops: FileOp[];
}

type Builder =
  | { type: "add"; path: string; lines: string[] }
  | { type: "delete"; path: string }
  | { type: "update"; path: string; hunks: UpdateHunk[]; hunk: UpdateHunk | undefined };

function parseSectionHeader(
  line: string,
): { kind: "add" | "update" | "delete"; path: string } | undefined {
  const specs: Array<[string, "add" | "update" | "delete"]> = [
    ["*** Add File: ", "add"],
    ["*** Update File: ", "update"],
    ["*** Delete File: ", "delete"],
  ];
  for (const [prefix, kind] of specs) {
    if (line.startsWith(prefix)) {
      const path = line.slice(prefix.length).trim();
      if (path === "") throw new ApplyPatchError(`${prefix.trim()} requires a path`);
      return { kind, path };
    }
  }
  return undefined;
}

function parseDiffLine(line: string): PatchLine | undefined {
  if (line === "") return { kind: "context", text: "" };
  const prefix = line[0];
  const rest = line.slice(1);
  if (prefix === " ") return { kind: "context", text: rest };
  if (prefix === "+") return { kind: "add", text: rest };
  if (prefix === "-") return { kind: "remove", text: rest };
  return undefined;
}

function closeHunk(b: { hunks: UpdateHunk[]; hunk: UpdateHunk | undefined }): void {
  if (b.hunk !== undefined && b.hunk.lines.length > 0) b.hunks.push(b.hunk);
  b.hunk = undefined;
}

function flush(b: Builder | undefined, ops: FileOp[]): void {
  if (b === undefined) return;
  if (b.type === "add") {
    ops.push({ type: "add", path: b.path, lines: b.lines });
    return;
  }
  if (b.type === "delete") {
    ops.push({ type: "delete", path: b.path });
    return;
  }
  closeHunk(b);
  ops.push({ type: "update", path: b.path, hunks: b.hunks });
}

/** Parse an apply_patch envelope into a structured diff. Throws on malformed input. */
export function parseApplyPatch(text: string): ParsedPatch {
  const lines = text.split("\n");

  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed === "") continue;
    if (trimmed === BEGIN) {
      start = i;
      break;
    }
    throw new ApplyPatchError(`apply_patch must start with "${BEGIN}"`);
  }
  if (start === -1) throw new ApplyPatchError(`apply_patch is missing "${BEGIN}"`);

  const ops: FileOp[] = [];
  let current: Builder | undefined;
  let sawEnd = false;

  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (line.trim() === END) {
      sawEnd = true;
      break;
    }
    // `*** End of File` is a canonical hunk-terminator marker; it carries no
    // content of its own, so drop it.
    if (line === EOF_MARKER) continue;

    const header = parseSectionHeader(line);
    if (header !== undefined) {
      flush(current, ops);
      if (header.kind === "add") current = { type: "add", path: header.path, lines: [] };
      else if (header.kind === "delete") current = { type: "delete", path: header.path };
      else current = { type: "update", path: header.path, hunks: [], hunk: undefined };
      continue;
    }

    if (current === undefined) {
      throw new ApplyPatchError(`apply_patch: line outside any file section: "${line}"`);
    }
    if (current.type === "add") {
      if (!line.startsWith("+")) {
        throw new ApplyPatchError(`Add File ${current.path}: line must start with "+": "${line}"`);
      }
      current.lines.push(line.slice(1));
      continue;
    }
    if (current.type === "delete") {
      throw new ApplyPatchError(`Delete File ${current.path} takes no body lines: "${line}"`);
    }
    if (line.startsWith("@@")) {
      closeHunk(current);
      const h = line.slice(2).trim();
      current.hunk = { header: h === "" ? undefined : h, lines: [] };
      continue;
    }
    const pl = parseDiffLine(line);
    if (pl === undefined) {
      throw new ApplyPatchError(`Update File ${current.path}: invalid patch line: "${line}"`);
    }
    if (current.hunk === undefined) current.hunk = { header: undefined, lines: [] };
    current.hunk.lines.push(pl);
  }

  if (!sawEnd) throw new ApplyPatchError(`apply_patch is missing "${END}"`);
  flush(current, ops);
  if (ops.length === 0) throw new ApplyPatchError("apply_patch contains no file sections");
  return { ops };
}

/** Filesystem seam so applying is testable against any backing store. */
export interface PatchFs {
  read(path: string): string;
  write(path: string, data: string): void;
  remove(path: string): void;
  exists(path: string): boolean;
  mkdirp(dir: string): void;
}

const nodeFs: PatchFs = {
  read: (path) => readFileSync(path, "utf8"),
  write: (path, data) => {
    writeFileSync(path, data);
  },
  remove: (path) => {
    rmSync(path);
  },
  exists: (path) => existsSync(path),
  mkdirp: (dir) => {
    mkdirSync(dir, { recursive: true });
  },
};

export interface ApplyOptions {
  cwd: string;
  fs?: PatchFs;
}

export interface AppliedChange {
  op: "add" | "update" | "delete";
  path: string;
}

export interface ApplyResult {
  changes: AppliedChange[];
}

function splitLines(text: string): { lines: string[]; trailingNewline: boolean } {
  if (text === "") return { lines: [], trailingNewline: false };
  const trailingNewline = text.endsWith("\n");
  const body = trailingNewline ? text.slice(0, -1) : text;
  return { lines: body.split("\n"), trailingNewline };
}

function findBlock(lines: readonly string[], block: readonly string[], from: number): number {
  for (let i = from; i + block.length <= lines.length; i += 1) {
    let matched = true;
    for (let j = 0; j < block.length; j += 1) {
      if (lines[i + j] !== block[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return i;
  }
  return -1;
}

function applyUpdate(original: string, op: UpdateFileOp): string {
  if (op.hunks.length === 0) throw new ApplyPatchError(`Update File ${op.path}: no hunks`);
  const { lines, trailingNewline } = splitLines(original);
  const result = [...lines];
  let searchFrom = 0;

  for (const hunk of op.hunks) {
    const oldBlock: string[] = [];
    const newBlock: string[] = [];
    for (const pl of hunk.lines) {
      if (pl.kind === "context") {
        oldBlock.push(pl.text);
        newBlock.push(pl.text);
      } else if (pl.kind === "remove") {
        oldBlock.push(pl.text);
      } else {
        newBlock.push(pl.text);
      }
    }
    const where = hunk.header !== undefined ? ` (near "${hunk.header}")` : "";
    if (oldBlock.length === 0) {
      throw new ApplyPatchError(
        `Update File ${op.path}: hunk has no context or removed lines to locate${where}`,
      );
    }
    const at = findBlock(result, oldBlock, searchFrom);
    if (at === -1) {
      throw new ApplyPatchError(`Update File ${op.path}: context not found for hunk${where}`);
    }
    result.splice(at, oldBlock.length, ...newBlock);
    searchFrom = at + newBlock.length;
  }

  if (result.length === 0) return "";
  return result.join("\n") + (trailingNewline ? "\n" : "");
}

/** Apply a parsed patch to the filesystem. Throws ApplyPatchError on any conflict. */
export function applyPatch(patch: ParsedPatch, options: ApplyOptions): ApplyResult {
  const fs = options.fs ?? nodeFs;
  const changes: AppliedChange[] = [];

  for (const op of patch.ops) {
    const abs = isAbsolute(op.path) ? op.path : join(options.cwd, op.path);
    if (op.type === "add") {
      if (fs.exists(abs)) throw new ApplyPatchError(`Add File ${op.path}: already exists`);
      fs.mkdirp(dirname(abs));
      fs.write(abs, op.lines.length > 0 ? op.lines.join("\n") + "\n" : "");
      changes.push({ op: "add", path: op.path });
    } else if (op.type === "delete") {
      if (!fs.exists(abs)) throw new ApplyPatchError(`Delete File ${op.path}: does not exist`);
      fs.remove(abs);
      changes.push({ op: "delete", path: op.path });
    } else {
      if (!fs.exists(abs)) throw new ApplyPatchError(`Update File ${op.path}: does not exist`);
      fs.write(abs, applyUpdate(fs.read(abs), op));
      changes.push({ op: "update", path: op.path });
    }
  }

  return { changes };
}

export interface ModelLike {
  provider?: string;
  id?: string;
  name?: string;
}

/** Matches OpenAI/Codex model ids (gpt-*, codex, o3/o4/…) without hitting Claude ids. */
const OPENAI_MODEL_ID = /gpt|codex|o[0-9]/i;

export function isApplyPatchModel(model: ModelLike | undefined): boolean {
  if (model === undefined) return false;
  if (model.provider === "openai") return true;
  return OPENAI_MODEL_ID.test(model.id ?? "");
}

function readModel(ctx: ExtensionContext): ModelLike | undefined {
  const raw: unknown = ctx.model;
  if (typeof raw !== "object" || raw === null) return undefined;
  const record = raw as Record<string, unknown>;
  const model: ModelLike = {};
  const provider = record["provider"];
  const id = record["id"];
  const name = record["name"];
  if (typeof provider === "string") model.provider = provider;
  if (typeof id === "string") model.id = id;
  if (typeof name === "string") model.name = name;
  return model;
}

const DEFER_MESSAGE =
  "apply_patch is inactive for this model — the default edit tool " +
  "(jardopi-hashline `edit`) is active. Use that to edit files.";

const parameters = Type.Object({
  patch: Type.String({
    description:
      "A full apply_patch envelope: `*** Begin Patch` … `*** End Patch` containing one or more " +
      "`*** Add File:` / `*** Update File:` / `*** Delete File:` sections. Update hunks use ` ` " +
      "(context), `-` (remove), `+` (add) lines with optional `@@` headers.",
  }),
});

/** Header target: the first file path touched by the patch envelope (the tool
 * takes one raw multi-file patch, not a single `path` arg like read/edit). */
const PATCH_PATH = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/m;

function patchTarget(args: unknown): string {
  const patch = strArg(args, "patch");
  if (patch === undefined) return "";
  return PATCH_PATH.exec(patch)?.[1]?.trim() ?? "";
}

function fail(message: string): {
  content: Array<{ type: "text"; text: string }>;
  details: undefined;
  isError: true;
} {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

export default function (pi: ExtensionAPI): void {
  pi.registerTool({
    ...toolCardRenderers("apply_patch", genericToolCard({ target: patchTarget })),
    name: "apply_patch",
    label: "Apply Patch",
    description:
      "Edit files with an OpenAI/Codex apply_patch envelope (add/update/delete). " +
      "Active only when the model is OpenAI/Codex; for other models it defers to the " +
      "default edit tool (jardopi-hashline).",
    parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      if (!isApplyPatchModel(readModel(ctx))) {
        return { content: [{ type: "text", text: DEFER_MESSAGE }], details: { deferred: true } };
      }
      try {
        const result = applyPatch(parseApplyPatch(params.patch), { cwd: ctx.cwd });
        const summary = result.changes.map((c) => `${c.op} ${c.path}`).join("\n");
        return {
          content: [
            { type: "text", text: `applied ${result.changes.length} change(s)\n${summary}` },
          ],
          details: { changes: result.changes },
        };
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
  });

  pi.on("model_select", (_event, ctx) => {
    if (!ctx.hasUI) return;
    const message = isApplyPatchModel(readModel(ctx))
      ? "apply_patch edit format active (OpenAI/Codex model)"
      : "default edit tool active (jardopi-hashline)";
    ctx.ui.notify(message, "info");
  });
}
