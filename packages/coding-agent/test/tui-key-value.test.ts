import { visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import { tuiComponent } from "../src/core/tui/component.ts";
import { keyValue } from "../src/core/tui/key-value.ts";
import type { Foreground } from "../src/core/tui/span.ts";

const foreground: Foreground = (_color, text) => text;

describe("key-value pane", () => {
  it("aligns values after the widest label", () => {
    const lines = keyValue(
      [
        { label: "name", value: "jarod" },
        { label: "id", value: "7" },
      ],
      foreground,
    )(40);
    expect(lines).toEqual(["name  jarod", "id    7"]);
  });

  it("wraps long values with hanging continuation lines", () => {
    expect(keyValue([{ label: "k", value: "aaaa bbbb cccc" }], foreground)(12)).toEqual([
      "k  aaaa bbbb",
      "   cccc",
    ]);
  });

  it("stacks below the configured or intrinsic legibility floor", () => {
    expect(
      keyValue([{ label: "source", value: "built-in" }], foreground, {
        collapseBelow: 100,
      })(40),
    ).toEqual(["source", "  built-in"]);
    expect(keyValue([{ label: "a-long-label", value: "value" }], foreground)(16)).toEqual([
      "a-long-label",
      "  value",
    ]);
  });

  it("renders its named empty state", () => {
    expect(keyValue([], foreground, { empty: "doctor: no probes" })(30)).toEqual([
      "doctor: no probes",
    ]);
  });

  it("never exceeds the live viewport", () => {
    const component = tuiComponent({
      render: keyValue(
        [
          { label: "tools", value: "Read, Edit, Write, Grep, Glob, Bash and more" },
          { label: "model", value: "anthropic/claude ready" },
        ],
        foreground,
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
