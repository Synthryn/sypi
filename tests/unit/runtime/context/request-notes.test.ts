import { expect, it } from "vitest";
import { dropOldImages, timeNote } from "../../../../packages/runtime/src/context/request-notes.ts";
import { contextSettings } from "../../../../packages/runtime/src/profiles/context-settings.ts";

const settings = (values: Record<string, string | number>) => contextSettings(values);
const journal = (previous: number | undefined) =>
  ({ stampProviderRequest: () => Promise.resolve(previous) }) as never;
const identity = {} as never;

it("says how long the pause was only when on and at least the configured minutes", async () => {
  const now = 10 * 3_600_000;
  const on = settings({ timeNote: "on", timeNoteMinutes: 30 });
  expect(await timeNote(journal(now - 90 * 60_000), identity, on, now)).toContain(
    "1 hour 30 minutes",
  );
  expect(await timeNote(journal(now - 29 * 60_000), identity, on, now)).toBeUndefined();
  expect(await timeNote(journal(undefined), identity, on, now)).toBeUndefined();
  expect(await timeNote(journal(0), identity, settings({}), now)).toBeUndefined();
});

const image = (name: string) =>
  `<attachment-image name="${name}" mime="image/png">AAAA</attachment-image>`;
const record = (sequence: string, text: string) =>
  ({ sequence, kind: "user-message", content: { text } }) as never;

it("drops the oldest images first and keeps the newest image message", () => {
  const big = "x".repeat(1000);
  const records = [record("1", big + image("a.png")), record("2", big + image("b.png"))];
  const out = dropOldImages(records, 1);
  expect([...out.changed]).toEqual(["1"]);
  expect(JSON.stringify(out.records[0])).toContain("image left out to fit the request: a.png");
  expect(out.records[1]).toBe(records[1]);
  expect(dropOldImages(records, 0).records).toBe(records);
});
