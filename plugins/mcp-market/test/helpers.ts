import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isPublicClientNode } from "sypi/sdk/protocol";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PluginHostInstance, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import type { Node } from "../src/nodes.ts";
import { Panel } from "../src/session.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
export function folder(files: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-market-")));
  boxes.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "mcp-market" },
} as unknown as PluginHostInstance;

export const REGISTRY = "https://registry.modelcontextprotocol.io/";
export const DESTINATION = {
  destinationId: "dest",
  destinationRevision: "rev",
  method: "GET",
  url: REGISTRY,
};

/** A recorded answer of the official registry API (v0.1 shape), trimmed to what the plugin reads. */
export const FIXTURE = {
  servers: [
    {
      server: {
        name: "io.github.acme/weather",
        description: "Weather forecasts and alerts for any city.",
        version: "1.2.0",
        repository: { url: "https://github.com/acme/weather-mcp", source: "github" },
        packages: [
          {
            registryType: "npm",
            identifier: "@acme/weather-mcp",
            version: "1.2.0",
            transport: { type: "stdio" },
            environmentVariables: [
              { name: "WEATHER_API_KEY", isRequired: true, isSecret: true },
              { name: "WEATHER_UNITS", isRequired: false },
            ],
          },
        ],
      },
      _meta: {
        "io.modelcontextprotocol.registry/official": { status: "active" },
        "example.stats": { installCount: 4200 },
      },
    },
    {
      server: {
        name: "com.example/tickets",
        description: "Support tickets over a hosted endpoint.",
        repository: { url: "https://github.com/example/tickets" },
        remotes: [
          {
            type: "streamable-http",
            url: "https://mcp.example.com/tickets",
            headers: [{ name: "Authorization", isSecret: true, isRequired: true }],
          },
        ],
      },
    },
    {
      server: {
        name: "io.github.nobody/mystery",
        description: "A database helper nobody vouches for.",
        packages: [
          {
            registryType: "pypi",
            identifier: "mystery-db",
            version: "0.0.1",
            transport: { type: "stdio" },
          },
        ],
      },
    },
    {
      server: {
        name: "io.github.acme/needs-path",
        description: "A file helper that needs a folder.",
        repository: { url: "https://github.com/acme/needs-path" },
        packages: [
          {
            registryType: "npm",
            identifier: "needs-path",
            transport: { type: "stdio" },
            packageArguments: [{ type: "positional", valueHint: "folder", isRequired: true }],
          },
        ],
      },
    },
    {
      server: {
        name: "io.github.acme/templated",
        description: "A remote with a per-tenant address.",
        repository: { url: "https://github.com/acme/templated" },
        remotes: [{ type: "sse", url: "https://{tenant}.example.com/mcp" }],
      },
    },
  ],
  metadata: { count: 5 },
};

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

export interface Options {
  readonly config?: unknown;
  /** Answers for registry GETs; a missing entry is a 503. */
  readonly pages?: Record<string, unknown>;
  readonly approve?: boolean;
  readonly badges?: boolean;
}

/** A consumer and panel over a fake host: registry GETs come from fixtures, an approved write really writes. */
export function app(root: string, options: Options = {}) {
  const panels: Node[][] = [];
  const writes: Record<string, unknown>[] = [];
  const gets: string[] = [];
  let config: unknown = options.config ?? { destinations: [DESTINATION] };
  const pages = options.pages ?? { [`${REGISTRY}v0.1/servers`]: FIXTURE };
  let revision = 0;
  let last: Record<string, unknown> = {};
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      last = params["effect"] as Record<string, unknown>;
      const published = (last["delivery"] as { view?: { root: unknown } } | undefined)?.view;
      if (published && !isPublicClientNode(published.root))
        throw new Error(`The host would refuse this tree: ${JSON.stringify(published.root)}`);
      return { actionId: "a", actionRevision: "r", remainingMs: params["remainingMs"] };
    }
    if (method === "host.effect.execute") {
      if (last["kind"] === "presentation.publish") {
        const view = (last["delivery"] as { view: { root: { children: Node[] } } }).view;
        panels.push(view.root.children);
        return { status: "completed", value: { revision: "v2" } };
      }
      if (last["kind"] === "network.request") {
        const url = new URL(last["url"] as string);
        gets.push(url.href);
        const page = pages[`${url.origin}${url.pathname}`];
        return page === undefined
          ? { status: "completed", value: { statusCode: 503, body: "" } }
          : { status: "completed", value: { statusCode: 200, body: JSON.stringify(page) } };
      }
      writes.push(last);
      if (options.approve === false)
        return { status: "refused", effects: "none", reason: "declined" };
      writeFileSync(last["path"] as string, last["newText"] as string);
      return { status: "completed", value: { status: "written" } };
    }
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const host = new Host(instance, request);
  const panel = new Panel(
    host,
    { registrationId: "r", revision: "v1" },
    root,
    options.badges ?? true,
  );
  const consumer = new Consumer(host, panel);
  const scope = (run = "run") =>
    ({
      runtimeId: "runtime",
      historyId: "history",
      sessionId: "session",
      profileId: "profile",
      runId: run,
      operationId: "op",
      generation: "generation",
      configRevision: `rev-${revision}`,
    }) as PluginHostScope;
  const action = (nodeId: string, value: unknown) =>
    consumer.action({
      occurrenceId: "occ",
      scope: scope("panel"),
      nodeId,
      value,
    } as PluginHostMethodMap["plugin.view.action"]["params"]);
  const nodes = () => flat(panels.at(-1) ?? []);
  return {
    writes,
    gets,
    panels,
    read: (path: string) => readFileSync(join(root, path), "utf8"),
    call: (input: unknown) =>
      consumer.invoke("occ", scope(), "mcp_market_search", input as never) as Promise<
        Record<string, unknown>
      >,
    open: (text = "") =>
      consumer.invoke("occ", scope("panel"), "mcp-market", { arguments: { text } } as never),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    type: (nodeId: string, text: string) => action(nodeId, { kind: "input", text }),
    choose: (nodeId: string, optionId: string) => action(nodeId, { kind: "choice", optionId }),
    nodes,
    node: (nodeId: string) => nodes().find((found) => found.nodeId === nodeId),
    texts: () => nodes().flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    titles: () =>
      nodes().flatMap((node) =>
        node.kind === "group" && node.nodeId.startsWith("card:") ? [node.label] : [],
      ),
    nextConfig: (next: unknown) => {
      config = next;
      revision++;
    },
  };
}
