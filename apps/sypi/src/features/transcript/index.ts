import { createElement } from "react";
import type { HistoryControl } from "../../runtime/control.ts";
import type { Feature } from "../feature.ts";
import { assistantMessage, thinkingBlock, userMessage } from "./message.tsx";
import { createHistoryPaging } from "./paging.ts";
import { JUMP_ACTION, Transcript, type TailControl } from "./transcript.tsx";

/** Declared by the transcript; the palette's message results run it with a message id. */
export const REVEAL_ACTION = "transcript.reveal";
export const OLDER_ACTION = "transcript.older";

/**
 * The conversation: chat-bubble messages in a virtualized, follow-tail feed. With a history
 * source, scrolling to the top loads older saved messages and `transcript.older` loads one on demand.
 */
export function createTranscriptFeature(
  deps: { readonly history?: () => HistoryControl | undefined } = {},
): Feature {
  return {
    id: "transcript",
    install({ slots, client, app, actions, config }) {
      const control: TailControl = { jump: () => undefined, reveal: () => undefined };
      const paging = createHistoryPaging({
        client,
        control: () => deps.history?.(),
        config: () => config.get().history,
      });
      slots.declare("transcript", () =>
        createElement(Transcript, { client, app, actions, control, paging }),
      );
      slots.declare("message.user", userMessage(client) as never);
      slots.declare("message.assistant", assistantMessage(client) as never);
      slots.declare("message.thinking", thinkingBlock(client) as never);
      const undo = [
        actions.provide({
          id: JUMP_ACTION,
          title: "Jump to live tail",
          keys: ["end"],
          keyScope: "transcript",
          run: () => control.jump(),
        }),
        actions.provide({
          id: OLDER_ACTION,
          title: "Load older history",
          slash: ["older"],
          run: () => paging.older(),
        }),
        actions.provide({
          id: REVEAL_ACTION,
          title: "Show message",
          palette: false,
          run: (id) => {
            if (id !== undefined) control.reveal(id);
          },
        }),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
        paging.dispose();
      };
    },
  };
}

export const transcriptFeature: Feature = createTranscriptFeature();
