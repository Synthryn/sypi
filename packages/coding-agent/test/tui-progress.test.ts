import { visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import { tuiComponent } from "../src/core/tui/component.ts";
import {
  compactElapsed,
  progressList,
  progressRow,
  SPINNER_FRAMES,
  spinnerFrame,
} from "../src/core/tui/progress.ts";
import type { Foreground } from "../src/core/tui/span.ts";

const plain: Foreground = (_color, text) => text;

describe("package progress primitives", () => {
  it("cycles the spinner ring in both directions", () => {
    expect(spinnerFrame(0)).toBe(SPINNER_FRAMES[0]);
    expect(spinnerFrame(SPINNER_FRAMES.length)).toBe(SPINNER_FRAMES[0]);
    expect(spinnerFrame(-1)).toBe(SPINNER_FRAMES.at(-1));
  });

  it("formats elapsed values at status-cell precision", () => {
    expect(compactElapsed(Number.NaN)).toBe("0s");
    expect(compactElapsed(12_999)).toBe("12s");
    expect(compactElapsed(185_000)).toBe("3m 05s");
    expect(compactElapsed(3_660_000)).toBe("1h 01m");
  });

  it("renders and responsively collapses a single row", () => {
    const input = { label: "agent", status: "running", elapsed: "1s" } as const;
    expect(progressRow(input, plain)(40)).toEqual(["agent  running · 1s"]);
    expect(
      progressRow(
        { label: "a", status: "done", elapsed: "3s", detail: "wrote 2 files" },
        plain,
      )(60),
    ).toEqual(["a  done · 3s  wrote 2 files"]);
    expect(progressRow(input, plain, { collapseBelow: 40 })(20)).toEqual([
      "agent",
      "  running · 1s",
    ]);
  });

  it("aligns lists and preserves an actionable empty state", () => {
    expect(
      progressList(
        [
          { label: "a", status: "run" },
          { label: "long", status: "done" },
        ],
        plain,
      )(40),
    ).toEqual(["a     run", "long  done"]);
    expect(progressList([], plain, { empty: "subagents: none this session" })(30)).toEqual([
      "subagents: none this session",
    ]);
  });

  it("never overruns its width boundary", () => {
    const component = tuiComponent({
      render: progressList(
        [
          {
            label: "researcher-agent",
            status: "running",
            elapsed: "3m 05s",
            detail: "sweeping the codebase for call sites",
          },
          { label: "x", status: "done", elapsed: "1s" },
        ],
        plain,
        { collapseBelow: 30 },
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
