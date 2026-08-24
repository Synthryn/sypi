import {
  assertSafePublicationPath,
  statIdentity,
} from "./release-candidate-pack-publication-ownership.mjs";

function parentChanged(message) {
  return new Error(`release candidate publication parent changed: ${message}`);
}

export function createPublicationParentGuard(parent, canonicalParent, identity) {
  const assertCurrent = () => {
    let inspection;
    try {
      inspection = assertSafePublicationPath(parent);
    } catch (error) {
      throw new Error("release candidate publication parent changed: path validation failed", {
        cause: error,
      });
    }
    if (!inspection.exists || inspection.stats === null || !inspection.stats.isDirectory()) {
      throw parentChanged("parent is not a directory");
    }
    if (inspection.canonical !== canonicalParent) {
      throw parentChanged("canonical path changed");
    }
    if (statIdentity(inspection.stats) !== identity) {
      throw parentChanged("directory identity changed");
    }
  };
  assertCurrent();
  return Object.freeze({ assertCurrent });
}
