import {
  closeSync,
  fstatSync,
  lstatSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname } from "node:path";

import {
  assertSafePublicationPath,
  cleanupPath,
  destinationExists,
  ownedOutputIdentity,
  statIdentity,
} from "./release-candidate-pack-publication-ownership.mjs";
import { removeJournal } from "./release-candidate-pack-publication-journal.mjs";
import { syncDirectory } from "./release-candidate-pack-publication-durability.mjs";
import { createPublicationLock } from "./release-candidate-pack-publication-lock-create.mjs";

const LOCK_KIND = "sytui-release-candidate-lock";
const LOCK_SCHEMA_VERSION = 1;

function movePath(source, target, io, parentGuard) {
  parentGuard?.assertCurrent();
  if (parentGuard !== undefined && io.rename === renameSync) parentGuard.renamePath(source, target);
  else {
    io.rename(source, target);
    if (parentGuard === undefined) syncDirectory(dirname(target));
    else parentGuard.sync();
  }
  parentGuard?.assertCurrent();
}

function lockOwnerToken() {
  return randomBytes(32).toString("hex");
}

function lockSnapshot(path, expectedOutput, parentGuard) {
  parentGuard?.assertCurrent();
  assertSafePublicationPath(path);
  let identity;
  let contents;
  if (parentGuard !== undefined) {
    const result = parentGuard.readFile(path);
    identity = result.identity;
    contents = result.payload;
  } else {
    const descriptor = openSync(path, "r");
    try {
      const descriptorStats = fstatSync(descriptor);
      const pathStats = lstatSync(path);
      if (pathStats.isSymbolicLink() || statIdentity(pathStats) !== statIdentity(descriptorStats)) {
        throw new Error("release candidate publication lock changed while it was being read");
      }
      identity = statIdentity(descriptorStats);
      contents = readFileSync(descriptor, "utf8");
      const finalStats = fstatSync(descriptor);
      if (statIdentity(finalStats) !== identity) {
        throw new Error("release candidate publication lock changed while it was being read");
      }
    } finally {
      closeSync(descriptor);
    }
  }
  let payload;
  try {
    payload = JSON.parse(contents);
  } catch (error) {
    throw new Error("release candidate publication lock is malformed", { cause: error });
  }
  if (
    payload?.kind !== LOCK_KIND ||
    payload.schemaVersion !== LOCK_SCHEMA_VERSION ||
    (expectedOutput !== undefined && payload.output !== expectedOutput) ||
    !Number.isSafeInteger(payload.pid) ||
    payload.pid <= 0 ||
    typeof payload.ownerToken !== "string" ||
    !/^[a-f0-9]{64}$/u.test(payload.ownerToken)
  ) {
    throw new Error("release candidate publication lock is malformed");
  }
  return Object.freeze({ payload, identity });
}

const snapshotIdentity = (snapshot) => snapshot.identity;

function sameLock(snapshot, expected) {
  return (
    snapshotIdentity(snapshot) === snapshotIdentity(expected) &&
    snapshot.payload.ownerToken === expected.payload.ownerToken &&
    snapshot.payload.output === expected.payload.output
  );
}

function unlinkOwnedLock(path, expected, parentGuard) {
  try {
    parentGuard?.assertCurrent();
    const current = lockSnapshot(path, expected.payload.output, parentGuard);
    if (!sameLock(current, expected)) return false;
    if (parentGuard === undefined) {
      unlinkSync(path);
      syncDirectory(dirname(path));
    } else parentGuard.removePath(path, snapshotIdentity(expected));
    parentGuard?.assertCurrent();
    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.startsWith("release candidate publication parent changed:") ||
        ("code" in error && error.code === "ENOENT"))
    )
      return false;
    return false;
  }
}

function restoreQuarantinedLock(quarantine, path, parentGuard) {
  try {
    parentGuard?.assertCurrent();
    if (parentGuard === undefined) lstatSync(path);
    else parentGuard.readFile(path);
    return false;
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") return false;
  }
  try {
    parentGuard?.assertCurrent();
    if (parentGuard === undefined) {
      linkSync(quarantine, path);
      unlinkSync(quarantine);
      syncDirectory(dirname(path));
    } else {
      parentGuard.renamePath(quarantine, path);
      parentGuard.sync();
    }
    parentGuard?.assertCurrent();
    return true;
  } catch {
    return false;
  }
}

function quarantinePath(path, token, purpose) {
  return `${path}.${purpose}-${token}`;
}

function openOwnedLock(path, output, token, parentGuard) {
  const payload = `${JSON.stringify({
    kind: LOCK_KIND,
    output,
    ownerToken: token,
    pid: process.pid,
    schemaVersion: LOCK_SCHEMA_VERSION,
  })}\n`;
  return createPublicationLock(path, payload, parentGuard);
}

function releaseOwnedLock(path, output, descriptor, identity, token, parentGuard) {
  try {
    const ownerIdentity = descriptor === undefined ? identity : statIdentity(fstatSync(descriptor));
    const current = lockSnapshot(path, output, parentGuard);
    if (snapshotIdentity(current) !== ownerIdentity || current.payload.ownerToken !== token) {
      return;
    }
    const quarantine = quarantinePath(path, token, "release");
    parentGuard?.assertCurrent();
    if (parentGuard === undefined) renameSync(path, quarantine);
    else parentGuard.renamePath(path, quarantine);
    if (parentGuard === undefined) syncDirectory(dirname(path));
    else parentGuard.sync();
    parentGuard?.assertCurrent();
    try {
      const moved = lockSnapshot(quarantine, output, parentGuard);
      if (snapshotIdentity(moved) === ownerIdentity && moved.payload.ownerToken === token) {
        unlinkOwnedLock(quarantine, moved, parentGuard);
      } else {
        restoreQuarantinedLock(quarantine, path, parentGuard);
      }
    } catch (error) {
      restoreQuarantinedLock(quarantine, path, parentGuard);
      throw error;
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    if (
      error instanceof Error &&
      (error.message.includes("changed while it was being read") ||
        error.message.startsWith("release candidate publication parent changed:"))
    )
      return;
    throw error;
  }
}

export function acquireLock(path, output, parentGuard) {
  const token = lockOwnerToken();
  for (let attempt = 0; attempt < 16; attempt += 1) {
    try {
      const owned = openOwnedLock(path, output, token, parentGuard);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          releaseOwnedLock(path, output, owned.descriptor, owned.identity, token, parentGuard);
        } finally {
          if (owned.descriptor !== undefined) closeSync(owned.descriptor);
        }
      };
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
      try {
        lockSnapshot(path, output, parentGuard);
      } catch (snapshotError) {
        if (
          snapshotError instanceof Error &&
          "code" in snapshotError &&
          snapshotError.code === "ENOENT"
        ) {
          continue;
        }
        throw snapshotError;
      }
      throw new Error(
        `release candidate output has an existing publication lock; remove it only after verifying no publisher is active: ${output}`,
        { cause: error },
      );
    }
  }
  throw new Error("release candidate publication lock changed during acquisition");
}

export function recoverPublication(journalFile, journal, output, io, parentGuard) {
  if (journal === null) return;
  const backup = journal.backup;
  const outputExists = destinationExists(output, parentGuard);
  if (backup !== null) {
    let backupExists = false;
    try {
      parentGuard?.assertCurrent();
      const backupStats =
        parentGuard === undefined ? lstatSync(backup) : parentGuard.statPath(backup);
      parentGuard?.assertCurrent();
      backupExists = backupStats !== null;
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    }
    let backupIdentity;
    if (backupExists) backupIdentity = ownedOutputIdentity(backup, output, parentGuard);
    if (!outputExists && backupExists) {
      movePath(backup, output, io, parentGuard);
      if (ownedOutputIdentity(output, output, parentGuard) !== backupIdentity) {
        throw new Error("candidate rollback changed while being recovered");
      }
    } else if (outputExists && backupExists) {
      const cleanupError = cleanupPath(backup, io, parentGuard, backupIdentity);
      if (cleanupError !== null)
        throw new Error("candidate stale rollback retained", { cause: cleanupError });
    }
  }
  let temporaryExists = false;
  try {
    parentGuard?.assertCurrent();
    const temporaryStats =
      parentGuard === undefined
        ? lstatSync(journal.temporary)
        : parentGuard.statPath(journal.temporary);
    temporaryExists = temporaryStats !== null;
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }
  if (temporaryExists) {
    const cleanupError = cleanupPath(journal.temporary, io, parentGuard);
    if (cleanupError !== null)
      throw new Error("candidate temporary staging retained", { cause: cleanupError });
  }
  removeJournal(journalFile, parentGuard);
}
