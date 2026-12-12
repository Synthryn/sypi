import { describe, expect, it } from "vitest";
import { EXAMPLES, helpText, modeHelp } from "../../../../apps/sypi/src/cli/help.ts";
import { parse } from "../../../../apps/sypi/src/cli/parse.ts";
import { FLAGS, SECTIONS } from "../../../../apps/sypi/src/cli/table.ts";
import { UsageError } from "../../../../apps/sypi/src/cli/usage.ts";

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu");
const plain = (text: string): string => text.replaceAll(ANSI, "");
const at = (width: number, color = false): string => helpText("1.2.3", { width, color });

describe("help text", () => {
  for (const width of [40, 80, 120]) {
    it(`fits ${width} columns and lists every visible flag in its section, in order`, () => {
      const text = at(width);
      const lines = text.split("\n");
      expect(lines.length).toBeGreaterThan(10);
      for (const line of lines) expect(line.length).toBeLessThanOrEqual(width);
      expect(SECTIONS.length).toBeGreaterThan(1);
      const starts = SECTIONS.map(({ title }) => text.indexOf(`\n${title}\n`));
      expect(starts).toEqual(starts.toSorted((x, y) => x - y));
      expect(starts.length).toBeGreaterThan(1);
      expect(starts.every((start) => start > 0)).toBe(true);
      const ends = [...starts.slice(1), text.indexOf("\nEXAMPLES")];
      SECTIONS.forEach(({ id }, index) => {
        const body = text.slice(starts[index], ends[index]);
        for (const spec of FLAGS.filter((entry) => entry.section === id)) {
          const name = spec.negatable === true ? `--[no-]${spec.flag.slice(2)}` : spec.flag;
          expect(body.includes(name)).toBe(spec.hidden !== true);
        }
      });
    });
  }

  it("uses ANSI only when colour is on", () => {
    expect(at(80)).not.toMatch(ANSI);
    expect(at(80, true)).toMatch(ANSI);
    expect(plain(at(80, true))).toBe(at(80));
  });

  it("explains a section, a flag and a mode", () => {
    const text = helpText("1", { width: 80, color: false }, "gc");
    expect(text).toContain("sypi --gc [--apply]");
    expect(helpText("1", { width: 80, color: false }, "--gc")).toBe(text);
    const model = helpText("1", { width: 80, color: false }, "model");
    expect(model).toContain("--effort <level>");
    expect(model).not.toContain("--gc");
    const gc = FLAGS.find((spec) => spec.flag === "--gc");
    if (gc === undefined) throw new Error("no --gc flag");
    expect(modeHelp(gc, { width: 80, color: false })).toContain("sypi --gc [--apply]");
  });

  it("refuses an unknown topic with a suggestion", () => {
    const look = { width: 80, color: false };
    expect(() => helpText("1", look, "modle")).toThrow(UsageError);
    expect(() => helpText("1", look, "modle")).toThrow(/did you mean "model"/u);
    expect(helpText("1", look, "model")).toContain("Model and effort");
  });

  it("shows examples that the real parser accepts", () => {
    expect(EXAMPLES.length).toBeGreaterThanOrEqual(6);
    expect(EXAMPLES.length).toBeLessThanOrEqual(10);
    for (const example of EXAMPLES) {
      expect(() => parse(example.argv), example.argv.join(" ")).not.toThrow();
      expect(at(120)).toContain(`sypi ${example.argv.join(" ")}`);
    }
  });

  it("describes each mode's own flags in the main help and the mode help, and no other mode's", () => {
    const wide = { width: 200, color: false };
    const main = helpText("1", wide);
    const modes = FLAGS.filter((spec) => spec.mode !== undefined && spec.hidden !== true);
    const own = modes.flatMap((spec) => spec.mode?.flags ?? []);
    expect(own.map((flag) => flag.flag)).toEqual(
      expect.arrayContaining([
        "--scope",
        "--changed",
        "--all",
        "--out",
        "--account",
        "--apply",
        "--install",
        "--yes",
      ]),
    );
    expect(own.length).toBeGreaterThanOrEqual(8);
    for (const flag of own) {
      expect(main, flag.flag).toContain(flag.flag);
      expect(main, flag.flag).toContain(flag.summary);
    }
    const config = modes.find((spec) => spec.flag === "--config");
    const gc = modes.find((spec) => spec.flag === "--gc");
    if (config === undefined || gc === undefined) throw new Error("missing mode");
    const text = modeHelp(config, wide);
    expect(text).toContain("--scope <scope>");
    expect(text).toContain("--workspace <dir>");
    expect(text).not.toContain("--apply");
    expect(modeHelp(gc, wide)).toContain("--apply");
    expect(modeHelp(gc, wide)).not.toContain("--scope");
    expect(modeHelp(gc, wide)).toContain("first word after the mode flag");
  });
});
