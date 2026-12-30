import { expect, it } from "vitest";
import type { ConversationSegment } from "../../../../packages/runtime/src/storage/conversation.ts";
import { interleaveRounds } from "../../../../packages/runtime/src/service/round-entries.ts";

const said = (sequence: string, text: string): ConversationSegment => ({
  sequence,
  kind: "assistant-message",
  text,
});
const ran = (sequence: string, effectId: string): ConversationSegment => ({
  sequence,
  kind: "tool-result",
  effectId,
});
const tool = (effectId: string) => ({ id: `tool-${effectId}`, original: { effectId } });
const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id);

it("places each round's text before the calls it made, whatever their order in the journal's effect list", () => {
  const rows = interleaveRounds(
    "s",
    [tool("b"), tool("a")],
    [said("2", "first"), ran("3", "a"), said("4", "second"), ran("5", "b"), said("6", "closing")],
    100,
    true,
  );
  expect(ids(rows)).toEqual(["segment-s-2", "tool-a", "segment-s-4", "tool-b"]);
});

it("keeps the last text while the turn runs, and puts a call with no result after everything saved", () => {
  const rows = interleaveRounds(
    "s",
    [tool("a"), tool("pending")],
    [said("2", "first"), ran("3", "a"), said("4", "second")],
    100,
    false,
  );
  expect(ids(rows)).toEqual(["segment-s-2", "tool-a", "segment-s-4", "tool-pending"]);
});

it("keeps text that a stopped turn wrote before a call whose result never came", () => {
  const rows = interleaveRounds("s", [tool("a")], [said("2", "about to run")], 100, false);
  expect(ids(rows)).toEqual(["segment-s-2", "tool-a"]);
});

it("places a call that never ran, which has a card and no original, where its answer was saved", () => {
  const rows = interleaveRounds(
    "s",
    [tool("a"), { id: "tool-s-refused" }],
    [said("2", "first"), ran("3", "refused"), said("4", "second"), ran("5", "a")],
    100,
    false,
  );
  expect(ids(rows)).toEqual(["segment-s-2", "tool-s-refused", "segment-s-4", "tool-a"]);
});

it("bounds each row's text", () => {
  const [row] = interleaveRounds("s", [], [said("2", "x".repeat(50))], 10, false);
  expect(row).toMatchObject({ content: "x".repeat(10) });
});

it("keeps the earlier reply of a turn a plugin kept going, and drops only the closing one", () => {
  const rows = interleaveRounds(
    "s",
    [],
    [said("2", "All done."), said("4", "Fixed the failing test."), said("6", "Now it is done.")],
    100,
    true,
  );
  expect(ids(rows)).toEqual(["segment-s-2", "segment-s-4"]);
});
