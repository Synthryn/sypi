import { expect, it } from "vitest";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import {
  cappedClass,
  cardClass,
  layoutClasses,
  openedCardRows,
  panelRows,
} from "../../../../apps/sypi/src/shell/shell-classes.ts";

// A class missing from the build's precompiled stylesheet makes the first frame wait for
// Tailwind's worker thread (~100 ms), so every height the plugin panel can take must be listed.
it("lists the class of the plugin panel and the waiting cards for every window height", () => {
  const { layout, ask, pluginViews } = testConfig();
  const listed = new Set(layoutClasses(layout, ask.minRows, ask.maxRows, pluginViews.maxRows));
  const missing = [false, true]
    .flatMap((narrow) =>
      Array.from({ length: 200 }, (_, rows) => [
        cappedClass(1, panelRows(pluginViews, rows, narrow), false),
        cappedClass(1, panelRows(pluginViews, rows, narrow, true), false),
        cappedClass(1, panelRows(pluginViews, rows, narrow, false, true), false),
      ]).flat(),
    )
    .concat(
      Array.from({ length: 200 }, (_, rows) => [
        cardClass(ask.minRows, ask.maxRows, rows),
        cardClass(layout.dockMinRows, openedCardRows(rows, layout.dockMaxRows), rows),
      ]).flat(),
    )
    .filter((className) => !listed.has(className));
  expect(missing).toEqual([]);
});
