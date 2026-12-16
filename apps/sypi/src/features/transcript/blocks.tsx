import type { ReactElement } from "react";
import { Slot } from "../../slots/slot.tsx";
import type { ClientStore } from "../../state/client-store.ts";
import { selectBlock, selectMessage } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { MarkedText } from "../find-bar/marked.tsx";
import { useFound } from "../find-bar/marks.ts";
import { CheckpointCard } from "./checkpoint-card.tsx";
import { MessageMarkdown } from "./code-toolbar.tsx";
import { useRevealedText } from "./reveal.ts";
import { ToolCall } from "./tool-call.tsx";

function TextBlock({
  client,
  blockId,
  streaming,
}: {
  client: ClientStore;
  blockId: string;
  streaming: boolean;
}): ReactElement | null {
  const block = useStore(client, (s) => selectBlock(s, blockId));
  const found = useFound(blockId, block?.text);
  const shown = useRevealedText(block?.text ?? "", streaming);
  if (block === undefined) return null;
  if (found !== undefined) return <MarkedText text={block.text} found={found} />;
  return <MessageMarkdown client={client} text={shown} streaming={streaming} />;
}

export function ToolCalls({
  client,
  messageId,
  group = [messageId],
}: {
  client: ClientStore;
  messageId: string;
  group?: readonly string[];
}): ReactElement {
  const message = useStore(client, (s) => selectMessage(s, messageId));
  return (
    <>
      {message?.toolCallIds.map((id) => (
        <ToolCall key={id} client={client} id={id} />
      ))}
      <CheckpointCard client={client} messageId={messageId} group={group} />
    </>
  );
}

export function Block({
  client,
  blockId,
  streaming,
}: {
  client: ClientStore;
  blockId: string;
  streaming: boolean;
}): ReactElement | null {
  const kind = useStore(client, (s) => selectBlock(s, blockId)?.kind);
  const { config } = useEnvironment();
  if (kind === "thinking" && config.transcript.thinkingHidden) return null;
  if (kind === "thinking") return <Slot id="message.thinking" props={{ blockId }} />;
  return kind === undefined ? null : (
    <TextBlock client={client} blockId={blockId} streaming={streaming} />
  );
}
