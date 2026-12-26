import { useEffect, useState, type ReactElement } from "react";
import { createSlotRegistry } from "../../../slots/registry.ts";
import { SlotsProvider } from "../../../slots/slot.tsx";
import type { UiEvent } from "../../../state/events.ts";
import { createClientStore } from "../../../state/client-store.ts";
import { createStore } from "../../../state/create-store.ts";
import { useFeedEdge } from "../../../ui/transcript-layout.ts";
import { useEnvironment } from "../../../theme/context.tsx";
import { MessageItem } from "../../transcript/message.tsx";
import { declareMessages } from "../../transcript/index.ts";
import type { TurnMetas } from "../../transcript/turn-meta.ts";
import { declareCards } from "../../tool-cards/index.tsx";

const SESSION = "preview";
const REPLY = ["Changed `src/app.ts`:", "", "```ts", "export const answer = 42;", "```"].join("\n");

/** A small conversation held in its own store, drawn by the real message and tool card views. */
function createSample() {
  const now = Date.now();
  const client = createClientStore({ schedule: () => () => undefined });
  const slots = createSlotRegistry();
  const metas = createStore<TurnMetas>({
    user: { at: now - 150_000 },
    reply: {
      at: now - 140_000,
      model: "model",
      startedAt: now - 150_000,
      endedAt: now - 140_000,
      tokens: 1200,
    },
  });
  declareMessages(slots, client, metas);
  declareCards(slots, client);
  client.switchSession(SESSION);
  let seq = 0;
  const base = () => ({ sessionId: SESSION, seq: ++seq });
  const events: UiEvent[] = [
    { ...base(), type: "message.started", messageId: "user", role: "user" },
    {
      ...base(),
      type: "block.delta",
      messageId: "user",
      blockId: "u1",
      text: "Rename the helper.",
    },
    { ...base(), type: "message.started", messageId: "reply", role: "assistant" },
    {
      ...base(),
      type: "block.delta",
      messageId: "reply",
      blockId: "r0",
      kind: "thinking",
      text: "Look for the helper's callers first.",
    },
    { ...base(), type: "block.delta", messageId: "reply", blockId: "r1", text: REPLY },
    {
      ...base(),
      type: "toolcall.started",
      messageId: "reply",
      toolCallId: "t1",
      name: "command",
      input: "ls src",
    },
    { ...base(), type: "toolcall.output", toolCallId: "t1", text: "app.ts\nui.ts" },
    { ...base(), type: "toolcall.finished", toolCallId: "t1", ok: true, exitCode: 0 },
  ];
  client.push(...events);
  client.flush();
  return { client, slots };
}

export function Conversation(): ReactElement {
  const [sample] = useState(createSample);
  const edge = useFeedEdge();
  useEffect(() => () => sample.client.dispose(), [sample]);
  return (
    <SlotsProvider value={sample.slots}>
      <div className={`flex flex-col bg-canvas ${edge}`}>
        <MessageItem client={sample.client} messageId="user" />
        <MessageItem client={sample.client} messageId="reply" />
      </div>
    </SlotsProvider>
  );
}

export function Field(): ReactElement {
  const { config } = useEnvironment();
  return <span className="text-subtle">{config.labels.composerPlaceholder}</span>;
}
