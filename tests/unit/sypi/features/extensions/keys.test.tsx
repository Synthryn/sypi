import { afterEach, expect, it } from "vitest";
import { inMemoryExtensions } from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { paletteFeature } from "../../../../../apps/sypi/src/features/palette/index.tsx";
import { mountShell } from "../../shell/testing.tsx";
import {
  EXTENSIONS_OPEN,
  extensionsFeature,
} from "../../../../../apps/sypi/src/features/extensions/index.tsx";

let mounted: Awaited<ReturnType<typeof mountShell>> | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

async function open(size?: { columns: number; rows: number }, settings = {}) {
  mounted = await mountShell(
    [paletteFeature, extensionsFeature({ source: inMemoryExtensions({}, []) })],
    settings,
    size,
  );
  await mounted.actions.run(EXTENSIONS_OPEN);
  await mounted.settle();
  return mounted;
}

it("Escape closes the Extensions page while its search field has the focus", async () => {
  const m = await open();
  expect(m.view.frame()).toContain("Search 0 plugins");
  await m.view.user.keyboard("{Escape}");
  await m.settle();
  expect(m.view.frame()).not.toContain("Search 0 plugins");
});

it("Escape closes the page after text was typed in the search field", async () => {
  const m = await open();
  await m.view.user.keyboard("clock{Escape}");
  await m.settle();
  expect(m.view.frame()).not.toContain("Search 0 plugins");
});

it("the palette shortcut opens the palette over the Extensions page from its path field", async () => {
  const m = await open();
  await m.view.user.press(m.view.getByRole("button", { name: /^Install from path…$/u }));
  await m.settle();
  await m.view.user.keyboard("/ext/a{Control>}k{/Control}");
  await m.settle();
  expect(m.view.frame()).toContain("Command palette");
});

it("reopening the Extensions page focuses the search field again, with the tab strip showing", async () => {
  mounted = await mountShell([
    paletteFeature,
    extensionsFeature({
      source: inMemoryExtensions(
        {},
        [],
        [{ id: "one", title: "One", icon: "code", description: "First kit", plugins: [] }],
      ),
    }),
  ]);
  const m = mounted;
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  await m.view.user.keyboard("{Escape}");
  await m.settle();
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  expect(m.view.frame()).toContain("Bundles");
  await m.view.user.keyboard("alpha");
  await m.settle();
  expect(m.view.frame()).toContain("alpha");
});

it("cuts the path placeholder with an ellipsis where the field is narrower than the words", async () => {
  const m = await open({ columns: 36, rows: 60 });
  await m.view.user.press(m.view.getByRole("button", { name: /^Install from path…$/u }));
  await m.settle();
  const frame = m.view.frame();
  expect(frame).not.toContain("Plugin folder path");
  expect(frame).toMatch(/Plugin folder\S*\u2026|Plugin fol\S*\u2026/u);
});

it("the path field grows to the configured number of rows", async () => {
  const rows = async (fieldMaxLines: number) => {
    const m = await open(undefined, { extensions: { fieldMaxLines } });
    await m.view.user.press(m.view.getByRole("button", { name: /^Install from path…$/u }));
    await m.settle();
    // "~" is nowhere else on the page, so a wrapped row counts however short the caret row is.
    await m.view.user.keyboard("~".repeat(300));
    await m.settle();
    return m.view
      .frame()
      .split("\n")
      .filter((line) => line.includes("~")).length;
  };
  expect(await rows(1)).toBe(1);
  await mounted?.stop();
  expect(await rows(3)).toBe(3);
});
