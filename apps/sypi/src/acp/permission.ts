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

/**
 * The `session/request_permission` params for one runtime approval. The editor can allow it once,
 * allow it for the session (only when the runtime offers that), or deny; SyPi's lasting grants are
 * never given from here. A call that already shows a diff keeps it; otherwise the exact arguments
 * and the runtime's patch are the content.
 */
export function permissionRequest(
  sessionId: string,
  callId: string,
  event: Request,
  detail: ApprovalDetail | undefined,
  hasDiff: boolean,
): { sessionId: string; toolCall: Record<string, unknown>; options: readonly Option[] } {
  const body = [event.arguments, detail?.diff?.patch].filter(
    (part): part is string => part !== undefined && part !== "",
  );
  return {
    sessionId,
    toolCall: {
      toolCallId: callId,
      title: event.prompt === "" ? event.tool : event.prompt,
      kind: kindOf(event.tool),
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

/** The allow the editor chose among `offered`; `undefined` for a deny, a dismissed dialog or any other answer. */
export function picked(answer: unknown, offered: readonly Option[]): ApprovalChoice | undefined {
  const outcome = isRecord(answer) ? answer["outcome"] : undefined;
  const id =
    isRecord(outcome) && outcome["outcome"] === "selected" ? outcome["optionId"] : undefined;
  return (id === "once" || id === "session") && offered.some((option) => option.optionId === id)
    ? id
    : undefined;
}
