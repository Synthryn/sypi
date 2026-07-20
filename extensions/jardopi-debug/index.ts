/**
 * jardopi-debug — agent-driven debugging as ONE tool over the Debug Adapter
 * Protocol, mirroring how code-intel drives a language server.
 *
 * ONE `debug` tool (op: launch|attach|break|trace|step|inspect|eval|terminate)
 * spawns a JS debug adapter (vscode-js-debug) on demand and speaks DAP to it over
 * stdio (Content-Length framing, JSON messages). break/trace before launch queue
 * and apply once the adapter is up; trace sets a NON-STOPPING logpoint that emits
 * printf-style output WITHOUT editing source (L3-perfect zero-edit tracing);
 * step/inspect/eval drive a stopped thread. The adapter is spawned lazily on the
 * first launch/attach and killed when the session ends, so there is zero standing
 * cost and only one live session's memory at a time (safe under the 8GB ceiling).
 * The transport is injectable so the whole client is tested against a scripted
 * fake adapter with no real debugger present, and a missing adapter binary
 * fails closed with an install hint rather than crashing Pi (like code-intel's
 * LSP-missing path). Nothing is persisted; the tool never writes the user's files
 * (L3) — logpoints are the zero-edit substitute for print statements.
 */
import { spawn } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  activeProfile,
  type ConfigCoercers,
  readExtConfig,
  readProfile,
} from "../../core/index.ts";
import {
  type Breakpoint,
  DapClient,
  type EvaluateBody,
  type ExitedEvent,
  type OutputEvent,
  type ScopesBody,
  type SetBreakpointsBody,
  type SourceBreakpoint,
  type StackFrame,
  type StackTraceBody,
  type StoppedEvent,
  type Transport,
  type VariablesBody,
} from "./client.ts";

export type Granularity = "over" | "in" | "out" | "continue";

/** DAP command for each step granularity. */
const STEP_COMMAND: Record<Granularity, string> = {
  over: "next",
  in: "stepIn",
  out: "stepOut",
  continue: "continue",
};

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

/** Where the program is after a launch/step: stopped at a frame, or finished. */
export interface StopInfo {
  reason: string;
  threadId?: number;
  frame?: StopFrame;
  /** Output (including logpoint messages) emitted since the last stop. */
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
  /** DAP "expensive" scopes (e.g. Global) are listed but not expanded. */
  expensive: boolean;
  variables: ScopeVariable[];
}

/** Outcome of registering a breakpoint/logpoint (queued, or verified by adapter). */
export interface BreakpointResult {
  file: string;
  line: number;
  verified: boolean;
  /** Queued before launch; applies when the adapter comes up. */
  pending: boolean;
  message?: string;
}

/** What the tool needs; real impl spawns an adapter, tests inject a fake. */
export interface DebugBackend {
  launch(config: LaunchConfig): Promise<StopInfo>;
  attach(config: AttachConfig): Promise<StopInfo>;
  setBreakpoint(file: string, line: number, condition?: string): Promise<BreakpointResult>;
  setLogpoint(file: string, line: number, message: string): Promise<BreakpointResult>;
  step(granularity: Granularity): Promise<StopInfo>;
  inspect(frameIndex: number): Promise<Scope[]>;
  evaluate(expression: string, frameIndex: number): Promise<string>;
  terminate(): Promise<string[]>;
  /** True once the session has ended (adapter exited); the tool then spins a fresh one. */
  isFinished(): boolean;
  dispose(): void;
}

interface AdapterCommand {
  command: string;
  args: string[];
}

const ADAPTER_ENV = "JARDOPI_JS_DEBUG";
/** Bound on the DAP handshake steps (initialize / initialized / launch response). */
const HANDSHAKE_MS = 15_000;
/** Bound on the wait for the first stop/termination after launch. */
const SETTLE_MS = 30_000;
const DEFAULT_ADAPTER_BIN = "js-debug-adapter";
const DEFAULT_ADAPTER: AdapterCommand = { command: DEFAULT_ADAPTER_BIN, args: [] };

/** The `debug` profile block, folded into `profile.json` (T-270). */
interface DebugConfig {
  /** DAP adapter command; env `JARDOPI_JS_DEBUG` overrides it when set. */
  jsAdapter: string;
}

const DEBUG_DEFAULTS: DebugConfig = { jsAdapter: DEFAULT_ADAPTER_BIN };
const DEBUG_COERCERS: ConfigCoercers<DebugConfig> = {
  jsAdapter: (raw) => (typeof raw === "string" && raw.trim() !== "" ? raw : undefined),
};

/** The untyped `debug` block off the active profile (`debug` is not on the Profile type yet, T-270). */
function profileDebugBlock(cwd: string | undefined): unknown {
  const profile: unknown = readProfile(activeProfile(cwd));
  return typeof profile === "object" && profile !== null
    ? (profile as Record<string, unknown>)["debug"]
    : undefined;
}

/** Split an adapter command spec ("node /path/x.js") into command + args; undefined when blank. */
function parseAdapterCommand(spec: string): AdapterCommand | undefined {
  const [command, ...args] = spec.trim().split(/\s+/);
  return command === undefined || command === "" ? undefined : { command, args };
}

/**
 * Resolve the adapter command. The profile's `debug.jsAdapter` string is the base
 * (default `js-debug-adapter`; a non-string there warns once via `warn` and falls
 * back to the default); `JARDOPI_JS_DEBUG`, when set and non-empty, OVERRIDES it.
 * Either source is split on spaces so `node /path/dapDebugServer.js` works.
 */
export function resolveAdapter(cwd?: string, warn?: (message: string) => void): AdapterCommand {
  const { jsAdapter } = readExtConfig(profileDebugBlock(cwd), DEBUG_COERCERS, DEBUG_DEFAULTS, {
    scope: "debug",
    ...(warn !== undefined ? { onBadKey: warn } : {}),
  });
  const override = process.env[ADAPTER_ENV];
  const spec = override !== undefined && override.trim() !== "" ? override : jsAdapter;
  return parseAdapterCommand(spec) ?? DEFAULT_ADAPTER;
}

// stdio errors (e.g. EPIPE after the adapter dies) surface via the child's own
// error/exit handlers; swallow the duplicates so an unhandled stream "error"
// can't crash the host process.
function ignoreStreamError(): void {}

/** Spawn a debug adapter and expose its stdio as a DAP transport. */
function spawnTransport(adapter: AdapterCommand, cwd: string): Transport {
  const child = spawn(adapter.command, adapter.args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
  let disposed = false;
  let failed: Error | undefined;
  let onError: ((error: Error) => void) | undefined;
  const failTransport = (error: Error): void => {
    if (disposed || failed !== undefined) return;
    failed = error;
    onError?.(error);
  };
  child.on("error", (error) => {
    const notFound = "code" in error && error.code === "ENOENT";
    failTransport(
      notFound
        ? new Error(
            `debug: ${adapter.command} not found — install vscode-js-debug ` +
              `(the js-debug-adapter binary) or set ${ADAPTER_ENV}`,
          )
        : error,
    );
  });
  child.on("exit", (code, signal) => {
    failTransport(
      new Error(
        `debug: ${adapter.command} exited unexpectedly (${signal ?? `code ${code ?? "?"}`})`,
      ),
    );
  });
  child.stdin?.on("error", ignoreStreamError);
  child.stdout?.on("error", ignoreStreamError);
  return {
    send: (data) => {
      if (disposed || failed !== undefined) return;
      child.stdin?.write(data);
    },
    onData: (handler) => {
      child.stdout?.on("data", handler);
    },
    onError: (handler) => {
      onError = handler;
      if (failed !== undefined) handler(failed);
    },
    dispose: () => {
      disposed = true;
      child.kill();
    },
  };
}

/** Split accumulated output chunks into lines, dropping a single trailing newline. */
function toLines(chunks: string[]): string[] {
  const text = chunks.join("");
  if (text === "") return [];
  return text.replace(/\r?\n$/, "").split(/\r?\n/);
}

/**
 * A live debug session: owns the DAP client, the pending breakpoint set, and the
 * stopped/terminated state. Spawns the adapter on the first launch/attach and
 * kills it when the program ends, so there is no standing process (L3). The
 * transport is injectable so the session is tested against a scripted adapter.
 */
export class DebugSession implements DebugBackend {
  private readonly client: DapClient;
  private readonly transport: Transport;
  private readonly breakpoints = new Map<string, SourceBreakpoint[]>();
  private readonly settleWaiters: Array<() => void> = [];
  private readonly initializedWaiters: Array<() => void> = [];
  private outputChunks: string[] = [];
  private stoppedThreadId: number | undefined;
  private lastStopReason = "stopped";
  private exitCode: number | undefined;
  private initializedFired = false;
  private launched = false;
  private terminated = false;
  private disposed = false;

  constructor(
    private readonly root: string,
    connect?: (root: string) => Transport,
    warn?: (message: string) => void,
  ) {
    this.transport = (connect ?? ((r) => spawnTransport(resolveAdapter(r, warn), r)))(root);
    this.client = new DapClient(this.transport);
    this.client.on("initialized", () => {
      this.initializedFired = true;
      const waiters = [...this.initializedWaiters];
      this.initializedWaiters.length = 0;
      for (const waiter of waiters) waiter();
    });
    this.client.on("output", (body) => {
      const event = body as OutputEvent | null;
      if (event !== null && typeof event.output === "string") this.outputChunks.push(event.output);
    });
    this.client.on("stopped", (body) => {
      const event = body as StoppedEvent | null;
      this.stoppedThreadId = event?.threadId;
      this.lastStopReason = event?.reason ?? "stopped";
      this.fireSettle();
    });
    this.client.on("terminated", () => {
      this.markTerminated();
    });
    this.client.on("exited", (body) => {
      const event = body as ExitedEvent | null;
      if (event !== null && typeof event.exitCode === "number") this.exitCode = event.exitCode;
      this.markTerminated();
    });
  }

  private markTerminated(): void {
    this.terminated = true;
    this.stoppedThreadId = undefined;
    this.fireSettle();
  }

  private fireSettle(): void {
    const waiters = [...this.settleWaiters];
    this.settleWaiters.length = 0;
    for (const waiter of waiters) waiter();
  }

  /** Resolve on the next stop or termination (immediately if already ended). */
  private nextSettle(): Promise<void> {
    if (this.terminated) return Promise.resolve();
    return new Promise((resolve) => this.settleWaiters.push(resolve));
  }

  private waitInitialized(): Promise<void> {
    if (this.initializedFired) return Promise.resolve();
    return new Promise((resolve) => this.initializedWaiters.push(resolve));
  }

  private launchArgs(config: LaunchConfig): Record<string, unknown> {
    return {
      type: "pwa-node",
      request: "launch",
      name: "jardopi-debug",
      program: config.program,
      cwd: config.cwd ?? this.root,
      console: "internalConsole",
      internalConsoleOptions: "neverOpen",
      ...(config.args !== undefined ? { args: config.args } : {}),
      ...(config.stopOnEntry !== undefined ? { stopOnEntry: config.stopOnEntry } : {}),
    };
  }

  private attachArgs(config: AttachConfig): Record<string, unknown> {
    return {
      type: "pwa-node",
      request: "attach",
      name: "jardopi-debug",
      port: config.port,
      cwd: config.cwd ?? this.root,
    };
  }

  private async sendBreakpoints(file: string, bps: SourceBreakpoint[]): Promise<Breakpoint[]> {
    const body = await this.client.request<SetBreakpointsBody | null>("setBreakpoints", {
      source: { path: file },
      breakpoints: bps.map((bp) => ({
        line: bp.line,
        ...(bp.condition !== undefined ? { condition: bp.condition } : {}),
        ...(bp.logMessage !== undefined ? { logMessage: bp.logMessage } : {}),
      })),
    });
    return body?.breakpoints ?? [];
  }

  private async configure(): Promise<void> {
    for (const [file, bps] of this.breakpoints) await this.sendBreakpoints(file, bps);
    if (this.client.supports("supportsConfigurationDoneRequest")) {
      await this.client.request("configurationDone", {});
    }
  }

  /**
   * The DAP startup handshake: initialize, send launch/attach, wait for the
   * adapter's `initialized` event, push breakpoints + configurationDone, await
   * the launch response, then settle on the first stop or termination.
   */
  private async start(
    request: "launch" | "attach",
    args: Record<string, unknown>,
  ): Promise<StopInfo> {
    if (this.launched) throw new Error("a debug session is already active; terminate it first");
    try {
      const caps = await this.withDeadline(
        this.client.request<Record<string, unknown> | null>("initialize", {
          clientID: "jardopi",
          clientName: "jardopi-debug",
          adapterID: "pwa-node",
          pathFormat: "path",
          linesStartAt1: true,
          columnsStartAt1: true,
          supportsRunInTerminalRequest: false,
          supportsStartDebuggingRequest: false,
        }),
        HANDSHAKE_MS,
        "initialize",
      );
      this.client.setCapabilities(caps ?? {});
      const settled = this.nextSettle();
      const requestDone = this.client.request(request, args);
      // If configuration throws we still consume the launch promise's outcome so a
      // late rejection can't surface as an unhandled rejection.
      void requestDone.catch(() => {});
      await this.withDeadline(this.waitInitialized(), HANDSHAKE_MS, "initialized event");
      await this.configure();
      await this.withDeadline(requestDone, HANDSHAKE_MS, `${request} response`);
      this.launched = true;
      // A stalled/dead adapter or a runaway program would otherwise hang the turn
      // forever — bound the wait for the first stop/termination.
      await this.withDeadline(settled, SETTLE_MS, "first stop");
      return this.snapshot();
    } catch (error) {
      this.dispose(); // kill the adapter on a failed/timed-out handshake — no leak
      throw error;
    }
  }

  /** Reject if `p` doesn't settle within `ms` — bounds every DAP wait. */
  private async withDeadline<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`debug adapter timed out waiting for ${label}`)),
        ms,
      );
    });
    try {
      return await Promise.race([p, timeout]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  launch(config: LaunchConfig): Promise<StopInfo> {
    return this.start("launch", this.launchArgs(config));
  }

  attach(config: AttachConfig): Promise<StopInfo> {
    return this.start("attach", this.attachArgs(config));
  }

  private async registerBreakpoint(file: string, bp: SourceBreakpoint): Promise<BreakpointResult> {
    const list = this.breakpoints.get(file) ?? [];
    list.push(bp);
    this.breakpoints.set(file, list);
    if (!this.launched || this.terminated) {
      return { file, line: bp.line, verified: false, pending: true };
    }
    const verified = await this.sendBreakpoints(file, list);
    const match = verified[verified.length - 1];
    return {
      file,
      line: match?.line ?? bp.line,
      verified: match?.verified ?? false,
      pending: false,
      ...(match?.message !== undefined ? { message: match.message } : {}),
    };
  }

  setBreakpoint(file: string, line: number, condition?: string): Promise<BreakpointResult> {
    return this.registerBreakpoint(file, {
      line,
      ...(condition !== undefined ? { condition } : {}),
    });
  }

  setLogpoint(file: string, line: number, message: string): Promise<BreakpointResult> {
    return this.registerBreakpoint(file, { line, logMessage: message });
  }

  async step(granularity: Granularity): Promise<StopInfo> {
    if (!this.launched) throw new Error("no active debug session; launch or attach first");
    if (this.terminated) throw new Error("debug session has ended");
    const threadId = this.stoppedThreadId;
    if (threadId === undefined) throw new Error("program is not stopped; nothing to step");
    const settled = this.nextSettle();
    this.stoppedThreadId = undefined;
    await this.client.request(STEP_COMMAND[granularity], { threadId });
    await settled;
    return this.snapshot();
  }

  private async frameAt(index: number): Promise<StackFrame> {
    if (this.terminated) throw new Error("debug session has ended");
    const threadId = this.stoppedThreadId;
    if (threadId === undefined) throw new Error("program is not stopped");
    const body = await this.client.request<StackTraceBody | null>("stackTrace", {
      threadId,
      startFrame: 0,
      levels: 20,
    });
    const frame = (body?.stackFrames ?? [])[index];
    if (frame === undefined) throw new Error(`no stack frame at index ${index}`);
    return frame;
  }

  async inspect(frameIndex: number): Promise<Scope[]> {
    const frame = await this.frameAt(frameIndex);
    const body = await this.client.request<ScopesBody | null>("scopes", { frameId: frame.id });
    const out: Scope[] = [];
    for (const scope of body?.scopes ?? []) {
      if (scope.expensive === true) {
        out.push({ name: scope.name, expensive: true, variables: [] });
        continue;
      }
      const vars = await this.client.request<VariablesBody | null>("variables", {
        variablesReference: scope.variablesReference,
      });
      out.push({
        name: scope.name,
        expensive: false,
        variables: (vars?.variables ?? []).map((v) => ({
          name: v.name,
          value: v.value,
          ...(v.type !== undefined ? { type: v.type } : {}),
        })),
      });
    }
    return out;
  }

  async evaluate(expression: string, frameIndex: number): Promise<string> {
    const frame = await this.frameAt(frameIndex);
    const body = await this.client.request<EvaluateBody | null>("evaluate", {
      expression,
      frameId: frame.id,
      context: "repl",
    });
    return body?.result ?? "";
  }

  async terminate(): Promise<string[]> {
    if (this.launched && !this.terminated && !this.disposed) {
      try {
        await this.client.request("disconnect", { terminateDebuggee: true });
      } catch {
        // adapter may already be gone; fall through to the hard dispose below.
      }
    }
    this.terminated = true;
    const output = toLines(this.outputChunks);
    this.outputChunks = [];
    this.dispose();
    return output;
  }

  isFinished(): boolean {
    return this.terminated || this.disposed;
  }

  /** Snapshot the current stop (or termination), draining buffered output. */
  private async snapshot(): Promise<StopInfo> {
    const output = toLines(this.outputChunks);
    this.outputChunks = [];
    if (this.terminated) {
      // Program ended: kill the adapter so it exits after the session (L3).
      this.dispose();
      return {
        reason: "terminated",
        output,
        finished: true,
        ...(this.exitCode !== undefined ? { exitCode: this.exitCode } : {}),
      };
    }
    const threadId = this.stoppedThreadId;
    let frame: StopFrame | undefined;
    if (threadId !== undefined) {
      try {
        const top = await this.frameAt(0);
        frame = {
          line: top.line,
          name: top.name,
          ...(top.source?.path !== undefined ? { path: top.source.path } : {}),
        };
      } catch {
        frame = undefined;
      }
    }
    return {
      reason: this.lastStopReason,
      output,
      finished: false,
      ...(threadId !== undefined ? { threadId } : {}),
      ...(frame !== undefined ? { frame } : {}),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.client.dispose();
  }
}

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("launch"),
      Type.Literal("attach"),
      Type.Literal("break"),
      Type.Literal("trace"),
      Type.Literal("step"),
      Type.Literal("inspect"),
      Type.Literal("eval"),
      Type.Literal("terminate"),
    ],
    {
      description:
        "launch (start a Node program) · attach (connect to a --inspect port) · " +
        "break (set a breakpoint) · trace (set a non-stopping logpoint) · " +
        "step · inspect (scopes/variables) · eval (expression) · terminate",
    },
  ),
  program: Type.Optional(
    Type.String({ description: "op:launch — entry script path (absolute or cwd-relative)" }),
  ),
  args: Type.Optional(
    Type.Array(Type.String(), { description: "op:launch — arguments passed to the program" }),
  ),
  cwd: Type.Optional(
    Type.String({ description: "op:launch/attach — working directory (defaults to cwd)" }),
  ),
  port: Type.Optional(
    Type.Number({ description: "op:attach — inspector port of a running --inspect process" }),
  ),
  stopOnEntry: Type.Optional(Type.Boolean({ description: "op:launch — pause on the first line" })),
  file: Type.Optional(
    Type.String({ description: "op:break/trace — source file (absolute or cwd-relative)" }),
  ),
  line: Type.Optional(Type.Number({ description: "op:break/trace — 1-based source line" })),
  condition: Type.Optional(
    Type.String({ description: "op:break — only stop when this expression is truthy" }),
  ),
  message: Type.Optional(
    Type.String({
      description: "op:trace — logpoint message; {expr} segments are interpolated, no source edit",
    }),
  ),
  granularity: Type.Optional(
    Type.Union(
      [Type.Literal("over"), Type.Literal("in"), Type.Literal("out"), Type.Literal("continue")],
      {
        description: "op:step — over (default) · in · out · continue",
      },
    ),
  ),
  expression: Type.Optional(
    Type.String({ description: "op:eval — expression evaluated in the stopped frame" }),
  ),
  frame: Type.Optional(
    Type.Number({ description: "op:inspect/eval — 0-based stack frame (0 = top, default)" }),
  ),
});

interface DebugDetails {
  op: string;
}

function ok(
  text: string,
  op: string,
): {
  content: Array<{ type: "text"; text: string }>;
  details: DebugDetails;
} {
  return { content: [{ type: "text", text }], details: { op } };
}

function fail(message: string): {
  content: Array<{ type: "text"; text: string }>;
  details: undefined;
  isError: true;
} {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

function resolvePath(path: string, cwd: string): string {
  return isAbsolute(path) ? path : join(cwd, path);
}

function formatStop(info: StopInfo): string {
  const lines: string[] = [];
  if (info.finished) {
    lines.push(
      info.exitCode !== undefined ? `program exited (code ${info.exitCode})` : "program terminated",
    );
  } else if (info.frame !== undefined) {
    lines.push(
      `stopped (${info.reason}) — ${info.frame.name} at ${info.frame.path ?? "?"}:${info.frame.line}`,
    );
  } else {
    lines.push(`stopped (${info.reason}) — thread ${info.threadId ?? "?"}`);
  }
  if (info.output.length > 0) {
    lines.push("output:");
    for (const line of info.output) lines.push(`  ${line}`);
  }
  return lines.join("\n");
}

function formatBreakpoint(bp: BreakpointResult, kind: "breakpoint" | "logpoint"): string {
  if (bp.pending) return `${kind} queued at ${bp.file}:${bp.line} (applies on launch)`;
  const status = bp.verified ? "set" : "unverified";
  const suffix = bp.message !== undefined ? ` — ${bp.message}` : "";
  return `${kind} ${status} at ${bp.file}:${bp.line}${suffix}`;
}

function formatScopes(scopes: Scope[]): string {
  if (scopes.length === 0) return "no scopes (is the program stopped?)";
  const lines: string[] = [];
  for (const scope of scopes) {
    if (scope.expensive) {
      lines.push(`${scope.name}: (not expanded)`);
      continue;
    }
    lines.push(`${scope.name}:`);
    if (scope.variables.length === 0) lines.push("  (empty)");
    for (const v of scope.variables) {
      lines.push(`  ${v.name} = ${v.value}${v.type !== undefined ? `  (${v.type})` : ""}`);
    }
  }
  return lines.join("\n");
}

/** Wire the `debug` tool, resolving one session per workspace root. */
export function registerDebug(
  pi: ExtensionAPI,
  makeSession: (root: string, warn?: (message: string) => void) => DebugBackend,
): void {
  const sessions = new Map<string, DebugBackend>();
  const sessionFor = (root: string, warn: (message: string) => void): DebugBackend => {
    const existing = sessions.get(root);
    if (existing !== undefined && !existing.isFinished()) return existing;
    const created = makeSession(root, warn);
    sessions.set(root, created);
    return created;
  };

  // Never leak a spawned adapter child past the Pi session (8GB ceiling + the
  // "adapter exits after the session" contract). mirrors netpeek/mcp shutdown.
  pi.on("session_shutdown", () => {
    for (const session of sessions.values()) session.dispose();
    sessions.clear();
  });

  pi.registerTool({
    name: "debug",
    label: "Debug",
    description:
      "Agent-driven debugging over the Debug Adapter Protocol; spawns a JS debug " +
      "adapter (vscode-js-debug) ON DEMAND — zero cost until invoked, exits after " +
      "the session. op:launch starts a Node program (program, args?, cwd?, " +
      "stopOnEntry?); op:attach connects to a running --inspect process (port). " +
      "op:break sets a breakpoint (file, 1-based line, optional condition); " +
      "op:trace sets a NON-STOPPING logpoint (file, line, message with {expr} " +
      "interpolation) that prints WITHOUT editing source; break/trace before " +
      "launch queue and apply on launch. op:step resumes the stopped thread " +
      "(granularity over|in|out|continue). op:inspect lists scopes/variables at " +
      "the stopped frame (frame, default top); op:eval evaluates an expression in " +
      "that frame. op:terminate ends the session. The adapter defaults to " +
      `js-debug-adapter; set profile debug.jsAdapter (or ${ADAPTER_ENV}, which wins) to override it.`,
    parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const session = sessionFor(ctx.cwd, (message) => ctx.ui.notify(message, "warning"));
      try {
        if (params.op === "launch") {
          if (params.program === undefined || params.program === "") {
            return fail("op:launch requires program");
          }
          const info = await session.launch({
            program: resolvePath(params.program, ctx.cwd),
            cwd: params.cwd ?? ctx.cwd,
            ...(params.args !== undefined ? { args: params.args } : {}),
            ...(params.stopOnEntry !== undefined ? { stopOnEntry: params.stopOnEntry } : {}),
          });
          return ok(formatStop(info), "launch");
        }
        if (params.op === "attach") {
          if (params.port === undefined) return fail("op:attach requires port");
          const info = await session.attach({ port: params.port, cwd: params.cwd ?? ctx.cwd });
          return ok(formatStop(info), "attach");
        }
        if (params.op === "break") {
          if (params.file === undefined || params.line === undefined) {
            return fail("op:break requires file and line");
          }
          const bp = await session.setBreakpoint(
            resolvePath(params.file, ctx.cwd),
            params.line,
            params.condition,
          );
          return ok(formatBreakpoint(bp, "breakpoint"), "break");
        }
        if (params.op === "trace") {
          if (params.file === undefined || params.line === undefined) {
            return fail("op:trace requires file and line");
          }
          if (params.message === undefined || params.message === "") {
            return fail("op:trace requires message");
          }
          const bp = await session.setLogpoint(
            resolvePath(params.file, ctx.cwd),
            params.line,
            params.message,
          );
          return ok(formatBreakpoint(bp, "logpoint"), "trace");
        }
        if (params.op === "step") {
          const info = await session.step(params.granularity ?? "over");
          return ok(formatStop(info), "step");
        }
        if (params.op === "inspect") {
          const scopes = await session.inspect(params.frame ?? 0);
          return ok(formatScopes(scopes), "inspect");
        }
        if (params.op === "eval") {
          if (params.expression === undefined || params.expression === "") {
            return fail("op:eval requires expression");
          }
          const result = await session.evaluate(params.expression, params.frame ?? 0);
          return ok(result === "" ? "(no value)" : result, "eval");
        }
        const output = await session.terminate();
        const body =
          output.length === 0 ? "debug session ended" : `debug session ended\n${output.join("\n")}`;
        return ok(body, "terminate");
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
  });
}

export default function (pi: ExtensionAPI): void {
  registerDebug(pi, (root, warn) => new DebugSession(root, undefined, warn));
}
