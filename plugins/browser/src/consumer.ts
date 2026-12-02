import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  isPluginHostId,
  type PluginHostEffectSpec,
  type PluginHostJson,
  type PluginHostMethodMap,
} from "sypi/sdk/host";
import { detectEngine, INSTALL_HINT } from "./engine.ts";
import { BrowserError } from "./errors.ts";
import { Interactions } from "./interact.ts";
import { BrowserSession } from "./session.ts";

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
  destinations: Record<string, { destinationId: string; destinationRevision: string }>;
}
const fail = () => new Error("Invalid browser configuration");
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
    "destinations",
  ]);
  if (input["headless"] !== undefined && typeof input["headless"] !== "boolean") throw fail();
  const result: Configuration = {
    navigationTimeoutMs: whole(input["navigationTimeoutMs"], 30000, 1000, 120000),
    headless: input["headless"] !== false,
    idleCloseMinutes: whole(input["idleCloseMinutes"], 0, 0, 240),
    maxTabs: whole(input["maxTabs"], 8, 1, 16),
    screenshotQuality: whole(input["screenshotQuality"], 80, 20, 95),
    destinations: {},
  };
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
    if (
      !/^[a-z0-9.-]+(?::\d{1,5})?$|^\[[0-9a-f:]+\](?::\d{1,5})?$/u.test(host) ||
      !isPluginHostId(destinationId) ||
      !isPluginHostId(destinationRevision)
    )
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
  ) {
    session.configure(config);
    this.interactions = new Interactions(session, (occurrenceId, url) =>
      this.approve(occurrenceId, url),
    );
  }
  private readonly interactions: Interactions;
  async invoke(occurrenceId: string, tool: string, input: PluginHostJson): Promise<PluginHostJson> {
    this.session.idleAfter(0);
    try {
      return await this.run(occurrenceId, tool, input);
    } finally {
      this.session.idleAfter(this.config.idleCloseMinutes);
    }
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
        return { type: "image", ...shot, sourceUrl: this.session.current?.url ?? "" };
      }
      case "browser.har":
        return this.har(args);
      case "browser.tabs":
        return this.interactions.tabs(args);
      case "browser.click":
      case "browser.type":
      case "browser.select":
      case "browser.scroll":
        return this.interactions.interact(occurrenceId, tool, args);
      case "browser.wait":
        return this.interactions.wait(args);
      case "browser.eval":
        return this.interactions.eval(args);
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
      "browser.click": ["selector", "text", "screenshot"],
      "browser.type": ["selector", "text", "value", "submit", "screenshot"],
      "browser.select": ["selector", "text", "value", "label", "screenshot"],
      "browser.scroll": ["selector", "text", "to", "pixels", "screenshot"],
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
    const engine = detectEngine(this.config.engine?.executable, process.env["PATH"]);
    if (!engine)
      throw new BrowserError(`No Chromium-family browser found. ${INSTALL_HINT}`, "none");
    try {
      if (args["newTab"] !== undefined && typeof args["newTab"] !== "boolean")
        throw new BrowserError("Invalid newTab", "none");
      const page = await this.session.open(
        engine,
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
  /** One GET through the host's destination machinery: per-host consent plus address safety checks. */
  private async approve(occurrenceId: string, url: URL): Promise<void> {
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
    writeFileSync(file, body, { flag: "wx" });
    return {
      sourceUrl: page?.url ?? "",
      path: relative(this.workspace, file),
      entries: this.session.entries,
      bytes: Buffer.byteLength(body),
    };
  }
}
export { BrowserError, BrowserSession };
