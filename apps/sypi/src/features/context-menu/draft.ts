import type { ActionRegistry } from "../../actions/registry.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectDraft } from "../../state/selectors.ts";

/** The prompt of the open session, if there is one. */
function current(client: ClientStore): { readonly sessionId: string; readonly draft: string } {
  const sessionId = client.get().activeSessionId;
  if (sessionId === undefined) throw new Error("no session is open");
  return { sessionId, draft: selectDraft(client.get(), sessionId) };
}

/** Hands the focus to the prompt, if the composer is there to take it. */
function focusComposer(actions: ActionRegistry): void {
  if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
}

/** Adds `text` after what is already typed, as its own paragraph. */
export function appendToDraft(client: ClientStore, actions: ActionRegistry, text: string): void {
  const { sessionId, draft } = current(client);
  client.setDraft(sessionId, draft.trim() === "" ? text : `${draft.trimEnd()}\n\n${text}`);
  focusComposer(actions);
}

/** Replaces the prompt with `text`: an old message put back to be changed. */
export function replaceDraft(client: ClientStore, actions: ActionRegistry, text: string): void {
  client.setDraft(current(client).sessionId, text);
  focusComposer(actions);
}

/** Every line of `text` behind `prefix`, ready for the user to answer under. */
export const quoted = (text: string, prefix: string): string =>
  `${text
    .trimEnd()
    .split("\n")
    .map((line) => `${prefix}${line}`.trimEnd())
    .join("\n")}\n\n`;

/** A file mention for the prompt, quoted when the path holds spaces. */
export const mention = (prefix: string, path: string): string =>
  /\s/u.test(path) ? `${prefix}"${path}" ` : `${prefix}${path} `;

/** Adds `text` right after the typed text without a paragraph break (a mention in a sentence). */
export function appendInline(client: ClientStore, actions: ActionRegistry, text: string): void {
  const { sessionId, draft } = current(client);
  client.setDraft(
    sessionId,
    draft === "" || /\s$/u.test(draft) ? `${draft}${text}` : `${draft} ${text}`,
  );
  focusComposer(actions);
}
