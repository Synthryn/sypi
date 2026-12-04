import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isRecord } from "../../../../packages/protocol/src/value-guards.ts";
import type { ClientStore } from "../state/client-store.ts";
import type { TodoPhase } from "../state/entities.ts";

/** The ACP tool kind of a SyPi tool name. */
export function kindOf(name: string): string {
  if (name === "read") return "read";
  if (name === "edit" || name === "write") return "edit";
  if (name === "command") return "execute";
  if (name === "search" || name === "workspace_search" || name === "glob") return "search";
  if (/fetch|web|http/u.test(name)) return "fetch";
  return "other";
}

/** A tool call's arguments as the object they were sent as; the raw text when they are not JSON. */
export function inputOf(input: string): unknown {
  try {
    return JSON.parse(input) as unknown;
  } catch {
    return input;
  }
}

const MAX_DIFF_BYTES = 1024 * 1024;

/** The real path of `abs`; a file that does not exist yet is its real folder plus its name. */
function realOf(abs: string): string | undefined {
  try {
    return realpathSync(abs);
  } catch {
    try {
      return join(realpathSync(dirname(abs)), basename(abs));
    } catch {
      return undefined;
    }
  }
}

/**
 * The file a call names and, for a write, the change as an ACP diff against what is on disk now.
 * An edit carries no diff here: only the whole-file format holds the new text in its arguments, the
 * others hold patch text, so an edit shows the runtime's own patch instead.
 */
export function placeOf(
  workspace: string,
  name: string,
  input: unknown,
): { locations: { path: string }[]; diff?: Record<string, unknown> } {
  const path = isRecord(input) && typeof input["path"] === "string" ? input["path"] : undefined;
  if (path === undefined) return { locations: [] };
  const abs = realOf(resolve(workspace, path));
  if (abs === undefined) return { locations: [] };
  const rel = relative(workspace, abs);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return { locations: [] };
  const place = { locations: [{ path: abs }] };
  const next = name === "write" && isRecord(input) ? input["content"] : undefined;
  if (typeof next !== "string") return place;
  let old: string | null = null;
  try {
    if (statSync(abs).size <= MAX_DIFF_BYTES) old = readFileSync(abs, "utf8");
    else return place;
  } catch {
    // A file that does not exist yet is a creation.
  }
  return { ...place, diff: { type: "diff", path: abs, oldText: old, newText: next } };
}

/** The plan entries of a session's to-do list; dropped items are not part of the plan. */
export function planOf(phases: readonly TodoPhase[]): Record<string, unknown>[] {
  return phases.flatMap((phase) =>
    phase.items.flatMap((item) =>
      item.status === "dropped"
        ? []
        : [
            {
              content: item.content,
              priority: "medium",
              status: item.status === "done" ? "completed" : item.status,
            },
          ],
    ),
  );
}

/** Sends the active session's to-do list as `plan` updates whenever it changes; returns how to stop. */
export function planUpdates(
  client: ClientStore,
  known: ReadonlySet<string>,
  sent: Map<string, string>,
  update: (sessionId: string, body: Record<string, unknown>) => void,
): () => void {
  return client.subscribe(() => {
    const id = client.get().activeSessionId;
    if (id === undefined || !known.has(id)) return;
    const entries = planOf(client.get().entities.activity[id]?.todos ?? []);
    const key = JSON.stringify(entries);
    if (sent.get(id) === key || (entries.length === 0 && !sent.has(id))) return;
    sent.set(id, key);
    update(id, { sessionUpdate: "plan", entries });
  });
}
