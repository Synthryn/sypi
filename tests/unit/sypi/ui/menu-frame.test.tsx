import { useState, type ReactElement } from "react";
import { expect, it, vi } from "vitest";
import { ModalSheet } from "../../../../apps/sypi/src/features/modal-sheet.tsx";
import { CompletionList } from "../../../../apps/sypi/src/features/composer/completion-list.tsx";
import { ChoiceMenu } from "../../../../apps/sypi/src/ui/choice-menu.tsx";
import { SearchSheet } from "../../../../apps/sypi/src/ui/search-sheet.tsx";
import { mountKit } from "./testing.tsx";

const OPTIONS = [
  { id: "low", label: "Low effort" },
  { id: "high", label: "High effort" },
];

function Menu(): ReactElement {
  return (
    <ChoiceMenu label="Effort" value="low" options={OPTIONS} onChange={() => undefined}>
      <span>Effort box</span>
    </ChoiceMenu>
  );
}

it.each([
  { columns: 60, rows: 20 },
  { columns: 80, rows: 24 },
  { columns: 120, rows: 36 },
])("a menu is one intact frame around one row per entry at %o", async (size) => {
  const { view } = await mountKit(
    <div data-route="cell" className="flex flex-col">
      <Menu />
    </div>,
    { progress: { reduceMotion: true } },
    size,
  );
  try {
    await view.user.press(view.getByRole("button", { name: "Effort" }));
    const lines = view.frame().split("\n");
    const top = lines.findIndex((line) => line.includes("╭"));
    const first = lines.findIndex((line) => line.includes("Low effort"));
    expect(first).toBe(top + 1);
    expect(lines[first + 1]).toMatch(/│[^│]*High effort[^│]*│/u);
    expect(lines[first + 2]).toContain("╰");
  } finally {
    await view.unmount();
  }
});

it.each([
  { route: "cell", count: 1 },
  { route: "cell", count: 3 },
  { route: "pixel", count: 1 },
  { route: "pixel", count: 3 },
])(
  "the completion card has the same air above and below its entries: %o",
  async ({ route, count }) => {
    const matches = ["one", "two", "three"].slice(0, count).map((name) => ({
      key: name,
      label: `@${name}`,
      replacement: `@${name}`,
      detail: "",
      aliases: [],
      icon: "file",
      exact: false,
      folder: false,
    }));
    const { view } = await mountKit(
      <div data-route={route} className="flex flex-col">
        <span>before</span>
        <CompletionList
          matches={matches}
          first={0}
          selected={0}
          rows={6}
          onPick={() => undefined}
        />
        <span>after</span>
      </div>,
      // One row per entry, so its words stand for the whole entry on both routes.
      { layout: { density: "compact" } },
    );
    try {
      const lines = view.frame().split("\n");
      const at = (text: string): number => lines.findIndex((line) => line.includes(text));
      const above = at("@one") - at("before") - 1;
      const below = at("after") - at(matches.at(-1)?.label ?? "") - 1;
      expect(above).toBe(1);
      expect(below).toBe(above);
    } finally {
      await view.unmount();
    }
  },
);

function Sheeted({ onClose }: { readonly onClose: () => void }): ReactElement {
  const [query, setQuery] = useState("");
  return (
    <div data-route="cell" className="flex flex-col">
      <SearchSheet
        label="Models"
        title="Models"
        onClose={onClose}
        width={40}
        search={{ label: "Search models", value: query, onChange: setQuery }}
      >
        <span>first result</span>
        <Menu />
      </SearchSheet>
    </div>
  );
}

it("a full-screen sheet in a short window starts its results under a one-row search", async () => {
  const { view } = await mountKit(
    <Sheeted onClose={() => undefined} />,
    { progress: { reduceMotion: true } },
    { columns: 50, rows: 16 },
  );
  try {
    const lines = view.frame().split("\n");
    expect(lines.findIndex((line) => line.includes("first result"))).toBe(2);
  } finally {
    await view.unmount();
  }
});

it("Escape closes a menu over a sheet first, and focus goes back to the menu's box", async () => {
  const onClose = vi.fn<() => void>();
  const { view } = await mountKit(
    <div data-route="cell" className="flex flex-col">
      <ModalSheet label="Models" title="Models" onClose={onClose} width={40}>
        <Menu />
      </ModalSheet>
    </div>,
    { progress: { reduceMotion: true } },
  );
  try {
    // The sheet opens with the menu's box focused.
    await view.user.keyboard("{Enter}");
    expect(view.frame()).toContain("High effort");
    await view.user.keyboard("{Escape}");
    expect(view.frame()).not.toContain("High effort");
    expect(onClose).not.toHaveBeenCalled();
    // Enter reaches the box again: the focus is back on it.
    await view.user.keyboard("{Enter}");
    expect(view.frame()).toContain("High effort");
    // The next two Escapes close the menu, then the sheet.
    await view.user.keyboard("{Escape}{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    await view.unmount();
  }
});
