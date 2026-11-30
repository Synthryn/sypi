import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { Store } from "../src/store.ts";

it("returns recorded installs, and sets aside a registry file that is not one", () => {
  const directory = mkdtempSync(join(tmpdir(), "sypi-skills-"));
  try {
    const file = join(directory, "installed.json");
    const install = { name: "review", source: "drafted", digest: "d", installedAt: "t" };
    writeFileSync(file, JSON.stringify({ version: 1, skills: { "/skills": { review: install } } }));
    expect(new Store(directory).record("/skills", "review")).toEqual(install);

    writeFileSync(
      file,
      JSON.stringify({ version: 1, skills: { "/skills": { review: { name: 1 } } } }),
    );
    expect(new Store(directory).record("/skills", "review")).toBeUndefined();
    expect(readdirSync(directory).some((name) => name.startsWith("installed.json.bad-"))).toBe(
      true,
    );
    expect(existsSync(file)).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
