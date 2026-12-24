import { mkdirSync } from "node:fs";
import { Cdp } from "./cdp.ts";
import { ATTACH_MS, type RelayLink } from "./relay-link.ts";
import { launchEngine, type Engine, type Launched } from "./engine.ts";
import { extractPage } from "./extract.ts";
import { Tab } from "./tab.ts";

type Params = Record<string, unknown>;
/** Asks the host to approve one destination; throws when it refuses. */
type Gate = (url: URL) => Promise<void>;
interface PageText {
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
/** Where the engine comes from: one this session starts, or the user's own browser it attaches to. */
export type Source =
  | { kind: "launch"; engine: Engine }
  | { kind: "attach"; endpoint: string; key: string }
  /** The person's own Chrome, reached through the extension relay. */
  | { kind: "relay"; link: RelayLink };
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
const DESKTOP = { width: 1024, height: 768, scale: 1, mobile: false };

interface TabInfo {
  tab: string;
  url: string;
  title: string;
  active: boolean;
}

/** One engine process and its tabs, started on the first open and kept until closed. */
export class BrowserSession {
  private cdp: Cdp | undefined;
  private launched: Launched | undefined;
  private readonly tabs = new Map<string, Tab>();
  private activeId = "";
  private serial = 0;
  private readonly allowed = new Set<string>();
  // Pop-up targets arrive paused (see start); they are closed unless this session is creating them.
  private creating = false;
  private readonly arrivals: Params[] = [];
  private readonly own = new Set<string>();
  /** Target ids (= main frame ids) of pop-ups: every document they ask for is refused. Kept while
   * the engine runs, since a request can be reported after its window is gone. */
  private readonly popups = new Set<string>();
  private blocked: string[] = [];
  private gate: Gate | undefined;
  engineName = "";
  private attached = false;
  private key = "";
  private consoleMax = 200;
  private headless = true;
  private maxTabs = 8;
  private quality = 80;
  private idleTimer: NodeJS.Timeout | undefined;
  private frozen = false;
  /** Where downloads are saved; undefined refuses them. */
  private downloads: string | undefined;
  /** Set by `/browser`: wins over the `headless` setting until the plugin restarts. */
  private headlessOverride: boolean | undefined;
  constructor(public timeoutMs: number) {}
  /** Applies the package settings the next call runs under. */
  configure(config: {
    navigationTimeoutMs: number;
    headless: boolean;
    maxTabs: number;
    screenshotQuality: number;
    consoleMaxLines: number;
    downloadDir?: string | undefined;
  }): void {
    this.consoleMax = config.consoleMaxLines;
    this.timeoutMs = config.navigationTimeoutMs;
    this.headless = this.headlessOverride ?? config.headless;
    this.downloads = config.downloadDir;
    this.maxTabs = config.maxTabs;
    this.quality = config.screenshotQuality;
  }
  /** Whether the next browser start shows a window. */
  get visible(): boolean {
    return !this.headless;
  }
  /** Chooses a visible or headless browser for the next start, and stops a running one so it applies. */
  async setVisible(visible: boolean): Promise<void> {
    this.headlessOverride = !visible;
    this.headless = !visible;
    if (this.running && !this.attached) await this.close();
  }
  /** Wakes frozen tabs and applies the download policy to tabs opened under an older one. */
  async sync(): Promise<void> {
    if (!this.running) return;
    for (const tab of this.tabs.values()) {
      if (this.frozen)
        await tab.send("Page.setWebLifecycleState", { state: "active" }).catch(() => undefined);
      await this.policy(tab);
    }
    this.frozen = false;
  }
  /** Suspends every tab this session holds; `sync` wakes them on the next call. */
  async freeze(): Promise<void> {
    if (!this.running || this.frozen || this.tabs.size === 0) return;
    this.frozen = true;
    for (const tab of this.tabs.values())
      await tab.send("Page.setWebLifecycleState", { state: "frozen" }).catch(() => undefined);
  }
  /** Sets a tab's viewport; `undefined` returns to the default desktop size. */
  async viewport(size?: {
    width: number;
    height: number;
    scale: number;
    mobile: boolean;
  }): Promise<void> {
    const tab = this.active;
    const { width, height, scale, mobile } = size ?? DESKTOP;
    await tab.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: scale,
      mobile,
    });
    await tab.send("Emulation.setTouchEmulationEnabled", { enabled: mobile });
  }
  private async policy(tab: Tab): Promise<void> {
    if (tab.downloads === this.downloads) return;
    if (this.downloads) mkdirSync(this.downloads, { recursive: true });
    await tab.send("Page.setDownloadBehavior", {
      behavior: this.downloads ? "allow" : "deny",
      ...(this.downloads ? { downloadPath: this.downloads } : {}),
    });
    tab.downloads = this.downloads;
  }
  /** Closes the engine after `minutes` without a call; 0 cancels the wait. */
  idleAfter(minutes: number): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    if (minutes <= 0 || !this.running) return;
    this.idleTimer = setTimeout(() => void this.close().catch(() => undefined), minutes * 60_000);
    this.idleTimer.unref();
  }
  get running(): boolean {
    return this.cdp?.open === true;
  }
  /** Whether the engine is up and came from the source named by `key` ("" = launched by this session). */
  runningAs(key: string): boolean {
    return this.running && this.key === key;
  }
  get current(): { url: string; title: string } | undefined {
    return this.tabs.get(this.activeId)?.page;
  }
  get entries(): number {
    return this.active.recorder.count;
  }
  /** The active tab, for actions that need an open page. */
  get active(): Tab {
    const tab = this.tabs.get(this.activeId);
    if (!this.running || !tab?.page) throw new Error("No page is open; call browser.open first");
    return tab;
  }
  list(): TabInfo[] {
    return [...this.tabs.values()].map((tab) => ({
      tab: tab.id,
      url: tab.page?.url ?? "about:blank",
      title: tab.page?.title ?? "",
      active: tab.id === this.activeId,
    }));
  }
  /** Pop-ups closed since the last call, by the address they were opening. */
  takeBlocked(): string[] {
    const urls = this.blocked;
    this.blocked = [];
    return urls;
  }
  allow(host: string): void {
    this.allowed.add(host);
  }
  switchTo(id: string): void {
    this.activeId = this.find(id).id;
  }
  async closeTab(id: string): Promise<void> {
    const tab = this.find(id);
    this.tabs.delete(tab.id);
    if (this.activeId === tab.id) this.activeId = [...this.tabs.keys()].pop() ?? "";
    await this.cdp?.send("Target.closeTarget", { targetId: tab.targetId }).catch(() => undefined);
  }
  /** Whether a tab of the person's Chrome (by relay target id) is held by this session. */
  holds(targetId: string): boolean {
    return [...this.tabs.values()].some((tab) => tab.targetId === targetId);
  }
  /** Attaches a tab the person already has open; the caller has had its origin and the attach approved. */
  async attachTab(
    source: Source | undefined,
    targetId: string,
    url: URL,
  ): Promise<{ url: string; title: string; tab: string }> {
    if (source) await this.start(source);
    const cdp = this.cdp;
    if (!this.running || !cdp) throw new Error("The Chrome relay is not connected");
    const held = [...this.tabs.values()].find((tab) => tab.targetId === targetId);
    if (held) {
      this.activeId = held.id;
      return { ...(await held.refresh()), tab: held.id };
    }
    if (this.tabs.size >= this.maxTabs)
      throw new Error(`At most ${this.maxTabs} tabs; close one first`);
    this.allowed.add(url.host);
    const attached = await cdp.send(
      "Target.attachToTarget",
      { targetId, flatten: true },
      undefined,
      ATTACH_MS + 5000,
    );
    const tab = new Tab(
      `t${++this.serial}`,
      targetId,
      String(attached["sessionId"]),
      cdp,
      () => this.consoleMax,
    );
    this.tabs.set(tab.id, tab);
    try {
      // No viewport override: the person's tab keeps its own size.
      for (const [method, params] of [
        ["Page.enable", {}],
        ["Network.enable", {}],
        ["Runtime.enable", {}],
        ["Log.enable", {}],
        ["Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document" }] }],
      ] as const)
        await tab.send(method, params);
      await this.policy(tab);
    } catch (error) {
      this.tabs.delete(tab.id);
      await cdp.send("Target.closeTarget", { targetId }).catch(() => undefined);
      throw error;
    }
    this.activeId = tab.id;
    return { ...(await tab.refresh()), tab: tab.id };
  }
  /** Runs `action` with `gate` asked about documents from hosts not approved yet (redirects, form posts). */
  async gated<T>(gate: Gate, action: () => Promise<T>): Promise<T> {
    this.gate = gate;
    try {
      return await action();
    } finally {
      this.gate = undefined;
    }
  }
  /** Navigates to `url`, which the caller has already had approved, and waits for the load event. */
  async open(
    source: Source | undefined,
    url: URL,
    gate: Gate,
    newTab = false,
  ): Promise<{ url: string; title: string; tab: string }> {
    return this.gated(gate, async () => {
      await gate(url);
      if (source) await this.start(source);
      this.allowed.add(url.host);
      const tab =
        newTab || !this.tabs.has(this.activeId)
          ? await this.newTab()
          : (this.tabs.get(this.activeId) as Tab);
      this.activeId = tab.id;
      tab.recorder.reset();
      tab.console.clear();
      const loaded = this.loaded(tab, this.timeoutMs);
      loaded.catch(() => undefined);
      const nav = await tab.send("Page.navigate", { url: url.href });
      if (typeof nav["errorText"] === "string")
        throw new Error(
          `Navigation failed: ${nav["errorText"]} (a redirect to a destination you have not approved is blocked)`,
        );
      await loaded;
      return { ...(await tab.refresh()), tab: tab.id };
    });
  }
  async read(limit: number): Promise<PageText> {
    const tab = this.active;
    const parsed: unknown = JSON.parse(
      String(await tab.evaluate(`(${extractPage.toString()})(${limit})`)),
    );
    const field = (key: string): unknown =>
      typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, key) : undefined;
    const title = field("title");
    const url = field("url");
    const body = field("text");
    const links = field("links");
    const text: PageText = {
      title: typeof title === "string" ? title : "",
      url: typeof url === "string" ? url : "",
      text: typeof body === "string" ? body : "",
      truncated: field("truncated") === true,
      links: Array.isArray(links)
        ? links.flatMap((link: unknown) => {
            const label =
              typeof link === "object" && link !== null ? Reflect.get(link, "text") : undefined;
            const target =
              typeof link === "object" && link !== null ? Reflect.get(link, "url") : undefined;
            return typeof label === "string" && typeof target === "string"
              ? [{ text: label, url: target }]
              : [];
          })
        : [],
    };
    tab.page = { url: text.url, title: text.title };
    return text;
  }
  async screenshot(fullPage: boolean): Promise<Shot> {
    const tab = this.active;
    const metrics = await tab.send("Page.getLayoutMetrics");
    const box = (fullPage ? metrics["cssContentSize"] : metrics["cssVisualViewport"]) as
      | { width?: number; height?: number; clientWidth?: number; clientHeight?: number }
      | undefined;
    const width = box?.width ?? box?.clientWidth ?? 1024;
    const height = Math.min(box?.height ?? box?.clientHeight ?? 768, MAX_HEIGHT);
    for (const [at, [rung, scale]] of LADDER.entries()) {
      const quality = at === 0 ? this.quality : Math.min(rung, this.quality);
      const result = await tab.send("Page.captureScreenshot", {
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
    const tab = this.active;
    return tab.recorder.build(tab.page as { url: string; title: string }, VERSION);
  }
  async close(): Promise<boolean> {
    clearTimeout(this.idleTimer);
    const was = this.launched !== undefined || this.attached;
    // A browser the person runs is only detached from: the tabs made here go, the browser stays.
    if (this.attached && this.cdp?.open)
      for (const tab of this.tabs.values())
        await this.cdp
          .send("Target.closeTarget", { targetId: tab.targetId })
          .catch(() => undefined);
    this.cdp?.close();
    this.cdp = undefined;
    this.attached = false;
    this.key = "";
    await this.launched?.stop();
    this.launched = undefined;
    this.tabs.clear();
    this.frozen = false;
    this.activeId = "";
    this.allowed.clear();
    this.own.clear();
    this.arrivals.length = 0;
    this.popups.clear();
    this.blocked = [];
    return was;
  }
  private find(id: string): Tab {
    const tab = this.tabs.get(id);
    if (!tab) throw new Error(`No tab ${id}; call browser.tabs to list them`);
    return tab;
  }
  private loaded(tab: Tab, timeoutMs: number): Promise<unknown> {
    return (this.cdp as Cdp).once(
      "Page.loadEventFired",
      (_params, session) => session === tab.sessionId,
      timeoutMs,
    );
  }
  private async newTab(): Promise<Tab> {
    if (this.tabs.size >= this.maxTabs)
      throw new Error(`At most ${this.maxTabs} tabs; close one first`);
    const cdp = this.cdp as Cdp;
    this.creating = true;
    let targetId: string;
    try {
      targetId = String(
        (
          await cdp.send("Target.createTarget", {
            url: "about:blank",
            ...(this.attached ? { background: true } : {}),
          })
        )["targetId"],
      );
      this.own.add(targetId);
    } finally {
      this.creating = false;
      for (const params of this.arrivals.splice(0)) this.settle(cdp, params);
    }
    const attached = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const tab = new Tab(
      `t${++this.serial}`,
      targetId,
      String(attached["sessionId"]),
      cdp,
      () => this.consoleMax,
    );
    this.tabs.set(tab.id, tab);
    try {
      for (const [method, params] of [
        ["Page.enable", {}],
        ["Network.enable", {}],
        ["Runtime.enable", {}],
        ["Log.enable", {}],
        [
          "Emulation.setDeviceMetricsOverride",
          { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false },
        ],
        ["Page.setDownloadBehavior", { behavior: "deny" }],
        ["Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document" }] }],
        // shortcut: Chrome (159) does not hand a tab's pop-ups to its page session, so in a browser
        // the person runs they are not blocked; that needs the browser-wide gate on their browser.
        ...(this.attached && this.key !== "relay"
          ? ([
              [
                "Target.setAutoAttach",
                { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
              ],
            ] as const)
          : []),
      ] as const)
        await tab.send(method, params);
      await this.policy(tab);
    } catch (error) {
      this.tabs.delete(tab.id);
      throw error;
    }
    return tab;
  }
  /**
   * A paused target is resumed when this session made it (or it is no page). A pop-up is resumed
   * (its opener waits for it to start) and closed at once; the browser-wide gate (see start) refuses
   * whatever it asks for meanwhile, so neither command has to win a race.
   */
  private settle(cdp: Cdp, params: Params): void {
    const info = params["targetInfo"] as { targetId: string; type: string; url?: string };
    const popup = !this.own.has(info.targetId) && info.type === "page";
    if (popup) {
      this.blocked.push((info.url || "about:blank").slice(0, 200));
      this.popups.add(info.targetId);
    }
    cdp
      .send("Runtime.runIfWaitingForDebugger", {}, String(params["sessionId"]))
      .catch(() => undefined);
    if (popup) cdp.send("Target.closeTarget", { targetId: info.targetId }).catch(() => undefined);
  }
  private async start(source: Source): Promise<void> {
    await this.close();
    let endpoint = "";
    if (source.kind === "launch") {
      this.launched = await launchEngine(source.engine, this.timeoutMs, this.headless);
      endpoint = this.launched.endpoint;
    } else {
      this.attached = true;
      this.key = source.kind === "relay" ? "relay" : source.key;
      if (source.kind === "attach") endpoint = source.endpoint;
    }
    try {
      const cdp =
        source.kind === "relay"
          ? Cdp.over(source.link.socket(), this.timeoutMs)
          : await Cdp.connect(endpoint, this.timeoutMs);
      this.cdp = cdp;
      // A tab the person detached (or closed) is no longer this session's.
      cdp.on("Target.detachedFromTarget", (params) => {
        const gone = [...this.tabs.values()].find((tab) => tab.sessionId === params["sessionId"]);
        if (!gone) return;
        this.tabs.delete(gone.id);
        if (this.activeId === gone.id) this.activeId = [...this.tabs.keys()].pop() ?? "";
      });
      cdp.on("Fetch.requestPaused", (params, session) => {
        const tab = [...this.tabs.values()].find((item) => item.sessionId === session);
        if (tab) void this.decide(cdp, tab, params);
        // No session: the browser-wide gate. Tabs are also judged by their own gate above.
        else if (session === undefined) {
          const popup = this.popups.has(String(params["frameId"]));
          cdp
            .send(popup ? "Fetch.failRequest" : "Fetch.continueRequest", {
              requestId: params["requestId"],
              ...(popup ? { errorReason: "BlockedByClient" } : {}),
            })
            .catch(() => undefined);
        }
      });
      // New windows (target=_blank, window.open) attach paused, so they are known before they navigate.
      cdp.on("Target.attachedToTarget", (params, session) => {
        if (params["waitingForDebugger"] !== true) return;
        // The person's own windows are not this session's to close.
        if (this.attached && ![...this.tabs.values()].some((tab) => tab.sessionId === session))
          return;
        const info = params["targetInfo"] as { targetId: string; type: string };
        if (info.type === "page" && !this.own.has(info.targetId) && this.creating)
          this.arrivals.push(params);
        else this.settle(cdp, params);
      });
      if (!this.attached) {
        // Why a pop-up cannot load, however our commands are scheduled: a request matched by
        // Fetch.enable is paused until the client continues, fails or fulfills it, or disables the
        // domain. Enabled on the browser itself, closing a window does not disable it (enabled on
        // the pop-up's own session it did, and closing released the held request). And
        // waitForDebuggerOnStart pauses a new target, so its id is here before it can ask.
        // https://chromedevtools.github.io/devtools-protocol/tot/Fetch/#method-enable
        // https://chromedevtools.github.io/devtools-protocol/tot/Target/#method-setAutoAttach
        await cdp.send("Fetch.enable", {
          patterns: [{ urlPattern: "*", resourceType: "Document" }],
        });
        await cdp.send("Target.setAutoAttach", {
          autoAttach: true,
          waitForDebuggerOnStart: true,
          flatten: true,
        });
      }
      this.engineName =
        source.kind === "launch"
          ? source.engine.name
          : source.kind === "relay"
            ? "your Chrome (relay)"
            : "attached browser";
    } catch (error) {
      await this.close();
      throw error;
    }
  }
  /** Every document load, redirects and frames included, needs an approved destination. */
  private async decide(cdp: Cdp, tab: Tab, params: Params): Promise<void> {
    const requestId = String(params["requestId"]);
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
        ? tab.send("Fetch.continueRequest", { requestId })
        : tab.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" })
    ).catch(() => undefined);
  }
}
