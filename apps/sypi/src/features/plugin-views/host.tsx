import { useEffect, useRef, useSyncExternalStore, type ReactElement } from "react";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectMessageIds } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useSlots, useUiMode } from "../../slots/slot.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import type { PluginViewsModel } from "./model.ts";
import { ViewsSurface } from "./surface.tsx";

/**
 * The panels' slot content. On the home screen (empty conversation) they sit above the composer
 * like in a conversation, live ones only; they step aside while a full-screen page has replaced
 * the transcript (the page keeps it).
 */
export function ViewsHost({
  model,
  client,
  app,
}: {
  readonly model: PluginViewsModel;
  readonly client: ClientStore;
  readonly app: AppStore;
}): ReactElement {
  const focused = useStore(app, (s) => s.panelFocused === true);
  const open = useStore(app, (s) => s.panelOpen === true);
  // Minimal has no room beside the conversation: a panel the keyboard is in takes the whole screen.
  const sheet = useUiMode() === "minimal" && focused && open;
  const { actions } = useEnvironment();
  const wasSheet = useRef(false);
  useEffect(() => {
    if (wasSheet.current && !sheet) {
      // The composer was hidden under the sheet; it needs a frame to be placed before it can focus.
      const timer = setTimeout(() => void actions.get("composer.focus")?.run(), 50);
      wasSheet.current = false;
      return () => clearTimeout(timer);
    }
    wasSheet.current = sheet;
    return undefined;
  }, [sheet, actions]);
  const empty = useStore(client, (s) =>
    s.activeSessionId === undefined ? true : selectMessageIds(s, s.activeSessionId).length === 0,
  );
  // The shell gives the panel the conversation's room on the home screen.
  useEffect(() => {
    app.set((s) => ((s.panelHome ?? false) === empty ? s : { ...s, panelHome: empty }));
  }, [app, empty]);
  const slots = useSlots();
  useSyncExternalStore(
    (listener) => slots.subscribe(listener),
    () => slots.generation("transcript"),
  );
  const paged = slots.resolve("transcript").some((item) => item.kind === "replace");
  return (
    <ViewsSurface
      model={model}
      client={client}
      hidden={paged}
      home={empty}
      focused={focused}
      sheet={sheet}
      onFocusChange={(next) =>
        app.set((s) => ((s.panelFocused ?? false) === next ? s : { ...s, panelFocused: next }))
      }
    />
  );
}
