import { describe, expect, it } from "vitest";
import { ModalSheet } from "../../../../../apps/sypi/src/features/modal-sheet.tsx";
import { allowedAfter, said } from "./harness.tsx";
import {
  allowed,
  atEnd,
  byKey,
  jump,
  LONG,
  opened,
  page,
  ROWS,
  rowsInSight,
  top,
} from "./long-request.tsx";

const NOT_SHOWN = /Rows not shown yet: (\d+)/u;

describe.each(LONG)("a long %s", (_name, detail) => {
  it("is not allowed by a jump to its end, until the rows jumped over were scrolled through", async () => {
    for (const way of ["key", "button"]) {
      const t = await opened(detail);
      try {
        const seen = new Set(rowsInSight(t));
        await jump(t, 9999);
        expect(atEnd(t)).toBe(true);
        for (const row of rowsInSight(t)) seen.add(row);
        const first = ROWS.find((row) => !seen.has(row));
        if (way === "key") await byKey(t);
        else await t.view.user.press(t.view.getByRole("button", { name: /^Allow once/u }));
        await t.refresh();
        expect(rowsInSight(t)).toContain(first);
        while (NOT_SHOWN.test(t.view.frame())) {
          expect(t.control.answers).toEqual([]);
          await page(t, "Down");
        }
        expect(t.control.answers).toEqual([]);
        await allowed(t);
      } finally {
        await t.view.unmount();
      }
    }
  });

  it("says after jumps how many rows were not shown, in the row that said there is more", async () => {
    const t = await opened(detail);
    const answersRow = () => t.view.getByRole("button", { name: /^Allow once/u }).row;
    try {
      const before = answersRow();
      expect(t.view.frame()).toContain("More below");
      const seen = new Set(rowsInSight(t));
      for (const row of [25, 9999]) {
        await jump(t, row);
        for (const name of rowsInSight(t)) seen.add(name);
      }
      const hidden = ROWS.length - seen.size;
      const count = Number(t.view.frame().match(NOT_SHOWN)?.[1]);
      expect(count).toBe(hidden);
      expect(answersRow()).toBe(before);
      let last = count;
      while (top(t) > 0 && NOT_SHOWN.test(t.view.frame())) {
        await page(t, "Up");
        const left = Number(t.view.frame().match(NOT_SHOWN)?.[1] ?? 0);
        expect(left).toBeLessThanOrEqual(last);
        last = left;
      }
      expect(last).toBe(0);
      await allowed(t);
    } finally {
      await t.view.unmount();
    }
  });

  it("still misses the rows between two jumps", async () => {
    const t = await opened(detail);
    try {
      const start = rowsInSight(t);
      await jump(t, 9999);
      const seen = new Set([...start, ...rowsInSight(t)]);
      while (top(t) > 35) {
        await page(t, "Up");
        for (const row of rowsInSight(t)) seen.add(row);
      }
      const gap = top(t);
      await jump(t, 0);
      expect(Number(t.view.frame().match(NOT_SHOWN)?.[1])).toBe(ROWS.length - seen.size);
      await byKey(t);
      await t.refresh();
      // The press goes to the gap and answers nothing.
      expect(top(t)).toBeGreaterThan(0);
      expect(t.view.frame()).toMatch(NOT_SHOWN);
      while (top(t) < gap) {
        expect(t.control.answers).toEqual([]);
        await page(t, "Down");
      }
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
      const t = await opened(detail, { scrollFeel: { animate: glides } });
      try {
        const seen = new Set<string>();
        const look = (): void => {
          for (const row of rowsInSight(t)) seen.add(row);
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
    const t = await opened(detail, { scrollFeel: { notchRows: 3, now: () => (clock += 100) } });
    try {
      for (let notch = 0; notch < 40 && !atEnd(t); notch++) {
        expect(t.approvals.read.current).toBe("");
        const [row = ""] = t.view.frame().match(/step-\d+/u) ?? [];
        await t.view.user.scroll(t.view.getByText(new RegExp(row, "u")), 1);
      }
      expect(t.control.answers).toEqual([]);
      await t.refresh();
      await allowed(t);
    } finally {
      await t.view.unmount();
    }
  });

  it.each(["scrollDown", "pageDown"] as const)(
    "is allowed with one row of room after %s alone",
    async (by) => {
      const t = await opened(detail, { rows: 14 });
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
    const t = await opened(detail, { rows: 50, sheet });
    try {
      await jump(t, 9999);
      expect(said(t)).toContain("step-59");
      expect(t.view.frame()).toMatch(NOT_SHOWN);
      const end = top(t);
      await t.view.user.keyboard("{Alt>}w{/Alt}");
      await t.refresh();
      expect(top(t)).toBeLessThan(end);
      expect(t.control.answers).toEqual([]);
      await jump(t, 9999);
      await t.view.user.press(t.view.getByRole("button", { name: /^Allow once/u }));
      await t.refresh();
      expect(top(t)).toBeLessThan(end);
      expect(t.control.answers).toEqual([]);
      while (NOT_SHOWN.test(t.view.frame())) {
        expect(t.control.answers).toEqual([]);
        await page(t, "Down");
      }
      await allowed(t);
    } finally {
      await t.view.unmount();
    }
  });
});
