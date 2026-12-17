import type { ActionRegistry, ActionResult } from "../../actions/registry.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { SESSION_RESUME } from "../library/index.tsx";
import { showToast } from "../toasts/hub.ts";
import { REVEAL_ACTION } from "../transcript/index.ts";
import { splitKey } from "./recents.ts";
import type { PaletteItem, PaletteSource } from "./results.ts";

export const RECENT = "recent";
const SETTINGS_OPEN = "settings.open";
const PROFILE_PICK = "profile.pick";

/** What chosen entries are remembered as, bound to the profile in use. */
export interface RecentUse {
  record(scope: string, id: string): void;
}

/** Runs what a chosen entry stands for, and remembers it. */
export function choose(
  item: PaletteItem,
  source: PaletteSource,
  actions: ActionRegistry,
  client: ClientStore,
  app: AppStore,
  use?: RecentUse,
): void {
  if (source.id === RECENT) {
    const { scope, id } = splitKey(item.id);
    choose({ ...item, id }, { ...source, id: scope }, actions, client, app, use);
    return;
  }
  if (source.id !== "messages") use?.record(source.id, item.id);
  if (source.id === "sessions") {
    // Without a runtime that can switch, an entry still shows the session's stored transcript.
    if (actions.get(SESSION_RESUME) === undefined) client.switchSession(item.id);
    else void actions.run(SESSION_RESUME, item.id);
  } else if (source.id === "settings") void actions.run(SETTINGS_OPEN, item.id);
  else if (source.id === "profiles") void actions.run(PROFILE_PICK, item.id);
  else if (source.id === "messages") void actions.run(REVEAL_ACTION, item.id);
  else void Promise.resolve(actions.run(item.id)).then((result) => said(app, result));
}

/** The palette has no composer to say what a command answered: a note is a toast, a refusal a warning. */
export function said(app: AppStore, result: ActionResult): void {
  if (!result.ok) showToast(app, { tone: "warning", text: result.reason });
  else if (result.message !== undefined && result.message !== "")
    showToast(app, { tone: "success", text: result.message });
}
