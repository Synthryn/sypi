import { spawnSync } from "node:child_process";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";

import { removePublicationEntry } from "./release-candidate-pack-publication-remove.mjs";

const PYTHON_RENAME = String.raw`
import ctypes
import os
import sys

def rename_exclusive(parent, source, target):
    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform == "darwin":
        operation = getattr(libc, "renameatx_np", None)
        if operation is None:
            raise OSError("atomic exclusive rename is unavailable")
        operation.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        operation.restype = ctypes.c_int
        result = operation(parent, source.encode(), parent, target.encode(), 4)
    else:
        operation = getattr(libc, "renameat2", None)
        if operation is None:
            raise OSError("atomic exclusive rename is unavailable")
        operation.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        operation.restype = ctypes.c_int
        result = operation(parent, source.encode(), parent, target.encode(), 1)
    if result != 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))

rename_exclusive(3, sys.argv[1], sys.argv[2])
`;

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
  const renamePath = (source, target) => {
    if (descriptor === null) {
      throw new Error(
        "release candidate publication parent changed: directory descriptor binding is unavailable for rename",
      );
    }
    assertCurrent();
    const result = spawnSync(
      "python3",
      ["-c", PYTHON_RENAME, directChild(parent, source), directChild(parent, target)],
      {
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
        stdio: ["ignore", "ignore", "pipe", descriptor],
      },
    );
    if (result.error !== undefined) {
      throw new Error("release candidate publication exclusive rename requires python3", {
        cause: result.error,
      });
    }
    if (result.status !== 0) {
      throw new Error("release candidate publication exclusive rename failed");
    }
    assertCurrent();
  };
  return Object.freeze({ bindPath, removePath, renamePath });
}
