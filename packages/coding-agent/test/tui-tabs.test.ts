import { describe, expect, it } from "vitest";
import { reviewPane, type ReviewRow, type TabPane, Tabs } from "../src/core/tui/tabs.ts";
import type { Foreground } from "../src/core/tui/span.ts";
import { visibleWidth } from "../src/core/tui/width.ts";

const foreground: Foreground = (role, text) => `«${role}:${text}»`;
const plainForeground: Foreground = (_role, text) => text;
const theme = { fg: foreground, bold: (text: string): string => text };
const plainTheme = { fg: plainForeground, bold: (text: string): string => text };

function panes(): TabPane[] {
  return [
    { label: "auth", valid: false, body: () => ["body-auth"] },
    { label: "scope", valid: true, body: () => ["body-scope"] },
  ];
}

const ESCAPE = "\u001b";
const TAB = "\t";
const RIGHT = `${ESCAPE}[C`;
const LEFT = `${ESCAPE}[D`;
const BACKTAB = `${ESCAPE}[Z`;

describe("tabs chip strip", () => {
  it("paints the active chip accent and a valid inactive chip success", () => {
    const tabs = new Tabs(panes(), { theme });
    const [strip] = tabs.render(80);
    expect(strip).toContain("«accent:");
    expect(strip).toContain("auth");
    expect(strip).toContain("«success:");
    expect(strip).toContain("scope");
  });

  it("shows the active pane body and switches with the cursor", () => {
    const tabs = new Tabs(panes(), { theme });
    expect(tabs.render(80).join("\n")).toContain("body-auth");
    tabs.next();
    expect(tabs.render(80).join("\n")).toContain("body-scope");
  });

  it("renders a legend advertising its keys", () => {
    const tabs = new Tabs(panes(), { theme });
    const body = tabs.render(80).join("\n");
    expect(body).toContain("switch");
    expect(body).toContain("esc cancel");
  });

  it("advertises no key the handler does not bind (legend-vs-handler agreement)", () => {
    const tabs = new Tabs(panes(), { theme });
    const legend = tabs.render(80).at(-1) ?? "";
    // "q" used to sit beside esc in the default legend, but handleInput never
    // bound it: pressing it fell through to "ignored".
    expect(legend).not.toContain("q/esc");
    expect(tabs.handleInput("q")).toBe("ignored");
    // every other advertised key does move or cancel the strip.
    expect(tabs.handleInput(ESCAPE)).toBe("cancel");
    expect(new Tabs(panes(), { theme }).handleInput(TAB)).toBe("moved");
    expect(new Tabs(panes(), { theme }).handleInput(RIGHT)).toBe("moved");
    expect(new Tabs(panes(), { theme }).handleInput(LEFT)).toBe("moved");
    expect(new Tabs(panes(), { theme }).handleInput(BACKTAB)).toBe("moved");
  });
});

describe("tabs navigation", () => {
  it("switches on tab and arrows with wrapping", () => {
    const tabs = new Tabs(panes(), { theme });
    expect(tabs.handleInput(TAB)).toBe("moved");
    expect(tabs.activeIndex).toBe(1);
    expect(tabs.handleInput(RIGHT)).toBe("moved");
    expect(tabs.activeIndex).toBe(0);
    expect(tabs.handleInput(LEFT)).toBe("moved");
    expect(tabs.activeIndex).toBe(1);
    expect(tabs.handleInput(BACKTAB)).toBe("moved");
    expect(tabs.activeIndex).toBe(0);
  });

  it("reports escape as cancel and other input as ignored", () => {
    const tabs = new Tabs(panes(), { theme });
    expect(tabs.handleInput(ESCAPE)).toBe("cancel");
    expect(tabs.handleInput(" ")).toBe("ignored");
    expect(tabs.handleInput("x")).toBe("ignored");
  });

  it("adds a trailing review tab and wraps past it", () => {
    const tabs = new Tabs(panes(), { theme, review: () => ["REVIEW-PANE"] });
    expect(tabs.reviewIndex).toBe(2);
    tabs.setActive(2);
    expect(tabs.onReview).toBe(true);
    expect(tabs.render(80).join("\n")).toContain("REVIEW-PANE");
    tabs.next();
    expect(tabs.activeIndex).toBe(0);
  });

  it("fingerprints the active tab and pane validity", () => {
    const tabs = new Tabs(panes(), { theme });
    const first = tabs.stateHash();
    tabs.next();
    expect(tabs.stateHash()).not.toBe(first);
  });
});

describe("tabs review pane", () => {
  it("marks rows and supplies the empty value label", () => {
    const rows: ReviewRow[] = [
      { label: "auth", value: "oauth", valid: true },
      { label: "scope", value: "", valid: false },
    ];
    const lines = reviewPane(rows, theme)(80);
    expect(lines[0]).toContain("«success:");
    expect(lines[0]).toContain("auth: oauth");
    expect(lines[1]).toContain("«dim:");
    expect(lines[1]).toContain("scope: not set");
  });

  it("explains an empty review state", () => {
    expect(reviewPane([], theme)(80).join("\n")).toContain("no review rows");
  });
});

describe("tabs narrow width", () => {
  it("fits every line down to one column", () => {
    const wide = [
      { label: "authentication", valid: false, body: () => ["a long body line here"] },
      { label: "permission-scope", valid: true, body: () => ["another long body line"] },
    ];
    const tabs = new Tabs(wide, {
      theme: plainTheme,
      review: () => ["a review summary line"],
    });
    for (const width of [20, 12, 1]) {
      for (const line of tabs.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });
});
