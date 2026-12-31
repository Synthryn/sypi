import { describe, expect, it, vi } from "vitest";
import { changePreview } from "../../../../../packages/runtime/src/service/approval-preview.ts";
import type { ApprovalDetail } from "../../../../../apps/sypi/src/state/entities.ts";
import { EDIT, mount } from "./harness.tsx";

const numbered = Array.from({ length: 30 }, (_, i) => `line ${i}`);
const BEFORE = `${numbered.join("\n")}\n`;
const changed = numbered.map((line, i) => (i === 2 ? "TWO" : i === 14 ? "FOURTEEN" : line));
changed.splice(27, 1);
const AFTER = `${changed.join("\n")}\n`;

const preview = changePreview("src/app.ts", BEFORE, AFTER);
if (preview === undefined) throw new Error("the sample edit changes nothing");
const THREE: ApprovalDetail = { ...EDIT, diff: preview };

const open = (settings: Record<string, Record<string, unknown>> = {}) =>
  mount({ layout: { dockMaxRows: 60 }, ...settings }, 50);

/** The dock with the sample edit waiting, its review open and its key field focused. */
async function reviewing(settings: Record<string, Record<string, unknown>> = {}) {
  const t = await open(settings);
  await t.ask("a1", THREE);
  await t.view.findByText(/Change 1 of 3/u);
  return t;
}

describe("the review on a phone", () => {
  it("keeps Apply, Deny and the way back on one row inside the window", async () => {
    const t = await mount({ layout: { dockMaxRows: 60 } }, 50, 40);
    try {
      await t.ask("a1", THREE);
      await t.view.findByText(/Change 1 of 3/u);
      const row = t.view
        .frame()
        .split("\n")
        .find((line) => line.includes("Apply 3 of 3"));
      expect(row).toContain("Deny");
      // The words of the third answer would be cut by the edge: its icon stands for them, named by its label.
      expect(row).not.toContain("Review as");
      expect(t.view.getByRole("button", { name: "Review as a whole" })).toBeTruthy();
    } finally {
      await t.view.unmount();
    }
  });
});

describe("reviewing an edit change by change", () => {
  it("offers each change with a checkbox and keeps all of them to start with", async () => {
    const t = await reviewing();
    try {
      const frame = t.view.frame();
      expect(frame).toContain("Change 1 of 3");
      expect(frame).toContain("Change 2 of 3 \u00b7 line 15");
      expect(frame).toContain("Change 3 of 3");
      expect(frame).toContain("Apply 3 of 3");
      expect(frame.match(/\u2611/gu)).toHaveLength(3);
      expect(frame).not.toContain("Allow once");
    } finally {
      await t.view.unmount();
    }
  });

  it("moves with j and k, drops a change with space, and applies only what is kept on Enter", async () => {
    const t = await reviewing();
    try {
      await t.view.user.keyboard("j");
      await t.view.user.keyboard(" ");
      await t.view.findByText(/Apply 2 of 3/u);
      expect(t.view.frame().match(/\u2610/gu)).toHaveLength(1);
      await t.view.user.keyboard("k");
      await t.view.user.keyboard(" ");
      await t.view.findByText(/Apply 1 of 3/u);
      await t.view.user.keyboard("{Enter}");
      expect(t.control.answers).toEqual([["a1", "once"]]);
      expect(t.control.reviews).toEqual([{ accepted: [2], edits: [] }]);
    } finally {
      await t.view.unmount();
    }
  });

  it("keeps all with a and drops all with r, and will not apply nothing", async () => {
    const t = await reviewing({ approvals: { reviewDefault: "none" } });
    try {
      expect(t.view.frame()).toContain("Apply 0 of 3");
      await t.view.user.keyboard("{Enter}");
      await t.view.findByText(/keep at least one change/u);
      expect(t.control.answers).toEqual([]);
      await t.view.user.keyboard("a");
      await t.view.findByText(/Apply 3 of 3/u);
      await t.view.user.keyboard("r");
      await t.view.findByText(/Apply 0 of 3/u);
    } finally {
      await t.view.unmount();
    }
  });

  it("sends the new text typed into a kept change, and nothing for one left as it was", async () => {
    const t = await reviewing();
    try {
      await t.view.user.keyboard("e");
      await t.view.user.keyboard("mine");
      await t.view.user.keyboard("{Escape}");
      // The chip shares its row's text run with the change heading.
      await t.view.findByText(/\bedited\b/u);
      await t.view.user.keyboard("{Enter}");
      const [review] = t.control.reviews;
      expect(review?.accepted).toEqual([0, 1, 2]);
      expect(review?.edits).toHaveLength(1);
      expect(review?.edits[0]?.hunk).toBe(0);
      expect(review?.edits[0]?.text).toContain("mine");
    } finally {
      await t.view.unmount();
    }
  });

  it("answers the allow-once chord with the selection, and refuses a longer grant meanwhile", async () => {
    const t = await reviewing();
    try {
      await t.view.user.keyboard("r");
      await t.view.user.keyboard("j");
      await t.view.user.keyboard(" ");
      expect(await t.actions.run("approval.allowAlways")).toMatchObject({ ok: false });
      expect(t.control.answers).toEqual([]);
      await t.actions.run("approval.allowOnce");
      expect(t.control.reviews).toEqual([{ accepted: [1], edits: [] }]);
    } finally {
      await t.view.unmount();
    }
  });

  it("goes back to the whole diff, where the usual answers send no selection", async () => {
    const t = await reviewing();
    try {
      await t.view.user.press(t.view.getByRole("button", { name: /Review as a whole/u }));
      await t.view.findByText(/Allow once/u);
      await t.view.user.press(t.view.getByRole("button", { name: "More answers" }));
      expect(t.view.frame()).toContain("Review change by change");
      // An Escape in the instant the menu opens is lost, and a press beside an open menu only closes it:
      // press Escape again, no faster than a person does.
      await vi.waitFor(
        async () => {
          await t.view.user.keyboard("{Escape}");
          expect(t.view.frame()).not.toContain("Review change by change");
        },
        { interval: 200, timeout: 5000 },
      );
      await t.view.user.press(t.view.getByRole("button", { name: /Allow once/u }));
      expect(t.control.answers).toEqual([["a1", "once"]]);
      expect(t.control.reviews).toEqual([undefined]);
    } finally {
      await t.view.unmount();
    }
  });

  it("denies the whole edit from the review", async () => {
    const t = await reviewing();
    try {
      await t.view.user.press(t.view.getByRole("button", { name: /Deny/u }));
      expect(t.control.answers).toEqual([["a1", "deny"]]);
      expect(t.control.reviews).toEqual([undefined]);
    } finally {
      await t.view.unmount();
    }
  });

  it("does not let a change that hides a secret be rewritten", async () => {
    const t = await open();
    try {
      await t.ask("a1", { ...THREE, diff: { ...preview, masked: [0] } });
      await t.view.findByText(/Apply 3 of 3/u);
      expect(t.view.frame()).toContain("hides a secret");
      await t.view.user.keyboard("e");
      await t.view.user.keyboard("typed");
      await t.view.user.keyboard("{Enter}");
      expect(t.control.reviews).toEqual([{ accepted: [0, 1, 2], edits: [] }]);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("the review's settings", () => {
  it("is off with its switch, and an edit then has the usual answers", async () => {
    const t = await open({ approvals: { reviewEnabled: false } });
    try {
      await t.ask("a1", THREE);
      await t.view.findByText(/Allow once/u);
      expect(t.view.frame()).not.toContain("Apply");
    } finally {
      await t.view.unmount();
    }
  });

  it("needs as many changes as the setting says", async () => {
    const t = await open({ approvals: { reviewMinHunks: 4 } });
    try {
      await t.ask("a1", THREE);
      await t.view.findByText(/Allow once/u);
      expect(t.view.frame()).not.toContain("Change 1 of");
    } finally {
      await t.view.unmount();
    }
  });

  it("starts with none kept when asked to", async () => {
    const t = await reviewing({ approvals: { reviewDefault: "none" } });
    try {
      expect(t.view.frame().match(/\u2610/gu)).toHaveLength(3);
    } finally {
      await t.view.unmount();
    }
  });

  it("listens to the keys the settings name and draws the user's words and marks", async () => {
    const t = await reviewing({
      approvals: {
        reviewKeyNext: "n",
        reviewKeyToggle: "x",
        reviewCheckOn: "ON",
        reviewCheckOff: "OFF",
        reviewApply: "Write {kept}/{total}",
      },
    });
    try {
      expect(t.view.frame()).toContain("Write 3/3");
      await t.view.user.keyboard("n");
      await t.view.user.keyboard("x");
      await t.view.findByText(/Write 2\/3/u);
      expect(t.view.frame()).toContain("OFF");
      await t.view.user.keyboard("j");
      await t.view.user.keyboard(" ");
      expect(t.view.frame()).toContain("Write 2/3");
    } finally {
      await t.view.unmount();
    }
  });

  it("can leave rewriting out", async () => {
    const t = await reviewing({ approvals: { reviewEdit: false } });
    try {
      await t.view.user.keyboard("e");
      await t.view.user.keyboard("typed");
      await t.view.user.keyboard("{Enter}");
      expect(t.control.reviews).toEqual([{ accepted: [0, 1, 2], edits: [] }]);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("the review and a screen reader", () => {
  it("names the change under the cursor on the element that holds the keys", async () => {
    const t = await reviewing();
    try {
      const list = (name: RegExp) =>
        t.view.queryByRole("listbox", { name: "Changes to keep", activeDescendant: name });
      expect(list(/Change 1 of 3/u)).not.toBeNull();
      await t.view.user.keyboard("{ArrowDown}");
      await t.view.findByText(/Change 2 of 3/u);
      expect(list(/Change 2 of 3/u)).not.toBeNull();
    } finally {
      await t.view.unmount();
    }
  });
});
