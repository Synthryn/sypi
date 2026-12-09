import { expect, it } from "vitest";
import { applyCollapses } from "../../../../packages/runtime/src/plugins/request-collapse.ts";
import {
  RequestTransformRefusal,
  transformRequestMessages,
} from "../../../../packages/runtime/src/plugins/request-transforms.ts";
import { fixture } from "./request-transforms.fixture.ts";

const messages = [
  { id: "1", role: "user" as const, text: "fix it" },
  { id: "2", role: "assistant" as const, text: "marking a point" },
  { id: "3", role: "assistant" as const, text: "reading" },
  { id: "4", role: "assistant" as const, text: "done reading" },
  { id: "5", role: "user" as const, text: "thanks, now ship" },
];
const collapsing = (value: unknown) =>
  fixture([
    { id: "c", phase: "message.before_request", handle: () => ({ status: "collapsed", value }) },
  ]).admitted;
const one = (part: object) => [{ after: "2", before: "5", report: "x", ...part }];
const run = (value: unknown) => transformRequestMessages(collapsing(value), "r", messages);

it("a valid collapse is handed back to the caller and leaves the messages alone", async () => {
  const collapses = [{ after: "2", before: "5", report: "found the cause" }];
  expect(await run(collapses)).toEqual({ messages, collapses });
});

it("the guard refuses runs that are out of order, unknown or swallow the newest user message", async () => {
  const refused = new RequestTransformRefusal("message.before_request", "failed");
  for (const bad of [
    one({ after: "4", before: "3" }),
    one({ before: "2" }),
    one({ after: "9", before: null }),
    one({ before: "9" }),
    one({ before: null }),
    one({ report: "" }),
    [],
    [...one({ before: "4" }), { after: "3", before: "5", report: "x" }],
    [
      { after: "2", before: null, report: "x" },
      { after: "3", before: "5", report: "x" },
    ],
  ])
    await expect(run(bad)).rejects.toEqual(refused);
});

const turn = (id: string, user = false) => ({ id, user });
const render = (_first: string, report: string) => report;

it("whole turns only: a tool call is never parted from its result", () => {
  // user, assistant+call, result, assistant+call, result, assistant
  const items = ["u", "a1", "r1", "a2", "r2", "a3"];
  const turns = [turn("u", true), turn("a1"), undefined, turn("a2"), undefined, turn("a3")];
  const apply = (collapses: { after: string; before: string | null; report: string }[]) =>
    applyCollapses(items, turns, collapses, render);
  expect(apply([{ after: "u", before: "a3", report: "R" }])).toEqual(["u", "R", "a3"]);
  expect(apply([{ after: "a1", before: null, report: "R" }])).toEqual(["u", "a1", "r1", "R"]);
  expect(
    apply([
      { after: "u", before: "a2", report: "R1" },
      { after: "a2", before: null, report: "R2" },
    ]),
  ).toEqual(["u", "R1", "a2", "r2", "R2"]);
  // A tool result is not a turn, so it cannot anchor a run; unknown ids refuse too.
  expect(() => apply([{ after: "u", before: "x", report: "R" }])).toThrow(/failed/);
  expect(() => apply([{ after: "r1", before: null, report: "R" }])).toThrow(/failed/);
  // Overlapping runs and the newest user message are refused.
  expect(() =>
    apply([
      { after: "u", before: "a3", report: "R1" },
      { after: "a1", before: null, report: "R2" },
    ]),
  ).toThrow(/failed/);
  // A turn keeps its own results, so a run with no turn of its own between two stays is a no-op.
  expect(apply([{ after: "a1", before: "a2", report: "R" }])).toEqual(items);
  expect(
    applyCollapses(
      ["u", "a1", "a2"],
      [turn("u", true), turn("a1"), turn("a2")],
      [{ after: "a1", before: "a2", report: "R" }],
      render,
    ),
  ).toEqual(["u", "a1", "a2"]);
  expect(() =>
    applyCollapses(
      ["a", "u"],
      [turn("a"), turn("u", true)],
      [{ after: "a", before: null, report: "R" }],
      render,
    ),
  ).toThrow(/failed/);
});
