import { expect, it, vi } from "vitest";
import {
  beginPrepare,
  startPrepared,
  type PreparedSummary,
} from "../../../../packages/runtime/src/context/async-compaction.ts";
import { captureProviderRequestContext } from "../../../../packages/runtime/src/context/request-context.ts";
import { completeConversationSubmission } from "../../../../packages/runtime/src/context/request-conversation.ts";
import type { OpenJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import type { AdmittedSubmission } from "../../../../packages/runtime/src/context/request-records.ts";

const sessionId = "session-1";
const admitted = {
  admission: { profileId: "profile", scope: { identity: { sessionId }, submissionId: "s1" } },
} as unknown as AdmittedSubmission;
const prepared: PreparedSummary = {
  sources: ["1"],
  digest: "d",
  text: "summary",
  effectId: "effect",
  submissionId: "s1",
};

/** A journal whose submission can complete only once; `order` records what happened when. */
function fixture() {
  const order: string[] = [];
  const completeSubmission = vi.fn<() => Promise<boolean>>(async () => {
    order.push("complete");
    return true;
  });
  const journal = { conversation: { completeSubmission } } as unknown as OpenJournal;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  // A started preparation holds an open effect until the stubbed summary request returns.
  beginPrepare(journal, sessionId, "d", async () => {
    await gate;
    order.push("summary settled");
    return prepared;
  });
  startPrepared(journal, sessionId);
  return { journal, order, release };
}
const flush = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};

it("a submission completes only after the prepared summary beside it has settled", async () => {
  const { journal, order, release } = fixture();
  const done = completeConversationSubmission(journal, admitted);
  await flush();
  expect(order).toEqual([]);
  release();
  await done;
  expect(order).toEqual(["summary settled", "complete"]);
});

it("the next request's cut waits for the prepared summary to settle", async () => {
  const { journal, order, release } = fixture();
  let reached = false;
  // Inconsistent provider options fail right after the settle, which is all this probes.
  const cut = captureProviderRequestContext({
    journal,
    admitted,
    requestId: "r1",
    provider: "messages",
    accountBindingId: "binding",
    apiKey: "key",
    responsesService: "azure",
  }).catch(() => (reached = true));
  await flush();
  expect(reached).toBe(false);
  release();
  await cut;
  expect(reached).toBe(true);
  expect(order).toEqual(["summary settled"]);
});
