import { spawnSync } from "node:child_process";

const PYTHON_REMOVE = String.raw`
import os
import stat
import sys

def identity(info):
    return f"{info.st_dev}:{info.st_ino}"

def sync(parent):
    os.fsync(parent)

def remove(parent, name, expected):
    info = os.lstat(name, dir_fd=parent)
    if expected and identity(info) != expected:
        raise RuntimeError("publication cleanup target changed")
    if stat.S_ISDIR(info.st_mode):
        flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
        child = os.open(name, flags, dir_fd=parent)
        try:
            opened = os.fstat(child)
            if identity(opened) != identity(info):
                raise RuntimeError("publication cleanup target changed")
            with os.scandir(child) as entries:
                for entry in entries:
                    remove(child, entry.name, "")
            os.fsync(child)
        finally:
            os.close(child)
        current = os.lstat(name, dir_fd=parent)
        if identity(current) != identity(info):
            raise RuntimeError("publication cleanup target changed")
        os.rmdir(name, dir_fd=parent)
        sync(parent)
    else:
        os.unlink(name, dir_fd=parent)
        sync(parent)

try:
    remove(3, sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "")
except FileNotFoundError:
    pass
`;

export function removePublicationEntry(descriptor, name, expectedIdentity) {
  const result = spawnSync("python3", ["-c", PYTHON_REMOVE, name, expectedIdentity ?? ""], {
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    stdio: ["ignore", "ignore", "pipe", descriptor],
  });
  if (result.error !== undefined) {
    throw new Error("release candidate publication cleanup requires python3", {
      cause: result.error,
    });
  }
  if (result.status !== 0) {
    throw new Error("release candidate publication cleanup helper failed");
  }
}
