import { readFileSync } from "node:fs";
import type { ContributionDescriptor } from "sypi/sdk/contributions";
import {
  isPluginHostId,
  type PluginHostEffectSpec,
  type PluginHostJson,
  type PluginHostMethodMap,
} from "sypi/sdk/host";
export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;
const manifest: { tools: readonly ContributionDescriptor[] } = JSON.parse(
  readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
);
// The host validates these declarations against the reviewed manifest before registration.
export const declarations = manifest.tools;
export interface Configuration {
  fetch?: { destinationId: string; destinationRevision: string };
  search?: { destinationId: string; destinationRevision: string; endpoint: string };
}
export function configuration(value: unknown): Configuration {
  if (value === null) return {};
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid search/fetch configuration");
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => key !== "fetch" && key !== "search"))
    throw new Error("Invalid search/fetch configuration");
  for (const [kind, destination] of Object.entries(input)) {
    if (!destination || typeof destination !== "object" || Array.isArray(destination))
      throw new Error("Invalid configured destination");
    const entry = destination as Record<string, unknown>;
    if (
      Object.keys(entry).length !== (kind === "search" ? 3 : 2) ||
      !isPluginHostId(entry["destinationId"]) ||
      !isPluginHostId(entry["destinationRevision"]) ||
      Object.keys(entry).some(
        (key) =>
          ![
            "destinationId",
            "destinationRevision",
            ...(kind === "search" ? ["endpoint"] : []),
          ].includes(key),
      )
    )
      throw new Error("Invalid configured destination");
    if (kind === "search") {
      if (typeof entry["endpoint"] !== "string" || entry["endpoint"].length > 4096)
        throw new Error("Invalid configured search endpoint");
      const url = new URL(entry["endpoint"]);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash)
        throw new Error("Invalid configured search endpoint");
    }
  }
  return structuredClone(input) as Configuration;
}
export function extractText(body: string, contentType: string): string {
  if (!/^(?:text\/|application\/(?:json|xml|xhtml\+xml))/iu.test(contentType))
    throw new Error("Unsupported content type");
  if (!/html/iu.test(contentType)) return body;
  return body
    .replace(/<!--[\s\S]*?-->/gu, " ")
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, " ")
    .replace(/<[^>]*>/gu, " ")
    .replace(
      /&(?:amp|lt|gt|quot|apos|nbsp);/gu,
      (v) =>
        ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&nbsp;": " " })[
          v
        ] ?? v,
    )
    .replace(/\s+/gu, " ")
    .trim();
}
export class NetworkEffectError extends Error {
  constructor(
    status: string,
    readonly effects: "none" | "known" | "unknown",
  ) {
    super(`Network ${status}; not retried`);
  }
}
export class WebConsumer {
  constructor(
    readonly instanceId: string,
    private readonly request: Request,
    private readonly config: Configuration,
  ) {}
  async invoke(occurrenceId: string, tool: string, input: PluginHostJson): Promise<PluginHostJson> {
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new Error("Invalid input");
    const args = input as { readonly [key: string]: PluginHostJson };
    const field = tool === "web.fetch" ? "url" : tool === "web.search" ? "query" : undefined;
    if (!field) throw new Error("Unknown tool");
    if (Object.keys(args).length !== 1 || !Object.hasOwn(args, field))
      throw new Error("Invalid input");
    let url: URL;
    let destination: NonNullable<Configuration["fetch"]>;
    if (tool === "web.fetch") {
      if (!this.config.fetch)
        throw new Error("Fetch destination not configured; no default destination");
      if (typeof args["url"] !== "string" || args["url"].length > 4096)
        throw new Error("Invalid URL");
      url = new URL(args["url"]);
      destination = this.config.fetch;
    } else if (tool === "web.search") {
      if (!this.config.search)
        throw new Error("Search provider not configured; no default provider");
      if (typeof args["query"] !== "string" || !args["query"].trim() || args["query"].length > 1024)
        throw new Error("Invalid query");
      destination = this.config.search;
      url = new URL(this.config.search.endpoint);
      url.searchParams.set("q", args["query"]);
      url.searchParams.set("format", "json");
    } else throw new Error("Unknown tool");
    const effect: PluginHostEffectSpec = {
      kind: "network.request",
      destinationId: destination.destinationId,
      destinationRevision: destination.destinationRevision,
      method: "GET",
      url: url.href,
      headers: {
        Accept:
          tool === "web.search" ? "application/json" : "text/html, text/plain, application/json",
      },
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
    if (result.status !== "completed") throw new NetworkEffectError(result.status, result.effects);
    const value = result.value as Record<string, PluginHostJson>;
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      typeof value["body"] !== "string" ||
      typeof value["contentType"] !== "string" ||
      typeof value["statusCode"] !== "number"
    )
      throw new Error("Invalid network response");
    if (typeof value["bodyWithheld"] === "string") throw new Error(value["bodyWithheld"]);
    if (value["statusCode"] < 200 || value["statusCode"] >= 300)
      throw new Error(`HTTP ${value["statusCode"]}`);
    if (tool === "web.fetch")
      return {
        sourceUrl: url.href,
        text: extractText(value["body"], value["contentType"]),
        truncated: value["truncated"] === true,
        contentType: value["contentType"],
      };
    if (value["truncated"] === true)
      throw new Error("Search response truncated; incomplete JSON not parsed");
    const data: unknown = JSON.parse(value["body"]);
    if (!data || typeof data !== "object" || !("results" in data) || !Array.isArray(data.results))
      throw new Error("Unsupported search provider response");
    return {
      sourceUrl: url.href,
      results: data.results.slice(0, 10).map((item: unknown) => {
        if (!item || typeof item !== "object") throw new Error("Invalid search result");
        const r = item as Record<string, unknown>;
        if (typeof r["url"] !== "string" || typeof r["title"] !== "string")
          throw new Error("Invalid search result");
        return {
          url: r["url"].slice(0, 2048),
          title: r["title"].slice(0, 512),
          text: typeof r["content"] === "string" ? r["content"].slice(0, 512) : "",
        };
      }),
      truncated: data.results.length > 10,
    };
  }
}
