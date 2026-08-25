import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gateAllows } from "@synthryn/sypi-coding-agent/extension-api";
import { describe, expect, it } from "vitest";
import { createHarness, testStatePath, writeTestProfile } from "../../../../test/harness.ts";
import { gateNamesFor } from "./catalog.ts";

function writeProjectProfile(cwd: string, body: unknown): void {
  const dir = join(cwd, ".sypi");
  mkdirSync(dir);
  writeFileSync(join(dir, "profile.json"), JSON.stringify(body));
}

function writeLocalExtension(root: string): string {
  const dir = join(root, "sypi-swagger");
  mkdirSync(dir);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({
      name: "sypi-swagger",
      sypi: { extensionApi: ">=0.2", extensions: ["index.ts"] },
    }),
  );
  return dir;
}

describe("sypi-ext trusted profile resolution", () => {
  it("uses a project extension gate only after trust", () => {
    const h = createHarness();
    const localExtension = writeLocalExtension(h.cwd);
    writeFileSync(testStatePath("settings.json"), JSON.stringify({ packages: [localExtension] }));
    writeTestProfile({ name: "personal", extensions: { enabled: ["sypi-swagger"] } });
    writeProjectProfile(h.cwd, { extensions: { enabled: [] } });

    expect(gateNamesFor(localExtension, h.cwd, true)).toEqual(["sypi-swagger"]);
    // The user profile whitelists it. The project profile's empty whitelist is
    // an untrusted repo asking to disable an extension, and only counts once
    // the project has been trusted.
    expect(gateAllows("sypi-swagger", { cwd: h.cwd })).toBe(true);
    expect(gateAllows("sypi-swagger", { cwd: h.cwd, projectTrusted: true })).toBe(false);
  });
});
