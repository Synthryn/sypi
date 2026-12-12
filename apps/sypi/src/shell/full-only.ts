import type { SypiConfig } from "../config/schema.ts";
import { showToast } from "../features/toasts/hub.ts";
import type { AppStore } from "../state/app-state.ts";
import type { Store } from "../state/create-store.ts";
import { fill } from "../text/template.ts";

/** Actions that change what only the Full shell draws (zen, sidebars): Minimal answers them with a notice. */
export const FULL_ONLY_ACTIONS: readonly string[] = [
  "zen.toggle",
  "sidebar.left.toggle",
  "sidebar.right.toggle",
];

/**
 * In Minimal, says that `title` belongs to the Full interface and returns true; the caller then
 * changes nothing. A toast, because a key or the palette shows no refusal reason.
 */
export function answeredInMinimal(
  app: AppStore,
  config: Store<SypiConfig>,
  title: string,
): boolean {
  const { ui } = config.get();
  if (ui.mode !== "minimal") return false;
  showToast(app, { tone: "info", text: fill(ui.fullOnlyToast, { action: title }) });
  return true;
}
