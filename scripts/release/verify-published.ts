/**
 * verify-published — the loud check that the npm channel shipped as one unit.
 *
 * npm publish is sequential, so a mid-flight failure can leave part of the
 * channel published. The release workflow runs this after publish-packages:
 * every package on the release roster must exist on the registry at the
 * released version, or the release fails before the binaries go live.
 *
 *   npm run verify:published -- 0.5.0   (or v0.5.0)
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PUBLISHED_PACKAGES } from "../../tooling/release/published-packages.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

function main(): void {
  const argument = process.argv[2];
  if (process.argv.length > 3 || argument === undefined) {
    throw new Error("usage: verify-published.ts <version> — the released product version");
  }
  const version = argument.startsWith("v") ? argument.slice(1) : argument;
  const missing: string[] = [];
  for (const pkg of PUBLISHED_PACKAGES) {
    const manifest = JSON.parse(readFileSync(join(ROOT, pkg.path, "package.json"), "utf8")) as {
      version?: unknown;
    };
    if (manifest.version !== version) {
      throw new Error(
        `verify: ${pkg.name} manifest is at ${String(manifest.version)}, not the released ${version}`,
      );
    }
    try {
      execFileSync(npm, ["view", `${pkg.name}@${version}`, "version"], {
        cwd: ROOT,
        stdio: "ignore",
      });
    } catch {
      missing.push(`${pkg.name}@${version}`);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `verify: not on the registry: ${missing.join(", ")} - re-run publish-packages.ts to heal`,
    );
  }
  console.log(
    `verify: all ${PUBLISHED_PACKAGES.length} roster packages at ${version} on the registry`,
  );
}

if (import.meta.main) main();
