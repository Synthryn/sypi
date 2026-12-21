import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import type { Node } from "../src/panel.ts";
import { Runner } from "../src/runner.ts";
import { Panel } from "../src/session.ts";
import { Store } from "../src/store.ts";

export interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}
type Handler = (request: Seen, response: ServerResponse) => void;

const boxes: string[] = [];
const closers: (() => Promise<void>)[] = [];
export async function cleanup() {
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
  await Promise.all(closers.splice(0).map((close) => close()));
}
export function folder(files: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-http-client-")));
  boxes.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** A local API: `handler` answers each request, every request is kept in `seen`. */
export async function api(handler: Handler) {
  const seen: Seen[] = [];
  const server = createServer((req: IncomingMessage, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      const entry = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
      seen.push(entry);
      handler(entry, res);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(
    () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  return { base: `http://127.0.0.1:${address.port}/`, seen };
}

export const json = (
  res: ServerResponse,
  status: number,
  value: unknown,
  headers: Record<string, string> = {},
) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(value));
};

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "http-client" },
} as unknown as PluginHostInstance;

/** What the host does for a network effect: refuses what core refuses, otherwise really sends it and caps the body. */
function network(effect: Record<string, unknown>, cap: number): Promise<unknown> {
  let settled = false;
  const headers = effect["headers"] as Record<string, string>;
  if (Object.keys(headers).some((name) => /^(authorization|cookie|x-api-key)$/iu.test(name)))
    return Promise.resolve({ status: "refused", effects: "none", reason: "not-authorized" });
  const url = new URL(effect["url"] as string);
  const body = effect["body"] as string;
  return new Promise((resolve) => {
    const done = (value: unknown) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const req = httpRequest(url, { method: effect["method"] as string, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const all = Buffer.concat(chunks);
        const reported: Record<string, string> = {};
        for (const [name, value] of Object.entries(res.headers))
          if (name !== "set-cookie" && value !== undefined) reported[name] = String(value);
        const redirect =
          effect["method"] === "GET" && (res.statusCode ?? 0) >= 300 && (res.statusCode ?? 0) < 400;
        done({
          status: "completed",
          value: {
            statusCode: res.statusCode,
            body: redirect ? "" : all.subarray(0, cap).toString("utf8"),
            headers: reported,
            truncated: all.length > cap,
            ...(redirect
              ? { bodyWithheld: "redirect refused; new destination consent required" }
              : {}),
          },
        });
      });
    });
    req.on("error", (error) => done({ status: "failed", effects: "none", reason: String(error) }));
    req.end(body);
  });
}

/** A consumer and panel over a fake host: settings come from `config`, network effects really go out. */
export function app(
  root: string,
  config: unknown = null,
  cap = 16384,
  /** The secrets the person entered in Settings, by `environment.NAME`. */
  secrets: Record<string, string> = {},
) {
  const panels: { children: Node[]; fallback: string }[] = [];
  const admitted: Record<string, unknown>[] = [];
  let revision = 0;
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: config };
    if (method === "host.effect.admit") {
      admitted.push(params);
      const effect = params["effect"] as { kind: string; delivery?: { view: never } };
      if (effect.kind === "presentation.publish") {
        const view = effect.delivery?.view as unknown as {
          root: { children: Node[] };
          fallback: { text: string };
        };
        panels.push({ children: view.root.children, fallback: view.fallback.text });
      }
      return {
        actionId: `a${admitted.length}`,
        actionRevision: "r",
        remainingMs: params["remainingMs"],
      };
    }
    if (method === "host.effect.execute") {
      const effect = admitted.at(-1)?.["effect"] as Record<string, unknown>;
      if (effect["kind"] === "secret.read")
        return {
          status: "completed",
          value: { secret: secrets[effect["name"] as string] ?? null },
        };
      return effect["kind"] === "network.request"
        ? network(effect, cap)
        : { status: "completed", value: { revision: "v2" } };
    }
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const host = new Host(instance, request);
  const store = new Store(join(root, "data"));
  const runner = new Runner(host, store);
  const panel = new Panel(host, store, runner, { registrationId: "r", revision: "v1" }, root);
  const consumer = new Consumer(host, store, runner, panel, root);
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
  const latest = () => panels.at(-1)?.children ?? [];
  return {
    store,
    panels,
    admitted,
    call: (tool: string, input: unknown) =>
      consumer.invoke("occ", scope(), tool, input as never) as Promise<Record<string, unknown>>,
    open: (text = "") => consumer.invoke("occ", scope("panel"), "http", { arguments: { text } }),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    type: (nodeId: string, text: string) => action(nodeId, { kind: "input", text }),
    choose: (nodeId: string, optionId: string) => action(nodeId, { kind: "choice", optionId }),
    nodes: () => flat(latest()),
    texts: () => flat(latest()).flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    buttons: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node.nodeId] : [])),
    nextConfig: (next: unknown) => {
      config = next;
      revision++;
    },
  };
}

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

/** The settings that cover every method of an API at `base`. */
export const settings = (base: string, extra: Record<string, unknown> = {}) => ({
  destinations: ["GET", "POST", "PUT", "PATCH", "DELETE"].map((method) => ({
    destinationId: `api-${method.toLowerCase()}`,
    destinationRevision: "rev",
    method,
    url: base,
  })),
  ...extra,
});
