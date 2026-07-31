/** Publish every release package in exact dependency order. */
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PUBLISHED_PACKAGES } from "../tooling/release/published-packages.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

for (const pkg of PUBLISHED_PACKAGES) {
  execFileSync(npm, ["publish", "--workspace", pkg.path, "--access", "public"], {
    cwd: ROOT,
    stdio: "inherit",
  });
}
