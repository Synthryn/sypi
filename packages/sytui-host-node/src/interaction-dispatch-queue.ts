export interface AsyncInteractionDispatchQueue {
  readonly closed: boolean;
  readonly generation: number;
  readonly pending: number;
  cancelPending(): Promise<void>;
  close(): Promise<void>;
  enqueue<Value>(operation: () => Promise<Value>, cancelled: () => Value): Promise<Value>;
  beginSynchronous(lifecycleAborted: boolean): boolean;
  endSynchronous(): void;
}

interface AsyncDispatchAdmission {
  readonly generation: number;
  readonly settled: Promise<void>;
  readonly settle: () => void;
}

function createAsyncDispatchAdmission(generation: number): AsyncDispatchAdmission {
  let complete: (() => void) | undefined;
  const settled = new Promise<void>((resolve) => {
    complete = resolve;
  });
  let done = false;
  return {
    generation,
    settled,
    settle: () => {
      if (done) return;
      done = true;
      complete?.();
    },
  };
}

export function createAsyncInteractionDispatchQueue(
  lifecycleSignal: AbortSignal,
): AsyncInteractionDispatchQueue {
  return new AsyncInteractionDispatchQueueState(lifecycleSignal);
}

class AsyncInteractionDispatchQueueState implements AsyncInteractionDispatchQueue {
  readonly #lifecycleSignal: AbortSignal;
  #queueAbort = new AbortController();
  #tail: Promise<void> | null = null;
  #active: Promise<void> | null = null;
  #pending = 0;
  readonly #queuedAdmissions = new Set<Promise<void>>();
  #closeOperation: Promise<void> | null = null;
  #closed = false;
  #generation = 0;
  #syncActive = false;

  constructor(lifecycleSignal: AbortSignal) {
    this.#lifecycleSignal = lifecycleSignal;
  }

  get closed(): boolean {
    return this.#closed;
  }

  get generation(): number {
    return this.#generation;
  }

  get pending(): number {
    return this.#pending;
  }

  cancelPending(): Promise<void> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    return this.cancelQueuedDispatches();
  }

  close(): Promise<void> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    this.#closed = true;
    const operation = this.cancelQueuedDispatches();
    this.#closeOperation = operation;
    return operation;
  }

  async enqueue<Value>(operation: () => Promise<Value>, cancelled: () => Value): Promise<Value> {
    if (this.#closed || this.#lifecycleSignal.aborted) return cancelled();
    const previous = this.#tail;
    let release: (() => void) | undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.#tail = current;
    this.#pending += 1;
    if (previous === null) this.#active = current;
    let admission: AsyncDispatchAdmission | undefined;
    if (previous !== null) {
      admission = createAsyncDispatchAdmission(this.#generation);
      this.#queuedAdmissions.add(admission.settled);
      await this.waitForAdmission(previous, this.#queueAbort.signal);
      this.#queuedAdmissions.delete(admission.settled);
      admission.settle();
    }
    if (
      this.#closed ||
      this.#lifecycleSignal.aborted ||
      (admission !== undefined && admission.generation !== this.#generation)
    ) {
      release?.();
      this.#pending -= 1;
      if (this.#active === current) this.#active = null;
      if (this.#tail === current) this.#tail = previous;
      return cancelled();
    }
    this.#active = current;
    try {
      return await operation();
    } finally {
      this.#pending -= 1;
      release?.();
      if (this.#active === current) this.#active = null;
      if (this.#tail === current) this.#tail = null;
      admission?.settle();
    }
  }

  beginSynchronous(lifecycleAborted: boolean): boolean {
    if (this.#closed || lifecycleAborted || this.#syncActive || this.#pending > 0) return false;
    this.#syncActive = true;
    return true;
  }

  endSynchronous(): void {
    this.#syncActive = false;
  }

  private cancelQueuedDispatches(): Promise<void> {
    const queued = [...this.#queuedAdmissions];
    this.#generation += 1;
    this.#queueAbort.abort();
    this.#queueAbort = new AbortController();
    this.#tail = this.#active;
    return Promise.all(queued).then(() => undefined);
  }

  private waitForAdmission(previous: Promise<void>, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", finish);
        resolve();
      };
      void previous.then(finish, finish);
      signal.addEventListener("abort", finish, { once: true });
      if (signal.aborted) finish();
    });
  }
}
