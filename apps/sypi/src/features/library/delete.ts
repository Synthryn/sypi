import type { LibraryConfig } from "../../config/domains/library.ts";
import type { LibraryControl, LibrarySession } from "../../runtime/control.ts";
import type { Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";
import type { Library, LibraryState } from "./types.ts";

export function createDeletion(deps: {
  readonly state: Store<LibraryState>;
  readonly config: () => LibraryConfig;
  readonly control: () => LibraryControl | undefined;
  /** The session being served: it is never deleted. */
  readonly active?: (() => string | undefined) | undefined;
  /** Changes on every open and close, so a deletion that outlives the page stops. */
  readonly epoch: () => number;
  readonly visible: () => readonly LibrarySession[];
  readonly targets: () => readonly LibrarySession[];
  readonly reselect: () => void;
}): Pick<Library, "requestDelete" | "requestDeleteAll" | "confirmDelete" | "cancelDelete"> {
  const { state } = deps;
  const titleOf = (session: LibrarySession): string => session.title ?? deps.config().untitled;
  const patch = (next: Partial<LibraryState>): void => state.set((s) => ({ ...s, ...next }));

  /** Deletes the sessions of the pending deletion one by one; a refused one stays listed with its reason. */
  async function confirmDelete(): Promise<void> {
    const pending = state.get().deleting;
    const remove = deps.control()?.remove;
    patch({ deleting: undefined });
    if (pending === undefined || remove === undefined) return;
    const mine = deps.epoch();
    const gone = new Set<string>();
    const failed: { id: string; reason: string }[] = [];
    const notes = new Set<string>();
    for (const id of pending.ids) {
      if (mine !== deps.epoch()) return;
      const result = await remove({ id });
      if (result.ok) {
        gone.add(id);
        if (result.note !== undefined) notes.add(result.note);
      } else failed.push({ id, reason: result.reason });
    }
    if (mine !== deps.epoch()) return;
    const first = failed[0];
    const shown = state.get().sessions.find((s) => s.id === first?.id);
    state.set((s) => ({
      ...s,
      sessions: s.sessions.filter((item) => !gone.has(item.id)),
      marked: new Set([...s.marked].filter((id) => !gone.has(id))),
      // A failure must not hide that another deleted session's text is still on disk.
      notice:
        [
          first === undefined
            ? undefined
            : pending.ids.length === 1
              ? first.reason
              : `${fill(deps.config().deleteResult, { done: gone.size, failed: failed.length })}  ${
                  shown === undefined ? "" : titleOf(shown)
                }: ${first.reason}`,
          ...notes,
        ]
          .filter((part) => part !== undefined)
          .join("  ") || undefined,
    }));
    deps.reselect();
  }

  function allowed(): boolean {
    const ui = deps.config();
    if (!ui.allowDelete || state.get().deleting !== undefined) return false;
    if (deps.control()?.remove !== undefined) return true;
    patch({ notice: ui.deleteUnavailable });
    return false;
  }

  return {
    async requestDelete() {
      if (!allowed()) return;
      const ui = deps.config();
      const chosen = deps.targets();
      const active = deps.active?.();
      const ids = chosen.filter((s) => s.id !== active).map((s) => s.id);
      const open = chosen.find((s) => s.id === active);
      if (ids.length === 0) {
        if (open !== undefined) patch({ notice: fill(ui.deleteActive, { title: titleOf(open) }) });
        return;
      }
      patch({ deleting: { ids, all: false }, notice: undefined });
      if (!ui.confirmDelete) await confirmDelete();
    },
    requestDeleteAll() {
      if (!allowed()) return;
      const active = deps.active?.();
      const ids = deps
        .visible()
        .filter((s) => !s.pinned && s.id !== active)
        .map((s) => s.id);
      if (ids.length === 0) patch({ notice: deps.config().deleteNothing });
      else patch({ deleting: { ids, all: true }, notice: undefined });
    },
    confirmDelete,
    cancelDelete: () => patch({ deleting: undefined }),
  };
}
