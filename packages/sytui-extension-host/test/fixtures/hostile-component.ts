import type {
  ComponentExecutionGate,
  ComponentExecutionGateResult,
  ComponentRunner,
  ComponentRunnerStartRequest,
  ComponentRunnerStopRequest,
  ComponentRunnerTurnRequest,
} from "../../src/index.ts";

export class DeterministicExecutionGate implements ComponentExecutionGate {
  readonly limits: number[] = [];
  readonly #deadlines: boolean[];

  constructor(deadlines: readonly boolean[] = []) {
    this.#deadlines = [...deadlines];
  }

  async run(
    limitMicros: number,
    operation: () => Promise<unknown>,
  ): Promise<ComponentExecutionGateResult> {
    this.limits.push(limitMicros);
    if (this.#deadlines.shift() ?? false) return { kind: "deadline" };
    return { kind: "completed", value: await operation() };
  }
}

export class StopDeadlineExecutionGate implements ComponentExecutionGate {
  readonly limits: number[] = [];
  #calls = 0;

  async run(
    limitMicros: number,
    operation: () => Promise<unknown>,
  ): Promise<ComponentExecutionGateResult> {
    this.limits.push(limitMicros);
    this.#calls += 1;
    if (this.#calls === 1) return { kind: "completed", value: await operation() };
    void operation().catch(() => undefined);
    return { kind: "deadline" };
  }
}

export class HostileComponentRunner implements ComponentRunner {
  readonly starts: ComponentRunnerStartRequest[] = [];
  readonly turns: ComponentRunnerTurnRequest[] = [];
  readonly stops: ComponentRunnerStopRequest[] = [];
  readonly forcedDisposals: ComponentRunnerStopRequest[] = [];
  readonly #startResults: unknown[] = [];
  readonly #turnResults: unknown[] = [];
  failStart = false;
  failTurn = false;
  failStop = false;
  neverStop = false;

  queueStart(result: unknown): void {
    this.#startResults.push(result);
  }

  queueTurn(result: unknown): void {
    this.#turnResults.push(result);
  }

  start(request: ComponentRunnerStartRequest): Promise<unknown> {
    this.starts.push(request);
    if (this.failStart) return Promise.reject(new Error("hostile start failure"));
    return Promise.resolve(
      this.#startResults.shift() ?? {
        kind: "ready",
        memoryBytes: 64,
        imports: request.imports,
      },
    );
  }

  turn(request: ComponentRunnerTurnRequest): Promise<unknown> {
    this.turns.push(request);
    if (this.failTurn) return Promise.reject(new Error("hostile turn failure"));
    return Promise.resolve(
      this.#turnResults.shift() ?? { kind: "trap", trapCode: "fixture.empty-queue" },
    );
  }

  stop(request: ComponentRunnerStopRequest): Promise<void> {
    this.stops.push(request);
    if (this.neverStop) return new Promise<void>(() => undefined);
    return this.failStop ? Promise.reject(new Error("hostile stop failure")) : Promise.resolve();
  }

  forceDispose(request: ComponentRunnerStopRequest): void {
    this.forcedDisposals.push(request);
  }
}

class Deferred<Value> {
  readonly promise: Promise<Value>;
  #resolve: (value: Value) => void = () => {
    throw new Error("deferred value resolver is unavailable");
  };
  #reject: (reason: unknown) => void = () => {
    throw new Error("deferred value rejecter is unavailable");
  };

  constructor() {
    this.promise = new Promise<Value>((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
    });
  }

  resolve(value: Value): void {
    this.#resolve(value);
  }

  reject(reason: unknown): void {
    this.#reject(reason);
  }
}

export class DeferredComponentRunner implements ComponentRunner {
  readonly starts: ComponentRunnerStartRequest[] = [];
  readonly turns: ComponentRunnerTurnRequest[] = [];
  readonly stops: ComponentRunnerStopRequest[] = [];
  readonly #startCalls: Array<{
    readonly request: ComponentRunnerStartRequest;
    readonly pending: Deferred<unknown>;
  }> = [];
  readonly #turnCalls: Array<{
    readonly request: ComponentRunnerTurnRequest;
    readonly pending: Deferred<unknown>;
  }> = [];

  start(request: ComponentRunnerStartRequest): Promise<unknown> {
    const pending = new Deferred<unknown>();
    this.starts.push(request);
    this.#startCalls.push({ request, pending });
    return pending.promise;
  }

  turn(request: ComponentRunnerTurnRequest): Promise<unknown> {
    const pending = new Deferred<unknown>();
    this.turns.push(request);
    this.#turnCalls.push({ request, pending });
    return pending.promise;
  }

  stop(request: ComponentRunnerStopRequest): Promise<void> {
    this.stops.push(request);
    return Promise.resolve();
  }

  forceDispose(request: ComponentRunnerStopRequest): void {
    void request;
  }

  resolveStart(result?: unknown): void {
    const call = this.#startCalls.shift();
    if (call === undefined) throw new Error("no deferred start is pending");
    call.pending.resolve(
      result ?? {
        kind: "ready",
        memoryBytes: 64,
        imports: call.request.imports,
      },
    );
  }

  resolveTurn(result: unknown): void {
    const call = this.#turnCalls.shift();
    if (call === undefined) throw new Error("no deferred turn is pending");
    call.pending.resolve(result);
  }

  rejectStart(reason: unknown): void {
    const call = this.#startCalls.shift();
    if (call === undefined) throw new Error("no deferred start is pending");
    call.pending.reject(reason);
  }

  rejectTurn(reason: unknown): void {
    const call = this.#turnCalls.shift();
    if (call === undefined) throw new Error("no deferred turn is pending");
    call.pending.reject(reason);
  }
}
