import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import type { AdapterSpec } from "./adapters.ts";
import { DapClient } from "./dap.ts";

/** A failure the person or the model can act on; its message is returned as the tool result. */
export class DebugError extends Error {}

export type State = "idle" | "running" | "stopped" | "terminated";
export type Exceptions = "none" | "uncaught" | "all";
export interface Stop {
  readonly reason: string;
  readonly text: string;
  readonly threadId: number;
}
export interface Frame {
  readonly id: number;
  readonly name: string;
  readonly file: string | undefined;
  readonly source: string;
  readonly line: number;
}
export interface Breakpoint {
  readonly file: string;
  readonly line: number;
  readonly condition?: string;
  readonly logMessage?: string;
  verified: boolean;
  /** The line the adapter really placed it on, when that is not the requested one. */
  actual?: number;
  message?: string;
}
export interface Variable {
  readonly name: string;
  readonly value: string;
  readonly type: string;
  readonly ref: number;
}
export interface Scope {
  readonly name: string;
  readonly ref: number;
  readonly expensive: boolean;
}
type Body = Record<string, unknown>;
const BUFFER = 256 * 1024;
const str = (value: unknown, fallback = "") => (typeof value === "string" ? value : fallback);
const num = (value: unknown, fallback = 0) => (typeof value === "number" ? value : fallback);

/** One debugging session of a SyPi session: the breakpoints it keeps and the program it runs. */
export class DebugSession {
  state: State = "idle";
  stop: Stop | undefined;
  exitCode: number | undefined;
  /** Why the run ended when the program did not end it itself. */
  endNote = "";
  adapter: AdapterSpec | undefined;
  program = "";
  mode: "launch" | "attach" = "launch";
  exceptions: Exceptions = "none";
  readonly breakpoints: Breakpoint[] = [];
  private client: DapClient | undefined;
  private child: ChildProcess | undefined;
  /** The last of the program's output, kept for the panel after tool calls drain the rest. */
  tail = "";
  private output = "";
  private cut = 0;
  private stderrTail = "";
  private settlers: (() => void)[] = [];
  private capabilities: Body = {};
  private initialized: (() => void) | undefined;

  private set(state: State) {
    this.state = state;
    if (state === "running") return;
    const waiting = this.settlers;
    this.settlers = [];
    for (const wake of waiting) wake();
  }

  /** Resolves when the program stops or ends, or after `ms`, whichever is first. */
  async settled(ms: number): Promise<void> {
    if (this.state !== "running") return;
    const timer = new AbortController();
    const woken = new Promise<void>((resolve) => this.settlers.push(resolve));
    await Promise.race([woken, sleep(ms, undefined, { signal: timer.signal }).catch(() => {})]);
    timer.abort();
  }

  /** What the program printed since the last call, newest end kept when it is longer than `max`. */
  takeOutput(max: number): { text: string; cut: number } {
    const bytes = Buffer.from(this.output, "utf8");
    const text =
      bytes.length > max ? bytes.subarray(bytes.length - max).toString("utf8") : this.output;
    const cut = this.cut + Math.max(0, bytes.length - max);
    this.output = "";
    this.cut = 0;
    return { text, cut };
  }

  private onEvent(event: string, body: Body) {
    if (event === "output") {
      const category = str(body["category"], "console");
      if (category === "telemetry") return;
      this.output += str(body["output"]);
      this.tail = (this.tail + str(body["output"])).slice(-1500);
      if (this.output.length > BUFFER) {
        this.cut += this.output.length - BUFFER;
        this.output = this.output.slice(-BUFFER);
      }
    } else if (event === "stopped") {
      this.stop = {
        reason: str(body["reason"], "pause"),
        text: str(body["text"]) || str(body["description"]),
        threadId: num(body["threadId"], this.stop?.threadId ?? 1),
      };
      this.set("stopped");
    } else if (event === "continued") {
      if (this.state === "stopped") {
        this.stop = undefined;
        this.set("running");
      }
    } else if (event === "exited") this.exitCode = num(body["exitCode"]);
    else if (event === "terminated") this.set("terminated");
    else if (event === "initialized") this.initialized?.();
    else if (event === "breakpoint") {
      const found = body["breakpoint"] as
        | { message?: string; verified?: boolean; line?: number }
        | undefined;
      const hit = this.breakpoints.find((entry) => entry.message === undefined && !entry.verified);
      if (found?.verified && hit) {
        hit.verified = true;
        if (found.line !== undefined && found.line !== hit.line) hit.actual = found.line;
      }
    }
  }

  get live(): boolean {
    return this.state === "running" || this.state === "stopped";
  }

  /** Starts the adapter, runs the standard configuration sequence and returns once the program runs. */
  async begin(
    spec: AdapterSpec,
    request: "launch" | "attach",
    args: object,
    cwd: string,
    label: string,
  ) {
    if (this.live)
      throw new DebugError("A program is already being debugged. Call debug.stop first.");
    this.adapter = spec;
    this.program = label;
    this.mode = request;
    this.stop = undefined;
    this.exitCode = undefined;
    this.endNote = "";
    this.output = "";
    this.tail = "";
    this.cut = 0;
    this.stderrTail = "";
    for (const breakpoint of this.breakpoints) {
      breakpoint.verified = false;
      delete breakpoint.message;
      delete breakpoint.actual;
    }
    const child = spawn(spec.command, [...spec.args], {
      cwd,
      env: { ...spec.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    child.stderr.on("data", (data: Buffer) => {
      this.stderrTail = (this.stderrTail + data.toString("utf8")).slice(-1500);
    });
    const failed = new Promise<never>((_, reject) => {
      child.once("error", (error) =>
        reject(new DebugError(`Cannot start ${spec.label}: ${error.message}`)),
      );
    });
    failed.catch(() => {});
    const client = new DapClient(child.stdout, child.stdin, () => {
      if (this.live) {
        this.endNote = `The debug adapter ended unexpectedly${this.stderrTail === "" ? "" : `: ${this.stderrTail.trim().split("\n").at(-1)}`}`;
        this.set("terminated");
      }
    });
    this.client = client;
    client.onEvent = (event, body) => this.onEvent(event, body);
    this.state = "running";
    try {
      const ready = new Promise<void>((resolve) => (this.initialized = resolve));
      this.capabilities = await Promise.race([
        client.request("initialize", {
          clientID: "sypi",
          clientName: "SyPi",
          adapterID: spec.id,
          linesStartAt1: true,
          columnsStartAt1: true,
          pathFormat: "path",
          supportsVariableType: true,
        }),
        failed,
      ]);
      const started = client.request(request, args, 30000);
      started.catch(() => {});
      await Promise.race([ready, started, failed]);
      for (const file of new Set(this.breakpoints.map((entry) => entry.file)))
        await this.sync(file);
      if (this.exceptions !== "none") await this.syncExceptions();
      if (this.capabilities["supportsConfigurationDoneRequest"] === true)
        await client.request("configurationDone");
      await started;
    } catch (error) {
      this.kill();
      this.set("terminated");
      const tail = this.stderrTail.trim();
      throw error instanceof DebugError
        ? error
        : new DebugError(
            `${String(error instanceof Error ? error.message : error)}${tail === "" ? "" : `\n${tail}`}`,
          );
    }
  }

  private conn(): DapClient {
    if (!this.client || !this.live)
      throw new DebugError(
        this.state === "terminated"
          ? "The program has ended. Call debug.launch to start it again."
          : "Nothing is being debugged. Call debug.launch first.",
      );
    return this.client;
  }

  private stopped(): { client: DapClient; stop: Stop } {
    const client = this.conn();
    if (this.state !== "stopped" || !this.stop)
      throw new DebugError(
        "The program is running. Call debug.pause (or wait for a breakpoint) first.",
      );
    return { client, stop: this.stop };
  }

  /** Sends a file's whole breakpoint list; with no program yet they are kept for the launch. */
  async sync(file: string) {
    if (!this.client || !this.live) return;
    const mine = this.breakpoints.filter((entry) => entry.file === file);
    const body = await this.client.request("setBreakpoints", {
      source: { path: file },
      breakpoints: mine.map((entry) => ({
        line: entry.line,
        ...(entry.condition === undefined ? {} : { condition: entry.condition }),
        ...(entry.logMessage === undefined ? {} : { logMessage: entry.logMessage }),
      })),
    });
    const answers = (body["breakpoints"] ?? []) as {
      verified?: boolean;
      line?: number;
      message?: string;
    }[];
    mine.forEach((entry, index) => {
      const answer = answers[index];
      entry.verified = answer?.verified === true;
      if (answer?.line !== undefined && answer.line !== entry.line) entry.actual = answer.line;
      if (answer?.message !== undefined) entry.message = answer.message;
    });
  }

  async syncExceptions() {
    if (!this.client || !this.live) return;
    const filters =
      this.exceptions === "all" ? ["all"] : this.exceptions === "uncaught" ? ["uncaught"] : [];
    const offered = (this.capabilities["exceptionBreakpointFilters"] ?? []) as { filter: string }[];
    await this.client.request("setExceptionBreakpoints", {
      filters: filters.filter((filter) => offered.some((entry) => entry.filter === filter)),
    });
  }

  /** continue / next / stepIn / stepOut, then waits for the program to stop, end or `waitMs`. */
  async resume(command: "continue" | "next" | "stepIn" | "stepOut", waitMs: number) {
    const { client, stop } = this.stopped();
    this.stop = undefined;
    this.state = "running";
    try {
      await client.request(command, { threadId: stop.threadId });
    } catch (error) {
      if (this.state === "running") {
        this.stop = stop;
        this.state = "stopped";
      }
      throw new DebugError(String(error instanceof Error ? error.message : error));
    }
    await this.settled(waitMs);
  }

  async pause(waitMs: number) {
    const client = this.conn();
    if (this.state === "stopped") return;
    await client.request("pause", { threadId: this.stop?.threadId ?? 1 });
    await this.settled(waitMs);
  }

  async stack(levels: number): Promise<{ frames: Frame[]; total: number }> {
    const { client, stop } = this.stopped();
    const body = await client.request("stackTrace", {
      threadId: stop.threadId,
      startFrame: 0,
      levels,
    });
    const frames = ((body["stackFrames"] ?? []) as Body[]).map((frame) => {
      const source = (frame["source"] ?? {}) as Body;
      return {
        id: num(frame["id"]),
        name: str(frame["name"], "?"),
        file: typeof source["path"] === "string" ? source["path"] : undefined,
        source: str(source["path"]) || str(source["name"], "?"),
        line: num(frame["line"]),
      };
    });
    return { frames, total: num(body["totalFrames"], frames.length) };
  }

  async scopes(frameId: number): Promise<Scope[]> {
    const { client } = this.stopped();
    const body = await client.request("scopes", { frameId });
    return ((body["scopes"] ?? []) as Body[]).map((scope) => ({
      name: str(scope["name"], "?"),
      ref: num(scope["variablesReference"]),
      expensive: scope["expensive"] === true,
    }));
  }

  async children(ref: number, count: number): Promise<{ rows: Variable[]; more: boolean }> {
    const { client } = this.stopped();
    const body = await client.request("variables", {
      variablesReference: ref,
      start: 0,
      count: count + 1,
    });
    const all = ((body["variables"] ?? []) as Body[]).map((entry) => ({
      name: str(entry["name"], "?"),
      value: str(entry["value"]),
      type: str(entry["type"]),
      ref: num(entry["variablesReference"]),
    }));
    return { rows: all.slice(0, count), more: all.length > count };
  }

  async evaluate(expression: string, frameId: number | undefined) {
    const { client } = this.stopped();
    const body = await client.request("evaluate", {
      expression,
      context: "repl",
      ...(frameId === undefined ? {} : { frameId }),
    });
    return {
      value: str(body["result"]),
      type: str(body["type"]),
      ref: num(body["variablesReference"]),
    };
  }

  /** Ends the run: the adapter detaches or stops the program, then goes away. Returns whether a run was live. */
  async end(): Promise<boolean> {
    const client = this.client;
    const was = this.live;
    if (client && was)
      await client
        .request("disconnect", { terminateDebuggee: this.mode === "launch" }, 4000)
        .catch(() => {});
    this.kill();
    if (was) {
      this.endNote = "Stopped by request.";
      this.set("terminated");
    }
    return was;
  }

  /** Ends the adapter process now (SIGTERM lets it take its program down); used at exit. */
  kill() {
    const child = this.child;
    this.child = undefined;
    this.client = undefined;
    if (!child || child.exitCode !== null) return;
    child.kill("SIGTERM");
    setTimeout(() => child.kill("SIGKILL"), 1500).unref();
  }
}
