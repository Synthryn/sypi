import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { buildSchema, graphql } from "graphql";
import { isPublicClientNode } from "sypi/sdk/protocol";
import type { PluginHostInstance, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { Consumer } from "../src/consumer.ts";
import { History } from "../src/history.ts";
import { Host, type Request } from "../src/host.ts";
import { Library } from "../src/library.ts";
import type { Node } from "../src/nodes.ts";
import { Publisher } from "../src/publish.ts";
import { Service } from "../src/service.ts";
import type { Result } from "../src/tools.ts";

export const SDL = readFileSync(join(import.meta.dirname, "fixtures", "schema.graphql"), "utf8");

const boxes: string[] = [];
const closers: (() => Promise<void>)[] = [];
export async function cleanup() {
  boxes.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
  await Promise.all(closers.splice(0).map((close) => close()));
}
/** A throwaway workspace holding the given files. */
export function workspace(files: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-graphql-")));
  boxes.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

export interface Seen {
  readonly query: string;
  readonly variables: unknown;
  readonly operationName: unknown;
  readonly headers: Record<string, string | string[] | undefined>;
}
const USERS = [
  { id: "1", name: "Ada", email: "ada@example.org", role: "ADMIN", posts: [] },
  { id: "2", name: "Grace", email: null, role: "MEMBER", posts: [] },
  { id: "3", name: "Linus", email: "linus@example.org", role: "MEMBER", posts: [] },
];

/** A GraphQL endpoint that really executes the fixture schema; every request is kept in `seen`. */
export async function endpoint(options: { introspection?: boolean } = {}) {
  const schema = buildSchema(SDL);
  const seen: Seen[] = [];
  const root = {
    user: ({ id }: { id: string }) => USERS.find((user) => user.id === id) ?? null,
    users: ({ first, role }: { first: number; role?: string }) =>
      USERS.filter((user) => role === undefined || user.role === role).slice(0, first),
    createUser: ({ input }: { input: { name: string; role?: string } }) => ({
      id: "9",
      role: "MEMBER",
      email: null,
      posts: [],
      ...input,
    }),
  };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString()));
    req.on("end", () => {
      const body = JSON.parse(raw) as {
        query: string;
        variables?: unknown;
        operationName?: string;
      };
      seen.push({
        query: body.query,
        variables: body.variables,
        operationName: body.operationName,
        headers: req.headers,
      });
      const introspecting = body.query.includes("__schema") || body.query.includes("__type");
      const run =
        introspecting && options.introspection === false
          ? Promise.resolve({ errors: [{ message: "introspection is disabled" }] })
          : graphql({
              schema,
              source: body.query,
              rootValue: root,
              variableValues: body.variables as Record<string, unknown> | undefined,
              operationName: body.operationName ?? null,
            });
      void run.then((result) =>
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result)),
      );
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
  return { url: `http://127.0.0.1:${address.port}/graphql`, seen };
}

/** What the host does for a network effect: refuses what core refuses, otherwise really sends it and caps the body. */
function network(effect: Record<string, unknown>, cap: number): Promise<unknown> {
  const headers = effect["headers"] as Record<string, string>;
  if (Object.keys(headers).some((name) => /^(authorization|cookie|x-api-key)$/iu.test(name)))
    return Promise.resolve({ status: "refused", effects: "none", reason: "not-authorized" });
  return new Promise((resolve) => {
    const req = httpRequest(
      new URL(effect["url"] as string),
      { method: effect["method"] as string, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const all = Buffer.concat(chunks);
          resolve({
            status: "completed",
            value: {
              statusCode: res.statusCode,
              body: all.subarray(0, cap).toString("utf8"),
              truncated: all.length > cap,
            },
          });
        });
      },
    );
    req.on("error", (error) =>
      resolve({ status: "failed", effects: "none", reason: String(error) }),
    );
    req.end(effect["body"] as string);
  });
}

const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "graphql" },
} as unknown as PluginHostInstance;

/** The settings that cover a GraphQL endpoint at `url` with a POST destination. */
export const settings = (url: string, extra: Record<string, unknown> = {}) => ({
  destinations: [{ destinationId: "gql-post", destinationRevision: "rev", method: "POST", url }],
  ...extra,
});

interface Options {
  drawn?: boolean;
  /** The host's cap on an answer's body. */
  cap?: number;
  now?: () => number;
}

export const flat = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...(node.kind === "group" ? flat(node.children) : [])]);

/** A consumer over a fake host: settings come from `config`; network effects really go out. */
export function app(root: string, config: unknown = null, options: Options = {}) {
  let current = config;
  let revision = 0;
  const panels: { children: Node[]; fallback: string }[] = [];
  const effects: { kind: string; [key: string]: unknown }[] = [];
  let admitted: Record<string, unknown> = {};
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: `rev-${revision}`, configuration: current };
    if (method === "host.effect.admit") {
      const effect = params["effect"] as {
        kind: string;
        delivery?: { view: { root: Node & { children: Node[] }; fallback: { text: string } } };
      };
      effects.push(effect);
      admitted = effect;
      const view = effect.delivery?.view;
      if (view && !isPublicClientNode(view.root))
        throw new Error(
          `The host would refuse this tree: ${JSON.stringify(view.root).slice(0, 400)}`,
        );
      if (view) panels.push({ children: view.root.children, fallback: view.fallback.text });
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (method === "host.effect.execute")
      return admitted["kind"] === "network.request"
        ? network(admitted, options.cap ?? 16384)
        : { status: "completed", value: { revision: "v2" } };
    throw new Error(`Unexpected host call ${method}`);
  }) as Request;
  const host = new Host(instance, request);
  const data = join(root, ".data");
  const consumer = new Consumer(
    new Service(host, new Library(root, data, options.now), new History(data)),
    new Publisher(
      host,
      { registrationId: "r", revision: "v1" },
      options.drawn === false
        ? { badges: false, table: false, code: false }
        : { badges: true, table: true, code: true },
    ),
  );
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
    effects,
    panels,
    networkCalls: () => effects.filter((effect) => effect.kind === "network.request"),
    call: (tool: string, input: unknown = {}) =>
      consumer.invoke("occ", scope(), tool, input as never) as unknown as Promise<Result>,
    command: (text = "") => consumer.command("occ", scope("panel"), text),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    type: (nodeId: string, text: string) => action(nodeId, { kind: "input", text }),
    pick: (nodeId: string, optionId: string) => action(nodeId, { kind: "choice", optionId }),
    nodes: () => flat(latest()),
    texts: () => flat(latest()).flatMap((node) => (node.kind === "text" ? [node.text] : [])),
    buttons: () => flat(latest()).flatMap((node) => (node.kind === "button" ? [node.nodeId] : [])),
    tableRows: (id?: string) =>
      flat(latest()).flatMap((node) =>
        node.kind === "table" && (id === undefined || node.nodeId === id) ? node.rows : [],
      ),
    code: () => flat(latest()).flatMap((node) => (node.kind === "code" ? [node.text] : [])),
    options: (id: string) =>
      flat(latest()).flatMap((node) =>
        node.kind === "choice" && node.nodeId === id ? node.options : [],
      ),
    selected: (id: string) =>
      flat(latest()).flatMap((node) =>
        node.kind === "choice" && node.nodeId === id ? [node.selectedId] : [],
      )[0],
    input: (id: string) =>
      flat(latest()).flatMap((node) =>
        node.kind === "input" && node.nodeId === id ? [node.value] : [],
      )[0],
    rows: (id: string) =>
      flat(latest()).flatMap((node) =>
        node.kind === "input" && node.nodeId === id && node.multiline ? [node.rows] : [],
      )[0],
    setConfig: (next: unknown) => {
      current = next;
      revision++;
    },
  };
}
