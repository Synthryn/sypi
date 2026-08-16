/**
 * Release-boundary checks: version arithmetic, the both-directions comparison
 * of a spec set against the previous release, and package lockstep. Pure over
 * its inputs. The caller supplies the previous manifest, so the git read and
 * the "no previous release" degradation both live in the CLI.
 */
import type { Problem, SpecManifest } from "./manifest.ts";
import type { PublishedPackage } from "../release/published-packages.ts";

export interface Version {
  readonly major: bigint;
  readonly minor: bigint;
  readonly patch: bigint;
}

/** Ordered: a larger step subsumes a smaller one. */
export type BumpKind = "none" | "patch" | "minor" | "major";

const BUMP_RANK: Readonly<Record<BumpKind, number>> = {
  none: 0,
  patch: 1,
  minor: 2,
  major: 3,
};

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

export class SpecVersionError extends Error {
  public override readonly name = "SpecVersionError";
}

export function parseVersion(text: string): Version {
  const m = SEMVER.exec(text);
  if (m === null) {
    throw new SpecVersionError(`not a plain major.minor.patch version: ${JSON.stringify(text)}`);
  }
  const major = m[1];
  const minor = m[2];
  const patch = m[3];
  if (major === undefined || minor === undefined || patch === undefined) {
    throw new SpecVersionError(`not a plain major.minor.patch version: ${JSON.stringify(text)}`);
  }
  return { major: BigInt(major), minor: BigInt(minor), patch: BigInt(patch) };
}

export function formatVersion(v: Version): string {
  return `${v.major}.${v.minor}.${v.patch}`;
}

export function twoPart(v: Version): string {
  return `${v.major}.${v.minor}`;
}

/** How far `next` moved past `prev`; `none` when equal. Backwards throws. */
export function bumpBetween(prev: Version, next: Version): BumpKind {
  if (next.major !== prev.major) {
    if (next.major < prev.major) {
      throw new SpecVersionError(
        `version went backwards: ${formatVersion(prev)} -> ${formatVersion(next)}`,
      );
    }
    return "major";
  }
  if (next.minor !== prev.minor) {
    if (next.minor < prev.minor) {
      throw new SpecVersionError(
        `version went backwards: ${formatVersion(prev)} -> ${formatVersion(next)}`,
      );
    }
    return "minor";
  }
  if (next.patch !== prev.patch) {
    if (next.patch < prev.patch) {
      throw new SpecVersionError(
        `version went backwards: ${formatVersion(prev)} -> ${formatVersion(next)}`,
      );
    }
    return "patch";
  }
  return "none";
}

export interface RevisionBump {
  readonly file: string;
  readonly from: number;
  readonly to: number;
  readonly compat: "compatible" | "breaking";
}

/** Hash moved while the revision held — must be backed by an audited re-lock. */
export interface SilentHashChange {
  readonly file: string;
  readonly revision: number;
  readonly from: string;
  readonly to: string;
}

export interface SpecDelta {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly bumped: readonly RevisionBump[];
  readonly silent: readonly SilentHashChange[];
  readonly extensionApiChanged: boolean;
  readonly extensionApiBump: BumpKind;
}

function extensionApiBumpBetween(prev: string, next: string): BumpKind {
  const parse = (value: string): readonly [major: bigint, minor: bigint] => {
    const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.exec(value);
    if (match === null) throw new SpecVersionError(`not a plain major.minor version: ${value}`);
    const major = match[1];
    const minor = match[2];
    if (major === undefined || minor === undefined) {
      throw new SpecVersionError(`not a plain major.minor version: ${value}`);
    }
    return [BigInt(major), BigInt(minor)];
  };
  const before = parse(prev);
  const after = parse(next);
  if (after[0] !== before[0]) {
    if (after[0] < before[0]) {
      throw new SpecVersionError(`extension API went backwards: ${prev} -> ${next}`);
    }
    return "major";
  }
  if (after[1] !== before[1]) {
    if (after[1] < before[1]) {
      throw new SpecVersionError(`extension API went backwards: ${prev} -> ${next}`);
    }
    return "minor";
  }
  return "none";
}

export function diffManifests(prev: SpecManifest, next: SpecManifest): SpecDelta {
  const added: string[] = [];
  const removed: string[] = [];
  const bumped: RevisionBump[] = [];
  const silent: SilentHashChange[] = [];

  for (const [file, record] of Object.entries(next.files)) {
    const before = prev.files[file];
    if (before === undefined) {
      added.push(file);
      continue;
    }
    if (record.revision !== before.revision) {
      bumped.push({ file, from: before.revision, to: record.revision, compat: record.compat });
    } else if (record.hash !== before.hash) {
      silent.push({ file, revision: record.revision, from: before.hash, to: record.hash });
    }
  }
  for (const file of Object.keys(prev.files)) {
    if (next.files[file] === undefined) removed.push(file);
  }

  const extensionApiBump = extensionApiBumpBetween(prev.extensionApi, next.extensionApi);
  return {
    added: added.toSorted(),
    removed: removed.toSorted(),
    bumped,
    silent,
    extensionApiChanged: extensionApiBump !== "none",
    extensionApiBump,
  };
}

export function specChanged(delta: SpecDelta): boolean {
  return (
    delta.added.length > 0 ||
    delta.removed.length > 0 ||
    delta.bumped.length > 0 ||
    delta.extensionApiChanged
  );
}

/**
 * Smallest release step the spec delta demands. Removing a file is breaking:
 * a contract a downstream relies on stopped being published.
 */
export function requiredBump(delta: SpecDelta, prevMajor: bigint): BumpKind {
  if (delta.extensionApiBump === "major") return "major";
  const breaking = delta.removed.length > 0 || delta.bumped.some((b) => b.compat === "breaking");
  if (breaking) {
    // During 0.x a breaking spec change may land at a minor.
    return prevMajor === 0n ? "minor" : "major";
  }
  if (delta.added.length > 0 || delta.bumped.length > 0 || delta.extensionApiChanged) {
    return "minor";
  }
  return "none";
}

export interface ReleaseComparison {
  readonly delta: SpecDelta;
  readonly actual: BumpKind;
  readonly required: BumpKind;
  readonly problems: readonly Problem[];
}

/**
 * The both-directions check. Forward: a spec change forces `major.minor` to
 * move, by at least the classified amount. Backward: a `major.minor` that
 * moved must be backed by a spec change, because `major.minor` names exactly
 * one immutable spec set — two version lines naming the same set make the
 * version stop meaning anything.
 */
export function compareRelease(
  prev: SpecManifest,
  prevVersion: Version,
  next: SpecManifest,
  nextVersion: Version,
): ReleaseComparison {
  const delta = diffManifests(prev, next);
  const actual = bumpBetween(prevVersion, nextVersion);
  const required = requiredBump(delta, prevVersion.major);
  const problems: Problem[] = [];
  const scope = "release";
  const from = formatVersion(prevVersion);
  const to = formatVersion(nextVersion);

  for (const change of delta.bumped) {
    if (change.to < change.from) {
      problems.push({
        scope,
        message:
          `spec/${change.file} revision went backwards r${change.from}->r${change.to} - revisions only increase` +
          ` — raise it above r${change.from} in spec/manifest.json`,
      });
    }
  }

  if (specChanged(delta) && BUMP_RANK[actual] <= BUMP_RANK.patch) {
    problems.push({
      scope,
      message: `${from} -> ${to} keeps major.minor ${twoPart(nextVersion)} but changed the spec set (${describeDelta(delta)}) — a spec set is immutable once released; this needs a ${required} bump`,
    });
  } else if (BUMP_RANK[actual] < BUMP_RANK[required]) {
    problems.push({
      scope,
      message: `${from} -> ${to} is a ${actual} release but the spec set changed (${describeDelta(delta)}) — a ${required} bump is required`,
    });
  }

  if (BUMP_RANK[actual] >= BUMP_RANK.minor && !specChanged(delta)) {
    problems.push({
      scope,
      message: `${from} -> ${to} bumps major.minor but no spec revision changed — major.minor names exactly one immutable spec set, so release this as a patch`,
    });
  }

  if (delta.extensionApiChanged && twoPart(prevVersion) === twoPart(nextVersion)) {
    problems.push({
      scope,
      message: `extension API moved ${prev.extensionApi} -> ${next.extensionApi} without a product major.minor bump — the extension API's line is coupled one way and forces the product's`,
    });
  }

  for (const change of delta.silent) {
    problems.push(...auditSilentChange(next, change));
  }

  return { delta, actual, required, problems };
}

function describeDelta(delta: SpecDelta): string {
  const parts: string[] = [];
  if (delta.added.length > 0) parts.push(`added ${delta.added.join(", ")}`);
  if (delta.removed.length > 0) parts.push(`removed ${delta.removed.join(", ")}`);
  for (const b of delta.bumped) {
    parts.push(`${b.file} r${b.from}->r${b.to} ${b.compat}`);
  }
  if (delta.extensionApiChanged) parts.push("extension api line");
  return parts.length > 0 ? parts.join("; ") : "no change";
}

/**
 * A hash that moved without a revision bump is legal only when the editorial
 * chain for that revision spans exactly the released hash to the current one,
 * with a stated reason on every step.
 */
function auditSilentChange(next: SpecManifest, change: SilentHashChange): Problem[] {
  const scope = "release";
  const record = next.files[change.file];
  const chain = (record?.editorial ?? []).filter((e) => e.revision === change.revision);
  if (chain.length === 0) {
    return [
      {
        scope,
        message: `spec/${change.file} changed since the last release without a revision bump and without an editorial re-lock — bump the revision, or re-lock with a stated reason`,
      },
    ];
  }
  const first = chain[0];
  const last = chain[chain.length - 1];
  if (first === undefined || last === undefined) return [];
  if (first.from !== change.from || last.to !== change.to) {
    return [
      {
        scope,
        message:
          `spec/${change.file} has an editorial chain that does not span the released hash to the current one — the byte change is unaccounted for` +
          " — record re-locks spanning the released hash to the current one, or bump the revision",
      },
    ];
  }
  return [];
}

export interface WorkspacePackage {
  /** Repository-relative path to the package manifest, for the message. */
  readonly path: string;
  readonly name: string;
  readonly version: string;
  readonly isPrivate: boolean;
  readonly deps: Readonly<Record<string, string>>;
}

const PACKAGE_ROW = /^\|\s*`([^`]+)`\s*\|/gmu;

function listedPackageNames(doc: string): readonly string[] {
  return Array.from(doc.matchAll(PACKAGE_ROW), (match) => match[1]).filter(
    (name): name is string => name !== undefined,
  );
}

function setProblems(
  scope: string,
  label: string,
  expected: readonly string[],
  actual: readonly string[],
): Problem[] {
  const expectedSet = new Set(expected);
  const actualSet = new Set(actual);
  const missing = [...expectedSet].filter((value) => !actualSet.has(value)).toSorted();
  const extra = [...actualSet].filter((value) => !expectedSet.has(value)).toSorted();
  if (
    missing.length === 0 &&
    extra.length === 0 &&
    expected.length === expectedSet.size &&
    actual.length === actualSet.size
  )
    return [];
  const detail = [
    ...(missing.length > 0 ? [`missing ${missing.join(", ")}`] : []),
    ...(extra.length > 0 ? [`unexpected ${extra.join(", ")}`] : []),
    ...(expected.length !== expectedSet.size ? ["duplicate release inventory entry"] : []),
    ...(actual.length !== actualSet.size ? [`duplicate ${label} entry`] : []),
  ];
  return [
    {
      scope,
      message:
        `${label} disagrees with release inventory: ${detail.join("; ")}` +
        " — align them in tooling/release/published-packages.ts",
    },
  ];
}

/**
 * The release inventory, workspace manifests, and published-packages spec
 * describe one set. Checking them together prevents a package from becoming
 * installable without lockstep publication, or documented without publication.
 */
export function checkPublishedPackageContract(
  releasePackages: readonly PublishedPackage[],
  packages: readonly WorkspacePackage[],
  packagesSpec: string,
): Problem[] {
  const problems: Problem[] = [];
  const scope = "published-packages";
  const byPath = new Map(packages.map((pkg) => [pkg.path.replace(/\/package\.json$/u, ""), pkg]));
  const listed = releasePackages.map((pkg) => pkg.name);
  const publishable = packages.filter((pkg) => !pkg.isPrivate).map((pkg) => pkg.name);

  problems.push(...setProblems(scope, "workspace publishable package set", publishable, listed));
  problems.push(
    ...setProblems(
      scope,
      "spec/packages.md published package table",
      listed,
      listedPackageNames(packagesSpec),
    ),
  );

  for (const released of releasePackages) {
    const pkg = byPath.get(released.path);
    if (pkg === undefined) {
      problems.push({
        scope,
        message:
          `release inventory path ${released.path} is not a workspace package` +
          " — remove it from tooling/release/published-packages.ts or add the workspace package",
      });
    } else if (pkg.name !== released.name) {
      problems.push({
        scope,
        message:
          `release inventory names ${released.path} as ${released.name}, manifest names it ${pkg.name}` +
          " — align the names",
      });
    } else if (pkg.isPrivate) {
      problems.push({
        scope,
        message:
          `release inventory includes private package ${released.name}` +
          " — remove it from tooling/release/published-packages.ts",
      });
    }
  }
  return problems;
}

/**
 * Lockstep: every publishable package carries the product version, and every
 * dependency on a publishable package is pinned exactly. Private incubator
 * packages may pin other private packages at 0.0.0 because they are not yet
 * installable or publishable.
 */
export function checkLockstep(
  productVersion: string,
  packages: readonly WorkspacePackage[],
): Problem[] {
  const problems: Problem[] = [];
  const scope = "lockstep";
  const internal = new Map(packages.map((p) => [p.name, p]));

  for (const pkg of packages) {
    if (pkg.isPrivate) {
      if (pkg.version !== "0.0.0") {
        problems.push({
          scope,
          message: `${pkg.path}: private package is at ${pkg.version} — unpublished packages stay at 0.0.0 so nothing invites a dependency`,
        });
      }
    } else if (pkg.version !== productVersion) {
      problems.push({
        scope,
        message: `${pkg.path}: ${pkg.name} is at ${pkg.version}, product is at ${productVersion} — publishable packages version in lockstep`,
      });
    }

    for (const [dep, range] of Object.entries(pkg.deps)) {
      const dependency = internal.get(dep);
      if (dependency === undefined) continue;
      if (pkg.isPrivate && dependency.isPrivate && range === "0.0.0") continue;
      if (range !== productVersion) {
        problems.push({
          scope,
          message: `${pkg.path}: depends on ${dep}@${range} — internal pins are exact, use ${productVersion}`,
        });
      }
    }
  }
  return problems;
}
