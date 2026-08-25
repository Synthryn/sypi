import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("sypi-lazygit package", () => {
  it("packs the compiled runtime and declares the optional binary", () => {
    const cache = mkdtempSync(join(tmpdir(), "sypi-lazygit-pack-"));
    temporaryRoots.push(cache);
    const output = execFileSync(
      "npm",
      ["pack", "--json", "--ignore-scripts", "--offline", "--pack-destination", cache],
      {
        cwd: PACKAGE_DIR,
        encoding: "utf8",
        env: { ...process.env, npm_config_cache: join(cache, "npm-cache") },
      },
    );
    const parsed: unknown = JSON.parse(output);
    if (!Array.isArray(parsed) || parsed.length !== 1) {
      throw new Error("lazygit package did not pack once");
    }
    const archive = parsed[0] as { filename: string; files: Array<{ path: string }> };
    const integrity = `sha512-${createHash("sha512")
      .update(gunzipSync(readFileSync(join(cache, archive.filename))))
      .digest("base64")}`;
    const catalog = JSON.parse(
      readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
    ) as { extensions: Array<Record<string, unknown>> };
    const record = catalog.extensions.find(
      (entry) => entry["extension"] === "@synthryn/sypi-lazygit",
    );

    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "LICENSE",
      "README.md",
      "THIRD-PARTY-NOTICES",
      "package.json",
      "runtime/index.js",
    ]);
    expect(record).toMatchObject({
      name: "lazygit",
      extensionApi: ">=0.4 <0.5",
      source: {
        kind: "remote",
        spec: "npm:@synthryn/sypi-lazygit@0.5.0",
        integrity,
      },
      requirements: [
        { kind: "system-tool", name: "npm" },
        { kind: "system-tool", name: "lazygit on PATH" },
      ],
      official: true,
    });
    expect(existsSync(join(ROOT, "extensions", "sypi-lazygit"))).toBe(false);
  });
});
