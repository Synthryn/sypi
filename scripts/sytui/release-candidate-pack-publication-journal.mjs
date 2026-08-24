import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import {
  assertSafePublicationPath,
  RELEASE_CANDIDATE_PUBLICATION_SCHEMA_VERSION,
} from "./release-candidate-pack-publication-ownership.mjs";

const JOURNAL_KIND = "sytui-release-candidate-publication";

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
