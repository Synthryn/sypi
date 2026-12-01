import { join } from "node:path";
import type { Feature } from "../feature.ts";
import { fileStorage } from "../ledger/file-storage.ts";
import {
  TABS_CLOSE,
  TABS_GOTO_COUNT,
  TABS_MOVE_LEFT,
  TABS_MOVE_RIGHT,
  TABS_NEXT,
  TABS_PREVIOUS,
  tabsGoto,
} from "./actions.ts";
import { createTabs, type TabsStorage } from "./controller.ts";
import { TabStrip } from "./view.tsx";

/**
 * Browser-style session tabs above the header: every session shown becomes a tab with its title,
 * a spinner while it runs and a dot when it needs you; click, `alt+1`..`alt+9` or `ctrl+tab`
 * switch (through the session switch path), closing a tab keeps the session in the library, and
 * the tabs come back after a restart. Needs the library's `session.resume` to switch for real.
 */
export function createSessionTabsFeature(
  deps: { readonly home?: string; readonly storage?: TabsStorage } = {},
): Feature {
  return {
    id: "session-tabs",
    install({ slots, client, app, actions, config }) {
      const storage =
        deps.storage ??
        (deps.home === undefined ? undefined : fileStorage(join(deps.home, "session-tabs.json")));
      const tabs = createTabs({ client, app, actions, config, storage });
      slots.declare("tabs", () => <TabStrip tabs={tabs} client={client} />);
      const undo = [
        actions.provide({ id: TABS_NEXT, title: "Next tab", run: () => tabs.step(1) }),
        actions.provide({ id: TABS_PREVIOUS, title: "Previous tab", run: () => tabs.step(-1) }),
        actions.provide({ id: TABS_CLOSE, title: "Close tab", run: () => tabs.close() }),
        actions.provide({
          id: TABS_MOVE_LEFT,
          title: "Move tab left",
          run: () => tabs.move(-1),
        }),
        actions.provide({
          id: TABS_MOVE_RIGHT,
          title: "Move tab right",
          run: () => tabs.move(1),
        }),
        ...Array.from({ length: TABS_GOTO_COUNT }, (_, at) =>
          actions.provide({
            id: tabsGoto(at + 1),
            title: `Go to tab ${at + 1}`,
            run: () => tabs.goto(at + 1),
          }),
        ),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
        tabs.dispose();
      };
    },
  };
}
