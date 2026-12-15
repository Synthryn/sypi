import { expect, it } from "vitest";
import { inMemoryExtensions } from "../../../../../apps/sypi/src/runtime/extensions.ts";
import {
  EXTENSIONS_OPEN,
  extensionsFeature,
} from "../../../../../apps/sypi/src/features/extensions/index.tsx";
import { mountFeature } from "../testing.tsx";

it("a long catalog opens at its top, with the search field in view", async () => {
  const offers = Array.from({ length: 70 }, (_, i) => ({
    id: `plug${i}`,
    version: "1.0.0",
    description: `Plugin number ${i}`,
  }));
  const m = await mountFeature(
    extensionsFeature({ source: inMemoryExtensions({}, offers) }),
    ["palette"],
    {
      settings: { progress: { reduceMotion: true } },
      columns: 150,
      rows: 47,
    },
  );
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  const frame = m.view.frame();
  expect(frame).toContain("Search 70 plugins");
  expect(frame).toContain("plug0");
  expect(frame).not.toContain("plug69");
  await m.view.unmount();
});
