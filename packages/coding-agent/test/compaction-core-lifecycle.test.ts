import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./suite/harness.ts";

describe("core compaction lifecycle", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("seeds compaction rules without any extension", async () => {
    harness = await createHarness();
    await harness.session.bindExtensions({});

    const path = join(harness.tempDir, "compaction.json");
    expect(existsSync(path)).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ rules: [] });
    expect(harness.session.extensionRunner.getExtensionPaths()).toEqual([]);
  });
});
