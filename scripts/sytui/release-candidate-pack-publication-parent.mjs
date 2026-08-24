import { closeSync, fstatSync, fsyncSync, openSync } from "node:fs";

import {
  assertSafePublicationPath,
  statIdentity,
} from "./release-candidate-pack-publication-ownership.mjs";
import { createPublicationParentBinding } from "./release-candidate-pack-publication-parent-binding.mjs";

function parentChanged(message) {
  return new Error(`release candidate publication parent changed: ${message}`);
}

export function createPublicationParentGuard(parent, canonicalParent, identity) {
  // POSIX descriptor paths bind destructive cleanup; Node has no portable Windows dirfd.
  const descriptor = process.platform === "win32" ? null : openSync(parent, "r");
  let closed = false;
  const assertCurrent = () => {
    if (closed) throw parentChanged("directory descriptor is closed");
    let inspection;
    try {
      inspection = assertSafePublicationPath(parent);
    } catch (error) {
      throw new Error("release candidate publication parent changed: path validation failed", {
        cause: error,
      });
    }
    if (!inspection.exists || inspection.stats === null || !inspection.stats.isDirectory())
      throw parentChanged("parent is not a directory");
    if (inspection.canonical !== canonicalParent) throw parentChanged("canonical path changed");
    if (statIdentity(inspection.stats) !== identity)
      throw parentChanged("directory identity changed");
    if (descriptor !== null && statIdentity(fstatSync(descriptor)) !== identity)
      throw parentChanged("directory descriptor identity changed");
  };
  const close = () => {
    if (closed) return;
    closed = true;
    if (descriptor !== null) closeSync(descriptor);
  };
  const sync = () => {
    assertCurrent();
    if (descriptor === null) {
      throw parentChanged("directory durability is unavailable");
    }
    fsyncSync(descriptor);
    assertCurrent();
  };
  const binding = createPublicationParentBinding(parent, descriptor, assertCurrent);
  assertCurrent();
  return Object.freeze({ assertCurrent, close, sync, ...binding });
}
