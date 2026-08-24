import { join } from "node:path";
import { writeArtifact, writeReleaseCandidateReceipt } from "./release-candidate-pack-support.mjs";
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
      backup = guarded(parentGuard, () =>
        io.mkdtemp(join(parent, `.${name}.sytui-release-candidate-backup-`)),
      );
      const cleanupError = cleanupPath(backup, io, parentGuard);
      if (cleanupError !== null) throw withCause("candidate rollback setup failed", cleanupError);
      writeJournal(journalFile, { backup, output, phase: "backup-move", temporary }, parentGuard);
      guarded(parentGuard, () => io.rename(output, backup));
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
    return Object.freeze({ backup, backupOwned, failure, installed, temporary });
  }
  return Object.freeze({ backup, backupOwned, failure: null, installed, temporary });
}
