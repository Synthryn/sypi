import { describe, expect, it } from "vitest";
import { ModalSheet } from "../../../../apps/sypi/src/features/modal-sheet.tsx";
import { Button } from "../../../../apps/sypi/src/ui/button.tsx";
import { Chip } from "../../../../apps/sypi/src/ui/surfaces.tsx";
import { TextBox } from "../../../../apps/sypi/src/ui/text-box.tsx";
import { mountKit } from "./testing.tsx";

type Overrides = Parameters<typeof mountKit>[3];
const settings = { progress: { reduceMotion: true } };

/** The column a marker bar drawn after `node` lands on: the width of everything before it. */
async function widthOf(node: React.ReactElement, overrides?: Overrides): Promise<number> {
  const t = await mountKit(
    <div className="flex flex-row">
      {node}
      <span>|</span>
    </div>,
    settings,
    { columns: 80, rows: 12 },
    overrides,
  );
  try {
    const row =
      t.view
        .frame()
        .split("\n")
        .find((line) => line.includes("|")) ?? "";
    return row.indexOf("|");
  } finally {
    await t.view.unmount();
  }
}

const button = <Button label="Save" variant="primary" onPress={() => undefined} />;
const chip = <Chip text="beta" />;

describe("theme tokens reach the rendered controls", () => {
  it("a button follows space.col2 through buttonX, and a stated buttonX splits off", async () => {
    const base = await widthOf(button);
    expect(await widthOf(button, { space: { col2: "2rem" } })).toBe(base + 4);
    expect(await widthOf(button, { componentSpace: { buttonX: "1.5rem" } })).toBe(base + 2);
    // Pinned apart from the scale, the button no longer follows it.
    expect(
      await widthOf(button, { componentSpace: { buttonX: "1rem" }, space: { col2: "2rem" } }),
    ).toBe(base);
  });

  it("a chip follows space.col1 through chipX", async () => {
    const base = await widthOf(chip);
    expect(await widthOf(chip, { space: { col1: "1rem" } })).toBe(base + 2);
  });

  it("a text field's padding follows componentSpace.fieldX", async () => {
    const field = <TextBox label="Name" value="typed" onChange={() => undefined} />;
    const column = async (overrides?: Overrides) => {
      const t = await mountKit(field, settings, { columns: 40, rows: 8 }, overrides);
      try {
        const row =
          t.view
            .frame()
            .split("\n")
            .find((line) => line.includes("typed")) ?? "";
        return row.indexOf("typed");
      } finally {
        await t.view.unmount();
      }
    };
    expect(await column({ componentSpace: { fieldX: "2rem" } })).toBe((await column()) + 3);
  });

  it("a compact button (a pane tab) follows componentSpace.buttonCompactX", async () => {
    const tab = <Button label="Tab" size="compact" iconOnly={false} onPress={() => undefined} />;
    const base = await widthOf(tab);
    expect(await widthOf(tab, { componentSpace: { buttonCompactX: "1.5rem" } })).toBe(base + 2);
  });

  it("a text box's height follows componentSpace.fieldHeight", async () => {
    const field = (
      <div className="flex flex-col">
        <TextBox label="Name" value="typed" onChange={() => undefined} />
        <span>END</span>
      </div>
    );
    const rows = async (overrides?: Overrides) => {
      const t = await mountKit(field, settings, { columns: 40, rows: 12 }, overrides);
      try {
        const lines = t.view.frame().split("\n");
        return (
          lines.findIndex((l) => l.includes("END")) - lines.findIndex((l) => l.includes("Name"))
        );
      } finally {
        await t.view.unmount();
      }
    };
    expect(await rows({ componentSpace: { fieldHeight: "5rem" } })).toBe((await rows()) + 2);
  });

  it("the modal widths are theme tokens: a wider modal.sm moves the footer's right edge", async () => {
    const sheet = (
      <ModalSheet
        label="Pick"
        title="Pick one"
        width={50}
        onClose={() => undefined}
        footer={<Button label="Done" onPress={() => undefined} />}
      >
        <span>Body</span>
      </ModalSheet>
    );
    const edge = async (overrides?: Overrides) => {
      const t = await mountKit(sheet, settings, { columns: 140, rows: 30 }, overrides);
      try {
        const row =
          t.view
            .frame()
            .split("\n")
            .find((line) => line.includes("Done")) ?? "";
        return row.trimEnd().length;
      } finally {
        await t.view.unmount();
      }
    };
    const base = await edge();
    expect(await edge({ modal: { sm: "80ch" } })).toBeGreaterThan(base + 10);
  });
});
