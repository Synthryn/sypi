import { createElement } from "react";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../feature.ts";
import { WelcomeCard, type HomeProps } from "./empty.tsx";
import { assistantMessage, thinkingBlock, userMessage } from "./message.tsx";
import { createHistoryPaging } from "./paging.ts";
import { JUMP_ACTION, Transcript, type TailControl } from "./transcript.tsx";
import { createTurnMeta } from "./turn-meta.ts";

/** Declared by the transcript; the palette's message results run it with a message id. */
export const REVEAL_ACTION = "transcript.reveal";
export const OLDER_ACTION = "transcript.older";
export const PREVIOUS_TURN_ACTION = "transcript.previousTurn";
export const NEXT_TURN_ACTION = "transcript.nextTurn";

/**
 * The conversation: chat-bubble messages in a virtualized, follow-tail feed. With a history
 * source, scrolling to the top loads older saved messages and `transcript.older` loads one on demand.
 */
export function createTranscriptFeature(
  deps: {
    /** The runtime's saved history (older pages) and receipts (a finished reply's token count). */
    readonly runtime?: () => Pick<RuntimeControl, "history" | "savedRequests">;
  } = {},
): Feature {
  return {
    id: "transcript",
    install({ slots, client, app, actions, config }) {
      const control: TailControl = {
        jump: () => undefined,
        reveal: () => undefined,
        turn: () => undefined,
      };
      const turns = createTurnMeta({
        client,
        app,
        receipt: () => {
          const saved = deps.runtime?.().savedRequests;
          return saved === undefined ? undefined : (id) => saved.receipt(id);
        },
      });
      const paging = createHistoryPaging({
        client,
        control: () => deps.runtime?.().history,
        config: () => config.get().history,
      });
      slots.declare("transcript", () =>
        createElement(Transcript, { client, app, actions, control, paging }),
      );
      slots.declare("home", ((props: HomeProps) => createElement(WelcomeCard, props)) as never);
      slots.declare("message.user", userMessage(client, turns.store) as never);
      slots.declare("message.assistant", assistantMessage(client, turns.store) as never);
      slots.declare("message.thinking", thinkingBlock(client) as never);
      const undo = [
        actions.provide({
          id: JUMP_ACTION,
          title: "Jump to live tail",
          keys: ["ctrl+end"],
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
        actions.provide({
          id: PREVIOUS_TURN_ACTION,
          title: "Previous turn",
          run: () => control.turn(-1),
        }),
        actions.provide({
          id: NEXT_TURN_ACTION,
          title: "Next turn",
          run: () => control.turn(1),
        }),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
        paging.dispose();
        turns.dispose();
      };
    },
  };
}

export const transcriptFeature: Feature = createTranscriptFeature();
