import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PluginHostInstance, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { getPublicClientNodeInteractions } from "../../../packages/protocol/src/public-session-contract.ts";
import type { Cli } from "../src/cli.ts";
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import type { Drawn, Node } from "../src/nodes.ts";
import { Panel } from "../src/session.ts";
import {
  CLOUDFLARE_ACCOUNTS,
  CLOUDFLARE_LIST,
  CLOUDFLARE_LOGS,
  FLY_LIST,
  FLY_LOGS,
  NETLIFY_LIST,
  NETLIFY_LOG,
  VERCEL_EVENTS,
  VERCEL_LIST,
  clock,
} from "./fixtures.ts";

const boxes: string[] = [];
export const cleanup = () =>
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
export function folder(files: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-deploy-")));
  boxes.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** One file set per provider: how each provider shows up in a workspace. */
export const FILES = {
  vercel: {
    ".vercel/project.json": JSON.stringify({
      projectId: "prj_123",
      orgId: "team_9",
      projectName: "web",
    }),
  },
  netlify: {
    "netlify.toml": "[build]\ncommand = 'x'\n",
    ".netlify/state.json": JSON.stringify({ siteId: "site-1" }),
  },
  fly: { "fly.toml": 'app = "api"\nprimary_region = "iad"\n[build]\n' },
  cloudflare: { "wrangler.toml": 'name = "docs"\npages_build_output_dir = "dist"\n' },
};

const dest = (method: string, url: string) => ({
  destinationId: `d-${method.toLowerCase()}-${new URL(url).hostname}`,
  destinationRevision: "r1",
  method,
  url,
});
const APIS = [
  "https://api.vercel.com",
  "https://api.netlify.com",
  "https://api.fly.io",
  "https://api.cloudflare.com/client/v4",
];
/** Every provider connected for reading and writing, as the guided setup leaves it. */
export const CONNECTED = {
  destinations: APIS.flatMap((url) => [dest("GET", url), dest("POST", url)]),
};

export interface Route {
  readonly method: string;
  /** A fragment of the URL. */
  readonly match: string;
  readonly reply:
    | { status: number; body: unknown; truncated?: boolean }
    | ((body: string, url: string) => { status: number; body: unknown });
}
/** What healthy APIs answer; a test puts its own routes first. */
export const ROUTES: Route[] = [
  {
    method: "GET",
    match: "api.vercel.com/v6/deployments",
    reply: { status: 200, body: VERCEL_LIST },
  },
  {
    method: "GET",
    match: "api.vercel.com/v3/deployments/",
    reply: { status: 200, body: VERCEL_EVENTS },
  },
  { method: "POST", match: "api.vercel.com/", reply: { status: 200, body: { ok: true } } },
  {
    method: "GET",
    match: "api.netlify.com/api/v1/sites/site-1/deploys",
    reply: { status: 200, body: NETLIFY_LIST },
  },
  {
    method: "GET",
    match: "api.netlify.com/api/v1/deploys/",
    reply: { status: 200, body: NETLIFY_LOG },
  },
  { method: "POST", match: "api.netlify.com/", reply: { status: 201, body: {} } },
  {
    method: "GET",
    match: "api.cloudflare.com/client/v4/accounts?",
    reply: { status: 200, body: CLOUDFLARE_ACCOUNTS },
  },
  { method: "GET", match: "/history/logs", reply: { status: 200, body: CLOUDFLARE_LOGS } },
  {
    method: "GET",
    match: "/pages/projects/docs/deployments",
    reply: { status: 200, body: CLOUDFLARE_LIST },
  },
  { method: "POST", match: "api.cloudflare.com/", reply: { status: 200, body: { success: true } } },
  { method: "POST", match: "api.fly.io/graphql", reply: { status: 200, body: FLY_LIST } },
  {
    method: "GET",
    match: "api.fly.io/api/v1/apps/api/logs",
    reply: { status: 200, body: FLY_LOGS },
  },
];

const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

/** The shape both tools answer with, as far as the tests read it. */
export interface Out {
  readonly projects: readonly {
    provider: string;
    ok: boolean;
    error: string;
    deployments: Record<string, string>[];
  }[];
  readonly [key: string]: unknown;
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "deploy" },
} as unknown as PluginHostInstance;
export const ALL: Drawn = { badges: true, table: true, code: true };

export interface Sent {
  readonly method: string;
  readonly url: string;
  readonly body: string;
  readonly destination: string;
}
export type Settings = Record<string, unknown> | null;

/** A consumer and panel over a fake host that serves canned provider answers and records every request. */
export function app(
  root: string,
  settings: Settings = CONNECTED,
  drawn: Drawn = ALL,
  routes: Route[] = [],
) {
  const panels: Node[][] = [];
  const sent: Sent[] = [];
  const cli: string[][] = [];
  const all = [...routes, ...ROUTES];
  let revision = 0;
  let last: Record<string, unknown> = {};
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: settings };
    if (method === "host.effect.admit") {
      last = params["effect"] as Record<string, unknown>;
      return { actionId: "a", actionRevision: "r", remainingMs: params["remainingMs"] };
    }
    if (method !== "host.effect.execute") throw new Error(`Unexpected host call ${method}`);
    if (last["kind"] === "presentation.publish") {
      const view = (
        last["delivery"] as { view: { root: { children: Node[] }; requiredInteractions: string[] } }
      ).view;
      // What the host checks of a publication: a valid tree that uses exactly the interactions declared.
      const used = getPublicClientNodeInteractions(view.root as never);
      if (used === null || used.toSorted().join() !== view.requiredInteractions.toSorted().join())
        throw new Error(
          `invalid view: ${JSON.stringify(view.requiredInteractions)} vs ${JSON.stringify(used)}`,
        );
      panels.push(view.root.children);
      return { status: "completed", value: { revision: `v${panels.length}` } };
    }
    const record: Sent = {
      method: String(last["method"]),
      url: String(last["url"]),
      body: String(last["body"]),
      destination: String(last["destinationId"]),
    };
    sent.push(record);
    const route = all.find((r) => r.method === record.method && record.url.includes(r.match));
    const reply = !route
      ? { status: 404, body: { error: { message: "no such route in the fixture" } } }
      : typeof route.reply === "function"
        ? route.reply(record.body, record.url)
        : route.reply;
    return {
      status: "completed",
      value: {
        statusCode: reply.status,
        body: typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body),
        truncated: "truncated" in reply && reply.truncated === true,
      },
    };
  }) as Request;
  const host = new Host(instance, request);
  const fake: (config: unknown) => Cli = () => async (args) => {
    cli.push([...args]);
    return "ok";
  };
  const panel = new Panel(host, { registrationId: "r", revision: "v0" }, root, drawn, clock, fake);
  const consumer = new Consumer(host, panel, root, clock, fake);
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
    sent,
    cli,
    panels,
    nodes,
    call: (tool: string, input: unknown = {}) =>
      consumer.invoke("occ", scope(), tool, input as never) as Promise<Out>,
    open: (text = "") =>
      consumer.invoke("occ", scope("panel"), "deploy", { arguments: { text } } as never),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    type: (nodeId: string, text: string) => action(nodeId, { kind: "input", text }),
    choose: (nodeId: string, optionId: string) => action(nodeId, { kind: "choice", optionId }),
    node: (nodeId: string) => nodes().find((found) => found.nodeId === nodeId),
    texts: () => nodes().flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    buttons: () => nodes().flatMap((node) => (node.kind === "button" ? [node.nodeId] : [])),
    writes: () => sent.filter((s) => s.method !== "GET" && !s.url.endsWith("/graphql")),
  };
}
