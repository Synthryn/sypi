import type { Cdp } from "./cdp.ts";
import { ConsoleLog, consoleText, exceptionText } from "./console.ts";
import { HarRecorder } from "./har.ts";
import { Refs } from "./snapshot.ts";

type Params = Record<string, unknown>;
const IDLE_MS = 500;
// Streams that never finish would keep the network from ever looking idle.
const LONG_LIVED = new Set(["EventSource", "WebSocket"]);

/** One page of the engine: its DevTools session, visit log and in-flight request count. */
export class Tab {
  readonly recorder = new HarRecorder();
  readonly refs = new Refs();
  readonly console: ConsoleLog;
  /** The download folder this tab was last told about (undefined: refused). */
  downloads: string | undefined;
  page: { url: string; title: string } | undefined;
  /** The JavaScript dialog holding the page, if any: the page answers nothing until it is handled. */
  dialog: { type: string; message: string } | undefined;
  private readonly frames = new Map<string, string>();
  private frameSerial = 0;
  private readonly inflight = new Set<string>();
  private lastActivity = Date.now();
  constructor(
    readonly id: string,
    readonly targetId: string,
    readonly sessionId: string,
    readonly cdp: Cdp,
    consoleLimit: () => number,
  ) {
    this.console = new ConsoleLog(consoleLimit);
    this.recorder.attach(cdp, sessionId);
    const mine = (handler: (params: Params) => void) => (params: Params, session?: string) => {
      if (session === sessionId) handler(params);
    };
    cdp.on(
      "Page.frameNavigated",
      mine((p) => {
        if (!(p["frame"] as { parentId?: unknown } | undefined)?.parentId) this.refs.invalidate();
      }),
    );
    cdp.on(
      "Page.javascriptDialogOpening",
      mine((p) => {
        this.dialog = { type: String(p["type"]), message: String(p["message"]).slice(0, 300) };
      }),
    );
    cdp.on(
      "Page.javascriptDialogClosed",
      mine(() => {
        this.dialog = undefined;
      }),
    );
    cdp.on(
      "Runtime.consoleAPICalled",
      mine((p) => {
        const level = String(p["type"]);
        this.console.add(level === "warning" ? "warn" : level, consoleText(p["args"]));
      }),
    );
    cdp.on(
      "Runtime.exceptionThrown",
      mine((p) => this.console.add("exception", exceptionText(p["exceptionDetails"]))),
    );
    cdp.on(
      "Log.entryAdded",
      mine((p) => {
        const entry = (p["entry"] ?? {}) as Params;
        this.console.add(String(entry["level"]), String(entry["text"]));
      }),
    );
    const own = (handler: (params: Params) => void) => (params: Params, session?: string) => {
      if (session !== sessionId) return;
      this.lastActivity = Date.now();
      handler(params);
    };
    cdp.on(
      "Network.requestWillBeSent",
      own((p) => {
        if (!LONG_LIVED.has(String(p["type"]))) this.inflight.add(String(p["requestId"]));
      }),
    );
    for (const method of ["Network.loadingFinished", "Network.loadingFailed"])
      cdp.on(
        method,
        own((p) => void this.inflight.delete(String(p["requestId"]))),
      );
  }
  send(method: string, params: Params = {}, timeoutMs?: number): Promise<Params> {
    return this.cdp.send(method, params, this.sessionId, timeoutMs);
  }
  /** Throws while a dialog blocks the page, which would otherwise leave every call waiting. */
  ready(): void {
    if (this.dialog)
      throw new Error(
        `A JavaScript dialog is open (${this.dialog.type}: "${this.dialog.message}"); answer it with browser.dialog`,
      );
  }
  /** The page object behind a ref from the last snapshot. */
  async objectOfRef(ref: string): Promise<string> {
    const backendNodeId = this.refs.node(ref);
    this.ready();
    try {
      const resolved = await this.send("DOM.resolveNode", { backendNodeId });
      return String((resolved["object"] as { objectId?: unknown }).objectId);
    } catch {
      throw new Error(`Ref ${ref} is gone from the page. Take a new browser.snapshot`);
    }
  }
  /** Calls `declaration` with `this` set to the object and one JSON argument; returns its by-value result. */
  async callOn(objectId: string, declaration: string, argument?: unknown): Promise<unknown> {
    this.ready();
    const result = await this.send("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: declaration,
      arguments: argument === undefined ? [] : [{ value: argument }],
      returnByValue: true,
    });
    if (result["exceptionDetails"]) throw new Error("The page could not be read");
    return (result["result"] as { value?: unknown } | undefined)?.value;
  }
  /** Short handle (`f0` is the top page) for a frame id, stable for the tab's life. */
  handle(frameId: string, top = false): string {
    for (const [handle, id] of this.frames) if (id === frameId) return handle;
    const handle = top ? "f0" : `f${++this.frameSerial}`;
    this.frames.set(handle, frameId);
    return handle;
  }
  frameId(handle: string): string {
    const id = this.frames.get(handle);
    if (!id) throw new Error(`Unknown frame ${handle}; call browser.frames`);
    return id;
  }
  /** Evaluates `expression` in the page and returns its by-value result. */
  async evaluate(expression: string, extra: Params = {}, timeoutMs?: number): Promise<unknown> {
    this.ready();
    const result = await this.send(
      "Runtime.evaluate",
      { expression, returnByValue: true, ...extra },
      timeoutMs,
    );
    if (result["exceptionDetails"]) throw new Error("The page could not be read");
    const evaluated = result["result"];
    return typeof evaluated === "object" && evaluated !== null
      ? Reflect.get(evaluated, "value")
      : undefined;
  }
  async refresh(): Promise<{ url: string; title: string }> {
    const parsed: unknown = JSON.parse(
      String(await this.evaluate("JSON.stringify({url:location.href,title:document.title})")),
    );
    const url =
      typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "url") : undefined;
    const title =
      typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "title") : undefined;
    const state = {
      url: typeof url === "string" ? url : "",
      title: typeof title === "string" ? title : "",
    };
    this.page = state;
    return state;
  }
  /** Resolves true once nothing has loaded for a moment, false at the timeout. */
  async networkIdle(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const quiet = this.inflight.size === 0 && Date.now() - this.lastActivity >= IDLE_MS;
      if (quiet) return true;
      if (Date.now() >= deadline) return false;
      await new Promise((done) => setTimeout(done, 50));
    }
  }
}
