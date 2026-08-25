import { spawnSync } from "node:child_process";

const PYTHON_CREATE = String.raw`
import os
import sys

flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
fd = os.open(sys.argv[1], flags, int(sys.argv[3], 8), dir_fd=3)
try:
    payload = sys.argv[2].encode()
    offset = 0
    while offset < len(payload):
        offset += os.write(fd, payload[offset:])
    os.fsync(fd)
    info = os.fstat(fd)
    print(f"{info.st_dev}:{info.st_ino}")
finally:
    os.close(fd)
`;

const PYTHON_READ = String.raw`
import json
import os
import stat
import sys

try:
    fd = os.open(sys.argv[1], os.O_RDONLY | os.O_NONBLOCK | getattr(os, "O_NOFOLLOW", 0), dir_fd=3)
except FileNotFoundError:
    print(json.dumps({"missing": True}))
    sys.exit(0)
try:
    initial = os.fstat(fd)
    if not stat.S_ISREG(initial.st_mode):
        raise RuntimeError("publication file is not regular")
    chunks = []
    while True:
        chunk = os.read(fd, 65536)
        if not chunk:
            break
        chunks.append(chunk)
    final = os.fstat(fd)
    if (initial.st_dev, initial.st_ino) != (final.st_dev, final.st_ino):
        raise RuntimeError("publication file changed while being read")
    print(json.dumps({"identity": f"{initial.st_dev}:{initial.st_ino}", "payload": b"".join(chunks).decode()}))
finally:
    os.close(fd)
`;

export function createPublicationFile(descriptor, name, payload, mode = 0o600) {
  const result = spawnSync("python3", ["-c", PYTHON_CREATE, name, payload, mode.toString(8)], {
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    stdio: ["ignore", "pipe", "ignore", descriptor],
  });
  if (result.error !== undefined) {
    throw new Error("release candidate publication file creation requires python3", {
      cause: result.error,
    });
  }
  if (result.status !== 0) throw new Error("release candidate publication file creation failed");
  const identity = String(result.stdout ?? "").trim();
  if (!/^\d+:\d+$/u.test(identity)) {
    throw new Error("release candidate publication file creation returned an invalid identity");
  }
  return identity;
}

export function readPublicationFile(descriptor, name) {
  const result = spawnSync("python3", ["-c", PYTHON_READ, name], {
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    stdio: ["ignore", "pipe", "ignore", descriptor],
  });
  if (result.error !== undefined) {
    throw new Error("release candidate publication file reading requires python3", {
      cause: result.error,
    });
  }
  if (result.status !== 0) throw new Error("release candidate publication file reading failed");
  const record = JSON.parse(String(result.stdout ?? ""));
  if (record?.missing === true) {
    const error = new Error("release candidate publication file is missing");
    Object.defineProperty(error, "code", { value: "ENOENT" });
    throw error;
  }
  if (
    typeof record?.identity !== "string" ||
    !/^\d+:\d+$/u.test(record.identity) ||
    typeof record.payload !== "string"
  ) {
    throw new Error("release candidate publication file reading returned an invalid record");
  }
  return Object.freeze({ identity: record.identity, payload: record.payload });
}
