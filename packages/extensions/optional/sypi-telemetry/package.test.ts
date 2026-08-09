import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const caches: string[] = [];

afterEach(() => {
  for (const cache of caches.splice(0)) rmSync(cache, { recursive: true, force: true });
});

function packed(): {
  readonly integrity: string;
  readonly files: readonly { readonly path: string }[];
} {
  const cache = mkdtempSync(join(tmpdir(), "sypi-telemetry-npm-"));
  caches.push(cache);
  const stdout = execFileSync(
    "npm",
    ["pack", "--json", "--ignore-scripts", "--offline", "--pack-destination", cache],
    {
      cwd: PACKAGE_DIR,
      encoding: "utf8",
      env: { ...process.env, npm_config_cache: join(cache, "npm-cache") },
    },
  );
  const entries: unknown = JSON.parse(stdout);
  if (!Array.isArray(entries) || entries.length !== 1)
    throw new Error("telemetry package did not pack once");
  const report = entries[0] as {
    readonly filename: string;
    readonly files: readonly { readonly path: string }[];
  };
  // The catalog pins the decompressed tar stream: identical on every
  // platform, unlike the gzip wrapper npm's own integrity hashes.
  return {
    integrity: `sha512-${createHash("sha512")
      .update(gunzipSync(readFileSync(join(cache, report.filename))))
      .digest("base64")}`,
    files: report.files,
  };
}

describe("sypi-telemetry package", () => {
  it("ships only package files and matches immutable consent catalog record", () => {
    const archive = packed();
    const parsed: unknown = JSON.parse(
      readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
    );
    const entries = (parsed as { extensions: readonly unknown[] }).extensions;
    const record = entries.find(
      (
        entry,
      ): entry is {
        readonly extension: string;
        readonly source: unknown;
        readonly requirements: unknown;
      } =>
        typeof entry === "object" &&
        entry !== null &&
        (entry as { extension?: unknown }).extension === "@synthryn/sypi-telemetry",
    );
    expect(record).toBeDefined();
    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "LICENSE",

      "README.md",

      "THIRD-PARTY-NOTICES",
      "index.d.ts",
      "index.js",
      "package.json",
      "sqlite.js",
      "store.d.ts",
      "store.js",
      "summary-card.d.ts",
      "summary-card.js",
    ]);
    expect(record?.source).toEqual({
      kind: "remote",
      spec: "npm:@synthryn/sypi-telemetry@0.5.0",
      integrity: archive.integrity,
    });
    expect(record?.requirements).toEqual([
      { kind: "system-tool", name: "npm" },
      { kind: "system-tool", name: "Node.js >=22.5.0 for SQLite recording" },
    ]);
    expect(existsSync(join(ROOT, "extensions", "sypi-telemetry"))).toBe(false);
  });
});
