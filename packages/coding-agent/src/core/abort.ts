/**
 * SyPi core abort handling. A global abort walks the cancellation tree.
 *
 * Every cancellable operation lives in a scope, and a scope's `signal` is the
 * only signal handed out: work started through this seam is in the tree, so
 * "stop everything" has nothing left to miss. A scope opened after its parent
 * aborted is born aborted, which closes the race where a tool registers just
 * as the abort fires.
 *
 * Teardown runs deepest-first. A tool stops before the request that owns it.
 * and returns a receipt of what actually stopped. A partial abort reported as
 * success is worse than no abort at all, because the user believes it worked,
 * so a disposer that throws lands in `failures` instead of being swallowed.
 */

/** What a scope holds. `session` is the root; the rest are countable work. */
export type CancelKind = "request" | "tool" | "subagent" | "stream" | "timer";

export type ScopeKind = "session" | CancelKind;

/** Every countable kind, in receipt order. */
export const CANCEL_KINDS: readonly CancelKind[] = [
  "request",
  "tool",
  "subagent",
  "stream",
  "timer",
];

/** A scope whose teardown threw. Its work may still be running. */
export interface CancelFailure {
  readonly kind: ScopeKind;
  readonly name: string;
  readonly reason: string;
}

export type CancelCounts = Readonly<Record<CancelKind, number>>;

/** What one abort actually stopped, and what it could not. */
export interface AbortReceipt {
  readonly cancelled: CancelCounts;
  readonly failures: readonly CancelFailure[];
  readonly total: number;
  /** True only when every live scope tore down without throwing. */
  readonly clean: boolean;
}

/** A live scope, for a surface listing what is running. */
export interface ScopeInfo {
  readonly kind: CancelKind;
  readonly name: string;
  readonly startedAt: number;
}

/** A disposer: cancellation work, sync or async. Throwing lands in the receipt. */
export type Disposer = () => void | Promise<void>;

/**
 * Teardown method names in the order {@link AbortScope.adopt} prefers them.
 * Explicit cancellation verbs first; `close` is a graceful finish and so is
 * the last resort, never the first choice for an abort.
 */
const TEARDOWN_METHODS = ["cancel", "abort", "kill", "destroy", "close"] as const;

function emptyCounts(): Record<CancelKind, number> {
  return { request: 0, tool: 0, subagent: 0, stream: 0, timer: 0 };
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A teardown call for `target` if it exposes one of {@link TEARDOWN_METHODS}.
 * Duck-typed on purpose: a child process, a Node stream and a subagent handle
 * all plug in without core taking a dependency on any of them.
 */
export function teardownFor(target: unknown): Disposer | undefined {
  if (typeof target !== "object" || target === null) return undefined;
  const holder = target as Record<string, unknown>;
  for (const method of TEARDOWN_METHODS) {
    const fn = holder[method];
    if (typeof fn === "function") {
      return (): void => {
        (fn as (this: unknown) => unknown).call(target);
      };
    }
  }
  return undefined;
}

export interface AbortRootOptions {
  /** Clock seam so a scope's `startedAt` is deterministic under test. */
  readonly now?: () => number;
}

/**
 * One unit of cancellable work, and the parent of the units it starts.
 * Obtain the root from {@link createAbortRoot}; obtain every other scope
 * from {@link AbortScope.child}.
 */
export class AbortScope {
  readonly kind: ScopeKind;
  readonly name: string;
  readonly startedAt: number;

  private readonly controller = new AbortController();
  private readonly children = new Set<AbortScope>();
  private readonly disposers: Disposer[] = [];
  private readonly clock: () => number;
  private readonly parent: AbortScope | undefined;
  private settled = false;

  private constructor(
    kind: ScopeKind,
    name: string,
    clock: () => number,
    parent: AbortScope | undefined,
  ) {
    this.kind = kind;
    this.name = name;
    this.clock = clock;
    this.parent = parent;
    this.startedAt = clock();
  }

  /** The session root. One per session; every other scope descends from it. */
  static root(name: string, options: AbortRootOptions = {}): AbortScope {
    return new AbortScope("session", name, options.now ?? Date.now, undefined);
  }

  /** The signal to hand to `fetch`, a stream, or anything taking one. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** False once this scope has been aborted or closed. */
  get live(): boolean {
    return !this.settled;
  }

  /**
   * Open a nested scope. A child of an already-settled parent is returned
   * already aborted rather than live, so a late registration cannot escape an
   * abort that has already run.
   */
  child(kind: CancelKind, name: string): AbortScope {
    const scope = new AbortScope(kind, name, this.clock, this);
    if (this.settled) {
      scope.settled = true;
      scope.controller.abort();
      return scope;
    }
    this.children.add(scope);
    return scope;
  }

  /** Register cancellation work. Returns a deregister for the normal path. */
  onCancel(dispose: Disposer): () => void {
    if (this.settled) {
      void this.runDisposer(dispose, []);
      return (): void => {};
    }
    this.disposers.push(dispose);
    return (): void => {
      const at = this.disposers.indexOf(dispose);
      if (at >= 0) this.disposers.splice(at, 1);
    };
  }

  /**
   * Open a child scope that tears `target` down on abort. The target can be a spawned process,
   * a stream, a subagent handle. Throws when `target` exposes no teardown
   * method, because silently adopting an untearable object is the exact bug
   * this module exists to prevent.
   */
  adopt(kind: CancelKind, name: string, target: unknown): AbortScope {
    const teardown = teardownFor(target);
    if (teardown === undefined) {
      throw new TypeError(
        `abort: cannot adopt "${name}" - it exposes none of ${TEARDOWN_METHODS.join("/")}`,
      );
    }
    const scope = this.child(kind, name);
    scope.onCancel(teardown);
    return scope;
  }

  /**
   * A timer that cannot outlive an abort: it owns a scope whose teardown
   * clears it, and the scope closes itself when the timer fires.
   */
  after(ms: number, fn: () => void): AbortScope {
    const scope = this.child("timer", `after ${Math.max(0, Math.floor(ms))}ms`);
    if (!scope.live) return scope;
    const handle = setTimeout(() => {
      scope.close();
      fn();
    }, ms);
    scope.onCancel(() => {
      clearTimeout(handle);
    });
    return scope;
  }

  /**
   * Run `fn` in a child scope and close that scope however it settles, so the
   * happy path cannot leak a live scope into the tree.
   */
  async run<T>(
    kind: CancelKind,
    name: string,
    fn: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const scope = this.child(kind, name);
    try {
      return await fn(scope.signal);
    } finally {
      scope.close();
    }
  }

  /** Live descendants in the order visited by abort. */
  liveScopes(): readonly ScopeInfo[] {
    const out: ScopeInfo[] = [];
    for (const child of this.children) {
      out.push(...child.liveScopes());
      if (child.kind !== "session") {
        out.push({ kind: child.kind, name: child.name, startedAt: child.startedAt });
      }
    }
    return out;
  }

  /** How many live scopes this subtree holds, optionally of one kind only. */
  liveCount(kind?: CancelKind): number {
    const scopes = this.liveScopes();
    return kind === undefined ? scopes.length : scopes.filter((s) => s.kind === kind).length;
  }

  /**
   * Stop this scope and everything under it, deepest first, and report what
   * stopped. Idempotent: a second call finds nothing live and returns an
   * empty, clean receipt.
   */
  async abort(): Promise<AbortReceipt> {
    const cancelled = emptyCounts();
    const failures: CancelFailure[] = [];
    await this.cancelInto(cancelled, failures);
    let total = 0;
    for (const kind of CANCEL_KINDS) total += cancelled[kind];
    return { cancelled, failures, total, clean: failures.length === 0 };
  }

  /**
   * Normal completion: leave the tree without running any disposer. The work
   * finished, so its teardown would be incorrect. Teardown can destroy a stream or kill a process.
   * be wrong to run.
   */
  close(): void {
    if (this.settled) return;
    this.settled = true;
    this.disposers.length = 0;
    // Snapshot: each child deregisters itself from this set as it settles.
    const kids = Array.from(this.children);
    for (const child of kids) child.close();
    this.children.clear();
    this.parent?.children.delete(this);
  }

  private async cancelInto(
    counts: Record<CancelKind, number>,
    failures: CancelFailure[],
  ): Promise<void> {
    if (this.settled) return;
    this.settled = true;
    const kids = Array.from(this.children);
    for (const child of kids) await child.cancelInto(counts, failures);
    this.children.clear();
    this.controller.abort();
    const pending = this.disposers.splice(0);
    for (const dispose of pending) await this.runDisposer(dispose, failures);
    if (this.kind !== "session") counts[this.kind] += 1;
    this.parent?.children.delete(this);
  }

  private async runDisposer(dispose: Disposer, failures: CancelFailure[]): Promise<void> {
    try {
      await dispose();
    } catch (error) {
      failures.push({ kind: this.kind, name: this.name, reason: reasonOf(error) });
    }
  }
}

/** Open a session's abort root. Everything cancellable descends from it. */
export function createAbortRoot(name: string, options: AbortRootOptions = {}): AbortScope {
  return AbortScope.root(name, options);
}

const KIND_PLURALS: Readonly<Record<CancelKind, string>> = {
  request: "requests",
  tool: "tools",
  subagent: "subagents",
  stream: "streams",
  timer: "timers",
};

/**
 * The receipt as one past-tense line. A failure is never rounded up into a
 * success: the message says how many of how many stopped and names what did
 * not, so the user is told when something may still be running.
 */
export function describeReceipt(receipt: AbortReceipt): string {
  const parts = CANCEL_KINDS.filter((kind) => receipt.cancelled[kind] > 0).map((kind) => {
    const n = receipt.cancelled[kind];
    return `${n} ${n === 1 ? kind : KIND_PLURALS[kind]}`;
  });
  if (parts.length === 0) return "abort found nothing running";
  const what = parts.join(", ");
  if (receipt.clean) return `abort stopped ${what}`;
  const stuck = receipt.failures.map((f) => `${f.kind} ${f.name}`).join(", ");
  const stopped = receipt.total - receipt.failures.length;
  return `abort stopped ${stopped} of ${receipt.total} - ${stuck} did not release, check for a stray process`;
}
