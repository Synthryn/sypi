import { useMemo, type ReactElement } from "react";
import { Slot } from "../../slots/slot.tsx";
import type { ClientStore } from "../../state/client-store.ts";
import { selectBlock, selectMessage } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { MarkedText } from "../find-bar/marked.tsx";
import { findMarks, useFound } from "../find-bar/marks.ts";
import { Contained } from "../../ui/contained.tsx";
import { CheckpointCard } from "./checkpoint-card.tsx";
import { MarkedReply, MessageMarkdown } from "./code-toolbar.tsx";
import { useRevealedText } from "./reveal.ts";
import { partsText, visibleParts } from "./visible.ts";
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
  // Set only while the find bar searches, so a reply is read a second time only then.
  const view = useStore(findMarks, (marks) => marks.view);
  const raw = block?.text;
  const parts = useMemo(
    () => (view === undefined || raw === undefined ? undefined : visibleParts(raw, view)),
    [raw, view],
  );
  const text = useMemo(() => (parts === undefined ? raw : partsText(parts)), [parts, raw]);
  const found = useFound(blockId, text);
  const shown = useRevealedText(block?.text ?? "", streaming);
  if (block === undefined) return null;
  return (
    <Contained what="This text" resetKeys={[shown, found]}>
      {found === undefined ? (
        <MessageMarkdown client={client} text={shown} streaming={streaming} />
      ) : parts === undefined ? (
        <MarkedText text={block.text} found={found} />
      ) : (
        <MarkedReply client={client} parts={parts} found={found} />
      )}
    </Contained>
  );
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
        <Contained key={id} what="This tool call">
          <ToolCall client={client} id={id} />
        </Contained>
      ))}
      <Contained what="The checkpoint">
        <CheckpointCard client={client} messageId={messageId} group={group} />
      </Contained>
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
