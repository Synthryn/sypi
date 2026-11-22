import { createElement } from "react";
import type { Feature } from "../feature.ts";
import { Composer, COMPOSER_SEND, RUN_STOP } from "./composer.tsx";
import type { ComposerMemory } from "./model.ts";

export { COMPOSER_SEND, RUN_STOP };

/** The prompt box: draws the `composer` slot and owns the send and stop action ids. */
export const composerFeature: Feature = {
  id: "composer",
  install(context) {
    const memory: ComposerMemory = new Map();
    const undo: (() => void)[] = [];
    // Placeholders until the runtime adapter registers the real handlers; they refuse, so no draft is lost.
    const fallback = (id: string, title: string): void => {
      if (context.actions.get(id) !== undefined) return;
      undo.push(
        context.actions.register({
          id,
          title,
          palette: false,
          run: () => ({ ok: false, reason: `${title} is not connected to a runtime` }),
        }),
      );
    };
    fallback(COMPOSER_SEND, "Send message");
    fallback(RUN_STOP, "Stop current task");
    context.slots.declare("composer", () => createElement(Composer, { context, memory }));
    return () => {
      for (const step of undo.toReversed()) step();
    };
  },
};
