import { createElement } from "react";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { Registration } from "../../slots/registry.ts";
import type { Feature } from "../feature.ts";
import { localSources, type ComposerSources } from "../composer/sources.ts";
import { createAsks, selectAskQueue } from "./model.ts";
import type { SettingChanges } from "./setting-change.ts";
import { afterQuiet } from "../../ui/press-guard.ts";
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
      let waiting: (() => void) | undefined;
      const hide = (): void => {
        waiting = undefined;
        const result = slots.register({
          slot: "composer",
          owner: "ask",
          op: { kind: "remove" },
          priority: 1000,
        });
        hidden = result.ok ? result.registration : undefined;
      };
      const show = (): void => {
        waiting?.();
        waiting = undefined;
        hidden?.dispose();
        hidden = undefined;
      };
      const sync = (): void => {
        const { hideComposer, permissionGuardMillis } = config.get().ask;
        if (!hideComposer || selectAskQueue(client.get()).current === undefined) return show();
        if (hidden !== undefined || waiting !== undefined) return;
        // The box stays as long as the card's guard runs, so words being typed go on into the draft.
        if (permissionGuardMillis > 0) waiting = afterQuiet(permissionGuardMillis, hide);
        else hide();
      };
      const stops = [client.subscribe(sync), config.subscribe(sync)];
      sync();
      return () => {
        for (const stop of stops) stop();
        show();
        asks.dispose();
      };
    },
  };
}
