import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

const fileMutationQueues = new Map<string, Promise<void>>();
let registrationQueue = Promise.resolve();

function isMissingPathError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

export async function canonicalizeMutationPath(filePath: string): Promise<string> {
  const resolvedPath = resolve(filePath);
  const missingSegments: string[] = [];
  let candidate = resolvedPath;
  for (;;) {
    try {
      return resolve(await realpath(candidate), ...missingSegments.toReversed());
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
      try {
        if ((await lstat(candidate)).isSymbolicLink()) {
          throw new Error(`Mutation target symlink cannot be resolved: ${candidate}`, {
            cause: error,
          });
        }
      } catch (lstatError) {
        if (!isMissingPathError(lstatError)) throw lstatError;
      }
      const parent = dirname(candidate);
      if (parent === candidate) return resolvedPath;
      missingSegments.push(basename(candidate));
      candidate = parent;
    }
  }
}

/**
 * Serialize file mutation operations targeting the same file.
 * Operations for different files still run in parallel.
 */
export async function withFileMutationQueue<T>(
  filePath: string,
  fn: (canonicalPath: string) => Promise<T>,
): Promise<T> {
  return withFileMutationQueues([filePath], (canonicalPaths) => {
    const canonicalPath = canonicalPaths[0];
    if (canonicalPath === undefined) throw new Error("Mutation queue path is missing");
    return fn(canonicalPath);
  });
}

/**
 * Serialize a mutation spanning multiple files against every overlapping
 * single-file or multi-file mutation. All queue positions are reserved in one
 * registration step, so transactions cannot deadlock while acquiring paths.
 */
export async function withFileMutationQueues<T>(
  filePaths: readonly string[],
  fn: (canonicalPaths: readonly string[]) => Promise<T>,
): Promise<T> {
  const registration = registrationQueue.then(async () => {
    const canonicalPaths = await Promise.all(filePaths.map(canonicalizeMutationPath));
    const keys = [...new Set(canonicalPaths)].toSorted();
    const currentQueues = keys.map((key) => fileMutationQueues.get(key) ?? Promise.resolve());

    let releaseNext!: () => void;
    const nextQueue = new Promise<void>((resolveQueue) => {
      releaseNext = resolveQueue;
    });
    const chainedQueues = keys.map((key, index) => {
      const chainedQueue = (currentQueues[index] ?? Promise.resolve()).then(() => nextQueue);
      fileMutationQueues.set(key, chainedQueue);
      return chainedQueue;
    });

    return { canonicalPaths, keys, currentQueues, chainedQueues, releaseNext };
  });
  registrationQueue = registration.then(
    () => undefined,
    () => undefined,
  );

  const { canonicalPaths, keys, currentQueues, chainedQueues, releaseNext } = await registration;
  await Promise.all(currentQueues);
  try {
    return await fn(canonicalPaths);
  } finally {
    releaseNext();
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index];
      if (key !== undefined && fileMutationQueues.get(key) === chainedQueues[index]) {
        fileMutationQueues.delete(key);
      }
    }
  }
}
