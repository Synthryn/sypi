/**
 * Manifest/stub parity for the gate-before-import layer (T-304).
 *
 * Invariants: every `pi.extensions` manifest entry is an `entry.ts` stub, every
 * stub gates its own folder name and lazily imports its sibling `index.ts`, and
 * every shipped extension folder (one that has an `index.ts`) is in the
 * manifest exactly once. A drifted name here would gate the wrong extension.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function manifestEntries(): string[] {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
    pi?: { extensions?: string[] };
  };
  return pkg.pi?.extensions ?? [];
}

describe("entry stubs (T-304)", () => {
  const entries = manifestEntries();

  it("every manifest entry is an entry.ts stub gating its own extension", () => {
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      const match = /^extensions\/([^/]+)\/entry\.ts$/.exec(entry);
      expect(match, `manifest entry is not an entry stub: ${entry}`).not.toBeNull();
      const name = match?.[1] ?? "";
      const stubPath = join(ROOT, entry);
      expect(existsSync(stubPath), `missing stub: ${entry}`).toBe(true);
      const stub = readFileSync(stubPath, "utf8");
      expect(stub, `${entry} gates the wrong name`).toContain(`lazyExtension(pi, "${name}"`);
      expect(stub, `${entry} must lazily import ./index.ts`).toContain('import("./index.ts")');
      expect(existsSync(join(ROOT, "extensions", name, "index.ts"))).toBe(true);
    }
  });

  it("every extension folder with an index.ts is in the manifest exactly once", () => {
    const dir = join(ROOT, "extensions");
    const shipped = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, "index.ts")))
      .map((e) => `extensions/${e.name}/entry.ts`)
      .toSorted();
    expect([...entries].toSorted()).toEqual(shipped);
    expect(new Set(entries).size).toBe(entries.length);
  });
});
