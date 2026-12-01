import { createElement } from "react";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../../features/feature.ts";
import { createSplit } from "./model.ts";
import { SplitArea, type SplitProps } from "./view.tsx";

/**
 * Split view: a second pane beside the conversation that shows another session, read only. The
 * runtime serves one session at a time (the composer continues that one), so the pane draws any
 * session the client holds live, or a saved one loaded from storage; `Continue here` hands the
 * composer to the pane's session. The divider moves by dragging or with the arrow keys.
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
        actions.provide({ id: "split.toggle", title: "Split view", run: () => split.toggle() }),
        actions.provide({
          id: "split.pick",
          title: "Split view: choose a session",
          run: (id) => {
            if (id === undefined || id === "") split.choose();
            else return split.show(id);
            return undefined;
          },
        }),
        actions.provide({
          id: "split.wider",
          title: "Split view: wider",
          run: () => split.resize(config.get().split.step),
        }),
        actions.provide({
          id: "split.narrower",
          title: "Split view: narrower",
          run: () => split.resize(-config.get().split.step),
        }),
        actions.provide({
          id: "split.swap",
          title: "Split view: continue the other session",
          run: () => split.swap(),
        }),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
      };
    },
  };
}
