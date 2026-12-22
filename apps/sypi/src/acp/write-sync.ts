import { readFileSync, statSync } from "node:fs";
import type { HeadlessEvent } from "../headless/watch.ts";
import type { ClientStore } from "../state/client-store.ts";
import { isRecord } from "../../../../packages/protocol/src/value-guards.ts";
import type { RpcPeer } from "../../../../packages/runtime/src/acp/rpc.ts";
import { placeOf } from "./mapping.ts";

const MAX_BYTES = 1024 * 1024;

export interface EditorFiles {
  readonly read: (path: string) => Promise<string>;
  readonly write: (path: string, content: string) => Promise<void>;
}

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
 * Tells the editor what the runtime already wrote. A buffer with edits of its own is never
 * overwritten, though one typed between the last read and the write is lost: the protocol has no
 * compare-and-set. Returns whether the editor was written to.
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
 * Snapshots a file when its change is put up for approval and syncs it once the call is done. A
 * change made without asking has no earlier text to compare, so it is never synced.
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
    clear(): void {
      before.clear();
    },
  };
}
