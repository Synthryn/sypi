import { createElement } from "react";
import type { Feature } from "../feature.ts";
import { assistantMessage, thinkingBlock, userMessage } from "./message.tsx";
import { JUMP_ACTION, Transcript, type TailControl } from "./transcript.tsx";

/** The conversation: chat-bubble messages in a virtualized, follow-tail feed. */
export const transcriptFeature: Feature = {
  id: "transcript",
  install({ slots, client, actions }) {
    const control: TailControl = { jump: () => undefined };
    slots.declare("transcript", () => createElement(Transcript, { client, actions, control }));
    slots.declare("message.user", userMessage(client) as never);
    slots.declare("message.assistant", assistantMessage(client) as never);
    slots.declare("message.thinking", thinkingBlock(client) as never);
    return actions.provide({
      id: JUMP_ACTION,
      title: "Jump to live tail",
      keys: ["end"],
      keyScope: "transcript",
      run: () => control.jump(),
    });
  },
};
