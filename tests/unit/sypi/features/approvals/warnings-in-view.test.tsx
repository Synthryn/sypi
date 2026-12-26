import { expect, it } from "vitest";
import { changePreview } from "../../../../../packages/runtime/src/service/approval-preview.ts";
import type { ApprovalDetail } from "../../../../../apps/sypi/src/state/entities.ts";
import { COMMAND, EDIT, mount } from "./harness.tsx";

const numbered = (count: number, changed: readonly number[] = []) =>
  Array.from(
    { length: count },
    (_, at) => `line ${at}${changed.includes(at) ? " new" : ""}\n`,
  ).join("");

const edit = (before: string, after: string): ApprovalDetail => {
  const diff = changePreview("src/app.ts", before, after);
  if (!diff) throw new Error("no change");
  return { ...EDIT, critical: "WARNED", diff };
};

const CASES: readonly [string, ApprovalDetail, string][] = [
  ["a hidden secret", edit("const token = 'sk-live-1234';\nb\nc\n", "x\n"), "Show all"],
  ["a cut diff", edit(numbered(450), "x\n"), "Show all"],
  ["a change-by-change review", edit(numbered(60), numbered(60, [2, 30, 55])), "Change 1 of 3"],
  [
    "a long command",
    {
      ...COMMAND,
      critical: "WARNED",
      arguments: `command: echo ${"word ".repeat(200)}\ndirectory: /w`,
    },
    "Show all",
  ],
];

it.each(CASES)("a short window opens on the warning with %s", async (_name, detail, text) => {
  const t = await mount({}, 16);
  try {
    await t.ask("a1", detail);
    const frame = t.view.frame();
    expect(frame).toContain("WARNED");
    expect(frame).toContain(text);
  } finally {
    await t.view.unmount();
  }
});
