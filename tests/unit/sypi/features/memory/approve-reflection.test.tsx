import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inMemoryMemory, type MemorySource } from "../../../../../apps/sypi/src/runtime/memory.ts";
import { MEMORY_OPEN, memoryFeature } from "../../../../../apps/sypi/src/features/memory/index.ts";
import { GUARDED, pause, SMALL, unseenWhenGranted, words } from "../../ui/reading.ts";
import { mountFeature } from "../testing.tsx";

let unmount: (() => Promise<void>) | undefined;
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  vi.useRealTimers();
});

const SAVED = Array.from({ length: 12 }, (_, at) => ({
  id: `m${at}`,
  text: `Saved memory ${at}`,
  source: "user",
}));

async function mount(source: MemorySource, columns: number, rows: number) {
  const t = await mountFeature(memoryFeature({ source }), ["palette"], {
    settings: GUARDED,
    columns,
    rows,
  });
  unmount = () => t.view.unmount();
  await t.actions.run(MEMORY_OPEN);
  await t.settle();
  await pause();
  return t;
}

it.each(SMALL)(
  "saves a proposed summary only once all of it was shown, at %i x %i",
  async (columns, rows) => {
    const text = words(240);
    const sources = words(300).slice(240);
    const memory = inMemoryMemory(SAVED, { id: "summary-long", text: text.join(" "), sources });
    const approve = vi.spyOn(memory, "approveReflection");
    const t = await mount(memory, columns, rows);
    // The first Tab scrolls down to the button: what was in sight before it counts as shown.
    const first = t.view.frame();
    await t.view.user.keyboard("{Tab}");
    const all = [...text, ...sources].filter((word) => !first.includes(word));
    expect(all.length).toBeGreaterThan(0);
    expect(await unseenWhenGranted(t, all, () => approve.mock.calls.length > 0, " ")).toEqual([]);
    expect(approve).toHaveBeenCalledWith("summary-long");
  },
);

it("takes one press where all of it fits", async () => {
  const memory = inMemoryMemory(SAVED, { id: "summary-tea", text: "Likes tea", sources: ["m1"] });
  const t = await mount(memory, 100, 30);
  await t.view.user.press(t.view.getByRole("button", { name: /^Approve$/u }));
  await t.settle();
  expect(await memory.list()).toMatchObject({ items: [...SAVED, { id: "summary-tea" }] });
});

it("writes out characters that would not show, and keeps the lines", async () => {
  const text = "Likes\u200B tea\u{E0041}\nand cake";
  const memory = inMemoryMemory(SAVED, { id: "summary-tea", text, sources: ["m\u200B1"] });
  const t = await mount(memory, 100, 30);
  const frame = t.view.frame();
  expect(frame).toMatch(/Likes⟨U\+200B⟩ tea⟨U\+E0041⟩ *\S? *\n[^\n]*and cake/u);
  expect(frame).toContain("m⟨U+200B⟩1");
});

it("saves nothing when another summary took its place, and shows that one unread", async () => {
  const other = words(240);
  const shown = { id: "summary-tea", text: "Likes tea", sources: ["m1"] };
  let pending = shown;
  const asked: string[] = [];
  const t = await mount(
    {
      ...inMemoryMemory(),
      list: () => Promise.resolve({ ok: true, items: SAVED, pending }),
      approveReflection(id) {
        asked.push(id);
        return Promise.resolve({ ok: false, reason: "another summary waits" });
      },
    },
    80,
    24,
  );
  pending = { id: "summary-other", text: other.join(" "), sources: ["m2"] };
  await t.view.user.press(t.view.getByRole("button", { name: /^Approve$/u }));
  await t.settle();
  await pause();
  expect(asked).toEqual(["summary-tea"]);
  expect(t.view.frame()).toContain("another summary waits");
  expect(t.view.frame()).toContain("word001");
  expect(await unseenWhenGranted(t, other, () => asked.length > 1, " ")).toEqual([]);
  expect(asked.at(-1)).toBe("summary-other");
});
