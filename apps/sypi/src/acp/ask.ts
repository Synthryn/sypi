import { isRecord } from "../../../../packages/protocol/src/value-guards.ts";
import type { HeadlessEvent } from "../headless/watch.ts";

export type AskEvent = Extract<HeadlessEvent, { type: "ask_request" }>;

const SKIP = { optionId: "skip", name: "Skip", kind: "reject_once" } as const;

const request = (
  sessionId: string,
  askId: string,
  title: string,
  options: readonly { optionId: string; name: string; kind: string }[],
) => ({
  sessionId,
  toolCall: { toolCallId: `ask-${askId}`, title, kind: "other", status: "pending" },
  options,
});

/** The option the editor selected, or `undefined` when it was dismissed or answered something else. */
function selection(answer: unknown): string | undefined {
  const outcome = isRecord(answer) ? answer["outcome"] : undefined;
  return isRecord(outcome) &&
    outcome["outcome"] === "selected" &&
    typeof outcome["optionId"] === "string"
    ? outcome["optionId"]
    : undefined;
}

/**
 * Puts a question the agent asked to the editor through `session/request_permission`, the one
 * prompt the protocol has: a single-choice question lists its choices; a multiple-choice question
 * asks about each choice in turn (Allow = tick) until `cancelled()`; a free-text question cannot be typed there. `null`
 * means skipped: the question was dismissed, `skip` was chosen, an answer failed, or it is free text.
 */
export async function askQuestion(
  sessionId: string,
  event: AskEvent,
  send: (params: ReturnType<typeof request>) => Promise<unknown>,
  cancelled: () => boolean = () => false,
): Promise<{ selected: string[]; text: string } | null> {
  if (event.mode === "text" || event.options.length === 0) return null;
  try {
    if (event.mode === "single") {
      const answer = selection(
        await send(
          request(sessionId, event.askId, event.question, [
            ...event.options.map((name, index) => ({
              optionId: `choice-${index}`,
              name,
              kind: "allow_once",
            })),
            SKIP,
          ]),
        ),
      );
      const label = event.options[Number(answer?.replace("choice-", ""))];
      return answer?.startsWith("choice-") === true && label !== undefined
        ? { selected: [label], text: "" }
        : null;
    }
    const selected: string[] = [];
    for (const label of event.options) {
      if (cancelled()) return null;
      const answer = selection(
        await send(
          request(sessionId, event.askId, `${event.question}\nInclude "${label}"?`, [
            { optionId: "yes", name: "Yes", kind: "allow_once" },
            { optionId: "no", name: "No", kind: "reject_once" },
            { ...SKIP, name: "Skip the question" },
          ]),
        ),
      );
      if (answer === "yes") selected.push(label);
      else if (answer !== "no") return null;
    }
    return { selected, text: "" };
  } catch {
    return null;
  }
}
