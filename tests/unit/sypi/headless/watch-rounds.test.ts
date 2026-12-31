import { describe, expect, it } from "vitest";
import {
  createRuntimeAdapter,
  type RuntimeView,
} from "../../../../apps/sypi/src/runtime/adapter.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { watchRun, type HeadlessEvent } from "../../../../apps/sypi/src/headless/watch.ts";

type Row = RuntimeView["transcript"][number];

const text = (id: string, status: "running" | "completed", content: string): Row => ({
  id,
  kind: "assistant",
  status,
  title: "assistant",
  content,
});
const round = (sequence: number, content: string) =>
  text(`segment-sub-${sequence}`, "completed", content);
const reply = (status: "running" | "completed", content: string) =>
  text("assistant-sub", status, content);
const tool: Row = {
  id: "tool-sub-1",
  kind: "tool",
  status: "completed",
  title: "1",
  content: "",
  tool: "read",
};

/** A watched run fed through the real adapter; the store is drawn only when a step says so. */
function setup(finalRead?: (saved: (...rows: Row[]) => void) => void) {
  const client = createClientStore({ schedule: () => () => undefined });
  const adapter = createRuntimeAdapter(client);
  const events: HeadlessEvent[] = [];
  let terminal: "completed" | null = null;
  const queued = (...transcript: Row[]): void =>
    adapter.ingest({
      profile: { label: "P" },
      projection: {
        identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
        submissions: [{ submissionId: "sub", disposition: "started", execution: null, terminal }],
        waitingApprovals: [],
        recent: [],
      } as unknown as RuntimeView["projection"],
      transcript,
    });
  const saved = (...transcript: Row[]): void => {
    queued(...transcript);
    client.flush();
  };
  const live = (assistant: string): void =>
    adapter.live({ sessionId: "s", submissionId: "sub", assistant });
  const draw = (assistant: string): void => {
    live(assistant);
    client.flush();
  };
  client.push({ type: "session.opened", sessionId: "s", seq: 1, title: "S" });
  client.switchSession("s");
  watchRun(
    client,
    (event) => events.push(event),
    finalRead && (() => Promise.resolve(finalRead(queued))),
  );
  saved();
  return {
    saved,
    live,
    draw,
    events,
    end: (...rows: Row[]) => {
      terminal = "completed";
      saved(...rows);
    },
    said: () => events.flatMap((event) => (event.type === "text" ? [event.text] : [])).join(""),
  };
}

describe("watchRun over several tool rounds", () => {
  it("writes the rest of a saved row that is longer than what streamed, once", () => {
    const run = setup();
    run.draw("w1 w2");
    run.saved(round(2, "w1 w2 w3 w4"), tool);
    expect(run.said()).toBe("w1 w2 w3 w4");
  });

  it("writes nothing for a saved row equal to what streamed", () => {
    const run = setup();
    run.draw("w1 w2");
    run.saved(round(2, "w1 w2"), tool);
    expect(run.said()).toBe("w1 w2");
  });

  it("writes nothing twice when a running row is older than the reply", () => {
    const run = setup();
    run.draw("w1 w2 w3");
    run.saved(reply("running", "w1"));
    run.draw("w1 w2 w3 w4");
    expect(run.said()).toBe("w1 w2 w3 w4");
  });

  it("keeps two rounds apart that begin alike and are drawn together", () => {
    const run = setup();
    run.draw("Let me");
    run.live("Let me read. ");
    run.saved(round(2, "Let me read. "), tool, reply("running", "Let me check."));
    expect(run.said()).toBe("Let me read. Let me check.");
  });

  it("does not write a closing reply again that was first read as a round", () => {
    const run = setup();
    run.draw("All");
    run.saved(round(2, "All done."));
    run.end(reply("completed", "All done."));
    expect(run.said()).toBe("All done.");
  });

  it("does not repeat a round whose saved row lacks the warning the reply opened with", () => {
    const run = setup();
    run.draw("[SyPi warning] Answered by B.\nw1");
    run.saved(round(2, "w1 w2"), tool);
    expect(run.said()).toBe("[SyPi warning] Answered by B.\nw1 w2");
  });
});

describe("watchRun when the saved text masks a secret", () => {
  it.each([
    ["key=abc123 is set", "key=[redacted] is set"],
    ["abc123", "[redacted]"],
    ["a abc123, b def456.", "a [redacted:1], b [redacted:2]."],
    ["-----BEGIN PRIVATE KEY-----\nab cd\n-----END PRIVATE KEY----- kept", "[redacted] kept"],
  ])("does not write %j again", (streamed, masked) => {
    const run = setup();
    run.draw(streamed);
    run.end(reply("completed", masked));
    expect(run.said()).toBe(streamed);
  });

  it("writes only the words that had not streamed", () => {
    const run = setup();
    run.draw("key=abc123 is");
    run.saved(round(2, "key=[redacted] is set, and c=[redacted] too. "), tool);
    run.draw("Next.");
    expect(run.said()).toBe("key=abc123 is set, and c=[redacted] too. Next.");
  });

  it("writes another round whole that begins with the same words", () => {
    const run = setup();
    run.draw("I use the file. ");
    run.end(round(2, "I use the file. "), reply("completed", "I use [redacted] now."));
    expect(run.said()).toBe("I use the file. I use [redacted] now.");
  });
});

describe("watchRun after a refused call", () => {
  it("writes the text of two refused calls and the answer, each once", () => {
    const run = setup();
    run.draw("One. ");
    run.draw("Two. ");
    run.draw("Three.");
    run.end(round(2, "One. "), round(4, "Two. "), reply("completed", "Three."));
    expect(run.said()).toBe("One. Two. Three.");
  });

  it("reads the rows back before done, so an answer that never streamed is written", async () => {
    const run = setup((saved) => saved(round(2, "One. "), reply("completed", "Two.")));
    run.draw("One. ");
    run.end();
    expect(run.events.some((event) => event.type === "done")).toBe(false);
    await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(run.said()).toBe("One. Two.");
    expect(run.events.at(-1)).toMatchObject({ type: "done", ok: true });
  });
});
