import { describe, expect, it } from "vitest";
import type { Fg } from "../../../../core/card.ts";
import { tuiComponent } from "../../../../core/tui/index.ts";
import {
  progressList,
  progressRow,
  SPINNER_FRAMES,
  spinnerFrame,
} from "../../../../core/tui/progress.ts";
import { visibleWidth } from "../../../../core/width.ts";

const plain: Fg = (_color, text) => text;

describe("core/tui spinnerFrame", () => {
  it("cycles the frame ring and wraps negative ticks", () => {
    expect(spinnerFrame(0)).toBe(SPINNER_FRAMES[0]);
    expect(spinnerFrame(SPINNER_FRAMES.length)).toBe(SPINNER_FRAMES[0]);
    expect(spinnerFrame(-1)).toBe(SPINNER_FRAMES[SPINNER_FRAMES.length - 1]);
  });
});

describe("core/tui progressRow", () => {
  it("renders label, status, and elapsed on one line", () => {
    const out = progressRow({ label: "agent-a", status: "running", elapsed: "12s" }, plain)(40);
    expect(out).toEqual(["agent-a  running · 12s"]);
  });

  it("appends a trailing detail after two spaces", () => {
    const out = progressRow(
      { label: "a", status: "done", elapsed: "3s", detail: "wrote 2 files" },
      plain,
    )(60);
    expect(out).toEqual(["a  done · 3s  wrote 2 files"]);
  });

  it("stacks label over status below collapseBelow", () => {
    const out = progressRow({ label: "agent", status: "running", elapsed: "1s" }, plain, {
      collapseBelow: 40,
    })(20);
    expect(out).toEqual(["agent", "  running · 1s"]);
  });
});

describe("core/tui progressList", () => {
  it("aligns labels to a shared column", () => {
    const out = progressList(
      [
        { label: "a", status: "run" },
        { label: "long", status: "done" },
      ],
      plain,
    )(40);
    expect(out).toEqual(["a     run", "long  done"]);
  });

  it("renders the named empty state with no rows", () => {
    expect(progressList([], plain, { empty: "subagents: none this session" })(30)).toEqual([
      "subagents: none this session",
    ]);
  });

  it("never over-runs 20/40/60 columns through the boundary", () => {
    const component = tuiComponent({
      build: progressList(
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
