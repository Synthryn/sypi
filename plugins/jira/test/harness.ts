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
  ADF_COMMENTS,
  ADF_DESCRIPTION,
  ANA,
  ANA_DC,
  ME,
  ME_DC,
  SITE_CLOUD,
  SITE_DC,
  TRANSITIONS,
  WIKI_COMMENTS,
  WIKI_DESCRIPTION,
  issues,
  open,
} from "./fixtures.ts";

type Settings = Record<string, unknown> | null;
export interface Reply {
  readonly status: number;
  readonly body: unknown;
  readonly truncated?: boolean;
  readonly withheld?: string;
}
export interface Route {
  /** `METHOD /path` (below /rest/api/N) this route answers, or a pattern for it. */
  readonly match: string | RegExp;
  readonly reply: Reply | ((url: URL, body: unknown) => Reply);
}
export interface Sent {
  readonly destination: string;
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  /** The JSON body, undefined for a GET. */
  readonly body: unknown;
}
export type Flavor = "cloud" | "datacenter";

const ok = (body: unknown, status = 200): Reply => ({ status, body });
const missing: Reply = {
  status: 404,
  body: {
    errorMessages: ["Issue does not exist or you do not have permission to see it."],
    errors: {},
  },
};

export const SETTINGS_CLOUD = {
  destinations: [
    { destinationId: "jira-get", destinationRevision: "r1", method: "GET", url: `${SITE_CLOUD}/` },
    {
      destinationId: "jira-post",
      destinationRevision: "r1",
      method: "POST",
      url: `${SITE_CLOUD}/`,
    },
  ],
};
export const SETTINGS_DC = {
  destinations: [
    { destinationId: "jira-get", destinationRevision: "r1", method: "GET", url: `${SITE_DC}/` },
    { destinationId: "jira-post", destinationRevision: "r1", method: "POST", url: `${SITE_DC}/` },
  ],
};
export const SETTINGS = SETTINGS_CLOUD;

/** What a healthy Jira of one flavor answers; a test puts its own routes before these. */
export function routesFor(flavor: Flavor): Route[] {
  const cloud = flavor === "cloud";
  const me = cloud ? ME : ME_DC;
  const all = issues(me, cloud ? ANA : ANA_DC);
  const byKey = (key: string) => all.find((entry) => entry.key === key);
  const detail = (key: string) => {
    const found = byKey(key);
    if (!found) return missing;
    const description = key === "ENG-1" ? (cloud ? ADF_DESCRIPTION : WIKI_DESCRIPTION) : null;
    return ok({ ...found, fields: { ...found.fields, description } });
  };
  const search = (url: URL): Reply => {
    const jql = url.searchParams.get("jql") ?? "";
    const found = jql.includes("currentUser()")
      ? open(all, me)
      : jql.includes("text ~")
        ? [all[0]]
        : all;
    return ok(
      cloud
        ? { issues: found, isLast: true }
        : { startAt: 0, maxResults: 50, total: found.length, issues: found },
    );
  };
  const comments = cloud ? ADF_COMMENTS : WIKI_COMMENTS;
  return [
    { match: "GET /myself", reply: ok(me) },
    { match: cloud ? "GET /search/jql" : "GET /search", reply: (url) => search(url) },
    {
      match: /^GET \/issue\/[A-Z]+-\d+$/u,
      reply: (url) => detail(url.pathname.split("/").at(-1) ?? ""),
    },
    { match: /^GET \/issue\/[A-Z]+-\d+\/comment$/u, reply: ok(comments) },
    { match: /^GET \/issue\/[A-Z]+-\d+\/transitions$/u, reply: ok(TRANSITIONS) },
    { match: "POST /issue", reply: ok({ id: "10009", key: "ENG-9", self: "https://x/9" }, 201) },
    { match: /^POST \/issue\/[A-Z]+-\d+\/comment$/u, reply: ok({ id: "c1" }, 201) },
    { match: /^POST \/issue\/[A-Z]+-\d+\/transitions$/u, reply: { status: 204, body: "" } },
  ];
}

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
  /** The Jira the fixture answers as; the default settings fit it. */
  flavor?: Flavor;
  routes?: Route[];
  /** Pause before the host executes a network request, so a test can interleave a press. */
  gate?: () => Promise<void>;
}
/** A host that serves canned Jira answers and records every effect the plugin asks for. */
export function createHarness(options: HarnessOptions = {}) {
  const flavor = options.flavor ?? "cloud";
  const base = `${flavor === "cloud" ? SITE_CLOUD : SITE_DC}/rest/api/${flavor === "cloud" ? 3 : 2}`;
  const sent: Sent[] = [];
  const panels: { root: Node; required: string[] }[] = [];
  /** What the status line was told, in order: the session and its root. */
  const statuses: { session: string; root: Node; required: string[] }[] = [];
  const routes = [...(options.routes ?? []), ...routesFor(flavor)];
  const dir = mkdtempSync(join(tmpdir(), "sypi-jira-"));
  const pending = new Map<string, Record<string, unknown>>();
  let serial = 0;
  let refusing = false;
  const host = async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return {
        ...params,
        configRevision: scope.configRevision,
        configuration:
          options.settings === undefined
            ? flavor === "cloud"
              ? SETTINGS_CLOUD
              : SETTINGS_DC
            : options.settings,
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
      if (view.scope.viewId === "jira-status") {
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
    const url = new URL(String(effect["url"]));
    const verb = String(effect["method"]);
    const raw = typeof effect["body"] === "string" ? effect["body"] : "";
    const body: unknown = raw === "" ? undefined : JSON.parse(raw);
    sent.push({
      destination: String(effect["destinationId"]),
      method: verb,
      url: url.href,
      headers: effect["headers"] as Record<string, string>,
      body,
    });
    const path = `${verb} ${url.href.slice(0, url.href.length - url.search.length).slice(base.length)}`;
    const route = routes.find((entry) =>
      typeof entry.match === "string" ? entry.match === path : entry.match.test(path),
    );
    const reply: Reply = !route
      ? { status: 400, body: { errorMessages: [`no such route in the fixture: ${path}`] } }
      : typeof route.reply === "function"
        ? route.reply(url, body)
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
    package: { id: "jira" },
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
      consumer.invoke("occ", scope, "jira", {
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
    mutations: () => sent.filter((entry) => entry.method !== "GET"),
    dataFile: () => join(dir, "links.json"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
