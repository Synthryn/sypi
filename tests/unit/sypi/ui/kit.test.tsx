import { describe, expect, it } from "vitest";
import { Button, IconButton } from "../../../../apps/sypi/src/ui/button.tsx";
import { SearchField, ListRow, Segmented } from "../../../../apps/sypi/src/ui/list.tsx";
import { SheetFrame } from "../../../../apps/sypi/src/ui/sheet.tsx";
import { Card, Chip, SectionHeader } from "../../../../apps/sypi/src/ui/surfaces.tsx";
import { mountKit } from "./testing.tsx";

/** Rows from the label Save down to the END marker under the button. */
const gap = (frame: string): number => {
  const lines = frame.split("\n");
  return lines.findIndex((l) => l.includes("END")) - lines.findIndex((l) => l.includes("Save"));
};

const below = (size?: "compact") => (
  <div className="flex flex-col">
    <Button
      label="Save"
      variant="primary"
      {...(size === undefined ? {} : { size })}
      onPress={() => undefined}
    />
    <span>END</span>
  </div>
);

describe("ui.iconSize", () => {
  const icon = (
    <div className="flex flex-col">
      <div className="flex flex-row">
        <IconButton
          icon="close"
          label="Close"
          variant="primary"
          size="compact"
          onPress={() => undefined}
        />
        <span>|</span>
      </div>
      <span>END</span>
    </div>
  );
  // Columns from the left edge to the marker bar, and rows from the top to END.
  const measure = async (iconSize: string) => {
    const t = await mountKit(icon, { ui: { iconSize }, progress: { reduceMotion: true } });
    try {
      const lines = t.view.frame().split("\n");
      const bar = lines.findIndex((l) => l.includes("|"));
      return {
        width: lines[bar]?.indexOf("|") ?? 0,
        rows: lines.findIndex((l) => l.includes("END")),
      };
    } finally {
      await t.view.unmount();
    }
  };

  it("widens icon buttons from compact to regular to large, and tall at large", async () => {
    const [compact, regular, large] = [
      await measure("compact"),
      await measure("regular"),
      await measure("large"),
    ];
    expect(regular.width).toBeGreaterThan(compact.width);
    expect(large.width).toBeGreaterThan(regular.width);
    expect(compact.rows).toBe(1);
    expect(large.rows).toBe(3);
  });
});

describe("Button", () => {
  it("is three rows tall by default and one when compact", async () => {
    const regular = await mountKit(below());
    const compact = await mountKit(below("compact"));
    try {
      expect(gap(regular.view.frame())).toBe(2);
      expect(gap(compact.view.frame())).toBe(1);
    } finally {
      await regular.view.unmount();
      await compact.view.unmount();
    }
  });

  it("draws only its icon unless ui.labels asks for words, and keeps the label as its name", async () => {
    const node = <Button label="Attach" icon="attach" onPress={() => undefined} />;
    const quiet = await mountKit(node);
    const words = await mountKit(node, { ui: { labels: "all" } });
    try {
      expect(quiet.view.frame()).not.toContain("Attach");
      expect(quiet.view.frame()).toContain("\u{1F4CE}");
      expect(quiet.view.getByRole("button", { name: "Attach" })).toBeDefined();
      expect(words.view.frame()).toContain("Attach");
    } finally {
      await quiet.view.unmount();
      await words.view.unmount();
    }
  });

  it("shows the primary action's words next to its icon", async () => {
    const t = await mountKit(
      <Button label="Send" icon="send" variant="primary" onPress={() => undefined} />,
    );
    try {
      expect(t.view.frame()).toMatch(/\u2191\s+Send/u);
    } finally {
      await t.view.unmount();
    }
  });

  it("runs its action when pressed", async () => {
    let pressed = 0;
    const t = await mountKit(
      <IconButton icon="close" label="Close" onPress={() => (pressed += 1)} />,
    );
    try {
      await t.view.user.press(t.view.getByRole("button", { name: "Close" }));
      expect(pressed).toBe(1);
    } finally {
      await t.view.unmount();
    }
  });

  it("shows the keyboard focus as a fill on a quiet button, on cells too", async () => {
    // A quiet button has no fill at rest, so its round ends appear only when the focus tints it.
    const caps = /[\u2590\u258c\ue0b6\ue0b4]/u;
    const t = await mountKit(
      <div className="flex flex-col">
        <Button label="Later" variant="quiet" size="compact" onPress={() => undefined} />
        <Button label="Go" variant="primary" size="compact" onPress={() => undefined} />
      </div>,
      { ui: { labels: "all" } },
    );
    try {
      const later = (): string =>
        t.view
          .frame()
          .split("\n")
          .find((line) => line.includes("Later")) ?? "";
      expect(later()).not.toMatch(caps);
      // The first Tab enters the window; the button takes the focus within a few presses.
      for (let tab = 0; tab < 3 && !caps.test(later()); tab += 1) {
        await t.view.user.keyboard("{Tab}");
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(later()).toMatch(caps);
    } finally {
      await t.view.unmount();
    }
  });

  it("draws the glyph of the chosen icon pack", async () => {
    const t = await mountKit(<IconButton icon="send" label="Send" onPress={() => undefined} />, {
      appearance: { icons: "ascii" },
    });
    try {
      expect(t.view.frame()).toContain("^");
      expect(t.view.frame()).not.toContain("\u2191");
    } finally {
      await t.view.unmount();
    }
  });
});

describe("surfaces", () => {
  it("lay a section header, chips and a card out", async () => {
    const t = await mountKit(
      <Card>
        <SectionHeader title="Models" note="3 available" />
        <Chip text="gpt-6.1-sol" icon="success" tone="success" />
      </Card>,
    );
    try {
      const frame = t.view.frame();
      expect(frame).toContain("Models");
      expect(frame).toContain("3 available");
      expect(frame).toContain("\u2713 gpt-6.1-sol");
    } finally {
      await t.view.unmount();
    }
  });

  it("keep a blank column inside a compact card's side edges on cells", async () => {
    const t = await mountKit(
      <Card compact>
        <span>goal v0.1.0</span>
      </Card>,
    );
    try {
      const line =
        t.view
          .frame()
          .split("\n")
          .find((row) => row.includes("goal")) ?? "";
      expect(line).toMatch(/\u2590 goal v0\.1\.0 *\u258c/u);
    } finally {
      await t.view.unmount();
    }
  });

  it("align a list row's icon, title, subtitle, accessory and shortcut", async () => {
    const t = await mountKit(
      <ListRow
        title="Settings"
        subtitle="Change how SyPi looks"
        icon="settings"
        shortcut="Ctrl+,"
        accessory={<Chip text="new" />}
        onPress={() => undefined}
      />,
    );
    try {
      const frame = t.view.frame();
      expect(frame).toContain("Settings");
      expect(frame).toContain("Change how SyPi looks");
      expect(frame).toContain("Ctrl+,");
      expect(frame).toContain("new");
    } finally {
      await t.view.unmount();
    }
  });

  it("bracket a card row's title line under NO_COLOR, never an empty padding row", async () => {
    const t = await mountKit(
      <Card compact>
        <ListRow title="Status line" icon="panels" shortcut="alt+s" onPress={() => undefined} />
      </Card>,
      {},
      { columns: 60, rows: 10 },
      {},
      { noColor: true },
    );
    try {
      const rows = t.view.frame().split("\n");
      // The marks stand in for the fill NO_COLOR drops: they enclose the words, on the row with the words.
      expect(rows.find((row) => row.includes("Status line"))).toMatch(
        /\[ .*Status line.*alt\+s.* \]/u,
      );
      expect(
        rows.filter((row) => /^[\s\u2590\u258c]*\[\s*\][\s\u2590\u258c]*$/u.test(row)),
      ).toEqual([]);
    } finally {
      await t.view.unmount();
    }
  });

  it("tell a list when the pointer starts hovering one of its rows", async () => {
    const hovered: string[] = [];
    const t = await mountKit(
      <div className="flex flex-col">
        <ListRow title="Alpha" onPress={() => undefined} onHover={() => hovered.push("Alpha")} />
        <ListRow title="Beta" onPress={() => undefined} onHover={() => hovered.push("Beta")} />
      </div>,
    );
    try {
      await t.view.user.hover(t.view.getByText("Beta"));
      expect(hovered).toEqual(["Beta"]);
    } finally {
      await t.view.unmount();
    }
  });

  it("frame a sheet with its title and a close icon that closes it", async () => {
    let closed = 0;
    const t = await mountKit(
      <SheetFrame title="Choose a model" onClose={() => (closed += 1)}>
        <span>Body</span>
      </SheetFrame>,
    );
    try {
      expect(t.view.frame()).toContain("Choose a model");
      expect(t.view.frame()).toContain("\u2715");
      await t.view.user.press(t.view.getByRole("button", { name: "Close" }));
      expect(closed).toBe(1);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("fields", () => {
  it("draws a search icon before the field", async () => {
    const t = await mountKit(
      <SearchField value="" onChange={() => undefined} label="Search" placeholder="Find a model" />,
    );
    try {
      expect(t.view.frame()).toContain("\u2315");
      expect(t.view.frame()).toContain("Find a model");
    } finally {
      await t.view.unmount();
    }
  });

  it("hands Esc to onEscape even with text in the field", async () => {
    let escaped = 0;
    const t = await mountKit(
      <SearchField
        value="abc"
        onChange={() => undefined}
        label="Search"
        autoFocus
        onEscape={() => void (escaped += 1)}
      />,
    );
    try {
      await t.view.user.keyboard("{Escape}");
      expect(escaped).toBe(1);
    } finally {
      await t.view.unmount();
    }
  });

  it("chooses one segment", async () => {
    const chosen: string[] = [];
    const t = await mountKit(
      <Segmented
        label="Layout"
        value="a"
        onChange={(id) => chosen.push(id)}
        segments={[
          { id: "a", label: "Full" },
          { id: "b", label: "Minimal" },
        ]}
      />,
    );
    try {
      await t.view.user.press(t.view.getByText("Minimal"));
      expect(chosen).toEqual(["b"]);
    } finally {
      await t.view.unmount();
    }
  });

  it("puts the segments that do not fit the window on another line, never past its edge", async () => {
    const names = ["Surface", "Text", "Accent", "Status", "Syntax", "Diff"];
    const t = await mountKit(
      <Segmented
        label="Group"
        value="Diff"
        onChange={() => undefined}
        segments={names.map((id) => ({ id, label: id }))}
      />,
      {},
      { columns: 40, rows: 24 },
    );
    try {
      const frame = t.view.frame();
      for (const name of names) expect(frame).toContain(name);
      expect(
        Math.max(...frame.split("\n").map((line) => Array.from(line).length)),
      ).toBeLessThanOrEqual(40);
    } finally {
      await t.view.unmount();
    }
  });
});
