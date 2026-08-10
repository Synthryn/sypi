/**
 * Release composition proof: an official catalog record selects an exact npm
 * package, the host materializes it from a registry, then loads its declared
 * extension entry from isolated user state.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  DefaultPackageManager,
  loadExtensions,
  SettingsManager,
} from "@synthryn/sypi-coding-agent";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OPTIONAL_NAME = "@synthryn/sypi-goal";
const EXTENSION_LOADER = join(
  ROOT,
  "packages",
  "coding-agent",
  "src",
  "core",
  "extensions",
  "loader.ts",
);

interface CatalogEntry {
  readonly name: string;
  readonly extension: string;
  readonly source: { readonly kind: string; readonly spec: string };
  readonly official?: boolean;
}

interface Registry {
  readonly url: string;
  close(): Promise<void>;
}

function officialOptional(): CatalogEntry {
  const catalog: unknown = JSON.parse(
    readFileSync(
      join(ROOT, "packages", "coding-agent", "src", "core", "catalog", "index.json"),
      "utf8",
    ),
  );
  if (typeof catalog !== "object" || catalog === null || !("extensions" in catalog)) {
    throw new Error("official optional catalog is invalid");
  }
  const entries = catalog.extensions;
  if (!Array.isArray(entries)) throw new Error("official optional catalog has no entries");
  const entry = entries.find(
    (candidate): candidate is CatalogEntry =>
      typeof candidate === "object" &&
      candidate !== null &&
      "name" in candidate &&
      "extension" in candidate &&
      "source" in candidate &&
      candidate.extension === OPTIONAL_NAME,
  );
  if (entry === undefined) throw new Error(`${OPTIONAL_NAME} is absent from the official catalog`);
  return entry;
}

function packOptional(destination: string): { archive: Buffer; version: string } {
  const packageDir = join(ROOT, "packages", "extensions", "core", "sypi-goal");
  const packed = spawnSync(
    "npm",
    ["pack", "--ignore-scripts", "--json", "--pack-destination", destination],
    {
      cwd: packageDir,
      encoding: "utf8",
      env: { ...process.env, npm_config_cache: join(destination, "npm-cache") },
      timeout: 60_000,
    },
  );
  if (packed.status !== 0) throw new Error(`npm pack failed: ${packed.stderr.trim()}`);
  const report: unknown = JSON.parse(packed.stdout);
  if (!Array.isArray(report) || report.length !== 1)
    throw new Error("npm pack did not report one artifact");
  const item = report[0];
  if (
    typeof item !== "object" ||
    item === null ||
    !("filename" in item) ||
    typeof item.filename !== "string" ||
    !("version" in item) ||
    typeof item.version !== "string"
  ) {
    throw new Error("npm pack reported an invalid artifact");
  }
  return { archive: readFileSync(join(destination, item.filename)), version: item.version };
}

async function startRegistry(archive: Buffer, version: string): Promise<Registry> {
  const integrity = `sha512-${createHash("sha512").update(archive).digest("base64")}`;
  let origin = "";
  const server: Server = createServer((request, response) => {
    const path = request.url ?? "";
    if (decodeURIComponent(path) === `/${OPTIONAL_NAME}`) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          name: OPTIONAL_NAME,
          "dist-tags": { latest: version },
          versions: {
            [version]: {
              name: OPTIONAL_NAME,
              version,
              dist: { tarball: `${origin}/tarball.tgz`, integrity },
            },
          },
        }),
      );
      return;
    }
    if (path === "/tarball.tgz") {
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.end(archive);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${address.port}`;
  return { url: origin, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

describe("release optional installation", () => {
  let root: string | undefined;
  let registry: Registry | undefined;

  afterEach(async () => {
    await registry?.close();
    registry = undefined;
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  it("resolves optional host aliases through declared package imports only", () => {
    const loader = readFileSync(EXTENSION_LOADER, "utf8");
    expect(loader).not.toContain("resolveWorkspaceOrImport");
    expect(loader).not.toContain("packagesRoot");
    expect(loader).toContain('import.meta.resolve("@synthryn/sypi-agent-core")');
    expect(loader).toContain('import.meta.resolve("@synthryn/sypi-ai/compat")');
    expect(loader).toContain('import.meta.resolve("@synthryn/sypi-tui")');
  });

  it("selects, installs, and loads an official optional from its exact registry channel", async () => {
    root = mkdtempSync(join(tmpdir(), "sypi-release-optional-"));
    // A developer's ~/.npmrc can pin a scoped registry that overrides the
    // mock registry flag, so the install runs against an empty userconfig.
    const emptyUserconfig = join(root, "empty-userconfig");
    writeFileSync(emptyUserconfig, "", "utf8");
    const entry = officialOptional();
    expect(entry.official).toBe(true);
    expect(entry.source.kind).toBe("remote");
    expect(entry.source.spec).toBe(`npm:${OPTIONAL_NAME}@0.5.0`);

    const packed = packOptional(root);
    expect(packed.version).toBe("0.5.0");
    registry = await startRegistry(packed.archive, packed.version);

    const agentDir = join(root, "state");
    const previousAgentDir = process.env["SYPI_CODING_AGENT_DIR"];
    process.env["SYPI_CODING_AGENT_DIR"] = agentDir;
    try {
      const manager = new DefaultPackageManager({
        cwd: root,
        agentDir,
        settingsManager: SettingsManager.inMemory({
          npmCommand: [
            "npm",
            "--registry",
            registry.url,
            "--userconfig",
            emptyUserconfig,
            "--cache",
            join(root, "npm-cache"),
            "--no-audit",
            "--no-fund",
          ],
        }),
      });
      await manager.installAndPersist(entry.source.spec);

      const installed = manager.getInstalledPath(entry.source.spec, "user");
      if (installed === undefined)
        throw new Error("optional package was not installed in user state");
      expect(installed).toBe(join(agentDir, "npm", "node_modules", "@synthryn", "sypi-goal"));
      expect(readFileSync(join(installed, "package.json"), "utf8")).toContain('"version": "0.5.0"');

      const resolved = await manager.resolve();
      expect(resolved.extensions.map((resource) => resource.path)).toEqual([
        join(installed, "index.js"),
      ]);
      const loaded = await loadExtensions(
        resolved.extensions.filter((resource) => resource.enabled).map((resource) => resource.path),
        root,
      );
      expect(loaded.errors).toEqual([]);
      expect(loaded.extensions).toHaveLength(1);
      expect(loaded.extensions[0]?.commands.has("goal")).toBe(true);
    } finally {
      if (previousAgentDir === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
      else process.env["SYPI_CODING_AGENT_DIR"] = previousAgentDir;
    }
  });
});
