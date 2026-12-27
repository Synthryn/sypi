import type { ActionRegistry, ActionResult } from "../../actions/registry.ts";
import { liveSessionId } from "../../runtime/pending.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectDraft } from "../../state/selectors.ts";
import { memoryOf, type ComposerMemory } from "./model.ts";
import { isRunning } from "./use-running.ts";

export const COMPOSER_INTERRUPT = "composer.interrupt";
export const COMPOSER_EOF = "composer.eof";
const QUIT = "app.quit";
/** Leaves at once, past the quit question: the detached runtime keeps its work. */
const EXIT = "app.exit";
/** How long after Ctrl+C stopped a turn a second press quits instead of leaving past the question. */
export const QUIT_ARM_MS = 1000;

/** What Ctrl+C keeps between presses and learns from the composer on screen. */
export interface InterruptState {
  /** Closes the composer's open menu; false when none is open. */
  closeMenu: () => boolean;
  armedUntil: number;
}

interface Deps {
  readonly client: ClientStore;
  readonly memory: ComposerMemory;
  readonly actions: Pick<ActionRegistry, "run">;
}

interface InterruptDeps extends Deps {
  readonly state: InterruptState;
  readonly stopId: string;
  readonly armedLabel: () => string;
}

/**
 * Ctrl+C: closes an open composer menu; else stops a running turn as Esc does (the draft stays) and
 * arms "press again to quit", which asks when work is still in flight; else a draft is cleared (and
 * stays recallable); else the client leaves at once.
 */
export async function interruptKey(deps: InterruptDeps): Promise<ActionResult> {
  const { client, memory, actions, state } = deps;
  if (state.closeMenu()) return { ok: true };
  const sessionId = client.get().activeSessionId ?? "";
  const draft = selectDraft(client.get(), sessionId);
  const armed = Date.now() < state.armedUntil;
  state.armedUntil = 0;
  if (armed && draft === "") return actions.run(QUIT);
  if (!armed && isRunning(client.get(), sessionId)) {
    state.armedUntil = Date.now() + QUIT_ARM_MS;
    // Not awaited: a stop that hangs must not hold the second press.
    void actions.run(deps.stopId);
    // With a draft the second press clears it first, so nothing promises a quit.
    if (draft === "") void actions.run("toast.show", deps.armedLabel());
    return { ok: true };
  }
  if (draft === "") return actions.run(EXIT);
  memoryOf(memory, sessionId).edited(draft, "");
  client.setDraft(liveSessionId(client, sessionId), "");
  return { ok: true };
}

/** Ctrl+D: quits on an empty composer, as in a shell; with a draft it does nothing. */
export async function eofKey(deps: Deps): Promise<ActionResult> {
  const { client } = deps;
  const draft = selectDraft(client.get(), client.get().activeSessionId ?? "");
  return draft === "" ? deps.actions.run(QUIT) : { ok: true };
}
