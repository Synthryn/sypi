import type { ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import type { ToolCallEntity } from "../../state/entities.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { kindOf, parseCall } from "../tool-cards/model.ts";
import { MessageMarkdown } from "./code-toolbar.tsx";

/**
 * The text of a finished write to `@reply`: the agent talking to the person while it keeps working.
 * Undefined for any other call, and for a reply the runtime refused (that stays an ordinary card).
 */
export function midTaskReply(call: ToolCallEntity): string | undefined {
  if (call.status !== "done" || kindOf(call.name) !== "write") return undefined;
  const { args } = parseCall(call.name, call.input);
  return args["path"] === "@reply" && typeof args["content"] === "string" && args["content"] !== ""
    ? args["content"]
    : undefined;
}

/** A reply the agent posted before its turn ended: Markdown under a small label that says so. */
export function MidTaskReply({
  client,
  text,
}: {
  readonly client: ClientStore;
  readonly text: string;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const { gap } = theme.spacing[config.density];
  return (
    <div className={`flex flex-col ${gap}`}>
      <span
        className={`self-start px-1 bg-info-soft text-info ${theme.radius.control} ${theme.typography.chrome}`}
      >
        {config.addresses.midReplyLabel}
      </span>
      <MessageMarkdown client={client} text={text} streaming={false} />
    </div>
  );
}
