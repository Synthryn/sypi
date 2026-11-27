import { describe, expect, it } from "vitest";
import { changeDiff } from "../../runtime/approval-diff.ts";
import type { ApprovalDetail } from "../../state/entities.ts";
import { EDIT, mount } from "./harness.tsx";

const BEFORE = "export const a = 1;\nexport const token = 'sk-live-1234';\n";
const AFTER = `${BEFORE}export const b = 2;\n`;

const withDiff = (before: string, after: string): ApprovalDetail => ({
  ...EDIT,
  diff: changeDiff("src/app.ts", before, after) ?? { patch: "", added: 0, removed: 0 },
});

describe("approval dock diff for an edit", () => {
  it("draws the change before it is allowed, with the file name and the counts", async () => {
    const t = await mount();
    try {
      await t.ask("a1", withDiff(BEFORE, AFTER));
      const frame = t.view.frame();
      expect(frame).toContain("+ export const b = 2;");
      expect(frame).toContain("src/app.ts");
      expect(frame).toContain("+1");
      expect(frame).toContain("-0");
    } finally {
      await t.view.unmount();
    }
  });

  it("masks a secret in the drawn diff with the user's mask", async () => {
    const t = await mount({ approvals: { redactMask: "<hidden>" } });
    try {
      await t.ask("a1", withDiff(BEFORE, BEFORE.replace("1234", "9999")));
      expect(t.view.frame()).not.toContain("sk-live");
    } finally {
      await t.view.unmount();
    }
  });

  it("is left out when the setting is off", async () => {
    const t = await mount({ approvals: { showDiff: false } });
    try {
      await t.ask("a1", withDiff(BEFORE, AFTER));
      expect(t.view.frame()).not.toContain("export const b = 2;");
    } finally {
      await t.view.unmount();
    }
  });

  it("cuts a long diff to the configured lines and shows all of it on request", async () => {
    const lines = Array.from({ length: 12 }, (_, index) => `line ${index}`).join("\n");
    const t = await mount({
      approvals: { showArguments: false, diffLines: 3, expand: "Show all", collapse: "Fold" },
      layout: { dockMaxRows: 60 },
    });
    try {
      await t.ask("a1", withDiff("", `${lines}\n`));
      expect(t.view.frame()).toContain("line 2");
      expect(t.view.frame()).not.toContain("line 5");
      await t.view.user.press(t.view.getByText("Show all"));
      expect(t.view.frame()).toContain("line 5");
    } finally {
      await t.view.unmount();
    }
  });
});

describe("working out the change of an edit", () => {
  it("counts only the lines that differ and keeps the unchanged ones around them as context", () => {
    const diff = changeDiff("a.ts", "one\ntwo\nthree\nfour\n", "one\ntwo\nTHREE\nfour\n");
    expect(diff).toMatchObject({ added: 1, removed: 1 });
    expect(diff?.patch).toBe(
      "--- a.ts\n+++ a.ts\n@@ -1,4 +1,4 @@\n one\n two\n-three\n+THREE\n four",
    );
  });

  it("finds nothing to show when the text is the same", () => {
    expect(changeDiff("a.ts", "same\n", "same\n")).toBeUndefined();
  });
});
