import { closeSync, fsyncSync, fstatSync, openSync, unlinkSync, writeSync } from "node:fs";
import { dirname } from "node:path";

import {
  assertSafePublicationPath,
  statIdentity,
} from "./release-candidate-pack-publication-ownership.mjs";
import { syncDirectory } from "./release-candidate-pack-publication-durability.mjs";

export function createPublicationLock(path, payload, parentGuard) {
  parentGuard?.assertCurrent();
  assertSafePublicationPath(path);
  if (parentGuard !== undefined) {
    const identity = parentGuard.createFile(path, payload, 0o600);
    try {
      const current = parentGuard.readFile(path);
      if (current.identity !== identity || current.payload !== payload) {
        throw new Error("release candidate publication lock changed while it was being created");
      }
      parentGuard.assertCurrent();
      parentGuard.sync();
      return Object.freeze({ descriptor: undefined, identity });
    } catch (error) {
      parentGuard.removePath(path, identity);
      throw error;
    }
  }
  const descriptor = openSync(path, "wx", 0o600);
  try {
    writeSync(descriptor, payload);
    fsyncSync(descriptor);
    const stats = fstatSync(descriptor);
    syncDirectory(dirname(path));
    return Object.freeze({ descriptor, identity: statIdentity(stats) });
  } catch (error) {
    closeSync(descriptor);
    unlinkSync(path);
    syncDirectory(dirname(path));
    throw error;
  }
}
