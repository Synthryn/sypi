import { basename, isAbsolute, relative, resolve, sep } from "node:path";

import {
  createPublicationFile,
  readPublicationFile,
} from "./release-candidate-pack-publication-create.mjs";
import { removePublicationEntry } from "./release-candidate-pack-publication-remove.mjs";
import { renamePublicationEntry } from "./release-candidate-pack-publication-rename.mjs";
import { statPublicationEntry } from "./release-candidate-pack-publication-stat.mjs";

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
  const removePath = (path, expectedIdentity) => {
    if (descriptor === null) {
      throw new Error(
        "release candidate publication parent changed: directory descriptor binding is unavailable for cleanup",
      );
    }
    assertCurrent();
    removePublicationEntry(descriptor, directChild(parent, path), expectedIdentity);
    assertCurrent();
  };
  const createFile = (path, payload, mode) => {
    if (descriptor === null) {
      throw new Error(
        "release candidate publication parent changed: directory descriptor binding is unavailable for file creation",
      );
    }
    assertCurrent();
    const identity = createPublicationFile(descriptor, directChild(parent, path), payload, mode);
    assertCurrent();
    return identity;
  };
  const readFile = (path) => {
    if (descriptor === null) {
      throw new Error(
        "release candidate publication parent changed: directory descriptor binding is unavailable for file reading",
      );
    }
    assertCurrent();
    const result = readPublicationFile(descriptor, directChild(parent, path));
    assertCurrent();
    return result;
  };
  const statPath = (path) => {
    if (descriptor === null) {
      throw new Error(
        "release candidate publication parent changed: directory descriptor binding is unavailable for path inspection",
      );
    }
    assertCurrent();
    const result = statPublicationEntry(descriptor, directChild(parent, path));
    assertCurrent();
    return result;
  };
  const renamePath = (source, target, replace = false) => {
    if (descriptor === null) {
      throw new Error(
        "release candidate publication parent changed: directory descriptor binding is unavailable for rename",
      );
    }
    assertCurrent();
    renamePublicationEntry(
      descriptor,
      directChild(parent, source),
      directChild(parent, target),
      replace,
    );
    assertCurrent();
  };
  return Object.freeze({ bindPath, createFile, readFile, removePath, renamePath, statPath });
}
