import {
  isRecord,
  type PluginHostEffectSpec,
  type PluginHostJson,
  type PluginHostMethodMap,
  oneLine,
} from "@synthryn/sypi/sdk/host";
import { gunzipSync } from "node:zlib";
import {
  configuration,
  PUBLIC_WEB,
  SETUP_HINT,
  type Configuration,
  type Destination,
} from "./config.ts";
import { ENGINES, RECENCIES, type EngineId, type Hit, type Recency } from "./engines/index.ts";
import { htmlToMarkdown, markdownAlternate } from "./markdown.ts";
import { pageOf } from "./page.ts";

export { configuration, type Configuration };
export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

export class NetworkEffectError extends Error {
  constructor(
    status: string,
    readonly effects: "none" | "known" | "unknown",
    message = `Network ${status}; not retried`,
  ) {
    super(message);
  }
}

const SEVERITY = ["none", "known", "unknown"] as const;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** When the last engine request was due; kept across calls, so `minIntervalMs` paces them all. */
let lastSearchAt = 0;
async function pace(minIntervalMs: number): Promise<void> {
  const now = Date.now();
  const due = Math.max(now, lastSearchAt + minIntervalMs);
  lastSearchAt = due;
  if (due > now) await sleep(due - now);
}
const oneLineHead = (value: string, max = 160): string => oneLine(value).slice(0, max);

/** The decoded body of a completed GET or POST, or the reason it is unusable. */
interface Response {
  readonly body: string;
  readonly contentType: string;
  readonly truncated: boolean;
}

/** `text/*`, JSON and XML pass through as they are; HTML becomes Markdown. */
const TEXTUAL = /^(?:text\/|application\/(?:json|xml|xhtml\+xml|[\w.+-]*\+(?:json|xml)))/iu;
const HTML = /^(?:text\/html|application\/xhtml\+xml)/iu;
/** Redirects followed on the public web; each is its own request, consented like the first. */
const REDIRECTS = 5;

/** The public web is https only; a fragment is never sent. */
function secure(href: string, base?: string): string {
  const url = new URL(href, base);
  if (url.protocol === "http:") url.protocol = "https:";
  if (url.protocol !== "https:") throw new Error("Only http and https URLs can be read");
  url.hash = "";
  return url.href;
}

function integer(
  args: Record<string, PluginHostJson>,
  key: string,
  min: number,
  max: number,
  fallback: number,
) {
  const value = args[key];
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max)
    throw new Error(`${key} must be an integer from ${min} to ${max}`);
  return value as number;
}

/** A destination holding a token reports no content type; tell HTML from text by its first tag. */
const isHtml = (type: string, body: string): boolean =>
  HTML.test(type) || (type === "" && /^\s*(?:<!doctype html|<html)/iu.test(body));

export class WebConsumer {
  /** Worst outcome of the host effects that settled; a request still unanswered counts as unknown. */
  private settled = 0;
  private unanswered = 0;
  constructor(
    readonly instanceId: string,
    private readonly request: Request,
    private readonly config: Configuration,
  ) {}

  async invoke(occurrenceId: string, tool: string, input: PluginHostJson): Promise<PluginHostJson> {
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new Error("Invalid input");
    const args = input as Record<string, PluginHostJson>;
    if (tool === "web.fetch") return this.fetch(occurrenceId, args);
    if (tool === "web.search") return this.search(occurrenceId, args);
    throw new Error("Unknown tool");
  }

  /** What a failed invocation reports: a refusal before any admitted effect changed nothing. */
  get effects(): (typeof SEVERITY)[number] {
    return this.unanswered > 0 ? "unknown" : (SEVERITY[this.settled] ?? "unknown");
  }

  private async send(
    occurrenceId: string,
    destination: Destination,
    request: { method: "GET" | "POST"; url: string; headers: Record<string, string>; body: string },
    timeoutMs = 10000,
  ): Promise<Response & { sourceUrl: string }> {
    const open = destination.destinationId === PUBLIC_WEB.destinationId;
    let url = open ? secure(request.url) : request.url;
    for (let hop = 0; ; hop++) {
      const reply = await this.exchange(occurrenceId, destination, { ...request, url }, timeoutMs);
      if (!("location" in reply)) return reply;
      if (hop === REDIRECTS) throw new Error(`More than ${REDIRECTS} redirects`);
      url = secure(reply.location, url);
    }
  }

  private async exchange(
    occurrenceId: string,
    destination: Destination,
    request: { method: "GET" | "POST"; url: string; headers: Record<string, string>; body: string },
    timeoutMs: number,
  ): Promise<(Response & { sourceUrl: string }) | { location: string }> {
    const effect: PluginHostEffectSpec = {
      kind: "network.request",
      destinationId: destination.destinationId,
      destinationRevision: destination.destinationRevision,
      ...request,
    };
    this.unanswered += 1;
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instanceId,
      occurrenceId,
      remainingMs: timeoutMs,
      effect,
    });
    const result = await this.request("host.effect.execute", {
      instanceId: this.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    this.unanswered -= 1;
    const outcome = result.status === "completed" ? "known" : result.effects;
    this.settled = Math.max(this.settled, SEVERITY.indexOf(outcome));
    if (result.status !== "completed") throw new NetworkEffectError(result.status, result.effects);
    const value = result.value;
    if (!isRecord(value)) throw new Error("Invalid network response");
    const { body, statusCode, bodyWithheld, location } = value;
    if (typeof body !== "string" || typeof statusCode !== "number")
      throw new Error("Invalid network response");
    // Only the public web reports where a redirect points.
    if (statusCode >= 300 && statusCode < 400 && typeof location === "string" && location)
      return { location };
    if (typeof bodyWithheld === "string") {
      throw new Error(
        bodyWithheld === "credential-bearing response withheld"
          ? "The host withheld the response of a destination with a stored token; enable returnCredentialedResponseBody on that destination"
          : bodyWithheld,
      );
    }
    if (statusCode < 200 || statusCode >= 300) throw new Error(`HTTP ${statusCode}`);
    return {
      sourceUrl: request.url,
      body:
        value["bodyEncoding"] === "gzip-base64"
          ? gunzipSync(Buffer.from(body, "base64"), { maxOutputLength: 1024 * 1024 }).toString()
          : body,
      contentType: typeof value["contentType"] === "string" ? value["contentType"] : "",
      truncated: value["truncated"] === true,
    };
  }

  /** A Markdown or plain-text body from `href`, or undefined when it is refused, missing or really HTML. */
  private async markdownFor(occurrenceId: string, href: string, origin?: string) {
    try {
      if (origin !== undefined && new URL(href).origin !== origin) return undefined;
      const found = await this.send(occurrenceId, this.config.fetch, {
        method: "GET",
        url: href,
        headers: { Accept: "text/markdown, text/plain;q=0.9" },
        body: "",
      });
      const type = found.contentType.split(";")[0]?.trim().toLowerCase() ?? "";
      const usable =
        found.body.trim() !== "" &&
        !isHtml(type, found.body) &&
        (type === "" || type.startsWith("text/"));
      return usable ? found : undefined;
    } catch {
      return undefined;
    }
  }

  private async fetch(
    occurrenceId: string,
    args: Record<string, PluginHostJson>,
  ): Promise<PluginHostJson> {
    if (typeof args["url"] !== "string" || args["url"].length > 4096)
      throw new Error("Invalid URL");
    for (const key of Object.keys(args))
      if (!["url", "offset", "maxBytes"].includes(key)) throw new Error("Invalid input");
    const offset = integer(args, "offset", 0, 2 ** 31, 0);
    const maxBytes = integer(args, "maxBytes", 1024, 32768, this.config.fetch.pageBytes);
    const url = new URL(args["url"]);
    const prefer = this.config.fetch.preferLlmsTxt;
    let source: "page" | "llms.txt" | "markdown-alternate" = "page";
    // The document asked for, after redirects; a Markdown stand-in keeps it.
    let at = url.href;
    // A site's own LLM-ready summary beats converting its home page.
    let page =
      prefer && url.pathname === "/" && url.search === ""
        ? await this.markdownFor(occurrenceId, new URL("/llms.txt", url).href)
        : undefined;
    if (page) source = "llms.txt";
    else {
      page = await this.send(occurrenceId, this.config.fetch, {
        method: "GET",
        url: url.href,
        headers: {
          Accept:
            "text/markdown, text/html;q=0.9, text/plain, application/pdf, application/json;q=0.9",
        },
        body: "",
      });
      at = page.sourceUrl;
    }
    let type = page.contentType.split(";")[0]?.trim().toLowerCase() ?? "";
    if (prefer && source === "page" && isHtml(type, page.body)) {
      // The page names a Markdown twin of itself: same site only, and a failed twin changes nothing.
      const href = markdownAlternate(page.body, page.sourceUrl);
      const twin = href
        ? await this.markdownFor(occurrenceId, href, new URL(page.sourceUrl).origin)
        : undefined;
      if (twin) {
        page = twin;
        source = "markdown-alternate";
        type = twin.contentType.split(";")[0]?.trim().toLowerCase() ?? "";
      }
    }
    const common = {
      sourceUrl: at.slice(0, 4096),
      contentType: page.contentType,
      truncated: page.truncated,
      ...(source === "page" ? {} : { source }),
    };
    if (type === "application/pdf" || page.body.startsWith("%PDF-"))
      return {
        ...common,
        format: "pdf",
        offset: 0,
        totalBytes: 0,
        text: "PDF document. Its binary content cannot be read through this tool; download it into the workspace and read it with the read tool.",
      };
    const html = source === "page" && isHtml(type, page.body);
    if (!html && !(type === "" || TEXTUAL.test(type))) throw new Error("Unsupported content type");
    const article = html ? htmlToMarkdown(page.body, page.sourceUrl) : undefined;
    const slice = pageOf(article ? article.markdown : page.body, offset, maxBytes);
    return {
      ...common,
      format: html || source !== "page" || type === "text/markdown" ? "markdown" : "text",
      ...(article?.title ? { title: oneLineHead(article.title, 512) } : {}),
      text: slice.text,
      offset: slice.offset,
      totalBytes: slice.totalBytes,
      ...(slice.nextOffset === undefined ? {} : { nextOffset: slice.nextOffset }),
    };
  }

  private async search(
    occurrenceId: string,
    args: Record<string, PluginHostJson>,
  ): Promise<PluginHostJson> {
    const search = this.config.search;
    if (!search)
      throw new Error(`Search engines not configured; no default provider. ${SETUP_HINT}`);
    for (const key of Object.keys(args))
      if (!["query", "engine", "limit", "recency"].includes(key)) throw new Error("Invalid input");
    const query = args["query"];
    if (typeof query !== "string" || !query.trim() || query.length > 1024)
      throw new Error("Invalid query");
    const limit = integer(args, "limit", 1, 10, search.defaultResults);
    const recency = args["recency"];
    if (recency !== undefined && !RECENCIES.includes(recency as Recency))
      throw new Error("Invalid recency");
    const asked = args["engine"];
    if (asked !== undefined && !search.order.includes(asked as EngineId))
      throw new Error(
        `Search engine ${JSON.stringify(asked)} is not configured; configured: ${search.order.join(", ")}`,
      );
    const named = asked ?? search.engine;
    const order = named === undefined ? search.order : [named as EngineId];
    const skipped: { engine: EngineId; reason: string }[] = [];
    let worst = 0;
    for (const id of order) {
      const settings = search.engines[id];
      const engine = ENGINES[id];
      if (!settings) continue;
      try {
        await pace(search.minIntervalMs);
        const sent = await this.send(
          occurrenceId,
          settings,
          engine.request(
            settings.endpoint,
            query,
            limit,
            settings.params,
            recency as Recency | undefined,
          ),
          search.timeoutSeconds * 1000,
        );
        if (sent.truncated && !engine.tolerantOfCut)
          throw new Error(
            "response truncated by the destination's size cap; raise its maxResponseBytes",
          );
        const found = unique(engine.parse(sent.body, id));
        if (found.length === 0) throw new Error("no results");
        return {
          sourceUrl: sent.sourceUrl,
          engine: id,
          results: found.slice(0, limit),
          truncated: found.length > limit || sent.truncated,
          ...(skipped.length > 0 ? { skipped } : {}),
        };
      } catch (error) {
        const effects = error instanceof NetworkEffectError ? error.effects : "unknown";
        worst = Math.max(worst, SEVERITY.indexOf(effects));
        skipped.push({
          engine: id,
          reason: oneLineHead(error instanceof Error ? error.message : String(error)),
        });
      }
    }
    // Engines that all answered "no results" are an answer, not a failure.
    if (skipped.every((entry) => entry.reason === "no results"))
      return { sourceUrl: "", engine: order[0] ?? "", results: [], truncated: false, skipped };
    throw new NetworkEffectError(
      "failed",
      SEVERITY[worst] ?? "unknown",
      `Search failed on every engine: ${skipped.map((entry) => `${entry.engine}: ${entry.reason}`).join("; ")}`,
    );
  }
}

function unique(found: readonly Hit[]): Hit[] {
  const seen = new Set<string>();
  return found.filter((hit) => !seen.has(hit.url) && seen.add(hit.url));
}
