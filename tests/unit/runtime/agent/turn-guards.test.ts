import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  configureLoopGuard,
  guardRound,
  noteAfterTools,
  repeatsItself,
} from "../../../../packages/runtime/src/agent/loop-guard.ts";
import {
  configureRecover,
  cutWhileStreaming,
  nudgeStoppedTurn,
} from "../../../../packages/runtime/src/agent/recover.ts";
import { configureRunTools, RunTools } from "../../../../packages/runtime/src/agent/run-tools.ts";
import {
  configureTodoReminders,
  continueBeforeSettle,
} from "../../../../packages/runtime/src/agent/settle.ts";
import type { FileToolCall } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import { todoSessionKey, TodoStore } from "../../../../packages/runtime/src/tools/todo.ts";

type Admitted = Parameters<typeof noteAfterTools>[0]["admitted"];
type Journal = Parameters<typeof noteAfterTools>[0]["journal"];

const identity = { runtimeId: "r", historyId: "h", sessionId: "s" };

/** A journal that keeps what the guards write, and an admission with the given context settings. */
function turn(options: { context?: Record<string, number>; child?: boolean } = {}) {
  const notes: string[] = [];
  const results: [string, string][] = [];
  const journal = {
    conversation: {
      appendRecord: async (record: { recordId: string; content: { text: string } }) => {
        notes.push(`${record.recordId}: ${record.content.text}`);
      },
    },
    recordResult: async (_scope: unknown, effectId: string, outcome: string) => {
      results.push([effectId, outcome]);
    },
  } as unknown as Journal;
  const admitted = {
    admission: {
      scope: { identity, clientId: "c", submissionId: "sub" },
      profileId: "p",
      profile: { profile: { sections: { context: { values: options.context ?? {} } } } },
      receipt: { queue: options.child ? { enqueue: { child: { snapshot: {} } } } : undefined },
    },
  } as unknown as Admitted;
  return { notes, results, journal, admitted };
}

const read = (path: string, callId: string) =>
  ({ kind: "read", callId, path }) as unknown as FileToolCall;
const wait = (callId: string) =>
  ({ kind: "wait", callId, args: { seconds: 5 } }) as unknown as FileToolCall;

const settle = (t: { admitted: Admitted; journal: Journal }) =>
  continueBeforeSettle({ admitted: t.admitted, journal: t.journal, requestId: "r" });

afterEach(() => {
  configureLoopGuard({
    loopGuard: true,
    loopGuardReasoning: true,
    toolLoopGuard: true,
    toolLoopThreshold: 5,
    toolLoopExempt: ["wait"],
  });
  configureRecover({ autoRecover: true });
  configureTodoReminders({ todoReminders: true, todoRemindersMax: 3 });
});

describe("reply loop guard", () => {
  it("flags a block of text repeated over and over, not text that only reuses words", () => {
    const looping = `Intro. ${"I will now check the file again to be sure. ".repeat(12)}`;
    expect(repeatsItself(looping)).toBe(true);
    const varied = Array.from(
      { length: 40 },
      (_, index) =>
        `Step ${index}: the ${index % 3 === 0 ? "parser" : "writer"} handles case ${index * 7}.`,
    ).join(" ");
    expect(varied.length).toBeGreaterThan(1000);
    expect(repeatsItself(varied)).toBe(false);
  });

  it("lets a block repeat three times, and ignores a run of one character", () => {
    expect(repeatsItself("Add a test for the edge case here. ".repeat(3).padEnd(500, "."))).toBe(
      false,
    );
    expect(repeatsItself("-".repeat(2000))).toBe(false);
  });

  it("aborts the stream of a looping reply and leaves a person's stop alone", () => {
    const { admitted } = turn();
    const seen: string[] = [];
    const guard = guardRound(admitted, "request-1", undefined, (text) => seen.push(text));
    let text = "";
    for (let step = 0; step < 40 && !guard.signal?.aborted; step++) {
      text += "Let me look at the file once more. ";
      guard.onProgress?.(text);
    }
    expect(guard.signal?.aborted).toBe(true);
    expect(guard.tripped()).toBe(true);
    expect(seen.length).toBeGreaterThan(0);

    const calm = guardRound(admitted, "request-1", undefined, undefined);
    for (let step = 0; step < 30; step++)
      calm.onProgress?.(`Sentence ${step}, ${"unique".repeat(step)} words follow ${step * step}. `);
    expect(calm.signal?.aborted).toBe(false);
    expect(calm.tripped()).toBe(false);

    const parent = new AbortController();
    const stopped = guardRound(admitted, "request-1", parent.signal, undefined);
    parent.abort();
    expect(stopped.tripped()).toBe(false);
  });

  it("stops a looping reasoning stream while the reply varies, and leaves varied reasoning alone", () => {
    const { admitted } = turn();
    const guard = guardRound(admitted, "request-1", undefined, undefined);
    let reasoning = "";
    for (let step = 0; step < 40 && !guard.signal?.aborted; step++) {
      guard.onProgress?.(`Reply part ${step} says ${"new".repeat(step)}. `);
      reasoning += "Hmm, I should check the file once more. ";
      guard.onReasoning?.(reasoning);
    }
    expect(guard.signal?.aborted).toBe(true);
    expect(guard.tripped()).toBe(true);

    const calm = guardRound(admitted, "request-1", undefined, undefined);
    let varied = "";
    for (let step = 0; step < 30; step++) {
      varied += `Thought ${step}, ${"unique".repeat(step)} idea follows ${step * step}. `;
      calm.onReasoning?.(varied);
    }
    expect(calm.signal?.aborted).toBe(false);

    configureLoopGuard({ loopGuardReasoning: false });
    expect(guardRound(admitted, "request-1", undefined, undefined).onReasoning).toBeUndefined();
  });

  it("lets moderate repetitive reasoning through that would stop a reply, and stops a real loop", () => {
    const { admitted } = turn();
    const row = "| 0x00 | 00 00 00 00 | pad |\n";
    const feed = (text: string, kind: "onReasoning" | "onProgress") => {
      const guard = guardRound(admitted, "request-1", undefined, undefined);
      for (let end = 64; end <= text.length; end += 64) guard[kind]?.(text.slice(0, end));
      return guard.signal?.aborted;
    };
    const dump = `Dump:\n${row.repeat(30)}`;
    expect(dump.length).toBeLessThan(1500);
    expect(feed(dump, "onProgress")).toBe(true);
    expect(feed(dump, "onReasoning")).toBe(false);
    expect(feed(`Dump:\n${row.repeat(80)}`, "onReasoning")).toBe(true);
  });

  it("does nothing when turned off", () => {
    configureLoopGuard({ loopGuard: false });
    const { admitted } = turn();
    const guard = guardRound(admitted, "request-1", undefined, undefined);
    expect(guard.signal).toBeUndefined();
    expect(guard.onProgress).toBeUndefined();
  });
});

describe("tool loop guard", () => {
  async function run(calls: readonly FileToolCall[][]) {
    const t = turn();
    for (const [index, batch] of calls.entries())
      await noteAfterTools({
        admitted: t.admitted,
        journal: t.journal,
        roundNumber: index + 1,
        calls: batch,
      });
    return t.notes;
  }

  it("notes the same call five times in a row", async () => {
    const notes = await run([1, 2, 3, 4, 5].map((n) => [read("a.ts", `c${n}`)]));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^continuation-note-5-tools: .*read call 5 times/);
  });

  it("stays quiet at four, when the arguments differ, and for an exempt tool", async () => {
    expect(await run([1, 2, 3, 4].map((n) => [read("a.ts", `c${n}`)]))).toEqual([]);
    expect(
      await run([1, 2, 3, 4, 5, 6].map((n) => [read(n === 3 ? "b.ts" : "a.ts", `c${n}`)])),
    ).toEqual([]);
    expect(await run([1, 2, 3, 4, 5, 6, 7].map((n) => [wait(`w${n}`)]))).toEqual([]);
  });

  it("counts calls made in one batch, and honours the threshold and the switch", async () => {
    configureLoopGuard({ toolLoopThreshold: 2 });
    expect(await run([[read("a.ts", "1"), read("a.ts", "2")]])).toHaveLength(1);
    configureLoopGuard({ toolLoopGuard: false });
    expect(await run([[read("a.ts", "1"), read("a.ts", "2")]])).toEqual([]);
  });

  it("adds the wrap-up instruction to a child at its soft budget, not before or for others", async () => {
    const batch = [read("a.ts", "x")];
    const child = turn({ context: { softRequestsPerChild: 3 }, child: true });
    for (const roundNumber of [1, 2, 3, 4])
      await noteAfterTools({ ...child, roundNumber, calls: [read(`f${roundNumber}`, "x")] });
    expect(child.notes).toHaveLength(1);
    expect(child.notes[0]).toMatch(/^continuation-note-3-tools: .*Wrap up/);

    const parent = turn({ context: { softRequestsPerChild: 3 } });
    await noteAfterTools({ ...parent, roundNumber: 3, calls: batch });
    expect(parent.notes).toEqual([]);

    const off = turn({ child: true });
    await noteAfterTools({ ...off, roundNumber: 3, calls: batch });
    expect(off.notes).toEqual([]);
  });
});

describe("stopped turn recovery", () => {
  it("nudges an empty reply twice, then asks", async () => {
    const t = turn();
    const outcomes = [];
    for (const roundNumber of [1, 2, 3])
      outcomes.push(await nudgeStoppedTurn({ ...t, roundNumber }));
    expect(outcomes).toEqual(["nudged", "nudged", "exhausted"]);
    expect(t.notes).toHaveLength(2);
    expect(t.results).toEqual([]);
  });

  it("closes a cut request as failed before nudging, and does nothing when off", async () => {
    const t = turn();
    expect(await nudgeStoppedTurn({ ...t, roundNumber: 1, cutRequestId: "req-1" })).toBe("nudged");
    expect(t.results).toEqual([["req-1", "failed"]]);
    configureRecover({ autoRecover: false });
    const other = turn();
    expect(await nudgeStoppedTurn({ ...other, roundNumber: 1 })).toBe("off");
    expect(other.notes).toEqual([]);
  });

  it("recognises a transport failure while streaming only", () => {
    expect(cutWhileStreaming({ error: { kind: "transport", phase: "stream" } })).toBe(true);
    expect(cutWhileStreaming({ error: { kind: "transport", phase: "connect" } })).toBe(false);
    expect(cutWhileStreaming({ error: { kind: "http" } })).toBe(false);
    expect(cutWhileStreaming({ status: "completed" })).toBe(false);
    expect(cutWhileStreaming(undefined)).toBe(false);
  });

  it("leaves a stream cut after text to the failure path, and nudges one cut before any text", () => {
    const error = { kind: "transport", phase: "stream" };
    expect(cutWhileStreaming({ text: "Partial answer", error })).toBe(false);
    expect(cutWhileStreaming({ text: "  ", error })).toBe(true);
    expect(cutWhileStreaming({ text: "", error })).toBe(true);
  });
});

describe("todo reminders", () => {
  let directory = "";
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "todo-reminders-"));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  function withTodos(items: string[], context?: Record<string, number>) {
    const t = turn(context === undefined ? {} : { context });
    const todos = new TodoStore(directory);
    todos.apply(todoSessionKey(identity), {
      op: "init",
      phases: [{ name: "Work", items }],
    } as never);
    configureRunTools(t.journal, new RunTools({ todos, heartbeatMs: 0 }));
    return t;
  }
  it("reminds up to the maximum while todos are open, then lets the turn end", async () => {
    configureTodoReminders({ todoRemindersMax: 2 });
    const t = withTodos(["write the parser", "add tests"]);
    expect([await settle(t), await settle(t), await settle(t)]).toEqual([true, true, false]);
    expect(t.notes[0]).toMatch(/2 unfinished todos[\s\S]*write the parser[\s\S]*add tests/);
  });

  it("does not remind when nothing is open, when off, or past the continuation limit", async () => {
    const done = turn();
    const store = new TodoStore(directory);
    configureRunTools(done.journal, new RunTools({ todos: store, heartbeatMs: 0 }));
    expect(await settle(done)).toBe(false);

    configureTodoReminders({ todoReminders: false });
    expect(await settle(withTodos(["a"]))).toBe(false);

    configureTodoReminders({ todoReminders: true });
    expect(await settle(withTodos(["a"], { maxContinuationsPerTurn: 0 }))).toBe(false);
    const limited = withTodos(["a"], { maxContinuationsPerTurn: 1 });
    expect([await settle(limited), await settle(limited)]).toEqual([true, false]);
  });
});
