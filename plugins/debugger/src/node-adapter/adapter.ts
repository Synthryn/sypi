import { spawn, type ChildProcess } from "node:child_process";
import { pathToFileURL } from "node:url";
import { Cdp, type Paused, type RemoteObject } from "./cdp.ts";
import { Failure, Inspector, text } from "./inspector.ts";
import { describe } from "./values.ts";

type Args = Record<string, unknown>;
export interface Request {
  readonly seq: number;
  readonly command: string;
  readonly arguments?: Args;
}
export type Message = Record<string, unknown>;

const THREAD = 1;
const START_TIMEOUT_MS = 10000;
// Lines the inspector itself prints on the debuggee's stderr.
const NOISE =
  /^(Debugger listening on |For help, see: |Debugger attached\.|Waiting for the debugger to disconnect)/u;

/** A Debug Adapter Protocol server for Node.js that drives the V8 inspector. */
export class NodeAdapter {
  private seq = 0;
  private cdp: Cdp | undefined;
  private child: ChildProcess | undefined;
  private attached = false;
  private pauseAsked = false;
  private stopOnEntry = false;
  private readonly lines = new Map<string, string[]>();
  private readonly pending = new Map<string, number>();
  private breakpointSerial = 0;
  private readonly inspector = new Inspector((method, params) => this.send(method, params));
  private ended = false;

  constructor(private readonly emit: (message: Message) => void) {}

  private event(event: string, body: object = {}) {
    this.emit({ seq: ++this.seq, type: "event", event, body });
  }

  async handle(request: Request) {
    const respond = (success: boolean, body: object, message?: string) =>
      this.emit({
        seq: ++this.seq,
        type: "response",
        request_seq: request.seq,
        command: request.command,
        success,
        ...(message === undefined ? {} : { message }),
        body,
      });
    try {
      const run = this.commands[request.command];
      if (!run) throw new Failure(`Unsupported request: ${request.command}`);
      respond(true, (await run(request.arguments ?? {})) ?? {});
    } catch (error) {
      respond(false, {}, error instanceof Error ? error.message : String(error));
    }
  }

  private readonly commands: Record<string, (args: Args) => Promise<object | void>> = {
    initialize: async () => ({
      supportsConfigurationDoneRequest: true,
      supportsConditionalBreakpoints: true,
      supportsLogPoints: true,
      supportsTerminateRequest: true,
      exceptionBreakpointFilters: [
        { filter: "all", label: "All exceptions", default: false },
        { filter: "uncaught", label: "Uncaught exceptions", default: false },
      ],
    }),
    launch: (args) => this.launch(args),
    attach: (args) => this.attach(args),
    configurationDone: async () => {
      await this.cdp?.send("Runtime.runIfWaitingForDebugger");
    },
    setBreakpoints: (args) => this.setBreakpoints(args),
    setExceptionBreakpoints: async (args) => {
      const filters = Array.isArray(args["filters"]) ? args["filters"] : [];
      const state = filters.includes("all")
        ? "all"
        : filters.includes("uncaught")
          ? "uncaught"
          : "none";
      await this.cdp?.send("Debugger.setPauseOnExceptions", { state });
    },
    threads: async () => ({ threads: [{ id: THREAD, name: "main" }] }),
    stackTrace: async (args) => this.inspector.stackTrace(args),
    scopes: async (args) => this.inspector.scopes(args),
    variables: (args) => this.inspector.variables(args),
    evaluate: (args) => this.inspector.evaluate(args),
    source: async (args) => {
      const source = args["source"] as { sourceReference?: number } | undefined;
      const scriptId = String(Number(source?.sourceReference ?? args["sourceReference"] ?? 0));
      const found = await this.send<{ scriptSource: string }>("Debugger.getScriptSource", {
        scriptId,
      });
      return { content: found.scriptSource };
    },
    continue: async () => {
      await this.send("Debugger.resume");
      return { allThreadsContinued: true };
    },
    next: async () => void (await this.send("Debugger.stepOver")),
    stepIn: async () => void (await this.send("Debugger.stepInto")),
    stepOut: async () => void (await this.send("Debugger.stepOut")),
    pause: async () => {
      this.pauseAsked = true;
      await this.send("Debugger.pause");
    },
    terminate: async () => this.finish(true),
    disconnect: async (args) => this.finish(args["terminateDebuggee"] !== false && !this.attached),
  };

  private send<T = unknown>(method: string, params: object = {}): Promise<T> {
    if (!this.cdp) throw new Failure("Not connected to a program");
    return this.cdp.send<T>(method, params);
  }

  private async launch(args: Args) {
    const program = text(args["program"], "program");
    const runtimeArgs = Array.isArray(args["runtimeArgs"]) ? args["runtimeArgs"].map(String) : [];
    const programArgs = Array.isArray(args["args"]) ? args["args"].map(String) : [];
    const env = (args["env"] ?? {}) as Record<string, string>;
    this.stopOnEntry = args["stopOnEntry"] === true;
    const child = spawn(
      typeof args["runtimeExecutable"] === "string" ? args["runtimeExecutable"] : process.execPath,
      ["--inspect-brk=127.0.0.1:0", ...runtimeArgs, program, ...programArgs],
      {
        cwd: typeof args["cwd"] === "string" ? args["cwd"] : process.cwd(),
        env: { ...process.env, ...env },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    this.child = child;
    const url = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Failure("The program did not open the inspector")),
        START_TIMEOUT_MS,
      );
      child.once("error", (error) => reject(new Failure(`Cannot start node: ${error.message}`)));
      child.once("close", () =>
        reject(new Failure("The program ended before the debugger attached")),
      );
      child.stdout?.on("data", (data: Buffer) => this.output("stdout", data.toString("utf8")));
      let held = "";
      child.stderr?.on("data", (data: Buffer) => {
        held += data.toString("utf8");
        const lines = held.split("\n");
        held = lines.pop() ?? "";
        const kept: string[] = [];
        for (const line of lines) {
          const found = /^Debugger listening on (ws:\/\/\S+)/u.exec(line);
          if (found?.[1]) {
            clearTimeout(timer);
            resolve(found[1]);
          }
          if (!NOISE.test(line)) kept.push(line);
        }
        if (kept.length > 0) this.output("stderr", `${kept.join("\n")}\n`);
      });
    });
    child.once("close", (code, signal) => {
      this.cdp?.close();
      this.end(code ?? (signal ? 1 : 0));
    });
    await this.connect(await url);
    this.event("initialized");
  }

  private async attach(args: Args) {
    const host = typeof args["host"] === "string" ? args["host"] : "127.0.0.1";
    const port = Number(args["port"]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Failure("port is required");
    this.attached = true;
    this.stopOnEntry = true;
    const list: unknown = await (await fetch(`http://${host}:${port}/json/list`)).json();
    const urls = (Array.isArray(list) ? list : []).flatMap((entry: unknown) =>
      typeof entry === "object" &&
      entry !== null &&
      "webSocketDebuggerUrl" in entry &&
      typeof entry.webSocketDebuggerUrl === "string"
        ? [entry.webSocketDebuggerUrl]
        : [],
    );
    if (urls.length === 0) throw new Failure(`No inspector target at ${host}:${port}`);
    // The listing is untrusted input: it must not send the debugger to another address.
    const expected = new URL(`ws://${host}:${port}`).host;
    const target = urls.find((url) => URL.canParse(url) && new URL(url).host === expected);
    if (!target)
      throw new Failure(`The inspector at ${host}:${port} listed a target on another address`);
    await this.connect(target);
    this.event("initialized");
  }

  private async connect(url: string) {
    const cdp = await Cdp.connect(url);
    this.cdp = cdp;
    cdp.onClose(() => {
      if (this.attached) this.end(0);
    });
    cdp.on("Debugger.scriptParsed", (script: { scriptId: string; url: string }) =>
      this.inspector.scripts.set(script.scriptId, script.url),
    );
    cdp.on("Debugger.paused", (paused: Paused) => this.onPaused(paused));
    cdp.on("Debugger.resumed", () => {
      this.inspector.resume();
      this.event("continued", { threadId: THREAD, allThreadsContinued: true });
    });
    cdp.on(
      "Debugger.breakpointResolved",
      (resolved: { breakpointId: string; location: { lineNumber: number } }) => {
        const id = this.pending.get(resolved.breakpointId);
        if (id !== undefined)
          this.event("breakpoint", {
            reason: "changed",
            breakpoint: { id, verified: true, line: resolved.location.lineNumber + 1 },
          });
      },
    );
    cdp.on("NodeRuntime.waitingForDisconnect", () => cdp.close());
    cdp.on("Runtime.consoleAPICalled", (call: { type: string; args: RemoteObject[] }) => {
      if (this.attached)
        this.output(
          call.type === "error" ? "stderr" : "stdout",
          `${call.args.map(describe).join(" ")}\n`,
        );
    });
    await cdp.send("Runtime.enable");
    await cdp.send("Debugger.enable");
    await cdp.send("NodeRuntime.notifyWhenWaitingForDisconnect", { enabled: true }).catch(() => {});
  }

  private output(category: string, output: string) {
    this.event("output", { category, output });
  }

  private onPaused(paused: Paused) {
    if (paused.reason === "Break on start" && !this.stopOnEntry) {
      void this.send("Debugger.resume").catch(() => {});
      return;
    }
    this.inspector.paused = true;
    this.inspector.frames = paused.callFrames;
    let reason = "breakpoint";
    let description = "";
    if (paused.reason === "Break on start") reason = "entry";
    else if (paused.reason === "exception" || paused.reason === "promiseRejection") {
      reason = "exception";
      description = paused.data?.description ?? JSON.stringify(paused.data?.value ?? "");
    } else if (paused.reason === "step") reason = "step";
    else if (this.pauseAsked && (paused.hitBreakpoints?.length ?? 0) === 0) reason = "pause";
    else if (paused.reason === "debugCommand") description = "debugger statement";
    this.pauseAsked = false;
    this.event("stopped", {
      reason,
      threadId: THREAD,
      allThreadsStopped: true,
      ...(description === "" ? {} : { text: description.split("\n")[0], description }),
    });
  }

  private end(exitCode: number) {
    if (this.ended) return;
    this.ended = true;
    this.event("exited", { exitCode });
    this.event("terminated");
  }

  /** Stops the program (when it is ours) and reports the end; the server exits afterwards. */
  private async finish(kill: boolean) {
    const child = this.child;
    if (kill && child && child.exitCode === null) {
      const gone = new Promise<void>((resolve) => child.once("close", () => resolve()));
      child.kill("SIGTERM");
      const hard = setTimeout(() => child.kill("SIGKILL"), 1500);
      await gone;
      clearTimeout(hard);
    } else if (this.attached && this.cdp) {
      await this.cdp.send("Debugger.disable").catch(() => {});
      this.cdp.close();
    }
    this.end(0);
  }

  /** The adapter is going away: the program must not outlive it. */
  dispose() {
    this.ended = true;
    this.cdp?.close();
    if (this.child && this.child.exitCode === null) this.child.kill("SIGKILL");
  }

  private async setBreakpoints(args: Args) {
    const path = text((args["source"] as { path?: string } | undefined)?.path, "source.path");
    for (const old of this.lines.get(path) ?? []) {
      this.pending.delete(old);
      await this.send("Debugger.removeBreakpoint", { breakpointId: old }).catch(() => {});
    }
    const ids: string[] = [];
    const wanted = (args["breakpoints"] ?? []) as {
      line: number;
      condition?: string;
      logMessage?: string;
    }[];
    const breakpoints = [];
    for (const wish of wanted) {
      const id = ++this.breakpointSerial;
      let condition = wish.condition?.trim() ? `(${wish.condition})` : "";
      if (wish.logMessage) {
        const template = wish.logMessage
          .replace(/[`\\]/gu, "\\$&")
          .replace(/\{([^}]*)\}/gu, "${$1}");
        condition = `${condition === "" ? "" : `${condition} && `}(console.log(\`${template}\`), false)`;
      }
      try {
        const set = await this.send<{
          breakpointId: string;
          locations: { lineNumber: number }[];
        }>("Debugger.setBreakpointByUrl", {
          lineNumber: wish.line - 1,
          url: pathToFileURL(path).href,
          ...(condition === "" ? {} : { condition }),
        });
        ids.push(set.breakpointId);
        this.pending.set(set.breakpointId, id);
        const at = set.locations[0];
        breakpoints.push({
          id,
          verified: at !== undefined,
          line: (at?.lineNumber ?? wish.line - 1) + 1,
        });
      } catch (error) {
        breakpoints.push({ id, verified: false, line: wish.line, message: String(error) });
      }
    }
    this.lines.set(path, ids);
    return { breakpoints };
  }
}
