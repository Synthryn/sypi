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

async function open(size?: { columns: number; rows: number }) {
  mounted = await mountShell(
    [paletteFeature, extensionsFeature({ source: inMemoryExtensions({}, []) })],
    {},
    size,
  );
  await mounted.actions.run(EXTENSIONS_OPEN);
  await mounted.settle();
  return mounted;
}

it("Escape closes the Extensions page while its path field has the focus", async () => {
  const m = await open();
  expect(m.view.frame()).toContain("Path to an extension folder");
  await m.view.user.keyboard("{Escape}");
  await m.settle();
  expect(m.view.frame()).not.toContain("Path to an extension folder");
});

it("Escape closes the page after text was typed in the path field", async () => {
  const m = await open();
  await m.view.user.keyboard("/ext/a{Escape}");
  await m.settle();
  expect(m.view.frame()).not.toContain("Path to an extension folder");
});

it("the palette shortcut opens the palette over the Extensions page from its path field", async () => {
  const m = await open();
  await m.view.user.keyboard("/ext/a{Control>}{Shift>}p{/Shift}{/Control}");
  await m.settle();
  expect(m.view.frame()).toContain("Command palette");
});

it("reopening the Extensions page focuses the path field again, with the tab strip showing", async () => {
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
  await m.view.user.keyboard("/ext/b");
  await m.settle();
  expect(m.view.frame()).toContain("/ext/b");
});

it("cuts the path placeholder with an ellipsis where the field is narrower than the words", async () => {
  const m = await open({ columns: 45, rows: 60 });
  const frame = m.view.frame();
  expect(frame).not.toContain("Path to an extension folder");
  expect(frame).toMatch(/Path to an extension \S*\u2026/u);
});
