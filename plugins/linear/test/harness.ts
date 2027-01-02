import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPublicClientNodeInteractions } from "../../../packages/protocol/src/public-session-nodes.ts";
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import { Hooks } from "../src/hooks.ts";
import { Links } from "../src/links.ts";
import { Status } from "../src/status.ts";
import {
  ASSIGNED,
  CYCLES,
  DETAIL,
  ISSUES,
  ISSUE_LIST,
  LABELS,
  MEMBERS,
  ME,
  PROJECTS,
  STATE_LIST,
  TEAMS,
  connection,
} from "./fixtures.ts";

type Settings = Record<string, unknown> | null;
export interface Reply {
  readonly status: number;
  readonly body: unknown;
  readonly truncated?: boolean;
  readonly withheld?: string;
}
type Variables = Record<string, unknown>;
export interface Route {
  /** A fragment of the GraphQL document this route answers. */
  readonly match: string;
  readonly reply: Reply | ((variables: Variables, query: string) => Reply);
}
export interface Sent {
  readonly destination: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly query: string;
  readonly variables: Variables;
}
const data = (value: unknown): Reply => ({ status: 200, body: { data: value } });

export const ENDPOINT = "https://api.linear.test/graphql";
export const POST = { destinationId: "linear-post", destinationRevision: "r1" };
export const SETTINGS = {
  destinations: [{ ...POST, method: "POST", url: "https://api.linear.test/" }],
  endpoint: ENDPOINT,
};
const byId = (variables: Variables) =>
  variables["id"] === "ENG-2"
    ? { ...ISSUES[1], description: "", comments: connection([]) }
    : variables["id"] === "ENG-5"
      ? { ...ISSUES[4], description: "", comments: connection([]) }
      : variables["id"] === "ENG-1"
        ? DETAIL
        : null;
/** What a healthy Linear answers, most specific document first; a test puts its own routes before these. */
export const ROUTES: Route[] = [
  { match: "{ viewer", reply: data({ viewer: ME }) },
  { match: "teams(first", reply: data({ teams: TEAMS }) },
  { match: "states(first", reply: data({ team: { states: STATE_LIST } }) },
  { match: "members(first", reply: data({ team: { members: MEMBERS } }) },
  { match: "cycles(first", reply: data({ team: { cycles: CYCLES } }) },
  { match: "issueLabels(", reply: data({ issueLabels: LABELS }) },
  { match: "projects(first", reply: data({ projects: PROJECTS, team: { projects: PROJECTS } }) },
  { match: "searchIssues(", reply: data({ searchIssues: connection([ISSUES[0]]) }) },
  { match: "issue(id:", reply: (v) => data({ issue: byId(v) }) },
  { match: "labels(first: 8)", reply: data({ issues: ISSUE_LIST }) },
  { match: "issues(filter", reply: data({ issues: ASSIGNED }) },
  {
    match: "issueCreate(",
    reply: data({
      issueCreate: { success: true, issue: { identifier: "ENG-9", url: "https://linear.app/x" } },
    }),
  },
  {
    match: "issueUpdate(",
    reply: data({ issueUpdate: { success: true, issue: { identifier: "ENG-1", url: "u" } } }),
  },
  {
    match: "commentCreate(",
    reply: data({ commentCreate: { success: true, comment: { url: "https://linear.app/c" } } }),
  },
];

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
  items?: { label: string; tone: string }[];
  children?: Node[];
}
const flatten = (node: Node): string[] => [
  ...(node.text === undefined ? [] : [node.text]),
  ...(node.kind === "group" || node.kind === "button" || node.kind === "diff"
    ? [node.label ?? ""]
    : []),
  ...(node.items ?? []).map((item) => `[${item.tone}:${item.label}]`),
  ...(node.children ?? []).flatMap(flatten),
];
const ids = (node: Node): string[] => [node.nodeId, ...(node.children ?? []).flatMap(ids)];
const find = (node: Node, kind: string): Node[] => [
  ...(node.kind === kind ? [node] : []),
  ...(node.children ?? []).flatMap((child) => find(child, kind)),
];

export interface HarnessOptions {
  /** The largest publication the host accepts; a real plugin frame is 64 KiB. */
  frameBytes?: number;
  settings?: Settings;
  routes?: Route[];
  /** Pause before the host executes a network request, so a test can interleave a press. */
  gate?: () => Promise<void>;
}
/** A host that serves canned Linear answers and records every effect the plugin asks for. */
export function createHarness(options: HarnessOptions = {}) {
  const sent: Sent[] = [];
  const panels: { root: Node; required: string[] }[] = [];
  /** What the status line was told, in order: the session and its root. */
  const statuses: { session: string; root: Node; required: string[] }[] = [];
  const routes = [...(options.routes ?? []), ...ROUTES];
  const dir = mkdtempSync(join(tmpdir(), "sypi-linear-"));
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
      if (Buffer.byteLength(JSON.stringify(params)) > (options.frameBytes ?? 65_536))
        throw new Error("Host frame refused before sending");
      const actionId = `a${++serial}`;
      pending.set(actionId, params["effect"] as Record<string, unknown>);
      return { actionId, actionRevision: "ar", remainingMs: 5000 };
    }
    if (method !== "host.effect.execute") throw new Error(`unexpected ${method}`);
    const effect = pending.get(String(params["actionId"])) ?? {};
    if (effect["kind"] === "presentation.publish") {
      const { view } = effect["delivery"] as {
        view: {
          root: Node;
          requiredInteractions: string[];
          scope: { viewId: string };
          target: { identity: { sessionId: string } };
        };
      };
      // What the host checks of a publication: a valid tree that uses exactly the interactions declared.
      const used = getPublicClientNodeInteractions(view.root);
      if (used === null || used.toSorted().join() !== view.requiredInteractions.toSorted().join())
        throw new Error(
          `invalid view: ${JSON.stringify(view.requiredInteractions)} vs ${JSON.stringify(used)}`,
        );
      if (view.scope.viewId === "linear-status") {
        statuses.push({
          session: view.target.identity.sessionId,
          root: view.root,
          required: view.requiredInteractions,
        });
        return { status: "completed", value: { revision: `status-${statuses.length}` } };
      }
      panels.push({ root: view.root, required: view.requiredInteractions });
      return { status: "completed", value: { revision: `rev-${panels.length}` } };
    }
    await options.gate?.();
    const body = JSON.parse(String(effect["body"])) as { query: string; variables: Variables };
    const request: Sent = {
      destination: String(effect["destinationId"]),
      url: String(effect["url"]),
      headers: effect["headers"] as Record<string, string>,
      query: body.query,
      variables: body.variables,
    };
    if (effect["method"] !== "POST")
      throw new Error(`Linear is only ever POSTed: ${String(effect["method"])}`);
    sent.push(request);
    const route = routes.find((entry) => body.query.includes(entry.match));
    const reply: Reply = !route
      ? { status: 400, body: { errors: [{ message: "no such route in the fixture" }] } }
      : typeof route.reply === "function"
        ? route.reply(body.variables, body.query)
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
    package: { id: "linear" },
  } as never;
  const request = host as unknown as Request;
  const links = new Links(dir);
  const hostHelper = new Host(instance, request);
  const status = new Status(hostHelper, { registrationId: "status-view", revision: "status-0" });
  const consumer = new Consumer(
    hostHelper,
    { registrationId: "view", revision: "rev-0" },
    links,
    status,
  );
  const hooks = new Hooks(links, status, (occurrenceId, s) => hostHelper.settings(occurrenceId, s));
  const latest = () => panels.at(-1)?.root ?? { kind: "text", nodeId: "x", text: "" };
  return {
    consumer,
    links,
    sent,
    panels,
    /** The host refuses the next publication, as it does one it cannot take. */
    refuseNextPanel() {
      refusing = true;
    },
    statuses,
    invoke: (handler: string, input: unknown, remainingMs?: number) =>
      consumer.invoke("occ", scope, handler, input as never, remainingMs),
    command: (text?: string) =>
      consumer.invoke("occ", scope, "linear", {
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
    hook: (
      phase: "message.before_request" | "model.before_request",
      extra: Record<string, unknown> = {},
    ) =>
      hooks.handle("occ-hook", {
        phase,
        scope,
        run: {},
        messages: [],
        instructions: ["base"],
        ...extra,
      } as never),
    /** The text of the latest panel, one line per node, runs of spaces collapsed. */
    panel: () => flatten(latest()).join("\n").replaceAll(/ {2,}/gu, " "),
    panelIds: () => ids(latest()),
    panelNodes: (kind: string) => find(latest(), kind),
    mutations: () => sent.filter((entry) => entry.query.startsWith("mutation")),
    dataFile: () => join(dir, "links.json"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
