import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { visualRows } from "../../../../../apps/sypi/src/features/composer/model.ts";
import { stopHintsDrawn } from "../../../../../apps/sypi/src/features/run-control/stop-hint.tsx";
import { mount, type Mounted } from "./harness.tsx";

let mounted: Mounted | undefined;
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
  stopHintsDrawn.set(0);
  vi.useRealTimers();
});

async function start(...[settings, options]: Parameters<typeof mount>): Promise<Mounted> {
  mounted = await mount(settings, options);
  return mounted;
}

async function reply(m: Mounted): Promise<void> {
  m.client.push(
    { type: "session.opened", sessionId: "s1", seq: 1, title: "S" },
    { type: "run.started", sessionId: "s1", seq: 2, runId: "r1" },
  );
  m.client.flush();
  m.client.switchSession("s1");
  await m.settle();
}

/** Lets the wait after which Stop answers go by. */
async function pause(m: Mounted): Promise<void> {
  await vi.advanceTimersByTimeAsync(700);
  await m.settle();
}

const button = (m: Mounted, name: string | RegExp) => m.view.getByRole("button", { name });
const has = (m: Mounted, name: string | RegExp): boolean =>
  m.view.queryByRole("button", { name }) !== null;
const row = (m: Mounted, text: string): number =>
  m.view
    .frame()
    .split("\n")
    .findIndex((line) => line.includes(text));

describe("the one button of the message box", () => {
  it("is Stop while a reply runs and nothing, or only blanks, is typed", async () => {
    const m = await start();
    await reply(m);
    expect(has(m, "Stop")).toBe(true);
    await m.view.user.keyboard("  ");
    expect(has(m, "Stop")).toBe(true);
    expect(has(m, /^Send/u)).toBe(false);
    await pause(m);
    await m.view.user.press(button(m, "Stop"));
    expect(m.stops).toEqual([1]);
    expect(m.sent).toEqual([]);
  });

  it("is Send with a draft while a reply runs, says that it waits, and leaves the reply alone", async () => {
    const m = await start();
    await reply(m);
    await m.view.user.keyboard("next");
    expect(has(m, "Stop")).toBe(false);
    await m.view.user.press(button(m, "Send, waits until the reply ends"));
    expect(m.sent).toEqual(["next"]);
    expect(m.stops).toEqual([]);
  });

  it.each([
    ["interrupt", "Send, stops the reply first"],
    ["steer", "Send, goes into the running reply"],
  ])("names what Send does with queue.sendMode %s", async (sendMode, name) => {
    const m = await start({ queue: { sendMode } });
    await m.view.user.keyboard("next");
    expect(has(m, "Send")).toBe(true);
    await reply(m);
    m.client.setDraft("s1", "next");
    await m.settle();
    expect(has(m, name)).toBe(true);
  });

  it("does not stop the reply with the second press of a double click on Send", async () => {
    const m = await start();
    await reply(m);
    await m.view.user.keyboard("next");
    await m.view.user.press(button(m, /^Send/u));
    await m.settle();
    await m.view.user.press(button(m, "Stop"));
    expect(m.sent).toEqual(["next"]);
    expect(m.stops).toEqual([]);
    await pause(m);
    await m.view.user.press(button(m, "Stop"));
    expect(m.stops).toEqual([1]);
  });

  it("does not stop the reply with a repeated Enter on Send, however long it is held", async () => {
    const m = await start();
    await reply(m);
    await m.view.user.keyboard("next");
    await m.view.user.keyboard("{Tab}");
    for (let press = 0; press < 5; press++) {
      await m.view.user.keyboard("{Enter}");
      await vi.advanceTimersByTimeAsync(400);
      await m.settle();
    }
    expect(m.sent).toEqual(["next"]);
    expect(m.stops).toEqual([]);
    await pause(m);
    await m.view.user.keyboard("{Enter}");
    expect(m.stops).toEqual([1]);
  });

  it("is as wide as Stop as it is as Send, up to the key cap at its end", async () => {
    const m = await start({}, { columns: 120 });
    await reply(m);
    await m.view.user.keyboard("next");
    const at = row(m, "Send");
    const cap = m.view.frame().split("\n")[at]?.indexOf("\u23ce") ?? -1;
    expect(cap).toBeGreaterThan(0);
    await m.view.user.keyboard("{Backspace}{Backspace}{Backspace}{Backspace}");
    await pause(m);
    expect(m.view.frame()).not.toContain("\u23ce");
    await m.view.user.pointer({ column: cap, row: at, action: "click" });
    expect(m.stops).toEqual([1]);
  });

  it("says in the box how to stop only while Send has Stop's place and no other line says it", async () => {
    const m = await start();
    await m.view.user.keyboard("next");
    expect(m.view.frame()).not.toContain("to stop");
    await reply(m);
    expect(m.view.frame()).not.toContain("to stop");
    await m.view.user.keyboard("next");
    expect(m.view.frame()).toContain("to stop");
    stopHintsDrawn.set(1);
    await m.settle();
    expect(m.view.frame()).not.toContain("to stop");
  });
});

describe("the form of the message box", () => {
  const LINE = "Explain the retry loop";

  // One row of label and one more below it that a press hits too, whatever the header does.
  it.each([
    [50, 16],
    [60, 16],
    [60, 20],
    [60, 24],
    [70, 20],
    [80, 24],
  ])("gives the button two rows on pixels at %dx%d", async (columns, rows) => {
    const m = await start({}, { columns, rows, graphics: true });
    await m.view.user.keyboard("next");
    const at = row(m, "Send");
    const column = m.view.frame().split("\n")[at]?.indexOf("Send") ?? -1;
    await m.view.user.pointer({ column, row: at + 1, action: "click" });
    expect(m.sent).toEqual(["next"]);
  });

  it("keeps text and button on one row while a narrow box holds the draft in one line, then puts the button below", async () => {
    const m = await start({}, { columns: 50 });
    expect(row(m, "Message SyPi")).toBe(row(m, "Send"));
    await m.view.user.keyboard(LINE);
    expect(row(m, LINE)).toBe(row(m, "Send"));
    await m.view.user.keyboard(" and why it waits twice");
    expect(row(m, "Send")).toBeGreaterThan(row(m, "waits twice"));
    // The field stayed the same one: every letter arrived, and the next one does.
    await m.view.user.keyboard("!");
    expect(m.client.get().ui[""]?.draft ?? "").toBe(`${LINE} and why it waits twice!`);
  });

  it("keeps the button beside the last line in a wide box", async () => {
    const m = await start({}, { columns: 120 });
    m.client.setDraft("", "one\ntwo\nthree");
    await m.settle();
    expect(row(m, "three")).toBe(row(m, "Send"));
    expect(row(m, "one")).toBe(row(m, "Send") - 2);
  });

  it("does not switch to and fro while one letter is typed and deleted at the edge", async () => {
    const m = await start({}, { columns: 50 });
    let typed = 0;
    while (row(m, "Send") === Math.max(row(m, "Message SyPi"), row(m, "x")) && typed < 50) {
      await m.view.user.keyboard("x");
      typed += 1;
    }
    expect(typed).toBeLessThan(50);
    const below = (): boolean => row(m, "Send") > row(m, "x");
    await m.view.user.keyboard("{Backspace}");
    expect(below()).toBe(true);
    await m.view.user.keyboard("{Backspace}{Backspace}{Backspace}{Backspace}");
    expect(below()).toBe(false);
  });
});

describe("the rows a draft takes", () => {
  it.each([
    ["moves a word that does not fit to the next row", "aaaa bbbb cccc", 9, 2],
    ["counts a row the letters alone would not need", "aaaaaa bbbbbb cccccc", 10, 3],
    ["cuts a word longer than the field", "a".repeat(25), 10, 3],
    ["counts an empty line", "a\n\nb", 10, 3],
    ["gives a full line one row", "a".repeat(10), 10, 1],
    ["lets a blank hang at the end of a full row", "aaaaaaaaaa bbb cccccc", 10, 2],
    ["lets many blanks hang at the end of a row", `aaaaaa${" ".repeat(20)}bbb`, 10, 2],
    ["cuts a long word beside the text before it", `ab ${"c".repeat(14)}`, 12, 2],
  ])("%s", (_what, text, width, rows) => {
    expect(visualRows(text, width)).toBe(rows);
  });
});
