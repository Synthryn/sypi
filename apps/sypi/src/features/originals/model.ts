import type { SypiConfig } from "../../config/schema.ts";
import type { CaptureNote, OriginalRef, OriginalsControl } from "../../runtime/originals.ts";
import { createStore, type Store } from "../../state/create-store.ts";

/** What the line under the title says; the view words it from the settings. */
export type OriginalMessage =
  | "idle"
  | "loading"
  | "stored"
  | "storedPartial"
  | "window"
  | "expired"
  | "unavailable"
  | "failed"
  | "unsupported"
  | "pinned"
  | "unpinned"
  | "pinExpired"
  | "retentionSaved"
  | "retentionConflict"
  | "retentionInvalid";

export interface OriginalState {
  readonly open: boolean;
  readonly ref: OriginalRef | undefined;
  readonly message: OriginalMessage;
  /** The displayed bytes; empty while nothing readable is shown. */
  readonly text: string;
  /** Set when a byte window ended inside a character and `text` is the window's base64. */
  readonly split: boolean;
  /** The displayed byte window of a partial original; `undefined` for a whole one. */
  readonly window:
    | { readonly start: number; readonly end: number; readonly total: number }
    | undefined;
  readonly capture: CaptureNote | undefined;
  /** `undefined` while it is not known (nothing read, or the runtime could not say). */
  readonly pinned: boolean | undefined;
  readonly retention: { readonly revision: number; readonly days: number } | undefined;
  /** Digits being typed as the new retention; `undefined` while not editing. */
  readonly draft: string | undefined;
  readonly busy: boolean;
  /** First displayed row of `text`. */
  readonly scroll: number;
  /** Show the stored JSON as it is instead of cards. */
  readonly raw: boolean;
  /** Show the runtime's ids and grants among the request rows. */
  readonly details: boolean;
}

const CLOSED: OriginalState = {
  open: false,
  ref: undefined,
  message: "idle",
  text: "",
  split: false,
  window: undefined,
  capture: undefined,
  pinned: undefined,
  retention: undefined,
  draft: undefined,
  busy: false,
  scroll: 0,
  raw: false,
  details: false,
};

/** The original output page: stored bytes only. Nothing here runs the tool again. */
export interface Originals {
  readonly state: Store<OriginalState>;
  dispose(): void;
  /** Opens `ref` and reads it; a read still pending for another reference is dropped. */
  open(ref: OriginalRef): Promise<void>;
  close(): void;
  /** The byte window before or after the displayed one. */
  move(direction: -1 | 1): Promise<void>;
  /** Pins or unpins the displayed original. */
  togglePin(): Promise<void>;
  startRetention(): void;
  setDraft(draft: string): void;
  cancelRetention(): void;
  saveRetention(): Promise<void>;
  scroll(delta: number, max: number): void;
  toggleRaw(): void;
  toggleDetails(): void;
}

export function createOriginals(deps: {
  readonly control: () => OriginalsControl | undefined;
  readonly config: Store<SypiConfig>;
}): Originals {
  const state = createStore<OriginalState>(CLOSED);
  let epoch = 0;
  const patch = (change: Partial<OriginalState>): void => state.set((s) => ({ ...s, ...change }));
  /** Applies `done` only while the page still shows what was asked; `busy` ends then too. */
  async function guarded<T>(
    read: () => Promise<T>,
    done: (value: T) => void,
    failed: () => void = () => patch({ message: "failed", text: "", window: undefined }),
  ): Promise<void> {
    const asked = epoch;
    patch({ busy: true });
    try {
      const value = await read();
      if (asked === epoch) done(value);
    } catch {
      if (asked === epoch) failed();
    } finally {
      if (asked === epoch) patch({ busy: false });
    }
  }
  const unreadable = (status: "expired" | "unavailable", capture: CaptureNote | undefined) =>
    patch({
      message: status,
      text: "",
      split: false,
      window: undefined,
      pinned: undefined,
      ...(capture === undefined ? {} : { capture }),
    });
  const self: Originals = {
    state,
    dispose() {
      epoch++;
    },
    async open(ref) {
      epoch++;
      const control = deps.control();
      state.set({
        ...CLOSED,
        open: true,
        ref,
        message: control === undefined ? "unsupported" : "loading",
      });
      if (control === undefined) return;
      await guarded(
        async () => ({ original: await control.read(ref), retention: await control.retention() }),
        ({ original, retention }) => {
          if (original.status !== "available") {
            unreadable(original.status, original.capture);
            patch({ retention });
            return;
          }
          const bytes = Buffer.byteLength(original.text, "utf8");
          patch({
            message: original.truncated ? "window" : "stored",
            text: original.text,
            window: original.truncated
              ? { start: 0, end: bytes, total: original.totalBytes }
              : undefined,
            capture: original.capture,
            pinned: original.pinned,
            retention,
          });
        },
      );
    },
    close() {
      epoch++;
      state.set(CLOSED);
    },
    async move(direction) {
      const control = deps.control();
      const { ref, window, busy } = state.get();
      if (control === undefined || ref === undefined || window === undefined || busy) return;
      const size = deps.config.get().originals.windowBytes;
      const start = direction === 1 ? window.end : Math.max(0, window.start - size);
      if (start >= window.total || (direction === -1 && window.start === 0)) return;
      await guarded(
        () => control.window(ref, start, Math.min(size, window.total - start)),
        (value) => {
          if (value.status !== "available") {
            unreadable(value.status, value.capture);
            return;
          }
          patch({
            message: "window",
            text: value.text ?? value.base64,
            split: value.text === undefined,
            window: { ...window, start, end: start + value.byteLength },
            scroll: 0,
            ...(value.capture === undefined ? {} : { capture: value.capture }),
          });
        },
      );
    },
    async togglePin() {
      const control = deps.control();
      const { ref, pinned, busy } = state.get();
      if (control === undefined || ref === undefined || pinned === undefined || busy) return;
      await guarded(
        () => control.pin(ref, !pinned),
        (outcome) => {
          if (outcome === "pinned" || outcome === "unpinned") {
            patch({ pinned: outcome === "pinned", message: outcome });
          } else {
            patch({
              pinned: undefined,
              text: "",
              window: undefined,
              message: outcome === "expired" ? "pinExpired" : "unavailable",
            });
          }
        },
      );
    },
    startRetention() {
      const { retention } = state.get();
      if (retention !== undefined) patch({ draft: String(retention.days) });
    },
    setDraft(draft) {
      patch({ draft: draft.replaceAll(/\D/gu, "") });
    },
    cancelRetention() {
      patch({ draft: undefined });
    },
    async saveRetention() {
      const control = deps.control();
      const { retention, draft, busy } = state.get();
      if (control === undefined || retention === undefined || draft === undefined || busy) return;
      const days = Number(draft);
      if (!Number.isSafeInteger(days) || days < 1) {
        patch({ message: "retentionInvalid" });
        return;
      }
      await guarded(
        () => control.setRetention(retention.revision, days),
        (saved) =>
          patch({
            retention: { revision: saved.revision, days: saved.days },
            draft: undefined,
            message: saved.status === "updated" ? "retentionSaved" : "retentionConflict",
          }),
        () => patch({ message: "failed" }),
      );
    },
    toggleRaw() {
      patch({ raw: !state.get().raw });
    },
    toggleDetails() {
      patch({ details: !state.get().details });
    },
    scroll(delta, max) {
      patch({ scroll: Math.min(Math.max(0, state.get().scroll + delta), Math.max(0, max)) });
    },
  };
  return self;
}
