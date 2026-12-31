import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLeftoverSource } from "../../../../../apps/sypi/src/runtime/leftovers.ts";
import { leftoversFeature } from "../../../../../apps/sypi/src/features/leftovers/index.ts";
import { mountShell } from "../../shell/testing.tsx";
import { GUARDED, pause, SMALL, unseenWhenGranted, words } from "../../ui/reading.ts";

let stop: (() => Promise<void>) | undefined;
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(async () => {
  await stop?.();
  stop = undefined;
  vi.useRealTimers();
});

const files = words(40).map((word) => `src/${word}.ts`);
const LONG = { id: "a1", branch: "sypi/child-aaaa", files, stat: "" };
const SHORT = { id: "b2", branch: "sypi/child-bbbb", files: ["notes.md"], stat: "" };

/** The feature in the whole app: the card lies in the page's column, between the transcript and the message box. */
async function mount(
  items: readonly (typeof LONG)[],
  columns: number,
  rows: number,
  mode = "full",
) {
  const calls: string[] = [];
  const source = createLeftoverSource((_, { action, id }) => {
    calls.push(`${action} ${id}`);
    return Promise.resolve({ ok: true });
  });
  const { feature } = leftoversFeature({ source });
  const t = await mountShell([feature], { ...GUARDED, ui: { mode } }, { columns, rows });
  stop = t.stop;
  source.items.set(items);
  await t.settle();
  return { ...t, calls };
}

describe.each(["full", "minimal"])("work an interrupted run left, in %s", (mode) => {
  it.each(SMALL)(
    "is applied only once every changed file was shown, at %i x %i",
    async (columns, rows) => {
      const t = await mount([LONG], columns, rows, mode);
      await pause();
      const first = t.view.frame();
      // Minimal starts on Apply; Full has its header first, and shows Apply when the focus gets there.
      const rest = { name: /Show rest/u };
      for (let tabs = mode === "full" ? 12 : 0; tabs > 0; tabs--) {
        if (t.view.getByRole("button", rest).row !== null) break;
        await t.view.user.keyboard("{Tab}");
      }
      const unseen = await unseenWhenGranted(t, files, () => t.calls.length > 0);
      expect(t.calls).toEqual(["apply a1"]);
      expect(unseen.filter((file) => !first.includes(file))).toEqual([]);
    },
  );
});

it("is applied by one press where all of it fits, but not by one meant for what was there before", async () => {
  const t = await mount([SHORT], 100, 30);
  await t.view.user.press(t.view.getByRole("button", { name: /^Apply$/u }));
  expect(t.calls).toEqual([]);
  await pause();
  await t.view.user.press(t.view.getByRole("button", { name: /^Apply$/u }));
  expect(t.calls).toEqual(["apply b2"]);
});

it("writes out characters of a file's name that would not show", async () => {
  const t = await mount([{ ...SHORT, files: ["notes\u200B.md"] }], 100, 30);
  await pause();
  expect(t.view.frame()).toContain("notes⟨U+200B⟩.md");
});

it("is discarded unread", async () => {
  const t = await mount([SHORT], 100, 30);
  await t.view.user.press(t.view.getByRole("button", { name: /^Discard$/u }));
  expect(t.calls).toEqual(["discard b2"]);
});

describe("/apply-leftovers", () => {
  it.each(SMALL)(
    "applies all only once every file was shown, at %i x %i",
    async (columns, rows) => {
      const t = await mount([SHORT, LONG], columns, rows);
      expect(await t.actions.run("leftovers.apply")).toEqual({ ok: true });
      await t.settle();
      const all = ["notes.md", ...files];
      expect(await unseenWhenGranted(t, all, () => t.calls.length > 0)).toEqual([]);
      expect(t.calls).toEqual(["apply b2", "apply a1"]);
    },
  );

  it("applies nothing when it is cancelled, or when nothing is left", async () => {
    const t = await mount([SHORT], 100, 30);
    await t.actions.run("leftovers.apply");
    await t.settle();
    await t.view.user.press(t.view.getByRole("button", { name: /^Cancel$/u }));
    await t.settle();
    expect(t.view.frame()).not.toContain("Apply all interrupted");
    expect(t.calls).toEqual([]);
    await t.actions.run("leftovers.discard");
    expect(await t.actions.run("leftovers.apply")).toMatchObject({ ok: false });
  });
});
