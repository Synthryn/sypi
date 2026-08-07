/** Publish every release package in exact dependency order. */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PUBLISHED_PACKAGES } from "../tooling/release/published-packages.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

const dryRun = process.argv.includes("--dry-run");
const otp = process.argv.find((argument) => argument.startsWith("--otp="));
const tag = process.argv.find((argument) => argument.startsWith("--tag="))?.slice("--tag=".length);

/** The registry's answer when a version already exists (the view check lost a race). */
const ALREADY_PUBLISHED = "cannot publish over the previously published versions";

/** Retry budget for registry rate limiting; a busy registry must not kill the roster. */
const RATE_LIMIT_RETRIES = 5;
const RATE_LIMIT_BACKOFF_MS = 30_000;

function run(args: readonly string[], description: string): { ok: boolean; output: string } {
  const result = spawnSync(npm, [...args], { cwd: ROOT, encoding: "utf8" });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.status === 0) return { ok: true, output };
  console.error(`publish: ${description} failed:\n${output}`);
  return { ok: false, output };
}

function rateLimited(output: string): boolean {
  return output.includes("429") || output.toLowerCase().includes("rate limit");
}

function publishWithRetry(
  pkg: { readonly path: string; readonly name: string },
  version: string,
): void {
  const args = ["publish", "--workspace", pkg.path, "--access", "public"];
  if (tag !== undefined) args.push("--tag", tag);
  if (dryRun) args.push("--dry-run");
  if (otp !== undefined) args.push(otp);
  const label = `publish ${pkg.name}@${version}${tag === undefined ? "" : ` (tag ${tag})`}`;
  for (let attempt = 0; ; attempt += 1) {
    const { ok, output } = run(args, label);
    if (ok) {
      console.log(`publish: ${label}`);
      return;
    }
    // A previous run or a raced view check already landed this version; the
    // registry refuses a duplicate with a 403 naming the exact version. That
    // is the same end state as a successful publish.
    if (output.includes(ALREADY_PUBLISHED)) {
      console.log(`publish: ${pkg.name}@${version} already on the registry - skipping`);
      return;
    }
    if (rateLimited(output) && attempt < RATE_LIMIT_RETRIES) {
      console.error(`publish: rate limited - retrying in ${RATE_LIMIT_BACKOFF_MS / 1000}s`);
      const started = Date.now();
      while (Date.now() - started < RATE_LIMIT_BACKOFF_MS) {
        // Synchronous sleep: publish order is load-bearing, so the process
        // must not move on to the next package while the registry is hot.
        const waitMs = Math.min(500, RATE_LIMIT_BACKOFF_MS - (Date.now() - started));
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
      }
      continue;
    }
    throw new Error(`publish: ${label} failed after ${attempt + 1} attempt(s)`);
  }
}

for (const pkg of PUBLISHED_PACKAGES) {
  const manifest = JSON.parse(readFileSync(join(ROOT, pkg.path, "package.json"), "utf8")) as {
    version: string;
    main?: string;
  };
  const version = manifest.version;

  // The built entry a publish must ship: package.json main, resolved against
  // the package root (dist/ for platform packages, adjacent .js or runtime/
  // for extensions). A missing or unresolvable entry means the package was
  // not built and must not be published.
  const entry = manifest.main;
  if (entry === undefined || !existsSync(join(ROOT, pkg.path, entry))) {
    throw new Error(
      `publish: ${pkg.name}@${version} has no built entry at main (${entry ?? "undefined"}) - run npm run build:packages first`,
    );
  }

  // Best-effort skip: a rate-limited view (non-zero exit) falls through to the
  // publish, where the "already published" 403 is absorbed as a skip.
  const view = run(["view", `${pkg.name}@${version}`, "version"], `view ${pkg.name}@${version}`);
  if (view.ok) {
    console.log(`publish: ${pkg.name}@${version} already on the registry - skipping`);
    continue;
  }

  publishWithRetry(pkg, version);
}
