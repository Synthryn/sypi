import { basename, isAbsolute, relative, resolve, sep } from "node:path";

import { removePublicationEntry } from "./release-candidate-pack-publication-remove.mjs";

function directChild(parent, path) {
  const relativePath = relative(resolve(parent), resolve(path));
  if (
    relativePath.length === 0 ||
    relativePath.startsWith(`..${sep}`) ||
    relativePath === ".." ||
    isAbsolute(relativePath) ||
    relativePath.includes(sep)
  ) {
    throw new Error(`release candidate publication parent changed: invalid child path: ${path}`);
  }
  return basename(relativePath);
}

export function createPublicationParentBinding(parent, descriptor, assertCurrent) {
  const bindPath = (path) => {
    assertCurrent();
    if (descriptor === null) {
      throw new Error(
        "release candidate publication parent changed: directory descriptor binding is unavailable",
      );
    }
    return `/dev/fd/${String(descriptor)}/${directChild(parent, path)}`;
  };
  const removePath = (path) => {
    if (descriptor === null) {
      throw new Error(
        "release candidate publication parent changed: directory descriptor binding is unavailable for cleanup",
      );
    }
    assertCurrent();
    removePublicationEntry(descriptor, directChild(parent, path));
    assertCurrent();
  };
  return Object.freeze({ bindPath, removePath });
}
