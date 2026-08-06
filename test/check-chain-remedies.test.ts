/**
 * The remedy law for the check chain.
 *
 * The runtime enforcement roster (enforcement-gates.ts) already carries a
 * remedy contract, checked by enforcement-gates.test.ts. The scripts that run
 * under `npm run check` are a second, separate gate surface: a check that
 * fails with a bare "something is wrong" leaves the user guessing what to do.
 * This test holds every project-owned gate script in the chain to the same
 * contract — each failure must hand the user a verbatim, actionable
 * instruction — and refuses to let the chain grow a gate that skips the
 * roster.
 *
 * Tool-default gates (tsc, oxlint, oxfmt) are exempt: their own output
 * already names the file, the rule, and the fix. The test-suites stage
 * (check:tests) is exempt because its gates are the assertion messages of
 * the suites themselves.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

interface GateRemedy {
  /** The npm script name that runs the gate. */
  readonly id: string;
  /** The file that prints the failure messages. */
  readonly source: string;
  /** Remedy fragments that must appear verbatim in the failure output. */
  readonly remedies: readonly string[];
}

/**
 * One registered entry per project-owned gate in the chain. A remedy is the
 * imperative a user can act on; the fragment must appear verbatim in the
 * source so a reworded or stripped message breaks this test.
 */
const CHAIN_GATES: readonly GateRemedy[] = [
  {
    id: "build-packages",
    source: "scripts/build-packages.mjs",
    remedies: ["restore the missing input", "fix the environment error", "fix the build error in"],
  },
  {
    id: "check-extensions-fresh",
    source: "scripts/check-extensions-fresh.mjs",
    remedies: [
      "restore it from git",
      "fix the import to name an existing file",
      "remove the entry from files or create the file",
      "fix the reported problem",
      "restore the extension tiers",
      "restore the packages' build scripts",
      "fix the build error in",
    ],
  },
  {
    id: "boundaries",
    source: "scripts/check-boundaries.ts",
    remedies: [
      "use @synthryn/sypi-coding-agent/extension-api",
      "split it; do not add a ceiling",
      "split it instead",
      "remove it after the file is below the limit",
      "remove it",
      "use the opaque host capability",
      "move the import target inside the package directory",
    ],
  },
  {
    id: "commands",
    source: "tooling/commands/scan.ts",
    remedies: [
      "make the cut or change the verdict",
      "delete the entry",
      "set aliasOf to the name of the command it points at",
      "point aliasOf at a live command",
      "record b1, b2, b3, and b4 per docs/command-bar.md",
      "set both fields so the retirement stays scheduled",
      "register the tool or delete the registry entry",
      "merge them into one tool with a discriminated op",
      "record the tool in the registry",
      "add a dynamic entry for that surface",
      "add the computed registerTool site or drop the dynamic declaration",
      "append a budget.raises entry",
      "lower the command budget or fill an existing slot",
      "keep one entry and delete the duplicate",
    ],
  },
  {
    id: "spec:check",
    source: "scripts/check-spec.ts",
    remedies: [
      "git fetch --tags --unshallow",
      "set RELEASE_TAGGED to true",
      "set specSet to",
      "set extensionApi to",
      "update the mirror in",
    ],
  },
  {
    id: "profile:readers",
    source: "tooling/profile-reader-gate.ts",
    remedies: ["remove it from the schema or read it through a typed reader"],
  },
  {
    id: "package-gate-policy",
    source: "tooling/package-gate-policy.ts",
    remedies: [
      "remove the exclusions from packages/UPSTREAM.md",
      "record every package as gate-covered in packages/UPSTREAM.md",
      "remove the package-root ignore",
    ],
  },
  {
    id: "color-literals",
    source: "packages/extensions/core/sypi-theme/literals.ts",
    remedies: [
      "move it into a theme file or this domain's own data",
      "replace it with a theme colour from sypi-theme",
    ],
  },
];

/**
 * Chain members whose output is the tool's own actionable diagnostics
 * (file, rule, and fix in the message) rather than a project gate message.
 */
const TOOL_DEFAULT_GATES: ReadonlySet<string> = new Set([
  "typecheck",
  "typecheck:packages",
  "lint",
  "format:check",
]);

/** An imperative a remedy must contain to count as an instruction. */
const REMEDY_VERB =
  /\b(?:run|restore|fix|remove|split|use|set|update|delete|register|record|merge|move|point|append|lower|fill|create|add|rebuild|reinstall|install|fetch|keep|change|answer|repair|replace|raise|clear|write|rerun|bump|align|make|name|do)\b/iu;

function read(file: string): string {
  return readFileSync(join(ROOT, file), "utf8");
}

describe("check-chain remedy law", () => {
  it("keeps one registered gate per project-owned script in the static chain", () => {
    const scripts: unknown = JSON.parse(read("package.json")).scripts;
    if (scripts === null || typeof scripts !== "object") {
      throw new Error("package.json declares no scripts");
    }
    const staticLine = (scripts as Record<string, unknown>)["check:static"];
    if (typeof staticLine !== "string" || !staticLine.includes("run-parallel.mjs")) {
      throw new Error("check:static no longer runs via run-parallel.mjs");
    }
    const tokens = staticLine
      .slice(staticLine.indexOf("run-parallel.mjs") + "run-parallel.mjs".length)
      .trim()
      .split(/\s+/u)
      .filter((token) => token.length > 0);

    expect(tokens.length).toBeGreaterThanOrEqual(CHAIN_GATES.length);
    // The two named steps sit beside check:static in `npm run check`, not
    // inside it; the static tokens cover the other registered gates only.
    const namedSteps = new Map([
      ["build-packages", "build:packages"],
      ["check-extensions-fresh", "check:extensions"],
    ]);
    const staticRegistered = CHAIN_GATES.map((gate) => gate.id).filter((id) => !namedSteps.has(id));
    const chained = tokens.filter((token) => !TOOL_DEFAULT_GATES.has(token));
    expect(chained.toSorted()).toEqual(staticRegistered.toSorted());
    for (const [id, script] of namedSteps) {
      expect(
        CHAIN_GATES.some((gate) => gate.id === id),
        `${id} dropped from the roster`,
      ).toBe(true);
      expect(
        (scripts as Record<string, unknown>)[script],
        `npm run check no longer invokes ${script}`,
      ).toBeTypeOf("string");
    }
  });

  it("keeps every registered gate's source on disk", () => {
    for (const gate of CHAIN_GATES) {
      expect(
        existsSync(join(ROOT, gate.source)),
        `${gate.id} points at a missing source: ${gate.source}`,
      ).toBe(true);
    }
  });

  it.each(
    CHAIN_GATES.flatMap((gate) =>
      gate.remedies.map((remedy) => [gate.id, gate.source, remedy] as const),
    ),
  )("%s prints the remedy %j verbatim", (id, source, remedy) => {
    expect(
      read(source),
      `${id} no longer says "${remedy}". Restore the remedy text, or drop the fragment from the roster.`,
    ).toContain(remedy);
  });

  it("keeps every remedy an instruction, not a restatement of the refusal", () => {
    for (const gate of CHAIN_GATES) {
      for (const remedy of gate.remedies) {
        expect(
          remedy.trim().length,
          `${gate.id}: "${remedy}" is too short to be an instruction`,
        ).toBeGreaterThan(5);
        expect(
          remedy,
          `${gate.id}: "${remedy}" restates the failure instead of commanding a fix`,
        ).toMatch(REMEDY_VERB);
      }
    }
  });

  it("keeps the tool-default exemption exactly the four tool wrappers", () => {
    expect(TOOL_DEFAULT_GATES).toEqual(
      new Set(["typecheck", "typecheck:packages", "lint", "format:check"]),
    );
  });
});
