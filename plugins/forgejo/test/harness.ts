import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ForgejoConsumer, type Request } from "../src/consumer.ts";
import { BASE } from "./fixtures.ts";

type Settings = Record<string, unknown> | null;
interface Reply {
  readonly status: number;
  readonly body: string;
  readonly truncated?: boolean;
}
export interface Sent {
  readonly method: string;
  readonly destination: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

export const READ = { destinationId: "forgejo-read", destinationRevision: "r1" };
export const commentUrl = (n: number) => `${BASE}/api/v1/repos/acme/app/issues/${n}/comments`;
export const SETTINGS = {
  baseUrl: BASE,
  read: READ,
  writes: [
    { destinationId: "post-comment-9", destinationRevision: "r1", url: commentUrl(9) },
    {
      destinationId: "post-pr",
      destinationRevision: "r1",
      url: `${BASE}/api/v1/repos/acme/app/pulls`,
    },
  ],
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

interface Node {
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

/** A host that serves canned Forgejo answers and records every effect the plugin asks for. */
export interface HarnessOptions {
  settings?: Settings;
  routes: Record<string, Reply>;
  git?: { config?: string; head?: string };
}
export function createHarness(options: HarnessOptions) {
  const sent: Sent[] = [];
  const panels: { root: Node; required: string[] }[] = [];
  const effects: { kind: string }[] = [];
  const workspace = mkdtempSync(join(tmpdir(), "sypi-forgejo-"));
  if (options.git) {
    mkdirSync(join(workspace, ".git"));
    writeFileSync(join(workspace, ".git", "config"), options.git.config ?? "");
    writeFileSync(join(workspace, ".git", "HEAD"), options.git.head ?? "ref: refs/heads/main\n");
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
    effects.push({ kind: String(effect["kind"]) });
    if (effect["kind"] === "presentation.publish") {
      const delivery: { view: { root: Node; requiredInteractions: string[] } } = effect[
        "delivery"
      ] as never;
      const { view } = delivery;
      panels.push({ root: view.root, required: view.requiredInteractions });
      return { status: "completed", value: { revision: `rev-${panels.length}` } };
    }
    const url = new URL(String(effect["url"]));
    const request = {
      method: String(effect["method"]),
      destination: String(effect["destinationId"]),
      path: `${url.pathname}${url.search}`,
      headers: effect["headers"] as Record<string, string>,
      body: String(effect["body"]),
    };
    sent.push(request);
    const reply = options.routes[`${request.method} ${request.path}`] ?? {
      status: 404,
      body: '{"message":"no such route in the fixture"}',
    };
    return {
      status: "completed",
      value: {
        statusCode: reply.status,
        body: reply.body,
        contentType: "application/json",
        truncated: reply.truncated === true,
      },
    };
  };
  const consumer = new ForgejoConsumer(
    { instanceId: "i", profileId: "p", generation: "g1", package: { id: "forgejo" } } as never,
    host as unknown as Request,
    { registrationId: "view", revision: "rev-0" },
    { workspace },
  );
  return {
    consumer,
    sent,
    panels,
    effects,
    workspace,
    invoke: (handler: string, input: unknown, remainingMs?: number) =>
      consumer.invoke("occ", scope, handler, input as never, remainingMs),
    command: (name: string, text?: string) =>
      consumer.invoke("occ", scope, name, { arguments: text === undefined ? null : { text } }),
    press: (nodeId: string) =>
      consumer.action({
        instanceId: "i",
        invocationId: "inv",
        occurrenceId: "occ-action",
        scope,
        nodeId,
        value: { kind: "press" },
      } as never),
    /** All text in the most recent panel. */
    panel: () => flatten(panels.at(-1)?.root ?? { kind: "text", nodeId: "x", text: "" }).join("\n"),
    panelIds: () => ids(panels.at(-1)?.root ?? { kind: "text", nodeId: "x" }),
    cleanup: () => rmSync(workspace, { recursive: true, force: true }),
  };
}
