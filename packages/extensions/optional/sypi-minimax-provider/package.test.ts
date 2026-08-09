import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";

const PACKAGE_DIR = fileURLToPath(new URL(".", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const caches: string[] = [];

interface PackedPackage {
  readonly integrity: string;
  readonly filename: string;
  readonly files: readonly { readonly path: string }[];
}

interface CatalogEntry {
  readonly name: string;
  readonly source: { readonly kind: string; readonly spec?: string; readonly integrity?: string };
  readonly requirements: readonly { readonly kind: string; readonly name: string }[];
}

afterEach(() => {
  for (const cache of caches.splice(0)) rmSync(cache, { recursive: true, force: true });
});

function packed(dryRun = true): { readonly archive: PackedPackage; readonly cache: string } {
  const cache = mkdtempSync(join(tmpdir(), "sypi-minimax-provider-npm-"));
  caches.push(cache);
  const packDestination = join(cache, "pack");
  mkdirSync(packDestination);
  const packArguments = ["pack", "--json", "--ignore-scripts", "--offline"];
  if (dryRun) packArguments.push("--dry-run");
  else packArguments.push("--pack-destination", packDestination);
  const stdout = execFileSync("npm", packArguments, {
    cwd: PACKAGE_DIR,
    encoding: "utf8",
    env: { ...process.env, npm_config_cache: cache },
  });
  const parsed: unknown = JSON.parse(stdout);
  if (!Array.isArray(parsed) || parsed.length !== 1)
    throw new Error("minimax provider package did not pack once");
  return { archive: parsed[0] as PackedPackage, cache };
}

function catalogMinimaxProvider(): CatalogEntry {
  const parsed: unknown = JSON.parse(
    readFileSync(join(ROOT, "packages/coding-agent/src/core/catalog/index.json"), "utf8"),
  );
  if (typeof parsed !== "object" || parsed === null || !("extensions" in parsed)) {
    throw new Error("extension catalog is invalid");
  }
  const entries = (parsed as { extensions: unknown }).extensions;
  if (!Array.isArray(entries)) throw new Error("extension catalog entries are invalid");
  const entry = entries.find(
    (value): value is CatalogEntry =>
      typeof value === "object" &&
      value !== null &&
      (value as { name?: unknown }).name === "minimax-provider",
  );
  if (entry === undefined) throw new Error("minimax provider is absent from extension catalog");
  return entry;
}

describe("sypi-minimax-provider package", () => {
  it("ships only runnable public-SDK files with immutable install metadata", () => {
    const { archive, cache } = packed(false);
    // The catalog pins the decompressed tar stream: identical on every
    // platform, unlike the gzip wrapper npm's own integrity hashes.
    const integrity = `sha512-${createHash("sha512")
      .update(gunzipSync(readFileSync(join(cache, "pack", archive.filename))))
      .digest("base64")}`;
    const catalog = catalogMinimaxProvider();

    expect(archive.files.map((file) => file.path).toSorted()).toEqual([
      "LICENSE",

      "README.md",

      "THIRD-PARTY-NOTICES",
      "index.d.ts",
      "index.js",
      "package.json",
    ]);
    expect(catalog.source).toEqual({
      kind: "remote",
      spec: "npm:@synthryn/sypi-minimax-provider@0.5.0",
      integrity,
    });
    expect(catalog.requirements).toContainEqual({ kind: "system-tool", name: "npm" });
    expect(catalog.requirements).toContainEqual({
      kind: "external-account",
      name: "MiniMax account",
    });
    expect(existsSync(join(ROOT, "extensions", "sypi-minimax-provider"))).toBe(false);
  });

  it("keeps injected credential data behind host operations after packing", async () => {
    const { archive: packedArchive, cache } = packed(false);
    const unpacked = join(cache, "unpacked");
    mkdirSync(unpacked);
    execFileSync("tar", ["-xzf", join(cache, "pack", packedArchive.filename), "-C", unpacked]);
    const module = await import(pathToFileURL(join(unpacked, "package/index.js")).href);
    const commands = new Map<
      string,
      { readonly handler: (args: string, ctx: unknown) => Promise<void> }
    >();
    module.default({
      registerCommand(
        name: string,
        command: { readonly handler: (args: string, ctx: unknown) => Promise<void> },
      ) {
        commands.set(name, command);
      },
    });
    const command = commands.get("minimax");
    if (command === undefined) throw new Error("packed minimax command was not registered");

    const injectedStore = new Map([["minimax", "injected-store-secret"]]);
    const requests: unknown[] = [];
    const notifications: unknown[] = [];
    await command.handler("status", {
      providerAuth: async (request: { readonly op: string; readonly provider: string }) => {
        requests.push(request);
        const configured = injectedStore.has(request.provider);
        return {
          op: "status",
          status: {
            provider: request.provider,
            configured,
            method: configured ? "api-key" : undefined,
          },
        };
      },
      ui: { notify: (message: string, level: string) => notifications.push({ message, level }) },
    });

    expect(requests).toEqual([{ op: "status", provider: "minimax" }]);
    expect(notifications).toEqual([
      { message: "provider:minimax configured with api-key", level: "info" },
    ]);
    expect(JSON.stringify([requests, notifications])).not.toContain("injected-store-secret");
  });
});
