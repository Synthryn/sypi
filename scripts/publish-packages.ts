/** Publish every release package in exact dependency order. */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PUBLISHED_PACKAGES } from "../tooling/release/published-packages.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

const dryRun = process.argv.includes("--dry-run");
const otp = process.argv.find((argument) => argument.startsWith("--otp="));

for (const pkg of PUBLISHED_PACKAGES) {
  const manifest = JSON.parse(readFileSync(join(ROOT, pkg.path, "package.json"), "utf8")) as {
    version: string;
  };
  const version = manifest.version;

  const dist = join(ROOT, pkg.path, "dist");
  if (!existsSync(dist)) {
    throw new Error(
      `publish: ${pkg.name}@${version} has no dist/ (${dist}) - run npm run build:packages first`,
    );
  }

  try {
    execFileSync(npm, ["view", `${pkg.name}@${version}`, "version"], {
      cwd: ROOT,
      stdio: "ignore",
    });
    console.log(`publish: ${pkg.name}@${version} already on the registry - skipping`);
    continue;
  } catch {
    // npm view exits non-zero when the version is not published yet; publish below.
  }

  const args = ["publish", "--workspace", pkg.path, "--access", "public"];
  if (dryRun) args.push("--dry-run");
  if (otp !== undefined) args.push(otp);
  console.log(`publish: ${pkg.name}@${version}`);
  execFileSync(npm, args, { cwd: ROOT, stdio: "inherit" });
}
