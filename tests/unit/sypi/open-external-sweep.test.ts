import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { sweepOpenerFolders } from "../../../apps/sypi/src/open-external.ts";

it("removes opener folders left for a day, and nothing else", async () => {
  const root = await mkdtemp(join(tmpdir(), "sweep-test-"));
  try {
    const now = Date.now();
    const old = new Date(now - 25 * 60 * 60 * 1000);
    for (const name of ["sypi-open-old", "sypi-open-new", "other-old"]) {
      await mkdir(join(root, name));
      await writeFile(join(root, name, "copy.png"), "x");
    }
    for (const name of ["sypi-open-old", "other-old"]) await utimes(join(root, name), old, old);

    await sweepOpenerFolders(root, now);

    expect((await readdir(root)).toSorted()).toEqual(["other-old", "sypi-open-new"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
