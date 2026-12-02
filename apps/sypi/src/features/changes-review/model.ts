import type { ClientState } from "../../state/client-store.ts";
import type { ToolCallEntity } from "../../state/entities.ts";
import {
  changesFile,
  diffOf,
  filePathOf,
  formatDiff,
  isWorkspacePath,
  linesOf,
  parseCall,
  str,
  writtenDiff,
  type Call,
} from "../tool-cards/model.ts";
import { hunksOf, type Hunk } from "./hunks.ts";

/** A hunk of the session with a stable identity: the edit call it came from and its place in it. */
export interface ReviewHunk extends Hunk {
  readonly id: string;
  /** The edit replaced the whole file without saying what was there, so its old text is unknown. */
  readonly oldUnknown: boolean;
  /** A write that made the file: undoing it removes the file. */
  readonly created: boolean;
}

/** Whether the edit only states the file's new text: every line then reads as added. */
function replacesWholeFile(call: Call, output: string): boolean {
  // A write of a file that was there says nothing of the text it replaced.
  if (writtenDiff(call) !== "") return call.args["mode"] !== "create";
  const replacement = str(call.args, "replacement");
  return (
    replacement !== "" &&
    str(call.args, "diff", "patch", "oldText", "old_string", "oldString", "old") === "" &&
    str(call.args, "newText", "new_string", "newString", "new") === "" &&
    !linesOf(output).some((line) => /^[+-]/u.test(line)) &&
    formatDiff(replacement) === undefined
  );
}

/** One changed file: every hunk the session's edits made to it, oldest first. */
export interface ReviewFile {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly hunks: readonly ReviewHunk[];
}

const NONE: readonly ReviewFile[] = [];

/** Tool calls are immutable entities, so a call's hunks are worked out once. */
const perCall = new WeakMap<
  ToolCallEntity,
  readonly { readonly path: string; readonly hunks: readonly ReviewHunk[] }[]
>();

function callHunks(call: ToolCallEntity) {
  const cached = perCall.get(call);
  if (cached !== undefined) return cached;
  const parsed = parseCall(call.name, call.input);
  const oldUnknown = replacesWholeFile(parsed, call.output);
  const created = writtenDiff(parsed) !== "" && parsed.args["mode"] === "create";
  const files = hunksOf(
    writtenDiff(parsed) || diffOf(parsed, call.output),
    filePathOf("edit", parsed),
  )
    .filter((file) => isWorkspacePath(file.path))
    .map((file) => ({
      path: file.path,
      hunks: file.hunks.map(
        (hunk, at): ReviewHunk => ({
          ...hunk,
          id: `${call.id}:${file.path}:${at}`,
          oldUnknown,
          created,
        }),
      ),
    }));
  perCall.set(call, files);
  return files;
}

let memo: { tables: readonly unknown[]; result: readonly ReviewFile[] } | undefined;

/** The files the active session's finished edits changed, with their hunks, in first-seen order. */
export function selectReview(state: ClientState): readonly ReviewFile[] {
  const session = state.activeSessionId && state.entities.sessions[state.activeSessionId];
  if (!session) return NONE;
  const tables = [state.activeSessionId, state.entities.messages, state.entities.toolCalls];
  if (memo?.tables.every((table, i) => table === tables[i])) return memo.result;
  const byPath = new Map<string, ReviewHunk[]>();
  for (const messageId of session.messageIds) {
    for (const id of state.entities.messages[messageId]?.toolCallIds ?? []) {
      const call = state.entities.toolCalls[id];
      if (call?.status !== "done" || !changesFile(call.name)) continue;
      for (const file of callHunks(call))
        byPath.set(file.path, [...(byPath.get(file.path) ?? []), ...file.hunks]);
    }
  }
  const result =
    byPath.size === 0
      ? NONE
      : [...byPath].map(([path, hunks]) => ({
          path,
          hunks,
          added: hunks.reduce((sum, hunk) => sum + hunk.added, 0),
          removed: hunks.reduce((sum, hunk) => sum + hunk.removed, 0),
        }));
  memo = { tables, result };
  return result;
}

export const sameReview = (a: readonly ReviewFile[], b: readonly ReviewFile[]): boolean =>
  a === b ||
  (a.length === b.length &&
    a.every(
      (file, i) =>
        file.path === b[i]?.path &&
        file.hunks.length === b[i]?.hunks.length &&
        file.hunks.every((hunk, at) => hunk.id === b[i]?.hunks[at]?.id),
    ));
