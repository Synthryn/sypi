import { spawnSync } from "node:child_process";

const PYTHON_REMOVE = String.raw`
import os
import stat
import sys

def remove(parent, name):
    info = os.lstat(name, dir_fd=parent)
    if stat.S_ISDIR(info.st_mode):
        flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
        child = os.open(name, flags, dir_fd=parent)
        try:
            opened = os.fstat(child)
            if (opened.st_dev, opened.st_ino) != (info.st_dev, info.st_ino):
                raise RuntimeError("publication cleanup target changed")
            with os.scandir(child) as entries:
                for entry in entries:
                    remove(child, entry.name)
        finally:
            os.close(child)
        os.rmdir(name, dir_fd=parent)
    else:
        os.unlink(name, dir_fd=parent)

try:
    remove(3, sys.argv[1])
except FileNotFoundError:
    pass
`;

export function removePublicationEntry(descriptor, name) {
  const result = spawnSync("python3", ["-c", PYTHON_REMOVE, name], {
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
