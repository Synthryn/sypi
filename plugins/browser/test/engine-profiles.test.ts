import {
  mkdirSync,
  mkdtempSync,
  existsSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { sweepProfiles } from "../src/engine.ts";

it("removes the profile of an engine that was killed, keeps one that still runs or is starting", () => {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-sweep-")));
  const old = new Date(Date.now() - 3_600_000);
  const profile = (name: string, lock?: string, age = old) => {
    const directory = join(root, name);
    mkdirSync(directory);
    if (lock !== undefined) symlinkSync(lock, join(directory, "SingletonLock"));
    utimesSync(directory, age, age);
    return directory;
  };
  try {
    const killed = profile("sypi-browser-killed", "host-2147483646");
    const alive = profile("sypi-browser-alive", `host-${process.pid}`);
    const abandoned = profile("sypi-browser-abandoned");
    const starting = profile("sypi-browser-starting", undefined, new Date());
    const unrelated = profile("other-directory");
    expect(sweepProfiles(root)).toBe(2);
    expect([killed, abandoned].map(existsSync)).toEqual([false, false]);
    expect([alive, starting, unrelated].map(existsSync)).toEqual([true, true, true]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
