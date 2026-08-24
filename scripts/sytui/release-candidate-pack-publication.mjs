import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";

import {
  acquireLock,
  assertArtifactOutput,
  cleanupPath,
  createPublicationParentGuard,
  journalPath,
  lockPath,
  ownedOutputIdentity,
  pathIdentity,
  removeJournal,
} from "./release-candidate-pack-publication-safety.mjs";
import { runPublicationTransaction } from "./release-candidate-pack-publication-transaction.mjs";

const DEFAULT_IO = Object.freeze({
  mkdtemp: mkdtempSync,
  remove: rmSync,
  rename: renameSync,
});
const withCause = (message, cause) => new Error(message, { cause });

function movePath(source, target, io, parentGuard) {
  parentGuard.assertCurrent();
  if (io.rename === renameSync) parentGuard.renamePath(source, target);
  else {
    io.rename(source, target);
    parentGuard.sync();
  }
  parentGuard.assertCurrent();
}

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
  let backupIdentity;
  let candidateIdentity;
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
  backupIdentity = transaction.backupIdentity;
  candidateIdentity = transaction.candidateIdentity;
  installed = transaction.installed;
  failure = transaction.failure;
  if (failure === null) {
    try {
      if (
        candidateIdentity === undefined ||
        ownedOutputIdentity(output, output, parentGuard) !== candidateIdentity
      ) {
        throw new Error("candidate output changed after installation");
      }
    } catch (error) {
      failure = error;
    }
  }
  if (failure === null && backupOwned) {
    const cleanupError = cleanupPath(backup, io, parentGuard, backupIdentity);
    if (cleanupError !== null) {
      failure = withCause(`candidate stale rollback retained at ${backup}`, cleanupError);
    } else backupOwned = false;
  }
  if (failure !== null && backupOwned) {
    let rollbackError = null;
    try {
      if (installed) {
        const currentIdentity = pathIdentity(output, parentGuard);
        if (currentIdentity !== candidateIdentity) {
          rollbackError = new Error("rollback refused to replace changed candidate output");
        } else {
          rollbackError = cleanupPath(output, io, parentGuard, candidateIdentity);
          if (rollbackError === null) installed = false;
        }
      }
      if (rollbackError === null && !installed) {
        const currentIdentity = pathIdentity(output, parentGuard);
        if (currentIdentity !== null) {
          rollbackError = new Error("rollback refused to replace changed candidate output");
        }
      }
      if (rollbackError === null) {
        installed = false;
        try {
          movePath(backup, output, io, parentGuard);
          if (ownedOutputIdentity(output, output, parentGuard) !== backupIdentity) {
            throw new Error("rollback output changed while being restored");
          }
          backupMoveAttempted = false;
          backupOwned = false;
        } catch (cause) {
          rollbackError = cause;
        }
      }
    } catch (cause) {
      rollbackError = cause;
    }
    if (rollbackError !== null) {
      failure = withCause(`rollback failed; previous output retained at ${backup}`, rollbackError);
    }
  }
  if (failure === null) {
    try {
      if (
        candidateIdentity === undefined ||
        ownedOutputIdentity(output, output, parentGuard) !== candidateIdentity
      ) {
        throw new Error("candidate output changed before publication completed");
      }
    } catch (error) {
      failure = error;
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
