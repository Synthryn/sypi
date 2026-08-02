import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeProfile } from "../../core/profile.ts";
import { settingsPath } from "../../core/paths.ts";
import { createHarness } from "../../test/harness.ts";
import { gatedOffInstalls } from "./catalog.ts";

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
    writeFileSync(settingsPath(), JSON.stringify({ packages: [localExtension] }));
    writeProfile({ name: "personal", extensions: { enabled: ["sypi-swagger"] } });
    writeProjectProfile(h.cwd, { extensions: { enabled: [] } });

    expect(gatedOffInstalls(h.cwd).names).toEqual([]);
    expect(gatedOffInstalls(h.cwd, true).names).toEqual(["sypi-swagger"]);
  });
});
