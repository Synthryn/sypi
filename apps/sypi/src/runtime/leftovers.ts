import type { ClientStore } from "../state/client-store.ts";
import { createStore, type Store } from "../state/create-store.ts";
import { postNotice } from "../state/notice.ts";
import { failure, methodMissing, type ControlResult } from "./control.ts";

/** An isolated child's worktree that a crashed runtime left holding changes nobody settled. */
export interface LeftoverView {
  readonly id: string;
  readonly branch: string;
  readonly files: readonly string[];
  readonly stat: string;
}

/** The leftovers the runtime kept, and the two ways to settle one. */
export interface LeftoverSource {
  readonly items: Store<readonly LeftoverView[]>;
  settle(id: string, action: "apply" | "discard"): Promise<ControlResult>;
}

export type LeftoverCall = (
  method: "client.worktrees.settle",
  params: { readonly id: string; readonly action: "apply" | "discard" },
) => Promise<ControlResult>;

const NOT_CONNECTED: ControlResult = { ok: false, reason: "no runtime is connected" };

export function createLeftoverSource(call?: LeftoverCall): LeftoverSource {
  const items = createStore<readonly LeftoverView[]>([]);
  return {
    items,
    settle: async (id, action) => {
      const result = (await call?.("client.worktrees.settle", { id, action })) ?? NOT_CONNECTED;
      if (result.ok) items.set(items.get().filter((item) => item.id !== id));
      return result;
    },
  };
}

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === "string")
    ? (value as string[])
    : undefined;

/** Reads what the runtime kept. */
async function loadLeftovers(
  source: LeftoverSource,
  read: () => Promise<unknown>,
  client: ClientStore,
): Promise<void> {
  try {
    const state = await read();
    const list: unknown =
      typeof state === "object" && state !== null
        ? (state as Record<string, unknown>)["leftovers"]
        : undefined;
    if (!Array.isArray(list)) return;
    const views: LeftoverView[] = [];
    for (const entry of list as unknown[]) {
      const row =
        typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : {};
      const files = strings(row["files"]);
      if (typeof row["id"] === "string" && typeof row["branch"] === "string" && files)
        views.push({
          id: row["id"],
          branch: row["branch"],
          files,
          stat: typeof row["stat"] === "string" ? row["stat"] : "",
        });
    }
    source.items.set(views);
  } catch (error) {
    // A runtime without the sweep keeps nothing; any other failure is told, not shown as no leftovers.
    if (!methodMissing(error))
      postNotice(client, `Could not read leftover worktrees: ${failure(error).reason}`);
  }
}

/** The source for a connected runtime: it starts empty and fills once the runtime's sweep has answered. */
export function peerLeftovers(
  call: LeftoverCall,
  request: (
    method: "client.worktrees.leftovers",
    params: Record<string, never>,
  ) => Promise<unknown>,
  client: ClientStore,
): LeftoverSource {
  const source = createLeftoverSource(call);
  void loadLeftovers(source, () => request("client.worktrees.leftovers", {}), client);
  return source;
}
