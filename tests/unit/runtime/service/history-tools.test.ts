import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  parseSessionHistoryPage,
  type HistoryRecordPart,
} from "../../../../packages/runtime/src/sessions/history-page.ts";
import { withHistoryTools } from "../../../../packages/runtime/src/service/application/history-tools.ts";
import { withFolders } from "./folder-runs.fixture.ts";

const identity = { runtimeId: "r", historyId: "h", sessionId: "s" };
const part = (
  id: string,
  sequence: string,
  until: string | null,
  last = true,
): HistoryRecordPart => ({
  id,
  messageId: id,
  kind: "assistant",
  content: id,
  record: { clientId: "c", submissionId: "turn", sequence, until, last },
});
const row = (effectId: string, content = effectId, status: "completed" | "failed" = "completed") =>
  ({ id: `tool-turn-${effectId}`, kind: "tool", status, title: effectId, content }) as const;
const result = (effectId: string, sequence: string) =>
  ({ kind: "tool-result", effectId, sequence }) as const;

it("shows a finished turn's tool calls between the texts around them, before and after a restart", async () => {
  await withFolders(async (f) => {
    writeFileSync(join(f.folders.a, "seen.txt"), "the file's words\n");
    const first = await f.window("one", f.folders.a);
    await first.run("read:seen.txt");
    const page = async (window: typeof first) => {
      const profile = window.opened["profile"] as { id: string };
      const frame = JSON.parse(window.opened["frame"] as string) as { identity: typeof identity };
      const read = parseSessionHistoryPage(
        await window.rpc("client.session.history.page", {
          ...frame.identity,
          profileId: profile.id,
          limit: 8,
        }),
      );
      if (read === undefined) throw new Error("the page does not read");
      return read;
    };
    const live = await page(first);
    const calls = live.entries.flatMap((entry) => entry.tools ?? []);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.status).toBe("completed");
    expect(calls[0]?.content).toContain("the file's words");
    expect(calls[0]?.input).toContain("seen.txt");
    expect(live.entries.at(-1)?.tools).toBeUndefined();
    expect(JSON.stringify(live.entries)).not.toContain('"record"');
    await f.restart(f.folders.a);
    const again = await page(await f.window("two", f.folders.a));
    expect(again.entries.flatMap((entry) => entry.tools ?? [])).toEqual(calls);
  });
});

it("puts each call on the last part of the message it followed", async () => {
  const shown = await withHistoryTools(
    [part("a", "2", "9", false), part("a2", "2", "9"), part("b", "9", null)],
    identity,
    "p",
    () =>
      Promise.resolve({
        tools: [
          row("late"),
          row("second"),
          row("first"),
          row("denied", "no", "failed"),
          row("old"),
        ],
        segments: [result("first", "3"), result("second", "8"), result("late", "10")],
      }),
  );
  expect(shown.map((entry) => entry.tools?.map((tool) => tool.title))).toEqual([
    undefined,
    ["first", "second"],
    ["late", "denied"],
  ]);
});

it("keeps a page of long outputs inside one frame, the newest whole", async () => {
  const count = 40;
  const names = Array.from({ length: count }, (_, index) => `call-${index}`);
  const shown = await withHistoryTools([part("a", "1", null)], identity, "p", () =>
    Promise.resolve({
      tools: names.map((name) => row(name, "é".repeat(16_000))),
      segments: names.map((name, index) => result(name, String(index + 2))),
    }),
  );
  expect(Buffer.byteLength(JSON.stringify(shown))).toBeLessThan(512 * 1024);
  const tools = shown[0]?.tools ?? [];
  expect(tools).toHaveLength(count);
  expect(tools.at(-1)?.content).toBe("é".repeat(16_000));
  expect(tools[0]?.content).toContain("left out of older history");
});
