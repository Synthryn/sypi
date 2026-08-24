import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";

import {
  acquireLock,
  assertArtifactOutput,
  cleanupPath,
  createPublicationParentGuard,
  journalPath,
  lockPath,
  removeJournal,
} from "./release-candidate-pack-publication-safety.mjs";
import { runPublicationTransaction } from "./release-candidate-pack-publication-transaction.mjs";

const DEFAULT_IO = Object.freeze({
  mkdtemp: mkdtempSync,
  remove: rmSync,
  rename: renameSync,
});
const withCause = (message, cause) => new Error(message, { cause });

export function publishReleaseCandidate(directory, artifact, receipt, tarballs, ioOverrides = {}) {
  const initial = assertArtifactOutput(directory);
  const { output, parent, name } = initial;
  mkdirSync(parent, { recursive: true });
  const validated = assertArtifactOutput(output);
  const parentGuard = createPublicationParentGuard(
    validated.parent,
    validated.canonicalParent,
    validated.parentIdentity,
  );
  const io = { ...DEFAULT_IO, ...ioOverrides };
  const lockFile = lockPath(parent, name);
  const journalFile = journalPath(parent, name);
  let releaseLock;
  try {
    releaseLock = acquireLock(lockFile, output, parentGuard);
  } catch (error) {
    parentGuard.close();
    throw error;
  }
  let temporary;
  let backup;
  let backupMoveAttempted = false;
  let backupOwned = false;
  let installed = false;
  let failure = null;
  const transaction = runPublicationTransaction({
    artifact,
    io,
    journalFile,
    name,
    output,
    parent,
    parentGuard,
    receipt,
    tarballs,
  });
  temporary = transaction.temporary;
  backup = transaction.backup;
  backupMoveAttempted = transaction.backupMoveAttempted;
  backupOwned = transaction.backupOwned;
  installed = transaction.installed;
  failure = transaction.failure;
  if (failure === null && backupOwned) {
    const cleanupError = cleanupPath(backup, io, parentGuard);
    if (cleanupError !== null) {
      failure = withCause(`candidate stale rollback retained at ${backup}`, cleanupError);
    } else backupOwned = false;
  }
  if (failure !== null && backupOwned) {
    let rollbackError = installed ? cleanupPath(output, io, parentGuard) : null;
    if (rollbackError === null) {
      installed = false;
      try {
        parentGuard.assertCurrent();
        io.rename(backup, output);
        parentGuard.assertCurrent();
        backupMoveAttempted = false;
        backupOwned = false;
      } catch (cause) {
        rollbackError = cause;
      }
    }
    if (rollbackError !== null) {
      failure = withCause(`rollback failed; previous output retained at ${backup}`, rollbackError);
    }
  }
  const backupCleanupError =
    backup !== undefined && !backupOwned && !backupMoveAttempted
      ? cleanupPath(backup, io, parentGuard)
      : null;
  if (backupCleanupError !== null) {
    failure = withCause(`candidate rollback staging retained at ${backup}`, backupCleanupError);
  }
  const temporaryCleanupError =
    temporary === undefined ? null : cleanupPath(temporary, io, parentGuard);
  try {
    if (
      (failure === null && !backupOwned) ||
      (failure !== null &&
        !backupOwned &&
        !backupMoveAttempted &&
        !installed &&
        backupCleanupError === null &&
        temporaryCleanupError === null)
    ) {
      removeJournal(journalFile, parentGuard);
    }
    if (failure !== null) {
      if (temporaryCleanupError !== null) failure = withCause("temporary retained", failure);
      throw failure;
    }
    if (temporaryCleanupError !== null)
      throw withCause("temporary retained", temporaryCleanupError);
  } finally {
    try {
      releaseLock();
    } finally {
      parentGuard.close();
    }
  }
}
