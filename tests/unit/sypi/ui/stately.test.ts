import { createRequire } from "node:module";
import { expect, it } from "vitest";
import { loadStately } from "../../../../apps/sypi/src/ui/stately.ts";

it("leaves react-stately loaded for SyTUI's first menu trigger", () => {
  const sytui = createRequire(import.meta.resolve("@synthryn/sytui"));
  const entry = sytui.resolve("react-stately");
  expect(sytui.cache[entry]).toBeUndefined();
  loadStately();
  expect(sytui.cache[entry]?.loaded).toBe(true);
});
