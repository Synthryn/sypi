import { describe, expect, it } from "vitest";
import { replayEventProjection } from "../../../../../packages/protocol/src/event-projection.ts";
import {
  attachFixture,
  createFixtureRuntime,
  FIXTURE_NAMES,
  FIXTURE_SCRIPTS,
  HISTORY_LENGTH,
  manualClock,
  type FixtureOptions,
  type FixtureOutput,
  type FixtureScriptName,
} from "../../../../../apps/sypi/src/testing/fixture/index.ts";

const decoder = new TextDecoder();

function start(name: FixtureScriptName, extra: Partial<FixtureOptions> = {}) {
  const clock = manualClock();
  const runtime = createFixtureRuntime({ script: FIXTURE_SCRIPTS[name], clock, ...extra });
  const outputs: FixtureOutput[] = [];
  runtime.subscribe((output) => outputs.push(output));
  const done = runtime.run();
  return { clock, runtime, outputs, done };
}

async function play(name: FixtureScriptName) {
  const run = start(name, { autoApprove: { afterMs: 100, decision: "approved" } });
  await run.clock.drain();
  await run.done;
  return run;
}

const log = (outputs: readonly FixtureOutput[]) =>
  outputs.map((o) =>
    o.kind === "event" ? decoder.decode(o.frame) : JSON.stringify(o.kind === "entry" ? o.entry : o),
  );
const edit = (run: { outputs: readonly FixtureOutput[] }) =>
  run.outputs
    .flatMap((o) => (o.kind === "entry" && o.entry.id === "tool-edit-1" ? [o.entry] : []))
    .at(-1);
const events = (outputs: readonly FixtureOutput[]) =>
  outputs.flatMap((o) => (o.kind === "event" ? [o.event] : []));

describe("fixture runtime", () => {
  it.each(FIXTURE_NAMES)(
    "%s: the same script and clock give byte-identical output",
    async (name) => {
      const first = await play(name);
      const second = await play(name);
      expect(log(first.outputs)).toEqual(log(second.outputs));
      expect(first.outputs.length).toBeGreaterThan(2);
    },
  );

  it.each(FIXTURE_NAMES)("%s: frames replay through the client's projection", async (name) => {
    const { runtime, outputs } = await play(name);
    const { snapshotFrame } = runtime.initial();
    const frames = outputs.flatMap((o) => (o.kind === "event" ? [o.frame] : []));
    const replay = replayEventProjection(snapshotFrame, frames);
    expect(replay.status).toBe("applied");
    if (replay.status !== "applied") return;
    expect(replay.projection.runtime).toBe("quiescent");
    expect(replay.projection.waitingApprovals).toEqual([]);
    expect(replay.projection.submissions).toHaveLength(1);
    expect(replay.projection.cursor).toBe(String(frames.length));
  });

  it("emits nothing until the injected clock advances", async () => {
    const { clock, outputs, done } = start("answer");
    await clock.advance(0);
    const begun = outputs.length;
    expect(outputs.map((o) => o.kind)).toEqual(["entry", "event", "event", "entry"]);
    await clock.advance(14);
    expect(outputs).toHaveLength(begun);
    await clock.advance(1);
    expect(outputs).toHaveLength(begun + 1);
    await clock.drain();
    await done;
    expect(outputs.at(-1)).toMatchObject({ kind: "event", event: { kind: "runtime.quiescence" } });
  });

  it("streams a plain answer into one entry that grows then completes", async () => {
    const { outputs } = await play("answer");
    const states = outputs.flatMap((o) =>
      o.kind === "entry" && o.entry.id === "assistant-1" ? [o.entry] : [],
    );
    expect(states[0]).toMatchObject({ status: "running", content: "" });
    expect(states.at(-1)?.status).toBe("completed");
    const lengths = states.map((s) => s.content.length);
    expect(lengths).toEqual(lengths.toSorted((a, b) => a - b));
  });

  it("thinking comes before the answer", async () => {
    const { outputs } = await play("thinking");
    const ids = outputs.flatMap((o) => (o.kind === "entry" ? [o.entry.id] : []));
    expect(ids.indexOf("thinking-1")).toBeLessThan(ids.indexOf("assistant-1"));
    const kinds = new Set(outputs.flatMap((o) => (o.kind === "entry" ? [o.entry.kind] : [])));
    expect(kinds).toEqual(new Set(["user", "reasoning", "assistant"]));
  });

  it("waits for an approval decision and runs the edit only when approved", async () => {
    const approved = start("tools");
    await approved.clock.drain();
    expect(events(approved.outputs).at(-1)).toMatchObject({ kind: "approval.waiting" });
    expect(approved.runtime.resolveApproval("approved", "approval-1")).toBe(true);
    await approved.clock.drain();
    await approved.done;
    expect(edit(approved)?.status).toBe("completed");
    const bash = approved.outputs.flatMap((o) =>
      o.kind === "entry" && o.entry.id === "tool-bash-1" ? [o.entry] : [],
    );
    expect(bash.at(-1)?.content.split("\n").filter(Boolean)).toHaveLength(400);

    // Control: the same script with a denial does not edit.
    const denied = start("tools");
    await denied.clock.drain();
    denied.runtime.resolveApproval("denied", "approval-1");
    await denied.clock.drain();
    await denied.done;
    expect(edit(denied)).toMatchObject({ status: "failed", error: "edit denied" });
    expect(events(denied.outputs)).toContainEqual(
      expect.objectContaining({ kind: "approval.resolved", decision: "denied" }),
    );
  });

  it("bigdiff: one edit with three hunks whose headers match their lines, past the modal limit", async () => {
    const run = await play("bigdiff");
    const entry = run.outputs.flatMap((o) =>
      o.kind === "entry" && o.entry.id === "tool-edit-1" && o.entry.kind === "tool"
        ? [o.entry]
        : [],
    );
    const diff = String((JSON.parse(entry.at(-1)?.title ?? "{}") as { diff?: string }).diff);
    const lines = diff.split("\n");
    expect(lines.length).toBeGreaterThan(40);
    expect(lines.some((line) => line.length > 140)).toBe(true);
    const hunks = lines.join("\n").split(/^@@ /mu).slice(1);
    expect(hunks).toHaveLength(3);
    for (const hunk of hunks) {
      const [header = "", ...body] = hunk.split("\n");
      const [, oldCount, newCount] = /^-\d+,(\d+) \+\d+,(\d+) @@$/u.exec(header) ?? [];
      expect([Number(oldCount), Number(newCount)]).toEqual([
        body.filter((line) => line.startsWith(" ") || line.startsWith("-")).length,
        body.filter((line) => line.startsWith(" ") || line.startsWith("+")).length,
      ]);
    }
  });

  it("parallel tools run concurrently and finish in duration order", async () => {
    const { outputs } = await play("parallel");
    const done = outputs.flatMap((o) =>
      o.kind === "entry" && o.entry.kind === "tool" && o.entry.status === "completed"
        ? [o.entry.id]
        : [],
    );
    expect(done).toEqual(["tool-read-2", "tool-read-1", "tool-read-3"]);
    const running = outputs.flatMap((o) =>
      o.kind === "entry" && o.entry.kind === "tool" && o.entry.status === "running"
        ? [o.entry.id]
        : [],
    );
    expect(new Set(running.slice(0, 3)).size).toBe(3);
  });

  it("a failing tool fails the submission", async () => {
    const { outputs } = await play("failure");
    expect(outputs.flatMap((o) => (o.kind === "entry" ? [o.entry] : []))).toContainEqual(
      expect.objectContaining({ id: "tool-bash-1", status: "failed", error: "exit code 2" }),
    );
    expect(events(outputs)).toContainEqual(
      expect.objectContaining({ kind: "submission.terminal", outcome: "failed" }),
    );
  });

  it("cancellation stops the stream, marks it cancelled and emits nothing afterwards", async () => {
    const { outputs, clock } = await play("cancellation");
    const terminal = events(outputs).find((e) => e.kind === "submission.terminal");
    expect(terminal).toMatchObject({ outcome: "cancelled" });
    expect(events(outputs).some((e) => e.kind === "stream.completed")).toBe(false);
    const entries = outputs.flatMap((o) => (o.kind === "entry" ? [o.entry] : []));
    expect(entries.at(-1)).toMatchObject({ id: "assistant-1", status: "cancelled" });
    const count = outputs.length;
    await clock.advance(10_000);
    expect(outputs).toHaveLength(count);
  });

  it("an outside cancel interrupts a running script", async () => {
    const run = start("answer");
    await run.clock.advance(50);
    run.runtime.cancel();
    await run.clock.drain();
    await run.done;
    expect(events(run.outputs)).toContainEqual(
      expect.objectContaining({ kind: "submission.terminal", outcome: "cancelled" }),
    );
  });

  it("history starts with 10,000 messages and the turn appends to them", async () => {
    const clock = manualClock();
    const runtime = createFixtureRuntime({ script: FIXTURE_SCRIPTS.history, clock });
    expect(runtime.initial().transcript).toHaveLength(HISTORY_LENGTH);
    const attached = attachFixture(runtime);
    const run = { clock, done: runtime.run() };
    await run.clock.drain();
    await run.done;
    const { transcript, projection } = attached.snapshot.get();
    expect(transcript).toHaveLength(HISTORY_LENGTH + 2);
    expect(transcript.at(-1)).toMatchObject({ id: "assistant-1", status: "completed" });
    expect(projection.runtime).toBe("quiescent");
    attached.stop();
  });
});
