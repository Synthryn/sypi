/**
 * boundary.spec — enforces the ticket's HARD BOUNDARY: `driver.ts` and
 * `mock-model.ts` (the extractable terminal-automation kit) import ZERO project
 * code. Any relative import would tie the kit to jardopi and block extraction to
 * its own repo, so this guard fails the tier the moment one appears.
 *
 * The project-wide `scripts/check-boundaries.ts` only scans `extensions/`+`core/`;
 * this covers the new test kit instead, running with the mock tier.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const KIT_FILES = ["driver.ts", "mock-model.ts"] as const;

const IMPORT_SPECIFIER = /(?:from|import)\s*["']([^"']+)["']/gu;

/** Every module specifier the file imports from (static + dynamic + side-effect). */
function importSpecifiers(source: string): string[] {
  const specs: string[] = [];
  for (const match of source.matchAll(IMPORT_SPECIFIER)) {
    const spec = match[1];
    if (spec !== undefined) specs.push(spec);
  }
  return specs;
}

describe("extraction boundary — driver kit imports no project code", () => {
  for (const file of KIT_FILES) {
    test(`${file} imports only node builtins and npm packages`, () => {
      const source = readFileSync(join(HERE, file), "utf8");
      const specifiers = importSpecifiers(source);
      expect(specifiers.length).toBeGreaterThan(0);
      for (const spec of specifiers) {
        // A relative/absolute specifier would reach into the project tree.
        expect(spec.startsWith("."), `${file} imports relative "${spec}"`).toBe(false);
        expect(spec.startsWith("/"), `${file} imports absolute "${spec}"`).toBe(false);
        // No jardopi identifier may appear in any specifier.
        expect(spec.includes("jardopi"), `${file} imports jardopi "${spec}"`).toBe(false);
        expect(spec.includes("core/"), `${file} imports core "${spec}"`).toBe(false);
      }
    });
  }
});
