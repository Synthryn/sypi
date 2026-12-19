import { afterEach, describe, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import {
  PALETTE_OPEN,
  paletteFeature,
} from "../../../../../apps/sypi/src/features/palette/index.tsx";
import { inMemoryModels } from "../../../../../apps/sypi/src/runtime/models-memory.ts";
import { account, entry, mountModels, provider } from "../models/harness.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

/** The palette with seven "Zebra" commands, three to a page, narrowed to them. */
async function open() {
  const m = await mountFeature(paletteFeature, ["palette"], {
    settings: { palette: { maxResults: 3 } },
    rows: 40,
  });
  unmount = () => m.view.unmount();
  for (let n = 1; n <= 7; n += 1)
    m.actions.register({ id: `zebra.${n}`, title: `Zebra ${n}`, run: () => {} });
  await m.actions.run(PALETTE_OPEN);
  await m.settle();
  await m.view.user.keyboard("@commands Zebra");
  await m.settle();
  return m;
}

describe("a palette list longer than a page", () => {
  it("ends in Load more, which shows the next page from the keyboard", async () => {
    const m = await open();
    expect(m.view.frame()).toContain("Zebra 3");
    expect(m.view.frame()).not.toContain("Zebra 4");
    expect(m.view.frame()).toContain("Load more (4)");
    for (let n = 0; n < 3; n += 1) await m.view.user.keyboard("{ArrowDown}");
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.view.frame()).toContain("Zebra 6");
    expect(m.view.frame()).toContain("Load more (1)");
    // Enter on Load more pages the list; it does not run the first entry and close the sheet.
    expect(m.view.frame()).toContain("Zebra 1");
  });

  it("shows the next page when Load more is tapped, and drops it once all are shown", async () => {
    const m = await open();
    await m.view.user.press(m.view.getByRole("option", { name: "Load more (4)" }));
    await m.settle();
    expect(m.view.frame()).toContain("Load more (1)");
    await m.view.user.press(m.view.getByRole("option", { name: "Load more (1)" }));
    await m.settle();
    expect(m.view.frame()).toContain("Zebra 7");
    expect(m.view.frame()).not.toContain("Load more");
  });

  it("starts a new search from one page", async () => {
    const m = await open();
    await m.view.user.press(m.view.getByRole("option", { name: "Load more (4)" }));
    await m.settle();
    await m.view.user.keyboard(" ");
    await m.settle();
    expect(m.view.frame()).toContain("Load more (4)");
    expect(m.view.frame()).not.toContain("Zebra 4");
  });
});

describe("the model picker with more models than a page", () => {
  it("offers Load more instead of asking to type", async () => {
    const first = entry("groq", "Groq", "Zebra 1");
    const models = [
      first,
      ...Array.from({ length: 7 }, (_, n) => entry("groq", "Groq", `Zebra ${n + 2}`)),
    ];
    const source = inMemoryModels({
      models,
      providers: [provider("groq", "Groq", "api-key", [account("groq", "zebra-1")])],
      current: first.key,
    });
    const m = await mountModels(source, { models: { maxResults: 5 } }, { rows: 50 });
    unmount = () => m.view.unmount();
    await m.actions.run("model.pick");
    await m.settle();
    await m.view.user.keyboard("Zebra");
    await m.settle();
    expect(m.frame()).not.toContain("type to search");
    expect(m.frame()).not.toContain("Zebra 8");
    await m.view.user.press(m.view.getByRole("option", { name: /^Load more/u }));
    await m.settle();
    // The page is longer than the sheet: Zebra 8 is a scroll below the fold, in the list and not in the frame.
    expect(m.view.getByRole("option", { name: /Zebra 8/u })).toBeDefined();
    expect(m.view.queryByRole("option", { name: /^Load more/u })).toBeNull();
  });
});
