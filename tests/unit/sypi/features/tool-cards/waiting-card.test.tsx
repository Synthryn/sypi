import { afterEach, describe, expect, it } from "vitest";
import { mount, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

const STUB = {
  id: "c1",
  name: "edit",
  input: "{}",
  output: "Tool result \u00b7 outcome unknown",
  ok: false,
  unknown: true,
};

describe("an edit that waits for approval", () => {
  it("says it waits for the user, then goes back to its own result once answered", async () => {
    const m = await mount([STUB]);
    expect(m.view.frame()).toContain("outcome unknown");
    m.emit({
      type: "approval.requested",
      sessionId: "s1",
      seq: 100,
      approvalId: "a1",
      toolCallId: "c1",
      prompt: "edit",
    });
    await m.settle();
    expect(m.view.frame()).toContain("Waiting for your approval");
    expect(m.view.frame()).not.toContain("outcome unknown");
    // Nothing to copy until there is a result.
    expect(m.view.frame()).not.toContain("copy diff");
    m.emit({
      type: "approval.resolved",
      sessionId: "s1",
      seq: 101,
      approvalId: "a1",
      approved: true,
    });
    await m.settle();
    expect(m.view.frame()).not.toContain("Waiting for your approval");
  });

  it("uses the user's own wording", async () => {
    const m = await mount([STUB], { approvals: { waiting: "Needs a decision from you" } });
    m.emit({
      type: "approval.requested",
      sessionId: "s1",
      seq: 100,
      approvalId: "a1",
      toolCallId: "c1",
      prompt: "edit",
    });
    await m.settle();
    expect(m.view.frame()).toContain("Needs a decision from you");
  });

  it("leaves another call's card alone", async () => {
    const m = await mount([STUB, { ...STUB, id: "c2" }]);
    m.emit({
      type: "approval.requested",
      sessionId: "s1",
      seq: 100,
      approvalId: "a1",
      toolCallId: "c2",
      prompt: "edit",
    });
    await m.settle();
    expect(m.view.frame()).toContain("outcome unknown");
    expect(m.view.frame()).toContain("Waiting for your approval");
  });
});
