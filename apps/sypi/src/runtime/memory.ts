import type { ControlResult } from "./control.ts";

/** One thing the agent remembers, with where it came from. */
export interface MemoryItem {
  readonly id: string;
  readonly text: string;
  /** What supplied it (a package or a person), as the label it was stored with. */
  readonly source: string;
  /** When it was learned, in ms since the epoch; absent when the runtime does not record it. */
  readonly learnedAt?: number;
  /** Where it was learned: the session, workspace or run; absent when not recorded. */
  readonly where?: string;
}

export type MemoryListing =
  | { readonly ok: true; readonly items: readonly MemoryItem[] }
  | { readonly ok: false; readonly reason: string };

/** What the Memory panel asks of the runtime. */
export interface MemorySource {
  list(): Promise<MemoryListing>;
  /** Replace the text of `id`; the provenance stays. */
  update(id: string, text: string): Promise<ControlResult>;
  forget(id: string): Promise<ControlResult>;
}

const UNAVAILABLE = "this runtime does not expose its memory";

/** For a runtime without memory access: every call says so. */
export function unavailableMemory(): MemorySource {
  return {
    list: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
    update: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
    forget: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
  };
}

/** Memory held in this process, for the scripted fixture and tests. */
export function inMemoryMemory(initial: readonly MemoryItem[] = []): MemorySource {
  let items = [...initial];
  const missing: ControlResult = { ok: false, reason: "that memory no longer exists" };
  return {
    list: () => Promise.resolve({ ok: true, items }),
    update(id, text) {
      if (!items.some((item) => item.id === id)) return Promise.resolve(missing);
      items = items.map((item) => (item.id === id ? { ...item, text } : item));
      return Promise.resolve({ ok: true });
    },
    forget(id) {
      if (!items.some((item) => item.id === id)) return Promise.resolve(missing);
      items = items.filter((item) => item.id !== id);
      return Promise.resolve({ ok: true });
    },
  };
}
