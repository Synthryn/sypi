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

export class HostileComponentRunner implements ComponentRunner {
  readonly starts: ComponentRunnerStartRequest[] = [];
  readonly turns: ComponentRunnerTurnRequest[] = [];
  readonly stops: ComponentRunnerStopRequest[] = [];
  readonly #startResults: unknown[] = [];
  readonly #turnResults: unknown[] = [];
  failStart = false;
  failTurn = false;
  failStop = false;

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
    return this.failStop ? Promise.reject(new Error("hostile stop failure")) : Promise.resolve();
  }
}
