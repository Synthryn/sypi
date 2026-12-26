import type { ReactElement } from "react";
import { Slot } from "../../slots/slot.tsx";
import type { ClientStore } from "../../state/client-store.ts";
import { selectBlock, selectMessage } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { MarkedText } from "../find-bar/marked.tsx";
import { useFound } from "../find-bar/marks.ts";
import { Contained } from "../../ui/contained.tsx";
import { CheckpointCard } from "./checkpoint-card.tsx";
import { MessageMarkdown } from "./code-toolbar.tsx";
import { useRevealedText } from "./reveal.ts";
import { ToolCall } from "./tool-call.tsx";

const PIECE = 8 * 1024;

/** One text element holds at most 64 KiB, and so does all text painted in one frame: a longer line becomes paragraphs. */
export function splitLong(text: string): string {
  if (text.length <= PIECE) return text;
  let fenced = false;
  return text
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/u.test(line)) fenced = !fenced;
      if (fenced || line.length <= PIECE) return line;
      const parts: string[] = [];
      for (let from = 0; from < line.length;) {
        const space = line.lastIndexOf(" ", from + PIECE);
        const to = line.length - from <= PIECE ? line.length : space > from ? space : from + PIECE;
        parts.push(line.slice(from, to));
        from = line[to] === " " ? to + 1 : to;
      }
      return parts.join("\n\n");
    })
    .join("\n");
}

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
  return (
    <Contained what="This text" resetKeys={[shown, found]}>
      {found === undefined ? (
        <MessageMarkdown client={client} text={splitLong(shown)} streaming={streaming} />
      ) : (
        <MarkedText text={block.text} found={found} />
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
