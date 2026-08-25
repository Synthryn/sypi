import { lstatSync, readFileSync, unlinkSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import {
  assertSafePublicationPath,
  RELEASE_CANDIDATE_PUBLICATION_SCHEMA_VERSION,
} from "./release-candidate-pack-publication-ownership.mjs";
import { JOURNAL_KIND } from "./release-candidate-pack-publication-journal-write.mjs";
import { syncDirectory } from "./release-candidate-pack-publication-durability.mjs";
export { writeJournal } from "./release-candidate-pack-publication-journal-write.mjs";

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

export function readJournal(path, output, parent, name, parentGuard) {
  parentGuard?.assertCurrent();
  let journal;
  try {
    const contents =
      parentGuard === undefined
        ? (() => {
            const stats = lstatSync(path);
            if (stats.isSymbolicLink() || !stats.isFile()) {
              throw new Error("release candidate journal is not a regular file");
            }
            return readFileSync(path, "utf8");
          })()
        : parentGuard.readFile(path).payload;
    journal = JSON.parse(contents);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    if (
      error instanceof Error &&
      error.message === "release candidate journal is not a regular file"
    )
      throw error;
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

export function removeJournal(path, parentGuard) {
  try {
    parentGuard?.assertCurrent();
    assertSafePublicationPath(path);
    if (parentGuard === undefined) {
      unlinkSync(path);
      syncDirectory(dirname(path));
    } else parentGuard.removePath(path);
    parentGuard?.assertCurrent();
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }
}
