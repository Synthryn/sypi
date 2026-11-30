import type { ActionRegistry, ActionResult } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { postNotice } from "../../state/notice.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import { COMPOSER_SEND } from "../composer/index.ts";
import { SESSION_FORK } from "../fork/index.tsx";
import { SESSION_NEW } from "../library/index.tsx";
import { fill } from "../session-commands/model.ts";
import { joinBlocks } from "../transcript/failure.ts";
import { messageBefore, messageNumber, userMessages } from "./model.ts";

/**
 * Editing a past message: its text goes back in the composer, and sending it forks the session
 * from just before that message and sends the new text there. The original session is not touched.
 */
export function createEditing(deps: {
  readonly client: ClientStore;
  readonly config: Store<SypiConfig>;
  readonly actions: ActionRegistry;
}) {
  const { client, config, actions } = deps;
  const words = () => config.get().promptHistory;
  const sessionOf = (): string => client.get().activeSessionId ?? "";
  const nothing = (): ActionResult => {
    postNotice(client, words().editNothing);
    return { ok: false, reason: words().editNothing };
  };

  function start(messageId: string | undefined): ActionResult {
    const sessionId = sessionOf();
    const state = client.get();
    const target = messageId ?? userMessages(state, sessionId).at(-1)?.id;
    const number = target === undefined ? 0 : messageNumber(state, sessionId, target);
    if (target === undefined || number === 0) return nothing();
    // Editing another message keeps what was in the composer before the first edit.
    const stash = state.ui[sessionId]?.editing?.stash ?? state.ui[sessionId]?.draft ?? "";
    client.setEditing(sessionId, { messageId: target, number, stash });
    client.setDraft(sessionId, joinBlocks(state, target));
    void actions.run("composer.focus");
    return { ok: true };
  }

  function cancel(): ActionResult {
    const sessionId = sessionOf();
    const editing = client.get().ui[sessionId]?.editing;
    if (editing === undefined) return { ok: true };
    client.setEditing(sessionId, undefined);
    client.setDraft(sessionId, editing.stash);
    return { ok: true };
  }

  async function resend(text: string | undefined): Promise<ActionResult> {
    const sessionId = sessionOf();
    const editing = client.get().ui[sessionId]?.editing;
    if (editing === undefined) return { ok: false, reason: words().editNothing };
    if (text === undefined || text.trim() === "") {
      return { ok: false, reason: words().editEmpty };
    }
    const before = messageBefore(client.get(), sessionId, editing.messageId);
    // Nothing precedes the first message: the branch is a fresh session.
    const branch =
      before === undefined
        ? await actions.run(SESSION_NEW)
        : await actions.run(SESSION_FORK, before);
    if (!branch.ok) {
      const reason = fill(words().resendFailed, { reason: branch.reason });
      return { ok: false, reason };
    }
    client.setEditing(sessionId, undefined);
    // The original session keeps the draft it had before the edit.
    client.setDraft(sessionId, editing.stash);
    return actions.run(COMPOSER_SEND, text);
  }

  return { start, cancel, resend };
}
