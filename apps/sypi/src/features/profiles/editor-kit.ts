import { expect, vi } from "vitest";
import type { mountProfiles } from "./harness.tsx";

export type Mounted = Awaited<ReturnType<typeof mountProfiles>>;

export async function openPage(m: Mounted): Promise<void> {
  await m.actions.run("profile.pick");
  await vi.waitFor(async () => {
    await m.settle();
    expect(m.frame()).toContain("Instructions");
  });
}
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
export const PLUGINS = 5;
export const COMPACTION = 6;
export const WARNING = 7;
