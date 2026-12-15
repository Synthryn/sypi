import { afterEach, describe, expect, it } from "vitest";
import { composerFeature } from "../../../../../apps/sypi/src/features/composer/index.ts";
import { mountShell } from "../../shell/testing.tsx";

const RULE = /^\s?─+\s?$/u;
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

/** Rows between the two rules and the prompt's text. */
const body = (frame: string): string[] => {
  const lines = frame.split("\n");
  const rules = lines.flatMap((line, at) => (RULE.test(line) ? [at] : []));
  expect(rules).toHaveLength(2);
  return lines.slice((rules[0] ?? 0) + 1, rules[1]);
};

describe.each([
  [110, 34],
  [60, 40],
])("minimal composer at %sx%s", (columns, rows) => {
  it("is a prompt row between two rules with the hint as placeholder", async () => {
    const m = await start(columns, rows);
    const rowsBetween = body(m.view.frame());
    expect(rowsBetween).toHaveLength(1);
    expect(rowsBetween[0]?.trimStart().startsWith("\u203a Message")).toBe(true);
    expect(rowsBetween[0]).toContain("shift+enter newline");
    expect(m.view.frame()).not.toContain("Send ");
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

  it("lists slash commands above the top rule", async () => {
    const m = await start(columns, rows);
    await m.view.user.keyboard("/the");
    await m.settle();
    const lines = m.view.frame().split("\n");
    const prompt = lines.findIndex((line) => line.trimStart().startsWith("\u203a /the"));
    expect(prompt).toBeGreaterThan(0);
    const top = lines.findLastIndex((line, at) => at < prompt && RULE.test(line));
    expect(lines.slice(0, top).join("\n")).toContain("/theme");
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
