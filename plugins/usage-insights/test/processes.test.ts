import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { dayKey, Store } from "../src/store.ts";
import { DAY, rig } from "./harness.ts";

const script = fileURLToPath(new URL("store-process.ts", import.meta.url));

it("adds up what several processes count at the same time", async () => {
  const box = rig();
  const start = (project: string) =>
    spawn(process.execPath, ["--experimental-strip-types", script, box.data, project, "100"], {
      stdio: ["pipe", "pipe", "inherit"],
    });
  const children = [start("one"), start("two")];
  try {
    const exits = children.map((child) => once(child, "exit"));
    // Each has opened the ledger, still empty, before any of them writes.
    await Promise.all(children.map((child) => once(child.stdout, "data")));
    for (const child of children) child.stdin.write("\n");
    const codes = (await Promise.all(exits)).map(([code]) => code as number | null);
    const day = dayKey(DAY, false);
    const counted = (store: Store) =>
      ["one", "two"].map((project) => store.days[day]?.[project]?.compactions);
    expect(counted(new Store(box.data))).toEqual([100, 100]);
    expect(codes).toEqual([0, 0]);
    // This process opened the ledger before they wrote: it adds to theirs, and shows all of it.
    box.event("compaction.waiting");
    expect(new Store(box.data).days[day]?.["sypi"]?.compactions).toBe(1);
    expect(counted(new Store(box.data))).toEqual([100, 100]);
    expect(counted(box.store)).toEqual([100, 100]);
  } finally {
    for (const child of children) child.kill("SIGKILL");
    box.remove();
  }
});
