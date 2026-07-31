/**
 * sypi-applypatch: model-gated edit adapter.
 *
 * OpenAI/Codex models edit more reliably with the freeform `apply_patch`
 * envelope than with line-anchored edits, so this extension offers ONE
 * `apply_patch` tool that parses a `*** Begin Patch` … `*** End Patch`
 * envelope (Add / Update / Delete File sections) and applies it to disk.
 *
 * It is NOT a third general edit tool. Registration is unconditional — a name
 * must be in the registry before it can be activated — but the tool is kept out
 * of the *active* set unless the model is OpenAI/Codex, so other models stop
 * paying for a schema that could only answer "inactive". Execute still refuses
 * off-model, because the active set is advisory once a call is in flight.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent";
import { genericToolCard, strArg, toolCardRenderers } from "../../core/toolcard.ts";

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

interface FileState {
  readonly exists: boolean;
  readonly text: string | undefined;
}

interface PreparedFile {
  readonly abs: string;
  readonly original: FileState;
  next: FileState;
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

function stateMatches(fs: PatchFs, path: string, state: FileState): boolean {
  if (fs.exists(path) !== state.exists) return false;
  return !state.exists || fs.read(path) === state.text;
}

/** Prepare every target before mutation, rolling attempted targets back on a failed write. */
export function applyPatch(patch: ParsedPatch, options: ApplyOptions): ApplyResult {
  const fs = options.fs ?? nodeFs;
  const prepared = new Map<string, PreparedFile>();

  const prepare = (path: string): PreparedFile => {
    const abs = resolve(options.cwd, path);
    const existing = prepared.get(abs);
    if (existing !== undefined) return existing;
    const exists = fs.exists(abs);
    const original: FileState = { exists, text: exists ? fs.read(abs) : undefined };
    const file: PreparedFile = { abs, original, next: original };
    prepared.set(abs, file);
    return file;
  };

  for (const op of patch.ops) {
    const file = prepare(op.path);
    if (op.type === "add") {
      if (file.next.exists) throw new ApplyPatchError(`Add File ${op.path}: already exists`);
      file.next = { exists: true, text: op.lines.length > 0 ? op.lines.join("\n") + "\n" : "" };
    } else if (op.type === "delete") {
      if (!file.next.exists) throw new ApplyPatchError(`Delete File ${op.path}: does not exist`);
      file.next = { exists: false, text: undefined };
    } else {
      if (!file.next.exists || file.next.text === undefined) {
        throw new ApplyPatchError(`Update File ${op.path}: does not exist`);
      }
      file.next = { exists: true, text: applyUpdate(file.next.text, op) };
    }
  }

  for (const file of prepared.values()) {
    if (!stateMatches(fs, file.abs, file.original)) {
      throw new ApplyPatchError(
        `apply_patch: target changed while patch was prepared: ${file.abs}`,
      );
    }
  }

  const attempted: PreparedFile[] = [];
  try {
    for (const file of prepared.values()) {
      attempted.push(file);
      if (file.next.exists) {
        fs.mkdirp(dirname(file.abs));
        fs.write(file.abs, file.next.text ?? "");
      } else {
        fs.remove(file.abs);
      }
    }
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    for (const file of attempted.toReversed()) {
      try {
        if (file.original.exists) {
          fs.mkdirp(dirname(file.abs));
          fs.write(file.abs, file.original.text ?? "");
        } else if (fs.exists(file.abs)) {
          fs.remove(file.abs);
        }
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    const suffix =
      rollbackErrors.length === 0
        ? "all targets restored"
        : `${rollbackErrors.length} target(s) could not be restored`;
    throw new ApplyPatchError(`apply_patch: write failed (${message}); ${suffix}`);
  }

  return { changes: patch.ops.map((op) => ({ op: op.type, path: op.path })) };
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
  "(sypi-hashline `edit`) is active. Use that to edit files.";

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

const TOOL_NAME = "apply_patch";

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const inA = new Set(a);
  return b.every((name) => inA.has(name));
}

/**
 * Decide the next active-tool set, or `undefined` to leave it alone.
 *
 * Narrowing is always safe, so an unwanted `apply_patch` is always dropped.
 * Widening is not: `setActiveTools` replaces the whole set, and sypi-subagents
 * replaces it with a persona's tool allowlist — re-adding `apply_patch` there
 * would hand back authority that allowlist deliberately withheld. So a widen
 * only happens on a set this extension still recognises as the one it installed.
 */
export function nextActiveTools(
  active: readonly string[],
  wantActive: boolean,
  installed: readonly string[] | undefined,
): string[] | undefined {
  const has = active.includes(TOOL_NAME);
  if (wantActive === has) return undefined;
  if (!wantActive) return active.filter((name) => name !== TOOL_NAME);
  if (installed === undefined || !sameSet(active, installed)) return undefined;
  return [...active, TOOL_NAME];
}

export default function (pi: ExtensionAPI): void {
  pi.registerTool({
    ...toolCardRenderers(TOOL_NAME, genericToolCard({ target: patchTarget })),
    // Spelled out rather than TOOL_NAME: the command gate reads registrations by
    // literal, so a constant here reads as a computed name and the tool falls out
    // of the roster entirely.
    name: "apply_patch",
    label: "Apply Patch",
    description:
      "Edit files with an OpenAI/Codex apply_patch envelope (add/update/delete). " +
      "Active only when the model is OpenAI/Codex; for other models it defers to the " +
      "default edit tool (sypi-hashline).",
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

  // The set this extension last installed, so `nextActiveTools` can tell it
  // apart from one another extension replaced.
  let installed: readonly string[] | undefined;

  const syncActiveSet = (ctx: ExtensionContext): void => {
    const next = nextActiveTools(pi.getActiveTools(), isApplyPatchModel(readModel(ctx)), installed);
    if (next === undefined) return;
    pi.setActiveTools(next);
    installed = next;
  };

  // Registering a tool auto-activates it, and a reload reactivates every
  // extension tool before this fires, so session_start is what makes the
  // deactivation hold rather than depending on load order.
  pi.on("session_start", (_event, ctx) => {
    syncActiveSet(ctx);
  });

  pi.on("model_select", (_event, ctx) => {
    syncActiveSet(ctx);
    if (!ctx.hasUI) return;
    const message = isApplyPatchModel(readModel(ctx))
      ? "apply_patch edit format active (OpenAI/Codex model)"
      : "default edit tool active (sypi-hashline)";
    ctx.ui.notify(message, "info");
  });
}
