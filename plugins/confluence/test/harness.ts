import {
  getPublicClientNodeInteractions,
  isPublicClientNode,
} from "../../../packages/protocol/src/public-session-nodes.ts";
import { portableContributionMode } from "../../../packages/protocol/src/plugin-contribution-contract.ts";
import { captureContributionDelivery } from "../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import type { Drawn } from "../src/panel.ts";
import { SITE, createServer } from "./fixtures.ts";

type Settings = Record<string, unknown> | null;
export interface Reply {
  readonly status: number;
  readonly body: unknown;
  readonly truncated?: boolean;
  readonly withheld?: string;
}
export interface Route {
  readonly method: string;
  /** A fragment of the request path (with its query) this route answers. */
  readonly match: string | RegExp;
  readonly reply: Reply | ((body: Record<string, unknown>, path: string) => Reply);
}
export interface Sent {
  readonly method: string;
  readonly destination: string;
  readonly url: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown>;
}
export const BASE = SITE;
export const SETTINGS = {
  destinations: (["GET", "POST", "PUT"] as const).map((method) => ({
    destinationId: `confluence-${method.toLowerCase()}`,
    destinationRevision: "r1",
    method,
    url: `${BASE}/`,
  })),
};

export const scope = {
  runtimeId: "rt",
  historyId: "h",
  sessionId: "s",
  profileId: "p",
  runId: "run-1",
  operationId: "op-1",
  generation: "g1",
  configRevision: "c1",
};

export interface Node {
  kind: string;
  nodeId: string;
  text?: string;
  label?: string;
  value?: string;
  language?: string;
  items?: { label: string; tone: string }[];
  columns?: { label: string }[];
  rows?: string[][] | number;
  children?: Node[];
}
const flatten = (node: Node): string[] => [
  ...(node.text === undefined ? [] : [node.text]),
  ...(node.kind === "group" || node.kind === "button" || node.kind === "input"
    ? [node.label ?? ""]
    : []),
  ...(node.kind === "input" ? [`value=${node.value ?? ""}`] : []),
  ...(node.items ?? []).map((item) => `[${item.tone}:${item.label}]`),
  ...(node.columns ? [`columns ${node.columns.map((column) => column.label).join("|")}`] : []),
  ...(Array.isArray(node.rows) ? node.rows : []).map((cells) => `row ${cells.join("|")}`),
  ...(node.children ?? []).flatMap(flatten),
];
const ids = (node: Node): string[] => [node.nodeId, ...(node.children ?? []).flatMap(ids)];
const find = (node: Node, kind: string): Node[] => [
  ...(node.kind === kind ? [node] : []),
  ...(node.children ?? []).flatMap((child) => find(child, kind)),
];

export interface HarnessOptions {
  settings?: Settings;
  routes?: Route[];
  drawn?: Drawn;
  /** Pause before the host executes a network request, so a test can interleave a press. */
  gate?: () => Promise<void>;
}
/** A host that serves Confluence answers (the fixtures' server, after any routes a test adds) and records every effect the plugin asks for. */
export function createHarness(options: HarnessOptions = {}) {
  const sent: Sent[] = [];
  const panels: { root: Node; required: string[]; bytes: number }[] = [];
  const routes = options.routes ?? [];
  const server = createServer();
  const pending = new Map<string, Record<string, unknown>>();
  let serial = 0;
  let refusing = false;
  const host = async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return {
        ...params,
        configRevision: scope.configRevision,
        configuration: options.settings === undefined ? SETTINGS : options.settings,
      };
    if (method === "host.effect.admit") {
      const { kind } = params["effect"] as { kind?: unknown };
      if (refusing && kind === "presentation.publish") {
        refusing = false;
        throw new Error("Host frame refused before sending");
      }
      const actionId = `a${++serial}`;
      pending.set(actionId, params["effect"] as Record<string, unknown>);
      return { actionId, actionRevision: "ar", remainingMs: 5000 };
    }
    if (method !== "host.effect.execute") throw new Error(`unexpected ${method}`);
    const effect = pending.get(String(params["actionId"])) ?? {};
    if (effect["kind"] === "presentation.publish") {
      const { view } = effect["delivery"] as {
        view: { root: Node; requiredInteractions: string[]; scope: { viewId: string } };
      };
      // What the host checks of a publication: a valid tree that uses exactly the interactions declared.
      if (!isPublicClientNode(view.root)) throw new Error("invalid view tree");
      const used = getPublicClientNodeInteractions(view.root) ?? [];
      if (used.toSorted().join() !== view.requiredInteractions.toSorted().join())
        throw new Error(
          `invalid view: ${JSON.stringify(view.requiredInteractions)} vs ${JSON.stringify(used)}`,
        );
      // The host's own check of a delivery, before the checks that make this package's limits visible.
      if (captureContributionDelivery(effect["delivery"], portableContributionMode) === undefined)
        throw new Error("the host refuses this delivery");
      const size = Buffer.byteLength(JSON.stringify(view.root));
      if (size > 16384) throw new Error(`view of ${size} bytes`);
      panels.push({ root: view.root, required: view.requiredInteractions, bytes: size });
      return { status: "completed", value: { revision: `rev-${panels.length}` } };
    }
    await options.gate?.();
    const path = String(effect["url"]).slice(BASE.length);
    const headers = effect["headers"] as Record<string, string>;
    // The host refuses a package that sets credentials itself; the token is the destination's.
    if (Object.keys(headers).some((name) => /^authorization$/iu.test(name)))
      throw new Error("a package may not set Authorization");
    const destination = SETTINGS.destinations.find(
      (entry) => entry.destinationId === effect["destinationId"],
    );
    if (
      !destination ||
      destination.method !== effect["method"] ||
      !String(effect["url"]).startsWith(destination.url)
    )
      throw new Error("destination does not cover this request");
    if (String(effect["body"]).length > 16384) throw new Error("request body over 16 KiB");
    const request: Sent = {
      method: String(effect["method"]),
      destination: String(effect["destinationId"]),
      url: String(effect["url"]),
      path,
      headers,
      body: effect["body"] === "" ? {} : JSON.parse(String(effect["body"])),
    };
    sent.push(request);
    const route = routes.find(
      (entry) =>
        entry.method === request.method &&
        (typeof entry.match === "string" ? path.startsWith(entry.match) : entry.match.test(path)),
    );
    const reply: Reply = !route
      ? (([status, body]) => ({ status, body }))(server.serve(request.method, path, request.body))
      : typeof route.reply === "function"
        ? route.reply(request.body, path)
        : route.reply;
    return {
      status: "completed",
      value: {
        statusCode: reply.status,
        body: typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body),
        contentType: "application/json",
        truncated: reply.truncated === true,
        ...(reply.withheld ? { bodyWithheld: reply.withheld } : {}),
      },
    };
  };
  const instance = {
    instanceId: "i",
    profileId: "p",
    generation: "g1",
    package: { id: "confluence" },
  } as never;
  const consumer = new Consumer(
    new Host(instance, host as unknown as Request),
    { registrationId: "view", revision: "rev-0" },
    options.drawn ?? { badges: true, code: true, table: true },
  );
  const latest = () => panels.at(-1)?.root ?? { kind: "text", nodeId: "x", text: "" };
  const action = (nodeId: string, value: unknown) =>
    consumer.action({
      instanceId: "i",
      invocationId: "inv",
      occurrenceId: "occ-action",
      scope,
      nodeId,
      value,
    } as never);
  return {
    consumer,
    sent,
    panels,
    /** The host refuses the next publication, as it does one it cannot take. */
    refuseNextPanel() {
      refusing = true;
    },
    invoke: (handler: string, input: unknown, remainingMs?: number) =>
      consumer.invoke("occ", scope, handler, input as never, remainingMs),
    command: (text?: string) =>
      consumer.invoke("occ", scope, "confluence", {
        arguments: text === undefined ? null : { text },
      }),
    press: (nodeId: string) => action(nodeId, { kind: "press" }),
    type: (nodeId: string, typed: string) => action(nodeId, { kind: "input", text: typed }),
    /** The text of the latest panel, one line per node, runs of spaces collapsed. */
    panel: () => flatten(latest()).join("\n").replaceAll(/ {2,}/gu, " "),
    panelIds: () => ids(latest()),
    panelNodes: (kind: string) => find(latest(), kind),
    writes: () => sent.filter((entry) => entry.method !== "GET"),
    server,
  };
}
