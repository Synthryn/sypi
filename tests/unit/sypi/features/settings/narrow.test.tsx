import { describe, expect, it } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import type { Feature } from "../../../../../apps/sypi/src/features/feature.ts";
import { mountSettings } from "./harness.tsx";
import { tabsOf } from "../../../../../apps/sypi/src/features/settings/model.ts";

describe("the settings page on a narrow window", () => {
  it("steps through the tabs on one row instead of wrapping fifteen of them", async () => {
    const m = await mountSettings({}, [], { columns: 40, rows: 30 });
    await m.open();
    const frame = m.frame();
    expect(frame).toMatch(/General\s+1\/\d+/u);
    expect(frame).not.toContain("Extensions");
    expect(frame).not.toContain("Text & labels");
  });

  it("stacks a setting's label above its value on a phone", async () => {
    const m = await mountSettings({}, [], { columns: 40, rows: 40 });
    await m.open("theme.id");
    const lines = m.frame().split("\n");
    const label = lines.findIndex((l) => /▐ Theme\s+▌/u.test(l));
    expect(label).toBeGreaterThan(-1);
    expect(lines[label]).not.toContain("Synthryn Dark");
    expect(lines.slice(label + 1, label + 3).join("\n")).toContain("Synthryn Dark");
  });

  it("moves to the next tab from its button", async () => {
    const m = await mountSettings({}, [], { columns: 40, rows: 30 });
    await m.open();
    await m.view.user.press(m.view.getByText("\u203a"));
    await m.settle();
    expect(m.frame()).toMatch(/2\/\d+/u);
  });

  it("lists every tab beside each other on a wide window", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 30 });
    await m.open();
    expect(m.frame()).toContain("Behaviour");
    expect(m.frame()).not.toMatch(/1\/\d+/u);
  });

  it("a click on a tab's cap cell opens that tab", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 30 });
    await m.open();
    const rows = () =>
      m
        .frame()
        .split("\n")
        .map((line) => Array.from(line));
    // The open tab (the first) is drawn ▐ name ▌; skip the category heading lines above the rows.
    const before = rows();
    const open = before.findIndex(
      (line) => line.join("").includes("\u2590") && line.join("").includes("General"),
    );
    const column = before[open]?.indexOf("\u2590") ?? -1;
    const row = before.findLastIndex((line) => line.join("").includes("Sessions"));
    expect([open, column, row].every((at) => at >= 0)).toBe(true);
    expect(row).not.toBe(open);
    await m.view.user.pointer({ column, row });
    await m.settle();
    const after = rows();
    expect(after[row]?.[column]).toBe("\u2590");
    expect(after[open]?.[column]).not.toBe("\u2590");
  });

  it("names the editors without their chords", async () => {
    const m = await mountSettings({}, [], { columns: 40, rows: 50 });
    await m.open("theme.id");
    expect(m.frame()).toContain("Themes and appearance");
    expect(m.frame()).not.toMatch(/Themes and appearance \(/u);
  });

  it("keeps the hint line and Reset on one row at 80x24 without cutting into the list", async () => {
    const m = await mountSettings({}, [], { columns: 80, rows: 24 });
    await m.open();
    const lines = m.frame().split("\n");
    const footer = lines.findIndex((l) => l.includes("Reset"));
    expect(lines[footer]).toMatch(/Ctrl\+S save.*Reset/u);
    expect(lines.slice(footer + 1).join("")).not.toMatch(/Reset/u);
    expect(lines.slice(0, footer).join("\n")).not.toContain("Reset");
  });

  it("puts the hint line beside Reset on a tall window", async () => {
    const m = await mountSettings({}, [], { columns: 100, rows: 40 });
    await m.open();
    const lines = m.frame().split("\n");
    const footer = lines.findIndex((l) => l.includes("Reset"));
    expect(lines[footer]).toMatch(/Ctrl\+S save.*Reset/u);
  });

  it("keeps the open tab in the list of a window too short for every tab", async () => {
    const m = await mountSettings({}, [], { columns: 80, rows: 14 });
    await m.open();
    const last = tabsOf(SETTINGS.definitions).at(-1) ?? "";
    expect(
      m
        .frame()
        .split("\n")
        .some((l) => l.replace(/^[\s▐]+/u, "").startsWith(last.slice(0, 12))),
    ).toBe(false);
    await m.keys("{Tab}".repeat(tabsOf(SETTINGS.definitions).length - 1));
    expect(
      m
        .frame()
        .split("\n")
        .some((l) => l.replace(/^[\s▐]+/u, "").startsWith(last.slice(0, 12))),
    ).toBe(true);
  });

  it("opens a tab at its top whatever row the tabs before it left selected", async () => {
    // A package's form: tall, so the tab's first setting sits below it.
    const form: Feature = {
      id: "tall-form",
      install: ({ slots }) => {
        const added = slots.register({
          slot: "settings.section.plugins",
          owner: "tall-form",
          op: { kind: "add" },
          render: () => (
            <div className="flex flex-col">
              <span>Package secrets</span>
              {Array.from({ length: 50 }, (_, i) => (
                <span key={i}>{`form line ${i}`}</span>
              ))}
            </div>
          ),
        });
        return () => {
          if (added.ok) added.registration.dispose();
        };
      },
    };
    const m = await mountSettings({}, [form], { columns: 45, rows: 60 });
    await m.open();
    await m.keys("{Tab}".repeat(tabsOf(SETTINGS.definitions).indexOf("Plugins")));
    expect(m.frame()).toContain("Package secrets");
  });
});
