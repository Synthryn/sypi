import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changePreview } from "../../../../../packages/runtime/src/service/approval-preview.ts";
import { noteKey } from "../../../../../apps/sypi/src/actions/chord-hint.tsx";
import { ModalSheet } from "../../../../../apps/sypi/src/features/modal-sheet.tsx";
import { allowEveryWay, COMMAND, EDIT, type Mounted } from "./harness.tsx";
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
  wordsInSight,
} from "./long-request.tsx";

const LINE = /Rows not shown yet: (?<count>\d+)(?: \((?<key>[^)]+)\))?/u;
const command = { ...COMMAND, arguments: `command: ${ROWS.join("\n")}\ndirectory: /work` };
const keys = (bound: Readonly<Record<string, readonly string[]>>) => ({
  actions: {
    keymap: Object.fromEntries(
      Object.entries(bound).map(([id, chords]) => [`approval.${id}`, { keys: chords }]),
    ),
    commands: {},
  },
});
const line = (t: Mounted) => t.view.frame().match(LINE);

describe("the line after a jump over rows", () => {
  it.each([
    ["the page keys as shipped", {}, 100, "Alt+PgUp", "Alt+PgDn"],
    [
      "other page keys",
      keys({ pageUp: ["ctrl+u"], pageDown: ["ctrl+d"] }),
      100,
      "Ctrl+U",
      "Ctrl+D",
    ],
    ["the line keys alone", keys({ pageUp: [], pageDown: [] }), 100, "Alt+Up", "Alt+Down"],
    [
      "no scroll key",
      keys({ pageUp: [], pageDown: [], scrollUp: [], scrollDown: [] }),
      100,
      undefined,
      undefined,
    ],
    ["keys left off the card", { approvals: { showKeys: false } }, 100, undefined, undefined],
    ["a narrow window", {}, 38, undefined, undefined],
  ])("names the key that leads to them: %s", async (_name, settings, columns, up, down) => {
    const t = await opened(command, { settings, columns });
    try {
      await jump(t, 9999);
      expect(line(t)?.groups?.["key"]).toBe(up);
      expect(line(t)).not.toBeNull();
      await jump(t, 0);
      expect(line(t)?.groups?.["key"]).toBe(down);
      expect(line(t)).not.toBeNull();
    } finally {
      await t.view.unmount();
    }
  });
});

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
afterEach(() => void vi.useRealTimers());

const GUARD = { ask: { permissionGuardMillis: 1000 } };
const guard = async (t: Mounted): Promise<void> => {
  await vi.advanceTimersByTimeAsync(1000);
  await t.refresh();
};
const press = async (t: Mounted, name: RegExp): Promise<void> => {
  await t.view.user.press(t.view.getByRole("button", { name }));
  await t.refresh();
};
/** The card of a long request whose guard has passed, and the rows in sight so far. */
async function waiting(detail: (typeof LONG)[number][1], more: Parameters<typeof opened>[1] = {}) {
  const t = await opened(detail, { ...more, settings: { ...GUARD, ...more.settings } });
  await guard(t);
  return { t, seen: new Set(rowsInSight(t)) };
}

describe.each(LONG)("a long %s", (_name, detail) => {
  it("goes to its first unread row by a press on that line, and is read on by keys", async () => {
    const { t, seen } = await waiting(detail);
    try {
      await jump(t, 9999);
      for (const row of rowsInSight(t)) seen.add(row);
      await t.view.user.press(t.view.getByText(LINE));
      await t.refresh();
      expect(rowsInSight(t)).toContain(ROWS.find((row) => !seen.has(row)));
      // Only what it brought into sight counts as shown.
      for (const row of rowsInSight(t)) seen.add(row);
      expect(Number(line(t)?.groups?.["count"])).toBe(ROWS.length - seen.size);
      expect(t.approvals.read.current).toBe("");
      while (line(t) !== null) await page(t, "Down");
      expect(t.control.answers).toEqual([]);
      await guard(t);
      await allowed(t);
    } finally {
      await t.view.unmount();
    }
  });

  it("is paged through by presses on Allow, each for the guard's time, and allowed once at its end", async () => {
    const words = ROWS.length + (detail.tool === "command" ? 1 : 0);
    for (const rows of [14, 18, 30])
      for (const way of ["key", "button"]) {
        const { t } = await waiting(detail, { rows });
        const seen = new Set(wordsInSight(t));
        try {
          const answer = () => (way === "key" ? byKey(t) : press(t, /^Allow once/u));
          for (let tries = 0; tries < 90 && t.control.answers.length === 0; tries++) {
            const all = seen.size === words;
            await answer();
            await t.refresh();
            expect(t.control.answers.length > 0).toBe(all);
            if (all) break;
            for (const row of wordsInSight(t)) seen.add(row);
            // The same press again at once does nothing.
            const at = top(t);
            await answer();
            await t.refresh();
            expect(top(t)).toBe(at);
            expect(t.control.answers).toEqual([]);
            await guard(t);
          }
          expect(t.control.answers).toEqual([["a1", "once"]]);
        } finally {
          await t.view.unmount();
        }
      }
  });

  it("grants nothing by any way tried at once after a jump to its end", async () => {
    for (const columns of [70, 160]) {
      const { t } = await waiting(detail, { columns });
      try {
        await jump(t, 9999);
        await allowEveryWay(t);
        expect(t.control.answers).toEqual([]);
        expect(t.approvals.read.current).toBe("");
      } finally {
        await t.view.unmount();
      }
    }
  });

  it("is read on by the keyboard after a press on that line above an open sheet", async () => {
    const sheet = (
      <ModalSheet label="Servers" title="Servers" width={60} onClose={() => undefined}>
        <span>Probe</span>
      </ModalSheet>
    );
    const { t } = await waiting(detail, { rows: 50, sheet });
    try {
      await jump(t, 9999);
      await t.view.user.press(t.view.getByText(LINE));
      await t.refresh();
      for (let turn = 0; turn < 20 && line(t) !== null; turn++) {
        await t.view.user.keyboard("{Alt>}{PageDown}{/Alt}");
        await t.refresh();
      }
      expect(line(t)).toBeNull();
      expect(t.control.answers).toEqual([]);
      await guard(t);
      await t.view.user.keyboard("{Alt>}w{/Alt}");
      expect(t.control.answers).toEqual([["a1", "once"]]);
    } finally {
      await t.view.unmount();
    }
  });

  it.each([
    [
      "as shipped",
      { key: "w", modifiers: ["alt" as const] },
      (t: Mounted) => t.view.user.keyboard("{Alt>}w{/Alt}"),
    ],
    // The test keyboard has no function keys: the action runs as its key would run it.
    ["bound to F2", { key: "F2", modifiers: [] }, byKey],
  ])("moves one page under a held answer key %s, and grants nothing", async (_how, key, answer) => {
    const { t } = await waiting(detail);
    try {
      const pages = new Set<number>();
      for (let held = 0; held < 80; held++) {
        noteKey({ ...key, eventType: "press" });
        await answer(t);
        await vi.advanceTimersByTimeAsync(30);
        await t.refresh();
        pages.add(top(t));
      }
      expect(pages.size).toBe(1);
      expect(atEnd(t)).toBe(false);
      expect(t.control.answers).toEqual([]);
    } finally {
      await t.view.unmount();
    }
  });

  it("scrolls by the menu's Always allow while rows are unread, and grants nothing", async () => {
    const { t } = await waiting(detail, { columns: 70 });
    try {
      await jump(t, 9999);
      const end = top(t);
      await press(t, /More answers/u);
      await t.view.user.press(t.view.getByRole("menuitem", { name: /^Always allow/u }));
      await guard(t);
      expect(top(t)).toBeLessThan(end);
      expect(t.control.answers).toEqual([]);
      while (line(t) !== null) await page(t, "Down");
      await guard(t);
      await press(t, /More answers/u);
      await t.view.user.press(t.view.getByRole("menuitem", { name: /^Always allow/u }));
      expect(t.control.answers).toEqual([["a1", "always"]]);
    } finally {
      await t.view.unmount();
    }
  });
});

it("leaves the keys with the review after a press on that line", async () => {
  const before = Array.from({ length: 60 }, (_, at) => `line ${at}\n`);
  const after = before.map((text, at) => ([2, 20, 40, 55].includes(at) ? `NEW ${at}\n` : text));
  const diff = changePreview("src/app.ts", before.join(""), after.join(""));
  if (diff === undefined) throw new Error("no change");
  const { t } = await waiting({ ...EDIT, diff });
  try {
    expect(t.view.frame()).toContain("Apply 4 of 4");
    await jump(t, 9999);
    const end = top(t);
    await t.view.user.press(t.view.getByText(LINE));
    await guard(t);
    expect(top(t)).toBeLessThan(end);
    await t.view.user.keyboard("{Enter}");
    await guard(t);
    expect(t.control.answers).toEqual([]);
    await t.view.user.keyboard(" ");
    await t.refresh();
    expect(t.view.frame()).toContain("Apply 3 of 4");
    for (let turn = 0; turn < 20 && t.control.answers.length === 0; turn++) {
      await t.view.user.keyboard("{Enter}");
      await guard(t);
    }
    expect(t.control.reviews).toEqual([{ accepted: [1, 2, 3], edits: [] }]);
  } finally {
    await t.view.unmount();
  }
});
