import { describe, expect, it } from "vitest";
import { changePreview } from "../../../../../packages/runtime/src/service/approval-preview.ts";
import type { ApprovalDetail } from "../../../../../apps/sypi/src/state/entities.ts";
import { allowedAfter, EDIT, mount, type Mounted } from "./harness.tsx";

const quick = { approvals: { smoothScroll: false } };

const editOf = (before: string, after: string): ApprovalDetail => {
  const diff = changePreview("src/app.ts", before, after);
  if (diff === undefined) throw new Error("no change");
  return { ...EDIT, diff };
};
const numbered = (count: number, name = "row"): string =>
  Array.from({ length: count }, (_, at) => `${name}${at}\n`).join("");

/** One try at each step: enough where the card is many pages long. */
const byKey = (t: Mounted) => t.actions.run("approval.allowOnce");

const LONG_LINES = {
  "one word": `ok();${"x".repeat(300)}`,
  words: `ok(); ${"word ".repeat(60)}`,
  "wide characters": `ok();${"\u6F22\u5B57".repeat(80)}`,
  emoji: `ok();${"\u{1F469}\u200D\u{1F467}\u26A0\uFE0F".repeat(60)}`,
  tabs: "\t".repeat(70),
};

describe("a changed line wider than the card", () => {
  for (const [name, line] of Object.entries(LONG_LINES))
    for (const diffMode of ["unified", "split"])
      it(`can be allowed only once its end was on screen (${name}, ${diffMode})`, async () => {
        const t = await mount({ ...quick, tools: { diffMode } }, 18, 100);
        try {
          await t.ask("a1", editOf("a\nb\n", `a\n${line}THE-END\n`));
          expect(await allowedAfter(t, ["THE-END"])).toBe(true);
        } finally {
          await t.view.unmount();
        }
      });

  it("is wrapped in the review of each change too", async () => {
    const line = LONG_LINES["one word"];
    const detail = editOf(
      numbered(30),
      numbered(30).replace("row2\n", `${line}FIRST-END\n`).replace("row20\n", `${line}LAST-END\n`),
    );
    const t = await mount(quick, 24, 100);
    try {
      await t.ask("a1", detail);
      expect(t.view.frame()).toContain("Change 1 of 2");
      expect(await allowedAfter(t, ["FIRST-END", "LAST-END"])).toBe(true);
      expect(t.control.reviews[0]).toEqual({ accepted: [0, 1], edits: [] });
    } finally {
      await t.view.unmount();
    }
  });

  it("is drawn to its end when it is longer than one text may be", async () => {
    const t = await mount(quick, 60, 160);
    try {
      await t.ask("a1", editOf("", `ok();${"\u{1F600}".repeat(9_000)}THE-END\nafter\n`));
      expect(await allowedAfter(t, ["THE-END", "after"], byKey, "pageDown")).toBe(true);
    } finally {
      await t.view.unmount();
    }
  });
});
