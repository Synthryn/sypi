import { basename, dirname, resolve } from "node:path";
import type { ExecutionEnv } from "../types.ts";
import { getOrThrow } from "../types.ts";

type MutationQueueState = {
  queues: Map<string, Promise<void>>;
  registration: Promise<void>;
};

/** Placeholder deferred resolve, replaced synchronously by the Promise executor before any use. */
function noopResolve(): void {}

const states = new WeakMap<ExecutionEnv, MutationQueueState>();

function getState(env: ExecutionEnv): MutationQueueState {
  let state = states.get(env);
  if (!state) {
    state = { queues: new Map(), registration: Promise.resolve() };
    states.set(env, state);
  }
  return state;
}

async function getMutationQueueKey(env: ExecutionEnv, path: string): Promise<string> {
  const absolutePath = getOrThrow(await env.absolutePath(path));
  const missingSegments: string[] = [];
  let candidate = absolutePath;
  for (;;) {
    const canonicalPath = await env.canonicalPath(candidate);
    // oxlint-disable-next-line unicorn/no-array-reverse -- toReversed needs ES2023 lib; agent build targets ES2022
    if (canonicalPath.ok) return resolve(canonicalPath.value, ...missingSegments.reverse());
    if (canonicalPath.error.code === "not_supported") return absolutePath;
    if (canonicalPath.error.code !== "not_found") throw canonicalPath.error;
    const info = await env.fileInfo(candidate);
    if (info.ok && info.value.kind === "symlink") {
      throw new Error(`Mutation target symlink cannot be resolved: ${candidate}`);
    }
    if (!info.ok && info.error.code !== "not_found" && info.error.code !== "not_supported") {
      throw info.error;
    }
    const parent = dirname(candidate);
    if (parent === candidate) return absolutePath;
    missingSegments.push(basename(candidate));
    candidate = parent;
  }
}

/** Serialize file mutations targeting the same environment and canonical path. */
export async function withFileMutationQueue<T>(
  env: ExecutionEnv,
  path: string,
  fn: (canonicalPath: string) => Promise<T>,
): Promise<T> {
  const state = getState(env);
  const registration = state.registration.then(async () => {
    const key = await getMutationQueueKey(env, path);
    const currentQueue = state.queues.get(key) ?? Promise.resolve();

    let releaseNext = noopResolve;
    const nextQueue = new Promise<void>((resolveNext) => {
      releaseNext = resolveNext;
    });
    const chainedQueue = currentQueue.then(() => nextQueue);
    state.queues.set(key, chainedQueue);
    return { key, currentQueue, chainedQueue, releaseNext };
  });
  state.registration = registration.then(
    () => undefined,
    () => undefined,
  );

  const { key, currentQueue, chainedQueue, releaseNext } = await registration;
  await currentQueue;
  try {
    return await fn(key);
  } finally {
    releaseNext();
    if (state.queues.get(key) === chainedQueue) state.queues.delete(key);
  }
}
