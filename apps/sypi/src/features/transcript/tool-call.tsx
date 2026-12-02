import type { ReactElement } from "react";
import { Slot } from "../../slots/slot.tsx";
import type { ClientStore } from "../../state/client-store.ts";
import { selectToolCall } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { isNested } from "../tool-cards/nested-model.ts";
import { NestedCalls } from "../tool-cards/nested.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { MidTaskReply, midTaskReply } from "./mid-reply.tsx";

/** `tool.card.<kind>`: the kind is the tool name restricted to what a slot id allows. */
function toolSlot(name: string): string {
  const kind = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/^[^a-z]+/u, "");
  return `tool.card.${kind === "" ? "tool" : kind}`;
}

/**
 * One tool call's card with the calls made inside it (`<id>::<n>`) indented below. A nested call
 * is drawn only there, never at the top level of the transcript.
 */
export function ToolCall({ client, id }: { client: ClientStore; id: string }): ReactElement | null {
  const call = useStore(client, (s) => selectToolCall(s, id));
  const nested = useStore(client, (s) => isNested(s, id));
  const { config } = useEnvironment();
  if (call === undefined || nested) return null;
  // A failed call stays: its reason is what the user must see.
  if (config.chat.toolActivity === "hidden" && call.status !== "failed") return null;
  const reply = midTaskReply(call);
  if (reply !== undefined) return <MidTaskReply client={client} text={reply} />;
  return (
    <>
      <Slot id={toolSlot(call.name)} props={{ toolCallId: id }} />
      <NestedCalls client={client} toolCallId={id} />
    </>
  );
}
