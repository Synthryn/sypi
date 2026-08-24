import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

import { writeArtifact, writeReleaseCandidateReceipt } from "./release-candidate-pack-support.mjs";
import {
  acquireLock,
  assertArtifactOutput,
  cleanupPath,
  destinationExists,
  journalPath,
  lockPath,
  readJournal,
  recoverPublication,
  removeJournal,
  writeJournal,
  writeOwnershipMarker,
} from "./release-candidate-pack-publication-safety.mjs";

const DEFAULT_IO = Object.freeze({
  mkdtemp: mkdtempSync,
  remove: rmSync,
  rename: renameSync,
});
const withCause = (message, cause) => new Error(message, { cause });

export function publishReleaseCandidate(directory, artifact, receipt, tarballs, ioOverrides = {}) {
  const { output, parent, name } = assertArtifactOutput(directory);
  mkdirSync(parent, { recursive: true });
  const io = { ...DEFAULT_IO, ...ioOverrides };
  const lockFile = lockPath(parent, name);
  const journalFile = journalPath(parent, name);
  const releaseLock = acquireLock(lockFile, output);
  let temporary;
  let backup;
  let backupOwned = false;
  let installed = false;
  let failure = null;
  try {
    recoverPublication(journalFile, readJournal(journalFile, output, parent, name), output, io);
    temporary = io.mkdtemp(join(parent, `.${name}.sytui-release-candidate-`));
    writeJournal(journalFile, { backup: null, output, phase: "prepared", temporary });
    writeArtifact(temporary, artifact, tarballs);
    writeReleaseCandidateReceipt(temporary, receipt);
    writeOwnershipMarker(temporary, output);
    if (destinationExists(output)) {
      backup = io.mkdtemp(join(parent, `.${name}.sytui-release-candidate-backup-`));
      const cleanupError = cleanupPath(backup, io);
      if (cleanupError !== null) throw withCause("candidate rollback setup failed", cleanupError);
      writeJournal(journalFile, { backup, output, phase: "backup-move", temporary });
      io.rename(output, backup);
      backupOwned = true;
      writeJournal(journalFile, { backup, output, phase: "backup-moved", temporary });
    }
    writeJournal(journalFile, { backup: backup ?? null, output, phase: "install", temporary });
    io.rename(temporary, output);
    installed = true;
    writeJournal(journalFile, { backup: backup ?? null, output, phase: "installed", temporary });
  } catch (cause) {
    failure = cause;
  }
  if (failure === null && backupOwned) {
    const cleanupError = cleanupPath(backup, io);
    if (cleanupError !== null) {
      failure = withCause(`candidate stale rollback retained at ${backup}`, cleanupError);
    } else backupOwned = false;
  }
  if (failure !== null && backupOwned) {
    let rollbackError = installed ? cleanupPath(output, io) : null;
    if (rollbackError === null) {
      installed = false;
      try {
        io.rename(backup, output);
        backupOwned = false;
      } catch (cause) {
        rollbackError = cause;
      }
    }
    if (rollbackError !== null) {
      failure = withCause(`rollback failed; previous output retained at ${backup}`, rollbackError);
    }
  }
  const backupCleanupError = backup !== undefined && !backupOwned ? cleanupPath(backup, io) : null;
  if (backupCleanupError !== null) {
    failure = withCause(`candidate rollback staging retained at ${backup}`, backupCleanupError);
  }
  const temporaryCleanupError = temporary === undefined ? null : cleanupPath(temporary, io);
  try {
    if (
      (failure === null && !backupOwned) ||
      (failure !== null &&
        !backupOwned &&
        !installed &&
        backupCleanupError === null &&
        temporaryCleanupError === null)
    ) {
      removeJournal(journalFile);
    }
    if (failure !== null) {
      if (temporaryCleanupError !== null) failure = withCause("temporary retained", failure);
      throw failure;
    }
    if (temporaryCleanupError !== null)
      throw withCause("temporary retained", temporaryCleanupError);
  } finally {
    releaseLock();
  }
}
