import type { InstructionPreview, InstructionPreviewControl } from "../../runtime/instructions.ts";
import type { AppStore } from "../../state/app-state.ts";
import { createStore, type Store } from "../../state/create-store.ts";

export interface InstructionsState {
  readonly open: boolean;
  readonly read: "loading" | "ready" | "unavailable" | "refused" | "unsupported";
  readonly preview: Extract<InstructionPreview, { status: "ready" }> | undefined;
  /** First displayed row of the composed text. */
  readonly scroll: number;
}

const CLOSED: InstructionsState = { open: false, read: "loading", preview: undefined, scroll: 0 };

/** The preview of the instructions the next admission would compose. */
export interface Instructions {
  readonly state: Store<InstructionsState>;
  dispose(): void;
  /** Opens the page and reads the preview. */
  open(): Promise<void>;
  refresh(): Promise<void>;
  close(): void;
  scroll(delta: number, max: number): void;
}

/**
 * Reading is the user's explicit act (opening or refreshing). A switch of profile or workspace
 * while open drops the answer in flight and reads the next one; losing the runtime closes the page.
 */
export function createInstructions(deps: {
  readonly control: () => InstructionPreviewControl | undefined;
  readonly app: AppStore;
}): Instructions {
  const state = createStore<InstructionsState>(CLOSED);
  let epoch = 0;
  let watching = deps.app.get().runtime;
  const self: Instructions = {
    state,
    dispose() {
      epoch++;
      stop();
    },
    async open() {
      state.set({ ...CLOSED, open: true });
      await self.refresh();
    },
    async refresh() {
      const control = deps.control();
      const asked = ++epoch;
      if (control === undefined) {
        state.set({ ...CLOSED, open: true, read: "unsupported" });
        return;
      }
      state.set((s) => ({ ...s, read: "loading", preview: undefined, scroll: 0 }));
      let result: InstructionPreview | undefined;
      try {
        result = await control();
      } catch {
        result = undefined;
      }
      if (asked !== epoch) return;
      state.set((s) =>
        result === undefined
          ? { ...s, read: "refused" }
          : result.status === "ready"
            ? { ...s, read: "ready", preview: result }
            : { ...s, read: "unavailable" },
      );
    },
    close() {
      epoch++;
      state.set(CLOSED);
    },
    scroll(delta, max) {
      state.set((s) => ({
        ...s,
        scroll: Math.min(Math.max(0, s.scroll + delta), Math.max(0, max)),
      }));
    },
  };
  const stop = deps.app.subscribe(() => {
    const runtime = deps.app.get().runtime;
    const before = watching;
    watching = runtime;
    if (!state.get().open || runtime === before) return;
    if (runtime === undefined) self.close();
    else if (runtime.profile !== before?.profile || runtime.workspace !== before?.workspace) {
      void self.refresh();
    }
  });
  return self;
}
