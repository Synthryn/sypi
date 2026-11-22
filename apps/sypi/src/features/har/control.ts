import type { FileRef, ImagePart, RuntimeControl } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { HarIntake } from "./intake.ts";

/**
 * The control with the session's attached HAR files sent along with each prompt as attachments, which
 * the runtime keeps as queryable captures instead of text. Once the runtime admitted the prompt they
 * are no longer drafts.
 */
export function withHars(
  control: RuntimeControl,
  deps: { readonly client: ClientStore; readonly intake: HarIntake },
): RuntimeControl {
  async function send(
    text: string,
    attachments?: readonly FileRef[],
    images?: readonly ImagePart[],
  ) {
    const sessionId = deps.client.get().activeSessionId;
    const drafted = sessionId === undefined ? [] : (deps.intake.drafts.get()[sessionId] ?? []);
    if (drafted.length === 0) return control.send(text, attachments, images);
    const result = await control.send(
      text,
      [...(attachments ?? []), ...drafted.map((har) => ({ path: har.path }))],
      images,
    );
    if (result.ok && sessionId !== undefined) deps.intake.clear(sessionId);
    return result;
  }
  return new Proxy(control, {
    get: (target, key) => (key === "send" ? send : Reflect.get(target, key)),
  });
}
