import {
  closeSync,
  fsyncSync,
  fstatSync,
  lstatSync,
  linkSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const RELEASE_CANDIDATE_OUTPUT_MARKER = ".sytui-release-candidate-owner.json";
export const RELEASE_CANDIDATE_PUBLICATION_SCHEMA_VERSION = 1;

const OUTPUT_KIND = "sytui-release-candidate-output";
const JOURNAL_KIND = "sytui-release-candidate-publication";
const LOCK_KIND = "sytui-release-candidate-lock";
const LOCK_SCHEMA_VERSION = 1;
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

function statIdentity(stats) {
  return `${String(stats.dev)}:${String(stats.ino)}`;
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
      if (stats.isSymbolicLink() && dirname(current) !== dirname(dirname(current))) {
        throw new Error(`release candidate path contains a symbolic link: ${current}`);
      }
      if (!stats.isDirectory()) {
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

function assertSafePublicationPath(path) {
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

function readOwnedOutput(directory, expectedOutput) {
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

export function destinationExists(directory) {
  try {
    assertSafePublicationPath(directory);
    const stats = lstatSync(directory);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new Error(`candidate output is not a regular directory: ${directory}`);
    }
    readOwnedOutput(directory, directory);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

export function cleanupPath(path, io) {
  try {
    assertSafePublicationPath(path);
    io.remove(path, { force: true, recursive: true });
    return null;
  } catch (error) {
    return error;
  }
}

export function writeOwnershipMarker(directory, output) {
  writeFileSync(markerPath(directory), `${JSON.stringify(markerPayload(output))}\n`, {
    mode: 0o600,
  });
}

export function journalPath(parent, name) {
  return join(parent, `.${name}.sytui-release-candidate-journal.json`);
}

export function lockPath(parent, name) {
  return join(parent, `.${name}.sytui-release-candidate.lock`);
}

function temporaryPath(parent, name, path) {
  return (
    typeof path === "string" &&
    resolve(dirname(path)) === resolve(parent) &&
    basename(path).startsWith(`.${name}.sytui-release-candidate-`)
  );
}

function backupPath(parent, name, path) {
  return (
    typeof path === "string" &&
    resolve(dirname(path)) === resolve(parent) &&
    basename(path).startsWith(`.${name}.sytui-release-candidate-backup-`)
  );
}

function validJournalPath(path, parent, name, kind) {
  return kind(parent, name, path);
}

export function readJournal(path, output, parent, name) {
  let stats;
  try {
    stats = lstatSync(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error("release candidate journal is not a regular file");
  }
  let journal;
  try {
    journal = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error("release candidate publication journal is malformed", { cause: error });
  }
  if (
    journal?.kind !== JOURNAL_KIND ||
    journal.schemaVersion !== RELEASE_CANDIDATE_PUBLICATION_SCHEMA_VERSION ||
    journal.output !== output ||
    !validJournalPath(journal.temporary, parent, name, temporaryPath) ||
    (journal.backup !== null && !validJournalPath(journal.backup, parent, name, backupPath))
  ) {
    throw new Error("release candidate publication journal is untrusted");
  }
  if (
    !["prepared", "backup-move", "backup-moved", "install", "installed"].includes(journal.phase)
  ) {
    throw new Error("release candidate publication journal has an unsupported phase");
  }
  return journal;
}

export function writeJournal(path, state) {
  const staging = mkdtempSync(join(dirname(path), `.${basename(path)}-`));
  try {
    writeFileSync(
      join(staging, basename(path)),
      `${JSON.stringify({
        ...state,
        kind: JOURNAL_KIND,
        schemaVersion: RELEASE_CANDIDATE_PUBLICATION_SCHEMA_VERSION,
      })}\n`,
      { mode: 0o600 },
    );
    renameSync(join(staging, basename(path)), path);
  } finally {
    rmSync(staging, { force: true, recursive: true });
  }
}

export function removeJournal(path) {
  try {
    assertSafePublicationPath(path);
    unlinkSync(path);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }
}

function lockOwnerToken() {
  return randomBytes(32).toString("hex");
}

function lockSnapshot(path, expectedOutput) {
  assertSafePublicationPath(path);
  const descriptor = openSync(path, "r");
  try {
    const descriptorStats = fstatSync(descriptor);
    const pathStats = lstatSync(path);
    if (pathStats.isSymbolicLink() || statIdentity(pathStats) !== statIdentity(descriptorStats)) {
      throw new Error("release candidate publication lock changed while it was being read");
    }
    let payload;
    try {
      payload = JSON.parse(readFileSync(descriptor, "utf8"));
    } catch (error) {
      throw new Error("release candidate publication lock is malformed", { cause: error });
    }
    if (
      payload?.kind !== LOCK_KIND ||
      payload.schemaVersion !== LOCK_SCHEMA_VERSION ||
      (expectedOutput !== undefined && payload.output !== expectedOutput) ||
      !Number.isSafeInteger(payload.pid) ||
      payload.pid <= 0 ||
      typeof payload.ownerToken !== "string" ||
      !/^[a-f0-9]{64}$/u.test(payload.ownerToken)
    ) {
      throw new Error("release candidate publication lock is malformed");
    }
    const finalStats = fstatSync(descriptor);
    if (statIdentity(finalStats) !== statIdentity(descriptorStats)) {
      throw new Error("release candidate publication lock changed while it was being read");
    }
    return Object.freeze({ payload, stats: descriptorStats });
  } finally {
    closeSync(descriptor);
  }
}

function lockIsAlive(snapshot) {
  const { pid } = snapshot.payload;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    return true;
  }
}

function sameLock(snapshot, expected) {
  return (
    statIdentity(snapshot.stats) === statIdentity(expected.stats) &&
    snapshot.payload.ownerToken === expected.payload.ownerToken &&
    snapshot.payload.output === expected.payload.output
  );
}

function unlinkOwnedLock(path, expected) {
  try {
    const current = lockSnapshot(path, expected.payload.output);
    if (!sameLock(current, expected)) return false;
    unlinkSync(path);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    return false;
  }
}

function unlinkByIdentity(path, expectedStats) {
  try {
    const current = lstatSync(path);
    if (current.isSymbolicLink() || statIdentity(current) !== statIdentity(expectedStats))
      return false;
    unlinkSync(path);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    return false;
  }
}

function restoreQuarantinedLock(quarantine, path) {
  try {
    lstatSync(path);
    return false;
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") return false;
  }
  try {
    linkSync(quarantine, path);
    unlinkSync(quarantine);
    return true;
  } catch {
    return false;
  }
}

function quarantinePath(path, token, purpose) {
  return `${path}.${purpose}-${token}`;
}

function openOwnedLock(path, output, token) {
  assertSafePublicationPath(path);
  const descriptor = openSync(path, "wx", 0o600);
  let stats;
  try {
    writeSync(
      descriptor,
      `${JSON.stringify({
        kind: LOCK_KIND,
        output,
        ownerToken: token,
        pid: process.pid,
        schemaVersion: LOCK_SCHEMA_VERSION,
      })}\n`,
    );
    fsyncSync(descriptor);
    stats = fstatSync(descriptor);
    const pathStats = lstatSync(path);
    if (pathStats.isSymbolicLink() || statIdentity(pathStats) !== statIdentity(stats)) {
      throw new Error("release candidate publication lock changed while it was being created");
    }
    return Object.freeze({ descriptor, stats });
  } catch (error) {
    stats ??= fstatSync(descriptor);
    closeSync(descriptor);
    unlinkByIdentity(path, stats);
    throw error;
  }
}

function takeOverStaleLock(path, output, stale, token) {
  const quarantine = quarantinePath(path, token, "stale");
  let moved = false;
  try {
    const latest = lockSnapshot(path, output);
    if (!sameLock(latest, stale)) return null;
    renameSync(path, quarantine);
    moved = true;
    const quarantined = lockSnapshot(quarantine, output);
    if (!sameLock(quarantined, stale)) {
      restoreQuarantinedLock(quarantine, path);
      return null;
    }
    let owned;
    try {
      owned = openOwnedLock(path, output, token);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
      unlinkOwnedLock(quarantine, quarantined);
      return null;
    }
    unlinkOwnedLock(quarantine, quarantined);
    return owned;
  } catch (error) {
    if (moved) {
      try {
        const quarantined = lockSnapshot(quarantine);
        if (sameLock(quarantined, stale)) unlinkOwnedLock(quarantine, quarantined);
        else restoreQuarantinedLock(quarantine, path);
      } catch {
        restoreQuarantinedLock(quarantine, path);
      }
    }
    throw error;
  }
}

function releaseOwnedLock(path, output, descriptor, token) {
  let descriptorStats;
  try {
    descriptorStats = fstatSync(descriptor);
    const current = lockSnapshot(path, output);
    if (
      statIdentity(current.stats) !== statIdentity(descriptorStats) ||
      current.payload.ownerToken !== token
    ) {
      return;
    }
    const quarantine = quarantinePath(path, token, "release");
    renameSync(path, quarantine);
    try {
      const moved = lockSnapshot(quarantine, output);
      if (
        statIdentity(moved.stats) === statIdentity(descriptorStats) &&
        moved.payload.ownerToken === token
      ) {
        unlinkOwnedLock(quarantine, moved);
      } else {
        restoreQuarantinedLock(quarantine, path);
      }
    } catch (error) {
      restoreQuarantinedLock(quarantine, path);
      throw error;
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    if (error instanceof Error && error.message.includes("changed while it was being read")) return;
    throw error;
  }
}

export function acquireLock(path, output) {
  const token = lockOwnerToken();
  for (let attempt = 0; attempt < 16; attempt += 1) {
    try {
      const owned = openOwnedLock(path, output, token);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          releaseOwnedLock(path, output, owned.descriptor, token);
        } finally {
          closeSync(owned.descriptor);
        }
      };
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
      let existing;
      try {
        existing = lockSnapshot(path, output);
      } catch (snapshotError) {
        if (
          snapshotError instanceof Error &&
          "code" in snapshotError &&
          snapshotError.code === "ENOENT"
        ) {
          continue;
        }
        throw snapshotError;
      }
      if (lockIsAlive(existing)) {
        throw new Error(`release candidate output is already being published: ${output}`, {
          cause: error,
        });
      }
      const takeover = takeOverStaleLock(path, output, existing, token);
      if (takeover === null) continue;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          releaseOwnedLock(path, output, takeover.descriptor, token);
        } finally {
          closeSync(takeover.descriptor);
        }
      };
    }
  }
  throw new Error("release candidate publication lock changed during stale takeover");
}

export function recoverPublication(journalFile, journal, output, io) {
  if (journal === null) return;
  const backup = journal.backup;
  const outputExists = destinationExists(output);
  if (backup !== null) {
    let backupExists = false;
    try {
      lstatSync(backup);
      backupExists = true;
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    }
    if (backupExists) readOwnedOutput(backup, output);
    if (!outputExists && backupExists) io.rename(backup, output);
    else if (outputExists && backupExists) {
      const cleanupError = cleanupPath(backup, io);
      if (cleanupError !== null)
        throw new Error("candidate stale rollback retained", { cause: cleanupError });
    }
  }
  let temporaryExists = false;
  try {
    lstatSync(journal.temporary);
    temporaryExists = true;
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }
  if (temporaryExists) {
    const cleanupError = cleanupPath(journal.temporary, io);
    if (cleanupError !== null)
      throw new Error("candidate temporary staging retained", { cause: cleanupError });
  }
  removeJournal(journalFile);
}
