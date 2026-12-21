import { watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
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

/** Top-level names rule files live under; their change re-reads an open preview. */
const RULE_NAME =
  /^(AGENTS|CLAUDE|GEMINI|copilot-instructions)\.md$|^\.(cursorrules|windsurfrules|clinerules|cursor|github)$/u;
const RULE_FOLDERS = [".cursor/rules", ".github", ".clinerules"];
const SETTLE_MS = 150;

const CLOSED: InstructionsState = { open: false, read: "loading", preview: undefined, scroll: 0 };

/** The preview of the instructions the next admission would compose. */
export interface Instructions {
  readonly state: Store<InstructionsState>;
  dispose(): void;
  /** Opens the page and reads the preview. */
  open(): Promise<void>;
  /** `quiet` keeps what is shown (and its scroll) until the new read replaces it. */
  refresh(quiet?: boolean): Promise<void>;
  /** Starts or stops following the rule files after `reload.auto` changed. */
  rewatch(): void;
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
  /** Whether a change on disk re-reads an open preview (`reload.auto`). */
  readonly auto: () => boolean;
}): Instructions {
  const state = createStore<InstructionsState>(CLOSED);
  let epoch = 0;
  let watching = deps.app.get().runtime;
  let watchers: FSWatcher[] = [];
  let pending: ReturnType<typeof setTimeout> | undefined;
  const unwatch = (): void => {
    for (const watcher of watchers) watcher.close();
    watchers = [];
    clearTimeout(pending);
    pending = undefined;
  };
  /** The workspace's rule files change on disk: read again once the writes settle. */
  const follow = (): void => {
    unwatch();
    const root = deps.app.get().runtime?.workspace;
    if (root === undefined || !deps.auto()) return;
    const changed = (): void => {
      pending ??= setTimeout(() => {
        pending = undefined;
        if (state.get().open) void self.refresh(true);
      }, SETTLE_MS);
    };
    // Names are filtered at the root; inside a rule folder any change counts.
    for (const folder of ["", ...RULE_FOLDERS]) {
      try {
        watchers.push(
          watch(join(root, folder), { persistent: false }, (_event, name) => {
            if (folder !== "" || name === null || RULE_NAME.test(name)) changed();
          }).on("error", () => undefined),
        );
      } catch {
        // A folder that does not exist yet is picked up by the next open.
      }
    }
  };
  const self: Instructions = {
    state,
    dispose() {
      epoch++;
      unwatch();
      stop();
    },
    async open() {
      state.set({ ...CLOSED, open: true });
      follow();
      await self.refresh();
    },
    async refresh(quiet = false) {
      const control = deps.control();
      const asked = ++epoch;
      if (control === undefined) {
        state.set({ ...CLOSED, open: true, read: "unsupported" });
        return;
      }
      if (!quiet) {
        state.set((s) => ({ ...s, read: "loading", preview: undefined, scroll: 0 }));
      }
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
    rewatch() {
      if (state.get().open) follow();
    },
    close() {
      epoch++;
      unwatch();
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
      follow();
      void self.refresh();
    }
  });
  return self;
}
