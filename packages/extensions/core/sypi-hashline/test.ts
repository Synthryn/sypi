import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../../test/harness.ts";
import hashlineExtension from "./index.js";

let harness: Harness;

beforeEach(() => {
  harness = createHarness();
});

afterEach(() => {
  harness.cleanup();
});

describe("sypi-hashline", () => {
  it("uses host trust for mutations while retaining anchor reads", async () => {
    const file = join(harness.home, "fixture.ts");
    writeFileSync(file, "alpha\n", "utf8");
    await harness.load(hashlineExtension);

    const anchors = await harness.callTool("edit", { op: "anchors", path: "fixture.ts" });
    const anchor = anchors.content[0]?.text?.slice(0, 8);
    if (anchor === undefined) throw new Error("hashline did not return an anchor");

    harness.projectTrusted = false;
    const refused = await harness.callTool("edit", {
      op: "replace",
      path: "fixture.ts",
      anchor,
      text: "blocked",
    });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.content).toContainEqual({
      type: "text",
      text: "hashline: edit requires a trusted project - trust it, then retry",
    });
    expect(readFileSync(file, "utf8")).toBe("alpha\n");

    harness.projectTrusted = true;
    const written = await harness.callTool("edit", {
      op: "replace",
      path: "fixture.ts",
      anchor,
      text: "changed",
    });
    expect(written.isError).not.toBe(true);
    expect(readFileSync(file, "utf8")).toBe("changed\n");
  });
});
