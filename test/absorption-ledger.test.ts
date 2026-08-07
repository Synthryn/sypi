import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUTCOMES = ["target-core-seam", "optional-package", "merge-survivor", "deletion"] as const;
type Outcome = (typeof OUTCOMES)[number];

/** The one absorbed root whose package took a different name; the rest kept theirs. */
const RENAMED = new Map([["sypi-minimax-oauth", "sypi-minimax-provider"]]);

interface LedgerEntry {
  readonly formerRoot: string;
  readonly outcome: Outcome;
  readonly survivors: readonly string[];
}

interface Ledger {
  readonly origin: string;
  readonly entries: readonly LedgerEntry[];
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOutcome(value: unknown): value is Outcome {
  return OUTCOMES.some((candidate) => candidate === value);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((candidate) => typeof candidate === "string");
}

function readLedger(): Ledger {
  const parsed: unknown = JSON.parse(
    readFileSync(join(ROOT, "tooling/absorption-ledger.json"), "utf8"),
  );
  if (
    !isRecord(parsed) ||
    parsed["schemaVersion"] !== 1 ||
    typeof parsed["origin"] !== "string" ||
    !Array.isArray(parsed["entries"])
  ) {
    throw new Error("absorption ledger has invalid top-level shape");
  }
  const entries = parsed["entries"].map((value): LedgerEntry => {
    if (!isRecord(value)) throw new Error("absorption ledger entry is not an object");
    const formerRoot = value["formerRoot"];
    const outcome = value["outcome"];
    const survivors = value["survivors"];
    if (typeof formerRoot !== "string" || !isOutcome(outcome) || !isStringArray(survivors)) {
      const label = typeof formerRoot === "string" ? formerRoot : "unknown";
      throw new Error(`absorption ledger entry is invalid: ${label}`);
    }
    return { formerRoot, outcome, survivors };
  });
  return { origin: parsed["origin"], entries };
}

function formerRootInventory(origin: string): readonly string[] {
  return execFileSync("git", ["ls-tree", "-d", "--name-only", origin], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .filter((name) => name !== "")
    .toSorted();
}

describe("root runtime absorption ledger", () => {
  const ledger = readLedger();
  const entries = ledger.entries;

  it("accounts for every directory in the immutable former-root inventory exactly once", () => {
    const names = entries.map((entry) => entry.formerRoot);
    const inventory = formerRootInventory(ledger.origin);
    expect(inventory).toHaveLength(73);
    expect(new Set(names).size).toBe(73);
    expect(names).toEqual(names.toSorted());
    expect(names).toEqual(inventory);
    expect(names.every((name) => /^sypi-[a-z0-9-]+$/u.test(name))).toBe(true);
  });

  it("uses only the four owner-approved outcomes", () => {
    const counts: Record<Outcome, number> = {
      "target-core-seam": 0,
      "optional-package": 0,
      "merge-survivor": 0,
      deletion: 0,
    };
    for (const entry of entries) counts[entry.outcome] += 1;
    expect(counts).toEqual({
      "target-core-seam": 24,
      "optional-package": 34,
      "merge-survivor": 12,
      deletion: 3,
    });
  });

  // A path that no longer resolves records nothing: the ledger's whole claim is
  // that the behaviour of each former root is still somewhere on disk.
  it("names survivors that exist", () => {
    for (const entry of entries) {
      for (const survivor of entry.survivors) {
        expect(existsSync(join(ROOT, survivor)), `${entry.formerRoot} -> ${survivor}`).toBe(true);
      }
    }
  });

  it("routes every survivor out of the workspace runtime roots", () => {
    expect(entries.filter((entry) => entry.outcome === "deletion")).toEqual([
      {
        formerRoot: "sypi-anthropic-billing",
        outcome: "deletion",
        survivors: [],
      },
      {
        formerRoot: "sypi-debug",
        outcome: "deletion",
        survivors: [],
      },
      {
        formerRoot: "sypi-diagnostics",
        outcome: "deletion",
        survivors: [],
      },
    ]);
    const survivors = entries.filter((entry) => entry.outcome !== "deletion");
    for (const entry of survivors) {
      expect(entry.survivors.length, entry.formerRoot).toBeGreaterThan(0);
      expect(
        entry.survivors.every(
          (path) => path.startsWith("packages/") && !path.startsWith("packages/extensions/../"),
        ),
        entry.formerRoot,
      ).toBe(true);
    }
    expect(
      entries
        .filter((entry) => entry.outcome === "optional-package")
        .every(
          (entry) =>
            entry.survivors.length === 1 &&
            /^packages\/extensions\/(?:core|optional)\//u.test(entry.survivors[0] ?? "") &&
            (entry.survivors[0] ?? "").endsWith(
              `/${RENAMED.get(entry.formerRoot) ?? entry.formerRoot}`,
            ),
        ),
    ).toBe(true);
    expect(
      entries
        .filter((entry) => entry.outcome === "target-core-seam")
        .every((entry) =>
          entry.survivors.every((path) => path.startsWith("packages/coding-agent/")),
        ),
    ).toBe(true);
  });
});
