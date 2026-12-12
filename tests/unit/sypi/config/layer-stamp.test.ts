import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LayerStamp } from "../../../../apps/sypi/src/config/files.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("the layer stamp", () => {
  it("sees a file added in the same clock tick as the folder's last change", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-stamp-"));
    roots.push(root);
    const folder = join(root, "work", ".sypi");
    mkdirSync(folder, { recursive: true });
    const stamps = new LayerStamp();
    const places = { home: join(root, "home"), workspace: join(root, "work") };
    // A clock with whole-second ticks: the folder's change and the file added after it share one.
    const tick = Math.floor(Date.now() / 1000);
    utimesSync(folder, tick, tick);
    const before = stamps.stamp(places);
    writeFileSync(join(folder, "added.toml"), "[labels]\ntitle = 'Added'\n");
    utimesSync(folder, tick, tick);
    const after = stamps.stamp(places);
    expect(after).not.toBe(before);
    expect(after).toContain("added.toml");
  });
});
