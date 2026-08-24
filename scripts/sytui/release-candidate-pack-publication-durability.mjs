import { closeSync, fstatSync, fsyncSync, lstatSync, openSync } from "node:fs";

function syncPath(path, kind) {
  const pathStats = lstatSync(path);
  if (
    (kind === "file" && !pathStats.isFile()) ||
    (kind === "directory" && !pathStats.isDirectory())
  ) {
    throw new Error(`release candidate ${kind} changed before durability sync: ${path}`);
  }
  const descriptor = openSync(path, "r");
  try {
    const descriptorStats = fstatSync(descriptor);
    if (descriptorStats.dev !== pathStats.dev || descriptorStats.ino !== pathStats.ino) {
      throw new Error(`release candidate ${kind} changed before durability sync: ${path}`);
    }
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export function syncFile(path) {
  syncPath(path, "file");
}

export function syncDirectory(path) {
  syncPath(path, "directory");
}
