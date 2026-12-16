import { afterEach, describe, expect, it } from "vitest";
import { composerFeature } from "../../../../../apps/sypi/src/features/composer/index.ts";
import { mountShell } from "../../shell/testing.tsx";

const HINT = "shift+enter newline";
const SHIFT_ENTER = "\u001b[13;2u";

let mounted: Awaited<ReturnType<typeof mountShell>> | undefined;
afterEach(async () => {
  await mounted?.stop();
  mounted = undefined;
});

const start = async (columns: number, rows: number, composer: Record<string, unknown> = {}) => {
  mounted = await mountShell(
    [composerFeature],
    { ui: { mode: "minimal" }, composer },
    { columns, rows },
  );
  await mounted.settle();
  return mounted;
};

/** A prompt row without the box's side edges (half blocks on cells). */
const inner = (line: string): string => line.replace(/^\s*\u2590|\u258c\s*$/gu, "");
const edge = (line: string): boolean => /^\s*[\u2580\u2584]+\s*$/u.test(line);

/** The prompt box's rows from its `›` row to the hint line under it, edges and side blocks removed. */
const body = (frame: string): string[] => {
  const lines = frame.split("\n");
  const first = lines.findIndex((line) => inner(line).trimStart().startsWith("\u203a"));
  const hint = lines.findIndex((line, at) => at > first && line.includes(HINT));
  expect(first).toBeGreaterThanOrEqual(0);
  expect(hint).toBeGreaterThan(first);
  const rows = lines
    .slice(first, hint)
    .filter((line) => !edge(line))
    .map(inner);
  // The band is followed by one blank row (the mockup's gap) before the hint.
  expect(rows.at(-1)?.trim()).toBe("");
  return rows.slice(0, -1);
};

describe.each([
  [110, 34],
  [60, 40],
])("minimal composer at %sx%s", (columns, rows) => {
  it("is one prompt row with the hint under it, a blank row between", async () => {
    const m = await start(columns, rows);
    const rowsBetween = body(m.view.frame());
    expect(rowsBetween).toHaveLength(1);
    expect(rowsBetween[0]?.trimStart().startsWith("\u203a Message")).toBe(true);
    expect(rowsBetween[0]).not.toContain(HINT);
    expect(m.view.frame()).not.toContain("Send ");
    expect(m.view.frame()).toContain("enter send \u00b7 shift+enter newline");
  });

  it("grows with the text up to the configured maximum", async () => {
    const m = await start(columns, rows, { maxRows: 4 });
    await m.view.user.keyboard(`one${SHIFT_ENTER}two${SHIFT_ENTER}three`);
    await m.settle();
    expect(body(m.view.frame()).map((line) => line.trim())).toEqual(["\u203a one", "two", "three"]);
    for (let n = 0; n < 8; n += 1) await m.view.user.keyboard(`${SHIFT_ENTER}more`);
    await m.settle();
    expect(body(m.view.frame())).toHaveLength(4);
  });

  it("lists slash commands above the prompt", async () => {
    const m = await start(columns, rows);
    await m.view.user.keyboard("/the");
    await m.settle();
    const lines = m.view.frame().split("\n");
    const prompt = lines.findIndex((line) => inner(line).trimStart().startsWith("\u203a /the"));
    expect(prompt).toBeGreaterThan(0);
    expect(lines.slice(0, prompt).join("\n")).toContain("/theme");
  });
});

describe("minimal composer height follows the terminal", () => {
  const grown = async (rows: number, composer: Record<string, unknown> = {}) => {
    const m = await start(110, rows, composer);
    for (let n = 0; n < 30; n += 1) await m.view.user.keyboard(`${SHIFT_ENTER}x`);
    await m.settle();
    return body(m.view.frame()).length;
  };

  it.each([
    [60, 18],
    [24, 12],
    [14, 6],
  ])("on %s rows the prompt grows to %s", async (rows, expected) => {
    expect(await grown(rows)).toBe(expected);
  });

  it("obeys a maxRows the user chose", async () => {
    expect(await grown(60, { maxRows: 5 })).toBe(5);
  });
});

it("keeps Full's card unchanged", async () => {
  mounted = await mountShell([composerFeature], {}, { columns: 110, rows: 34 });
  await mounted.settle();
  const frame = mounted.view.frame();
  expect(frame).toContain("Send");
  expect(frame).not.toContain("\u203a");
});
