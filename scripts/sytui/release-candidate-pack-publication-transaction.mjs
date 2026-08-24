import { lstatSync } from "node:fs";
import { join } from "node:path";
import { writeArtifact, writeReleaseCandidateReceipt } from "./release-candidate-pack-support.mjs";
import { readOwnedOutput, statIdentity } from "./release-candidate-pack-publication-ownership.mjs";
import {
  cleanupPath,
  destinationExists,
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

export function runPublicationTransaction(options) {
  const { artifact, io, journalFile, name, output, parent, parentGuard, receipt, tarballs } =
    options;
  let temporary;
  let backup;
  let backupOwned = false;
  let backupMoveAttempted = false;
  let installed = false;
  try {
    recoverPublication(
      journalFile,
      readJournal(journalFile, output, parent, name, parentGuard),
      output,
      io,
      parentGuard,
    );
    temporary = guarded(parentGuard, () =>
      io.mkdtemp(join(parent, `.${name}.sytui-release-candidate-`)),
    );
    writeJournal(journalFile, { backup: null, output, phase: "prepared", temporary }, parentGuard);
    guarded(parentGuard, () => writeArtifact(temporary, artifact, tarballs));
    guarded(parentGuard, () => writeReleaseCandidateReceipt(temporary, receipt));
    writeOwnershipMarker(temporary, output, parentGuard);
    if (destinationExists(output, parentGuard)) {
      const outputIdentity = statIdentity(lstatSync(output));
      backup = guarded(parentGuard, () =>
        io.mkdtemp(join(parent, `.${name}.sytui-release-candidate-backup-`)),
      );
      const cleanupError = cleanupPath(backup, io, parentGuard);
      if (cleanupError !== null) throw withCause("candidate rollback setup failed", cleanupError);
      writeJournal(journalFile, { backup, output, phase: "backup-move", temporary }, parentGuard);
      backupMoveAttempted = true;
      guarded(parentGuard, () => io.rename(output, backup));
      parentGuard.assertCurrent();
      const movedStats = lstatSync(backup);
      if (statIdentity(movedStats) !== outputIdentity) {
        throw new Error("candidate output changed while being moved");
      }
      readOwnedOutput(backup, output, parentGuard);
      backupOwned = true;
      writeJournal(journalFile, { backup, output, phase: "backup-moved", temporary }, parentGuard);
    }
    writeJournal(
      journalFile,
      { backup: backup ?? null, output, phase: "install", temporary },
      parentGuard,
    );
    guarded(parentGuard, () => io.rename(temporary, output));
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
      failure,
      installed,
      temporary,
    });
  }
  return Object.freeze({
    backup,
    backupMoveAttempted,
    backupOwned,
    failure: null,
    installed,
    temporary,
  });
}
