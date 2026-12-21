import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSync } from "tar";
import { afterEach, describe, expect, it } from "vitest";
import {
  readBundledPackageCatalog,
  type CatalogEntry,
} from "../../../../packages/runtime/src/plugins/catalog.ts";
import {
  LIFECYCLE_SCRIPTS,
  buildReleaseBundle,
  coreClosureViolations,
} from "../../../../packages/runtime/src/plugins/release.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const sha = (bytes: Buffer | string) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

function fixture(
  scripts: unknown = { build: "tsc" },
  mutate?: (m: Record<string, unknown>) => void,
) {
  const root = mkdtempSync(join(tmpdir(), "sypi-release-"));
  roots.push(root);
  const manifest: Record<string, unknown> = {
    manifestVersion: 1,
    identity: {
      origin: "local:sypi-demo",
      id: "demo",
      version: "1.2.3",
      digest: `sha256:${"0".repeat(64)}`,
    },
    hostProtocol: "1.x",
    platforms: ["linux-x64"],
    dependencies: [],
    entry: { kind: "process", command: "node", args: ["dist/main.js"] },
    runtimes: [{ kind: "node", range: "^22.23.2", managed: false }],
    commands: [{ id: "demo", name: "demo", description: "d" }],
    tools: [],
    hooks: [],
    ui: { portable: true, surfaces: [], layouts: [] },
    state: { schema: 1, concurrentGenerationWrites: false },
    requestedCapabilities: ["state.read"],
    impact: {
      staticPrompt: [],
      conditionalPrompt: [],
      modelCalls: { beforeInvocation: "none", afterInvocation: "none" },
      contextBytes: { status: "unknown" },
      tokens: { status: "unknown" },
    },
  };
  mutate?.(manifest);
  writeFileSync(join(root, "plugin-manifest.json"), JSON.stringify(manifest));
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "@synthryn/sypi-demo", scripts }),
  );
  const archive = join(root, "sypi-demo-1.2.3.tgz");
  createSync({ cwd: root, file: archive, gzip: true, portable: true }, [
    "package.json",
    "plugin-manifest.json",
  ]);
  const entry: CatalogEntry = {
    id: "demo",
    origin: "local:sypi-demo",
    version: "1.2.3",
    provenance: "official",
    description: "Demo",
    source: "https://example.test/commit/abc/plugins/demo",
    manifestSha256: sha(JSON.stringify(manifest)),
    artifactSha256: sha(readFileSync(archive)),
  };
  return { archive, entry };
}

describe("release bundle (dry run)", () => {
  it("describes the pinned archive with disclosure, fixture and checksums, and marks it unpublished", () => {
    const { archive, entry } = fixture();
    const { directory, files } = buildReleaseBundle({
      archivePath: archive,
      entry,
      readme: "# Demo",
      sdkVersion: "0.5.0",
    });
    expect(directory).toBe("demo-1.2.3");
    const release = JSON.parse(files["release.json"]);
    expect(release).toMatchObject({
      channel: "dry-run",
      published: false,
      artifact: { file: "sypi-demo-1.2.3.tgz", sha256: entry.artifactSha256 },
      manifestSha256: entry.manifestSha256,
      provenance: { label: "unsigned" },
      disclosure: {
        access: "full-user-access",
        installLifecycleScripts: "none",
        requestedCapabilities: ["state.read"],
      },
      compatibility: { sypiSdk: "0.5.0" },
    });
    expect(files.SHA256SUMS).toBe(`${entry.artifactSha256.slice(7)}  sypi-demo-1.2.3.tgz\n`);
    expect(JSON.parse(files["compat-fixture.json"])).toMatchObject({
      commands: ["demo"],
      tools: [],
    });
    expect(files["README.md"]).toContain("Not published");
  });

  it("refuses tampered archives, mismatched manifests and install lifecycle scripts", () => {
    const { archive, entry } = fixture();
    expect(() =>
      buildReleaseBundle({
        archivePath: archive,
        entry: { ...entry, artifactSha256: `sha256:${"1".repeat(64)}` },
        readme: "",
        sdkVersion: "0.5.0",
      }),
    ).toThrow("differs from the catalog pin");
    const bad = fixture({ build: "tsc", postinstall: "node steal.js" });
    expect(() =>
      buildReleaseBundle({
        archivePath: bad.archive,
        entry: bad.entry,
        readme: "",
        sdkVersion: "0.5.0",
      }),
    ).toThrow("postinstall");
    const other = fixture();
    expect(() =>
      buildReleaseBundle({
        archivePath: other.archive,
        entry: { ...other.entry, manifestSha256: `sha256:${"2".repeat(64)}` },
        readme: "",
        sdkVersion: "0.5.0",
      }),
    ).toThrow("manifest differs");
  });

  it("refuses a package.json whose scripts field is not an object, since its names cannot be checked", () => {
    const { archive, entry } = fixture("postinstall");
    expect(() =>
      buildReleaseBundle({ archivePath: archive, entry, readme: "", sdkVersion: "0.5.0" }),
    ).toThrow("scripts must be an object");
  });

  it("every bundled catalog package is lifecycle-script free in its source package.json", () => {
    expect(readBundledPackageCatalog().packages.length).toBeGreaterThan(0);
    for (const entry of readBundledPackageCatalog().packages) {
      const metadata = JSON.parse(
        readFileSync(
          new URL(`../../../../plugins/${entry.id}/package.json`, import.meta.url),
          "utf8",
        ),
      ) as { scripts?: Record<string, string> };
      expect(
        Object.keys(metadata.scripts ?? {}).filter((name) => LIFECYCLE_SCRIPTS.includes(name)),
        entry.id,
      ).toEqual([]);
    }
  });
});

describe("core artifact closure gate", () => {
  const ids = ["goal", "memory"];
  it("accepts the real root package and rejects optional packages riding along", () => {
    const root = JSON.parse(
      readFileSync(new URL("../../../../package.json", import.meta.url), "utf8"),
    );
    expect(
      coreClosureViolations({
        rootPackage: root,
        pluginIds: readBundledPackageCatalog().packages.map((p) => p.id),
        builtFiles: [
          "dist/apps/sypi/src/main.js",
          "dist/catalog/packages.json",
          "dist/packages/runtime/src/plugins/backends/network.js",
        ],
      }),
    ).toEqual([]);
    // Transitive inclusion: even a dependency on an optional package fails, enabled or not.
    expect(
      coreClosureViolations({
        rootPackage: { dependencies: { "@synthryn/sypi-goal": "1.0.0" } },
        pluginIds: ids,
        builtFiles: [],
      }),
    ).toEqual(["dependencies includes optional package @synthryn/sypi-goal"]);
    expect(
      coreClosureViolations({
        rootPackage: { files: ["dist", "plugins/goal"] },
        pluginIds: ids,
        builtFiles: [],
      }),
    ).toHaveLength(1);
    expect(
      coreClosureViolations({
        rootPackage: {},
        pluginIds: ids,
        builtFiles: ["dist/plugins/memory/main.js", "dist/x/sypi-goal-0.1.0.tgz"],
      }),
    ).toHaveLength(2);
  });
});
