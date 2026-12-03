import type { SypiConfig } from "../../config/schema.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { userMessages } from "../prompt-history/model.ts";
import type { SessionMemory } from "./model.ts";

/**
 * Up (-1) and Down (1) through the prompts sent from this session, newest first; Down past the
 * newest restores what was being typed. Returns whether it moved.
 */
export function recallPrompt(
  view: {
    readonly client: ClientStore;
    readonly sessionId: string;
    readonly draft: string;
    readonly remembered: SessionMemory;
    readonly config: SypiConfig["composer"];
    readonly cursor: { current: number };
    readonly setDraft: (value: string) => void;
  },
  step: -1 | 1,
): boolean {
  const { client, sessionId, draft, remembered, config, cursor, setDraft } = view;
  if (step === -1 && config.keepClearedDraft && draft === "" && remembered.cleared !== undefined) {
    const text = remembered.cleared;
    remembered.cleared = undefined;
    cursor.current = text.length;
    setDraft(text);
    return true;
  }
  // A resumed session has no sent prompts of this run: its own messages are the history.
  if (remembered.history.length === 0 && config.historySize > 0) {
    remembered.history = userMessages(client.get(), sessionId)
      .map((message) => message.text)
      .slice(-config.historySize);
  }
  const { history } = remembered;
  if (history.length === 0) return false;
  const at = remembered.position;
  let next: number | undefined;
  if (step === -1) {
    if (at === undefined) remembered.stash = draft;
    next = Math.max(0, (at ?? history.length) - 1);
  } else {
    if (at === undefined) return false;
    next = at + 1 < history.length ? at + 1 : undefined;
  }
  remembered.position = next;
  const value = next === undefined ? remembered.stash : (history[next] ?? "");
  cursor.current = value.length;
  setDraft(value);
  return true;
}
