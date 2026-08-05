import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withStampedLock } from "../src/core/stamped-lock.ts";

let home: string;
let lock: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sypi-lock-"));
  lock = join(home, "target.lock");
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("stamped mkdir lock", () => {
  it("runs the body under the lock and releases it", () => {
    const result = withStampedLock(lock, () => {
      expect(existsSync(lock)).toBe(true);
      expect(readFileSync(join(lock, "owner"), "utf8")).toContain(`${process.pid}.`);
      return "done";
    });

    expect(result).toEqual({ held: true, value: "done" });
    expect(existsSync(lock)).toBe(false);
  });

  it("refuses a symlinked lock instead of stamping through it", () => {
    const elsewhere = join(home, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, lock);
    let ran = false;

    const result = withStampedLock(lock, () => {
      ran = true;
    });

    expect(result).toEqual({ held: false, reason: "unsafe" });
    expect(ran).toBe(false);
    // The stamp must not have been written through the link.
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it("creates the lock owner-only", () => {
    let mode: number | undefined;
    withStampedLock(lock, () => {
      mode = lstatSync(lock).mode & 0o777;
    });

    // umask can only clear bits, so an explicit 0o700 is checked as "nothing
    // for group or other" rather than an exact mode.
    expect(mode === undefined ? undefined : mode & 0o077).toBe(0);
  });

  it("never steals a lock held by someone else", () => {
    mkdirSync(lock);
    let ran = false;

    const result = withStampedLock(
      lock,
      () => {
        ran = true;
      },
      { waitMs: 0 },
    );

    expect(result.held).toBe(false);
    expect(result.held === false && result.reason).toBe("contended");
    expect(ran).toBe(false);
    expect(existsSync(lock)).toBe(true);
  });

  it("returns rather than throws when the lock cannot be taken", () => {
    mkdirSync(lock);

    expect(() =>
      withStampedLock(lock, () => "unreachable", {
        waitMs: 0,
      }),
    ).not.toThrow();
  });

  it("abandons the attempt when the guard refuses", () => {
    const result = withStampedLock(lock, () => "unreachable", { guard: () => false });

    expect(result).toEqual({ held: false, reason: "contended" });
    expect(existsSync(lock)).toBe(false);
  });

  it("does not remove a replacement lock during cleanup", () => {
    const stamp = join(lock, "owner");

    // External recovery removes this holder's lock and a second holder takes
    // its own. Inode numbers and timestamps cannot tell the replacement apart
    // (ext4 recycles both), so cleanup must go by the stamp inside the lock.
    const result = withStampedLock(lock, () => {
      rmSync(lock, { recursive: true });
      mkdirSync(lock);
      writeFileSync(stamp, "another-holder");
      return "done";
    });

    expect(result).toEqual({ held: true, value: "done" });
    expect(existsSync(lock)).toBe(true);
    expect(readFileSync(stamp, "utf8")).toBe("another-holder");
  });

  it("propagates a throw from the body after releasing the lock", () => {
    expect(() =>
      withStampedLock(lock, () => {
        throw new Error("body failed");
      }),
    ).toThrow("body failed");
    expect(existsSync(lock)).toBe(false);
  });
});
