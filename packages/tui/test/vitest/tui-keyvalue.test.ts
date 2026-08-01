import { describe, expect, it } from "vitest";
import type { Fg } from "../../../../core/card.ts";
import { keyValue, span, tuiComponent, wrapStyled } from "../../../../core/tui/index.ts";
import { visibleWidth } from "../../../../core/width.ts";

const RED = "\x1b[31m";
const RESET = "\x1b[39m";
const plain: Fg = (_color, text) => text;
const color: Fg = (c, text) => (c === "error" ? `${RED}${text}${RESET}` : text);

describe("core/tui keyValue", () => {
  it("aligns values to a shared column after the widest label", () => {
    const out = keyValue(
      [
        { label: "name", value: "jarod" },
        { label: "id", value: "7" },
      ],
      plain,
    )(40);
    expect(out).toEqual(["name  jarod", "id    7"]);
  });

  it("wraps a long value within the value column, hanging continuations", () => {
    const out = keyValue([{ label: "k", value: "aaaa bbbb cccc" }], plain)(12);
    // labelCol 1 + gap 2 -> value column 9; "aaaa bbbb" fills it, "cccc" hangs.
    expect(out).toEqual(["k  aaaa bbbb", "   cccc"]);
  });

  it("stacks label over value below collapseBelow", () => {
    const out = keyValue([{ label: "source", value: "built-in" }], plain, { collapseBelow: 100 })(
      40,
    );
    expect(out).toEqual(["source", "  built-in"]);
  });

  it("stacks when the value column would fall below the legible floor", () => {
    const out = keyValue([{ label: "a-long-label", value: "value" }], plain)(16);
    expect(out).toEqual(["a-long-label", "  value"]);
  });

  it("renders the named empty state with no rows", () => {
    expect(keyValue([], plain, { empty: "doctor: no probes" })(30)).toEqual(["doctor: no probes"]);
  });

  it("never over-runs 20/40/60 columns through the boundary", () => {
    const component = tuiComponent({
      build: keyValue(
        [
          { label: "tools", value: "Read, Edit, Write, Grep, Glob, Bash and a good many more" },
          { label: "model", value: "anthropic/claude — ready" },
        ],
        plain,
      ),
    });
    for (const width of [20, 40, 60]) {
      component.invalidate();
      for (const line of component.render(width)) {
        expect(visibleWidth(line), `width ${width}: ${JSON.stringify(line)}`).toBeLessThanOrEqual(
          width,
        );
      }
    }
  });
});

describe("core/tui wrapStyled", () => {
  it("wraps at word boundaries, each line within the width", () => {
    const out = wrapStyled("alpha beta gamma", 11, plain);
    expect(out).toEqual(["alpha beta", "gamma"]);
  });

  it("hard-splits a word longer than the width", () => {
    expect(wrapStyled("abcdefgh", 3, plain)).toEqual(["abc", "def", "gh"]);
  });

  it("repaints each fragment so colour survives a wrap", () => {
    const out = wrapStyled(span("error", "aa bb"), 3, color);
    expect(out).toEqual([`${RED}aa${RESET}`, `${RED}bb${RESET}`]);
  });

  it("returns one empty line for empty input", () => {
    expect(wrapStyled("", 10, plain)).toEqual([""]);
  });
});
