import { createElement } from "react";
import { buildCatalog } from "../../actions/catalog.ts";
import { formatChord } from "../../actions/chord-text.ts";
import { hintKey } from "../../actions/hint-keys.ts";
import { fill } from "../../text/template.ts";
import type { Feature } from "../feature.ts";
import type { HarIntake } from "../har/intake.ts";
import type { ImageIntake } from "../images/intake.ts";
import { Composer, RUN_STOP } from "./composer.tsx";
import {
  COMPOSER_EOF,
  COMPOSER_INTERRUPT,
  eofKey,
  interruptKey,
  type InterruptState,
} from "./exit-keys.ts";
import type { ComposerMemory } from "./model.ts";
import { localSources, type ComposerSources } from "./sources.ts";
import { COMPOSER_SEND } from "./submit-draft.ts";

export { COMPOSER_SEND, RUN_STOP };
export { withMentions } from "./mentions.ts";
export type { ComposerSources };

/**
 * The prompt box: draws the `composer` slot and owns the send and stop action ids. `sources`
 * feed the `@`, `$` and `!` prefixes; the default reads the workspace on disk and has no way to run commands.
 */
export const createComposerFeature = (
  sources: ComposerSources,
  intake?: ImageIntake,
  hars?: HarIntake,
): Feature => ({
  id: "composer",
  install(context) {
    const memory: ComposerMemory = new Map();
    const undo: (() => void)[] = [];
    const interrupt: InterruptState = { closeMenu: () => false, armedUntil: 0 };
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
    // Code blocks run a shell block through the same path as a typed `!` line.
    undo.push(
      context.actions.provide({
        id: "composer.shell",
        title: "Run a shell command",
        palette: false,
        run(command) {
          if (context.client.get().activeSessionId === undefined) {
            return { ok: false, reason: "open a session to run a shell command" };
          }
          if (command === undefined || command.trim() === "") {
            return { ok: false, reason: "there is no command to run" };
          }
          const { shellAddToContext } = context.config.get().composer;
          return sources.shell(command, { addToContext: shellAddToContext });
        },
      }),
    );
    const exit = { client: context.client, memory, actions: context.actions };
    undo.push(
      context.actions.provide({
        id: COMPOSER_INTERRUPT,
        run: () =>
          interruptKey({
            ...exit,
            state: interrupt,
            stopId: RUN_STOP,
            armedLabel: () => {
              const { actions, composer } = context.config.get();
              const key = hintKey(
                buildCatalog(context.actions.list(), actions).actions.find(
                  (action) => action.id === COMPOSER_INTERRUPT,
                )?.keys ?? [],
              );
              return fill(composer.quitArmedLabel, { key: formatChord(key ?? "ctrl+c") });
            },
          }),
      }),
      context.actions.provide({
        id: COMPOSER_EOF,
        run: () => eofKey(exit),
      }),
    );
    context.slots.declare("composer", () =>
      createElement(Composer, { context, memory, sources, intake, hars, interrupt }),
    );
    context.slots.declare(
      "composer",
      () =>
        createElement(Composer, { context, memory, sources, intake, hars, interrupt, cli: true }),
      "minimal",
    );
    return () => {
      for (const step of undo.toReversed()) step();
    };
  },
});

export const composerFeature: Feature = createComposerFeature(localSources());
