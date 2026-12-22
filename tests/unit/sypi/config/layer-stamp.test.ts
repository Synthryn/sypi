import type * as Fs from "node:fs";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LayerStamp } from "../../../../apps/sypi/src/config/files.ts";

/** Every folder the stamp lists, so a test can tell a cached listing from a fresh one. */
const listed = vi.hoisted(() => ({ dirs: [] as string[] }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof Fs>();
  const readdirSync = ((path: Fs.PathLike, ...rest: unknown[]) => {
    listed.dirs.push(String(path));
    return Reflect.apply(fs.readdirSync, fs, [path, ...rest]);
  }) as typeof fs.readdirSync;
  return { ...fs, readdirSync, default: { ...fs, readdirSync } };
});

const roots: string[] = [];
/** Whole seconds, held still: whether a folder's time counts as settled must not depend on load. */
const NOW = 1_700_000_000;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 });
});
afterEach(() => {
  vi.useRealTimers();
  listed.dirs.length = 0;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A workspace with an empty project layer folder, and a stamp of its layers. */
function workspace() {
  const root = mkdtempSync(join(tmpdir(), "sypi-stamp-"));
  roots.push(root);
  const folder = join(root, "work", ".sypi");
  mkdirSync(folder, { recursive: true });
  const stamps = new LayerStamp();
  const places = { home: join(root, "home"), workspace: join(root, "work") };
  return {
    folder,
    stamp: () => stamps.stamp(places),
    listings: () => listed.dirs.filter((dir) => dir === folder).length,
  };
}

describe("the layer stamp", () => {
  it("sees a file added in the same clock tick as the folder's last change", () => {
    const { folder, stamp } = workspace();
    // A clock with whole-second ticks: the folder's change and the file added after it share one.
    utimesSync(folder, NOW, NOW);
    const before = stamp();
    writeFileSync(join(folder, "added.toml"), "[labels]\ntitle = 'Added'\n");
    utimesSync(folder, NOW, NOW);
    const after = stamp();
    expect(after).not.toBe(before);
    expect(after).toContain("added.toml");
  });

  it("sees a file added in the same tick to the workspace folder beneath a settled parent", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-stamp-"));
    roots.push(root);
    const parent = join(root, ".sypi");
    const folder = join(root, "work", ".sypi");
    mkdirSync(parent);
    mkdirSync(folder, { recursive: true });
    utimesSync(parent, NOW - 10, NOW - 10);
    utimesSync(folder, NOW, NOW);
    const stamps = new LayerStamp();
    const places = { home: join(root, "home"), workspace: join(root, "work"), parents: [parent] };
    const before = stamps.stamp(places);
    writeFileSync(join(folder, "added.toml"), "[labels]\ntitle = 'Added'\n");
    utimesSync(folder, NOW, NOW);
    const after = stamps.stamp(places);
    expect(after).not.toBe(before);
    expect(after).toContain("added.toml");
  });

  it("stops listing a folder once its time is old enough to have caught every change", () => {
    const { folder, stamp, listings } = workspace();
    utimesSync(folder, NOW - 10, NOW - 10);
    stamp();
    const first = listings();
    expect(first).toBeGreaterThan(0);
    stamp();
    stamp();
    expect(listings()).toBe(first);
  });
});
