import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const RELEASE_CANDIDATE_OUTPUT_MARKER = ".sytui-release-candidate-owner.json";
export const RELEASE_CANDIDATE_PUBLICATION_SCHEMA_VERSION = 1;

const OUTPUT_KIND = "sytui-release-candidate-output";
const JOURNAL_KIND = "sytui-release-candidate-publication";
const ROOT = resolve(import.meta.dirname, "../..");

function isWithin(path, root) {
  const child = relative(root, path);
  return (
    child.length === 0 || (!child.startsWith(`..${sep}`) && child !== ".." && !isAbsolute(child))
  );
}

function assertDirectoryAncestors(path) {
  let current = resolve(path);
  while (true) {
    try {
      const stats = lstatSync(current);
      if (stats.isSymbolicLink()) {
        throw new Error(`release candidate path contains a symbolic link: ${current}`);
      }
      if (!stats.isDirectory()) {
        throw new Error(`release candidate path is not a directory: ${current}`);
      }
      return;
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") {
        throw error;
      }
      const parent = dirname(current);
      if (parent === current) return;
      current = parent;
    }
  }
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
  if (isWithin(output, ROOT) || isWithin(ROOT, output)) {
    throw new Error(
      "release candidate output must not contain or be inside the repository checkout",
    );
  }
  assertDirectoryAncestors(parent);
  return Object.freeze({ output, parent, name: basename(output) });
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
    unlinkSync(path);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }
}

function lockIsAlive(path) {
  let payload;
  try {
    payload = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error("release candidate publication lock is malformed", { cause: error });
  }
  if (!Number.isSafeInteger(payload?.pid) || payload.pid <= 0) {
    throw new Error("release candidate publication lock has no valid owner");
  }
  try {
    process.kill(payload.pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    return true;
  }
}

export function acquireLock(path, output) {
  let descriptor;
  try {
    descriptor = openSync(path, "wx", 0o600);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
    if (lockIsAlive(path)) {
      throw new Error(`release candidate output is already being published: ${output}`, {
        cause: error,
      });
    }
    unlinkSync(path);
    descriptor = openSync(path, "wx", 0o600);
  }
  try {
    writeSync(descriptor, `${JSON.stringify({ output, pid: process.pid })}\n`);
    fsyncSync(descriptor);
  } catch (error) {
    closeSync(descriptor);
    unlinkSync(path);
    throw error;
  }
  return () => {
    closeSync(descriptor);
    removeJournal(path);
  };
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
