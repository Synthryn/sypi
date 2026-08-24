import { lstatSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { syncDirectory, syncFile } from "./release-candidate-pack-publication-durability.mjs";

export const RELEASE_CANDIDATE_OUTPUT_MARKER = ".sytui-release-candidate-owner.json";
export const RELEASE_CANDIDATE_PUBLICATION_SCHEMA_VERSION = 1;

const OUTPUT_KIND = "sytui-release-candidate-output";
const ROOT = resolve(import.meta.dirname, "../..");
const CANONICAL_ROOT = realpathSync(ROOT);

function isWithin(path, root) {
  const child = relative(root, path);
  return (
    child.length === 0 || (!child.startsWith(`..${sep}`) && child !== ".." && !isAbsolute(child))
  );
}

function pathAncestors(path) {
  const ancestors = [];
  let current = resolve(path);
  while (true) {
    ancestors.push(current);
    const parent = dirname(current);
    if (parent === current) return ancestors.toReversed();
    current = parent;
  }
}

export function statIdentity(stats) {
  return `${String(stats.dev)}:${String(stats.ino)}`;
}

export function pathIdentity(path, parentGuard) {
  parentGuard?.assertCurrent();
  assertSafePublicationPath(path);
  try {
    const stats = lstatSync(path);
    if (stats.isSymbolicLink()) {
      throw new Error(`release candidate publication path is a symbolic link: ${path}`);
    }
    parentGuard?.assertCurrent();
    return statIdentity(stats);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

function assertExistingDirectoryComponents(path, allowSystemRootSymlink = false) {
  let finalStats;
  for (const ancestor of pathAncestors(path)) {
    const stats = lstatSync(ancestor);
    const systemRootSymlink =
      stats.isSymbolicLink() &&
      allowSystemRootSymlink &&
      dirname(ancestor) === dirname(dirname(ancestor));
    if (stats.isSymbolicLink() && !systemRootSymlink) {
      throw new Error(`release candidate path contains a symbolic link: ${ancestor}`);
    }
    if (!stats.isSymbolicLink() && !stats.isDirectory()) {
      throw new Error(`release candidate path is not a directory: ${ancestor}`);
    }
    finalStats = stats;
  }
  return finalStats;
}

function nearestExistingDirectory(path) {
  let current = resolve(path);
  while (true) {
    try {
      const stats = lstatSync(current);
      const systemRootSymlink =
        stats.isSymbolicLink() && dirname(current) === dirname(dirname(current));
      if (stats.isSymbolicLink() && !systemRootSymlink) {
        throw new Error(`release candidate path contains a symbolic link: ${current}`);
      }
      if (!stats.isDirectory() && !systemRootSymlink) {
        throw new Error(`release candidate path is not a directory: ${current}`);
      }
      assertExistingDirectoryComponents(current, true);
      const canonical = realpathSync(current);
      assertExistingDirectoryComponents(canonical);
      return Object.freeze({ canonical, path: current, stats });
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") {
        throw error;
      }
      const parent = dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
}

function inspectPublicationPath(path) {
  const absolute = resolve(path);
  let existing = null;
  try {
    existing = lstatSync(absolute);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }
  if (existing !== null) {
    if (existing.isSymbolicLink()) {
      throw new Error(`release candidate path contains a symbolic link: ${absolute}`);
    }
    const parent = nearestExistingDirectory(dirname(absolute));
    const canonical = existing.isDirectory()
      ? realpathSync(absolute)
      : join(parent.canonical, basename(absolute));
    if (existing.isDirectory()) assertExistingDirectoryComponents(canonical);
    return Object.freeze({
      canonical,
      exists: true,
      path: absolute,
      stats: existing,
      parent,
    });
  }
  const parent = nearestExistingDirectory(dirname(absolute));
  return Object.freeze({
    canonical: join(parent.canonical, basename(absolute)),
    exists: false,
    path: absolute,
    stats: null,
    parent,
  });
}

export function assertSafePublicationPath(path) {
  if (typeof path !== "string" || !isAbsolute(path)) {
    throw new Error("release candidate publication path must be absolute");
  }
  const inspection = inspectPublicationPath(path);
  if (
    isWithin(inspection.canonical, CANONICAL_ROOT) ||
    isWithin(CANONICAL_ROOT, inspection.canonical)
  ) {
    throw new Error("release candidate publication path must not touch the repository checkout");
  }
  return inspection;
}

export function assertArtifactOutput(directory) {
  if (typeof directory !== "string" || directory.length === 0 || !isAbsolute(directory)) {
    throw new Error("release candidate output must be an absolute dedicated artifact directory");
  }
  const output = resolve(directory);
  const parent = dirname(output);
  if (output === parent || basename(output).length === 0) {
    throw new Error("release candidate output must be a child directory");
  }
  const parentInspection = nearestExistingDirectory(parent);
  const outputInspection = inspectPublicationPath(output);
  const canonicalOutput = outputInspection.exists
    ? outputInspection.canonical
    : join(parentInspection.canonical, basename(output));
  if (isWithin(canonicalOutput, CANONICAL_ROOT) || isWithin(CANONICAL_ROOT, canonicalOutput)) {
    throw new Error(
      "release candidate output must not contain or be inside the repository checkout",
    );
  }
  return Object.freeze({
    canonicalOutput,
    canonicalParent: parentInspection.canonical,
    parentIdentity: statIdentity(parentInspection.stats),
    output,
    parent,
    name: basename(output),
  });
}

function markerPath(directory) {
  return join(directory, RELEASE_CANDIDATE_OUTPUT_MARKER);
}

function markerPayload(output) {
  return {
    kind: OUTPUT_KIND,
    output,
    schemaVersion: RELEASE_CANDIDATE_PUBLICATION_SCHEMA_VERSION,
  };
}

export function readOwnedOutput(directory, expectedOutput, parentGuard) {
  parentGuard?.assertCurrent();
  const marker = markerPath(directory);
  let markerStats;
  try {
    markerStats = lstatSync(marker);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new Error(
        `release candidate output is not a SyTUI-owned artifact directory: ${directory}`,
        { cause: error },
      );
    }
    throw error;
  }
  if (markerStats.isSymbolicLink() || !markerStats.isFile()) {
    throw new Error(`release candidate ownership marker is not a regular file: ${marker}`);
  }
  let payload;
  try {
    parentGuard?.assertCurrent();
    payload = JSON.parse(readFileSync(marker, "utf8"));
  } catch (error) {
    throw new Error(`release candidate ownership marker is malformed: ${marker}`, { cause: error });
  }
  if (
    payload?.kind !== OUTPUT_KIND ||
    payload.schemaVersion !== RELEASE_CANDIDATE_PUBLICATION_SCHEMA_VERSION ||
    payload.output !== expectedOutput
  ) {
    throw new Error(`release candidate ownership marker does not identify ${expectedOutput}`);
  }
  return true;
}

export function ownedOutputIdentity(directory, expectedOutput, parentGuard) {
  parentGuard?.assertCurrent();
  const stats = lstatSync(directory);
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new Error(`candidate output is not a regular directory: ${directory}`);
  }
  readOwnedOutput(directory, expectedOutput, parentGuard);
  parentGuard?.assertCurrent();
  const current = lstatSync(directory);
  if (statIdentity(current) !== statIdentity(stats)) {
    throw new Error(`candidate output changed while being inspected: ${directory}`);
  }
  return statIdentity(stats);
}

export function destinationExists(directory, parentGuard) {
  try {
    parentGuard?.assertCurrent();
    assertSafePublicationPath(directory);
    const stats = lstatSync(directory);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new Error(`candidate output is not a regular directory: ${directory}`);
    }
    ownedOutputIdentity(directory, directory, parentGuard);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

export function cleanupPath(path, io, parentGuard, expectedIdentity) {
  try {
    parentGuard?.assertCurrent();
    assertSafePublicationPath(path);
    if (expectedIdentity !== undefined) {
      const actual = pathIdentity(path, parentGuard);
      if (actual !== expectedIdentity) {
        throw new Error(`release candidate cleanup target changed: ${path}`);
      }
    }
    const boundPath = parentGuard?.bindPath(path) ?? path;
    if (parentGuard === undefined || io.remove !== rmSync) {
      io.remove(boundPath, { force: true, recursive: true });
      parentGuard?.assertCurrent();
    }
    parentGuard?.removePath(path, expectedIdentity);
    return null;
  } catch (error) {
    return error;
  }
}

export function writeOwnershipMarker(directory, output, parentGuard) {
  parentGuard?.assertCurrent();
  writeFileSync(markerPath(directory), `${JSON.stringify(markerPayload(output))}\n`, {
    mode: 0o600,
  });
  syncFile(markerPath(directory));
  syncDirectory(directory);
  parentGuard?.assertCurrent();
}
