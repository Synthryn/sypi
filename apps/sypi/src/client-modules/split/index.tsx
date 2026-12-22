import { createElement } from "react";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../../features/feature.ts";
import { createSplit } from "./model.ts";
import { SplitArea, type SplitProps } from "./view.tsx";

/**
 * A second, read-only pane beside the conversation. The runtime serves one session at a time, so it
 * draws a session the client holds or a saved one; `Continue here` hands it the composer.
 */
export function splitFeature(deps: {
  readonly control: RuntimeControl;
  /** Who draws the slot; the panes package, unless a test says otherwise. */
  readonly owner?: string;
}): Feature {
  return {
    id: "split",
    install({ slots, actions, client, app, config }) {
      const split = createSplit({ client, app, config, control: deps.control });
      const drawn = slots.register({
        slot: "split",
        owner: deps.owner ?? "plugin:panes",
        op: { kind: "replace" },
        render: (props?: SplitProps) => createElement(SplitArea, { split, client, props }),
      });
      const undo = [
        () => {
          // Nothing declares the slot after this, so an open split would be drawn by no one but still hold the session.
          split.close();
          if (drawn.ok) drawn.registration.dispose();
        },
        actions.provide({ id: "split.toggle", run: () => split.toggle() }),
        actions.provide({
          id: "split.pick",
          run: (id) => {
            if (id === undefined || id === "") split.choose();
            else return split.show(id);
            return undefined;
          },
        }),
        actions.provide({
          id: "split.wider",
          run: () => split.resize(config.get().split.step),
        }),
        actions.provide({
          id: "split.narrower",
          run: () => split.resize(-config.get().split.step),
        }),
        actions.provide({
          id: "split.swap",
          run: () => split.swap(),
        }),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
      };
    },
  };
}
