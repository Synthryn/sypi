import { expect, it } from "vitest";
import { ModalSheet } from "../../../../apps/sypi/src/features/modal-sheet.tsx";
import { Button } from "../../../../apps/sypi/src/ui/button.tsx";
import { DockActions, DockCard } from "../../../../apps/sypi/src/ui/dock-card.tsx";
import { ListHeading } from "../../../../apps/sypi/src/ui/list-item.tsx";
import { ListRow } from "../../../../apps/sypi/src/ui/list.tsx";
import { SearchSheet } from "../../../../apps/sypi/src/ui/search-sheet.tsx";
import { mountKit } from "./testing.tsx";

const settings = { progress: { reduceMotion: true } };

/** The row and column where `text` starts in `frame`. */
function at(frame: string, text: string): { row: number; column: number } {
  const lines = frame.split("\n");
  const row = lines.findIndex((line) => line.includes(text));
  return { row, column: lines[row]?.indexOf(text) ?? -1 };
}

it.each([
  { columns: 80, rows: 24 },
  { columns: 120, rows: 36 },
])("a dialog card keeps the same inner room on pixels as on cells at %o", async (size) => {
  const places = [];
  for (const renderer of ["cell", "kitty"] as const) {
    const { view } = await mountKit(
      <div className="flex flex-col w-full h-full">
        <ModalSheet
          label="Pick"
          title="Pick one"
          width={50}
          onClose={() => undefined}
          footer={<span>footer words</span>}
        >
          <span>Body</span>
        </ModalSheet>
      </div>,
      settings,
      { ...size, renderer },
    );
    try {
      places.push([at(view.frame(), "Pick one"), at(view.frame(), "footer words")]);
    } finally {
      await view.unmount();
    }
  }
  expect(places[1]).toEqual(places[0]);
});

it.each([
  { columns: 60, rows: 20 },
  { columns: 80, rows: 24 },
  { columns: 120, rows: 36 },
])("a dialog's title, field, heading and rows share one column at %o", async (size) => {
  const { view } = await mountKit(
    <SearchSheet
      label="Help"
      title="Help title"
      onClose={() => undefined}
      width={56}
      search={{ label: "Search", placeholder: "Search here", value: "", onChange: () => undefined }}
    >
      <ListHeading flush>Heading</ListHeading>
      <ListRow title="Read only row" />
      <ListRow title="Pressable row" leading={<span>++</span>} onPress={() => undefined} />
    </SearchSheet>,
    settings,
    size,
  );
  try {
    const frame = view.frame();
    const { column } = at(frame, "Help title");
    // A pressable row starts with its icon column.
    for (const text of ["Heading", "Read only row", "++"])
      expect(at(frame, text).column, text).toBe(column);
    // The field's ring starts on the column; a short window drops the ring.
    const above = frame.split("\n")[at(frame, "Search here").row - 1] ?? "";
    expect(above.indexOf("╭")).toBe(size.rows >= 24 ? column : -1);
  } finally {
    await view.unmount();
  }
});

it("a docked card keeps a row above its answers and under itself in a short window", async () => {
  const { view } = await mountKit(
    <div className="flex flex-col">
      <DockCard maxRows={12}>
        <span>last diff line</span>
        <DockActions>
          <Button label="Allow once" onPress={() => undefined} />
        </DockActions>
      </DockCard>
      <span>message box</span>
    </div>,
    settings,
    { columns: 60, rows: 20 },
  );
  try {
    const frame = view.frame();
    expect(at(frame, "Allow once").row - at(frame, "last diff line").row).toBe(2);
    expect(at(frame, "message box").row - at(frame, "└").row).toBe(2);
  } finally {
    await view.unmount();
  }
});

it.each([
  { columns: 80, rows: 24 },
  { columns: 60, rows: 20 },
])("a long dialog stays inside its card on pixels at %o", async (size) => {
  const { view } = await mountKit(
    <div className="flex flex-col w-full h-full">
      <SearchSheet
        label="Help"
        title="Help title"
        onClose={() => undefined}
        width={56}
        search={{ label: "Search", value: "", onChange: () => undefined }}
      >
        {Array.from({ length: 60 }, (_, index) => (
          <span key={index} className="shrink-0">{`Entry ${index}`}</span>
        ))}
      </SearchSheet>
    </div>,
    settings,
    { ...size, renderer: "kitty" },
  );
  try {
    const lines = view.frame().split("\n");
    const title = lines.findIndex((line) => line.includes("Help title"));
    const last = lines.findLastIndex((line) => line.includes("Entry "));
    // The card is centred: it keeps under its content the rows it keeps above its title.
    expect(size.rows - 1 - last).toBeGreaterThanOrEqual(title);
  } finally {
    await view.unmount();
  }
});
