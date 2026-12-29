import { describe, expect, it } from "vitest";
import { mountSettings } from "./harness.tsx";

describe("settings page at a short window", () => {
  it.each([
    { columns: 80, rows: 24 },
    { columns: 120, rows: 24 },
  ])("opens at its top, with the field whole and a row under the title at %o", async (size) => {
    const m = await mountSettings({}, [], size);
    await m.open();
    const lines = m.frame().split("\n");
    const at = (text: string): number => lines.findIndex((line) => line.includes(text));
    const field = at("Search settings");
    expect(field).toBeGreaterThan(0);
    expect(lines[field - 1]).toContain("╭");
    expect(at("Startup, quitting")).toBeGreaterThan(field);
    expect(at("Behaviour") - at("Close")).toBeGreaterThan(1);
  });
});
