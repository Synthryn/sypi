import { afterEach, describe, expect, it } from "vitest";
import { mountMenu, toolCall, unmountMenu } from "./harness.tsx";

afterEach(unmountMenu);

type Menu = Awaited<ReturnType<typeof mountMenu>>;

async function conversation(options: Parameters<typeof mountMenu>[0]) {
  const m = await mountMenu(options);
  m.say("assistant-1", "assistant", "Looking at the file now.");
  for (const n of ["one", "two"]) {
    toolCall(m, {
      id: n,
      name: "read",
      input: `{"path":"src/${n}.ts"}`,
      output: `${n}-output`,
    });
  }
  await m.settle();
  return m;
}

/** The cell of `mark` on the line holding the second card's path. */
function onSecondCard(m: Menu, mark: string): { row: number; column: number } {
  const lines = m.view.frame().split("\n");
  const row = lines.findIndex((line) => line.includes("src/two.ts"));
  const column = lines[row]?.lastIndexOf(mark) ?? -1;
  expect(column).toBeGreaterThanOrEqual(0);
  return { row, column };
}

/** Whether the item is drawn inside the 20-row window. */
function onScreen(m: Menu, name: string): boolean {
  const row = m.view.queryByRole("menuitem", { name })?.row;
  return typeof row === "number" && row >= 0 && row < 20 && m.view.frame().includes(name);
}

async function tap(m: Menu, at: { row: number; column: number }): Promise<void> {
  await m.view.user.pointer({ ...at, action: "click" });
  await m.settle();
}

// The message bar's Markdown button is an icon: Ⓜ.
const MARKDOWN = "\u24c2";
const MORE_MARK = "\u2026";
const MORE = "Actions";
const ITEMS = [
  "Copy input",
  "Copy output",
  "Run again",
  "Copy text",
  "Copy as Markdown",
  "Quote in composer",
  "Annotate",
  "Fork from here",
  "Pin message",
  "Open src/two.ts",
  "Copy path src/two.ts",
  "Attach src/two.ts",
];

/**
 * The newer SyTUI puts a menu back on its focused row at the first wheel report after a re-render,
 * so one spare report goes first; it is one row of the same scroll on the published version.
 */
const wheel = async (
  m: Menu,
  over: Parameters<Menu["view"]["user"]["scroll"]>[0],
  rows: number,
) => {
  await m.view.user.scroll(over, 1);
  await m.view.user.scroll(over, rows);
};

describe("touch", () => {
  it("leaves a wide window without the tool card button or a standing message bar", async () => {
    const m = await conversation({});
    expect(m.view.queryByRole("button", { name: MORE })).toBeNull();
    expect(m.view.frame()).not.toContain(MARKDOWN);
  });

  it.each(["full", "minimal"])(
    "copies the second card's output by tap alone at 40x20 in %s mode",
    async (mode) => {
      const m = await conversation({
        columns: 40,
        rows: 20,
        settings: { ui: { mode, touch: mode === "minimal" } },
      });
      await tap(m, onSecondCard(m, MORE_MARK));
      await m.view.user.press(m.view.getByRole("menuitem", { name: "Copy output" }));
      await m.settle();
      expect(m.copied).toEqual(["two-output"]);
    },
  );

  it("can scroll to every item of the card's menu at 40x20", async () => {
    const m = await conversation({ columns: 40, rows: 20 });
    await tap(m, onSecondCard(m, MORE_MARK));
    const reached = new Set<string>();
    for (let step = 0; step < 8; step++) {
      // The wheel goes to an item that is on screen, as a finger would.
      let under: ReturnType<Menu["view"]["queryByRole"]> = null;
      for (const name of ITEMS) {
        const item = m.view.queryByRole("menuitem", { name });
        const row = item?.row;
        if (row === undefined || row === null || row < 0 || row >= 20) continue;
        reached.add(name);
        under ??= item;
      }
      if (under === null) break;
      await wheel(m, under, 6);
      await m.settle();
    }
    expect([...reached].toSorted()).toEqual(ITEMS.toSorted());
  });

  it("brings each item on screen as the arrow keys reach it at 40x20", async () => {
    const m = await conversation({ columns: 40, rows: 20 });
    await tap(m, onSecondCard(m, MORE_MARK));
    expect(onScreen(m, "Copy path src/two.ts")).toBe(false);
    const rest = ITEMS.slice(1);
    expect(rest.length).toBeGreaterThan(0);
    for (const name of rest) {
      await m.view.user.keyboard("{ArrowDown}");
      await m.settle();
      expect([name, onScreen(m, name)]).toEqual([name, true]);
    }
    await m.view.user.keyboard("{ArrowUp}");
    await m.settle();
    expect(onScreen(m, "Copy path src/two.ts")).toBe(true);
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(m.copied).toEqual(["src/two.ts"]);
  });

  it("runs the item under the finger after the menu was scrolled at 40x20", async () => {
    const m = await conversation({ columns: 40, rows: 20 });
    await tap(m, onSecondCard(m, MORE_MARK));
    await wheel(m, m.view.getByRole("menuitem", { name: "Copy output" }), 40);
    await m.settle();
    const lines = m.view.frame().split("\n");
    const row = lines.findIndex((line) => line.includes("Copy path"));
    expect(row).toBeGreaterThanOrEqual(0);
    await tap(m, { row, column: lines[row]?.indexOf("Copy path") ?? -1 });
    expect(m.copied).toEqual(["src/two.ts"]);
  });

  // A tap one row above or below the text must do what a tap on it does.
  it.each([
    ["full", "read"],
    ["full", "\u2713"],
    ["minimal", "read"],
  ])("opens and closes a card three rows high (%s mode, on %s)", async (mode, mark) => {
    const m = await conversation({ rows: 30, settings: { ui: { mode, touch: true } } });
    const above = onSecondCard(m, mark);
    await tap(m, { ...above, row: above.row - 1 });
    expect(m.view.frame()).toContain("two-output");
    const below = onSecondCard(m, mark);
    await tap(m, { ...below, row: below.row + 1 });
    expect(m.view.frame()).not.toContain("two-output");
  });

  it.each(["full", "minimal"])(
    "gives the card's More button three rows in %s mode",
    async (mode) => {
      const m = await conversation({ rows: 30, settings: { ui: { mode, touch: true } } });
      for (const offset of [-1, 1]) {
        const at = onSecondCard(m, MORE_MARK);
        await tap(m, { ...at, row: at.row + offset });
        expect(m.view.queryByRole("menuitem", { name: "Copy output" })).not.toBeNull();
        await m.view.user.keyboard("{Escape}");
        await m.settle();
      }
    },
  );

  it.each(["full", "minimal"])(
    "shows the newest reply's bar and the card's button in %s mode with the switch on",
    async (mode) => {
      const m = await conversation({ settings: { ui: { mode, touch: true } } });
      expect(m.view.frame()).toContain(MARKDOWN);
      expect(onSecondCard(m, MORE_MARK).row).toBeGreaterThan(0);
    },
  );

  it("keeps Minimal mode as it was with the switch off, also in a narrow window", async () => {
    const m = await conversation({ columns: 40, rows: 20, settings: { ui: { mode: "minimal" } } });
    expect(m.view.queryByRole("button", { name: MORE })).toBeNull();
    const lines = m.view.frame().split("\n");
    expect(lines.join("\n")).not.toContain(MARKDOWN);
    const first = lines.findIndex((line) => line.includes("src/one.ts"));
    expect(lines[first + 1]).toContain("src/two.ts");
  });

  it("gives only the newest reply a bar in Minimal mode", async () => {
    const m = await conversation({ settings: { ui: { mode: "minimal", touch: true } } });
    m.say("user-1", "user", "And again.");
    m.say("assistant-2", "assistant", "Done.");
    await m.settle();
    expect(m.view.frame().split(MARKDOWN)).toHaveLength(2);
  });

  it("shows the card's button on a narrow window, inside the screen", async () => {
    const m = await conversation({ columns: 40, rows: 20 });
    const at = onSecondCard(m, MORE_MARK);
    expect(at.column).toBeLessThan(40);
    expect(at.row).toBeLessThan(20);
  });
});
