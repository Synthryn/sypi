import { expect, it } from "vitest";

import { visibleTranscriptEntries } from "../../../../packages/runtime/src/service/application/transcript.ts";
import type { SavedSessionView } from "../../../../packages/runtime/src/storage/session-views.ts";

it("names an internal error and its reason instead of a cut-off reply", () => {
  const view = {
    identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
    clientId: "c",
    submissionId: "one",
    profileId: "p",
    sequence: "1",
    status: "reconciliation-required",
    effectStatus: "none",
    failure: "internal-error",
    detail: "tool result without a journal receipt",
  } as unknown as SavedSessionView;
  const content = visibleTranscriptEntries("p", [view], new Set())[0]?.entry.content;
  expect(content).toContain("SyPi hit an internal error");
  expect(content).toContain("Reason: tool result without a journal receipt");
  expect(content).not.toContain("cut off");
});
