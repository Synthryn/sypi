import { describe, expect, it, vi } from "vitest";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { barPadding } from "../../../../apps/sypi/src/features/statusline/view-parts.tsx";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { ChromeButton } from "../../../../apps/sypi/src/ui/chrome-button.tsx";
import { GroupHeader } from "../../../../apps/sypi/src/features/library/row-view.tsx";
import type * as Surfaces from "../../../../apps/sypi/src/ui/surfaces.tsx";
import { mountKit } from "./testing.tsx";

// The frame shows text, not colour: the focus fill is swapped for an indent the test can see.
vi.mock("../../../../apps/sypi/src/ui/surfaces.tsx", async (original) => ({
  ...(await original<typeof Surfaces>()),
  ROW_FOCUS: "data-[focus-visible]:pl-8",
}));

/** Rows a block chrome button takes: the line a marker under it lands on. */
async function blockRows(density: string, columns = 120): Promise<number> {
  const t = await mountKit(
    <div className="flex flex-col" data-route="cell">
      <ChromeButton block icon="plus" testId="new" label="New session" onPress={() => undefined} />
      <span>MARK</span>
    </div>,
    { layout: { density } },
    { columns, rows: 40 },
  );
  try {
    return t.view
      .frame()
      .split("\n")
      .findIndex((line) => line.includes("MARK"));
  } finally {
    await t.view.unmount();
  }
}

describe("layout.density", () => {
  it("moves rows of controls on a character grid", async () => {
    expect(await blockRows("comfortable")).toBe(3);
    expect(await blockRows("default")).toBe(1);
    expect(await blockRows("compact")).toBe(1);
  });

  it("fills a one-row block button that has the keyboard, since its ring cannot draw", async () => {
    const t = await mountKit(
      <div className="flex flex-col">
        <ChromeButton
          block
          icon="plus"
          testId="new"
          label="New session"
          onPress={() => undefined}
        />
        <ChromeButton icon="menu" testId="other" label="Other" onPress={() => undefined} />
      </div>,
      { layout: { density: "compact" } },
    );
    try {
      const column = (): number => (t.view.frame().split("\n")[0] ?? "").indexOf("New session");
      const rest = column();
      // The first Tab enters the window; the button takes the focus within a few presses.
      for (let tab = 0; tab < 4 && column() <= rest; tab += 1) {
        await t.view.user.keyboard("{Tab}");
      }
      expect(column()).toBeGreaterThan(rest);
    } finally {
      await t.view.unmount();
    }
  });

  it("keeps tall targets on a touch window whatever the density", async () => {
    expect(await blockRows("compact", 45)).toBe(3);
    // Those rows hold the focus ring, so the one-row fill stays off.
    const t = await mountKit(
      <div className="flex flex-col">
        <ChromeButton
          block
          icon="plus"
          testId="new"
          label="New session"
          onPress={() => undefined}
        />
        <ChromeButton icon="menu" testId="other" label="Other" onPress={() => undefined} />
      </div>,
      { layout: { density: "compact" } },
      { columns: 45, rows: 40 },
    );
    try {
      const columns = new Set<number>();
      for (let tab = 0; tab < 3; tab += 1) {
        await t.view.user.keyboard("{Tab}");
        columns.add(/(?:^|\n)(.*)New session/u.exec(t.view.frame())?.[1]?.length ?? -1);
      }
      expect(columns.size).toBe(1);
    } finally {
      await t.view.unmount();
    }
  });

  it("offers three densities, and compact drops the vertical gap", () => {
    expect(testConfig({ layout: { density: "default" } }).density).toBe("default");
    const theme = buildCatalog(builtinThemes()).get(testConfig().theme.id);
    expect(theme?.spacing.compact.gap).toBe("gap-x-1 gap-y-0");
    expect(theme?.spacing.default.gap).toBe(theme?.spacing.comfortable.gap);
  });

  it("is what the status bar's auto density follows, while a stated one wins", () => {
    expect(testConfig().statusline.density).toBe("auto");
    expect(testConfig().todoBoard.density).toBe("auto");
    expect(barPadding("auto", "compact")[0]).toBe(1);
    expect(barPadding("auto", "default")[0]).toBe(2);
    expect(barPadding("spacious", "compact")[0]).toBe(3);
  });
});

describe("type tokens", () => {
  it("offers footnote and caption without their colour, keeping a user theme's size", () => {
    const theme = buildCatalog(builtinThemes()).get(testConfig().theme.id);
    expect(theme?.typography.footnoteSize).toBe("text-sm");
    expect(theme?.typography.captionSize).toBe("text-xs");
  });
});

describe("type classes", () => {
  // A box hands colour down but not every class: a type token has to sit on the span it styles.
  // Alignment is one a character grid can show, so the token carries it here.
  it("sit on the words of a heading, not the box around them", async () => {
    const t = await mountKit(<GroupHeader text="skills" />, {}, undefined, {
      typography: { strong: "text-center" },
    });
    try {
      expect(t.view.frame()).toMatch(/^ {20,}skills/mu);
    } finally {
      await t.view.unmount();
    }
  });
});
