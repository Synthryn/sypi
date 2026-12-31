import { describe, expect, it } from "vitest";
import type { SessionForkLink } from "../../../../../apps/sypi/src/runtime/fork-control.ts";
import { FakeForks, mount, unmounts } from "./harness.tsx";
import { SESSION_TREE } from "../../../../../apps/sypi/src/features/fork/ids.ts";
import {
  SESSION_BRANCH_NEXT,
  SESSION_BRANCH_PREVIOUS,
} from "../../../../../apps/sypi/src/features/fork/index.tsx";

const branches = (): SessionForkLink[] => [
  { sessionId: "s003", parentSessionId: "s002", messageId: "assistant-1", excerpt: "done" },
  { sessionId: "s004", parentSessionId: "s002", messageId: "assistant-1", excerpt: "done" },
  { sessionId: "s001", parentSessionId: "s002", messageId: "assistant-2", excerpt: "tests" },
];

describe("branches of a message", () => {
  it("draws the place among the branches under the message where they differ, and nowhere else", async () => {
    const runtime = new FakeForks();
    runtime.links = branches();
    const diverges = await mount(runtime, {}, ["user-2"]);
    expect(diverges.frame()).toContain("‹");
    expect(diverges.frame()).toContain("1/3");
    expect(diverges.frame()).toContain("›");
    await diverges.view.unmount();
    unmounts.pop();
    const elsewhere = await mount(runtime, {}, ["user-1"]);
    expect(elsewhere.frame()).not.toContain("1/3");
  });

  it("clicking the arrow moves to the next branch", async () => {
    const runtime = new FakeForks();
    runtime.links = branches();
    const m = await mount(runtime, {}, ["user-2"]);
    await m.view.user.press(m.view.getByRole("button", { name: "Next branch" }));
    await m.settle();
    expect(runtime.served).toBe("s003");
    expect(m.client.get().activeSessionId).toBe("s003");
  });

  it("next and previous cycle through the sessions forked from the same message", async () => {
    const runtime = new FakeForks();
    runtime.links = branches();
    const m = await mount(runtime);
    await m.actions.run(SESSION_BRANCH_NEXT);
    expect(m.client.get().activeSessionId).toBe("s003");
    await m.actions.run(SESSION_BRANCH_NEXT);
    expect(m.client.get().activeSessionId).toBe("s004");
    await m.actions.run(SESSION_BRANCH_NEXT);
    expect(m.client.get().activeSessionId).toBe("s002");
    await m.actions.run(SESSION_BRANCH_PREVIOUS);
    expect(m.client.get().activeSessionId).toBe("s004");
  });

  it("says so when the session has no other branch", async () => {
    const runtime = new FakeForks();
    const m = await mount(runtime);
    expect(await m.actions.run(SESSION_BRANCH_NEXT)).toEqual({
      ok: false,
      reason: "This session has no other branch",
    });
    expect(m.client.get().activeSessionId).toBe("s002");
  });

  it("summarizes the branch left only when the setting asks", async () => {
    const runtime = new FakeForks();
    runtime.links = branches();
    const quiet = await mount(runtime);
    await quiet.actions.run(SESSION_BRANCH_NEXT);
    expect(runtime.summaries).toEqual([]);
    await quiet.view.unmount();
    unmounts.pop();

    runtime.served = "s002";
    const always = await mount(runtime, { fork: { summarizeOnSwitch: "always" } });
    await always.actions.run(SESSION_BRANCH_NEXT);
    expect(runtime.summaries).toHaveLength(1);
    expect(runtime.summaries[0]?.material).toContain("now test it");
    expect(runtime.summaries[0]?.material).not.toContain("build the thing");
    expect(runtime.sent).toHaveLength(1);
  });
});

const chain = (): SessionForkLink[] => [
  { sessionId: "s002", parentSessionId: "s001", messageId: "assistant-9", excerpt: "a" },
  { sessionId: "s003", parentSessionId: "s002", messageId: "assistant-2", excerpt: "b" },
  { sessionId: "s004", parentSessionId: "s001", messageId: "handoff", excerpt: "c" },
];

describe("the tree filter", () => {
  it("path keeps the line through the current session and drops its siblings' lines", async () => {
    const runtime = new FakeForks();
    runtime.links = chain();
    const m = await mount(runtime, { fork: { treeFilter: "path" } });
    await m.actions.run(SESSION_TREE);
    await m.settle();
    expect(m.frame()).toContain("Session 001");
    expect(m.frame()).toContain("Session 003");
    expect(m.frame()).not.toContain("Session 004");
  });

  it("forks drops handoff continuations", async () => {
    const runtime = new FakeForks();
    runtime.links = chain();
    const m = await mount(runtime, { fork: { treeFilter: "forks" } });
    await m.actions.run(SESSION_TREE);
    await m.settle();
    expect(m.frame()).toContain("Session 003");
    expect(m.frame()).not.toContain("Session 004");
  });
});
