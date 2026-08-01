import { describe, expect, it } from "vitest";
import type { Fg } from "../../../../core/card.ts";
import { reviewPane, type ReviewRow, type TabPane, Tabs } from "../../../../core/tui/tabs.ts";
import { visibleWidth } from "../../../../core/width.ts";

/** Marker style: «role:text» so assertions see how each chip was painted. */
const fg: Fg = (role, text) => `«${role}:${text}»`;
/** Identity colouring — for the width-floor assertions. */
const plain: Fg = (_role, text) => text;

const panes = (): TabPane[] => [
  { label: "auth", valid: false, body: () => ["body-auth"] },
  { label: "scope", valid: true, body: () => ["body-scope"] },
];

const ESC = "\x1b";
const TAB = "\t";
const RIGHT = `${ESC}[C`;
const LEFT = `${ESC}[D`;
const BACKTAB = `${ESC}[Z`;

describe("core/tui/tabs Tabs — chip strip", () => {
  it("paints the active chip accent and a valid inactive chip success", () => {
    const tabs = new Tabs(panes(), { fg });
    const [strip] = tabs.render(80);
    const line = strip ?? "";
    expect(line).toContain("«accent:"); // active (first) chip
    expect(line).toContain("auth");
    expect(line).toContain("«success:"); // valid second chip
    expect(line).toContain("scope");
  });

  it("shows the active pane's body, switching with the cursor", () => {
    const tabs = new Tabs(panes(), { fg });
    expect(tabs.render(80).join("\n")).toContain("body-auth");
    tabs.next();
    expect(tabs.render(80).join("\n")).toContain("body-scope");
  });

  it("renders a key legend advertising the keys it honours", () => {
    const tabs = new Tabs(panes(), { fg });
    const body = tabs.render(80).join("\n");
    expect(body).toContain("switch");
    expect(body).toContain("esc cancel");
  });
});

describe("core/tui/tabs Tabs — navigation", () => {
  it("switches on tab/→ and shift-tab/←, wrapping", () => {
    const tabs = new Tabs(panes(), { fg });
    expect(tabs.handleInput(TAB)).toBe("moved");
    expect(tabs.activeIndex).toBe(1);
    expect(tabs.handleInput(RIGHT)).toBe("moved");
    expect(tabs.activeIndex).toBe(0); // wrapped
    expect(tabs.handleInput(LEFT)).toBe("moved");
    expect(tabs.activeIndex).toBe(1); // wrapped back
    expect(tabs.handleInput(BACKTAB)).toBe("moved");
    expect(tabs.activeIndex).toBe(0);
  });

  it("reports escape as cancel and anything else as ignored", () => {
    const tabs = new Tabs(panes(), { fg });
    expect(tabs.handleInput(ESC)).toBe("cancel");
    expect(tabs.handleInput(" ")).toBe("ignored");
    expect(tabs.handleInput("x")).toBe("ignored");
  });

  it("adds a trailing review tab and lands on it after the panes", () => {
    const tabs = new Tabs(panes(), { fg, review: () => ["REVIEW-PANE"] });
    expect(tabs.reviewIndex).toBe(2);
    tabs.setActive(2);
    expect(tabs.onReview).toBe(true);
    expect(tabs.render(80).join("\n")).toContain("REVIEW-PANE");
    tabs.next();
    expect(tabs.activeIndex).toBe(0); // wraps past the review tab
  });

  it("fingerprints active tab and per-tab validity for the memo", () => {
    const tabs = new Tabs(panes(), { fg });
    const first = tabs.stateHash();
    tabs.next();
    expect(tabs.stateHash()).not.toBe(first);
  });
});

describe("core/tui/tabs reviewPane", () => {
  it("marks each row valid/pending and renders 'not set' for empty values", () => {
    const rows: ReviewRow[] = [
      { label: "auth", value: "oauth", valid: true },
      { label: "scope", value: "", valid: false },
    ];
    const lines = reviewPane(rows, fg)(80);
    expect(lines[0]).toContain("«success:");
    expect(lines[0]).toContain("auth: oauth");
    expect(lines[1]).toContain("«dim:");
    expect(lines[1]).toContain("scope: not set");
  });

  it("explains the empty state instead of rendering blank", () => {
    const lines = reviewPane([], fg)(80);
    expect(lines.join("\n")).toContain("nothing to review yet");
  });
});

describe("core/tui/tabs Tabs — narrow width", () => {
  it("fits every rendered line to the width down to 20 columns", () => {
    const wide = [
      { label: "authentication", valid: false, body: () => ["a long body line here"] },
      { label: "permission-scope", valid: true, body: () => ["another long body line"] },
    ];
    const tabs = new Tabs(wide, { fg: plain, review: () => ["a review summary line"] });
    for (const width of [20, 12, 1]) {
      for (const line of tabs.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });
});
