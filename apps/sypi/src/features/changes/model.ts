import type { ClientState } from "../../state/client-store.ts";
import type { ToolCallEntity } from "../../state/entities.ts";
import {
  changesFile,
  diffOf,
  filePathOf,
  isWorkspacePath,
  parseCall,
  writtenDiff,
} from "../tool-cards/model.ts";
import { hunksOf } from "../changes-review/hunks.ts";

export interface FileChange {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
}

const NONE: readonly FileChange[] = [];

/** Tool calls are immutable entities, so what one changed is worked out once. */
const perCall = new WeakMap<ToolCallEntity, readonly FileChange[]>();

/** Per-file line counts of one edit's diff. */
function changesOf(call: ToolCallEntity): readonly FileChange[] {
  const cached = perCall.get(call);
  if (cached !== undefined) return cached;
  const parsed = parseCall(call.name, call.input);
  const result = hunksOf(
    writtenDiff(parsed) || diffOf(parsed, call.output),
    filePathOf("edit", parsed),
  )
    .map(({ path, hunks }) => ({
      path,
      added: hunks.reduce((sum, hunk) => sum + hunk.added, 0),
      removed: hunks.reduce((sum, hunk) => sum + hunk.removed, 0),
    }))
    .filter((file) => isWorkspacePath(file.path) && file.added + file.removed > 0);
  perCall.set(call, result);
  return result;
}

let memo: { tables: readonly unknown[]; result: readonly FileChange[] } | undefined;

/** Files the active session's finished edits changed, summed per file in first-seen order. */
export function selectChanges(state: ClientState): readonly FileChange[] {
  const session = state.activeSessionId && state.entities.sessions[state.activeSessionId];
  if (!session) return NONE;
  // Streaming text changes blocks only; the totals are only worked out again when calls change.
  const tables = [state.activeSessionId, state.entities.messages, state.entities.toolCalls];
  if (memo?.tables.every((table, i) => table === tables[i])) return memo.result;
  const result = collect(state, session.messageIds);
  memo = { tables, result };
  return result;
}

function collect(state: ClientState, messageIds: readonly string[]): readonly FileChange[] {
  const totals = new Map<string, { added: number; removed: number }>();
  for (const messageId of messageIds) {
    for (const id of state.entities.messages[messageId]?.toolCallIds ?? []) {
      const call = state.entities.toolCalls[id];
      if (call?.status !== "done" || !changesFile(call.name)) continue;
      for (const change of changesOf(call)) {
        const total = totals.get(change.path) ?? { added: 0, removed: 0 };
        totals.set(change.path, {
          added: total.added + change.added,
          removed: total.removed + change.removed,
        });
      }
    }
  }
  return totals.size === 0
    ? NONE
    : [...totals].map(([path, { added, removed }]) => ({ path, added, removed }));
}

export const sameChanges = (a: readonly FileChange[], b: readonly FileChange[]): boolean =>
  a.length === b.length &&
  a.every(
    (x, i) => x.path === b[i]?.path && x.added === b[i]?.added && x.removed === b[i]?.removed,
  );

export const totalsOf = (changes: readonly FileChange[]) => ({
  files: changes.length,
  added: changes.reduce((sum, change) => sum + change.added, 0),
  removed: changes.reduce((sum, change) => sum + change.removed, 0),
});
