import { renameSync } from "node:fs";
import { join } from "node:path";
import { writeArtifact, writeReleaseCandidateReceipt } from "./release-candidate-pack-support.mjs";
import {
  ownedOutputIdentity,
  pathIdentity,
} from "./release-candidate-pack-publication-ownership.mjs";
import {
  cleanupPath,
  readJournal,
  recoverPublication,
  writeJournal,
  writeOwnershipMarker,
} from "./release-candidate-pack-publication-safety.mjs";

const withCause = (message, cause) => new Error(message, { cause });

function guarded(parentGuard, operation) {
  parentGuard.assertCurrent();
  const result = operation();
  parentGuard.assertCurrent();
  return result;
}

function movePath(source, target, io, parentGuard) {
  parentGuard.assertCurrent();
  if (io.rename === renameSync) parentGuard.renamePath(source, target);
  else {
    io.rename(source, target);
    parentGuard.sync();
  }
  parentGuard.assertCurrent();
}

export function runPublicationTransaction(options) {
  const { artifact, io, journalFile, name, output, parent, parentGuard, receipt, tarballs } =
    options;
  let temporary;
  let backup;
  let backupOwned = false;
  let backupMoveAttempted = false;
  let installed = false;
  let candidateIdentity;
  let backupIdentity;
  let expectedOutputIdentity;
  try {
    recoverPublication(
      journalFile,
      readJournal(journalFile, output, parent, name, parentGuard),
      output,
      io,
      parentGuard,
    );
    expectedOutputIdentity = pathIdentity(output, parentGuard);
    if (expectedOutputIdentity !== null) {
      expectedOutputIdentity = ownedOutputIdentity(output, output, parentGuard);
    }
    temporary = guarded(parentGuard, () =>
      io.mkdtemp(join(parent, `.${name}.sytui-release-candidate-`)),
    );
    parentGuard.sync();
    writeJournal(journalFile, { backup: null, output, phase: "prepared", temporary }, parentGuard);
    guarded(parentGuard, () => writeArtifact(temporary, artifact, tarballs));
    guarded(parentGuard, () => writeReleaseCandidateReceipt(temporary, receipt));
    writeOwnershipMarker(temporary, output, parentGuard);
    const temporaryIdentity = ownedOutputIdentity(temporary, output, parentGuard);
    if (expectedOutputIdentity !== null) {
      const outputIdentity = ownedOutputIdentity(output, output, parentGuard);
      if (outputIdentity !== expectedOutputIdentity) {
        throw new Error("candidate output changed before being moved");
      }
      backup = guarded(parentGuard, () =>
        io.mkdtemp(join(parent, `.${name}.sytui-release-candidate-backup-`)),
      );
      parentGuard.sync();
      const cleanupError = cleanupPath(backup, io, parentGuard);
      if (cleanupError !== null) throw withCause("candidate rollback setup failed", cleanupError);
      writeJournal(journalFile, { backup, output, phase: "backup-move", temporary }, parentGuard);
      backupMoveAttempted = true;
      movePath(output, backup, io, parentGuard);
      backupIdentity = pathIdentity(backup, parentGuard);
      if (backupIdentity !== outputIdentity) {
        throw new Error("candidate output changed while being moved");
      }
      backupIdentity = ownedOutputIdentity(backup, output, parentGuard);
      backupOwned = true;
      writeJournal(journalFile, { backup, output, phase: "backup-moved", temporary }, parentGuard);
    } else if (pathIdentity(output, parentGuard) !== null) {
      throw new Error("candidate output appeared before installation");
    }
    writeJournal(
      journalFile,
      { backup: backup ?? null, output, phase: "install", temporary },
      parentGuard,
    );
    movePath(temporary, output, io, parentGuard);
    candidateIdentity = pathIdentity(output, parentGuard);
    if (candidateIdentity !== temporaryIdentity) {
      throw new Error("candidate output changed during installation");
    }
    candidateIdentity = ownedOutputIdentity(output, output, parentGuard);
    installed = true;
    writeJournal(
      journalFile,
      { backup: backup ?? null, output, phase: "installed", temporary },
      parentGuard,
    );
  } catch (failure) {
    return Object.freeze({
      backup,
      backupMoveAttempted,
      backupOwned,
      backupIdentity,
      candidateIdentity,
      expectedOutputIdentity,
      failure,
      installed,
      temporary,
    });
  }
  return Object.freeze({
    backup,
    backupMoveAttempted,
    backupOwned,
    backupIdentity,
    candidateIdentity,
    expectedOutputIdentity,
    failure: null,
    installed,
    temporary,
  });
}
