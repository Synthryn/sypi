import { expect } from "vitest";
import type { ExportView } from "../../../../../apps/sypi/src/runtime/profile-transfer.ts";
import type { mountProfiles } from "./harness.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

export type Mounted = Awaited<ReturnType<typeof mountProfiles>>;

export async function openPage(m: Mounted): Promise<void> {
  await m.actions.run("profile.pick");
  await eventually(async () => {
    await m.settle();
    expect(m.frame()).toContain("Instructions");
  });
}
/** Presses the button, then waits until `effect` holds: what the press causes, not a pause. */
export const press = async (
  m: Mounted,
  name: string | RegExp,
  effect: () => void,
): Promise<void> => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await eventually(async () => {
    await m.settle();
    effect();
  });
};
/** Focus the rows and move to row `n` (0 is the name). */
export async function row(m: Mounted, n: number): Promise<void> {
  await m.keys("{Tab}");
  await m.keys("{ArrowDown}".repeat(n));
}
export const retype = async (m: Mounted, old: string, next: string): Promise<void> => {
  await m.keys("{Enter}");
  await m.keys("{Backspace}".repeat(old.length));
  await m.keys(next);
  await m.keys("{Enter}");
};
export const NAME = 0;
export const INSTRUCTIONS = 1;
export const SKILLS = 2;
export const PROVIDER = 3;
export const ACCOUNTS = 4;
export const COMPACTION = 6;

export const portable = (text: string): ExportView["document"] => ({
  format: "sypi-core-profile",
  version: 1,
  appearance: { theme: "dark" },
  instructions: { text },
  skills: {},
});
