import type { SypiConfig } from "../../config/schema.ts";
import type { FileRef, ImagePart, RuntimeControl } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import type { Annotations } from "./notes.ts";

/**
 * The control with the session's notes added after each prompt as a block (source, excerpt, note
 * for each). Once the runtime admitted the prompt the notes are spent.
 */
export function withAnnotations(
  control: RuntimeControl,
  deps: {
    readonly client: ClientStore;
    readonly config: Pick<Store<SypiConfig>, "get">;
    readonly annotations: Annotations;
  },
): RuntimeControl {
  async function send(
    text: string,
    attachments?: readonly FileRef[],
    images?: readonly ImagePart[],
  ) {
    const ui = deps.config.get().annotate;
    const sessionId = deps.client.get().activeSessionId;
    const block =
      sessionId === undefined || !ui.enabled ? "" : deps.annotations.block(sessionId, ui);
    if (block === "") return control.send(text, attachments, images);
    const sentIds = (deps.annotations.notes.get()[sessionId ?? ""] ?? []).map((n) => n.id);
    const result = await control.send(
      text === "" ? block : `${text}\n\n${block}`,
      attachments,
      images,
    );
    if (result.ok && sessionId !== undefined) deps.annotations.drop(sessionId, sentIds);
    return result;
  }
  return new Proxy(control, {
    get: (target, key) => (key === "send" ? send : Reflect.get(target, key)),
  });
}
