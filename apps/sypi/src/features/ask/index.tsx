import { createElement } from "react";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { Registration } from "../../slots/registry.ts";
import type { Feature } from "../feature.ts";
import { localSources, type ComposerSources } from "../composer/sources.ts";
import { createAsks, selectAskQueue } from "./model.ts";
import type { SettingChanges } from "./setting-change.ts";
import { AskDock } from "./view.tsx";

/**
 * The questions the model asks mid-run. Answering needs the runtime's control, which only `main`
 * has, so like approvals it is built per client and installed beside `FEATURES`.
 */
export function askFeature(deps: {
  readonly control: RuntimeControl;
  readonly changes?: SettingChanges | undefined;
  /** Where `@` in an answer field finds files; the default reads the workspace on disk. */
  readonly sources?: ComposerSources | undefined;
}): Feature {
  return {
    id: "ask",
    install: ({ slots, actions, client, config, app }) => {
      const sources = deps.sources ?? localSources();
      const asks = createAsks({ client, config, control: deps.control, changes: deps.changes });
      slots.declare("ask", () => createElement(AskDock, { client, asks, actions, app, sources }));
      // While a question waits the composer steps aside (setting), like a page does.
      let hidden: Registration | undefined;
      const sync = (): void => {
        const want =
          config.get().ask.hideComposer && selectAskQueue(client.get()).current !== undefined;
        if (want && hidden === undefined) {
          const result = slots.register({
            slot: "composer",
            owner: "ask",
            op: { kind: "remove" },
            priority: 1000,
          });
          hidden = result.ok ? result.registration : undefined;
        } else if (!want) {
          hidden?.dispose();
          hidden = undefined;
        }
      };
      const stops = [client.subscribe(sync), config.subscribe(sync)];
      sync();
      return () => {
        for (const stop of stops) stop();
        hidden?.dispose();
        asks.dispose();
      };
    },
  };
}
