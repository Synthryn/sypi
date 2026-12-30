import { isRecord } from "../../../../packages/protocol/src/value-guards.ts";
import { unanswered } from "../headless/print.ts";
import type { HeadlessEvent } from "../headless/watch.ts";

export type AskEvent = Extract<HeadlessEvent, { type: "ask_request" }>;

/**
 * SyPi's own question for a plugin cannot be shown here: say so in the chat rather than skip it
 * silently. `undefined` for a question the agent asked.
 */
export const pluginNotice = (event: AskEvent) =>
  event.origin === undefined
    ? undefined
    : {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `[sypi] ${unanswered(event.question)}` },
      };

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

function selection(answer: unknown): string | undefined {
  const outcome = isRecord(answer) ? answer["outcome"] : undefined;
  return isRecord(outcome) &&
    outcome["outcome"] === "selected" &&
    typeof outcome["optionId"] === "string"
    ? outcome["optionId"]
    : undefined;
}

/** Asks whether to compact the conversation; anything but a clear yes is a no. */
export async function askCompaction(
  sessionId: string,
  planId: string,
  send: (params: ReturnType<typeof request>) => Promise<unknown>,
): Promise<"once" | "decline"> {
  const title = "The conversation is nearly too long. Compact it?";
  try {
    const answer = selection(
      await send(
        request(sessionId, `compaction-${planId}`, title, [
          { optionId: "compact", name: "Compact", kind: "allow_once" },
          { optionId: "keep", name: "Do not compact", kind: "reject_once" },
        ]),
      ),
    );
    return answer === "compact" ? "once" : "decline";
  } catch {
    return "decline";
  }
}

/**
 * `session/request_permission` is the protocol's only prompt: a multiple choice asks once per
 * option and free text cannot be typed. `null` means skipped.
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
