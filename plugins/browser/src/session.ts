import { Cdp } from "./cdp.ts";
import { launchEngine, type Engine, type Launched } from "./engine.ts";
import { extractPage } from "./extract.ts";
import { HarRecorder } from "./har.ts";

type Params = Record<string, unknown>;
/** Asks the host to approve one destination; throws when it refuses. */
export type Gate = (url: URL) => Promise<void>;
export interface PageText {
  title: string;
  url: string;
  text: string;
  truncated: boolean;
  links: { text: string; url: string }[];
}
export interface Shot {
  mimeType: "image/jpeg";
  data: string;
}
const VERSION = "0.1.0";
/** Screenshot results travel in one 64 KiB host frame, so quality then scale step down until they fit. */
const LADDER: readonly (readonly [number, number])[] = [
  [80, 1],
  [55, 1],
  [40, 0.6],
  [30, 0.4],
  [25, 0.25],
];
const MAX_DATA = 48_000;
const MAX_HEIGHT = 8000;

/** One engine process and one page, started on the first open and kept until closed. */
export class BrowserSession {
  private cdp: Cdp | undefined;
  private launched: Launched | undefined;
  private sessionId = "";
  private readonly recorder = new HarRecorder();
  private readonly allowed = new Set<string>();
  private gate: Gate | undefined;
  private page: { url: string; title: string } | undefined;
  engineName = "";
  constructor(public timeoutMs: number) {}
  get running(): boolean {
    return this.cdp?.open === true;
  }
  get current(): { url: string; title: string } | undefined {
    return this.page;
  }
  get entries(): number {
    return this.recorder.count;
  }
  /** Navigates to `url`, which the caller has already had approved, and waits for the load event. */
  async open(engine: Engine, url: URL, gate: Gate): Promise<{ url: string; title: string }> {
    this.gate = gate;
    try {
      await gate(url);
      if (!this.running) await this.start(engine);
      this.allowed.add(url.host);
      const cdp = this.cdp as Cdp;
      this.recorder.reset();
      const loaded = cdp.once("Page.loadEventFired", () => true, this.timeoutMs);
      loaded.catch(() => undefined);
      const nav = await cdp.send("Page.navigate", { url: url.href }, this.sessionId);
      if (typeof nav["errorText"] === "string")
        throw new Error(
          `Navigation failed: ${nav["errorText"]} (a redirect to a destination you have not approved is blocked)`,
        );
      await loaded;
      const state = JSON.parse(
        String(await this.evaluate("JSON.stringify({url:location.href,title:document.title})")),
      ) as { url: string; title: string };
      this.page = state;
      return state;
    } finally {
      // Later page-initiated navigations get no prompt: only already approved destinations load.
      this.gate = undefined;
    }
  }
  async read(limit: number): Promise<PageText> {
    this.requirePage();
    const value = await this.evaluate(`(${extractPage.toString()})(${limit})`);
    const text = JSON.parse(String(value)) as PageText;
    this.page = { url: text.url, title: text.title };
    return text;
  }
  async screenshot(fullPage: boolean): Promise<Shot> {
    this.requirePage();
    const metrics = await this.send("Page.getLayoutMetrics");
    const box = (fullPage ? metrics["cssContentSize"] : metrics["cssVisualViewport"]) as
      | { width?: number; height?: number; clientWidth?: number; clientHeight?: number }
      | undefined;
    const width = box?.width ?? box?.clientWidth ?? 1024;
    const height = Math.min(box?.height ?? box?.clientHeight ?? 768, MAX_HEIGHT);
    for (const [quality, scale] of LADDER) {
      const result = await this.send("Page.captureScreenshot", {
        format: "jpeg",
        quality,
        captureBeyondViewport: fullPage,
        clip: { x: 0, y: 0, width, height, scale },
      });
      const data = result["data"];
      if (typeof data === "string" && data.length <= MAX_DATA)
        return { mimeType: "image/jpeg", data };
    }
    throw new Error("Screenshot is too large to return; use the viewport instead of the full page");
  }
  har(): object {
    const page = this.requirePage();
    return this.recorder.build(page, VERSION);
  }
  async close(): Promise<boolean> {
    const was = this.launched !== undefined;
    this.cdp?.close();
    this.cdp = undefined;
    await this.launched?.stop();
    this.launched = undefined;
    this.page = undefined;
    this.allowed.clear();
    this.recorder.reset();
    return was;
  }
  private requirePage() {
    if (!this.running || !this.page) throw new Error("No page is open; call browser.open first");
    return this.page;
  }
  private send(method: string, params: Params = {}): Promise<Params> {
    return (this.cdp as Cdp).send(method, params, this.sessionId);
  }
  private async evaluate(expression: string): Promise<unknown> {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true });
    if (result["exceptionDetails"]) throw new Error("The page could not be read");
    return (result["result"] as { value?: unknown } | undefined)?.value;
  }
  private async start(engine: Engine): Promise<void> {
    await this.close();
    const launched = await launchEngine(engine, this.timeoutMs);
    this.launched = launched;
    try {
      const cdp = await Cdp.connect(launched.endpoint, this.timeoutMs);
      this.cdp = cdp;
      const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
      const attached = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
      this.sessionId = String(attached["sessionId"]);
      this.recorder.attach(cdp, this.sessionId);
      cdp.on("Fetch.requestPaused", (params, session) => {
        if (session === this.sessionId) void this.decide(cdp, params);
      });
      for (const [method, params] of [
        ["Page.enable", {}],
        ["Network.enable", {}],
        [
          "Emulation.setDeviceMetricsOverride",
          { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false },
        ],
        ["Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document" }] }],
      ] as const)
        await this.send(method, params);
      this.engineName = engine.name;
    } catch (error) {
      await this.close();
      throw error;
    }
  }
  /** Every document load, redirects and frames included, needs an approved destination. */
  private async decide(cdp: Cdp, params: Params): Promise<void> {
    const requestId = String((params as { requestId?: unknown }).requestId);
    let allow = false;
    try {
      const url = new URL(String((params["request"] as { url?: unknown } | undefined)?.url));
      if (url.href === "about:blank") allow = true;
      else if (url.protocol === "http:" || url.protocol === "https:") {
        if (!this.allowed.has(url.host) && this.gate) {
          await this.gate(url);
          this.allowed.add(url.host);
        }
        allow = this.allowed.has(url.host);
      }
    } catch {
      allow = false;
    }
    if (!cdp.open) return;
    await (
      allow
        ? cdp.send("Fetch.continueRequest", { requestId }, this.sessionId)
        : cdp.send(
            "Fetch.failRequest",
            { requestId, errorReason: "BlockedByClient" },
            this.sessionId,
          )
    ).catch(() => undefined);
  }
}
