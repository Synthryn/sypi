import { expect, it } from "vitest";
import { parseAskRequest } from "../../../packages/protocol/src/event-decode.ts";

const QUESTION = {
  kind: "ask.requested",
  clientId: "dialog:notes",
  submissionId: "s-1",
  callId: "dialog-1",
  askId: "ask-1",
  mode: "single",
  question: "Permissions\nGive it permission in every folder?",
  options: [
    { label: "Give it permission", description: null },
    { label: "Don't allow", description: null },
  ],
  recommended: ["Don't allow"],
  deadline: 1_700_000_600_000,
} as const;

it("keeps a question whose timeout answers nothing, and an ordinary one without the mark", () => {
  expect(parseAskRequest({ ...QUESTION, timeoutAnswersNothing: true })).toEqual({
    ...QUESTION,
    timeoutAnswersNothing: true,
  });
  const plain = parseAskRequest(QUESTION);
  expect(plain).toEqual(QUESTION);
  expect(plain).not.toHaveProperty("timeoutAnswersNothing");
});

it("refuses a question whose no-answer mark is anything but true, as it refuses a malformed origin", () => {
  for (const mark of [false, "true", 1, null]) {
    expect(parseAskRequest({ ...QUESTION, timeoutAnswersNothing: mark })).toBeUndefined();
  }
  expect(parseAskRequest({ ...QUESTION, origin: "notes" })).toBeUndefined();
});
