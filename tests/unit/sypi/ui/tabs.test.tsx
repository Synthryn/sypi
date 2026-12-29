import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { TabStrip } from "../../../../apps/sypi/src/ui/tabs.tsx";
import { mountFeature } from "../features/testing.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const NAMES = ["Alpha", "Bravo", "Charlie", "Delta", "Echo"];

function Strip({ closable, oneRow }: { readonly closable: boolean; readonly oneRow: boolean }) {
  const [names, setNames] = useState(NAMES);
  const [picked, setPicked] = useState("Alpha");
  const selected = names.includes(picked) ? picked : (names[0] ?? "");
  return (
    <div className="flex flex-col">
      <TabStrip
        label="Letters"
        oneRow={oneRow}
        testId="letters-tab"
        selected={selected}
        onSelect={setPicked}
        items={names.map((name) => ({
          id: name,
          label: name,
          ...(closable
            ? {
                close: {
                  label: `Close ${name}`,
                  run: () => setNames((was) => was.filter((other) => other !== name)),
                },
              }
            : {}),
        }))}
      />
      <span>{`shown=${selected} open=${names.join(",")}`}</span>
    </div>
  );
}

async function mount(columns: number, { closable = false, oneRow = false } = {}) {
  const m = await mountFeature(
    {
      id: "strip",
      install: ({ slots }) => {
        const made = slots.register({
          slot: "transcript",
          owner: "test",
          op: { kind: "replace" },
          render: () => <Strip closable={closable} oneRow={oneRow} />,
        });
        return () => made.ok && made.registration.dispose();
      },
    },
    ["transcript"],
    { columns, rows: 20, before: ({ slots }) => slots.declare("transcript", () => <span />) },
  );
  unmount = () => m.view.unmount();
  const keys = async (input: string) => {
    await m.view.user.keyboard(input);
    await m.settle();
  };
  await keys("{Tab}");
  return { ...m, keys };
}

describe("tab strip", () => {
  it("moves and selects with the arrows, Home and End", async () => {
    const m = await mount(80);
    await m.keys("{ArrowRight}");
    expect(m.view.frame()).toContain("shown=Bravo");
    await m.keys("{End}");
    expect(m.view.frame()).toContain("shown=Echo");
    await m.keys("{Home}");
    expect(m.view.frame()).toContain("shown=Alpha");
    await m.keys("{ArrowLeft}");
    expect(m.view.frame()).toContain("shown=Echo");
  });

  it("closes the focused tab with Delete or Backspace, and any tab by its mark", async () => {
    const m = await mount(100, { closable: true });
    await m.keys("{ArrowRight}");
    await m.keys("{Delete}");
    expect(m.view.frame()).toContain("open=Alpha,Charlie,Delta,Echo");
    await m.view.user.press(m.view.getByRole("button", { name: "Close Delta" }));
    await m.settle();
    expect(m.view.frame()).toContain("shown=Alpha open=Alpha,Charlie,Echo");
  });

  it("keeps every tab whole when the strip is wider than its pane", async () => {
    const m = await mount(24);
    await m.keys("{End}");
    const frame = m.view.frame();
    for (const name of NAMES) expect(frame).toContain(name);
    expect(frame).toContain("shown=Echo");
  });

  it("keeps the selected tab whole in a one-row strip wider than its pane", async () => {
    const m = await mount(24, { oneRow: true });
    const strip = () => m.view.frame().split("shown=")[0]?.trim() ?? "";
    expect(strip().split("\n")).toHaveLength(1);
    expect(strip()).toContain("Alpha");
    expect(strip()).not.toContain("Charlie");
    await m.keys("{End}");
    expect(strip().split("\n")).toHaveLength(1);
    expect(strip()).toContain("Echo");
  });
});
