import { spawnSync } from "node:child_process";

const PYTHON_STAT = String.raw`
import json
import os
import stat
import sys

try:
    info = os.lstat(sys.argv[1], dir_fd=3)
except FileNotFoundError:
    print(json.dumps({"missing": True}))
    sys.exit(0)
print(json.dumps({
    "directory": stat.S_ISDIR(info.st_mode),
    "file": stat.S_ISREG(info.st_mode),
    "identity": f"{info.st_dev}:{info.st_ino}",
    "symlink": stat.S_ISLNK(info.st_mode),
}))
`;

export function statPublicationEntry(descriptor, name) {
  const result = spawnSync("python3", ["-c", PYTHON_STAT, name], {
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    stdio: ["ignore", "pipe", "ignore", descriptor],
  });
  if (result.error !== undefined) {
    throw new Error("release candidate publication path inspection requires python3", {
      cause: result.error,
    });
  }
  if (result.status !== 0) throw new Error("release candidate publication path inspection failed");
  const record = JSON.parse(String(result.stdout ?? ""));
  if (record?.missing === true) return null;
  if (
    typeof record?.identity !== "string" ||
    !/^\d+:\d+$/u.test(record.identity) ||
    typeof record.directory !== "boolean" ||
    typeof record.file !== "boolean" ||
    typeof record.symlink !== "boolean"
  ) {
    throw new Error("release candidate publication path inspection returned an invalid record");
  }
  return Object.freeze(record);
}
