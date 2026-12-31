import { isRecord } from "../../../../packages/protocol/src/value-guards.ts";
import type { ApprovalChoice } from "../runtime/control.ts";
import type { ApprovalDetail } from "../state/entities.ts";
import type { HeadlessEvent } from "../headless/watch.ts";
import { kindOf } from "./mapping.ts";

type Request = Extract<HeadlessEvent, { type: "approval_request" }>;

interface Option {
  readonly optionId: string;
  readonly name: string;
  readonly kind: string;
}

/** Said with a change of which the runtime sent only the start. */
const CUT = "The change is longer than what is shown here.";

const said = (part: string | undefined): part is string => part !== undefined && part !== "";

/** SyPi's lasting grants are never offered to the editor: once, this session, or deny. */
export function permissionRequest(
  sessionId: string,
  callId: string,
  event: Request,
  detail: ApprovalDetail | undefined,
  hasDiff: boolean,
  /** The name of the tool call that waits, when there is one. */
  tool: string = event.tool,
): { sessionId: string; toolCall: Record<string, unknown>; options: readonly Option[] } {
  const unshown = [event.unshown, detail?.diff?.truncated === true ? CUT : undefined]
    .filter(said)
    .join(" ");
  const body = [event.arguments, unshown, detail?.diff?.patch].filter(said);
  return {
    sessionId,
    toolCall: {
      toolCallId: callId,
      // The runtime's prompt is often just a call id, which tells the person nothing.
      title: hasDiff && unshown !== "" ? `${tool}: ${unshown}` : tool,
      kind: kindOf(tool),
      status: "pending",
      rawInput: { tool: event.tool, arguments: event.arguments, scope: event.scope },
      ...(hasDiff || body.length === 0
        ? {}
        : {
            content: [{ type: "content", content: { type: "text", text: body.join("\n\n") } }],
          }),
    },
    options: [
      { optionId: "once", name: "Allow once", kind: "allow_once" },
      ...(detail?.session === true
        ? [{ optionId: "session", name: "Allow for this session", kind: "allow_always" }]
        : []),
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ],
  };
}

export function picked(answer: unknown, offered: readonly Option[]): ApprovalChoice | undefined {
  const outcome = isRecord(answer) ? answer["outcome"] : undefined;
  const id =
    isRecord(outcome) && outcome["outcome"] === "selected" ? outcome["optionId"] : undefined;
  return (id === "once" || id === "session") && offered.some((option) => option.optionId === id)
    ? id
    : undefined;
}
