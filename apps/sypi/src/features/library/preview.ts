import type { RecordedControl, StoredMessage } from "../../runtime/control.ts";

/** What the preview of one session holds: its last messages once read. */
export type SessionPreview =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly messages: readonly StoredMessage[] }
  | { readonly status: "none" };

/** The last `count` stored messages of a session; "none" when it has none or they cannot be read. */
export async function readPreview(
  recorded: RecordedControl,
  id: string,
  count: number,
): Promise<SessionPreview> {
  const messages = await recorded.recent(id, count).catch(() => []);
  return messages.length === 0 ? { status: "none" } : { status: "ready", messages };
}
