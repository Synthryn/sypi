/**
 * check-spec — verifies the spec manifest against the tree
 * (coverage, hash freshness, editorial-relock audit trail), against the
 * product version and the runtime constants, against package lockstep, and
 * in both directions against the previous release tag. Offline: the only
 * external process is a local `git` read.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXTENSION_API_VERSION } from "@synthryn/sypi-coding-agent/extension-api";
import {
  compareRelease,
  checkPublishedPackageContract,
  checkLockstep,
  formatVersion,
  parseVersion,
  twoPart,
  type WorkspacePackage,
} from "../tooling/spec/compare.ts";
import { RELEASE_BASELINE_PATH, RELEASE_TAGGED } from "../tooling/release/release-baseline.ts";
import { PUBLISHED_PACKAGES } from "../tooling/release/published-packages.ts";
import {
  checkCoverage,
  checkEditorialChains,
  checkHashFreshness,
  listSpecFiles,
  parseManifest,
  readManifest,
  type Problem,
  type SpecManifest,
} from "../tooling/spec/manifest.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Vendored upstream fixtures that happen to be workspace members. They carry
 * upstream's version numbers and are never published by us, so neither the
 * lockstep rule nor the private-package rule applies to them.
 */
const VENDORED_MEMBERS = "packages/coding-agent/test/fixtures/";

const RELEASE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

/** The package SDK's runtime extension-API version, checked against the manifest. */
const LOADER_GATE_PATH = "packages/coding-agent/src/extension-api.ts";
const LOADER_VERSION = /EXTENSION_API_VERSION\s*=\s*"([^"]*)"/u;
const PACKAGES_SPEC_PATH = "spec/packages.md";

function loaderExtensionApiVersion(): string | undefined {
  try {
    return LOADER_VERSION.exec(readFileSync(join(ROOT, LOADER_GATE_PATH), "utf8"))?.[1];
  } catch {
    return undefined;
  }
}

interface PackageJson {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly private?: unknown;
  readonly workspaces?: unknown;
  readonly dependencies?: unknown;
  readonly peerDependencies?: unknown;
}

function readPackageJson(path: string): PackageJson {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${path}: package manifest is not an object`);
  }
  return parsed as PackageJson;
}

function stringRecord(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

/** Expand a workspace pattern; only a whole-segment `*` is supported (all we use). */
function expandWorkspace(pattern: string): string[] {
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
  return dirs;
}

function collectWorkspacePackages(root: PackageJson): WorkspacePackage[] {
  const patterns = Array.isArray(root.workspaces)
    ? root.workspaces.filter((p): p is string => typeof p === "string")
    : [];
  const seen = new Set<string>();
  const out: WorkspacePackage[] = [];
  for (const pattern of patterns) {
    for (const dir of expandWorkspace(pattern)) {
      const rel = `${dir}/package.json`;
      if (seen.has(rel) || rel.startsWith(VENDORED_MEMBERS)) continue;
      const abs = join(ROOT, rel);
      if (!existsSync(abs)) continue;
      seen.add(rel);
      const pkg = readPackageJson(abs);
      out.push({
        path: rel,
        name: typeof pkg.name === "string" ? pkg.name : rel,
        version: typeof pkg.version === "string" ? pkg.version : "",
        isPrivate: pkg.private === true,
        deps: { ...stringRecord(pkg.dependencies), ...stringRecord(pkg.peerDependencies) },
      });
    }
  }
  return out.toSorted((a, b) => a.path.localeCompare(b.path));
}

function git(args: readonly string[]): string | undefined {
  try {
    return execFileSync("git", [...args], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
}

interface PreviousRelease {
  readonly tag: string;
  readonly manifest: SpecManifest;
  readonly version: string;
}

type PreviousLookup =
  | { readonly kind: "found"; readonly release: PreviousRelease }
  | { readonly kind: "absent"; readonly reason: string };

export function selectPreviousReleaseTag(
  listed: string,
  currentVersion: string,
  tagsAtHead: string,
): string | undefined {
  const currentTag = `v${currentVersion}`;
  const head = new Set(tagsAtHead.split("\n").map((tag) => tag.trim()));
  const tags = listed
    .split("\n")
    .map((t) => t.trim())
    .filter((tag) => RELEASE_TAG.test(tag) && !(tag === currentTag && head.has(tag)));
  let best: { tag: string; key: readonly bigint[] } | undefined;
  for (const tag of tags) {
    const m = RELEASE_TAG.exec(tag);
    if (m === null) continue;
    const major = m[1];
    const minor = m[2];
    const patch = m[3];
    if (major === undefined || minor === undefined || patch === undefined) continue;
    const key = [BigInt(major), BigInt(minor), BigInt(patch)];
    if (best === undefined || compareKeys(key, best.key) > 0) best = { tag, key };
  }
  return best?.tag;
}

export function reachableReleaseTags(listed: string, isAncestor: (tag: string) => boolean): string {
  return listed
    .split("\n")
    .map((tag) => tag.trim())
    .filter((tag) => RELEASE_TAG.test(tag) && isAncestor(tag))
    .join("\n");
}

function latestReleaseTag(currentVersion: string): string | undefined {
  const listed = git(["tag", "--list", "v*"]);
  if (listed === undefined) return undefined;
  const reachable = reachableReleaseTags(
    listed,
    (tag) => git(["merge-base", "--is-ancestor", `${tag}^{commit}`, "HEAD"]) !== undefined,
  );
  const tagsAtHead = git(["tag", "--points-at", "HEAD", "--list", "v*"]) ?? "";
  return selectPreviousReleaseTag(reachable, currentVersion, tagsAtHead);
}

function compareKeys(a: readonly bigint[], b: readonly bigint[]): number {
  for (let i = 0; i < 3; i += 1) {
    const left = a[i] ?? 0n;
    const right = b[i] ?? 0n;
    if (left < right) return -1;
    if (left > right) return 1;
  }
  return 0;
}

function findPreviousRelease(currentVersion: string): PreviousLookup {
  if (git(["rev-parse", "--git-dir"]) === undefined) {
    return { kind: "absent", reason: "not a git checkout" };
  }
  const tag = latestReleaseTag(currentVersion);
  if (tag === undefined) {
    return { kind: "absent", reason: "no vMAJOR.MINOR.PATCH tag in this checkout" };
  }
  const manifestText = git(["show", `${tag}:spec/manifest.json`]);
  const packageText = git(["show", `${tag}:package.json`]);
  if (manifestText === undefined || packageText === undefined) {
    return { kind: "absent", reason: `${tag} predates the spec manifest` };
  }
  const version = productVersionFrom(packageText);
  if (version === undefined) {
    return { kind: "absent", reason: `${tag} has no readable product version` };
  }
  return { kind: "found", release: { tag, manifest: parseManifest(manifestText), version } };
}

/** What the tag lookup found, without the manifest bodies the comparison needs. */
export type ReleaseBaselineState =
  | { readonly kind: "found"; readonly tag: string }
  | { readonly kind: "absent"; readonly reason: string };

/**
 * The release-boundary check's own precondition. A tag lookup that came back
 * empty is only benign when the recorded baseline says nothing has been
 * released; otherwise the comparison was skipped because this checkout cannot
 * see the tags, and skipping it silently drops the whole compatible/breaking
 * classification. The stale direction fails too, so the sentinel cannot drift
 * past the first release.
 */
export function checkReleaseBaseline(state: ReleaseBaselineState, tagged: boolean): Problem[] {
  if (state.kind === "absent") {
    if (!tagged) return [];
    return [
      {
        scope: "release-boundary",
        message: `${RELEASE_BASELINE_PATH} records a tagged release but this checkout has none (${state.reason}) — fetch the tags (\`git fetch --tags --unshallow\`) so the release contract is checked`,
      },
    ];
  }
  if (tagged) return [];
  return [
    {
      scope: "release-boundary",
      message: `${state.tag} is a release tag but ${RELEASE_BASELINE_PATH} still records no tagged release — set RELEASE_TAGGED to true`,
    },
  ];
}

function productVersionFrom(text: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null) {
      const version = (parsed as PackageJson).version;
      if (typeof version === "string") return version;
    }
  } catch {
    // unreadable manifest at that tag — treated as no previous release
  }
  return undefined;
}

function checkAgreement(manifest: SpecManifest, productVersion: string): Problem[] {
  const problems: Problem[] = [];
  const expected = twoPart(parseVersion(productVersion));
  if (manifest.specSet !== expected) {
    problems.push({
      scope: "agreement",
      message:
        `manifest specSet is ${manifest.specSet} but the product is at ${productVersion}` +
        ` — the spec set is major.minor of the product version; set specSet to ${expected} in spec/manifest.json, or bump the product version`,
    });
  }
  if (EXTENSION_API_VERSION !== manifest.extensionApi) {
    problems.push({
      scope: "agreement",
      message:
        `the public extension SDK version is ${EXTENSION_API_VERSION} but the manifest says ${manifest.extensionApi}` +
        ` — set extensionApi to ${EXTENSION_API_VERSION} in spec/manifest.json`,
    });
  }
  const loaderMirror = loaderExtensionApiVersion();
  if (loaderMirror !== manifest.extensionApi) {
    problems.push({
      scope: "agreement",
      message:
        `${LOADER_GATE_PATH} declares ${loaderMirror ?? "no version"} but the manifest says ${manifest.extensionApi}` +
        ` — the load path cannot import the shared core, so it mirrors the manifest and this check is the mirror; update the mirror in ${LOADER_GATE_PATH} to ${manifest.extensionApi}`,
    });
  }
  return problems;
}

function main(): void {
  const problems: Problem[] = [];
  const notes: string[] = [];

  const rootPkg = readPackageJson(join(ROOT, "package.json"));
  const productVersion = typeof rootPkg.version === "string" ? rootPkg.version : "";
  const manifest = readManifest(ROOT);
  const onDisk = listSpecFiles(ROOT);

  problems.push(...checkCoverage(manifest, onDisk));
  problems.push(...checkHashFreshness(ROOT, manifest, onDisk));
  problems.push(...checkEditorialChains(manifest));
  problems.push(...checkAgreement(manifest, productVersion));
  const packages = collectWorkspacePackages(rootPkg);
  problems.push(...checkLockstep(productVersion, packages));
  problems.push(
    ...checkPublishedPackageContract(
      PUBLISHED_PACKAGES,
      packages,
      readFileSync(join(ROOT, PACKAGES_SPEC_PATH), "utf8"),
    ),
  );

  const previous = findPreviousRelease(productVersion);
  problems.push(
    ...checkReleaseBaseline(
      previous.kind === "found" ? { kind: "found", tag: previous.release.tag } : previous,
      RELEASE_TAGGED,
    ),
  );
  if (previous.kind === "absent") {
    notes.push(
      `no previous release to compare against (${previous.reason}) — release-boundary checks skipped`,
    );
  } else {
    const { tag, manifest: prevManifest, version } = previous.release;
    const comparison = compareRelease(
      prevManifest,
      parseVersion(version),
      manifest,
      parseVersion(productVersion),
    );
    problems.push(...comparison.problems);
    notes.push(
      `compared against ${tag} (${version} -> ${formatVersion(parseVersion(productVersion))}): ${comparison.actual} release, ${comparison.required} required`,
    );
  }

  for (const note of notes) {
    console.log(`check-spec: ${note}`);
  }

  if (problems.length === 0) {
    console.log(
      `check-spec: ok — spec set ${manifest.specSet}, extension api ${manifest.extensionApi}, ${onDisk.length} spec file(s)`,
    );
    return;
  }

  console.error(`\ncheck-spec: ${problems.length} problem(s)\n`);
  const groups = new Map<string, Problem[]>();
  for (const p of problems) {
    const g = groups.get(p.scope) ?? [];
    g.push(p);
    groups.set(p.scope, g);
  }
  for (const [scope, list] of groups) {
    console.error(`  [${scope}]`);
    for (const p of list) {
      console.error(`    ${p.message}`);
    }
    console.error("");
  }
  process.exit(1);
}

if (import.meta.main) {
  try {
    main();
  } catch (err) {
    console.error(`check-spec: ${(err as Error).message}`);
    process.exit(1);
  }
}
