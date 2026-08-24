import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  cleanupPath,
  RELEASE_CANDIDATE_PUBLICATION_SCHEMA_VERSION,
} from "./release-candidate-pack-publication-ownership.mjs";
import { syncDirectory, syncFile } from "./release-candidate-pack-publication-durability.mjs";

const parentChangedPrefix = "release candidate publication parent changed:";
export const JOURNAL_KIND = "sytui-release-candidate-publication";

export function writeJournal(path, state, parentGuard) {
  parentGuard?.assertCurrent();
  const staging = mkdtempSync(join(dirname(path), `.${basename(path)}-`));
  parentGuard?.sync();
  let failure = null;
  try {
    parentGuard?.assertCurrent();
    const stagedPath = join(staging, basename(path));
    writeFileSync(
      stagedPath,
      `${JSON.stringify({
        ...state,
        kind: JOURNAL_KIND,
        schemaVersion: RELEASE_CANDIDATE_PUBLICATION_SCHEMA_VERSION,
      })}\n`,
      { mode: 0o600 },
    );
    syncFile(stagedPath);
    syncDirectory(staging);
    parentGuard?.assertCurrent();
    const source = stagedPath;
    const destination = path;
    renameSync(source, destination);
    if (parentGuard === undefined) syncDirectory(dirname(path));
    else parentGuard.sync();
    parentGuard?.assertCurrent();
  } catch (error) {
    failure = error;
  }
  let cleanup = true;
  if (parentGuard !== undefined) {
    try {
      parentGuard.assertCurrent();
    } catch (error) {
      const changed = error instanceof Error && error.message.startsWith(parentChangedPrefix);
      if (!changed && failure === null) failure = error;
      if (changed) {
        cleanup = false;
        if (failure === null) failure = error;
      }
    }
  }
  if (cleanup) {
    const cleanupError = cleanupPath(staging, { remove: rmSync }, parentGuard);
    if (cleanupError !== null && failure === null) failure = cleanupError;
  }
  if (failure !== null) throw failure;
}
