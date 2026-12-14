import { expect, test, vi } from "vitest";
import { AgentInbox } from "../../../../packages/runtime/src/addresses/kinds-session.ts";
import { DEFAULT_CHILD_DELEGATION } from "../../../../packages/runtime/src/service/application/child-delegation-policy.ts";
import { personPoster } from "../../../../packages/runtime/src/sessions/child-steer.ts";
import type { ChildExecutionOutcome } from "../../../../packages/runtime/src/sessions/child-work.ts";
import { caller, fixture, gate } from "./child-work.fixture.ts";

const done: ChildExecutionOutcome = { outcome: "completed", text: "done", retirement: "quiescent" };
const settings = {
  isolation: true,
  autoApply: false,
  maxRuntimeMs: 0,
  delegation: { ...DEFAULT_CHILD_DELEGATION, maxDetached: 2 },
};

function personInbox() {
  const inbox = new AgentInbox();
  return { inbox, postFromPerson: personPoster(inbox) };
}

test("a steer reaches a running child's inbox as the person, without interrupting it", async () => {
  const release = gate<void>();
  const { inbox, postFromPerson } = personInbox();
  let aborted = false;
  const f = await fixture({
    settings,
    postFromPerson,
    execute: async (_admitted, _role, signal) => {
      signal.addEventListener("abort", () => (aborted = true));
      await release.promise;
      return done;
    },
  });
  try {
    const child = await f.children.start(f.start("a"), caller, () => {});
    const id = child.child.execution.runId;
    await vi.waitFor(() =>
      expect(f.published.findLast((s) => s.child.execution.runId === id)?.lifecycle).toBe(
        "running",
      ),
    );
    expect(await f.children.steerByUser(id, "look at src/")).toEqual({ delivery: "delivered" });
    expect(inbox.read(id)).toMatchObject([{ from: "the person", text: "look at src/" }]);
    // What the child's next request carries names the person, not an agent that is not the user.
    expect(inbox.context([id], "sub-1")).toBe(
      "From the person (the user), sent to you directly:\n> look at src/",
    );
    expect(aborted).toBe(false);
    expect(f.published.findLast((s) => s.child.execution.runId === id)?.lifecycle).toBe("running");
  } finally {
    release.resolve();
    await f.close();
  }
});

test("a steer for a child still waiting for a slot is queued", async () => {
  const release = gate<void>();
  const posted: string[] = [];
  const f = await fixture({
    settings,
    active: 1,
    postFromPerson: (_s, _c, text) => (posted.push(text), true),
    execute: async () => (await release.promise, done),
  });
  try {
    await f.children.start(f.start("a"), caller, () => {});
    const waiting = await f.children.start(f.start("b"), caller, () => {});
    expect(waiting.lifecycle).toBe("queued");
    expect(await f.children.steerByUser(waiting.child.execution.runId, "when you start")).toEqual({
      delivery: "queued",
    });
    expect(posted).toEqual(["when you start"]);
  } finally {
    release.resolve();
    await f.close();
  }
});

test("a finished child refuses a steer and points to Revive; it is neither posted to nor revived", async () => {
  const posted: string[] = [];
  const f = await fixture({
    settings,
    postFromPerson: (_s, _c, text) => (posted.push(text), true),
    execute: async () => done,
  });
  try {
    const child = await f.children.start(f.start("a"), caller, () => {});
    const id = child.child.execution.runId;
    await f.children.join(f.parent.execution.runId);
    const before = f.published.length;
    await expect(f.children.steerByUser(id, "one more thing")).rejects.toThrow("Revive");
    await expect(f.children.steerByUser("no-such-run", "hi")).rejects.toThrow("not kept");
    expect(posted).toEqual([]);
    expect(f.published.length).toBe(before);
    expect(f.published.findLast((s) => s.child.execution.runId === id)?.lifecycle).toBe("terminal");
  } finally {
    await f.close();
  }
});

test("the seventh steer in a minute is refused, while the parent agent's own limit is untouched", async () => {
  const release = gate<void>();
  const { inbox, postFromPerson } = personInbox();
  const f = await fixture({
    settings,
    postFromPerson,
    post: (session, child, text) => {
      try {
        inbox.post(child, "the agent that started you", text, false, `parent:${session}`);
        return true;
      } catch {
        return false;
      }
    },
    execute: async () => (await release.promise, done),
  });
  try {
    const child = await f.children.start(f.start("a"), caller, () => {});
    const id = child.child.execution.runId;
    for (let i = 0; i < 6; i++) await f.children.steerByUser(id, `note ${i}`);
    await expect(f.children.steerByUser(id, "note 6")).rejects.toThrow("too many messages");
    // The agent that started the child still writes: its limit is its own.
    const message = (text: string) =>
      f.children.message(
        { kind: "child.message", parentRunId: f.parent.execution.runId, childRunId: id, text },
        caller,
        () => {},
      );
    for (let i = 0; i < 6; i++)
      expect(await message(`agent ${i}`)).toMatchObject({ delivery: "queued" });
    expect(inbox.read(id)).toHaveLength(12);
  } finally {
    release.resolve();
    await f.close();
  }
});
