import type { ActionRegistry, ActionResult } from "../../actions/registry.ts";
import { liveSessionId } from "../../runtime/pending.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectDraft } from "../../state/selectors.ts";
import { memoryOf, type ComposerMemory } from "./model.ts";

export const COMPOSER_INTERRUPT = "composer.interrupt";
export const COMPOSER_EOF = "composer.eof";
const QUIT = "app.quit";
/** Leaves at once, past the quit question: the detached runtime keeps its work. */
const EXIT = "app.exit";

interface Deps {
  readonly client: ClientStore;
  readonly memory: ComposerMemory;
  readonly actions: Pick<ActionRegistry, "run">;
}

const quit = async ({ actions }: Deps): Promise<ActionResult> => actions.run(QUIT);

/**
 * Ctrl+C: a draft is cleared (and stays recallable, like any cleared draft); with nothing typed the
 * client leaves at once, as Ctrl+C did before the draft kept it (running work does not hold it).
 */
export async function interruptKey(deps: Deps): Promise<ActionResult> {
  const { client, memory } = deps;
  const sessionId = client.get().activeSessionId ?? "";
  const draft = selectDraft(client.get(), sessionId);
  if (draft === "") return deps.actions.run(EXIT);
  memoryOf(memory, sessionId).edited(draft, "");
  client.setDraft(liveSessionId(client, sessionId), "");
  return { ok: true };
}

/** Ctrl+D: quits on an empty composer, as in a shell; with a draft it does nothing. */
export async function eofKey(deps: Deps): Promise<ActionResult> {
  const { client } = deps;
  const draft = selectDraft(client.get(), client.get().activeSessionId ?? "");
  return draft === "" ? quit(deps) : { ok: true };
}
