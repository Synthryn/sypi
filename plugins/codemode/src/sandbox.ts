import { Worker } from "node:worker_threads";
import type { ToolEntry } from "./catalog.ts";
import { failure, type Outcome, type ToolOutcome } from "./outcome.ts";
import type { Plain } from "./values.ts";

export interface SandboxOptions {
  readonly code: string;
  readonly tools: readonly ToolEntry[];
  readonly timeoutMs: number;
  readonly maxToolCalls: number;
  readonly maxOutputBytes: number;
  readonly concurrency: number;
  readonly signal: AbortSignal;
  readonly callTool: (name: string, input: Plain) => Promise<ToolOutcome>;
}
const WORKER = new URL(
  import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js",
  import.meta.url,
);

/**
 * Runs the program on its own thread with a memory ceiling, so a pattern that never returns, a
 * runaway allocation or a stop from the user ends it for certain; the interpreter's own checks come first.
 */
export function runSandboxed(options: SandboxOptions): Promise<Outcome> {
  if (options.signal.aborted)
    return Promise.resolve(failure("execution-failure", "The run was cancelled"));
  const { promise, resolve } = Promise.withResolvers<Outcome>();
  const worker = new Worker(WORKER, {
    workerData: {
      code: options.code,
      tools: options.tools,
      // The interpreter notices its deadline at the next yield; the timer below is the hard stop.
      deadline: Date.now() + options.timeoutMs,
      maxToolCalls: options.maxToolCalls,
      maxOutputBytes: options.maxOutputBytes,
      concurrency: options.concurrency,
    },
    resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 24, stackSizeMb: 4 },
    stdout: false,
    stderr: false,
  });
  let settled = false;
  const finish = (outcome: Outcome) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    options.signal.removeEventListener("abort", onAbort);
    void worker.terminate();
    resolve(outcome);
  };
  const timer = setTimeout(
    () =>
      finish(
        failure(
          "limit",
          `The program ran past its ${Math.round(options.timeoutMs / 1000)} s time limit`,
          { limit: "timeout" },
        ),
      ),
    options.timeoutMs + 500,
  );
  const onAbort = () => finish(failure("execution-failure", "The run was cancelled"));
  options.signal.addEventListener("abort", onAbort, { once: true });
  // A failed call is still an answer: the program must not wait for one that never comes.
  const answer = async (id: number, name: string, input: Plain) => {
    let outcome: ToolOutcome;
    try {
      outcome = await options.callTool(name, input);
    } catch {
      outcome = { status: "failed", text: "The call could not be made" };
    }
    if (!settled) worker.postMessage({ id, outcome }, []);
  };
  worker.on(
    "message",
    (message: { kind: string; id?: number; name?: string; input?: Plain; outcome?: Outcome }) => {
      if (message.kind === "done" && message.outcome) return finish(message.outcome);
      if (message.kind !== "call" || message.id === undefined || message.name === undefined) return;
      const { id } = message;
      void answer(id, message.name, message.input ?? null);
    },
  );
  worker.on("error", (error: Error & { code?: string }) =>
    finish(
      error.code === "ERR_WORKER_OUT_OF_MEMORY"
        ? failure("limit", "The program used too much memory", { limit: "memory" })
        : failure("execution-failure", error.message),
    ),
  );
  worker.on("exit", () =>
    finish(failure("execution-failure", "The program stopped without a result")),
  );
  return promise;
}
