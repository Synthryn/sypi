import { describe, expect, it } from "vitest";
import { changePreview } from "../../../../../packages/runtime/src/service/approval-preview.ts";
import { COMMAND, EDIT, mount, said } from "./harness.tsx";

const LONG = {
  ...COMMAND,
  arguments: `command: ${Array.from({ length: 60 }, (_, at) => `step${at}`).join(" ")} last-step\ndirectory: /work`,
};

const edit = () => {
  const diff = changePreview("src/app.ts", "a\n", "the-new-line\n");
  if (diff === undefined) throw new Error("no change");
  return { ...EDIT, diff };
};

describe.each([
  ["arguments", { showArguments: false }, () => LONG, "last-step"],
  ["change", { showDiff: false }, edit, "the-new-line"],
] as const)("a request whose %s the settings leave off the card", (_, off, detail, end) => {
  it("says so, and is allowed only once they were opened and read", async () => {
    const t = await mount({ approvals: { ...off, smoothScroll: false } }, 24, 100);
    try {
      await t.ask("a1", detail());
      expect(said(t)).not.toContain(end);
      expect(said(t)).toContain("Yoursettingshide");
      expect(t.view.queryByRole("button", { name: "Show all" })).not.toBeNull();
      let seen = false;
      for (let press = 0; press < 40 && t.control.answers.length === 0; press++) {
        await t.actions.run("approval.allowOnce");
        if (t.control.answers.length === 0) await t.actions.run("approval.scrollDown");
        await t.refresh();
        // What was on screen before the press that allowed it.
        if (t.control.answers.length === 0) seen ||= said(t).includes(end);
      }
      expect(t.control.answers).toEqual([["a1", "once"]]);
      expect(seen).toBe(true);
    } finally {
      await t.view.unmount();
    }
  });

  it("is denied at once", async () => {
    const t = await mount({ approvals: off }, 24, 100);
    try {
      await t.ask("a1", detail());
      await t.actions.run("approval.deny");
      expect(t.control.answers).toEqual([["a1", "deny"]]);
    } finally {
      await t.view.unmount();
    }
  });
});
