import { expect, it } from "vitest";
import { inMemoryExtensions } from "../../../../../apps/sypi/src/runtime/extensions.ts";
import {
  EXTENSIONS_OPEN,
  extensionsFeature,
} from "../../../../../apps/sypi/src/features/extensions/index.tsx";
import { mountFeature } from "../testing.tsx";

it("at 60x20 a plugin's description is whole, on the title's column, with air under the list", async () => {
  const offers = Array.from({ length: 12 }, (_, i) => ({
    id: `plug${i}`,
    version: "1.0.0",
    description: `Browserless search and fetch ${i}`,
  }));
  const m = await mountFeature(
    extensionsFeature({ source: inMemoryExtensions({}, offers) }),
    ["palette"],
    { settings: { progress: { reduceMotion: true } }, columns: 60, rows: 20 },
  );
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  const lines = m.view.frame().split("\n");
  const column = (text: string): number =>
    lines.find((line) => line.includes(text))?.indexOf(text) ?? -1;
  expect(lines.some((line) => line.includes("Browserless search and fetch 0"))).toBe(true);
  expect(column("Available 12")).toBe(column("Plugins"));
  const hint = lines.findIndex((line) => line.includes("Esc close"));
  expect(lines[hint - 1]?.replaceAll(/[│ ]/gu, "")).toBe("");
  await m.view.unmount();
});
