import { describe, expect, it } from "vitest";
import { mountSettings } from "./harness.tsx";

const rows = (frame: string): string[] => frame.split("\n");
const columnOf = (frame: string, text: string): number =>
  (rows(frame).find((line) => line.includes(text)) ?? "").indexOf(text);

describe("the live preview in Settings", () => {
  it("leads the chat surfaces' tabs, right after Appearance", async () => {
    const m = await mountSettings({}, [], { rows: 50, columns: 120 });
    await m.open("chat.userAlign");
    const tabs = rows(m.frame()).join("\n");
    expect(tabs.indexOf("Appearance")).toBeLessThan(tabs.indexOf("Chat"));
    expect(tabs.indexOf("Chat")).toBeLessThan(tabs.indexOf("Composer"));
    expect(tabs.indexOf("Composer")).toBeLessThan(tabs.indexOf("Header"));
    expect(tabs.indexOf("Header")).toBeLessThan(tabs.indexOf("Labels"));
  });

  it("draws a staged chat choice before it is saved", async () => {
    const m = await mountSettings({}, [], { rows: 60, columns: 120 });
    await m.open("chat.userAlign");
    expect(m.frame()).toContain("Preview");
    const right = columnOf(m.frame(), "Rename the helper.");
    expect(right).toBeGreaterThan(60);
    await m.keys("{Enter}");
    expect(columnOf(m.frame(), "Rename the helper.")).toBeLessThan(right - 30);
    expect(m.read("global")).toBe("");
  });

  it("previews the composer border and the header title as staged", async () => {
    const m = await mountSettings({}, [], { rows: 60, columns: 120 });
    await m.open("header.showTitle");
    expect(m.frame()).toContain("Preview");
    const before = m
      .frame()
      .split("\n")
      .filter((line) => line.includes("SyPi")).length;
    await m.keys("{Enter}");
    expect(
      m
        .frame()
        .split("\n")
        .filter((line) => line.includes("SyPi")).length,
    ).toBeGreaterThan(before); // the title is off by default, so staging the toggle adds it
    await m.open("composer.border");
    expect(m.frame()).toContain("Message SyPi");
  });
});
