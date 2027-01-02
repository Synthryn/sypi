import { isPublicClientNode } from "@synthryn/sypi/sdk/protocol";
import { getPublicClientNodeInteractions } from "../../../packages/protocol/src/public-session-nodes.ts";
import { Consumer } from "../src/consumer.ts";
import { root } from "../src/declarations.ts";
import { Host, type Request } from "../src/host.ts";
import {
  GENERAL,
  HISTORY,
  MATCHES,
  MEMBER_CHANNELS,
  OTHER,
  POSTED,
  THREAD,
  userInfo,
} from "./fixtures.ts";

type Settings = Record<string, unknown> | null;
type Params = Record<string, string>;
export interface Reply {
  readonly status?: number;
  readonly body: unknown;
  readonly headers?: Record<string, string>;
  readonly truncated?: boolean;
}
/** A network effect that did not complete (the host's outcome, not an HTTP status). */
export interface Failure {
  readonly failure: "failed" | "unknown" | "refused";
}
export type Route = Reply | Failure | ((params: Params) => Reply | Failure);
export interface Sent {
  readonly method: string;
  readonly destination: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  /** The form fields, without the token. */
  readonly params: Params;
  readonly body: string;
}

export const ENDPOINT = "https://slack.test/api";
export const POST = { destinationId: "slack-post", destinationRevision: "r1" };
export const SETTINGS = {
  destinations: [{ ...POST, method: "POST", url: "https://slack.test/api" }],
  endpoint: ENDPOINT,
};
export const TOKEN = "xoxb-123-456-fixturetoken";
const ok = (body: Record<string, unknown>): Reply => ({ body: { ok: true, ...body } });
/** What a healthy Slack answers; a test puts its own routes over these by method name. */
export const ROUTES: Record<string, Route> = {
  "users.conversations": ok({
    channels: MEMBER_CHANNELS,
    response_metadata: { next_cursor: "" },
  }),
  "conversations.list": ok({ channels: [...MEMBER_CHANNELS, OTHER] }),
  "conversations.info": (p) =>
    ok({ channel: [...MEMBER_CHANNELS, OTHER].find((c) => c.id === p["channel"]) ?? GENERAL }),
  "conversations.history": ok({ messages: HISTORY, has_more: false }),
  "conversations.replies": ok({ messages: THREAD, has_more: false }),
  "users.info": (p) => ({ body: userInfo(p["user"] ?? "") }),
  "search.messages": ok({ messages: { total: 2, matches: MATCHES } }),
  "chat.postMessage": ok({ channel: POSTED.channel, ts: POSTED.ts, message: POSTED.message }),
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
  children?: Node[];
}
const flatten = (node: Node): string[] => [
  ...(node.text === undefined ? [] : [node.text]),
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
  /** The stored token; null means none was entered. */
  token?: string | null;
  /** Pause before the host executes a network request, so a test can interleave a press. */
  gate?: () => Promise<void>;
}
/** A host that serves canned Slack answers and records every effect the plugin asks for. */
export function createHarness(options: HarnessOptions = {}) {
  const sent: Sent[] = [];
  const panels: { root: Node; required: string[] }[] = [];
  const routes = { ...ROUTES, ...options.routes };
  const pending = new Map<string, Record<string, unknown>>();
  let secretReads = 0;
  let serial = 0;
  let refusing = false;
  const token = options.token === undefined ? TOKEN : options.token;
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
    if (effect["kind"] === "secret.read") {
      secretReads++;
      if (effect["secretId"] !== "token" || effect["name"] !== "")
        throw new Error("not the declared secret");
      return { status: "completed", value: { secret: token } };
    }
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
    // The host refuses these from a package, and refuses a body over 16 KiB.
    if (Object.keys(headers).some((name) => /^(authorization|cookie|x-api-key)$/iu.test(name)))
      throw new Error("the host refuses an Authorization header from a package");
    if (body.length > 16384) throw new Error("the host takes a body of 16 KiB");
    if (effect["method"] !== "POST")
      throw new Error(`Slack is only ever POSTed: ${String(effect["method"])}`);
    const form = new URLSearchParams(body);
    const url = String(effect["url"]);
    const call = url.slice(ENDPOINT.length + 1);
    if (call === "apps.connections.open") {
      // Socket Mode refuses a token in the form: the host signs it from a credentialed destination.
      if (form.has("token")) throw new Error("the app-level token must not travel in the form");
      if (effect["destinationId"] !== "slack-socket")
        throw new Error("the socket call needs its own credentialed destination");
    } else if (form.get("token") !== token)
      throw new Error("the token must travel as a form field");
    form.delete("token");
    const fields = Object.fromEntries(form);
    sent.push({
      method: call,
      destination: String(effect["destinationId"]),
      url,
      headers,
      params: fields,
      body,
    });
    const found = routes[call];
    const answer =
      found === undefined
        ? { status: 404, body: "no such route" }
        : typeof found === "function"
          ? found(fields)
          : found;
    if ("failure" in answer)
      return answer.failure === "refused"
        ? { status: "refused", effects: "none", reason: "declined" }
        : { status: answer.failure, effects: "unknown", reason: "connection reset" };
    return {
      status: "completed",
      value: {
        statusCode: answer.status ?? 200,
        body: typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body),
        contentType: "application/json",
        truncated: answer.truncated === true,
        headers: answer.headers ?? {},
      },
    };
  };
  const instance = {
    instanceId: "i",
    profileId: "p",
    generation: "g1",
    package: { id: "slack" },
  } as never;
  const hostHelper = new Host(instance, host as unknown as Request);
  const consumer = new Consumer(hostHelper, { registrationId: "view", revision: "rev-0" });
  const latest = () => panels.at(-1)?.root ?? { kind: "text", nodeId: "x", text: "" };
  return {
    consumer,
    host: hostHelper,
    sent,
    panels,
    /** The host refuses the next publication, as it does one it cannot take. */
    refuseNextPanel() {
      refusing = true;
    },
    secretReads: () => secretReads,
    invoke: (handler: string, input: unknown, remainingMs?: number) =>
      consumer.invoke("occ", scope, handler, input as never, remainingMs),
    command: (text?: string) =>
      consumer.invoke("occ", scope, "slack", {
        arguments: text === undefined ? null : { text },
      }),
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
    /** The calls of one Web API method. */
    calls: (method: string) => sent.filter((entry) => entry.method === method),
  };
}
export type Harness = ReturnType<typeof createHarness>;

/** The registered placeholder must itself be a tree the host accepts. */
export const placeholderValid = () => isPublicClientNode(root);
