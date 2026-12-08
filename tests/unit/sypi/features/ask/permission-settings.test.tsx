import { describe, expect, it } from "vitest";
import { PACKAGE_MANAGER, mount } from "./harness.tsx";

const PERMISSION = {
  mode: "single",
  question: "Allow another-package to keep working?",
  options: [
    { label: "Deny", description: null },
    { label: "Allow", description: null },
  ],
  recommended: ["Deny"],
  origin: { id: "sypi-goal", origin: "registry.example/goal" },
} as const;

// Rows between the key hints and the buttons' label: a regular button is taller than a compact one.
const gapToButtons = (frame: string): number => {
  const rows = frame.split("\n");
  return (
    rows.findIndex((row) => row.includes("Submit")) - rows.findIndex((row) => row.includes("Esc"))
  );
};

describe("ask card settings", () => {
  it("lets a permission card answer at once when ask.permissionGuardMillis is 0", async () => {
    const t = await mount({ ask: { permissionGuardMillis: 0 } });
    try {
      await t.ask("q1", PERMISSION);
      await t.view.user.press(t.view.getByRole("button", { name: /Allow/u }));
      await t.settle();
      expect(t.control.answers).toEqual([["q1", { selected: ["Allow"], text: "" }]]);
    } finally {
      await t.view.unmount();
    }
  });

  it("draws compact buttons once ask.compactBelowRows exceeds the screen height", async () => {
    const tall = await mount({}, { columns: 90, rows: 40 });
    const compact = await mount({ ask: { compactBelowRows: 60 } }, { columns: 90, rows: 40 });
    try {
      await tall.ask("q1", PACKAGE_MANAGER);
      await compact.ask("q1", PACKAGE_MANAGER);
      expect(gapToButtons(compact.view.frame())).toBeLessThan(gapToButtons(tall.view.frame()));
    } finally {
      await tall.view.unmount();
      await compact.view.unmount();
    }
  });
});
