import { join } from "node:path";
import { expect, test } from "vitest";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { caller, fixture } from "./child-work.fixture.ts";

test("a journal reopens after a child handoff raised the conversation counter", async () => {
  const f = await fixture();
  try {
    const child = await f.children.start(f.start("handoff"), caller, () => {});
    const result = await f.children.awaitChild(
      f.parent.execution.runId,
      child.child.execution.runId,
      caller,
      new AbortController().signal,
    );
    if (!result.result) throw new Error("child did not retain its result");
    await f.children.handoff(
      {
        kind: "child.handoff" as const,
        parentRunId: f.parent.execution.runId,
        childRunId: child.child.execution.runId,
        expectedContextRevision: f.parent.admission.sequence,
        expectedResultRevision: result.result.revision,
        handoffKey: "k",
        summary: "s",
      },
      caller,
      () => {},
    );
    await f.journal.close();
    const reopened = await openJournal(join(f.directory, "journal.sqlite"));
    expect((await reopened.children.read(f.parent.execution.runId))[0]?.handoffs).toHaveLength(1);
    await reopened.close();
  } finally {
    await f.close();
  }
});
