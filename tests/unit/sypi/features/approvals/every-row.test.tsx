import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { changePreview } from "../../../../../packages/runtime/src/service/approval-preview.ts";
import type { ApprovalDetail } from "../../../../../apps/sypi/src/state/entities.ts";
import { ModalSheet } from "../../../../../apps/sypi/src/features/modal-sheet.tsx";
import {
  allowedAfter,
  allowEveryWay,
  COMMAND,
  EDIT,
  mount,
  said,
  type Mounted,
} from "./harness.tsx";

const ROWS = Array.from({ length: 60 }, (_, at) => `step-${String(at).padStart(2, "0")}`);
const diff = changePreview("src/app.ts", "", `${ROWS.join("\n")}\n`);
if (diff === undefined) throw new Error("no change");
const LONG: readonly (readonly [string, ApprovalDetail])[] = [
  ["command", { ...COMMAND, arguments: `command: ${ROWS.join("\n")}\ndirectory: /work` }],
  ["file change", { ...EDIT, diff }],
];
const NOT_SHOWN = /Not shown yet: rows (\d+) to (\d+)/u;

/** The card of `detail`, opened in full. */
async function opened(
  detail: ApprovalDetail,
  scrollFeel?: Parameters<typeof mount>[5],
  rows = 30,
  sheet?: ReactElement,
): Promise<Mounted> {
  const t = await mount({}, rows, 100, sheet, false, scrollFeel);
  await t.ask("a1", detail);
  const all = t.view.queryByRole("button", { name: "Show all" });
  if (all !== null) await t.view.user.press(all);
  await t.refresh();
  return t;
}
const jump = async (t: Mounted, row: number): Promise<void> => {
  t.approvals.scrollBox.current?.scrollTo(row, { smooth: false });
  await t.refresh();
};
const page = async (t: Mounted, way: "Up" | "Down"): Promise<void> => {
  await t.actions.run(`approval.page${way}`);
  await t.refresh();
};
const top = (t: Mounted): number => t.approvals.scrollBox.current?.getScroll()?.offset.row ?? -1;
const atEnd = (t: Mounted): boolean => said(t).includes("step-59");
const answersRow = (t: Mounted): number | null =>
  t.view.getByRole("button", { name: /^Allow once/u }).row;
const refused = async (t: Mounted): Promise<void> => {
  await allowEveryWay(t);
  expect(t.control.answers).toEqual([]);
  expect(said(t)).toContain("outofsight");
  // The menu lies over the page: nothing under it counts as seen.
  await t.view.user.keyboard("{Escape}");
  expect(t.view.queryByRole("menuitem", { name: /./u })).toBeNull();
};
const byKey = (t: Mounted) => t.actions.run("approval.allowOnce");
const allowed = async (t: Mounted): Promise<void> => {
  await t.actions.run("approval.allowOnce");
  expect(t.control.answers).toEqual([["a1", "once"]]);
};

describe.each(LONG)("a long %s", (_name, detail) => {
  it("is not allowed by a jump to its end, until the rows jumped over were scrolled through", async () => {
    const t = await opened(detail);
    try {
      await jump(t, 9999);
      expect(said(t)).toContain("step-59");
      await refused(t);
      while (top(t) > 0) {
        expect(t.control.answers).toEqual([]);
        await page(t, "Up");
      }
      await allowed(t);
    } finally {
      await t.view.unmount();
    }
  });

  it("says after a jump which rows were not shown, in the row that said there is more", async () => {
    const t = await opened(detail);
    try {
      const before = answersRow(t);
      expect(t.view.frame()).toContain("More below");
      const room = t.approvals.scrollBox.current?.getRect()?.height ?? 0;
      await jump(t, 9999);
      const [from = 0, to] = t.view.frame().match(NOT_SHOWN)?.slice(1).map(Number) ?? [];
      expect(from).toBeGreaterThan(1);
      expect(from).toBeLessThanOrEqual(room + 1);
      expect(to).toBe(top(t));
      expect(answersRow(t)).toBe(before);
      while (top(t) > room) {
        expect(t.view.frame()).toMatch(NOT_SHOWN);
        await page(t, "Up");
      }
      expect(t.view.frame()).not.toMatch(NOT_SHOWN);
      await allowed(t);
    } finally {
      await t.view.unmount();
    }
  });

  it("still misses the rows between two jumps", async () => {
    const t = await opened(detail);
    try {
      await jump(t, 9999);
      while (top(t) > 35) await page(t, "Up");
      const gap = top(t);
      await jump(t, 0);
      expect(t.view.frame().match(NOT_SHOWN)?.[2]).toBe(String(gap));
      await refused(t);
      while (top(t) < gap) await page(t, "Down");
      expect(t.view.frame()).not.toMatch(NOT_SHOWN);
      await allowed(t);
    } finally {
      await t.view.unmount();
    }
  });

  it.each([
    ["each page waited for", 160],
    ["the next page pressed during the glide", 16],
    ["the page key held", 1],
  ])("is allowed after the page key alone, %s", async (_way, millis) => {
    for (const glides of [true, false]) {
      const t = await opened(detail, { animate: glides });
      try {
        const seen = new Set<string>();
        const look = (): void => {
          for (const row of ROWS) if (said(t).includes(row)) seen.add(row);
        };
        look();
        for (let press = 0; press < 400 && !atEnd(t); press++) {
          await t.actions.run("approval.pageDown");
          for (let passed = 0; passed < millis; passed += 16) {
            await t.view.user.advanceTime(Math.min(16, millis));
            look();
          }
        }
        expect([...seen].toSorted()).toEqual(ROWS);
        expect(t.view.frame()).not.toMatch(NOT_SHOWN);
        await allowed(t);
      } finally {
        await t.view.unmount();
      }
    }
  });

  it("is allowed after the mouse wheel alone, a notch of three rows at a time", async () => {
    let clock = 0;
    // So far apart that each is a notch of its own.
    const t = await opened(detail, { notchRows: 3, now: () => (clock += 100) });
    try {
      for (let notch = 0; notch < 40 && !atEnd(t); notch++) {
        await t.actions.run("approval.allowOnce");
        expect(t.control.answers).toEqual([]);
        const [row = ""] = t.view.frame().match(/step-\d+/u) ?? [];
        await t.view.user.scroll(t.view.getByText(new RegExp(row, "u")), 1);
      }
      await t.refresh();
      await allowed(t);
    } finally {
      await t.view.unmount();
    }
  });

  it.each(["scrollDown", "pageDown"] as const)(
    "is allowed with one row of room after %s alone",
    async (by) => {
      const t = await opened(detail, undefined, 14);
      try {
        expect(await allowedAfter(t, ROWS, byKey, by)).toBe(true);
      } finally {
        await t.view.unmount();
      }
    },
  );

  it("is not allowed by a jump to its end above an open sheet", async () => {
    const sheet = (
      <ModalSheet label="Servers" title="Servers" width={60} onClose={() => undefined}>
        <span>Probe</span>
      </ModalSheet>
    );
    const t = await opened(detail, undefined, 50, sheet);
    try {
      await jump(t, 9999);
      expect(said(t)).toContain("step-59");
      expect(t.view.frame()).toMatch(NOT_SHOWN);
      await t.view.user.keyboard("{Alt>}w{/Alt}");
      await t.view.user.press(t.view.getByRole("button", { name: /^Allow once/u }));
      expect(t.control.answers).toEqual([]);
      expect(said(t)).toContain("outofsight");
      while (top(t) > 0) await page(t, "Up");
      await allowed(t);
    } finally {
      await t.view.unmount();
    }
  });
});
