import { afterEach, describe, expect, it } from "vitest";
import { ask, startOfflineRuntime, textsOf } from "./offline-runtime-fixture.ts";
import { eventually } from "../../../helpers/eventually.ts";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

describe("handing a session off against a real runtime", () => {
  it("summarizes on the model, links a new session, seeds it and leaves the original", async () => {
    const held = await startOfflineRuntime(cleanup);
    const first = held.session.sessionId;
    if (first === undefined) throw new Error("no session opened");
    await ask(held, first, "first question", "answer 1");
    const control = held.session.control;
    if (control.handoff === undefined) throw new Error("no handoff control");
    const calls = held.requests.length;

    const outcome = await control.handoff.summarize("handoff-1", {
      instructions: "Write the handoff summary.",
      material: "User: first question\n\nAssistant: answer 1",
      role: "fast",
    });
    expect(outcome.status).toBe("answered");
    // One request that is not part of the conversation: its own instructions and the material.
    expect(held.requests).toHaveLength(calls + 1);
    const body = held.requests[calls] ?? "";
    expect(body).toContain("Write the handoff summary.");
    expect(body).toContain("User: first question");

    const started = await control.handoff.start({ excerpt: "first" });
    if (!started.ok) throw new Error(started.reason);
    expect(started.sessionId).not.toBe(first);
    expect(held.session.sessionId).toBe(started.sessionId);
    expect(textsOf(held.client, started.sessionId)).toEqual([]);

    expect(await control.send("Summary: ship it")).toEqual({
      ok: true,
      submissionId: expect.any(String),
    });
    await eventually(() => expect(textsOf(held.client, started.sessionId)).toContain("answer 3"));
    const seeded = held.requests.at(-1) ?? "";
    expect(seeded).toContain("Summary: ship it");
    expect(seeded).not.toContain("first question");

    expect(await control.fork?.links()).toEqual([
      {
        sessionId: started.sessionId,
        parentSessionId: first,
        messageId: "handoff",
        excerpt: "first",
      },
    ]);
    // The session is listed once it has a message; then it can be named.
    const listed = (await control.library?.list())?.find((item) => item.id === started.sessionId);
    if (listed === undefined) throw new Error("the new session is not listed");
    expect(await control.library?.update(listed, { title: "Handoff from first" })).toMatchObject({
      ok: true,
    });

    await eventually(() => {
      held.client.flush();
      expect(
        Object.values(held.client.get().entities.runs).filter((run) => run.status === "running"),
      ).toEqual([]);
    });
    expect(await control.library?.resume?.({ id: first, title: null })).toEqual({
      ok: true,
      sessionId: first,
    });
    expect(textsOf(held.client, first)).toEqual(["first question", "answer 1"]);
  });

  it("refuses while a run is active and leaves no half-made session behind", async () => {
    const held = await startOfflineRuntime(cleanup);
    const first = held.session.sessionId;
    if (first === undefined) throw new Error("no session opened");
    await ask(held, first, "one", "answer 1");
    const release = held.hold();
    expect(await held.session.control.send("slow one")).toEqual({
      ok: true,
      submissionId: expect.any(String),
    });
    await eventually(() => expect(held.requests).toHaveLength(2));
    const before = (await held.session.control.library?.list())?.length;
    await eventually(async () => {
      const refused = await held.session.control.handoff?.start({ excerpt: "x" });
      expect(refused).toEqual({ ok: false, reason: expect.stringContaining("run is active") });
    });
    release();
    await eventually(() => expect(textsOf(held.client, first)).toContain("answer 2"));
    expect((await held.session.control.library?.list())?.length).toBe(before);
    expect(await held.session.control.fork?.links()).toEqual([]);
  });
});
