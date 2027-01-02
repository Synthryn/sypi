import { afterEach, expect, it } from "vitest";
import { transcriptFeature } from "../../../../../apps/sypi/src/features/transcript/index.ts";
import { mountFeature } from "../testing.tsx";

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

/** The colours of the cells of `words` on screen, one per letter. */
const fills = ({ view }: NonNullable<typeof mounted>, words: string): string[] => {
  const lines = view.frame().split("\n");
  const row = lines.findIndex((line) => line.includes(words));
  const from = lines[row]?.indexOf(words) ?? -1;
  return Array.from(words, (_, at) => JSON.stringify(view.cellAt(from + at, row)?.background));
};

it.each([
  ["a request", "user"],
  ["a reply", "assistant"],
] as const)("marks what a drag goes over in %s", async (_, role) => {
  // Always shown, the bar needs no tap: a press on the message belongs to its text alone.
  const t = await mountFeature(transcriptFeature, ["transcript"], {
    settings: { messageActions: { show: "always" } },
    columns: 60,
    rows: 20,
  });
  mounted = t;
  t.client.switchSession("s1");
  const at = { sessionId: "s1", messageId: "m1" };
  t.emit(
    { ...at, seq: 1, type: "message.started", role },
    { ...at, seq: 2, type: "block.delta", blockId: "b1", text: "plain words to select" },
  );
  await t.settle();
  const before = fills(t, "plain words");
  const lines = t.view.frame().split("\n");
  const row = lines.findIndex((line) => line.includes("plain words"));
  const column = lines[row]?.indexOf("plain") ?? -1;
  await t.view.user.pointer({ column, row, action: "drag", to: { column: column + 10, row } });
  await t.settle();
  const after = fills(t, "plain words");
  expect(after).toHaveLength(11);
  expect(after.filter((fill, cell) => fill === before[cell])).toEqual([]);
});

it("marks the words below when the drag starts on an empty row between messages", async () => {
  const t = await mountFeature(transcriptFeature, ["transcript"], {
    settings: { messageActions: { show: "always" } },
    columns: 60,
    rows: 20,
  });
  mounted = t;
  t.client.switchSession("s1");
  const say = (n: number, role: "user" | "assistant", text: string) => {
    const at = { sessionId: "s1", messageId: `m${n}` };
    t.emit(
      { ...at, seq: n * 2 - 1, type: "message.started", role },
      { ...at, seq: n * 2, type: "block.delta", blockId: `b${n}`, text },
    );
  };
  say(1, "user", "the request");
  say(2, "assistant", "plain words to select");
  await t.settle();
  const before = fills(t, "plain words");
  const lines = t.view.frame().split("\n");
  const row = lines.findIndex((line) => line.includes("plain words"));
  const column = lines[row]?.indexOf("plain") ?? -1;
  const empty = lines.findLastIndex((line, at) => at < row && line.trim() === "");
  expect(empty).toBeGreaterThan(lines.findIndex((line) => line.includes("the request")));
  await t.view.user.pointer({
    column,
    row: empty,
    action: "drag",
    to: { column: column + 10, row },
  });
  await t.settle();
  expect(fills(t, "plain words").filter((fill, cell) => fill === before[cell])).toEqual([]);
});
