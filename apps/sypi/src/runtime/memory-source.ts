import type {
  PublicParams,
  PublicView,
} from "../../../../packages/protocol/src/public-session-methods.ts";
import type { ControlResult } from "./control.ts";
import type { MemoryItem, MemorySource, PendingReflection } from "./memory.ts";
import { nextMemoryPage, parseMemoryPanel, parsePendingReflection } from "./memory-panel.ts";

/** The most panel pages read for one memory list; a package that keeps naming a next page stops here. */
const MAX_MEMORY_PAGES = 200;

type CommandArguments = PublicParams<"client.command.invoke">["arguments"];

/** What the memory source needs of the plugin surface: the memory-store provider and the plumbing to ask it. */
export interface MemoryPlumbing {
  /** An installed package fills the memory role. */
  readonly installed: () => boolean;
  /** The package filling the role, its listing command and the panel it publishes. */
  readonly role: () => { readonly pkg: string; readonly command: string; readonly view: string };
  readonly invoke: (pkg: string, name: string, args: CommandArguments) => Promise<ControlResult>;
  readonly latestView: (pkg: string, viewId: string) => PublicView | undefined;
  readonly revisionOf: (pkg: string, viewId: string) => string | undefined;
  /** True once `done` holds after a change, false when the package stays silent. */
  readonly answered: (done: () => boolean) => Promise<boolean>;
}

/** Memory through the memory-store package's own commands and published panel. */
export function createMemorySource(io: MemoryPlumbing): MemorySource {
  /** One panel page after `after` (the first when `undefined`): its records and the next cursor. */
  const page = async (
    after: string | undefined,
  ): Promise<
    | {
        readonly ok: true;
        readonly items: MemoryItem[];
        readonly next: string | undefined;
        readonly pending: PendingReflection | undefined;
      }
    | { readonly ok: false; readonly reason: string }
  > => {
    const role = io.role();
    const before = io.revisionOf(role.pkg, role.view);
    const asked = await io.invoke(role.pkg, role.command, after === undefined ? null : { after });
    if (!asked.ok) return asked;
    const view = (await io.answered(() => io.revisionOf(role.pkg, role.view) !== before))
      ? io.latestView(role.pkg, role.view)
      : undefined;
    return view === undefined
      ? { ok: false, reason: "the memory package did not answer" }
      : {
          ok: true,
          items: parseMemoryPanel(view.root),
          next: nextMemoryPage(view.root),
          pending: parsePendingReflection(view.root),
        };
  };
  const list: MemorySource["list"] = async () => {
    if (!io.installed())
      return { ok: false, reason: "no memory package is installed", missing: true };
    const items: MemoryItem[] = [];
    let after: string | undefined;
    let pending: PendingReflection | undefined;
    for (let pages = 0; pages < MAX_MEMORY_PAGES; pages++) {
      const next = await page(after);
      if (!next.ok) return next;
      items.push(...next.items);
      pending ??= next.pending;
      if (next.next === undefined) return { ok: true, items, ...(pending ? { pending } : {}) };
      if (next.next === after) break;
      after = next.next;
    }
    return { ok: false, reason: "the memory package kept naming another page" };
  };
  /** Runs a change, then reads the list back: the package acknowledges commands, it does not report them. */
  const change = async (
    name: string,
    args: CommandArguments,
    holds: (listing: { items: readonly MemoryItem[]; pending?: PendingReflection }) => boolean,
    refusal: string,
  ): Promise<ControlResult> => {
    const result = await io.invoke(io.role().pkg, name, args);
    if (!result.ok) return result;
    const listing = await list();
    if (!listing.ok) return listing;
    return holds(listing) ? { ok: true } : { ok: false, reason: refusal };
  };
  return {
    list,
    update: (id, text) =>
      change(
        "memory-update",
        { id, text },
        ({ items }) => items.some((item) => item.id === id && item.text === text),
        "the memory package did not change that memory",
      ),
    forget: (id) =>
      change(
        "memory-delete",
        { text: id },
        ({ items }) => items.every((item) => item.id !== id),
        "the memory package did not delete that memory",
      ),
    approveReflection: (id) =>
      change(
        "memory-reflect-apply",
        { text: id },
        ({ items }) => items.some((item) => item.id === id),
        "that summary was not saved; another one may have taken its place since it was shown",
      ),
    discardReflection: () =>
      change(
        "memory-reflect-discard",
        null,
        ({ pending }) => pending === undefined,
        "the memory package did not discard that summary",
      ),
  };
}
