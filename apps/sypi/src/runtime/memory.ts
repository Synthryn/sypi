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

/** A consolidated summary the reflection model proposed; nothing is saved until it is approved. */
export interface PendingReflection {
  readonly id: string;
  readonly text: string;
  /** The ids of the memories it consolidates. */
  readonly sources: readonly string[];
}

type MemoryListing =
  | {
      readonly ok: true;
      readonly items: readonly MemoryItem[];
      readonly pending?: PendingReflection;
    }
  | {
      readonly ok: false;
      readonly reason: string;
      /** No installed package fills the memory role: an empty state, not a failure. */
      readonly missing?: true;
    };

/** What the Memory panel asks of the runtime. */
export interface MemorySource {
  list(): Promise<MemoryListing>;
  /** Replace the text of `id`; the provenance stays. */
  update(id: string, text: string): Promise<ControlResult>;
  forget(id: string): Promise<ControlResult>;
  /** Save the pending reflection `id` as a memory; refused when another one waits by now. */
  approveReflection(id: string): Promise<ControlResult>;
  /** Drop the pending reflection without saving it. */
  discardReflection(): Promise<ControlResult>;
}

const UNAVAILABLE = "this runtime does not expose its memory";

/** For a runtime without memory access: every call says so. */
export function unavailableMemory(): MemorySource {
  return {
    list: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
    update: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
    forget: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
    approveReflection: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
    discardReflection: () => Promise.resolve({ ok: false, reason: UNAVAILABLE }),
  };
}

/** Memory held in this process, for the scripted fixture and tests. */
export function inMemoryMemory(
  initial: readonly MemoryItem[] = [],
  proposed?: PendingReflection,
): MemorySource {
  let items = [...initial];
  let pending = proposed;
  const missing: ControlResult = { ok: false, reason: "that memory no longer exists" };
  return {
    list: () => Promise.resolve({ ok: true, items, ...(pending ? { pending } : {}) }),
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
    approveReflection(id) {
      if (pending?.id !== id)
        return Promise.resolve({ ok: false, reason: "that summary is no longer waiting" });
      items = [...items, { id: pending.id, text: pending.text, source: "reflection" }];
      pending = undefined;
      return Promise.resolve({ ok: true });
    },
    discardReflection() {
      pending = undefined;
      return Promise.resolve({ ok: true });
    },
  };
}
