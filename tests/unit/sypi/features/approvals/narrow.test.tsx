import { describe, expect, it, vi } from "vitest";
import { COMMAND, mount } from "./harness.tsx";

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
    expect(frame).not.toContain("(alt+w)");
    expect(frame).not.toContain("(ctrl+x)");
  });

  it("shows the chords from the width the setting names", async () => {
    expect(await frameAt(80)).toContain("(alt+w)");
    expect(await frameAt(80, { responsive: { narrowColumns: 100 } })).not.toContain("(alt+w)");
  });

  it("keeps Allow and Deny side by side on one row, with the rest in a menu", async () => {
    const lines = (await frameAt(40)).split("\n");
    const once = lines.find((line) => line.includes("Allow once"));
    expect(once).toContain("Deny");
    expect(once).toContain("\u2026");
  });

  it("keeps Deny and Allow once together when NO_COLOR widens the buttons", async () => {
    vi.stubEnv("NO_COLOR", "1");
    const t = await mount({}, 30, 100, undefined, true);
    try {
      await t.ask("c1", COMMAND);
      const once = t.view
        .frame()
        .split("\n")
        .find((line) => line.includes("Allow once"));
      expect(once).toContain("Deny");
    } finally {
      vi.unstubAllEnvs();
      await t.view.unmount();
    }
  });

  it("keeps a long tool title on one row", async () => {
    const t = await mount({}, 24, 45);
    try {
      await t.ask("n1", { ...COMMAND, tool: "gitlab: network.request" });
      const lines = t.view.frame().split("\n");
      expect(lines.some((line) => line.includes("gitlab:"))).toBe(true);
      expect(lines.filter((line) => /^\s*(network\.request|request)\s*$/u.test(line))).toEqual([]);
    } finally {
      await t.view.unmount();
    }
  });
});

/** Rows between the first two answers of the menu: how tall one answer is. */
const rowsBetween = async (settings: Record<string, Record<string, unknown>>, columns: number) => {
  const t = await mount(settings, 40, columns);
  try {
    await t.ask("c1", COMMAND);
    await t.view.user.press(t.view.getByRole("button", { name: "More answers" }));
    const first = t.view.getByRole("menuitem", { name: /Allow for session/u });
    const next = t.view.getByRole("menuitem", { name: /Always allow/u });
    return (next.row ?? 0) - (first.row ?? 0);
  } finally {
    await t.view.unmount();
  }
};

describe("the answers menu", () => {
  it("has thumb-sized rows where targets are large, on narrow screens where session/always fold into the menu", async () => {
    expect(await rowsBetween({ ui: { minTarget: "always" } }, 70)).toBeGreaterThanOrEqual(3);
    expect(await rowsBetween({ ui: { minTarget: "always" } }, 40)).toBeGreaterThanOrEqual(3);
  });

  it("stays one row each where targets are not enlarged", async () => {
    expect(await rowsBetween({ ui: { minTarget: "never" } }, 70)).toBe(1);
  });
});
