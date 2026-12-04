import { readFileSync, statSync } from "node:fs";
import type { HeadlessEvent } from "../headless/watch.ts";
import type { ClientStore } from "../state/client-store.ts";
import { isRecord } from "../../../../packages/protocol/src/value-guards.ts";
import type { RpcPeer } from "../../../../packages/runtime/src/acp/rpc.ts";
import { placeOf } from "./mapping.ts";

const MAX_BYTES = 1024 * 1024;

/** What the editor can do with files: `read` gives its buffer, `write` replaces it. */
export interface EditorFiles {
  readonly read: (path: string) => Promise<string>;
  readonly write: (path: string, content: string) => Promise<void>;
}

/** The editor's file methods for the session `sessionId()` names, over `peer`. */
export function peerFiles(peer: RpcPeer, sessionId: () => string | undefined): EditorFiles {
  return {
    read: async (path) => {
      const read: unknown = await peer.request("fs/read_text_file", {
        sessionId: sessionId(),
        path,
      });
      const content = isRecord(read) ? read["content"] : undefined;
      if (typeof content !== "string") throw new Error("the editor could not read the file");
      return content;
    },
    write: async (path, content) => {
      await peer.request("fs/write_text_file", { sessionId: sessionId(), path, content });
    },
  };
}

/** The text of a file now: `null` when it does not exist, `undefined` when it is too big or unreadable. */
function diskText(path: string): string | null | undefined {
  try {
    return statSync(path).size <= MAX_BYTES ? readFileSync(path, "utf8") : undefined;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined;
  }
}

/** The editor's buffer for a file; a file the editor has never opened does not exist for it yet: `null`. */
async function bufferOf(path: string, editor: EditorFiles): Promise<string | null> {
  try {
    return await editor.read(path);
  } catch {
    return null;
  }
}

/**
 * Pushes what the runtime wrote to the editor, so an open buffer shows it. The runtime stays the
 * author: it has already written the file (behind its own approval) and this only tells the editor.
 * The buffer is replaced only when it still holds what the file held before the write or already
 * holds the new text; a buffer with edits of its own is left alone, never overwritten. The check
 * and the write are two editor calls, so an edit typed between the last read and the write can
 * still be lost; the protocol has no compare-and-set.
 * Returns whether the editor was written to.
 */
export async function syncWrite(
  path: string,
  before: string | null,
  editor: EditorFiles,
): Promise<boolean> {
  const next = diskText(path);
  if (typeof next !== "string" || next === before) return false;
  const buffer = await bufferOf(path, editor);
  if (buffer === next || (buffer !== before && !(buffer === null && before === null))) return false;
  // Typing can land between the read and the write; reading again right before narrows that window.
  if ((await bufferOf(path, editor)) !== buffer) return false;
  try {
    await editor.write(path, next);
    return true;
  } catch {
    return false;
  }
}

/**
 * Keeps the file of each write or edit call as it was when the runtime asked to approve the change
 * (the arguments of a call are known to the editor only then), and syncs it to the editor once the
 * call is done. A change made without asking is never synced: there is no earlier text to compare.
 */
export function writeSyncer(client: ClientStore, workspace: string, editor: EditorFiles) {
  const before = new Map<string, { path: string; text: string | null }>();
  return {
    /** `scope` is the file the approval is about. */
    before(callId: string, scope: string): void {
      const name = client.get().entities.toolCalls[callId]?.name ?? "";
      if (name !== "write" && name !== "edit") return;
      const path = placeOf(workspace, name, { path: scope }).locations[0]?.path;
      const text = path === undefined ? undefined : diskText(path);
      if (path !== undefined && text !== undefined) before.set(callId, { path, text });
    },
    async finished(event: Extract<HeadlessEvent, { type: "tool_finished" }>): Promise<void> {
      const was = before.get(event.id);
      if (event.status === "unknown") return;
      before.delete(event.id);
      if (was !== undefined && event.status === "done") await syncWrite(was.path, was.text, editor);
    },
    /** Forgets the files of calls that never finished (the run was stopped or cancelled). */
    clear(): void {
      before.clear();
    },
  };
}
