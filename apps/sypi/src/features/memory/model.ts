import type { MemoryConfig } from "../../config/domains/memory.ts";
import type { MemoryItem, MemorySource, PendingReflection } from "../../runtime/memory.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { clockText, type ClockFormat } from "../../text/clock.ts";
import { dayKey } from "../ledger/ledger.ts";
import { fill } from "../../text/template.ts";

interface MemoryState {
  readonly open: boolean;
  readonly status: "idle" | "loading" | "ready" | "failed";
  readonly items: readonly MemoryItem[];
  /** A summary the reflection model proposed, waiting for approval. */
  readonly pending: PendingReflection | undefined;
  /** The runtime's reason when the last list, edit or forget failed. */
  readonly error: string | undefined;
  /** No installed package fills the memory role. */
  readonly missing: boolean;
  readonly query: string;
  readonly editing: { readonly id: string; readonly text: string } | undefined;
  /** The memory whose forgetting waits for a yes. */
  readonly confirming: string | undefined;
}

const CLOSED: MemoryState = {
  open: false,
  status: "idle",
  items: [],
  pending: undefined,
  error: undefined,
  missing: false,
  query: "",
  editing: undefined,
  confirming: undefined,
};

/** The memories whose text, source or place contain `query`, ignoring case; all of them for a blank one. */
export function filterMemories(items: readonly MemoryItem[], query: string): readonly MemoryItem[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return items;
  return items.filter((item) =>
    [item.text, item.source, item.where ?? ""].some((part) => part.toLowerCase().includes(needle)),
  );
}

const UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

/** `learnedAt` as the setting asks: relative to `now` ("2 hours ago") or a local date and `clock` time. */
export function whenText(
  learnedAt: number,
  now: number,
  mode: MemoryConfig["whenFormat"],
  clock: ClockFormat,
): string {
  if (mode === "absolute") return `${dayKey(learnedAt, false)} ${clockText(learnedAt, clock)}`;
  const format = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  const elapsed = learnedAt - now;
  const [unit, size] = UNITS.find(([, ms]) => Math.abs(elapsed) >= ms) ?? ["minute", 60_000];
  return format.format(Math.round(elapsed / size), unit);
}

/** A session id is a UUID; its first group is enough to tell sessions apart in a one-line caption. */
const shortSession = (where: string): string =>
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(where) ? where.slice(0, 8) : where;

/** The provenance line: source, when and where, each only when the runtime knows it. */
export function provenance(
  item: MemoryItem,
  config: MemoryConfig,
  now: number,
  clock: ClockFormat,
): string {
  const parts = [
    item.source === "" ? "" : fill(config.sourceLabel, { source: item.source }),
    item.learnedAt === undefined
      ? ""
      : fill(config.whenLabel, { when: whenText(item.learnedAt, now, config.whenFormat, clock) }),
    item.where === undefined || item.where === ""
      ? ""
      : fill(config.whereLabel, { where: shortSession(item.where) }),
  ];
  return parts.filter((part) => part !== "").join(config.separator);
}

export interface Memory {
  readonly state: Store<MemoryState>;
  readonly open: () => Promise<void>;
  readonly close: () => void;
  readonly setQuery: (query: string) => void;
  readonly startEdit: (id: string) => void;
  readonly setEditText: (text: string) => void;
  readonly cancelEdit: () => void;
  readonly saveEdit: () => Promise<void>;
  /** Forgets `id`, after a yes when `confirmForget` is on. */
  readonly forget: (id: string) => Promise<void>;
  readonly cancelForget: () => void;
  /** Saves the proposed summary `id`, the one that was shown; any other is refused. */
  readonly approveReflection: (id: string) => Promise<void>;
  readonly discardReflection: () => Promise<void>;
}

/** The Memory panel's state over the runtime's memory: every change goes to the runtime, then the list is read again. */
export function createMemory(source: MemorySource, config: () => MemoryConfig): Memory {
  const state = createStore<MemoryState>(CLOSED);
  const patch = (next: Partial<MemoryState>): void => state.set((s) => ({ ...s, ...next }));
  const refresh = async (): Promise<void> => {
    const listing = await source.list();
    if (!state.get().open) return;
    patch(
      listing.ok
        ? {
            status: "ready",
            items: listing.items,
            pending: listing.pending,
            error: undefined,
            missing: false,
          }
        : {
            status: "failed",
            items: [],
            pending: undefined,
            error: listing.reason,
            missing: listing.missing === true,
          },
    );
  };
  const change = async (done: Promise<{ ok: boolean; reason?: string }>): Promise<void> => {
    const result = await done;
    if (result.ok) {
      patch({ editing: undefined, confirming: undefined, error: undefined });
      await refresh();
    } else patch({ error: result.reason ?? "the runtime refused" });
  };
  return {
    state,
    async open() {
      state.set({ ...CLOSED, open: true, status: "loading" });
      await refresh();
    },
    close: () => state.set(CLOSED),
    setQuery: (query) => patch({ query: query.replaceAll("\n", "") }),
    startEdit(id) {
      const item = state.get().items.find((candidate) => candidate.id === id);
      if (item !== undefined) patch({ editing: { id, text: item.text }, confirming: undefined });
    },
    setEditText(text) {
      const { editing } = state.get();
      if (editing !== undefined) patch({ editing: { ...editing, text } });
    },
    cancelEdit: () => patch({ editing: undefined }),
    async saveEdit() {
      const { editing } = state.get();
      if (editing !== undefined) await change(source.update(editing.id, editing.text));
    },
    async forget(id) {
      if (config().confirmForget && state.get().confirming !== id) {
        patch({ confirming: id, editing: undefined });
        return;
      }
      await change(source.forget(id));
    },
    cancelForget: () => patch({ confirming: undefined }),
    async approveReflection(id) {
      const result = await source.approveReflection(id);
      // Refused, another summary may wait: it is listed, unread, beside the reason.
      await refresh();
      if (!result.ok && state.get().open) patch({ error: result.reason });
    },
    discardReflection: () => change(source.discardReflection()),
  };
}
