import { mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve as resolvePath, sep } from "node:path";
import {
  isPluginHostId,
  type PluginHostEffectSpec,
  type PluginHostJson,
  type PluginHostMethodMap,
} from "@synthryn/sypi/sdk/host";
import { requirePublicHost, resolveAddresses, type Resolver, unlistableHost } from "./address.ts";
import { detectEngine, INSTALL_HINT } from "./engine.ts";
import { BrowserError } from "./errors.ts";
import { Interactions } from "./interact.ts";
import { BrowserSession, type Source } from "./session.ts";
import { isChromeTab, type RelayLink } from "./relay-link.ts";
import { pair } from "./relay.ts";
import { fileURLToPath } from "node:url";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

export interface Configuration {
  engine?: { executable: string };
  navigationTimeoutMs: number;
  headless: boolean;
  /** Minutes of inactivity after which the engine is closed; 0 keeps it until `browser.close`. */
  idleCloseMinutes: number;
  maxTabs: number;
  /** JPEG quality of the first screenshot attempt; later attempts step down from it. */
  screenshotQuality: number;
  /** Origin of the person's own browser to attach to (loopback only); absent launches one. */
  attachUrl?: string;
  /** Drive the person's own Chrome through the extension relay (off by default); excludes attachUrl. */
  chromeRelay: boolean;
  /** Loopback port the extension connects to. */
  relayPort: number;
  /** `deny` refuses every file upload; `ask` leaves each one to the per-call consent. */
  allowUploads: "ask" | "deny";
  /** Where screenshots are also saved: an absolute folder, or one inside the workspace. Absent saves nothing. */
  screenshotDir?: string;
  /** Suspend every tab when a turn ends; the next browser call wakes them. */
  freezeOnTurnEnd: boolean;
  /** `deny` (default) refuses page downloads; `allow` saves them under .sypi/downloads in the workspace. */
  allowDownloads: "deny" | "allow";
  /** Console messages kept per tab. */
  consoleMaxLines: number;
  /** Host names (never IP addresses or localhost) that need no approval prompt; they must still resolve to public addresses. */
  allowedHosts: readonly string[];
  destinations: Record<string, { destinationId: string; destinationRevision: string }>;
}
const fail = () => new Error("Invalid browser configuration");
const HOST = /^[a-z0-9.-]+(?::\d{1,5})?$|^\[[0-9a-f:]+\](?::\d{1,5})?$/u;
const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);
/** The origin of a DevTools address, only when it names this machine; the browser is never reached over a network. */
export function loopbackOrigin(value: unknown): string {
  let url: URL;
  try {
    url = new URL(String(value));
  } catch {
    throw new Error("attachUrl is not an address");
  }
  if (url.protocol !== "http:" || !LOOPBACK.has(url.hostname) || url.username || url.password)
    throw new Error("attachUrl must be an http address on 127.0.0.1, ::1 or localhost");
  return url.origin;
}
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw fail();
  return value as Record<string, unknown>;
};
const only = (value: Record<string, unknown>, keys: readonly string[]) => {
  if (Object.keys(value).some((key) => !keys.includes(key))) throw fail();
};
const whole = (value: unknown, fallback: number, min: number, max: number): number => {
  const item = value ?? fallback;
  if (typeof item !== "number" || !Number.isSafeInteger(item) || item < min || item > max)
    throw fail();
  return item;
};
/** Package settings: an optional engine executable, limits, and one approved destination per host. */
export function configuration(value: unknown): Configuration {
  const input = value === null ? {} : object(value);
  only(input, [
    "engine",
    "navigationTimeoutMs",
    "headless",
    "idleCloseMinutes",
    "maxTabs",
    "screenshotQuality",
    "attachUrl",
    "allowUploads",
    "freezeOnTurnEnd",
    "screenshotDir",
    "allowDownloads",
    "consoleMaxLines",
    "allowedHosts",
    "chromeRelay",
    "relayPort",
    "destinations",
  ]);
  const uploads = input["allowUploads"] ?? "ask";
  if (uploads !== "ask" && uploads !== "deny") throw fail();
  const downloads = input["allowDownloads"] ?? "deny";
  if (downloads !== "deny" && downloads !== "allow") throw fail();
  if (input["freezeOnTurnEnd"] !== undefined && typeof input["freezeOnTurnEnd"] !== "boolean")
    throw fail();
  const folder = input["screenshotDir"];
  if (folder !== undefined && (typeof folder !== "string" || folder.length > 1024)) throw fail();
  const listed = input["allowedHosts"] ?? [];
  const hosts = (
    typeof listed === "string" ? listed.split(/[\s,]+/u).filter(Boolean) : listed
  ) as unknown[];
  if (
    !Array.isArray(hosts) ||
    hosts.length > 64 ||
    !hosts.every((host) => typeof host === "string" && HOST.test(host))
  )
    throw fail();
  for (const host of hosts as string[]) {
    const reason = unlistableHost(host);
    if (reason) throw new Error(`allowedHosts cannot list ${host}: ${reason}; use destinations`);
  }
  if (input["headless"] !== undefined && typeof input["headless"] !== "boolean") throw fail();
  const result: Configuration = {
    navigationTimeoutMs: whole(input["navigationTimeoutMs"], 30000, 1000, 120000),
    headless: input["headless"] !== false,
    idleCloseMinutes: whole(input["idleCloseMinutes"], 0, 0, 240),
    maxTabs: whole(input["maxTabs"], 8, 1, 16),
    screenshotQuality: whole(input["screenshotQuality"], 80, 20, 95),
    allowUploads: uploads,
    chromeRelay: false,
    relayPort: 17923,
    freezeOnTurnEnd: input["freezeOnTurnEnd"] === true,
    allowDownloads: downloads,
    consoleMaxLines: whole(input["consoleMaxLines"], 200, 10, 500),
    allowedHosts: hosts as string[],
    destinations: {},
  };
  if (folder) result.screenshotDir = folder;
  if (input["attachUrl"] !== undefined) result.attachUrl = loopbackOrigin(input["attachUrl"]);
  if (input["chromeRelay"] !== undefined && typeof input["chromeRelay"] !== "boolean") throw fail();
  result.chromeRelay = input["chromeRelay"] === true;
  if (result.chromeRelay && result.attachUrl !== undefined) throw fail();
  result.relayPort = whole(input["relayPort"], 17923, 1024, 65535);
  if (input["engine"] !== undefined) {
    const engine = object(input["engine"]);
    only(engine, ["executable"]);
    if (typeof engine["executable"] !== "string" || !engine["executable"].startsWith("/"))
      throw fail();
    result.engine = { executable: engine["executable"] };
  }
  for (const [host, raw] of Object.entries(object(input["destinations"] ?? {}))) {
    const destination = object(raw);
    only(destination, ["destinationId", "destinationRevision"]);
    const { destinationId, destinationRevision } = destination;
    if (!HOST.test(host) || !isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
      throw fail();
    result.destinations[host] = { destinationId, destinationRevision };
  }
  return result;
}

type Args = { readonly [key: string]: PluginHostJson };
const TEXT_BUDGET = 56_000;

export class BrowserConsumer {
  constructor(
    readonly instanceId: string,
    private readonly request: Request,
    private readonly config: Configuration,
    private readonly session: BrowserSession,
    private readonly workspace: string | undefined,
    private readonly resolve: Resolver = resolveAddresses,
    private readonly relay?: { link: RelayLink; stateDir: string | undefined },
  ) {
    session.configure({
      ...config,
      downloadDir:
        config.allowDownloads === "allow" && workspace
          ? join(workspace, ".sypi", "downloads")
          : undefined,
    });
    this.interactions = new Interactions(
      session,
      (occurrenceId, url) => this.approve(occurrenceId, url),
      { workspace, allowUploads: config.allowUploads },
    );
  }
  private readonly interactions: Interactions;
  async invoke(occurrenceId: string, tool: string, input: PluginHostJson): Promise<PluginHostJson> {
    this.session.idleAfter(0);
    try {
      await this.ensureRelay();
      await this.session.sync();
      return await this.run(occurrenceId, tool, input);
    } finally {
      this.session.idleAfter(this.config.idleCloseMinutes);
    }
  }
  /** `/browser [visible|headless|pair]`: with no word, toggles; takes effect at the next browser start, so a running one is stopped. */
  async command(text: string): Promise<PluginHostJson> {
    const word = text.trim().toLowerCase();
    if (word === "pair") return this.pair();
    const modes: Record<string, boolean> = {
      visible: true,
      show: true,
      headless: false,
      hide: false,
    };
    if (word !== "" && word !== "toggle" && !(word in modes))
      throw new BrowserError("Use /browser [visible|headless|pair]", "none");
    const visible = word in modes ? (modes[word] as boolean) : !this.session.visible;
    await this.session.setVisible(visible);
    return {
      message: `Browser is ${visible ? "visible" : "headless"} from the next start${
        this.config.attachUrl ? " (not for your own browser, which attachUrl uses)" : ""
      }.`,
    };
  }
  private async run(occurrenceId: string, tool: string, input: PluginHostJson) {
    const args = this.arguments(tool, input);
    switch (tool) {
      case "browser.open":
        return this.open(occurrenceId, args);
      case "browser.read":
        return this.read(args);
      case "browser.screenshot": {
        const shot = await this.session.screenshot(args["fullPage"] === true);
        this.save(shot.data);
        return { type: "image", ...shot, sourceUrl: this.session.current?.url ?? "" };
      }
      case "browser.har":
        return this.har(args);
      case "browser.tabs":
        return this.config.chromeRelay &&
          (args["action"] === "available" || args["action"] === "attach")
          ? this.chromeTabs(occurrenceId, args)
          : this.interactions.tabs(args);
      case "browser.viewport":
        return this.interactions.viewport(args);
      case "browser.click":
      case "browser.type":
      case "browser.select":
      case "browser.scroll":
        return this.interactions.interact(occurrenceId, tool, args);
      case "browser.wait":
        return this.interactions.wait(args);
      case "browser.eval":
        return this.interactions.eval(args);
      case "browser.snapshot":
        return this.interactions.snapshot(args);
      case "browser.frames":
        return this.interactions.frames();
      case "browser.console":
        return this.interactions.console(args);
      case "browser.upload":
        return this.interactions.upload(occurrenceId, args);
      case "browser.dialog":
        return this.interactions.dialog(occurrenceId, args);
      case "browser.drag":
        return this.interactions.drag(occurrenceId, args);
      default:
        return { closed: await this.session.close() };
    }
  }
  private arguments(tool: string, input: PluginHostJson): Args {
    const keys: Record<string, readonly string[]> = {
      "browser.open": ["url", "newTab"],
      "browser.read": ["maxChars"],
      "browser.screenshot": ["fullPage"],
      "browser.har": ["name"],
      "browser.close": [],
      "browser.tabs": ["action", "tab"],
      "browser.viewport": ["width", "height", "deviceScaleFactor", "mobile", "reset"],
      "browser.click": ["selector", "text", "ref", "frame", "screenshot"],
      "browser.type": ["selector", "text", "ref", "frame", "value", "submit", "screenshot"],
      "browser.select": ["selector", "text", "ref", "frame", "value", "label", "screenshot"],
      "browser.scroll": ["selector", "text", "ref", "frame", "to", "pixels", "screenshot"],
      "browser.snapshot": ["frame"],
      "browser.frames": [],
      "browser.console": ["clear"],
      "browser.upload": ["selector", "text", "ref", "frame", "paths"],
      "browser.dialog": ["action", "text"],
      "browser.drag": ["from", "to", "frame"],
      "browser.wait": ["selector", "text", "networkIdle", "timeoutMs"],
      "browser.eval": ["expression"],
    };
    const allowed = keys[tool];
    if (!allowed) throw new BrowserError("Unknown tool", "none");
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new BrowserError("Invalid input", "none");
    const args = input as Args;
    if (Object.keys(args).some((key) => !allowed.includes(key)))
      throw new BrowserError("Invalid input", "none");
    return args;
  }
  private async open(occurrenceId: string, args: Args): Promise<PluginHostJson> {
    if (typeof args["url"] !== "string" || args["url"].length > 4096)
      throw new BrowserError("Invalid URL", "none");
    let url: URL;
    try {
      url = new URL(args["url"]);
    } catch {
      throw new BrowserError("Invalid URL", "none");
    }
    url.hash = "";
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
      throw new BrowserError("Only http(s) URLs without credentials can be opened", "none");
    // The engine is checked first so no consent is asked for a page that cannot be opened.
    const source = await this.source(occurrenceId);
    try {
      if (args["newTab"] !== undefined && typeof args["newTab"] !== "boolean")
        throw new BrowserError("Invalid newTab", "none");
      const page = await this.session.open(
        source,
        url,
        (target) => this.approve(occurrenceId, target),
        args["newTab"] === true,
      );
      return {
        tab: page.tab,
        sourceUrl: url.href,
        finalUrl: page.url,
        title: page.title.slice(0, 512),
        engine: this.session.engineName,
      };
    } catch (error) {
      if (error instanceof BrowserError) throw error;
      throw new BrowserError(String(error instanceof Error ? error.message : error), "unknown");
    }
  }
  private async ensureRelay(): Promise<void> {
    const relay = this.relay?.link.relay;
    if (!relay) return;
    if (this.config.chromeRelay) {
      await relay.listen(this.config.relayPort);
    } else if (relay.listening) {
      if (this.session.runningAs("relay")) await this.session.close();
      await relay.close();
    }
  }
  /** `/browser pair`: a new pairing token, shown once; only its hash is kept. */
  private async pair(): Promise<PluginHostJson> {
    const stateDir = this.relay?.stateDir;
    if (!this.config.chromeRelay || !this.relay || !stateDir)
      throw new BrowserError("Turn on chromeRelay in the browser settings first", "none");
    await this.ensureRelay();
    const token = pair(stateDir);
    this.relay.link.relay.drop();
    const folder = fileURLToPath(new URL("../extension/", import.meta.url));
    return {
      message:
        `Paste this token once into the SyPi browser relay extension popup (relay port ${this.relay.link.relay.boundPort}). It is not shown again: ${token}\n` +
        `Load the extension from ${folder} with chrome://extensions > Load unpacked.`,
    };
  }
  /** `browser.tabs` actions for the person's own Chrome: list what could be attached, or attach one tab. */
  private async chromeTabs(occurrenceId: string, args: Args): Promise<PluginHostJson> {
    const link = this.relay?.link;
    if (!link) throw new BrowserError("The Chrome relay is not available", "none");
    await this.ensureRelay();
    if (!link.relay.connected)
      throw new BrowserError(
        "The Chrome extension is not connected; pair it with /browser pair",
        "none",
      );
    try {
      if (args["action"] === "available") {
        const tabs = await link.tabs();
        return {
          tabs: tabs
            .filter((item) => !this.session.holds(item.tab))
            .map((item) => ({
              tab: item.tab,
              title: item.title.slice(0, 100),
              url: URL.canParse(item.url) ? new URL(item.url).origin : "",
              active: false,
            })),
          active: "",
        };
      }
      const tab = args["tab"];
      if (typeof tab !== "string" || !isChromeTab(tab))
        throw new BrowserError("Give a tab id from available, such as c12", "none");
      const found = await link.describe(tab);
      const url = new URL(found.url);
      if (!["http:", "https:"].includes(url.protocol))
        throw new BrowserError("Only http(s) tabs can be attached", "none");
      // The origin is approved here and again, with the title, by the person in the extension.
      await this.approve(occurrenceId, new URL(url.origin));
      link.grant(tab, url.origin);
      await this.session.attachTab(await this.source(occurrenceId), tab, url);
      return this.interactions.tabs({ action: "list" });
    } catch (error) {
      if (error instanceof BrowserError) throw error;
      throw new BrowserError(String(error instanceof Error ? error.message : error), "unknown");
    }
  }
  /** What `open` must start, or nothing when the engine already running is the one the settings name. */
  private async source(occurrenceId: string): Promise<Source | undefined> {
    if (this.config.chromeRelay) {
      const link = this.relay?.link;
      if (!link?.relay.connected)
        throw new BrowserError(
          "The Chrome extension is not connected; pair it with /browser pair",
          "none",
        );
      return this.session.runningAs("relay") ? undefined : { kind: "relay", link };
    }
    const key = this.config.attachUrl ?? "";
    if (this.session.runningAs(key)) return undefined;
    if (this.config.attachUrl === undefined) {
      const engine = detectEngine(this.config.engine?.executable, process.env["PATH"]);
      if (!engine)
        throw new BrowserError(`No Chromium-family browser found. ${INSTALL_HINT}`, "none");
      return { kind: "launch", engine };
    }
    const probe = new URL("/json/version", this.config.attachUrl);
    // Taking over the person's own browser is confirmed every time, whatever hosts are allowed.
    await this.confirm(occurrenceId, probe);
    try {
      const response = await fetch(probe, { signal: AbortSignal.timeout(5000) });
      const info = (await response.json()) as { webSocketDebuggerUrl?: unknown };
      const endpoint = new URL(String(info.webSocketDebuggerUrl));
      if (endpoint.protocol !== "ws:" || !LOOPBACK.has(endpoint.hostname))
        throw new BrowserError("The browser named a DevTools address outside this machine", "none");
      return { kind: "attach", endpoint: endpoint.href, key };
    } catch (error) {
      if (error instanceof BrowserError) throw error;
      throw new BrowserError(
        `No browser answers on ${this.config.attachUrl}; start it with --remote-debugging-port`,
        "none",
      );
    }
  }
  /**
   * A listed host skips only the question: it must still resolve to public addresses (checked here,
   * as the host's destination check cannot run without asking). Others go to the host's approval.
   */
  private async approve(occurrenceId: string, url: URL): Promise<void> {
    if (this.config.allowedHosts.includes(url.host)) {
      try {
        await requirePublicHost(url.hostname, this.resolve);
      } catch (error) {
        throw new BrowserError((error as Error).message, "none");
      }
      return;
    }
    await this.confirm(occurrenceId, url);
  }
  /** One GET through the host's destination machinery: per-host consent plus address safety checks. */
  private async confirm(occurrenceId: string, url: URL): Promise<void> {
    const destination = this.config.destinations[url.host];
    if (!destination)
      throw new BrowserError(
        `Destination ${url.host} is not configured; add it under destinations in the browser package settings`,
        "none",
      );
    const effect: PluginHostEffectSpec = {
      kind: "network.request",
      destinationId: destination.destinationId,
      destinationRevision: destination.destinationRevision,
      method: "GET",
      url: url.href,
      headers: { Accept: "text/html, text/plain, */*" },
      body: "",
    };
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instanceId,
      occurrenceId,
      remainingMs: 10000,
      effect,
    });
    const result = await this.request("host.effect.execute", {
      instanceId: this.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (result.status !== "completed")
      throw new BrowserError(
        `Destination ${url.host} ${result.status}; not retried`,
        result.effects,
      );
  }
  private async read(args: Args): Promise<PluginHostJson> {
    const max = args["maxChars"] ?? 20000;
    if (typeof max !== "number" || !Number.isSafeInteger(max) || max < 1 || max > 20000)
      throw new BrowserError("Invalid maxChars", "none");
    const page = await this.session.read(max);
    const output = {
      sourceUrl: page.url,
      title: page.title.slice(0, 512),
      contentType: "text/markdown",
      text: page.text,
      truncated: page.truncated,
      links: page.links,
    };
    // Multi-byte text can outgrow the 64 KiB host frame even under the character cap.
    while (Buffer.byteLength(JSON.stringify(output)) > TEXT_BUDGET && output.text.length > 0) {
      output.text = output.text.slice(0, Math.floor(output.text.length * 0.8));
      output.truncated = true;
    }
    return output;
  }
  /** Also keeps a screenshot in `screenshotDir`; a folder that cannot be written fails the call. */
  private save(data: string): void {
    const folder = this.config.screenshotDir;
    if (!folder) return;
    const root = this.workspace ?? "";
    const directory = isAbsolute(folder) ? folder : resolvePath(root, folder);
    const inside = relative(root, directory);
    if (!isAbsolute(folder) && (!root || inside === ".." || inside.startsWith(`..${sep}`)))
      throw new BrowserError("screenshotDir must be absolute or inside the workspace", "none");
    const host = new URL(this.session.current?.url ?? "http://page.invalid/").host.replace(
      /[^a-zA-Z0-9.-]/gu,
      "_",
    );
    try {
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, `${host}-${Date.now()}.jpg`), Buffer.from(data, "base64"));
    } catch (error) {
      throw new BrowserError(`Cannot save the screenshot: ${(error as Error).message}`, "none");
    }
  }
  private har(args: Args): PluginHostJson {
    if (!this.workspace) throw new BrowserError("Workspace unavailable", "none");
    const name = args["name"];
    if (name !== undefined && (typeof name !== "string" || !/^[a-zA-Z0-9._-]{1,64}$/u.test(name)))
      throw new BrowserError("Invalid HAR name", "none");
    const archive = this.session.har();
    const page = this.session.current;
    const host = new URL(page?.url ?? "http://page.invalid/").host.replace(/[^a-zA-Z0-9.-]/gu, "_");
    const directory = join(this.workspace, ".sypi", "har");
    mkdirSync(directory, { recursive: true });
    const file = join(directory, `${name ?? `${host}-${Date.now()}`}.har`);
    const body = JSON.stringify(archive, null, 2);
    // "wx": an existing archive is never overwritten.
    writeFileSync(file, body, { flag: "wx", mode: 0o600 });
    return {
      sourceUrl: page?.url ?? "",
      path: relative(this.workspace, file),
      entries: this.session.entries,
      bytes: Buffer.byteLength(body),
    };
  }
}
export { BrowserError, BrowserSession };
