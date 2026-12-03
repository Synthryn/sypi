import type { ActionRegistry } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectMessageIds } from "../../state/selectors.ts";

const QUIT = "app.quit";
const WORDS: readonly string[] = ["exit", "quit", "q"];

/**
 * `composer.bareExit`: a first message of just `exit`, `quit` or `q` quits instead of reaching the
 * model. Returns true when it took the message; once the session has a message it never does.
 */
export async function bareExit(input: {
  readonly text: string;
  readonly config: SypiConfig["composer"];
  readonly client: ClientStore;
  readonly sessionId: string;
  readonly actions: Pick<ActionRegistry, "run">;
  readonly refuse: (reason: string) => void;
}): Promise<boolean> {
  const { text, config, client, sessionId, actions, refuse } = input;
  const started = selectMessageIds(client.get(), sessionId).length > 0;
  if (!config.bareExit || started || !WORDS.includes(text.trim().toLowerCase())) return false;
  const result = await actions.run(QUIT);
  if (!result.ok) refuse(result.reason);
  return true;
}
