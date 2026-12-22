import { afterEach, expect, it } from "vitest";
import {
  absorbLoopedStream,
  configureLoopGuard,
  guardRound,
} from "../../../../packages/runtime/src/agent/loop-guard.ts";
import { takeRequestRefusal } from "../../../../packages/runtime/src/plugins/request-transforms.ts";
import { fixture } from "../plugins/request-transforms.fixture.ts";

type Journal = Parameters<typeof absorbLoopedStream>[0]["journal"];

afterEach(() => configureLoopGuard({ streamAbortRetries: 1 }));

/** A rule that objects to "FORBIDDEN" in a reply, or in a call's arguments when `source` says so. */
const watcher = (source: "text" | "tool-input" = "text") => ({
  id: "rules",
  phase: "stream.watch",
  handle: (input: Record<string, unknown>) =>
    input["source"] === source && String(input["text"]).includes("FORBIDDEN")
      ? { decision: "abort", reason: "no forbidden words", instruction: "Do not write that." }
      : { decision: "allow" },
});

const tick = () => new Promise<void>((done) => setImmediate(done));

/** A fake provider: streams `pieces` through the guard until the guard's signal stops it. */
async function stream(
  guard: ReturnType<typeof guardRound>,
  pieces: readonly string[],
  into: "text" | "tool-input" = "text",
) {
  let text = "";
  const sent: string[] = [];
  for (const piece of pieces) {
    if (guard.signal?.aborted) break;
    sent.push(piece);
    if (into === "text") guard.onProgress?.((text += piece));
    else guard.onToolInput?.(piece);
    // The provider keeps reading while the plugin answers.
    await tick();
  }
  return sent;
}

function journalOf() {
  const notes: string[] = [];
  const results: string[] = [];
  const journal = {
    conversation: {
      appendRecord: async (record: { content: { text: string } }) => {
        notes.push(record.content.text);
      },
    },
    recordResult: async (_scope: unknown, _id: string, outcome: string) => {
      results.push(outcome);
    },
  } as unknown as Journal;
  return { journal, notes, results };
}

const pieces = [
  "Fine so far. ",
  "x".repeat(300),
  " FORBIDDEN ",
  ...Array(20).fill("y".repeat(300)),
];

it("stops a reply mid-stream, drops it, and retries with the rule's instruction", async () => {
  const { admitted } = fixture([watcher()]);
  const guard = guardRound(admitted, "req", undefined, undefined);
  const sent = await stream(guard, pieces);
  expect(guard.tripped()).toBe(true);
  expect(sent.length).toBeLessThan(pieces.length);

  const { journal, notes, results } = journalOf();
  expect(
    await absorbLoopedStream({
      admitted,
      journal,
      requestId: "req",
      roundNumber: 1,
      recorded: false,
    }),
  ).toBe("retry");
  expect(results).toEqual(["cancelled"]);
  expect(notes.join()).toContain("Do not write that.");
  expect(notes.join()).toContain("no forbidden words");
});

it("watches the arguments of a streaming tool call, so a partial call is dropped too", async () => {
  const { admitted } = fixture([watcher("tool-input")]);
  const guard = guardRound(admitted, "req", undefined, undefined);
  await stream(guard, ['{"path":"a.ts","content":"', ...pieces], "tool-input");
  expect(guard.tripped()).toBe(true);
});

it("leaves a clean reply alone, and a person's stop", async () => {
  const { admitted } = fixture([watcher()]);
  const guard = guardRound(admitted, "req", undefined, undefined);
  await stream(
    guard,
    Array.from({ length: 30 }, (_, i) => `Sentence ${i} ${"w".repeat(i)} ok. `),
  );
  await guard.settle();
  expect(guard.tripped()).toBe(false);
  expect(guard.signal?.aborted).toBe(false);

  const person = new AbortController();
  const stopped = guardRound(admitted, "req", person.signal, undefined);
  person.abort();
  expect(stopped.tripped()).toBe(false);
});

it("retries once by default, then ends the turn with a notice; 0 retries none", async () => {
  const { admitted } = fixture([watcher()]);
  const { journal } = journalOf();
  const round = async (n: number) => {
    const guard = guardRound(admitted, `req${n}`, undefined, undefined);
    await stream(guard, pieces);
    return absorbLoopedStream({
      admitted,
      journal,
      requestId: `req${n}`,
      roundNumber: n,
      recorded: false,
    });
  };
  expect(await round(1)).toBe("retry");
  expect(await round(2)).toBe("refused");
  expect(takeRequestRefusal(admitted)).toContain("no forbidden words");

  configureLoopGuard({ streamAbortRetries: 0 });
  const none = fixture([watcher()]);
  const guard = guardRound(none.admitted, "req", undefined, undefined);
  await stream(guard, pieces);
  expect(
    await absorbLoopedStream({
      admitted: none.admitted,
      journal,
      requestId: "req",
      roundNumber: 1,
      recorded: false,
    }),
  ).toBe("refused");
});

it("costs nothing without a watching plugin, and a failing one is dropped", async () => {
  const none = fixture([]);
  expect(guardRound(none.admitted, "req", undefined, undefined).onToolInput).toBeUndefined();
  const broken = fixture([
    {
      id: "rules",
      phase: "stream.watch",
      handle: () => {
        throw new Error("boom");
      },
    },
  ]);
  const guard = guardRound(broken.admitted, "req", undefined, undefined);
  await stream(guard, pieces);
  expect(guard.tripped()).toBe(false);
});

/** Answers once `answer` resolves, like a plugin that is slower than the provider's stream. */
const slow = (answer: () => Promise<void> = tick, source: "text" | "tool-input" = "text") => {
  const rule = watcher(source);
  return {
    ...rule,
    handle: async (input: Record<string, unknown>) => {
      await answer();
      return rule.handle(input);
    },
  };
};

/** The executor's order: settle the guard, then run the tool only if the round stands. */
async function runsTool(guard: ReturnType<typeof guardRound>) {
  await guard.settle();
  return !guard.tripped();
}

it("honours an abort that the plugin answers after the stream ended, and a tool does not run", async () => {
  const { admitted } = fixture([slow(tick, "tool-input")]);
  const guard = guardRound(admitted, "req", undefined, undefined);
  // Whole arguments arrive at once, as with generate-content; the answer comes later.
  guard.onToolInput?.('{"cmd":"FORBIDDEN rm -rf"}');
  expect(guard.tripped()).toBe(false);
  expect(await runsTool(guard)).toBe(false);
  const { journal, notes } = journalOf();
  expect(
    await absorbLoopedStream({
      admitted,
      journal,
      requestId: "req",
      roundNumber: 1,
      recorded: false,
    }),
  ).toBe("retry");
  expect(notes.join()).toContain("Do not write that.");

  const clean = fixture([slow(tick, "tool-input")]);
  const control = guardRound(clean.admitted, "req", undefined, undefined);
  control.onToolInput?.('{"cmd":"ls"}');
  expect(await runsTool(control)).toBe(true);
});

it("catches a match in the last few characters, which no periodic question covers", async () => {
  const { admitted } = fixture([watcher()]);
  const guard = guardRound(admitted, "req", undefined, undefined);
  guard.onProgress?.("ok. FORBIDDEN");
  expect(guard.tripped()).toBe(false);
  expect(await runsTool(guard)).toBe(false);

  const clean = fixture([watcher()]);
  const control = guardRound(clean.admitted, "req", undefined, undefined);
  control.onProgress?.("ok. fine");
  expect(await runsTool(control)).toBe(true);
});

it("drops an answer that arrives after the round was accepted, so a later loop stop is not a plugin abort", async () => {
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  const { admitted } = fixture([slow(() => answered)]);
  const person = new AbortController();
  const late = guardRound(admitted, "req1", person.signal, undefined);
  late.onProgress?.("x FORBIDDEN y and more text");
  // Round ends without waiting (the person stopped it); the plugin answers afterwards.
  person.abort();
  await late.settle();
  answer();
  await tick();

  const looping = guardRound(admitted, "req2", undefined, undefined);
  looping.onProgress?.("do the same thing again. ".repeat(40));
  expect(looping.tripped()).toBe(true);
  const { journal, notes } = journalOf();
  expect(
    await absorbLoopedStream({
      admitted,
      journal,
      requestId: "req2",
      roundNumber: 2,
      recorded: false,
    }),
  ).toBe("retry");
  expect(notes.join()).toContain("repeating itself");
  expect(notes.join()).not.toContain("Stopped by");
});

it("forgets an abort whose round was retried without absorbing it, so a later loop stop is not a plugin abort", async () => {
  const { admitted } = fixture([slow()]);
  const overflowed = guardRound(admitted, "req1", undefined, undefined);
  overflowed.onProgress?.("x FORBIDDEN y");
  await overflowed.settle();
  expect(overflowed.tripped()).toBe(true);
  // The executor retries this round for a context overflow and never absorbs the abort.

  const looping = guardRound(admitted, "req2", undefined, undefined);
  looping.onProgress?.("do the same thing again. ".repeat(40));
  const { journal, notes } = journalOf();
  await absorbLoopedStream({
    admitted,
    journal,
    requestId: "req2",
    roundNumber: 2,
    recorded: false,
  });
  expect(notes.join()).toContain("repeating itself");
  expect(notes.join()).not.toContain("Stopped by");
});
