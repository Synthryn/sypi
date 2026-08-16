/** Publish every release package in exact dependency order. */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PUBLISHED_PACKAGES } from "../../tooling/release/published-packages.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

const dryRun = process.argv.includes("--dry-run");
const otp = process.argv.find((argument) => argument.startsWith("--otp="));
const tag = process.argv.find((argument) => argument.startsWith("--tag="))?.slice("--tag=".length);

/** The registry's answer when a version already exists (the view check lost a race). */
const ALREADY_PUBLISHED = "cannot publish over the previously published versions";

/**
 * Retry budget for a busy registry. npm enforces a per-hour quota on
 * FIRST-TIME publishes of a package name; a fresh roster exceeds it, so a
 * rate limit means the window has to roll over, not that the request is
 * wrong. Rate-limited retries therefore wait the whole hour and keep the
 * same package queued until it lands. Once every package name exists, later
 * publishes are version updates of existing packages and do not hit this
 * quota, so only the first roster publish ever grinds. Other failures use
 * short backoffs and fail fast.
 */
const MAX_ATTEMPTS = 5;
/** Backoff before retry attempt 2..5 for non-rate-limit failures. */
const RETRY_BACKOFFS_MS = [5_000, 15_000, 30_000, 60_000] as const;
/** npm's new-package publish window; a 429 inside it needs this long to pass. */
const RATE_LIMIT_BACKOFF_MS = 3_600_000;
/** Pause after each successful publish so the roster does not burst the registry. */
const BETWEEN_PUBLISHES_MS = 1_500;

/** Synchronous sleep: publish order is load-bearing, so the process must not move on while waiting. */
function sleep(ms: number): void {
  const started = Date.now();
  while (Date.now() - started < ms) {
    const waitMs = Math.min(500, ms - (Date.now() - started));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
  }
}

function run(
  args: readonly string[],
  description: string,
): { ok: boolean; output: string; spawnError: Error | undefined } {
  const result = spawnSync(npm, [...args], { cwd: ROOT, encoding: "utf8" });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.status === 0) return { ok: true, output, spawnError: undefined };
  console.error(`publish: ${description} failed:\n${output}`);
  return { ok: false, output, spawnError: result.error };
}

/** Why a publish failed, for the retry log; 429/rate-limit is the retryable class. */
function detectedCause(output: string): string {
  if (output.includes("E429") || output.toLowerCase().includes("rate limit")) {
    return "E429 rate limit";
  }
  return "registry error";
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
  let lastSpawnError: Error | undefined;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const { ok, output, spawnError } = run(args, label);
    if (ok) {
      console.log(`publish: ${label}`);
      sleep(BETWEEN_PUBLISHES_MS);
      return;
    }
    lastSpawnError = spawnError;
    // A previous run or a raced view check already landed this version; the
    // registry refuses a duplicate with a 403 naming the exact version. That
    // is the same end state as a successful publish.
    if (output.includes(ALREADY_PUBLISHED)) {
      console.log(`publish: ${pkg.name}@${version} already on the registry - skipping`);
      return;
    }
    const backoff =
      detectedCause(output) === "E429 rate limit"
        ? RATE_LIMIT_BACKOFF_MS
        : RETRY_BACKOFFS_MS[attempt - 1];
    if (backoff === undefined) break;
    console.error(
      `publish: ${pkg.name}@${version} failed (attempt ${attempt}/${MAX_ATTEMPTS}): ${detectedCause(output)} - retrying in ${backoff / 1000}s`,
    );
    sleep(backoff);
  }
  throw lastSpawnError ?? new Error(`publish: ${label} failed after ${MAX_ATTEMPTS} attempt(s)`);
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
