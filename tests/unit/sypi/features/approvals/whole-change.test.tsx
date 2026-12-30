import { describe, expect, it, vi } from "vitest";
import { Redactor } from "../../../../../packages/runtime/src/redaction/redactor.ts";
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

const apply = (t: Mounted) => t.view.user.press(t.view.getByRole("button", { name: /^Apply/u }));

describe("a change of more than 500 rows", () => {
  it("can be allowed only once its last row was on screen", async () => {
    const t = await mount({ ...quick, layout: { dockMaxRows: 60 } }, 70, 100);
    try {
      await t.ask("a1", editOf("", `${numbered(620)}THE-END\n`));
      expect(
        await allowedAfter(t, ["row0", "row499", "row619", "THE-END"], byKey, "pageDown"),
      ).toBe(true);
    } finally {
      await t.view.unmount();
    }
  });

  it("is drawn whole in the review of each change", async () => {
    const before = numbered(700);
    const after = before
      .replace("row0\n", "FIRST\n")
      .replace("row20\n", `${numbered(560, "new")}THE-END\n`);
    const t = await mount({ ...quick, layout: { dockMaxRows: 60 } }, 70, 100);
    try {
      await t.ask("a1", editOf(before, after));
      expect(t.view.frame()).toContain("Change 1 of 2");
      expect(await allowedAfter(t, ["FIRST", "new559", "THE-END"], apply, "pageDown")).toBe(true);
    } finally {
      await t.view.unmount();
    }
  });

  it("folds no unchanged row the runtime sent", async () => {
    const before = numbered(9);
    const t = await mount({ ...quick, tools: { diffContext: 0 } }, 40, 100);
    try {
      await t.ask("a1", editOf(before, before.replace("row4\n", "NEW\n")));
      expect(t.view.frame()).toContain("row3");
      expect(t.view.frame()).not.toContain("unchanged");
    } finally {
      await t.view.unmount();
    }
  });
});

it("masks a long change once, not again at every step of the scrolling", async () => {
  const masks = vi.spyOn(Redactor.prototype, "patch");
  const t = await mount(quick, 24, 100);
  try {
    await t.ask("a1", editOf("", `${numbered(300)}THE-END\n`));
    await t.actions.run("approval.allowOnce");
    await t.refresh();
    const before = masks.mock.calls.length;
    for (let step = 0; step < 10; step++) {
      await t.actions.run("approval.pageDown");
      await t.refresh();
    }
    expect(masks.mock.calls.length).toBe(before);
  } finally {
    masks.mockRestore();
    await t.view.unmount();
  }
});
