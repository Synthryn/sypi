/**
 * Exercises the collision scan against synthetic temp directories only -
 * never the repository's own `tasks/`, which is gitignored project-management
 * state and not guaranteed to exist in every checkout.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatScanResult, scanForIdCollisions } from "./check-ids.ts";

describe("scanForIdCollisions", () => {
  let root: string;
  let live: string;
  let archive: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sypi-check-ids-"));
    live = join(root, "tasks");
    archive = join(live, "archive");
    mkdirSync(archive, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("reports no collisions when every id is unique across both directories", () => {
    writeFileSync(join(live, "T-1.md"), "one");
    writeFileSync(join(archive, "T-2.md"), "two");
    const result = scanForIdCollisions([live, archive]);
    expect(result.collisions).toEqual([]);
    expect(result.filesScanned).toBe(2);
  });

  it("classifies T-156 and T-157 - the pair that surfaced this check - as known", () => {
    writeFileSync(join(live, "T-156.md"), "live: benchmark reproducibility");
    writeFileSync(join(archive, "T-156.md"), "archived: subagent heartbeat");
    writeFileSync(join(live, "T-157.md"), "live: benchmark confidence bounds");
    writeFileSync(join(archive, "T-157.md"), "archived: editor loop-index reset");
    const { collisions } = scanForIdCollisions([live, archive]);
    expect(collisions.map((c) => ({ id: c.id, status: c.status }))).toEqual([
      { id: "T-156", status: "known" },
      { id: "T-157", status: "known" },
    ]);
  });

  it("classifies a same-shaped collision above the restart band as new", () => {
    writeFileSync(join(live, "T-5.md"), "live copy");
    writeFileSync(join(archive, "T-5.md"), "archived copy");
    const { collisions } = scanForIdCollisions([live, archive], 4);
    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toMatchObject({ id: "T-5", status: "new" });
    expect(collisions[0]?.paths).toEqual(
      [join(archive, "T-5.md"), join(live, "T-5.md")].toSorted(),
    );
  });

  it("classifies a collision with a third file as new even inside the band", () => {
    const nested = join(archive, "nested-namespace");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(live, "T-5.md"), "live copy");
    writeFileSync(join(archive, "T-5.md"), "archived copy");
    writeFileSync(join(nested, "T-5.md"), "a third copy, if it were scanned");
    const { collisions } = scanForIdCollisions([live, archive, nested], 100);
    expect(collisions).toHaveLength(1);
    expect(collisions[0]).toMatchObject({ id: "T-5", status: "new" });
    expect(collisions[0]?.paths).toHaveLength(3);
  });

  it("names both colliding paths of a new collision in the formatted report", () => {
    writeFileSync(join(live, "T-6.md"), "live copy");
    writeFileSync(join(archive, "T-6.md"), "archived copy");
    const report = formatScanResult(scanForIdCollisions([live, archive], 0));
    expect(report).toContain(join(live, "T-6.md"));
    expect(report).toContain(join(archive, "T-6.md"));
  });

  it("skips a directory that does not exist rather than throwing", () => {
    rmSync(archive, { recursive: true, force: true });
    writeFileSync(join(live, "T-7.md"), "only copy");
    expect(() => scanForIdCollisions([live, archive])).not.toThrow();
    expect(scanForIdCollisions([live, archive]).collisions).toEqual([]);
  });

  it("does not confuse ids that only share a numeric prefix", () => {
    writeFileSync(join(live, "T-9.md"), "short id");
    writeFileSync(join(archive, "T-90.md"), "different id");
    expect(scanForIdCollisions([live, archive]).collisions).toEqual([]);
  });

  it("never walks into a nested subdirectory such as archive/nested", () => {
    const nested = join(archive, "nested");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(nested, "T-315.md"), "a stray completion note, not a ticket");
    const result = scanForIdCollisions([live, archive]);
    expect(result.filesScanned).toBe(0);
    expect(result.collisions).toEqual([]);
  });
});
