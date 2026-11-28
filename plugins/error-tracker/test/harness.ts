import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPublicClientNodeInteractions } from "../../../packages/protocol/src/public-session-contract.ts";
import { Consumer } from "../src/consumer.ts";
import { Workspace } from "../src/frames.ts";
import { Host, type Request } from "../src/host.ts";
import { everything, type Drawn } from "../src/nodes.ts";
import { Publisher } from "../src/publish.ts";
import { EVENTS, ISSUES, KEY_ERROR, LATEST, ORGANIZATIONS, PROJECTS } from "./fixtures.ts";

type Settings = Record<string, unknown> | null;
export interface Reply {
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Record<string, string>;
  readonly truncated?: boolean;
  readonly withheld?: string;
}
export interface Route {
  readonly method: string;
  /** A fragment of the request path (without the query) this route answers. */
  readonly match: string;
  readonly reply: Reply | ((url: URL, body: string) => Reply);
}
export interface Sent {
  readonly destination: string;
  readonly method: string;
  readonly url: URL;
  readonly headers: Record<string, string>;
  readonly body: string;
}

export const ROOT = "https://errors.test/api/0";
export const GET = { destinationId: "tracker-get", destinationRevision: "r1" };
export const PUT = { destinationId: "tracker-put", destinationRevision: "r2" };
export const SETTINGS = {
  destinations: [
    { ...GET, method: "GET", url: "https://errors.test/" },
    { ...PUT, method: "PUT", url: "https://errors.test/" },
  ],
  organization: "acme",
};
const ok = (body: unknown, headers: Record<string, string> = {}): Reply => ({
  status: 200,
  body,
  headers,
});
const byId = (url: URL) => ISSUES.find((entry) => url.pathname.includes(`/issues/${entry.id}/`));

/** What a healthy tracker answers, most specific path first; a test puts its own routes before these. */
export const ROUTES: Route[] = [
  { method: "GET", match: "/events/latest/", reply: ok(LATEST) },
  { method: "GET", match: "/events/", reply: ok(EVENTS) },
  { method: "GET", match: "/shortids/WEB-1A/", reply: ok({ groupId: "1001", group: KEY_ERROR }) },
  { method: "GET", match: "/projects/", reply: ok(PROJECTS) },
  {
    method: "GET",
    match: "/organizations/acme/issues/",
    reply: (url) => {
      const issue = byId(url);
      if (issue) return ok(issue);
      const wanted = url.searchParams.getAll("project");
      return ok(ISSUES.filter((entry) => wanted.length === 0 || wanted.includes(entry.project.id)));
    },
  },
  { method: "GET", match: "/organizations/", reply: ok(ORGANIZATIONS) },
  {
    method: "PUT",
    match: "/issues/",
    reply: (url, body) => {
      const issue = byId(url) ?? KEY_ERROR;
      const sent = JSON.parse(body) as { status?: string; assignedTo?: string };
      return ok({
        ...issue,
        ...(sent.status ? { status: sent.status } : {}),
        ...(sent.assignedTo === undefined
          ? {}
          : { assignedTo: sent.assignedTo ? { name: sent.assignedTo } : null }),
      });
    },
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
  language?: string;
  items?: { label: string; tone: string }[];
  children?: Node[];
}
const flatten = (node: Node): string[] => [
  ...(node.text === undefined ? [] : [node.text]),
  ...(node.kind === "group" || node.kind === "button" ? [node.label ?? ""] : []),
  ...(node.items ?? []).map((item) => `[${item.tone}:${item.label}]`),
  ...(node.children ?? []).flatMap(flatten),
];
const ids = (node: Node): string[] => [node.nodeId, ...(node.children ?? []).flatMap(ids)];
const find = (node: Node, kind: string): Node[] => [
  ...(node.kind === kind ? [node] : []),
  ...(node.children ?? []).flatMap((child) => find(child, kind)),
];

export const FILES: Readonly<Record<string, string>> = {
  "src/app/views.py": [
    "def handler(request):",
    "    session = load()",
    "    # the cookie may be missing",
    '    return session["user"]',
    "",
    "def other():",
    "    pass",
  ].join("\n"),
  "src/app/server.py": [
    "import views",
    "",
    "def dispatch(request):",
    "    return views.handler(request)",
    "",
  ].join("\n"),
};

export interface HarnessOptions {
  settings?: Settings;
  routes?: Route[];
  drawn?: Drawn;
  /** Pause before the host executes a network request, so a test can interleave a press. */
  gate?: () => Promise<void>;
  /** Whether the client has an editor to open files in. */
  editor?: boolean;
}
/** A host that serves canned tracker answers over a temporary workspace and records every effect asked for. */
export function createHarness(options: HarnessOptions = {}) {
  const sent: Sent[] = [];
  const opened: { path: string; line?: number }[] = [];
  const panels: { root: Node; required: string[] }[] = [];
  const routes = [...(options.routes ?? []), ...ROUTES];
  const dir = mkdtempSync(join(tmpdir(), "sypi-error-tracker-"));
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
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
        view: { root: Node; requiredInteractions: string[] };
      };
      // What the host checks of a publication: a valid tree that uses exactly the interactions declared.
      const used = getPublicClientNodeInteractions(view.root);
      if (used === null || used.toSorted().join() !== view.requiredInteractions.toSorted().join())
        throw new Error(
          `invalid view: ${JSON.stringify(view.requiredInteractions)} vs ${JSON.stringify(used)}`,
        );
      panels.push({ root: view.root, required: view.requiredInteractions });
      return { status: "completed", value: { revision: `rev-${panels.length}` } };
    }
    if (effect["kind"] === "workspace.open") {
      opened.push({
        path: String(effect["path"]),
        ...(typeof effect["line"] === "number" ? { line: effect["line"] } : {}),
      });
      return {
        status: "completed",
        value: { status: options.editor === false ? "unavailable" : "requested" },
      };
    }
    await options.gate?.();
    const url = new URL(String(effect["url"]));
    const request: Sent = {
      destination: String(effect["destinationId"]),
      method: String(effect["method"]),
      url,
      headers: effect["headers"] as Record<string, string>,
      body: typeof effect["body"] === "string" ? effect["body"] : "",
    };
    sent.push(request);
    const route = routes.find(
      (entry) => entry.method === request.method && url.pathname.includes(entry.match),
    );
    const reply: Reply = !route
      ? { status: 404, body: { detail: "no such route in the fixture" } }
      : typeof route.reply === "function"
        ? route.reply(url, request.body)
        : route.reply;
    return {
      status: "completed",
      value: {
        statusCode: reply.status,
        body: typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body),
        headers: reply.headers ?? {},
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
    package: { id: "error-tracker" },
  } as never;
  const hostHelper = new Host(instance, host as unknown as Request);
  const consumer = new Consumer(
    hostHelper,
    new Publisher(hostHelper, { registrationId: "view", revision: "rev-0" }),
    new Workspace(dir),
    options.drawn ?? everything,
  );
  const latest = () => panels.at(-1)?.root ?? { kind: "text", nodeId: "x", text: "" };
  return {
    consumer,
    sent,
    opened,
    panels,
    dir,
    invoke: (handler: string, input: unknown, remainingMs?: number) =>
      consumer.invoke("occ", scope, handler, input as never, remainingMs),
    command: (text?: string) =>
      consumer.invoke("occ", scope, "errors", {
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
    /** The text of the latest panel, one line per node, runs of spaces collapsed. */
    panel: () => flatten(latest()).join("\n").replaceAll(/ {2,}/gu, " "),
    panelIds: () => ids(latest()),
    panelNodes: (kind: string) => find(latest(), kind),
    writes: () => sent.filter((entry) => entry.method === "PUT"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
