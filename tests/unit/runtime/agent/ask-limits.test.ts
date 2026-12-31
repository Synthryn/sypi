import { expect, it } from "vitest";
import { MAX_ACTIVITY_TEXT } from "../../../../packages/protocol/src/event-contract.ts";
import { parseAskArguments } from "../../../../packages/runtime/src/tools/ask.ts";

const ask = (length: { question?: number; label?: number; description?: number }) =>
  parseAskArguments({
    question: "q".repeat(length.question ?? 1),
    mode: "single",
    options: [
      { label: "l".repeat(length.label ?? 1), description: "d".repeat(length.description ?? 1) },
      { label: "other", description: null },
    ],
    recommended: ["l".repeat(length.label ?? 1)],
    timeoutSeconds: null,
  });

it.each(["question", "label", "description"] as const)(
  "asks with the whole %s, and refuses one a client cannot show instead of cutting it",
  (part) => {
    const whole = ask({ [part]: MAX_ACTIVITY_TEXT });
    const text = { question: whole?.question, ...whole?.options[0] }[part];
    expect(text).toHaveLength(MAX_ACTIVITY_TEXT);
    expect(whole?.recommended).toEqual([whole?.options[0]?.label]);
    expect(ask({ [part]: MAX_ACTIVITY_TEXT + 1 })).toBeUndefined();
  },
);
