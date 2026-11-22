import type { LibraryConfig } from "../../config/domains/library.ts";
import type {
  ControlResult,
  LibrarySession,
  Paged,
  RecordedControl,
} from "../../runtime/control.ts";
import { fill } from "../session-commands/model.ts";
import { admissionItem, emptyView, hitItem, type SavedItem, type SavedView } from "./recorded.ts";

const NONE = "this runtime keeps no saved admissions";
const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What the saved views need of the library around them. */
export interface SavedContext {
  readonly view: () => SavedView | undefined;
  readonly set: (view: SavedView | undefined) => void;
  readonly recorded: () => RecordedControl | undefined;
  readonly config: () => LibraryConfig;
  readonly sessions: () => readonly LibrarySession[];
  readonly selectedSession: () => LibrarySession | undefined;
  /** Shows one admission's stored messages in place of the live transcript. */
  readonly show: (item: SavedItem, title: string) => Promise<ControlResult>;
}

/**
 * The saved admission browser and saved-message search of the library. Reads are guarded by a
 * ticket: an answer that arrives after the view changed or closed is dropped, and nothing here
 * submits work.
 */
export function createSaved(ctx: SavedContext) {
  let ticket = 0;
  const patch = (change: Partial<SavedView>): void => {
    const view = ctx.view();
    if (view !== undefined) ctx.set({ ...view, ...change });
  };
  const append = (
    view: SavedView,
    page: Paged<unknown>,
    items: readonly SavedItem[],
    replace: boolean,
  ): void => {
    ctx.set({
      ...view,
      status: "ready",
      items: replace ? items : [...view.items, ...items],
      selected: replace ? 0 : view.selected,
      next: page.next,
      notice: undefined,
    });
  };

  /** Reads one page of the current view's list; `cursor` continues it, else it starts over. */
  async function read(cursor: string | undefined): Promise<void> {
    const view = ctx.view();
    const recorded = ctx.recorded();
    if (view === undefined) return;
    if (recorded === undefined) {
      patch({ status: "failed", notice: NONE });
      return;
    }
    const mine = ++ticket;
    const ui = ctx.config();
    try {
      if (view.kind === "admissions") {
        const page = await recorded.admissions(view.sessionId, cursor);
        const current = ctx.view();
        if (mine !== ticket || current === undefined) return;
        append(
          current,
          page,
          page.items.map((row) => admissionItem(view.sessionId, row, ui)),
          cursor === undefined,
        );
      } else {
        const query = view.query;
        if (query.trim() === "") {
          patch({ items: [], next: undefined, selected: 0, notice: undefined });
          return;
        }
        const page = await recorded.search(query, cursor);
        const current = ctx.view();
        if (mine !== ticket || current === undefined || current.query !== query) return;
        append(
          current,
          page,
          page.items.map((hit) => hitItem(hit, ctx.sessions(), ui)),
          cursor === undefined,
        );
      }
    } catch (error) {
      if (mine === ticket) patch({ status: "failed", notice: reason(error) });
    }
  }

  const current = (): SavedItem | undefined => {
    const view = ctx.view();
    return view?.items[view.selected];
  };

  return {
    /** Lists the saved admissions of the selected session. */
    async admissions(): Promise<void> {
      const session = ctx.selectedSession();
      if (session === undefined) return;
      ctx.set(emptyView("admissions", session.id, session.title ?? ctx.config().untitled));
      await read(undefined);
    },
    /** Starts the saved-message search with an empty query. */
    startSearch(): void {
      ticket++;
      ctx.set(emptyView("messages", "", ""));
    },
    /** The search words changed; shows what matches them. */
    async setQuery(query: string): Promise<void> {
      patch({ query, status: "ready", notice: undefined });
      ticket++;
      await read(undefined);
    },
    /** Moves the selection; past the last item it reads the next page when there is one. */
    async move(delta: number): Promise<void> {
      const view = ctx.view();
      if (view === undefined || view.items.length === 0) return;
      const target = view.selected + delta;
      if (target >= view.items.length && view.next !== undefined) {
        const from = view.items.length;
        await read(view.next);
        patch({ selected: Math.min(from, (ctx.view()?.items.length ?? 1) - 1) });
        return;
      }
      patch({ selected: Math.min(view.items.length - 1, Math.max(0, target)) });
    },
    /** Reads the next page, selecting its first item. */
    async more(): Promise<void> {
      const view = ctx.view();
      if (view?.next === undefined) return;
      const from = view.items.length;
      await read(view.next);
      patch({ selected: Math.min(from, (ctx.view()?.items.length ?? 1) - 1) });
    },
    /** Shows the metadata of the selected admission, reading it once; again hides it. */
    async preview(): Promise<void> {
      const view = ctx.view();
      const item = current();
      const recorded = ctx.recorded();
      if (view === undefined || item === undefined || recorded === undefined) return;
      if (view.previewing === item.submissionId) {
        patch({ previewing: undefined });
        return;
      }
      if (item.submissionId in view.previews) {
        patch({ previewing: item.submissionId });
        return;
      }
      try {
        const lines = (await recorded.preview(item.submissionId)) ?? null;
        const now = ctx.view();
        if (now === undefined) return;
        ctx.set({
          ...now,
          previews: { ...now.previews, [item.submissionId]: lines },
          previewing: item.submissionId,
          notice: undefined,
        });
      } catch (error) {
        patch({ notice: reason(error) });
      }
    },
    /** Opens the selected item's admission; the library closes when it opened. */
    async open(): Promise<ControlResult> {
      const item = current();
      const view = ctx.view();
      if (item === undefined || view === undefined) return { ok: false, reason: "" };
      const named = ctx.sessions().find((session) => session.id === item.sessionId)?.title;
      const result = await ctx.show(item, named ?? view.title);
      if (!result.ok) patch({ notice: result.reason });
      return result;
    },
    item: current,
    /** Leaves the saved view; a read still on its way is dropped. */
    close(): void {
      ticket++;
      ctx.set(undefined);
    },
    heading(): string {
      const view = ctx.view();
      const ui = ctx.config();
      if (view === undefined) return "";
      return view.kind === "admissions"
        ? fill(ui.admissionsTitle, { title: view.title })
        : ui.searchTitle;
    },
  };
}
