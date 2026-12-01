import type { Cdp } from "./cdp.ts";
import { HarRecorder } from "./har.ts";

type Params = Record<string, unknown>;
const IDLE_MS = 500;
// Streams that never finish would keep the network from ever looking idle.
const LONG_LIVED = new Set(["EventSource", "WebSocket"]);

/** One page of the engine: its DevTools session, visit log and in-flight request count. */
export class Tab {
  readonly recorder = new HarRecorder();
  page: { url: string; title: string } | undefined;
  private readonly inflight = new Set<string>();
  private lastActivity = Date.now();
  constructor(
    readonly id: string,
    readonly targetId: string,
    readonly sessionId: string,
    readonly cdp: Cdp,
  ) {
    this.recorder.attach(cdp, sessionId);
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
  /** Evaluates `expression` in the page and returns its by-value result. */
  async evaluate(expression: string, extra: Params = {}, timeoutMs?: number): Promise<unknown> {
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
