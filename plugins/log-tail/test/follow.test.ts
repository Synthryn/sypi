import { appendFileSync, renameSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { FileFollower, readEnd } from "../src/follow.ts";
import { cleanup, project, until } from "./helpers.ts";

// File events can take a while on a busy machine.
vi.setConfig({ testTimeout: 20000 });
afterEach(cleanup);

async function follow(path: string, initial = 2) {
  const lines: string[] = [];
  const notes: string[] = [];
  const follower = new FileFollower(
    path,
    { line: (text) => void lines.push(text), note: (text) => void notes.push(text) },
    50,
  );
  await follower.start(initial);
  return { follower, lines, notes };
}

/** Timers and file pollers that keep the process busy. */
const idle = () =>
  process.getActiveResourcesInfo().filter((kind) => kind === "Timeout" || kind === "StatWatcher")
    .length;

it("starts from the last lines, then reads appended bytes and joins a line written in two parts", async () => {
  const root = project({ "a.log": "one\ntwo\nthree\n" });
  const path = join(root, "a.log");
  const { follower, lines } = await follow(path);
  expect(lines).toEqual(["two", "three"]);
  appendFileSync(path, "four\nfi");
  await until(() => lines.includes("four"));
  expect(lines).not.toContain("fi");
  appendFileSync(path, "ve\n");
  await until(() => lines.includes("five"));
  follower.stop();
});

it("a rotated file is finished, then the new one is read from its start", async () => {
  const root = project({ "a.log": "one\n" });
  const path = join(root, "a.log");
  const { follower, lines, notes } = await follow(path);
  appendFileSync(path, "last of the old\n");
  renameSync(path, `${path}.1`);
  writeFileSync(path, "first of the new\nsecond of the new\n");
  await until(() => lines.includes("second of the new"));
  expect(lines.slice(-3)).toEqual(["last of the old", "first of the new", "second of the new"]);
  expect(notes.join(" ")).toContain("replaced");
  appendFileSync(path, "still following\n");
  await until(() => lines.includes("still following"));
  follower.stop();
});

it("a file deleted and created again is followed from its start", async () => {
  const root = project({ "a.log": "one\n" });
  const path = join(root, "a.log");
  const { follower, lines } = await follow(path);
  rmSync(path);
  await sleep(100);
  writeFileSync(path, "reborn\n");
  await until(() => lines.includes("reborn"));
  expect(lines).toEqual(["one", "reborn"]);
  follower.stop();
});

it("a truncated file is read again from its start", async () => {
  const root = project({ "a.log": "aaaa\nbbbb\ncccc\n" });
  const path = join(root, "a.log");
  const { follower, lines, notes } = await follow(path);
  truncateSync(path, 0);
  appendFileSync(path, "d\n");
  await until(() => lines.includes("d"));
  expect(notes.join(" ")).toContain("truncated");
  appendFileSync(path, "e\n");
  await until(() => lines.includes("e"));
  follower.stop();
});

it("following is event driven: no timer is left running, and a stopped follower reads nothing more", async () => {
  const root = project({ "a.log": "one\n" });
  const path = join(root, "a.log");
  const before = idle();
  const { follower, lines } = await follow(path);
  await sleep(150);
  expect(idle()).toBeLessThanOrEqual(before);
  follower.stop();
  appendFileSync(path, "after stop\n");
  await sleep(150);
  expect(lines).not.toContain("after stop");
});

it("readEnd returns the complete lines of the end of a large file and says it cut", async () => {
  const root = project({
    "big.log": Array.from({ length: 500 }, (_, at) => `line ${at}`).join("\n"),
  });
  const { lines, truncated } = await readEnd(join(root, "big.log"), 200);
  expect(truncated).toBe(true);
  expect(lines.at(-1)).toBe("line 499");
  expect(lines.length).toBeGreaterThan(5);
  expect(lines.every((line) => /^line \d+$/u.test(line))).toBe(true);
});
