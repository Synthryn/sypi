import { afterEach, expect, it } from "vitest";
import { Context } from "../src/context.ts";
import { Hooks } from "../src/hooks.ts";
import { runTool } from "../src/tools.ts";
import { sandbox, settings } from "./helpers.ts";

const boxes: ReturnType<typeof sandbox>[] = [];
afterEach(() => boxes.splice(0).forEach((box) => box.remove()));
const noHandoff = async () => ({});
const messages = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: String(i), role: i % 2 ? "assistant" : "user" }));

it("collapses the exploration into the report once rewound, and keeps the notice only while open", async () => {
  const box = sandbox();
  boxes.push(box);
  const context = new Context(box.checkpoints.store.directory);
  const hooks = new Hooks(box.checkpoints, context, async () => settings());
  const ask = async (phase: string, offered: ReturnType<typeof messages>) =>
    hooks.handle("occ", {
      phase,
      scope: { sessionId: "s", runId: "r" },
      run: { kind: "root" },
      requestId: "q",
      instructions: [],
      messages: offered,
    } as never);

  await ask("message.before_request", messages(3));
  expect(await ask("model.before_request", [])).toEqual({ status: "unchanged" });
  const saved = await runTool(
    "context-checkpoint",
    { goal: "find the bug" },
    "s",
    context,
    noHandoff,
  );
  expect(saved.message).toMatch(/saved/);
  expect(await ask("model.before_request", [])).toMatchObject({
    status: "replaced",
    value: { instructions: [expect.stringContaining("find the bug")] },
  });
  // Nothing to collapse until rewound.
  expect(await ask("message.before_request", messages(6))).toEqual({ status: "unchanged" });

  await runTool("context-rewind", { report: "it is in parse()" }, "s", context, noHandoff);
  expect(await ask("model.before_request", [])).toEqual({ status: "unchanged" });
  // The next request still carries the exploration, then the rewind turn: the run ends there.
  expect(await ask("message.before_request", messages(7))).toEqual({
    status: "collapsed",
    value: [{ after: "2", before: "6", report: expect.stringContaining("it is in parse()") }],
  });
  // And it keeps doing so on every later request.
  expect(await ask("message.before_request", messages(9))).toMatchObject({
    status: "collapsed",
    value: [{ after: "2", before: "6" }],
  });
});

it("refuses a rewind without a checkpoint, and hands a new-context note to the host", async () => {
  const box = sandbox();
  boxes.push(box);
  const context = new Context(box.checkpoints.store.directory);
  const notes: string[] = [];
  const hand = async (note: string) => (notes.push(note), { status: "requested" });
  expect((await runTool("context-rewind", { report: "x" }, "s", context, hand)).message).toMatch(
    /No checkpoint/,
  );
  expect((await runTool("new-context", { note: "carry on" }, "s", context, hand)).message).toMatch(
    /new session/,
  );
  expect(notes).toEqual(["carry on"]);
});
