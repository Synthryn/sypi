/**
 * Spec-versioning checks: manifest parsing and its audit rules, the
 * both-directions release comparison, package lockstep, and a drift guard
 * tying the committed manifest to the runtime constants. Every case runs on
 * synthetic manifests in a temp dir except the drift guard, which is the
 * point of the file.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXTENSION_API_VERSION,
  satisfiesExtensionApi,
} from "@synthryn/sypi-coding-agent/extension-api";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkReleaseBaseline,
  reachableReleaseTags,
  selectPreviousReleaseTag,
} from "../scripts/check-spec.ts";
import { PUBLISHED_PACKAGES } from "../tooling/release/published-packages.ts";
import {
  bumpBetween,
  checkPublishedPackageContract,
  checkLockstep,
  compareRelease,
  parseVersion,
  requiredBump,
  type WorkspacePackage,
} from "../tooling/spec/compare.ts";
import {
  checkCoverage,
  checkEditorialChains,
  checkHashFreshness,
  hashBytes,
  listSpecFiles,
  parseManifest,
  readManifest,
  SpecManifestError,
  type SpecManifest,
} from "../tooling/spec/manifest.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const temps: string[] = [];

afterEach(() => {
  while (temps.length > 0) {
    const dir = temps.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

/** A throwaway tree with a `spec/` holding the given file bodies. */
function specTree(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-spec-"));
  temps.push(root);
  mkdirSync(join(root, "spec"));
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(root, "spec", name), body);
  }
  return root;
}

function manifest(files: SpecManifest["files"], overrides?: Partial<SpecManifest>): SpecManifest {
  return { specSet: "0.1", extensionApi: "0.1", files, ...overrides };
}

function record(
  revision: number,
  hash: string,
  extra?: Partial<SpecManifest["files"][string]>,
): SpecManifest["files"][string] {
  return {
    revision,
    hash,
    compat: "compatible",
    status: "provisional",
    editorial: [],
    ...extra,
  };
}

const HASH_A = hashBytes("a");
const HASH_B = hashBytes("b");
const HASH_C = hashBytes("c");

describe("manifest parsing", () => {
  it("rejects a version line that is not major.minor", () => {
    expect(() => parseManifest('{"specSet":"0.1.0","extensionApi":"0.1","files":{}}')).toThrow(
      SpecManifestError,
    );
  });

  it("rejects an editorial entry with no stated reason", () => {
    const text = JSON.stringify({
      specSet: "0.1",
      extensionApi: "0.1",
      files: {
        "a.md": {
          revision: 1,
          hash: HASH_A,
          compat: "compatible",
          status: "provisional",
          editorial: [{ revision: 1, from: HASH_A, to: HASH_B, reason: "   " }],
        },
      },
    });
    expect(() => parseManifest(text)).toThrow(/reason is mandatory/u);
  });

  it("rejects a hash that is not a sha256 digest", () => {
    const text = JSON.stringify({
      specSet: "0.1",
      extensionApi: "0.1",
      files: { "a.md": { revision: 1, hash: "deadbeef", compat: "compatible", status: "stable" } },
    });
    expect(() => parseManifest(text)).toThrow(/sha256/u);
  });
});

describe("tree-local checks", () => {
  it("lists normative files and excludes the directory README", () => {
    const root = specTree({ "README.md": "docs", "a.md": "one", "b.md": "two" });
    expect(listSpecFiles(root)).toEqual(["a.md", "b.md"]);
  });

  it("flags an unrecorded file and a recorded file that vanished", () => {
    const problems = checkCoverage(manifest({ "gone.md": record(1, HASH_A) }), ["new.md"]);
    expect(problems).toHaveLength(2);
    expect(problems.map((p) => p.message).join("\n")).toMatch(/new\.md has no manifest record/u);
    expect(problems.map((p) => p.message).join("\n")).toMatch(/gone\.md but the file is missing/u);
  });

  it("flags a stale hash and passes a fresh one", () => {
    const root = specTree({ "a.md": "body" });
    const fresh = hashBytes("body");
    expect(checkHashFreshness(root, manifest({ "a.md": record(1, fresh) }), ["a.md"])).toEqual([]);
    const stale = checkHashFreshness(root, manifest({ "a.md": record(1, HASH_A) }), ["a.md"]);
    expect(stale).toHaveLength(1);
    expect(stale[0]?.message).toMatch(/stale/u);
  });
});

describe("editorial audit trail", () => {
  it("accepts a contiguous chain ending at the recorded hash", () => {
    const chain = manifest({
      "a.md": record(2, HASH_C, {
        revision: 2,
        editorial: [
          { revision: 2, from: HASH_A, to: HASH_B, reason: "typo" },
          { revision: 2, from: HASH_B, to: HASH_C, reason: "reflow" },
        ],
      }),
    });
    expect(checkEditorialChains(chain)).toEqual([]);
  });

  it("rejects a chain with a gap", () => {
    const broken = manifest({
      "a.md": record(1, HASH_C, {
        editorial: [
          { revision: 1, from: HASH_A, to: HASH_B, reason: "typo" },
          { revision: 1, from: HASH_A, to: HASH_C, reason: "another typo" },
        ],
      }),
    });
    expect(
      checkEditorialChains(broken)
        .map((p) => p.message)
        .join(),
    ).toMatch(/chain broken/u);
  });

  it("rejects a chain that does not end at the recorded hash", () => {
    const drifted = manifest({
      "a.md": record(1, HASH_C, {
        editorial: [{ revision: 1, from: HASH_A, to: HASH_B, reason: "typo" }],
      }),
    });
    expect(
      checkEditorialChains(drifted)
        .map((p) => p.message)
        .join(),
    ).toMatch(/no longer the recorded one/u);
  });

  it("ignores entries from an earlier revision", () => {
    const historic = manifest({
      "a.md": record(2, HASH_C, {
        editorial: [{ revision: 1, from: HASH_A, to: HASH_B, reason: "typo" }],
      }),
    });
    expect(checkEditorialChains(historic)).toEqual([]);
  });
});

describe("version arithmetic", () => {
  it("names the step between two versions", () => {
    expect(bumpBetween(parseVersion("0.1.0"), parseVersion("0.1.0"))).toBe("none");
    expect(bumpBetween(parseVersion("0.1.0"), parseVersion("0.1.4"))).toBe("patch");
    expect(bumpBetween(parseVersion("0.1.0"), parseVersion("0.2.0"))).toBe("minor");
    expect(bumpBetween(parseVersion("0.9.0"), parseVersion("1.0.0"))).toBe("major");
  });

  it("refuses a version that went backwards", () => {
    expect(() => bumpBetween(parseVersion("0.2.0"), parseVersion("0.1.0"))).toThrow(/backwards/u);
  });

  it("keeps release components exact beyond Number precision", () => {
    expect(() =>
      bumpBetween(parseVersion("9007199254740993.0.0"), parseVersion("9007199254740992.0.0")),
    ).toThrow(/version went backwards: 9007199254740993\.0\.0 -> 9007199254740992\.0\.0/u);
  });

  it("lets a breaking change land at a minor during 0.x but not after 1.0", () => {
    const breaking = {
      added: [],
      removed: [],
      bumped: [{ file: "a.md", from: 1, to: 2, compat: "breaking" as const }],
      silent: [],
      extensionApiChanged: false,
      extensionApiBump: "none" as const,
    };
    expect(requiredBump(breaking, 0n)).toBe("minor");
    expect(requiredBump(breaking, 1n)).toBe("major");
  });
});

describe("release comparison", () => {
  const prev = manifest({ "a.md": record(1, HASH_A) });

  it("fails a patch release that changed the spec set", () => {
    const next = manifest({ "a.md": record(2, HASH_B) });
    const out = compareRelease(prev, parseVersion("0.1.0"), next, parseVersion("0.1.1"));
    expect(out.problems).toHaveLength(1);
    expect(out.problems[0]?.message).toMatch(/immutable/u);
  });

  it("fails a minor release that changed no spec revision", () => {
    const next = manifest({ "a.md": record(1, HASH_A) }, { specSet: "0.2" });
    const out = compareRelease(prev, parseVersion("0.1.0"), next, parseVersion("0.2.0"));
    expect(out.problems.map((p) => p.message).join()).toMatch(/no spec revision changed/u);
  });

  it("accepts a minor release carrying a compatible revision bump", () => {
    const next = manifest({ "a.md": record(2, HASH_B) }, { specSet: "0.2" });
    const out = compareRelease(prev, parseVersion("0.1.0"), next, parseVersion("0.2.0"));
    expect(out.problems).toEqual([]);
    expect(out.required).toBe("minor");
  });

  it("rejects a spec revision that went backwards", () => {
    const before = manifest({ "a.md": record(2, HASH_A) });
    const next = manifest({ "a.md": record(1, HASH_B) }, { specSet: "0.2" });
    const out = compareRelease(before, parseVersion("0.1.0"), next, parseVersion("0.2.0"));
    expect(out.problems.map((p) => p.message).join()).toMatch(/revision went backwards/u);
  });

  it("requires a major once past 1.0 for a breaking revision bump", () => {
    const before = manifest({ "a.md": record(1, HASH_A) }, { specSet: "1.0" });
    const next = manifest(
      { "a.md": record(2, HASH_B, { compat: "breaking" }) },
      { specSet: "1.1" },
    );
    const out = compareRelease(before, parseVersion("1.0.0"), next, parseVersion("1.1.0"));
    expect(out.required).toBe("major");
    expect(out.problems.map((p) => p.message).join()).toMatch(/major bump is required/u);
  });

  it("forces a product bump when the extension api line moves", () => {
    const next = manifest({ "a.md": record(1, HASH_A) }, { extensionApi: "0.2" });
    const out = compareRelease(prev, parseVersion("0.1.0"), next, parseVersion("0.1.1"));
    expect(out.problems.map((p) => p.message).join()).toMatch(/coupled one way/u);
  });

  it("forces a product major bump when the extension api major moves", () => {
    const before = manifest({ "a.md": record(1, HASH_A) }, { extensionApi: "1.0" });
    const next = manifest({ "a.md": record(1, HASH_A) }, { extensionApi: "2.0", specSet: "1.1" });
    const out = compareRelease(before, parseVersion("1.0.0"), next, parseVersion("1.1.0"));
    expect(out.required).toBe("major");
    expect(out.problems.map((p) => p.message).join()).toMatch(/major bump is required/u);
  });

  it("rejects an extension api line that went backwards", () => {
    const before = manifest({ "a.md": record(1, HASH_A) }, { extensionApi: "1.1" });
    const next = manifest({ "a.md": record(2, HASH_B) }, { extensionApi: "1.0" });
    expect(() =>
      compareRelease(before, parseVersion("1.0.0"), next, parseVersion("2.0.0")),
    ).toThrow(/extension API went backwards/u);
  });

  it("does not force the extension api line when only the product moves", () => {
    const next = manifest({ "a.md": record(2, HASH_B) }, { specSet: "0.2" });
    const out = compareRelease(prev, parseVersion("0.1.0"), next, parseVersion("0.2.0"));
    expect(out.problems.map((p) => p.message).join()).not.toMatch(/coupled one way/u);
  });

  it("rejects a byte change since the last release with no revision bump and no re-lock", () => {
    const next = manifest({ "a.md": record(1, HASH_B) });
    const out = compareRelease(prev, parseVersion("0.1.0"), next, parseVersion("0.1.1"));
    expect(out.problems.map((p) => p.message).join()).toMatch(/without an editorial re-lock/u);
  });

  it("accepts the same byte change when an audited re-lock spans it", () => {
    const next = manifest({
      "a.md": record(1, HASH_B, {
        editorial: [{ revision: 1, from: HASH_A, to: HASH_B, reason: "fixed a typo" }],
      }),
    });
    const out = compareRelease(prev, parseVersion("0.1.0"), next, parseVersion("0.1.1"));
    expect(out.problems).toEqual([]);
  });

  it("rejects a re-lock chain that does not span the released hash", () => {
    const next = manifest({
      "a.md": record(1, HASH_B, {
        editorial: [{ revision: 1, from: HASH_C, to: HASH_B, reason: "fixed a typo" }],
      }),
    });
    const out = compareRelease(prev, parseVersion("0.1.0"), next, parseVersion("0.1.1"));
    expect(out.problems.map((p) => p.message).join()).toMatch(/does not span/u);
  });

  it("treats a removed spec file as breaking", () => {
    const next = manifest({}, { specSet: "1.1" });
    const before = manifest({ "a.md": record(1, HASH_A) }, { specSet: "1.0" });
    const out = compareRelease(before, parseVersion("1.0.0"), next, parseVersion("1.1.0"));
    expect(out.required).toBe("major");
  });
});

describe("previous release selection", () => {
  it("skips the current version tag only when it points at the checked-out release", () => {
    const tags = "v0.1.0\nv0.1.1\nv0.2.0\n";
    expect(selectPreviousReleaseTag(tags, "0.2.0", "v0.2.0\n")).toBe("v0.1.1");
    expect(selectPreviousReleaseTag(tags, "0.2.0", "")).toBe("v0.2.0");
  });

  it("retains an older version tag even when it shares the release commit", () => {
    const tags = "v0.1.0\nv0.2.0\n";
    expect(selectPreviousReleaseTag(tags, "0.2.0", tags)).toBe("v0.1.0");
  });

  it("sorts release tags exactly beyond Number precision", () => {
    const tags = "v9007199254740992.0.0\nv9007199254740993.0.0\n";
    expect(selectPreviousReleaseTag(tags, "9007199254740994.0.0", "")).toBe(
      "v9007199254740993.0.0",
    );
  });

  it("fails when a recorded release cannot be compared against", () => {
    const problems = checkReleaseBaseline({ kind: "absent", reason: "shallow checkout" }, true);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.scope).toBe("release-boundary");
    expect(problems[0]?.message).toMatch(/fetch the tags/u);
  });

  it("fails when a release tag exists but the baseline still says none", () => {
    const problems = checkReleaseBaseline({ kind: "found", tag: "v0.4.0" }, false);
    expect(problems.map((problem) => problem.message).join()).toMatch(
      /set RELEASE_TAGGED to true/u,
    );
  });

  it("skips the comparison only for a recorded first release", () => {
    expect(checkReleaseBaseline({ kind: "absent", reason: "no tag" }, false)).toEqual([]);
    expect(checkReleaseBaseline({ kind: "found", tag: "v0.4.0" }, true)).toEqual([]);
  });

  it("discards release tags that are not ancestors of the build", () => {
    const reachable = reachableReleaseTags(
      "v0.1.0\nv0.2.0\nv9.0.0\nnot-a-release\n",
      (tag) => tag !== "v9.0.0",
    );
    expect(selectPreviousReleaseTag(reachable, "0.3.0", "")).toBe("v0.2.0");
  });
});

function pkg(over: Partial<WorkspacePackage>): WorkspacePackage {
  return {
    path: "packages/x/package.json",
    name: "@scope/x",
    version: "0.1.0",
    isPrivate: false,
    deps: {},
    ...over,
  };
}

describe("package lockstep", () => {
  it("accepts a lockstep set with exact internal pins", () => {
    const set = [
      pkg({ name: "@scope/a", path: "packages/a/package.json" }),
      pkg({ name: "@scope/b", path: "packages/b/package.json", deps: { "@scope/a": "0.1.0" } }),
    ];
    expect(checkLockstep("0.1.0", set)).toEqual([]);
  });

  it("flags a publishable package off the product version", () => {
    const out = checkLockstep("0.2.0", [pkg({})]);
    expect(out.map((p) => p.message).join()).toMatch(/versions? in lockstep/u);
  });

  it("flags a ranged internal pin", () => {
    const set = [
      pkg({ name: "@scope/a", path: "packages/a/package.json" }),
      pkg({ name: "@scope/b", path: "packages/b/package.json", deps: { "@scope/a": "^0.1.0" } }),
    ];
    expect(
      checkLockstep("0.1.0", set)
        .map((p) => p.message)
        .join(),
    ).toMatch(/pins are exact/u);
  });

  it("ignores an external dependency range", () => {
    expect(checkLockstep("0.1.0", [pkg({ deps: { chalk: "^5.0.0" } })])).toEqual([]);
  });

  it("requires a private package to stay at 0.0.0", () => {
    const out = checkLockstep("0.1.0", [pkg({ isPrivate: true })]);
    expect(out.map((p) => p.message).join()).toMatch(/stay at 0\.0\.0/u);
  });

  it("allows private incubator packages to pin private dependencies at 0.0.0", () => {
    const set = [
      pkg({ name: "@scope/a", path: "packages/a/package.json", isPrivate: true, version: "0.0.0" }),
      pkg({
        name: "@scope/b",
        path: "packages/b/package.json",
        isPrivate: true,
        version: "0.0.0",
        deps: { "@scope/a": "0.0.0" },
      }),
    ];
    expect(checkLockstep("0.1.0", set)).toEqual([]);
  });

  it("keeps publishable packages from pinning private dependencies", () => {
    const set = [
      pkg({ name: "@scope/a", path: "packages/a/package.json", isPrivate: true, version: "0.0.0" }),
      pkg({
        name: "@scope/b",
        path: "packages/b/package.json",
        deps: { "@scope/a": "0.0.0" },
      }),
    ];
    expect(checkLockstep("0.1.0", set)).toHaveLength(1);
  });
});

describe("published package contract", () => {
  const published = [{ path: "packages/a", name: "@scope/a" }];
  const spec =
    "| Package | Entry points | Binary |\n| --- | --- | --- |\n| `@scope/a` | `.` | - |\n";

  it("accepts matching release inventory, workspace manifests, and spec table", () => {
    expect(
      checkPublishedPackageContract(
        published,
        [pkg({ path: "packages/a/package.json", name: "@scope/a" })],
        spec,
      ),
    ).toEqual([]);
  });

  it("rejects a publishable workspace package omitted from release inventory", () => {
    const extra = pkg({ name: "@scope/b", path: "packages/b/package.json" });
    const problems = checkPublishedPackageContract(
      published,
      [pkg({ path: "packages/a/package.json", name: "@scope/a" }), extra],
      spec,
    );
    expect(problems.map((problem) => problem.message).join("\n")).toMatch(
      /workspace publishable package set/u,
    );
  });

  it("rejects a spec table that omits a released package", () => {
    const problems = checkPublishedPackageContract(
      published,
      [pkg({ path: "packages/a/package.json", name: "@scope/a" })],
      "# Published packages\n",
    );
    expect(problems.map((problem) => problem.message).join("\n")).toMatch(
      /spec\/packages\.md published package table/u,
    );
  });

  it("rejects a duplicate package row in the spec table", () => {
    const problems = checkPublishedPackageContract(
      published,
      [pkg({ path: "packages/a/package.json", name: "@scope/a" })],
      `${spec}| \`@scope/a\` | \`.\` | - |\n`,
    );
    expect(problems.map((problem) => problem.message).join("\n")).toMatch(/duplicate/u);
  });

  it("makes release publishing use the verified inventory", () => {
    const workflow = readFileSync(join(ROOT, ".github", "workflows", "release.yml"), "utf8");
    expect(workflow).toContain("npx tsx scripts/release/publish-packages.ts");
  });

  it("binds public export maps to the normative package spec", () => {
    const entries: Array<readonly [string, readonly string[]]> = [];
    for (const publishedPackage of PUBLISHED_PACKAGES) {
      const packageManifest: unknown = JSON.parse(
        readFileSync(join(ROOT, publishedPackage.path, "package.json"), "utf8"),
      );
      if (
        typeof packageManifest !== "object" ||
        packageManifest === null ||
        Array.isArray(packageManifest)
      ) {
        throw new Error(`${publishedPackage.path}/package.json is not an object`);
      }
      const exportsValue: unknown = Reflect.get(packageManifest, "exports");
      const subpaths =
        typeof exportsValue === "object" && exportsValue !== null && !Array.isArray(exportsValue)
          ? Object.keys(exportsValue)
              .filter((key) => key === "." || key.startsWith("./"))
              .toSorted()
          : [];
      entries.push([publishedPackage.name, subpaths.length > 0 ? subpaths : ["."]]);
    }
    const contract = JSON.stringify(
      Object.fromEntries(entries.toSorted(([left], [right]) => left.localeCompare(right))),
    );
    const digest = createHash("sha256").update(contract).digest("hex");
    const packagesSpec = readFileSync(join(ROOT, "spec", "packages.md"), "utf8");

    expect(
      packagesSpec,
      "package exports changed without updating spec/packages.md and its manifest revision",
    ).toContain(`Public export-map SHA-256: \`sha256:${digest}\``);
    expect(packagesSpec).toMatch(
      /^\| `@synthryn\/sypi-tui`\s+\| `\.`, `\.\/components\/\*`\s+\|/mu,
    );
  });
});

describe("extension api range", () => {
  it("matches an exact line and a bare line", () => {
    expect(satisfiesExtensionApi(EXTENSION_API_VERSION, EXTENSION_API_VERSION)).toBe(true);
    expect(satisfiesExtensionApi(EXTENSION_API_VERSION, `=${EXTENSION_API_VERSION}`)).toBe(true);
  });

  it("honors bounded windows", () => {
    expect(satisfiesExtensionApi(EXTENSION_API_VERSION, ">=0.1 <2.0")).toBe(true);
    expect(satisfiesExtensionApi(EXTENSION_API_VERSION, ">=9.0")).toBe(false);
    expect(satisfiesExtensionApi(EXTENSION_API_VERSION, "<0.1")).toBe(false);
  });

  it("compares unbounded minor components without aliasing a major line", () => {
    expect(satisfiesExtensionApi(EXTENSION_API_VERSION, "=0.1000000")).toBe(false);
    expect(satisfiesExtensionApi(EXTENSION_API_VERSION, "<0.1000000")).toBe(true);
    expect(
      satisfiesExtensionApi(EXTENSION_API_VERSION, "<0.999999999999999999999999999999999999"),
    ).toBe(true);
  });

  it("refuses an empty or malformed range rather than guessing", () => {
    expect(satisfiesExtensionApi(EXTENSION_API_VERSION, "")).toBe(false);
    expect(satisfiesExtensionApi(EXTENSION_API_VERSION, "~0.1")).toBe(false);
    expect(satisfiesExtensionApi(EXTENSION_API_VERSION, "0.1.0")).toBe(false);
  });
});

describe("committed manifest", () => {
  const live = readManifest(ROOT);
  const onDisk = listSpecFiles(ROOT);

  it("inventories the complete nested SyTUI contract corpus", () => {
    expect(onDisk).toEqual(
      expect.arrayContaining([
        "sytui/canonical-values.json",
        "sytui/compatibility-matrix.json",
        "sytui/invalid-fixtures.md",
        "sytui/manifest.json",
        "sytui/revision-vectors.json",
        "sytui/schemas/sytui.core.schema.json",
      ]),
    );
  });

  it("covers every normative file with a fresh hash and a sound audit trail", () => {
    expect(onDisk.length).toBeGreaterThan(0);
    expect(checkCoverage(live, onDisk)).toEqual([]);
    expect(checkHashFreshness(ROOT, live, onDisk)).toEqual([]);
    expect(checkEditorialChains(live)).toEqual([]);
  });

  it("agrees with the runtime constants", () => {
    expect(EXTENSION_API_VERSION).toBe(live.extensionApi);
  });
});

describe("check-spec cli", () => {
  /** Combined output and exit status; the checker exits non-zero on a finding. */
  function runChecker(): { output: string; status: number } {
    try {
      const output = execFileSync(process.execPath, ["--import", "tsx", "scripts/check-spec.ts"], {
        cwd: ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return { output, status: 0 };
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; status?: number };
      return { output: `${e.stdout ?? ""}${e.stderr ?? ""}`, status: e.status ?? 1 };
    }
  }

  it("runs to a verdict without crashing and reports the release-tag state", () => {
    const { output, status } = runChecker();
    expect(output).toContain("check-spec:");
    // A missing release tag degrades to a note; it never throws or exits 2.
    expect(output).toMatch(/no previous release to compare against|compared against v/u);
    expect([0, 1]).toContain(status);
    expect(output).not.toMatch(/^\s+at .*\(/mu);
  });
});
