import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { Ledger } from "../src/ledger.ts";
import { notices, rig } from "./harness.ts";

const boxes: ReturnType<typeof rig>[] = [];
const children: ChildProcess[] = [];
const make = (...args: Parameters<typeof rig>) => {
  const box = rig(...args);
  boxes.push(box);
  return box;
};
afterEach(async () => {
  for (const child of children.splice(0))
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await once(child, "exit");
    }
  boxes.splice(0).forEach((box) => box.remove());
});

const script = fileURLToPath(new URL("ledger-process.ts", import.meta.url));
/** Another process that has opened the ledger and waits for `go`. */
async function other(box: ReturnType<typeof rig>, ...args: string[]) {
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", script, box.directory, ...args],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  children.push(child);
  const exited = once(child, "exit");
  let said = "";
  child.stdout.on("data", (bytes: Buffer) => (said += bytes.toString()));
  /** Resolves when it has written `word`; fails when it ends without. */
  const says = async (word: string) => {
    while (!said.includes(word)) {
      if (child.exitCode !== null) throw new Error(`ended with ${child.exitCode}: no "${word}"`);
      await Promise.race([once(child.stdout, "data"), exited]);
    }
  };
  await says("ready");
  return {
    go: () => child.stdin.write("\n"),
    says,
    done: async () => expect((await exited)[0]).toBe(0),
    kill: async () => {
      child.kill("SIGKILL");
      await exited;
    },
  };
}
const refused = async (box: ReturnType<typeof rig>) => {
  const out = await box.guard.hook("occ", box.request());
  return out.status === "refused" ? out.message : undefined;
};

it("adds up what several processes record at the same time", async () => {
  const box = make({ dailyLimit: 1 });
  const all = [await other(box, "record", "a", "100"), await other(box, "record", "b", "100")];
  for (const process of all) process.go();
  for (const process of all) await process.done();
  const ledger = new Ledger(box.directory);
  expect(ledger.total("2026-11-28")).toMatchObject({ n: 200, usd: 200, input: 400, output: 200 });
  expect(ledger.session("a").n).toBe(100);
  expect(ledger.session("b").n).toBe(100);
  // This process opened the ledger before they wrote it, and its limit holds for their spending.
  expect(await refused(box)).toContain("today spend limit is reached ($200.00 of $1.00)");
  expect(readdirSync(box.directory).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

it("sees a raise made in another process, and keeps it when it records", async () => {
  const box = make({ sessionLimit: 5 });
  const raiser = await other(box, "raise", "session-1");
  await box.usage({ costUsd: 5 });
  expect(await refused(box)).toContain("session spend limit is reached");
  raiser.go();
  await raiser.done();
  expect(await refused(box)).toBeUndefined();
  await box.usage({ costUsd: 1 });
  expect(new Ledger(box.directory).session("session-1")).toMatchObject({ usd: 6, raiseUsd: 5 });
});

it("keeps counting while another process holds the ledger, and is not blocked by one that was killed", async () => {
  const box = make({ sessionLimit: 5 });
  const holder = await other(box, "hold");
  holder.go();
  await holder.says("held");
  await box.usage({ costUsd: 5 });
  expect(notices(box).map((notice) => notice.text)).toContainEqual(
    expect.stringContaining("could not be saved"),
  );
  expect(await refused(box)).toContain("session spend limit is reached");
  expect(new Ledger(box.directory).session("session-1").usd).toBe(0);
  await holder.kill();
  expect(await refused(box)).toContain("session spend limit is reached");
  expect(new Ledger(box.directory).session("session-1").usd).toBe(5);
});
