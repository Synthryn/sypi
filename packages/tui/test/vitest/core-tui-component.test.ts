import { describe, expect, it } from "vitest";
import type { Fg } from "../../../coding-agent/src/core/card.ts";
import {
  legacySpan as span,
  renderLegacyStyledText as renderSpans,
} from "../../../coding-agent/src/core/tui/span.ts";
import { box, hstack, vstack } from "../../../coding-agent/src/core/tui/layout.ts";
import { tuiComponent } from "../../../coding-agent/src/core/tui/component.ts";
import { visibleWidth } from "../../../coding-agent/src/core/tui/width.ts";

const RED = "\x1b[31m";
const RESET = "\x1b[39m";
const fg: Fg = (_color, text) => `${RED}${text}${RESET}`;

describe("core/tui tuiComponent width safety", () => {
  it("clamps plain, ANSI, and wide-glyph over-wide lines at the boundary", () => {
    const component = tuiComponent({
      render: () => ["x".repeat(50), `${RED}${"y".repeat(50)}${RESET}`, "漢".repeat(30)],
    });
    for (const line of component.render(10)) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(10);
    }
  });

  it("stays clamped at pathological widths, one column included", () => {
    const component = tuiComponent({ render: () => ["abcdef"] });
    for (const width of [1, 2, 20]) {
      component.invalidate();
      for (const line of component.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(Math.max(1, width));
      }
    }
  });
});

describe("core/tui tuiComponent render memo", () => {
  it("memoizes on (width, stateHash) and rebuilds when either changes", () => {
    let calls = 0;
    let state = "a";
    const component = tuiComponent({
      render: (width) => {
        calls += 1;
        return [`${state}@${width}`];
      },
      stateKey: () => state,
    });
    expect(component.render(20)).toEqual(["a@20"]);
    component.render(20);
    expect(calls).toBe(1);
    state = "b";
    expect(component.render(20)).toEqual(["b@20"]);
    expect(calls).toBe(2);
    expect(component.render(40)).toEqual(["b@40"]);
    expect(calls).toBe(3);
    component.render(40);
    expect(calls).toBe(3);
  });

  it("memoizes on width alone when no stateKey is given", () => {
    let calls = 0;
    const component = tuiComponent({
      render: () => {
        calls += 1;
        return ["x"];
      },
    });
    component.render(20);
    component.render(20);
    expect(calls).toBe(1);
    component.render(40);
    expect(calls).toBe(2);
  });

  it("invalidate() forces a rebuild on the next render", () => {
    let calls = 0;
    const component = tuiComponent({
      render: () => {
        calls += 1;
        return ["x"];
      },
    });
    component.render(20);
    component.invalidate();
    component.render(20);
    expect(calls).toBe(2);
  });
});

describe("core/tui tuiComponent forwarding", () => {
  it("forwards handleInput and dispose only when given", () => {
    const seen: string[] = [];
    let disposed = false;
    const wired = tuiComponent({
      render: () => [],
      handleInput: (data) => seen.push(data),
      dispose: () => {
        disposed = true;
      },
    });
    wired.handleInput?.("q");
    wired.dispose?.();
    expect(seen).toEqual(["q"]);
    expect(disposed).toBe(true);

    const bare = tuiComponent({ render: () => [] });
    // oxlint-disable-next-line typescript/unbound-method -- test spy/expect references must stay unbound: binding would break vitest spy identity
    expect(bare.handleInput).toBeUndefined();
    expect(bare.dispose).toBeUndefined();
  });
});

describe("core/tui end to end", () => {
  it("spans + layout mounted through the boundary never over-run 20/40/60 columns", () => {
    const body = vstack([
      box(() => [renderSpans(span("error", "bad ", span("syntaxKeyword", "token"), " here"), fg)], {
        padding: { left: 2 },
      }),
      hstack(
        [
          { child: () => ["漢漢 label that runs long"], size: 14 },
          { child: () => [renderSpans(span("dim", "grow content"), fg)], size: "grow" },
        ],
        { collapseBelow: 30 },
      ),
    ]);
    const component = tuiComponent({ render: body });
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
