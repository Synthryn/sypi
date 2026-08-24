import {
  closeSync,
  fsyncSync,
  fstatSync,
  lstatSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { randomBytes } from "node:crypto";

import {
  assertSafePublicationPath,
  cleanupPath,
  destinationExists,
  readOwnedOutput,
  statIdentity,
} from "./release-candidate-pack-publication-ownership.mjs";
import { removeJournal } from "./release-candidate-pack-publication-journal.mjs";

const LOCK_KIND = "sytui-release-candidate-lock";
const LOCK_SCHEMA_VERSION = 1;

function lockOwnerToken() {
  return randomBytes(32).toString("hex");
}

function lockSnapshot(path, expectedOutput) {
  assertSafePublicationPath(path);
  const descriptor = openSync(path, "r");
  try {
    const descriptorStats = fstatSync(descriptor);
    const pathStats = lstatSync(path);
    if (pathStats.isSymbolicLink() || statIdentity(pathStats) !== statIdentity(descriptorStats)) {
      throw new Error("release candidate publication lock changed while it was being read");
    }
    let payload;
    try {
      payload = JSON.parse(readFileSync(descriptor, "utf8"));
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
    const finalStats = fstatSync(descriptor);
    if (statIdentity(finalStats) !== statIdentity(descriptorStats)) {
      throw new Error("release candidate publication lock changed while it was being read");
    }
    return Object.freeze({ payload, stats: descriptorStats });
  } finally {
    closeSync(descriptor);
  }
}

function lockIsAlive(snapshot) {
  const { pid } = snapshot.payload;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    return true;
  }
}

function sameLock(snapshot, expected) {
  return (
    statIdentity(snapshot.stats) === statIdentity(expected.stats) &&
    snapshot.payload.ownerToken === expected.payload.ownerToken &&
    snapshot.payload.output === expected.payload.output
  );
}

function unlinkOwnedLock(path, expected) {
  try {
    const current = lockSnapshot(path, expected.payload.output);
    if (!sameLock(current, expected)) return false;
    unlinkSync(path);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    return false;
  }
}

function unlinkByIdentity(path, expectedStats) {
  try {
    const current = lstatSync(path);
    if (current.isSymbolicLink() || statIdentity(current) !== statIdentity(expectedStats))
      return false;
    unlinkSync(path);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    return false;
  }
}

function restoreQuarantinedLock(quarantine, path) {
  try {
    lstatSync(path);
    return false;
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") return false;
  }
  try {
    linkSync(quarantine, path);
    unlinkSync(quarantine);
    return true;
  } catch {
    return false;
  }
}

function quarantinePath(path, token, purpose) {
  return `${path}.${purpose}-${token}`;
}

function openOwnedLock(path, output, token) {
  assertSafePublicationPath(path);
  const descriptor = openSync(path, "wx", 0o600);
  let stats;
  try {
    writeSync(
      descriptor,
      `${JSON.stringify({
        kind: LOCK_KIND,
        output,
        ownerToken: token,
        pid: process.pid,
        schemaVersion: LOCK_SCHEMA_VERSION,
      })}\n`,
    );
    fsyncSync(descriptor);
    stats = fstatSync(descriptor);
    const pathStats = lstatSync(path);
    if (pathStats.isSymbolicLink() || statIdentity(pathStats) !== statIdentity(stats)) {
      throw new Error("release candidate publication lock changed while it was being created");
    }
    return Object.freeze({ descriptor, stats });
  } catch (error) {
    stats ??= fstatSync(descriptor);
    closeSync(descriptor);
    unlinkByIdentity(path, stats);
    throw error;
  }
}

function takeOverStaleLock(path, output, stale, token) {
  const quarantine = quarantinePath(path, token, "stale");
  let moved = false;
  try {
    const latest = lockSnapshot(path, output);
    if (!sameLock(latest, stale)) return null;
    renameSync(path, quarantine);
    moved = true;
    const quarantined = lockSnapshot(quarantine, output);
    if (!sameLock(quarantined, stale)) {
      restoreQuarantinedLock(quarantine, path);
      return null;
    }
    let owned;
    try {
      owned = openOwnedLock(path, output, token);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
      unlinkOwnedLock(quarantine, quarantined);
      return null;
    }
    unlinkOwnedLock(quarantine, quarantined);
    return owned;
  } catch (error) {
    if (moved) {
      try {
        const quarantined = lockSnapshot(quarantine);
        if (sameLock(quarantined, stale)) unlinkOwnedLock(quarantine, quarantined);
        else restoreQuarantinedLock(quarantine, path);
      } catch {
        restoreQuarantinedLock(quarantine, path);
      }
    }
    throw error;
  }
}

function releaseOwnedLock(path, output, descriptor, token) {
  let descriptorStats;
  try {
    descriptorStats = fstatSync(descriptor);
    const current = lockSnapshot(path, output);
    if (
      statIdentity(current.stats) !== statIdentity(descriptorStats) ||
      current.payload.ownerToken !== token
    ) {
      return;
    }
    const quarantine = quarantinePath(path, token, "release");
    renameSync(path, quarantine);
    try {
      const moved = lockSnapshot(quarantine, output);
      if (
        statIdentity(moved.stats) === statIdentity(descriptorStats) &&
        moved.payload.ownerToken === token
      ) {
        unlinkOwnedLock(quarantine, moved);
      } else {
        restoreQuarantinedLock(quarantine, path);
      }
    } catch (error) {
      restoreQuarantinedLock(quarantine, path);
      throw error;
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    if (error instanceof Error && error.message.includes("changed while it was being read")) return;
    throw error;
  }
}

export function acquireLock(path, output) {
  const token = lockOwnerToken();
  for (let attempt = 0; attempt < 16; attempt += 1) {
    try {
      const owned = openOwnedLock(path, output, token);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          releaseOwnedLock(path, output, owned.descriptor, token);
        } finally {
          closeSync(owned.descriptor);
        }
      };
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
      let existing;
      try {
        existing = lockSnapshot(path, output);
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
      if (lockIsAlive(existing)) {
        throw new Error(`release candidate output is already being published: ${output}`, {
          cause: error,
        });
      }
      const takeover = takeOverStaleLock(path, output, existing, token);
      if (takeover === null) continue;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          releaseOwnedLock(path, output, takeover.descriptor, token);
        } finally {
          closeSync(takeover.descriptor);
        }
      };
    }
  }
  throw new Error("release candidate publication lock changed during stale takeover");
}

export function recoverPublication(journalFile, journal, output, io) {
  if (journal === null) return;
  const backup = journal.backup;
  const outputExists = destinationExists(output);
  if (backup !== null) {
    let backupExists = false;
    try {
      lstatSync(backup);
      backupExists = true;
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    }
    if (backupExists) readOwnedOutput(backup, output);
    if (!outputExists && backupExists) io.rename(backup, output);
    else if (outputExists && backupExists) {
      const cleanupError = cleanupPath(backup, io);
      if (cleanupError !== null)
        throw new Error("candidate stale rollback retained", { cause: cleanupError });
    }
  }
  let temporaryExists = false;
  try {
    lstatSync(journal.temporary);
    temporaryExists = true;
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }
  if (temporaryExists) {
    const cleanupError = cleanupPath(journal.temporary, io);
    if (cleanupError !== null)
      throw new Error("candidate temporary staging retained", { cause: cleanupError });
  }
  removeJournal(journalFile);
}
