import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPublicClientNodeInteractions } from "../../../packages/protocol/src/public-session-contract.ts";
import { Consumer } from "../src/consumer.ts";
import { Host, type Request } from "../src/host.ts";
import { Hooks } from "../src/hooks.ts";
import { Links } from "../src/links.ts";
import { Status } from "../src/status.ts";
import {
  ANA,
  BASE,
  SPACE,
  apiItemsPage,
  comments,
  cycleIssues,
  cycles,
  detail,
  labels,
  members,
  modules,
  ME,
  projects,
  search,
  states,
  webItemsPage,
} from "./fixtures.ts";

type Settings = Record<string, unknown> | null;
export interface Reply {
  readonly status: number;
  readonly body: unknown;
  readonly truncated?: boolean;
  readonly withheld?: string;
}
export type Route = Reply | ((url: URL, body: string) => Reply);
export interface Sent {
  readonly method: string;
  readonly destination: string;
  readonly url: URL;
  readonly headers: Record<string, string>;
  readonly body: string;
}
const ok = (body: unknown): Reply => ({ status: 200, body });

export const API = `${BASE}/api/v1`;
export const READ = { destinationId: "tracker-read", destinationRevision: "r1" };
export const SETTINGS = {
  baseUrl: BASE,
  workspace: "acme",
  read: READ,
  writes: [
    {
      destinationId: "tracker-post",
      destinationRevision: "r2",
      url: `${API}/workspaces/acme/`,
      method: "POST",
    },
    {
      destinationId: "tracker-patch",
      destinationRevision: "r3",
      url: `${API}/workspaces/acme/`,
      method: "PATCH",
    },
  ],
};
/** What a healthy Plane answers; a test overrides single routes. */
export const ROUTES: Record<string, Route> = {
  [`GET /api/v1/users/me/`]: ok(ME),
  [`GET ${SPACE}/projects/`]: ok(projects),
  [`GET ${SPACE}/projects/p-web/states/`]: ok(states),
  [`GET ${SPACE}/projects/p-api/states/`]: ok(states),
  [`GET ${SPACE}/projects/p-web/labels/`]: ok(labels),
  [`GET ${SPACE}/projects/p-web/project-members/`]: ok(members),
  [`GET ${SPACE}/projects/p-web/work-items/`]: ok(webItemsPage),
  [`GET ${SPACE}/projects/p-api/work-items/`]: ok(apiItemsPage),
  [`GET ${SPACE}/projects/p-web/cycles/`]: ok(cycles),
  [`GET ${SPACE}/projects/p-web/modules/`]: ok(modules),
  [`GET ${SPACE}/projects/p-web/cycles/cy-1/cycle-issues/`]: ok(cycleIssues),
  [`GET ${SPACE}/projects/p-web/work-items/i-1/comments/`]: ok(comments),
  [`GET ${SPACE}/work-items/WEB-1/`]: ok(detail),
  [`GET ${SPACE}/work-items/WEB-2/`]: ok({ ...webItemsPage.results[1], project: "p-web" }),
  [`GET ${SPACE}/work-items/WEB-5/`]: ok({ ...webItemsPage.results[4], project: "p-web" }),
  [`GET ${SPACE}/projects/p-web/work-items/i-2/comments/`]: ok({ results: [] }),
  [`GET ${SPACE}/projects/p-web/work-items/i-5/comments/`]: ok({ results: [] }),
  [`GET ${SPACE}/work-items/search/`]: ok(search),
  [`POST ${SPACE}/projects/p-web/work-items/`]: {
    status: 201,
    body: { id: "i-9", sequence_id: 9, name: "New" },
  },
  [`PATCH ${SPACE}/projects/p-web/work-items/i-1/`]: ok({ id: "i-1" }),
  [`POST ${SPACE}/projects/p-web/work-items/i-1/comments/`]: { status: 201, body: { id: "c-9" } },
  [`POST ${SPACE}/projects/p-web/states/`]: { status: 201, body: { id: "s-new" } },
  [`PATCH ${SPACE}/projects/p-web/states/s-todo/`]: ok({ id: "s-todo" }),
};
export { ANA };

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
  children?: Node[];
}
const flatten = (node: Node): string[] => [
  ...(node.text === undefined ? [] : [node.text]),
  ...(node.kind === "group" || node.kind === "button" ? [node.label ?? ""] : []),
  ...(node.children ?? []).flatMap(flatten),
];
const ids = (node: Node): string[] => [node.nodeId, ...(node.children ?? []).flatMap(ids)];

export interface HarnessOptions {
  settings?: Settings;
  routes?: Record<string, Route>;
  /** Pause before the host executes a network request, so a test can interleave a press. */
  gate?: () => Promise<void>;
}
/** A host that serves canned Plane answers and records every effect the plugin asks for. */
export function createHarness(options: HarnessOptions = {}) {
  const sent: Sent[] = [];
  const panels: { root: Node; required: string[] }[] = [];
  /** What the status line was told, in order: the session and its text. */
  const statuses: { session: string; text: string }[] = [];
  const routes = { ...ROUTES, ...options.routes };
  const data = mkdtempSync(join(tmpdir(), "sypi-plane-"));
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
      if (view.scope.viewId === "plane-status") {
        statuses.push({ session: view.target.identity.sessionId, text: view.root.text ?? "" });
        return { status: "completed", value: { revision: `status-${statuses.length}` } };
      }
      panels.push({ root: view.root, required: view.requiredInteractions });
      return { status: "completed", value: { revision: `rev-${panels.length}` } };
    }
    await options.gate?.();
    const url = new URL(String(effect["url"]));
    const request: Sent = {
      method: String(effect["method"]),
      destination: String(effect["destinationId"]),
      url,
      headers: effect["headers"] as Record<string, string>,
      body: String(effect["body"]),
    };
    sent.push(request);
    const route = routes[`${request.method} ${url.pathname}`];
    const reply: Reply =
      typeof route === "function"
        ? route(url, request.body)
        : (route ?? { status: 404, body: { error: "no such route in the fixture" } });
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
    package: { id: "plane" },
  } as never;
  const request = host as unknown as Request;
  const links = new Links(data);
  const hostHelper = new Host(instance, request);
  const status = new Status(hostHelper, { registrationId: "status-view", revision: "status-0" });
  const consumer = new Consumer(
    hostHelper,
    { registrationId: "view", revision: "rev-0" },
    links,
    status,
  );
  const hooks = new Hooks(links, status, (occurrenceId, s) => hostHelper.settings(occurrenceId, s));
  return {
    consumer,
    links,
    sent,
    panels,
    statuses,
    data,
    invoke: (handler: string, input: unknown, remainingMs?: number) =>
      consumer.invoke("occ", scope, handler, input as never, remainingMs),
    command: (text?: string) =>
      consumer.invoke("occ", scope, "plane", {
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
    panel: () =>
      flatten(panels.at(-1)?.root ?? { kind: "text", nodeId: "x", text: "" })
        .join("\n")
        .replaceAll(/ {2,}/gu, " "),
    panelIds: () => ids(panels.at(-1)?.root ?? { kind: "text", nodeId: "x" }),
    gets: () => sent.filter((entry) => entry.method === "GET"),
    writes: () => sent.filter((entry) => entry.method !== "GET"),
    cleanup: () => rmSync(data, { recursive: true, force: true }),
  };
}
