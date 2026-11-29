import { describe, expect, it } from "vitest";
import { mount } from "./harness.tsx";

const frameAt = async (columns: number, settings: Record<string, Record<string, unknown>> = {}) => {
  const t = await mount(settings, 24, columns);
  try {
    await t.ask("a1");
    return t.view.frame();
  } finally {
    await t.view.unmount();
  }
};

describe("the approval dock on a narrow window", () => {
  it("answers in words alone: a phone keyboard has no chords", async () => {
    const frame = await frameAt(40);
    expect(frame).toContain("Allow once");
    expect(frame).not.toContain("(alt+o)");
    expect(frame).not.toContain("(ctrl+x)");
  });

  it("shows the chords from the width the setting names", async () => {
    expect(await frameAt(80)).toContain("(alt+o)");
    expect(await frameAt(80, { responsive: { narrowColumns: 100 } })).not.toContain("(alt+o)");
  });

  it("keeps Allow and Deny side by side on one row, with the rest in a menu", async () => {
    const lines = (await frameAt(40)).split("\n");
    const once = lines.find((line) => line.includes("Allow once"));
    expect(once).toContain("Deny");
    expect(once).toContain("\u2026");
  });
});
