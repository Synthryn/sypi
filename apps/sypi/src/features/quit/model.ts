import type { QuitChoice, QuitSource } from "../../runtime/quit.ts";
import { createStore, type Store } from "../../state/create-store.ts";

export const QUIT_SETTINGS_ACTION = "quit.settings";

export interface QuitUi {
  readonly dialog: "quit" | "settings" | null;
  /** A runtime call is in flight; the dialog refuses a second answer meanwhile. */
  readonly pending: boolean;
  readonly remember: boolean;
  /** The remembered choice as last read. */
  readonly choice: QuitChoice;
  /** Minutes a pending approval waits without this client (0: for ever); null when none is pending. */
  readonly approvalWaitMinutes: number | null;
  readonly error: string;
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export interface QuitControl {
  readonly ui: Store<QuitUi>;
  /** `app.quit`: leaves at once with nothing running, applies the remembered choice, else asks. */
  request(): Promise<void>;
  openSettings(): Promise<void>;
  toggleRemember(): void;
  /** Keep the work running, or stop it, then leave. */
  answer(behavior: Exclude<QuitChoice, null>): Promise<void>;
  /** Set what quitting with work does from now on; `null` asks every time. */
  prefer(choice: QuitChoice): Promise<void>;
  cancel(): void;
}

/** Rejects when `work` has not settled in `ms`: a runtime that is busy or stuck must not hold the quit. */
function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the runtime did not answer in ${ms} ms`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export function createQuitControl(
  source: QuitSource,
  exit: () => void,
  rememberDefault: () => boolean,
  runtimeWaitMs: () => number,
): QuitControl {
  const ui = createStore<QuitUi>({
    dialog: null,
    pending: false,
    remember: false,
    choice: null,
    approvalWaitMinutes: null,
    error: "",
  });
  const patch = (next: Partial<QuitUi>): void => ui.set((state) => ({ ...state, ...next }));
  async function run(operation: () => Promise<void>): Promise<void> {
    if (ui.get().pending) return;
    patch({ pending: true, error: "" });
    try {
      await operation();
    } catch (error) {
      patch({ error: reason(error) });
    } finally {
      patch({ pending: false });
    }
  }
  async function finish(behavior: Exclude<QuitChoice, null>): Promise<void> {
    if (ui.get().remember) await within(source.remember(behavior), runtimeWaitMs());
    await within(source.quit(behavior), runtimeWaitMs());
    exit();
  }
  return {
    ui,
    async request() {
      if (ui.get().dialog !== null) return;
      // The runtime owes an answer and the user asks again: leave; it keeps what it was doing.
      if (ui.get().pending) return exit();
      await run(async () => {
        let state: Awaited<ReturnType<QuitSource["state"]>>;
        try {
          state = await within(source.state(), runtimeWaitMs());
        } catch {
          // A runtime that cannot say what runs is not a reason to stay: quitting only detaches this client.
          return exit();
        }
        const { active, choice, approvalWaitMinutes } = state;
        // A remembered choice is applied as is; there is nothing to remember again.
        patch({ choice, approvalWaitMinutes, remember: false });
        if (!active) exit();
        else if (choice !== null) {
          // A remembered choice the runtime could not carry out shows the question again, with the reason.
          await finish(choice).catch((error: unknown) =>
            patch({ dialog: "quit", remember: false, error: reason(error) }),
          );
        } else patch({ remember: rememberDefault(), dialog: "quit" });
      });
    },
    openSettings: () =>
      run(async () => {
        patch({ choice: (await source.state()).choice, dialog: "settings" });
      }),
    toggleRemember() {
      const { dialog, pending, remember } = ui.get();
      if (dialog === "quit" && !pending) patch({ remember: !remember });
    },
    async answer(behavior) {
      if (ui.get().dialog === "quit") await run(() => finish(behavior));
    },
    async prefer(choice) {
      if (ui.get().dialog !== "settings") return;
      await run(async () => {
        await source.remember(choice);
        patch({ choice });
      });
    },
    cancel() {
      if (!ui.get().pending) patch({ dialog: null, error: "" });
    },
  };
}
