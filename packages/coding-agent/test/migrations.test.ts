import { describe, expect, it } from "vitest";
import { formatExtensionMigrationGuidance } from "../src/migrations.ts";

describe("extension migration guidance", () => {
  it("links terminal guidance to SyPi-owned extension documentation", () => {
    const guidance = formatExtensionMigrationGuidance();

    expect(guidance).toEqual([
      "Move your extensions to the extensions/ directory.",
      "Extension guide: https://github.com/Synthryn/sypi/blob/master/site/docs/reference/authoring-extensions.md",
    ]);
    expect(guidance.join("\n")).not.toMatch(/(?:earendil-works|pi-mono|\bpi\b)/iu);
  });
});
