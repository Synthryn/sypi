/**
 * sypi-debug/client — a minimal DAP client over an injectable transport.
 *
 * Rejects the adapter's unsupported reverse requests (`runInTerminal`,
 * `startDebugging`) so it never mistakes a missing capability for success. The
 * transport is injected (real = a spawned
 * adapter's stdio; test = an in-memory scripted adapter), so the whole client
 * is exercised without a real debugger.
 */
import { type DapMessage, encodeMessage, MessageBuffer } from "./rpc.ts";

/** Byte transport to a debug adapter. */
export interface Transport {
  send(data: Buffer): void;
  onData(handler: (chunk: Buffer) => void): void;
  /** Fatal transport failure (spawn ENOENT, unexpected adapter exit). */
  onError?(handler: (error: Error) => void): void;
  dispose(): void;
}

/** How execution resumes from a stopped thread. */
export type Granularity = "over" | "in" | "out" | "continue";

export interface LaunchConfig {
  program: string;
  args?: string[];
  cwd?: string;
  stopOnEntry?: boolean;
}

export interface AttachConfig {
  port: number;
  cwd?: string;
}

/** The top frame of a stop, flattened for display. */
export interface StopFrame {
  path?: string;
  line: number;
  name: string;
}

/** Where the program is after a launch or step. */
export interface StopInfo {
  reason: string;
  threadId?: number;
  frame?: StopFrame;
  output: string[];
  finished: boolean;
  exitCode?: number;
}

export interface ScopeVariable {
  name: string;
  value: string;
  type?: string;
}

export interface Scope {
  name: string;
  expensive: boolean;
  variables: ScopeVariable[];
}

/** Outcome of registering a breakpoint or logpoint. */
export interface BreakpointResult {
  file: string;
  line: number;
  verified: boolean;
  pending: boolean;
  message?: string;
}

/** The runtime boundary used by the tool and its deterministic test backend. */
export interface DebugBackend {
  launch(config: LaunchConfig): Promise<StopInfo>;
  attach(config: AttachConfig): Promise<StopInfo>;
  setBreakpoint(file: string, line: number, condition?: string): Promise<BreakpointResult>;
  setLogpoint(file: string, line: number, message: string): Promise<BreakpointResult>;
  step(granularity: Granularity): Promise<StopInfo>;
  inspect(frameIndex: number): Promise<Scope[]>;
  evaluate(expression: string, frameIndex: number): Promise<string>;
  terminate(): Promise<string[]>;
  isFinished(): boolean;
  dispose(): void;
}

export type EventHandler = (body: unknown) => void;

interface Pending {
  command: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/** A DAP source breakpoint (line-based, optionally conditional or a logpoint). */
export interface SourceBreakpoint {
  line: number;
  condition?: string;
  /** Non-stopping printf-style trace; `{expr}` segments are interpolated. */
  logMessage?: string;
}

/** The adapter's verification of a requested breakpoint. */
export interface Breakpoint {
  verified?: boolean;
  line?: number;
  message?: string;
}

export interface SetBreakpointsBody {
  breakpoints?: Breakpoint[];
}

/** One frame of a stopped thread's call stack. */
export interface StackFrame {
  id: number;
  name: string;
  line: number;
  column?: number;
  source?: { path?: string; name?: string };
}

export interface StackTraceBody {
  stackFrames?: StackFrame[];
  totalFrames?: number;
}

export interface DapScope {
  name: string;
  variablesReference: number;
  expensive?: boolean;
}

export interface ScopesBody {
  scopes?: DapScope[];
}

export interface DapVariable {
  name: string;
  value: string;
  type?: string;
  variablesReference?: number;
}

export interface VariablesBody {
  variables?: DapVariable[];
}

export interface EvaluateBody {
  result?: string;
  type?: string;
}

export interface StoppedEvent {
  reason: string;
  threadId?: number;
  description?: string;
  text?: string;
}

export interface OutputEvent {
  category?: string;
  output: string;
}

export interface ExitedEvent {
  exitCode: number;
}

export class DapClient {
  private readonly buffer = new MessageBuffer();
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Map<string, EventHandler[]>();
  private seq = 1;
  private failure: Error | undefined;
  private capabilities: Record<string, unknown> = {};

  constructor(private readonly transport: Transport) {
    this.transport.onData((chunk) => {
      for (const message of this.buffer.append(chunk)) this.dispatch(message);
    });
    this.transport.onError?.((error) => {
      this.fail(error);
    });
  }

  /** Record a fatal transport failure: reject in-flight and all future requests. */
  private fail(error: Error): void {
    if (this.failure !== undefined) return;
    this.failure = error;
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const pending of waiting) pending.reject(error);
  }

  private dispatch(message: DapMessage): void {
    if (message.type === "response" && message.request_seq !== undefined) {
      const pending = this.pending.get(message.request_seq);
      if (pending === undefined) return;
      this.pending.delete(message.request_seq);
      if (message.success === false) {
        pending.reject(new Error(message.message ?? `${pending.command} failed`));
      } else {
        pending.resolve(message.body);
      }
      return;
    }
    if (message.type === "event" && message.event !== undefined) {
      for (const handler of this.listeners.get(message.event) ?? []) handler(message.body);
      return;
    }
    // Reverse requests need a response, but this single-session client cannot
    // launch terminals or attach child sessions on the adapter's behalf.
    if (message.type === "request" && message.command !== undefined && message.seq !== undefined) {
      this.respond(message.seq, message.command);
    }
  }

  private respond(requestSeq: number, command: string): void {
    this.transport.send(
      encodeMessage({
        seq: this.seq++,
        type: "response",
        request_seq: requestSeq,
        success: false,
        command,
        message: `debug: adapter reverse request ${command} is unsupported`,
      }),
    );
  }

  /** Send a DAP request and resolve with its response `body`. */
  request<T>(command: string, args?: unknown): Promise<T> {
    if (this.failure !== undefined) return Promise.reject(this.failure);
    const seq = this.seq++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(seq, { command, resolve: resolve as (value: unknown) => void, reject });
      const message: DapMessage = { seq, type: "request", command };
      if (args !== undefined) message.arguments = args;
      this.transport.send(encodeMessage(message));
    });
  }

  /** Subscribe to a DAP event (`stopped`, `output`, `terminated`, `initialized`, …). */
  on(event: string, handler: EventHandler): void {
    const list = this.listeners.get(event) ?? [];
    list.push(handler);
    this.listeners.set(event, list);
  }

  /** Capabilities the adapter advertised in its `initialize` response. */
  setCapabilities(capabilities: Record<string, unknown> | undefined): void {
    this.capabilities = capabilities ?? {};
  }

  supports(capability: string): boolean {
    return Boolean(this.capabilities[capability]);
  }

  dispose(): void {
    this.transport.dispose();
  }
}

/** Interpolate a DAP logpoint `{expr}` message against a variable map (used by
 * fakes and by adapters that don't evaluate logpoints themselves). Real adapters
 * interpolate on their own; this is the pure helper for rendering/testing. */
export function interpolateLogMessage(message: string, values: Record<string, string>): string {
  return message.replace(/\{([^}]*)\}/g, (_whole, expr: string) => values[expr.trim()] ?? "");
}
