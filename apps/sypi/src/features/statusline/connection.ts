import type { ReconnectState } from "../../runtime/reconnecting.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useShortcut } from "../../ui/index.ts";
import { CONNECTION_ID, type Placed } from "./layout.ts";

const ACTION = "app.reconnect";

function words(now: ReconnectState, key: string, short: boolean): string {
  if (now.state === "ended") return `connection lost, ${key}${short ? "" : " tries again"}`;
  if (now.state === "trying") return `reconnecting, ${key}${short ? "" : " tries now"}`;
  return short
    ? `retry in ${now.seconds} s, ${key}`
    : `reconnecting, next try in ${now.seconds} s, ${key} tries now`;
}

/**
 * What every status line says first while the window has lost its runtime, whatever segments the
 * settings list; empty while it is connected, and in a preview of the settings.
 */
export function useConnection(
  client: ClientStore,
  short: boolean,
  preview: boolean,
): readonly Pick<Placed, "id" | "text" | "tone" | "action">[] {
  const now = useStore(client, (state) => state.reconnect);
  const key = useShortcut(ACTION) ?? "/reconnect";
  if (now === undefined || preview) return [];
  const tone = now.state === "ended" ? "danger" : "warning";
  return [{ id: CONNECTION_ID, text: words(now, key, short), tone, action: ACTION }];
}
