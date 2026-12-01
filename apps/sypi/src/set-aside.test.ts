import type * as NodeFs from "node:fs";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { setAside } from "./set-aside.ts";

const race = vi.hoisted(() => ({ afterTake: undefined as (() => void) | undefined }));

// Runs `afterTake` once the damaged bytes have been copied or linked to their final name, which
// is where another process could write a new good file to the original path.
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof NodeFs>();
  const hooked =
    <A extends unknown[], R>(operation: (...args: A) => R) =>
    (...args: A): R => {
      const result = operation(...args);
      const hook = race.afterTake;
      race.afterTake = undefined;
      hook?.();
      return result;
    };
  return {
    ...fs,
    linkSync: hooked(fs.linkSync),
    copyFileSync: hooked(fs.copyFileSync),
  };
});

const roots: string[] = [];
afterEach(() => {
  race.afterTake = undefined;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function folder(): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-set-aside-"));
  roots.push(root);
  return root;
}

it("keeps the damaged bytes and removes the file", () => {
  const file = join(folder(), "ledger.json");
  writeFileSync(file, "damaged");
  const aside = setAside(file);
  expect(existsSync(file)).toBe(false);
  expect(readFileSync(aside, "utf8")).toBe("damaged");
  expect(readdirSync(join(file, ".."))).toEqual([aside.slice(aside.lastIndexOf("/") + 1)]);
});

it("never replaces a copy set aside earlier in the same millisecond", () => {
  const file = join(folder(), "ledger.json");
  vi.spyOn(Date, "now").mockReturnValue(1000);
  try {
    writeFileSync(file, "first");
    const first = setAside(file);
    writeFileSync(file, "second");
    const second = setAside(file);
    expect(second).not.toBe(first);
    expect(readFileSync(first, "utf8")).toBe("first");
    expect(readFileSync(second, "utf8")).toBe("second");
  } finally {
    vi.restoreAllMocks();
  }
});

it("leaves a good file another process wrote while the damaged one was being set aside", () => {
  const file = join(folder(), "ledger.json");
  writeFileSync(file, "damaged");
  race.afterTake = () => writeFileSync(file, "good");
  const aside = setAside(file);
  expect(readFileSync(file, "utf8")).toBe("good");
  expect(readFileSync(aside, "utf8")).toBe("damaged");
});
