import { describe, expect, it } from "vitest";
import { ndjson, start } from "./harness.ts";

describe("sypi --mode ndjson handoff", () => {
  it("starts a new session from the conversation so far", async () => {
    const session = ndjson(await start());
    const ready = await session.next({ type: "ready" });
    session.input.send({ type: "prompt", id: "p", text: "remember the blue door" });
    await session.next({ type: "done" });
    session.input.send({ type: "handoff", id: "h", local: true });
    const reply = await Promise.race([
      session.next({ type: "response", id: "h" }),
      session.next({ type: "error", id: "h" }),
    ]);
    expect(reply).toMatchObject({ type: "response", command: "handoff", from: ready["sessionId"] });
    expect(reply["sessionId"]).not.toBe(ready["sessionId"]);
    expect(reply["seed"]).toContain("remember the blue door");
    session.input.end();
    await session.finished;
  });
});
