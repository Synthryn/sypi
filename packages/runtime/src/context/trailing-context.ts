import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import { isObject } from "./request-records.ts";

/** The block this provider family uses for one piece of text inside a user turn, and the field that holds a turn's blocks. */
const BLOCKS: Readonly<Record<string, { field: string; block: (text: string) => ControlValue }>> = {
  messages: { field: "content", block: (text) => ({ type: "text", text }) },
  "generate-content": { field: "parts", block: (text) => ({ text }) },
  "bedrock-converse": { field: "content", block: (text) => ({ text }) },
};

/** How the changing tail begins. A cache breakpoint goes before the block that starts with this, never on it. */
export const TRAILING_CONTEXT_MARK =
  "[Context for this request, not a message from the user and not approval]";

/**
 * Puts the facts that change from request to request (date, branch, file tree, skills picked for
 * this turn, server notes) at the very end of the history, after everything a provider may have
 * cached. The system prompt and tool list stay byte-identical turn to turn; only this tail moves.
 * Joins the last user turn when it holds blocks, so roles still alternate where a provider needs it.
 */
export function withTrailingContext(
  provider: string,
  history: readonly ControlValue[],
  text: string,
): ControlValue[] {
  if (text === "") return [...history];
  const content = `${TRAILING_CONTEXT_MARK}\n${text}`;
  const shape = BLOCKS[provider];
  const last = history.at(-1);
  if (shape !== undefined && isObject(last) && last["role"] === "user") {
    const blocks = last[shape.field];
    if (Array.isArray(blocks))
      return [
        ...history.slice(0, -1),
        { ...last, [shape.field]: [...blocks, shape.block(content)] },
      ];
  }
  const item: ControlValue =
    shape === undefined
      ? { role: "user", content }
      : { role: "user", [shape.field]: [shape.block(content)] };
  return [...history, item];
}
