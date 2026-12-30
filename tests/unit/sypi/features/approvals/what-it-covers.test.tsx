import { describe, expect, it } from "vitest";
import { changePreview } from "../../../../../packages/runtime/src/service/approval-preview.ts";
import { describeApproval } from "../../../../../apps/sypi/src/runtime/approval-details.ts";
import type { PrivateRuntimeApproval } from "../../../../../packages/runtime/src/service/application/types.ts";
import type { ApprovalDetail } from "../../../../../apps/sypi/src/state/entities.ts";
import { allowedAfter, EDIT, mount } from "./harness.tsx";

const quick = { approvals: { smoothScroll: false } };
const changed = (after: string): ApprovalDetail => {
  const diff = changePreview("src/app.ts", "old\n", after);
  if (diff === undefined) throw new Error("no change");
  return { ...EDIT, diff };
};
const file = describeApproval({
  approvalId: "a1",
  path: "src/app.ts",
  resourcePath: "/work/src/app.ts",
  operation: "edit",
  replacement: "new\n",
  preview: changed("new\n").diff,
} as unknown as PrivateRuntimeApproval);

describe("what a lasting answer covers", () => {
  it.each([
    ["Compact", {}, 30],
    ["Compact on a short window", {}, 16],
    ["Minimal", { ui: { mode: "minimal" } }, 30],
    ["Full", { ui: { mode: "full" } }, 30],
  ] as const)("is said beside a change (%s)", async (_name, config, rows) => {
    const t = await mount(config, rows, 100);
    try {
      await t.ask("a1", file);
      expect(t.view.frame().replaceAll(/\s+/gu, " ")).toContain(
        "Always allow: every later edit of src/app.ts, whatever is in it",
      );
    } finally {
      await t.view.unmount();
    }
  });
});

describe("a change that touches line endings", () => {
  it("marks the carriage returns it adds", async () => {
    const t = await mount({}, 30, 100);
    try {
      await t.ask("a1", changed("old\r\n"));
      expect(t.view.frame()).toContain("old⟨U+000D⟩");
    } finally {
      await t.view.unmount();
    }
  });
});

describe("a change that creates very many folders", () => {
  it("leaves room for the change, which is still read to its end", async () => {
    const t = await mount(quick, 24, 100);
    try {
      const folders = Array.from({ length: 60 }, (_, at) => `folder-${at}/nested/`);
      await t.ask("a1", { ...changed("new\nTHE-END\n"), createsFolders: folders });
      expect(t.view.frame()).toContain("folder-0/");
      expect(await allowedAfter(t, ["folder-59/", "THE-END"])).toBe(true);
    } finally {
      await t.view.unmount();
    }
  });
});
