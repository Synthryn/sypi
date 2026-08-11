/**
 * bump-version — the one action that cuts a release version.
 *
 * Sets the product version on the root manifest, on every workspace package
 * that must agree (the same set check-spec locks: everything except the
 * vendored examples), on the spec set in spec/manifest.json, and on every
 * matching entry in the lockfile, then creates the matching git tag at HEAD.
 * The release workflow verifies tag/manifest agreement before building, so
 * running this script is what keeps the two from drifting apart.
 *
 *   npm run bump:version -- 0.5.0   (or v0.5.0)
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const LOCKFILE = join(ROOT, "package-lock.json");
const SPEC_MANIFEST = join(ROOT, "spec", "manifest.json");
const RELEASE_BASELINE = join(ROOT, "tooling", "release", "release-baseline.ts");
/** Vendored upstream fixtures that happen to be workspace members (see check-spec). */
const VENDORED_MEMBERS = "packages/coding-agent/test/fixtures/";

const RELEASE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
/** The dated nightly prerelease: next minor + `-beta.YYYYMMDD.<sha8>`. */
const BETA_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-beta\.\d{8}\.[0-9a-f]{7,40}$/u;

interface VersionParts {
  readonly major: number;
  readonly minor: number;
}

interface WorkspacePackage {
  /** Directory relative to the repo root, e.g. `packages/tui`. */
  readonly path: string;
  readonly name: string;
}

function readJson(path: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`bump: ${path} is not a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

/** Every JSON file this script writes is serialized the way npm writes it. */
function writeJson(path: string, value: Record<string, unknown>): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function git(args: readonly string[]): string {
  return execFileSync("git", [...args], { cwd: ROOT, encoding: "utf8" }).trim();
}

function gitQuiet(args: readonly string[]): boolean {
  try {
    execFileSync("git", [...args], { cwd: ROOT, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function parseVersion(raw: string): VersionParts {
  const match = RELEASE_TAG.exec(raw) ?? BETA_TAG.exec(raw);
  const major = match?.[1];
  const minor = match?.[2];
  if (match === null || major === undefined || minor === undefined) {
    throw new Error(`bump: ${raw} is not a stable vMAJOR.MINOR.PATCH version`);
  }
  return { major: Number(major), minor: Number(minor) };
}

/** Lightweight beta verification: versions and pins only, no spec/baseline. */
function verifyVersions(
  version: string,
  packages: readonly WorkspacePackage[],
  internal: ReadonlySet<string>,
): void {
  const problems: string[] = [];
  if (readJson(join(ROOT, "package.json"))["version"] !== version) {
    problems.push("root package.json");
  }
  for (const pkg of packages) {
    const manifest = readJson(join(ROOT, pkg.path, "package.json"));
    if (manifest["version"] !== version) problems.push(`${pkg.path}/package.json`);
    for (const mapName of PIN_MAPS) {
      const map = manifest[mapName];
      if (typeof map !== "object" || map === null || Array.isArray(map)) continue;
      const record = map as Record<string, unknown>;
      for (const dep of internal) {
        if (record[dep] !== undefined && record[dep] !== version) {
          problems.push(
            `${pkg.path} pin ${dep}@${typeof record[dep] === "string" ? record[dep] : JSON.stringify(record[dep])}`,
          );
        }
      }
    }
  }
  if (readJson(LOCKFILE)["version"] !== version) problems.push(`${LOCKFILE} version`);
  if (problems.length > 0) {
    throw new Error(`bump: post-beta verification failed for: ${problems.join(", ")}`);
  }
}

/** The same workspace walk check-spec performs, so the bump never misses a lockstep member. */
function workspacePackages(root: Record<string, unknown>): WorkspacePackage[] {
  const patterns = Array.isArray(root["workspaces"])
    ? root["workspaces"].filter((p): p is string => typeof p === "string")
    : [];
  const seen = new Set<string>();
  const out: WorkspacePackage[] = [];
  for (const pattern of patterns) {
    const parts = pattern.split("/");
    let dirs: string[] = [""];
    for (const part of parts) {
      const next: string[] = [];
      for (const base of dirs) {
        if (part === "*") {
          const abs = join(ROOT, base);
          if (!existsSync(abs)) continue;
          for (const entry of readdirSync(abs, { withFileTypes: true })) {
            if (entry.isDirectory()) next.push(base === "" ? entry.name : `${base}/${entry.name}`);
          }
        } else {
          next.push(base === "" ? part : `${base}/${part}`);
        }
      }
      dirs = next;
    }
    for (const dir of dirs) {
      const rel = `${dir}/package.json`;
      if (seen.has(rel) || rel.startsWith(VENDORED_MEMBERS)) continue;
      const abs = join(ROOT, rel);
      if (!existsSync(abs)) continue;
      seen.add(rel);
      const manifest = readJson(abs);
      const name = typeof manifest["name"] === "string" ? manifest["name"] : "";
      out.push({ path: dir, name });
    }
  }
  return out;
}

/**
 * check-spec's lockstep rule: every internal dependency is pinned exactly to
 * the product version, so a resolver can never assemble a set spanning two
 * spec sets. The bump must re-pin those entries in the manifests and in the
 * lockfile, or the gate fails on the release commit.
 */
const PIN_MAPS = ["dependencies", "peerDependencies"] as const;

function repinInternalDependencies(
  manifest: Record<string, unknown>,
  internal: ReadonlySet<string>,
  version: string,
): void {
  for (const mapName of PIN_MAPS) {
    const map = manifest[mapName];
    if (typeof map !== "object" || map === null || Array.isArray(map)) continue;
    const record = map as Record<string, unknown>;
    for (const name of internal) {
      if (record[name] !== undefined) record[name] = version;
    }
  }
}

function updateLockfile(
  version: string,
  packages: readonly WorkspacePackage[],
  internal: ReadonlySet<string>,
): void {
  const lock = readJson(LOCKFILE);
  lock["version"] = version;
  const entries = lock["packages"];
  if (typeof entries !== "object" || entries === null || Array.isArray(entries)) {
    throw new Error(`bump: ${LOCKFILE} has no packages section`);
  }
  const map = entries as Record<string, unknown>;
  const rootEntry = map[""];
  if (typeof rootEntry === "object" && rootEntry !== null && !Array.isArray(rootEntry)) {
    (rootEntry as Record<string, unknown>)["version"] = version;
  }
  for (const pkg of packages) {
    const entry = map[`packages/${pkg.path}`];
    if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
      const record = entry as Record<string, unknown>;
      record["version"] = version;
      repinInternalDependencies(record, internal, version);
    }
  }
  writeJson(LOCKFILE, lock);
}

/**
 * check-spec's release-boundary state machine: the baseline records whether
 * this line has ever cut a release, judged by a reachable vX.Y.Z tag that is
 * not the current tag at HEAD. The bump keeps both directions honest — the
 * first release leaves the flag false (the release commit's own CI run happens
 * before its tag is pushed), every later one must flip it true.
 */
function previousReleaseExists(currentVersion: string): boolean {
  const currentTag = `v${currentVersion}`;
  const tagsAtHead = new Set(git(["tag", "--points-at", "HEAD", "--list", "v*"]).split("\n"));
  for (const line of git(["tag", "--list", "v*"]).split("\n")) {
    const tag = line.trim();
    if (!RELEASE_TAG.test(tag)) continue;
    if (tag === currentTag && tagsAtHead.has(tag)) continue;
    if (gitQuiet(["merge-base", "--is-ancestor", `${tag}^{commit}`, "HEAD"])) return true;
  }
  return false;
}

function syncReleaseBaseline(previousExists: boolean): void {
  const text = readFileSync(RELEASE_BASELINE, "utf8");
  const match = /RELEASE_TAGGED: boolean = (true|false)/u.exec(text);
  if (match?.[1] === undefined) {
    throw new Error(`bump: cannot read RELEASE_TAGGED in ${RELEASE_BASELINE}`);
  }
  const wants = previousExists ? "true" : "false";
  if (match[1] !== wants) {
    writeFileSync(
      RELEASE_BASELINE,
      text.replace(/RELEASE_TAGGED: boolean = (true|false)/u, `RELEASE_TAGGED: boolean = ${wants}`),
    );
  }
}

function createTag(tag: string): void {
  if (gitQuiet(["rev-parse", "--verify", `refs/tags/${tag}^{commit}`])) {
    throw new Error(`bump: tag ${tag} already exists`);
  }
  git(["tag", "-a", tag, "-m", `sypi ${tag}`]);
  if (git(["rev-parse", "--verify", `refs/tags/${tag}^{commit}`]) !== git(["rev-parse", "HEAD"])) {
    throw new Error(`bump: tag ${tag} does not point at HEAD`);
  }
}

function verify(
  version: string,
  packages: readonly WorkspacePackage[],
  parts: VersionParts,
  previousExists: boolean,
  internal: ReadonlySet<string>,
): void {
  const problems: string[] = [];
  if (readJson(join(ROOT, "package.json"))["version"] !== version) {
    problems.push("root package.json");
  }
  for (const pkg of packages) {
    const manifest = readJson(join(ROOT, pkg.path, "package.json"));
    if (manifest["version"] !== version) {
      problems.push(`${pkg.path}/package.json`);
    }
    for (const mapName of PIN_MAPS) {
      const map = manifest[mapName];
      if (typeof map !== "object" || map === null || Array.isArray(map)) continue;
      const record = map as Record<string, unknown>;
      for (const dep of internal) {
        if (record[dep] !== undefined && record[dep] !== version) {
          problems.push(
            `${pkg.path} pin ${dep}@${typeof record[dep] === "string" ? record[dep] : JSON.stringify(record[dep])}`,
          );
        }
      }
    }
  }
  const lock = readJson(LOCKFILE);
  if (lock["version"] !== version) problems.push(`${LOCKFILE} version`);
  const specSet = readJson(SPEC_MANIFEST)["specSet"];
  if (specSet !== `${parts.major}.${parts.minor}`) problems.push("spec/manifest.json specSet");
  if (!readFileSync(RELEASE_BASELINE, "utf8").includes(`= ${previousExists ? "true" : "false"}`)) {
    problems.push("release-baseline.ts RELEASE_TAGGED");
  }
  if (problems.length > 0) {
    throw new Error(`bump: post-bump verification failed for: ${problems.join(", ")}`);
  }
}

function main(): void {
  const argument = process.argv[2];
  if (process.argv.length > 3 || argument === undefined) {
    throw new Error("usage: bump-version.ts <version> — e.g. 0.5.0 (or v0.5.0)");
  }
  const target = argument.startsWith("v") ? argument.slice(1) : argument;
  const beta = BETA_TAG.test(`v${target}`);
  if (!beta && !RELEASE_TAG.test(`v${target}`)) {
    throw new Error(`bump: ${argument} is not a stable MAJOR.MINOR.PATCH version`);
  }
  const parts = parseVersion(`v${target}`);
  const rootPath = join(ROOT, "package.json");
  const rootPkg = readJson(rootPath);
  const current = typeof rootPkg["version"] === "string" ? rootPkg["version"] : "";
  if (current === "") throw new Error("bump: root package.json has no version");
  if (target === current) throw new Error(`bump: ${target} is already the product version`);

  // Every file this script may write, in its pre-bump bytes, so a refused
  // bump (spec:check below) restores the tree exactly instead of half-bumping.
  const snapshot = new Map<string, string>();
  const stage = (path: string): void => {
    snapshot.set(path, readFileSync(path, "utf8"));
  };
  stage(rootPath);
  stage(LOCKFILE);
  stage(SPEC_MANIFEST);
  stage(RELEASE_BASELINE);

  const packages = workspacePackages(rootPkg);
  const internal = new Set(packages.map((pkg) => pkg.name).filter((name) => name !== ""));

  rootPkg["version"] = target;
  writeJson(rootPath, rootPkg);
  for (const pkg of packages) {
    const manifestPath = join(ROOT, pkg.path, "package.json");
    stage(manifestPath);
    const manifest = readJson(manifestPath);
    manifest["version"] = target;
    repinInternalDependencies(manifest, internal, target);
    writeJson(manifestPath, manifest);
  }
  updateLockfile(target, packages, internal);

  // A beta is a dated nightly of the next minor: it re-versions every
  // manifest and re-pins the lockfile, but it is not a release — no specSet
  // bump, no release-baseline flip, no git tag, and no spec:check gate (the
  // gate compares against release tags, which a prerelease must not move).
  if (beta) {
    verifyVersions(target, packages, internal);
    console.log(
      `bump: ${current} -> ${target} across ${packages.length} workspace packages (beta, no tag)`,
    );
    console.log("bump: next: build:packages, then publish with --tag beta");
    return;
  }

  const specManifest = readJson(SPEC_MANIFEST);
  specManifest["specSet"] = `${parts.major}.${parts.minor}`;
  writeJson(SPEC_MANIFEST, specManifest);

  const previousExists = previousReleaseExists(target);
  syncReleaseBaseline(previousExists);
  const tag = `v${target}`;
  createTag(tag);

  const gate = spawnSync("npm", ["run", "spec:check"], { cwd: ROOT, encoding: "utf8" });
  if (gate.status !== 0) {
    for (const [path, text] of snapshot) writeFileSync(path, text);
    git(["tag", "-d", tag]);
    throw new Error(
      `bump: the gate refuses ${tag} — nothing was changed and the tag was removed\n\n` +
        `${gate.stdout}\n${gate.stderr}`,
    );
  }

  verify(target, packages, parts, previousExists, internal);
  console.log(
    `bump: ${current} -> ${tag} across ${packages.length} workspace packages, ` +
      `spec set ${parts.major}.${parts.minor}, tag ${tag} at ${git(["rev-parse", "HEAD"]).slice(0, 12)}`,
  );
  console.log(
    "bump: next: git push origin master --follow-tags, wait for the green CI run on master, " +
      "then dispatch the Release workflow with that run's URL as ci_receipt",
  );
}

if (import.meta.main) main();
