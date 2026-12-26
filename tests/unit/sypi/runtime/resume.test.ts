import { afterEach, describe, expect, it } from "vitest";
import { ask, startOfflineRuntime, textsOf } from "./offline-runtime-fixture.ts";
import { eventually } from "../../../helpers/eventually.ts";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

describe("switching the served session against a real runtime", () => {
  it("resumes a stored session so the next prompt continues it, and /new starts another", async () => {
    const held = await startOfflineRuntime(cleanup);
    const first = held.session.sessionId;
    if (first === undefined) throw new Error("no session opened");
    await ask(held, first, "first question", "answer 1");

    const fresh = await held.session.control.newSession?.();
    if (fresh === undefined || !fresh.ok) throw new Error(JSON.stringify(fresh));
    expect(fresh.sessionId).not.toBe(first);
    expect(held.session.sessionId).toBe(fresh.sessionId);
    await ask(held, fresh.sessionId, "second question", "answer 2");
    // The new session knows nothing of the first one's conversation.
    expect(held.requests[1]).not.toContain("first question");

    const resumed = await held.session.control.library?.resume?.({ id: first, title: null });
    expect(resumed).toEqual({ ok: true, sessionId: first });
    expect(held.session.sessionId).toBe(first);
    await ask(held, first, "third question", "answer 3");
    // The continuation carries the earlier turn and not the other session's.
    expect(held.requests[2]).toContain("first question");
    expect(held.requests[2]).toContain("answer 1");
    expect(held.requests[2]).not.toContain("second question");
    expect(textsOf(held.client, first)).toEqual([
      "first question",
      "answer 1",
      "third question",
      "answer 3",
    ]);
  });

  it("refuses to leave a session while a run is active, then switches once it ended", async () => {
    const held = await startOfflineRuntime(cleanup);
    const first = held.session.sessionId;
    if (first === undefined) throw new Error("no session opened");
    await ask(held, first, "one", "answer 1");
    const fresh = await held.session.control.newSession?.();
    if (fresh === undefined || !fresh.ok) throw new Error(JSON.stringify(fresh));
    const release = held.hold();
    expect(await held.session.control.send("slow one")).toEqual({
      ok: true,
      submissionId: expect.any(String),
    });
    await eventually(() => expect(held.requests).toHaveLength(2));
    await eventually(async () => {
      const refused = await held.session.control.library?.resume?.({ id: first, title: null });
      expect(refused).toEqual({ ok: false, reason: expect.stringContaining("run is active") });
    });
    expect(held.session.sessionId).toBe(fresh.sessionId);
    release();
    await eventually(() => expect(textsOf(held.client, fresh.sessionId)).toContain("answer 2"));
    await eventually(async () => {
      expect(await held.session.control.library?.resume?.({ id: first, title: null })).toEqual({
        ok: true,
        sessionId: first,
      });
    });
  });
});
