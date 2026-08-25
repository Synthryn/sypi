/**
 * api-surface drift test — the coding-agent extension API barrel must stay a
 * fully resolvable, documented surface.
 *
 * Runs the static walk from scripts/api-surface.ts over the current tree:
 * every barrel export must resolve to a real source declaration, the export
 * count must stay at or above a pinned floor, and JSDoc coverage must stay at
 * or above a pinned fraction. Floors sit below the measured values (827
 * exports, 98.4% coverage, 0 dangling) so additive-only barrel work — new
 * modules, new exports — never trips the gate; a real removal or a coverage
 * slip still fails.
 */
import { describe, expect, it } from "vitest";
import { walkApiSurface } from "../../../scripts/api-surface.ts";

const EXPORT_FLOOR = 800;
const DOC_COVERAGE_FLOOR = 0.95;
const CORE_MODULES = [
  "version",
  "registration",
  "hooks",
  "ui",
  "auth",
  "config",
  "state",
  "security",
  "sandbox",
  "cheap-query",
  "subagents",
  "skills",
  "settings",
  "misc",
] as const;

describe("extension-api surface drift", () => {
  it("resolves every barrel export to a source declaration", () => {
    const surface = walkApiSurface();
    expect(surface.unresolved).toEqual([]);
  });

  it("keeps the export count at or above the pinned floor", () => {
    const surface = walkApiSurface();
    expect(surface.total).toBeGreaterThanOrEqual(EXPORT_FLOOR);
  });

  it("keeps JSDoc coverage at or above the pinned floor", () => {
    const surface = walkApiSurface();
    expect(surface.coverage).toBeGreaterThanOrEqual(DOC_COVERAGE_FLOOR);
  });

  it("keeps the canonical module groups re-exported", () => {
    const surface = walkApiSurface();
    const names = new Set(surface.modules.map((module) => module.name));
    for (const module of CORE_MODULES) {
      expect(names).toContain(module);
    }
  });

  it("reports coherent per-export metadata", () => {
    const surface = walkApiSurface();
    expect(surface.total).toBe(
      surface.modules.reduce((sum, module) => sum + module.exports.length, 0),
    );
    for (const module of surface.modules) {
      for (const exp of module.exports) {
        expect(exp.name).not.toBe("");
        expect(exp.sourceFile).not.toBe("");
        expect(exp.sourceLine).toBeGreaterThan(0);
        expect(exp.declarationName).not.toBe("");
      }
    }
  });
});
