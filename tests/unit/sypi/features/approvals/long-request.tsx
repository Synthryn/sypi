import type { ReactElement } from "react";
import { expect } from "vitest";
import { changePreview } from "../../../../../packages/runtime/src/service/approval-preview.ts";
import type { ApprovalDetail } from "../../../../../apps/sypi/src/state/entities.ts";
import { COMMAND, EDIT, mount, said, type Mounted } from "./harness.tsx";

export const ROWS = Array.from({ length: 60 }, (_, at) => `step-${String(at).padStart(2, "0")}`);
const diff = changePreview("src/app.ts", "", `${ROWS.join("\n")}\n`);
if (diff === undefined) throw new Error("no change");
/** Requests of far more rows than their card shows at once. */
export const LONG: readonly (readonly [string, ApprovalDetail])[] = [
  ["command", { ...COMMAND, arguments: `command: ${ROWS.join("\n")}\ndirectory: /work` }],
  ["file change", { ...EDIT, diff }],
];

/** The card of `detail`, opened in full. */
export async function opened(
  detail: ApprovalDetail,
  more: {
    readonly settings?: Record<string, Record<string, unknown>>;
    readonly scrollFeel?: Parameters<typeof mount>[5];
    readonly rows?: number;
    readonly columns?: number;
    readonly sheet?: ReactElement;
  } = {},
): Promise<Mounted> {
  const { settings, rows = 30, columns = 100, sheet, scrollFeel } = more;
  const t = await mount(settings, rows, columns, sheet, false, scrollFeel);
  await t.ask("a1", detail);
  const all = t.view.queryByRole("button", { name: "Show all" });
  if (all !== null) await t.view.user.press(all);
  await t.refresh();
  return t;
}

export const rowsInSight = (t: Mounted): string[] => ROWS.filter((row) => said(t).includes(row));
/** The rows in sight and, where a command's card shows it, the folder it runs in. */
export const wordsInSight = (t: Mounted): string[] => [
  ...rowsInSight(t),
  ...(said(t).includes("in/work") ? ["in/work"] : []),
];
export const atEnd = (t: Mounted): boolean => said(t).includes("step-59");
export const top = (t: Mounted): number =>
  t.approvals.scrollBox.current?.getScroll()?.offset.row ?? -1;
export const jump = async (t: Mounted, row: number): Promise<void> => {
  t.approvals.scrollBox.current?.scrollTo(row, { smooth: false });
  await t.refresh();
};
export const page = async (t: Mounted, way: "Up" | "Down"): Promise<void> => {
  await t.actions.run(`approval.page${way}`);
  await t.refresh();
};
export const byKey = (t: Mounted) => t.actions.run("approval.allowOnce");
export const allowed = async (t: Mounted): Promise<void> => {
  await byKey(t);
  expect(t.control.answers).toEqual([["a1", "once"]]);
};
