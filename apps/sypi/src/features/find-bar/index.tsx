import type { Feature } from "../feature.ts";
import { kindOf } from "../tool-cards/model.ts";
import { FindBar } from "./bar.tsx";
import { createFinder } from "./finder.ts";
import { FIND_OPEN } from "./shortcut.ts";

export { FIND_OPEN };

/**
 * Find in conversation: its key (or `/find`) opens a slim bar over the transcript. Typing marks
 * every match in the loaded messages and tool call text, counts them ("2 of 14"), and moves the
 * transcript to the match being shown; Enter and the arrows step through them, loading older
 * history when the search runs out. Escape closes the bar and puts the scroll position back.
 */
export const findBarFeature: Feature = {
  id: "find-bar",
  install({ slots, client, actions, config }) {
    const finder = createFinder({
      client,
      actions,
      config: () => config.get().find,
      collapsedByDefault: (name) => config.get().tools.collapsed[kindOf(name)],
    });
    const registration = slots.register({
      slot: "transcript",
      owner: "find-bar",
      op: { kind: "add", placement: "before" },
      render: () => <FindBar finder={finder} />,
    });
    const undo = actions.provide({
      id: FIND_OPEN,
      title: "Find in conversation",
      run() {
        if (!config.get().find.enabled) return { ok: false, reason: "The find bar is turned off." };
        finder.open();
        return undefined;
      },
    });
    const stop = config.subscribe(() => {
      if (config.get().find.enabled) finder.update();
      else finder.close(false);
    });
    return () => {
      stop();
      undo();
      if (registration.ok) registration.registration.dispose();
      finder.close(false);
      finder.dispose();
    };
  },
};
