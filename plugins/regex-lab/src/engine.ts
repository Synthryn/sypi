import { Worker } from "node:worker_threads";

export interface Run {
  readonly pattern: string;
  readonly flags: string;
  readonly text: string;
  /** Undefined runs no replace. */
  readonly replacement: string | undefined;
  readonly maxMatches: number;
  readonly timeoutMs: number;
}

export interface RawMatch {
  readonly index: number;
  readonly text: string;
  /** What each capture group matched; null for one that did not take part. */
  readonly groups: readonly (string | null)[];
}

export type Outcome =
  | {
      readonly status: "done";
      readonly matches: readonly RawMatch[];
      /** More matches exist than `maxMatches`. */
      readonly truncated: boolean;
      readonly replaced: string | undefined;
      readonly elapsedMs: number;
    }
  | { readonly status: "timeout"; readonly elapsedMs: number }
  | { readonly status: "failed"; readonly message: string };

/**
 * Runs in its own thread so a pattern that backtracks without end can be killed.
 * The worker gets the run as data; it is plain JavaScript because it is evaluated, not imported.
 */
const WORKER = `
const { parentPort, workerData: d } = require("node:worker_threads");
const started = performance.now();
try {
  const re = new RegExp(d.pattern, d.flags);
  const matches = [];
  let truncated = false;
  const unicode = re.unicode || re.unicodeSets;
  for (;;) {
    const m = re.exec(d.text);
    if (m === null) break;
    if (matches.length >= d.maxMatches) { truncated = true; break; }
    const groups = [];
    for (let i = 1; i < m.length; i++) groups.push(m[i] ?? null);
    matches.push({ index: m.index, text: m[0], groups });
    if (!re.global && !re.sticky) break;
    if (m[0] === "") {
      const code = unicode ? d.text.codePointAt(re.lastIndex) : 0;
      re.lastIndex += code !== undefined && code > 0xffff ? 2 : 1;
    }
  }
  const replaced = d.replacement === undefined ? undefined : d.text.replace(new RegExp(d.pattern, d.flags), d.replacement);
  parentPort.postMessage({ status: "done", matches, truncated, replaced, elapsedMs: Math.round(performance.now() - started) });
} catch (error) {
  parentPort.postMessage({ status: "failed", message: String(error && error.message || error) });
}
`;

/** Runs the pattern over the text in a worker; a run that outlasts `timeoutMs` is terminated. */
export function execute(run: Run): Promise<Outcome> {
  const { promise, resolve } = Promise.withResolvers<Outcome>();
  const worker = new Worker(WORKER, {
    eval: true,
    workerData: run,
    resourceLimits: { maxOldGenerationSizeMb: 192 },
  });
  let timer: NodeJS.Timeout | undefined;
  let settled = false;
  const finish = (outcome: Outcome) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    void worker.terminate();
    resolve(outcome);
  };
  // The clock starts when the thread is up: starting it is not the pattern's cost.
  worker.once("online", () => {
    timer = setTimeout(
      () => finish({ status: "timeout", elapsedMs: run.timeoutMs }),
      run.timeoutMs,
    );
  });
  worker.once("message", (outcome: Outcome) => finish(outcome));
  worker.once("error", (error: Error) => finish({ status: "failed", message: error.message }));
  worker.once("exit", () => finish({ status: "failed", message: "The worker stopped." }));
  return promise;
}
