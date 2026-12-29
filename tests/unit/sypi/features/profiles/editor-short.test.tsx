import { expect, it } from "vitest";
import { openPage } from "./editor-kit.ts";
import { mountProfiles, testAdmin } from "./harness.tsx";

it("a short window keeps one-row footer buttons with air around the key hints", async () => {
  const m = await mountProfiles(testAdmin(), { columns: 80, rows: 24 });
  await openPage(m);
  const lines = m.frame().split("\n");
  const use = lines.findIndex((line) => /\bUse\b.*Discard edits/u.test(line));
  const hints = lines.findIndex((line) => line.includes("Esc close"));
  expect(use - hints).toBe(2);
  expect(lines[hints - 1]?.trim()).toBe("");
  // One row tall: the buttons end on the window's last row, with no padding row of theirs under them.
  expect(use).toBe(23);
});
