import type { ActionResult } from "../../actions/registry.ts";
import type { LibrarySession, RuntimeControl } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";

/**
 * Makes `target` the session the composer continues. A runtime that cannot switch sessions only
 * shows its stored transcript.
 */
export async function resumeSession(
  control: RuntimeControl,
  client: ClientStore,
  target: Pick<LibrarySession, "id" | "title">,
): Promise<ActionResult> {
  const resume = control.library?.resume;
  if (resume === undefined) {
    client.switchSession(target.id);
    return { ok: true };
  }
  const result = await resume(target);
  if (!result.ok) return result;
  client.switchSession(result.sessionId);
  return { ok: true };
}
