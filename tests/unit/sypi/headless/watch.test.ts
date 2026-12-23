import { describe, expect, it } from "vitest";
import { replayEventProjection } from "../../../../packages/protocol/src/event-projection.ts";
import { createRuntimeAdapter } from "../../../../apps/sypi/src/runtime/adapter.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { watchRun, type HeadlessEvent } from "../../../../apps/sypi/src/headless/watch.ts";
import { eventually } from "../../../helpers/eventually.ts";

const execution = (runId: string) => ({
  profileId: "p",
  runId,
  generation: "g",
  configRevision: "c",
});

const projection = (state: Record<string, unknown>) => {
  const replay = replayEventProjection(
    new TextEncoder().encode(
      `${JSON.stringify({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
        cursor: "0",
        state: { completedStreams: [], runtime: "active", ...state },
        recent: [],
      })}\n`,
    ),
    [],
  );
  if (replay.status !== "applied") throw new Error("test snapshot must be valid");
  return replay.projection;
};

const detail = { tool: "command", arguments: "argv: x", scope: "x" };

describe("watchRun approvals", () => {
  it("reports only the approvals the run itself raised", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    const adapter = createRuntimeAdapter(client);
    const profile = { label: "P" };
    adapter.ingest({
      profile,
      projection: projection({ submissions: [], waitingApprovals: [] }),
      transcript: [],
    });
    const events: HeadlessEvent[] = [];
    watchRun(client, (event) => events.push(event));
    adapter.ingest({
      profile,
      projection: projection({
        submissions: [
          {
            submissionId: "sub-1",
            clientId: "c",
            disposition: "started",
            execution: execution("run-a"),
            terminal: null,
          },
        ],
        waitingApprovals: [
          {
            approvalId: "own",
            submissionId: "sub-1",
            clientId: "c",
            execution: execution("run-a"),
          },
        ],
      }),
      transcript: [
        { id: "tool-sub-1-1", kind: "tool", status: "running", tool: "command", content: "" },
      ],
      // One approval from the run's own execution (a package's), one from another session's.
      waitingElsewhere: ["package", "foreign"],
      approvalRuns: { package: "run-a", foreign: "run-other" },
      approvalDetails: { own: detail, package: detail, foreign: detail },
    });
    client.flush();
    const asked = events.flatMap((event) =>
      event.type === "approval_request" ? [event.approvalId] : [],
    );
    expect(asked.toSorted()).toEqual(["own", "package"]);
    // The TUI still lists the other session's request.
    expect(client.get().entities.approvals["foreign"]?.status).toBe("pending");
  });
});

describe("watchRun runs", () => {
  it("ignores a run another session starts on the same runtime", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    client.push({ type: "session.opened", sessionId: "s1", seq: 1, title: "Mine" });
    client.push({ type: "session.opened", sessionId: "s2", seq: 1, title: "Other" });
    client.switchSession("s1");
    const events: HeadlessEvent[] = [];
    watchRun(client, (event) => events.push(event));
    client.push({ type: "run.started", sessionId: "s2", seq: 2, runId: "foreign" });
    client.push({
      type: "run.finished",
      sessionId: "s2",
      seq: 3,
      runId: "foreign",
      status: "done",
    });
    client.flush();
    expect(events).toEqual([]);
    client.push({ type: "run.started", sessionId: "s1", seq: 2, runId: "mine" });
    client.push({ type: "run.finished", sessionId: "s1", seq: 3, runId: "mine", status: "done" });
    client.flush();
    expect(events).toEqual([{ type: "done", ok: true, awaitingAsyncWork: false, runs: 1 }]);
  });
});

/** A watched run whose one tool call has ended with its outcome not yet known. */
const unknownCall = (readback?: () => Promise<void>) => {
  const client = createClientStore({ schedule: () => () => undefined });
  let seq = 0;
  const push = (event: Record<string, unknown>) =>
    client.push({ sessionId: "s", seq: ++seq, ...event } as never);
  push({ type: "session.opened", title: "S" });
  client.switchSession("s");
  const finished: string[] = [];
  watchRun(
    client,
    (event) => {
      if (event.type === "tool_finished") finished.push(event.status);
      if (event.type === "done") finished.push("end of run");
    },
    readback,
  );
  push({ type: "run.started", runId: "sub" });
  push({ type: "message.started", messageId: "m", role: "assistant" });
  push({ type: "toolcall.started", messageId: "m", toolCallId: "t", name: "command", input: "" });
  push({ type: "toolcall.finished", toolCallId: "t", ok: false, unknown: true });
  client.flush();
  return { client, push, finished };
};

describe("watchRun tool calls", () => {
  it("reports a call once when its result follows an unknown outcome", () => {
    const { client, push, finished } = unknownCall();
    push({ type: "toolcall.finished", toolCallId: "t", ok: true });
    client.flush();
    push({ type: "run.finished", runId: "sub", status: "done" });
    client.flush();
    expect(finished).toEqual(["done", "end of run"]);
  });

  it("reports an outcome that stays unknown once the run has ended and been read back", async () => {
    const { client, push, finished } = unknownCall(async () => undefined);
    push({ type: "run.finished", runId: "sub", status: "done" });
    client.flush();
    expect(finished).toEqual([]);
    await eventually(() => expect(finished).toEqual(["unknown", "end of run"]));
  });
});

describe("watchRun failure", () => {
  it("reads back a failed run's reply before ending, and names its cause", async () => {
    const client = createClientStore({ schedule: () => () => undefined });
    let seq = 0;
    const push = (event: Record<string, unknown>) =>
      client.push({ sessionId: "s", seq: ++seq, ...event } as never);
    push({ type: "session.opened", title: "S" });
    client.switchSession("s");
    const events: HeadlessEvent[] = [];
    let readbacks = 0;
    const readback = async () => {
      readbacks += 1;
      const messageId = "assistant-sub";
      push({ type: "message.failed", messageId, unknown: true });
      push({
        type: "block.delta",
        messageId,
        blockId: `${messageId}:text`,
        kind: "text",
        text: "Could not connect to the provider.\nReason: proxy p:1 refused the connection",
      });
    };
    watchRun(client, (event) => events.push(event), readback);
    push({ type: "run.started", runId: "sub" });
    push({ type: "run.finished", runId: "sub", status: "failed" });
    client.flush();
    // The run's end beat its failed reply: nothing is reported until the readback brings it.
    expect(events.filter((event) => event.type === "done")).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(readbacks).toBe(1);
    expect(events.filter((event) => event.type === "done")).toEqual([
      {
        type: "done",
        ok: false,
        error:
          "the model's turn failed: Could not connect to the provider. Reason: proxy p:1 refused the connection",
        awaitingAsyncWork: false,
        runs: 1,
      },
    ]);
  });
});

describe("watchRun text", () => {
  it("reports a tool turn's text once and the reply after it in full", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    let seq = 0;
    const push = (event: Record<string, unknown>) =>
      client.push({ sessionId: "s", seq: ++seq, ...event } as never);
    push({ type: "session.opened", title: "S" });
    client.switchSession("s");
    const events: HeadlessEvent[] = [];
    watchRun(client, (event) => events.push(event));
    const live = { messageId: "assistant-sub", blockId: "assistant-sub:text", kind: "text" };
    const round = (n: number, text: string) => {
      const messageId = `segment-sub-${n}`;
      push({ type: "message.started", messageId, role: "assistant" });
      push({ type: "block.delta", messageId, blockId: `${messageId}:text`, kind: "text", text });
      // The recorded round takes over from the live reply that streamed it.
      push({ type: "block.delta", ...live, text: "", replace: true });
      client.flush();
    };
    push({ type: "run.started", runId: "sub" });
    push({ type: "message.started", messageId: "assistant-sub", role: "assistant" });
    push({ type: "block.delta", ...live, text: "I'll read the package.json file." });
    client.flush();
    round(0, "I'll read the package.json file.");
    // The next round streams into the emptied live reply: shorter than the text it held before.
    push({ type: "block.delta", ...live, text: "The name is demo." });
    client.flush();
    round(1, "The name is demo.");
    push({ type: "run.finished", runId: "sub", status: "done" });
    client.flush();
    const text = events.flatMap((event) => (event.type === "text" ? [event.text] : []));
    expect(text.join("")).toBe("I'll read the package.json file.The name is demo.");
  });

  it("reports a new live reply in full while a spent reply's round row is still pending", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    let seq = 0;
    const push = (event: Record<string, unknown>) =>
      client.push({ sessionId: "s", seq: ++seq, ...event } as never);
    push({ type: "session.opened", title: "S" });
    client.switchSession("s");
    const events: HeadlessEvent[] = [];
    watchRun(client, (event) => events.push(event));
    const live = { messageId: "assistant-sub", blockId: "assistant-sub:text", kind: "text" };
    push({ type: "run.started", runId: "sub" });
    push({ type: "message.started", messageId: "assistant-sub", role: "assistant" });
    push({ type: "block.delta", ...live, text: "I'll read the file." });
    client.flush();
    // The live reply is emptied before its round row shows up.
    push({ type: "block.delta", ...live, text: "", replace: true });
    client.flush();
    // Another turn's reply starts with a chunk that ends the spent text.
    const other = { messageId: "assistant-next", blockId: "assistant-next:text", kind: "text" };
    push({ type: "message.started", messageId: "assistant-next", role: "assistant" });
    push({ type: "block.delta", ...other, text: "." });
    client.flush();
    push({ type: "block.delta", ...other, text: "Done." });
    client.flush();
    push({ type: "run.finished", runId: "sub", status: "done" });
    client.flush();
    const text = events.flatMap((event) => (event.type === "text" ? [event.text] : []));
    expect(text.join("")).toBe("I'll read the file..Done.");
  });
});
