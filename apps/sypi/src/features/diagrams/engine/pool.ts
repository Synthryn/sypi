import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { RenderProblem } from "./engines.ts";
import type { Look } from "./scene.ts";

/** One built-in drawing: everything the worker needs, all structured-cloneable. */
export interface Job {
  readonly type: string;
  readonly source: string;
  readonly look: Look;
  readonly scale: number;
  readonly maxWidth: number;
  readonly maxHeight: number;
}

export type Reply =
  | { readonly png: Uint8Array }
  | { readonly problem: string }
  | { readonly failure: string };

interface Pending {
  readonly job: Job;
  readonly settle: (reply: Reply | Error) => void;
}

const stopped = () => new RenderProblem("The render was stopped.");

/**
 * Runs built-in drawings on a worker thread so they never hold up keystrokes. The worker starts on
 * the first job and ends when the queue empties (nothing stays alive or scheduled at idle); a job
 * stopped while it runs ends the worker, since a drawing cannot be interrupted from outside.
 */
export function createPool(locate: () => URL) {
  const queue: Pending[] = [];
  let worker: Worker | undefined;
  let active: Pending | undefined;
  let started = 0;

  const stop = () => {
    const old = worker;
    worker = undefined;
    void old?.terminate();
  };

  const finish = (reply: Reply | Error) => {
    const done = active;
    active = undefined;
    done?.settle(reply);
    pump();
  };

  const spawn = (): Worker => {
    const fresh = new Worker(locate());
    started += 1;
    fresh.on("message", (reply: Reply) => worker === fresh && finish(reply));
    fresh.on("error", (error) => {
      if (worker !== fresh) return;
      worker = undefined;
      finish(error as Error);
    });
    fresh.on("exit", () => {
      if (worker !== fresh) return;
      worker = undefined;
      finish(new Error("The diagram worker stopped unexpectedly."));
    });
    return fresh;
  };

  function pump(): void {
    if (active) return;
    const next = queue.shift();
    if (!next) return stop();
    active = next;
    try {
      worker ??= spawn();
    } catch (error) {
      return finish(error instanceof Error ? error : new Error(String(error)));
    }
    const send = worker.postMessage.bind(worker);
    send(next.job);
  }

  return {
    /** Workers started so far. */
    get started() {
      return started;
    },
    draw(job: Job, signal: AbortSignal | undefined): Promise<Uint8Array> {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(stopped());
        const cancel = () => {
          if (active === entry) {
            active = undefined;
            stop();
            pump();
          } else {
            const at = queue.indexOf(entry);
            if (at >= 0) queue.splice(at, 1);
          }
          reject(stopped());
        };
        const entry: Pending = {
          job,
          settle: (reply) => {
            signal?.removeEventListener("abort", cancel);
            if (reply instanceof Error) reject(reply);
            else if ("png" in reply) resolve(reply.png);
            else if ("problem" in reply) reject(new RenderProblem(reply.problem));
            else reject(new Error(reply.failure));
          },
        };
        signal?.addEventListener("abort", cancel, { once: true });
        queue.push(entry);
        pump();
      });
    },
  };
}

/** Where the worker's code is: beside this module from source, or a bundle file when shipped. */
function workerUrl(): URL {
  for (const path of [
    "./worker.ts",
    "./worker.js",
    "./diagram-worker.js",
    "../diagram-worker.js",
  ]) {
    const url = new URL(path, import.meta.url);
    if (existsSync(url)) return url;
  }
  throw new Error("The diagram worker is missing from this install.");
}

export const builtin = createPool(workerUrl);
