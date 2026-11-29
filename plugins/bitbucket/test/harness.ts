import { isPublicClientNode } from "sypi/sdk/protocol";
import { getPublicClientNodeInteractions } from "../../../packages/protocol/src/public-session-contract.ts";
import { Consumer } from "../src/consumer.ts";
import { root } from "../src/declarations.ts";
import { Host, type Request } from "../src/host.ts";
import {
  API,
  COMMENT_POSTED,
  COMMENTS,
  DIFFSTAT,
  ENCODED,
  GREEN,
  MERGED,
  page,
  PASSED,
  PIPELINES,
  PR,
  PR_DECLINED,
  PR_DRAFT,
  PR_MERGED,
  REPO,
  REPOS,
  RERUN,
  STATUSES,
  STEPS,
} from "./fixtures.ts";

type Settings = Record<string, unknown> | null;
export interface Reply {
  readonly status?: number;
  readonly body: unknown;
  readonly headers?: Record<string, string>;
  readonly truncated?: boolean;
  /** The host withheld the body (a credentialed destination that does not return it). */
  readonly withheld?: string;
}
/** A network effect that did not complete (the host's outcome, not an HTTP status). */
export interface Failure {
  readonly failure: "failed" | "unknown" | "refused";
}
/** What a route sees of the request: the query's fields and the JSON body. */
export interface Asked {
  readonly query: URLSearchParams;
  readonly body: Record<string, unknown>;
}
export type Route = Reply | Failure | ((asked: Asked) => Reply | Failure);
export interface Sent {
  /** "GET /repositories/acme/web/pullrequests", without the query. */
  readonly call: string;
  readonly destination: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly query: URLSearchParams;
  readonly body: Record<string, unknown>;
}

export const ENDPOINT = API;
const dest = (method: string) => ({
  destinationId: `bitbucket-${method.toLowerCase()}`,
  destinationRevision: "r1",
  method,
  // The guided setup's destinations sit at the address's folder.
  url: `${ENDPOINT}/`,
});
export const SETTINGS = {
  destinations: [dest("GET"), dest("POST"), dest("DELETE")],
  baseUrl: ENDPOINT,
};
/** The repository's route. */
export const P = `/repositories/${REPO}`;
const PRS = `${P}/pullrequests`;
/** What a healthy Bitbucket answers; a test puts its own routes over these by "METHOD /path" (no query). */
export const ROUTES: Record<string, Route> = {
  "GET /repositories/acme": { body: page(REPOS) },
  [`GET ${PRS}`]: ({ query }) => ({
    body: page(
      { MERGED: [PR_MERGED], DECLINED: [PR_DECLINED] }[query.get("state") ?? ""] ?? [PR, PR_DRAFT],
    ),
  }),
  [`GET ${PRS}/12`]: { body: PR },
  [`GET ${PRS}/12/diffstat`]: { body: page(DIFFSTAT) },
  [`GET ${PRS}/12/comments`]: { body: page(COMMENTS) },
  [`GET ${PRS}/12/statuses`]: { body: page(STATUSES) },
  [`GET ${PRS}/13/statuses`]: { body: page([]) },
  [`GET ${PRS}/9/statuses`]: { body: page(PASSED) },
  [`GET ${PRS}/8/statuses`]: { body: page([]) },
  [`POST ${PRS}/12/approve`]: { status: 200, body: { approved: true } },
  [`DELETE ${PRS}/12/approve`]: { status: 204, body: "" },
  [`POST ${PRS}/12/comments`]: { status: 201, body: COMMENT_POSTED },
  [`POST ${PRS}/12/merge`]: { status: 200, body: MERGED },
  [`GET ${P}/pipelines/`]: { body: page(PIPELINES) },
  [`GET ${P}/pipelines/${ENCODED}/steps/`]: { body: page(STEPS) },
  [`GET ${P}/pipelines/${encodeURIComponent(GREEN.uuid)}/steps/`]: { body: page([]) },
  [`POST ${P}/pipelines/`]: { status: 201, body: RERUN },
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
  icon?: string;
  items?: { label: string }[];
  value?: string;
  children?: Node[];
}
const flatten = (node: Node): string[] => [
  ...(node.text === undefined ? [] : [node.text]),
  ...(node.items ?? []).map((item) => item.label),
  ...(node.kind === "group" || node.kind === "button" || node.kind === "input"
    ? [node.label ?? ""]
    : []),
  ...(node.children ?? []).flatMap(flatten),
];
const all = (node: Node): Node[] => [node, ...(node.children ?? []).flatMap(all)];
/** The host takes a view of 16 KiB. */
const VIEW_BYTES = 16 * 1024;

export interface HarnessOptions {
  settings?: Settings;
  routes?: Record<string, Route>;
  /** Pause before the host executes a network request, so a test can interleave a press. */
  gate?: () => Promise<void>;
  /** The checkout the package runs in (its origin remote names the default project). */
  workspace?: string;
  /** Whether the client draws badges (default yes). */
  badges?: boolean;
}
/** A host that serves canned Bitbucket answers and records every effect the plugin asks for. */
export function createHarness(options: HarnessOptions = {}) {
  const sent: Sent[] = [];
  const panels: { root: Node; required: string[] }[] = [];
  const routes = { ...ROUTES, ...options.routes };
  const pending = new Map<string, Record<string, unknown>>();
  let serial = 0;
  const host = async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return {
        ...params,
        configRevision: scope.configRevision,
        configuration: options.settings === undefined ? SETTINGS : options.settings,
      };
    if (method === "host.effect.admit") {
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
      // What the host checks of a publication: a valid tree that uses exactly the interactions declared, in 16 KiB.
      if (!isPublicClientNode(view.root))
        throw new Error(
          `the host would refuse this tree: ${JSON.stringify(view.root).slice(0, 400)}`,
        );
      const used = getPublicClientNodeInteractions(view.root);
      if (used === null || used.toSorted().join() !== view.requiredInteractions.toSorted().join())
        throw new Error(
          `invalid view: ${JSON.stringify(view.requiredInteractions)} vs ${JSON.stringify(used)}`,
        );
      const ids = all(view.root).map((node) => node.nodeId);
      if (new Set(ids).size !== ids.length)
        throw new Error(`duplicate node ids: ${ids.join(", ")}`);
      if (ids.length > 128) throw new Error(`${ids.length} nodes; the host takes 128`);
      const bytes = Buffer.byteLength(JSON.stringify(view));
      if (bytes > VIEW_BYTES)
        throw new Error(`the view is ${bytes} bytes; the host takes ${VIEW_BYTES}`);
      panels.push({ root: view.root, required: view.requiredInteractions });
      return { status: "completed", value: { revision: `rev-${panels.length}` } };
    }
    if (effect["kind"] !== "network.request")
      throw new Error(`unexpected effect ${String(effect["kind"])}`);
    await options.gate?.();
    const headers = effect["headers"] as Record<string, string>;
    const body = String(effect["body"]);
    // The host refuses these from a package (it adds Authorization itself), and refuses a body over 16 KiB.
    if (Object.keys(headers).some((name) => /^(authorization|cookie|x-api-key)$/iu.test(name)))
      throw new Error("the host refuses an Authorization header from a package");
    if (body.length > 16384) throw new Error("the host takes a body of 16 KiB");
    const verb = String(effect["method"]);
    if (verb === "GET" && body !== "") throw new Error("a GET has no body");
    const url = new URL(String(effect["url"]));
    // The host refuses an encoded backslash, a dot segment and double encoding in a folder destination's path.
    if (/%5c|%25|\/\.\.?(\/|$)|%2f\.\.?(%2f|\/|$)/iu.test(url.pathname))
      throw new Error(`the host refuses ${url.pathname}`);
    const call = `${verb} ${url.pathname.slice(new URL(ENDPOINT).pathname.length)}`;
    // The host sends a request only through a destination of its own method that covers the URL.
    const granted = (
      (options.settings ?? SETTINGS).destinations as {
        destinationId: string;
        method: string;
        url: string;
      }[]
    ).find((entry) => entry.destinationId === effect["destinationId"]);
    if (!granted || granted.method !== verb || !url.href.startsWith(granted.url))
      throw new Error(`the destination does not cover ${verb} ${url.href}`);
    const asked: Asked = {
      query: url.searchParams,
      body: body === "" ? {} : (JSON.parse(body) as Record<string, unknown>),
    };
    sent.push({
      call,
      destination: String(effect["destinationId"]),
      url: url.href,
      headers,
      query: asked.query,
      body: asked.body,
    });
    const found = routes[call];
    const answer =
      found === undefined
        ? { status: 404, body: { message: "404 Not Found" } }
        : typeof found === "function"
          ? found(asked)
          : found;
    if ("failure" in answer)
      return answer.failure === "refused"
        ? { status: "refused", effects: "none", reason: "declined" }
        : { status: answer.failure, effects: "unknown", reason: "connection reset" };
    return {
      status: "completed",
      value: {
        statusCode: answer.status ?? 200,
        body: answer.withheld
          ? ""
          : typeof answer.body === "string"
            ? answer.body
            : JSON.stringify(answer.body),
        contentType: "application/json",
        truncated: answer.truncated === true,
        headers: answer.headers ?? {},
        ...(answer.withheld ? { bodyWithheld: answer.withheld } : {}),
      },
    };
  };
  const instance = {
    instanceId: "i",
    profileId: "p",
    generation: "g1",
    package: { id: "bitbucket" },
  } as never;
  const hostHelper = new Host(instance, host as unknown as Request);
  const consumer = new Consumer(
    hostHelper,
    { registrationId: "view", revision: "rev-0" },
    { badges: options.badges ?? true },
    { workspace: options.workspace ?? "/nonexistent-bitbucket-workspace" },
  );
  const latest = () => panels.at(-1)?.root ?? { kind: "text", nodeId: "x", text: "" };
  return {
    consumer,
    sent,
    panels,
    invoke: (handler: string, input: unknown, remainingMs?: number) =>
      consumer.invoke("occ", scope, handler, input as never, remainingMs),
    command: (text?: string) =>
      consumer.invoke("occ", scope, "bitbucket", {
        arguments: text === undefined ? null : { text },
      } as never),
    press: (nodeId: string) =>
      consumer.action({
        instanceId: "i",
        invocationId: "inv",
        occurrenceId: "occ-action",
        scope,
        nodeId,
        value: { kind: "press" },
      } as never),
    type: (nodeId: string, text: string) =>
      consumer.action({
        instanceId: "i",
        invocationId: "inv",
        occurrenceId: "occ-action",
        scope,
        nodeId,
        value: { kind: "input", text },
      } as never),
    /** The text of the latest panel, one line per node, runs of spaces collapsed. */
    panel: () => flatten(latest()).join("\n").replaceAll(/ {2,}/gu, " "),
    nodes: () => all(latest()),
    panelIds: () => all(latest()).map((node) => node.nodeId),
    /** The requests of one call, "METHOD /path". */
    calls: (call: string) => sent.filter((entry) => entry.call === call),
  };
}
export type Harness = ReturnType<typeof createHarness>;

/** The registered placeholder must itself be a tree the host accepts. */
export const placeholderValid = () => isPublicClientNode(root);
