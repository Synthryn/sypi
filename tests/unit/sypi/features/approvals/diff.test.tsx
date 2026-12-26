import { describe, expect, it } from "vitest";
import { changePreview } from "../../../../../packages/runtime/src/service/approval-preview.ts";
import type { ApprovalDetail } from "../../../../../apps/sypi/src/state/entities.ts";
import { EDIT, mount } from "./harness.tsx";

const BEFORE = "export const a = 1;\nexport const token = 'sk-live-1234';\n";
const AFTER = `${BEFORE}export const b = 2;\n`;

const withDiff = (before: string, after: string): ApprovalDetail => ({
  ...EDIT,
  diff: changePreview("src/app.ts", before, after) ?? {
    patch: "",
    added: 0,
    removed: 0,
    truncated: false,
  },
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
      expect(t.view.frame()).toContain("const token");
      expect(t.view.frame()).not.toContain("sk-live");
    } finally {
      await t.view.unmount();
    }
  });

  it("is left out when the setting is off", async () => {
    const t = await mount({ approvals: { showDiff: false } });
    try {
      await t.ask("a1", withDiff(BEFORE, AFTER));
      expect(t.view.frame()).toContain("Permission needed");
      expect(t.view.frame()).not.toContain("export const b = 2;");
    } finally {
      await t.view.unmount();
    }
  });

  it("cuts a long diff to the configured lines and shows all of it on request", async () => {
    const lines = Array.from({ length: 12 }, (_, index) => `line ${index}`).join("\n");
    const t = await mount(
      {
        approvals: { showArguments: false, diffLines: 3, expand: "Show all", collapse: "Fold" },
        layout: { dockMaxRows: 60 },
      },
      40,
    );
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

const numbered = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, index) => `${prefix} ${index}`).join("\n");

describe("how much of the dock the diff gets", () => {
  it("fits fourteen changed rows beside the answers in the default dock height, with no header rows", async () => {
    const t = await mount({ approvals: { showArguments: false }, layout: { dockMaxRows: 18 } }, 26);
    try {
      await t.ask("a1", withDiff("", `${numbered(16, "row")}\n`));
      const frame = t.view.frame();
      expect(frame).toContain("row 13");
      expect(frame).not.toContain("row 14");
      expect(frame).toContain("Allow once");
      expect(frame).not.toContain("@@");
      expect(frame).not.toContain("---");
      expect(frame).not.toContain("Scope:");
    } finally {
      await t.view.unmount();
    }
  });

  it("names the file in the title row, and keeps the scope line for an approval with no diff", async () => {
    const t = await mount();
    try {
      await t.ask("a1", withDiff(BEFORE, AFTER));
      expect(t.view.frame()).toContain("edit src/app.ts");
      await t.ask("a2", EDIT);
      await t.resolve("a1");
      expect(t.view.frame()).toContain("Scope: edits to src/app.ts");
    } finally {
      await t.view.unmount();
    }
  });

  it("says when the runtime cut the preview short, in the user's words", async () => {
    const t = await mount({ approvals: { diffCut: "Longer than shown" } });
    try {
      const cut = {
        ...EDIT,
        diff: { patch: "--- a\n+++ a\n@@ -1,0 +1,1 @@\n+x", added: 1, removed: 0, truncated: true },
      };
      await t.ask("a1", cut);
      expect(t.view.frame()).toContain("Longer than shown");
    } finally {
      await t.view.unmount();
    }
  });

  it("warns when the change removes most of the file", async () => {
    const t = await mount({ approvals: { removesMost: "{from} lines cut to {to}" } });
    try {
      const diff = changePreview("src/app.ts", BEFORE, "x\n");
      if (!diff) throw new Error("no change");
      await t.ask("a1", { ...EDIT, diff: { ...diff, shrinks: { from: 40, to: 2 } } });
      expect(t.view.frame()).toContain("40 lines cut to 2");
    } finally {
      await t.view.unmount();
    }
  });

  it("says which folders a write creates, in the user's words, beside the diff", async () => {
    const t = await mount({ approvals: { createsFolder: "Makes {folders}" } });
    try {
      await t.ask("a1", { ...withDiff("", "x\n"), createsFolders: [".sypi/"] });
      expect(t.view.frame()).toContain("Makes .sypi/");
    } finally {
      await t.view.unmount();
    }
  });
});

const open = () =>
  mount(
    {
      approvals: { showArguments: false, diffLines: 100, smoothScroll: false },
      layout: { dockMaxRows: 18 },
    },
    26,
  );

// A drawn diff row ends its line, so `row 1` never matches `row 15`.
const row = (n: number) => new RegExp(`row ${n} *│?$`, "mu");

describe("scrolling the dock with the keys", () => {
  const long = withDiff("", `${numbered(40, "row")}\n`);

  it("a page down shows later rows and a page up comes back", async () => {
    const t = await open();
    try {
      await t.ask("a1", long);
      expect(t.view.frame()).toMatch(row(0));
      expect(t.view.frame()).not.toMatch(row(20));
      await t.actions.run("approval.pageDown");
      await t.view.findByText(/row 15/u);
      expect(t.view.frame()).not.toMatch(row(0));
      await t.actions.run("approval.pageUp");
      await t.view.findByText(/row 0/u);
      expect(t.view.frame()).not.toMatch(row(15));
    } finally {
      await t.view.unmount();
    }
  });

  it("a line down moves by exactly one row", async () => {
    const t = await open();
    try {
      await t.ask("a1", long);
      expect(t.view.frame()).toMatch(row(0));
      await t.actions.run("approval.scrollDown");
      await t.view.findByText(/row 14/u);
      expect(t.view.frame()).not.toMatch(row(0));
      expect(t.view.frame()).toMatch(row(1));
    } finally {
      await t.view.unmount();
    }
  });

  it("refuses when no approval is waiting", async () => {
    const t = await open();
    try {
      expect(await t.actions.run("approval.pageDown")).toMatchObject({ ok: false });
    } finally {
      await t.view.unmount();
    }
  });
});
